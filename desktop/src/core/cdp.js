'use strict';
/** Persistent CDP client over built-in WebSocket (Node>=22 / Electron). */
class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      if (typeof WebSocket === 'undefined') return reject(new Error('WebSocket not available'));
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.onopen = () => resolve(this);
      ws.onerror = (e) => reject(new Error(`CDP connect failed: ${e.message || 'error'}`));
      ws.onmessage = (ev) => {
        let msg; try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`CDP: ${msg.error.message}`)); else res(msg.result);
        } else if (msg.method) {
          for (const fn of this.listeners.get(msg.method) || []) { try { fn(msg.params || {}); } catch {} }
          for (const fn of this.listeners.get('*') || []) { try { fn(msg.method, msg.params || {}); } catch {} }
        }
      };
      ws.onclose = () => {
        for (const { reject: rej } of this.pending.values()) rej(new Error('CDP connection closed'));
        this.pending.clear();
      };
    });
  }
  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP ${method} timeout`)); }, timeoutMs);
      this.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  close() { try { this.ws && this.ws.close(); } catch {} }
}
async function targets(debugPort, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`http://127.0.0.1:${debugPort}/json/list`);
  if (!res.ok) throw new Error(`CDP /json/list HTTP ${res.status}`);
  return res.json();
}
async function pageClient(debugPort, { timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const list = await targets(debugPort);
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return new CdpClient(page.webSocketDebuggerUrl).connect();
    } catch (e) { lastErr = e; }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`No CDP page target on port ${debugPort}: ${lastErr ? lastErr.message : 'timeout'}`);
}
async function browserClient(debugPort, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`http://127.0.0.1:${debugPort}/json/version`);
  if (!res.ok) throw new Error(`CDP /json/version HTTP ${res.status}`);
  const v = await res.json();
  return new CdpClient(v.webSocketDebuggerUrl).connect();
}
module.exports = { CdpClient, targets, pageClient, browserClient };
