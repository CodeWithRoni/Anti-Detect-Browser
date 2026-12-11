'use strict';
/**
 * Synchronizer: mirror master window input/navigation to target windows via CDP.
 * Clients are anything with send(method, params) (CdpClient in production,
 * mocks in tests). Master events come from an injected capture script that
 * calls the Runtime binding `__antidetectSync(json)`.
 */
const CAPTURE_SCRIPT = `(() => {
  if (window.__antidetectSyncInstalled) return; window.__antidetectSyncInstalled = true;
  const send = (o) => { try { window.__antidetectSync(JSON.stringify(o)); } catch (e) {} };
  const pos = (e) => ({ x: e.clientX, y: e.clientY, button: ['left','middle','right'][e.button] || 'left', buttons: e.buttons, modifiers: (e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0), clickCount: e.detail || 1 });
  let __mm=0; addEventListener('mousemove', (e) => { const n=Date.now(); if (n-__mm<33) return; __mm=n; send({ type: 'mouseMoved', ...pos(e) }); }, true);
  addEventListener('mousedown', (e) => send({ type: 'mousePressed', ...pos(e) }), true);
  addEventListener('mouseup', (e) => send({ type: 'mouseReleased', ...pos(e) }), true);
  addEventListener('wheel', (e) => send({ type: 'mouseWheel', x: e.clientX, y: e.clientY, deltaX: e.deltaX, deltaY: e.deltaY, modifiers: (e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0) }), true);
  addEventListener('keydown', (e) => send({ type: 'keyDown', key: e.key, code: e.code, text: e.key.length === 1 ? e.key : undefined, modifiers: (e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0), autoRepeat: e.repeat }), true);
  addEventListener('keyup', (e) => send({ type: 'keyUp', key: e.key, code: e.code, modifiers: (e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0) }), true);
  addEventListener('scroll', () => send({ type: 'scroll', scrollX: scrollX, scrollY: scrollY }), true);
  addEventListener('focusin', (e) => { const el = e.target; if (!el || !el.tagName) return;
    let sel = el.id ? '#' + CSS.escape(el.id) : el.tagName.toLowerCase();
    if (!el.id && el.name) sel += '[name="' + el.name + '"]';
    send({ type: 'focus', selector: sel }); }, true);
})();`;

/** Map one captured master event to CDP calls for a target. Pure. */
function eventToCdpCalls(ev) {
  if (!ev || !ev.type) return [];
  switch (ev.type) {
    case 'mouseMoved': case 'mousePressed': case 'mouseReleased': case 'mouseWheel':
      return [{ method: 'Input.dispatchMouseEvent', params: {
        type: ev.type, x: ev.x || 0, y: ev.y || 0,
        button: ev.type === 'mouseWheel' ? 'none' : (ev.button || 'left'),
        buttons: ev.buttons || 0, modifiers: ev.modifiers || 0,
        clickCount: ev.clickCount || 1,
        ...(ev.type === 'mouseWheel' ? { deltaX: ev.deltaX || 0, deltaY: ev.deltaY || 0 } : {}),
      } }];
    case 'keyDown': case 'keyUp': {
      const VK = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, ' ': 32 };
      const vk = VK[ev.key] || (ev.key && ev.key.length === 1 ? ev.key.toUpperCase().charCodeAt(0) : 0);
      return [{ method: 'Input.dispatchKeyEvent', params: {
        type: ev.type === 'keyDown' ? (ev.text ? 'keyDown' : 'rawKeyDown') : 'keyUp',
        key: ev.key, code: ev.code, text: ev.text, modifiers: ev.modifiers || 0,
        autoRepeat: !!ev.autoRepeat, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
      } }];
    }
    case 'scroll':
      return [{ method: 'Runtime.evaluate', params: { expression: `window.scrollTo(${Number(ev.scrollX) || 0}, ${Number(ev.scrollY) || 0})` } }];
    case 'focus':
      return [{ method: 'Runtime.evaluate', params: { expression: `(()=>{const el=document.querySelector(${JSON.stringify(String(ev.selector || ''))});if(el){el.focus();return true}return false})()` } }];
    case 'navigate':
      return [{ method: 'Page.navigate', params: { url: ev.url } }];
    default: return [];
  }
}
/** Grid bounds for tiling n windows on a screen. Pure. */
function tileBounds(n, screen = { width: 1920, height: 1040, x: 0, y: 0 }) {
  if (n <= 0) return [];
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const w = Math.floor(screen.width / cols), h = Math.floor(screen.height / rows);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ left: screen.x + (i % cols) * w, top: screen.y + Math.floor(i / cols) * h, width: w, height: h, windowState: 'normal' });
  }
  return out;
}
class Synchronizer {
  constructor({ master, targets = [], pollMs = 800, getMasterUrl = null } = {}) {
    this.master = master; this.targets = targets;
    this.pollMs = pollMs; this.getMasterUrl = getMasterUrl;
    this.running = false; this.timer = null; this.lastUrl = null;
    this.forwarded = 0;
  }
  async forward(ev) {
    const calls = eventToCdpCalls(ev);
    for (const target of this.targets) {
      for (const call of calls) { await target.send(call.method, call.params).catch(() => {}); }
    }
    if (calls.length) this.forwarded++;
    return calls.length;
  }
  async start() {
    if (!this.master) throw new Error('Synchronizer: master client required');
    await this.master.send('Runtime.enable').catch(() => {});
    await this.master.send('Page.enable').catch(() => {});
    await this.master.send('Runtime.addBinding', { name: '__antidetectSync' }).catch(() => {});
    if (this.master.on) {
      this.master.on('Runtime.bindingCalled', (params) => {
        if (params.name !== '__antidetectSync') return;
        try { const ev = JSON.parse(params.payload); this._queue = (this._queue || Promise.resolve()).then(() => this.forward(ev)).catch(() => {}); } catch {}
      });
      // re-inject capture script after each navigation
      this.master.on('Page.frameNavigated', () => { this.inject().catch(() => {}); });
    }
    await this.master.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE_SCRIPT }).catch(() => {});
    await this.inject();
    this.running = true;
    if (this.getMasterUrl) {
      this.lastUrl = await this.getMasterUrl().catch(() => null);
      this.timer = setInterval(async () => {
        const url = await this.getMasterUrl().catch(() => null);
        if (url && url !== this.lastUrl && !url.startsWith('about:')) {
          this.lastUrl = url;
          await this.forward({ type: 'navigate', url });
          await this.inject().catch(() => {});
        }
      }, this.pollMs);
    }
    return { ok: true, targets: this.targets.length };
  }
  async inject() {
    return this.master.send('Runtime.evaluate', { expression: CAPTURE_SCRIPT });
  }
  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    return { ok: true, forwarded: this.forwarded };
  }
}
/** Tile browser windows: clients are browser-level CDP clients. */
async function tileWindows(browserClients, screen) {
  const bounds = tileBounds(browserClients.length, screen);
  for (let i = 0; i < browserClients.length; i++) {
    const client = browserClients[i];
    const { targetInfos } = await client.send('Target.getTargets', {});
    const page = (targetInfos || []).find((t) => t.type === 'page');
    if (!page) continue;
    const { windowId } = await client.send('Browser.getWindowForTarget', { targetId: page.targetId });
    await client.send('Browser.setWindowBounds', { windowId, bounds: bounds[i] });
  }
  return bounds;
}
module.exports = { Synchronizer, eventToCdpCalls, tileBounds, tileWindows, CAPTURE_SCRIPT };
