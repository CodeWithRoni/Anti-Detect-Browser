'use strict';
/* whoer.net renderer-crash regression test (Linux kernel, headless).
 *
 * Background: profile browsers crashed on whoer.net on the user's Windows
 * PC with "Aw, Snap! Error code: Crashpad_NotConnectedToHandler" while
 * ip8.com loaded fine in the same profile. whoer is heavy on canvas /
 * WebGL / audio fingerprinting, so this script loads a local page that
 * exercises the same surfaces the way whoer does, plus whoer.net itself,
 * in the real Linux kernel with the exact flags a profile launch would
 * use (via buildLaunchArgs), and fails if any renderer crashes.
 *
 * Crash detection is via CDP Inspector.targetCrashed (not exit codes or
 * DOM guesses). A chrome://crash control navigation at the end proves
 * the detector actually fires — a "no crash" result is only meaningful
 * if the control crashes.
 *
 * Usage: node test/whoer-renderer-crash.js [--whoer] [--keep-profile]
 *   --whoer         also load https://whoer.net (403 from this VM's
 *                   network; still asserts no renderer crash)
 *   --keep-profile  keep the temp profile dir for inspection
 * Exit 0 = all pages loaded, no renderer crash, WebGL spoof intact.
 * Needs the dev kernel at ../kernel/ungoogled-chromium-<version>/chrome.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { buildLaunchArgs } = require('../src/core/launch');
const { detectDevKernel } = require('../src/core/kernel');

const KERNEL = detectDevKernel(path.join(__dirname, '..'));
if (!KERNEL) {
  console.error('FAIL: dev kernel not found under ../kernel/');
  process.exit(2);
}

// Realistic desktop profile: Windows fingerprint, GPU spoofing ON
// (noise = spoof), WebGL vendor/renderer preset — the same shape a
// user profile that crashed on whoer would have.
const PROFILE = {
  id: 'whoer-crash-probe',
  proxy: '',
  fingerprint: {
    seed: 987654321,
    platform: 'windows',
    platformVersion: '10.0.0',
    brand: 'Chrome',
    brandVersion: '150.0.7871.186',
    language: 'en-US',
    acceptLanguage: 'en-US,en',
    timezone: 'America/New_York',
    timezoneMode: 'proxy',
    screen: { width: 1920, height: 1080 },
    hardwareConcurrency: 8,
    deviceMemory: 8,
    canvas: 'noise',
    audio: 'noise',
    fonts: 'noise',
    clientRects: 'noise',
    webglImage: 'noise',
    webglMetadata: 'noise',
    webgpu: 'noise',
    webglVendor: 'Google Inc. (NVIDIA)',
    webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    webrtc: 'proxy-only',
  },
};

// Local page exercising the same fingerprint surfaces whoer.net does:
// big 2D canvases + toDataURL, WebGL1/2 parameters incl.
// UNMASKED_VENDOR/RENDERER, shader compile + readPixels, lose/restore,
// OffscreenCanvas, OfflineAudioContext render, font measurement, WebRTC.
const HEAVY_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>whoer-like probe</title></head>
<body><div id="done">PENDING</div><script>
(async () => {
  const out = {};
  try {
    // 2D canvas: large draws, text, toDataURL, getImageData (x3).
    let canvasHash = 0;
    for (let i = 0; i < 3; i++) {
      const c = document.createElement('canvas');
      c.width = 1024; c.height = 1024;
      const x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, 1024, 1024);
      g.addColorStop(0, 'rgba(255,0,128,0.9)'); g.addColorStop(1, 'rgba(0,128,255,0.9)');
      x.fillStyle = g; x.fillRect(0, 0, 1024, 1024);
      x.font = '28px Arial'; x.fillStyle = '#fff';
      x.fillText('fingerprint probe \\u{1F600} Cwm fjordbank glyphs vext quiz 0123456789', 20, 100 + i * 40);
      for (let r = 0; r < 200; r++) { x.fillStyle = 'rgba(' + (r % 255) + ',80,160,0.5)'; x.fillRect((r * 37) % 1000, (r * 53) % 1000, 12, 12); }
      const url = c.toDataURL('image/png');
      const d = x.getImageData(0, 0, 256, 256).data;
      for (let j = 0; j < d.length; j += 997) canvasHash = (canvasHash + d[j]) >>> 0;
      out['canvas' + i] = url.length;
    }
    out.canvasHash = canvasHash;
    // WebGL1 + WebGL2: parameters, extensions, shaders, readPixels, lose/restore.
    for (const ver of [1, 2]) {
      const c = document.createElement('canvas');
      c.width = 512; c.height = 512;
      const gl = ver === 1 ? (c.getContext('webgl', { antialias: true, powerPreference: 'high-performance' }) || c.getContext('experimental-webgl'))
        : c.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' });
      if (!gl) { out['webgl' + ver] = 'NO_CONTEXT'; continue; }
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      out['webgl' + ver + '_vendor'] = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : String(gl.getParameter(gl.VENDOR));
      out['webgl' + ver + '_renderer'] = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : String(gl.getParameter(gl.RENDERER));
      out['webgl' + ver + '_extensions'] = gl.getSupportedExtensions().length;
      const vs = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(vs, 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }');
      gl.compileShader(vs);
      const fs2 = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(fs2, 'precision mediump float; void main(){ gl_FragColor = vec4(0.2, 0.6, 0.9, 1.0); }');
      gl.compileShader(fs2);
      const pr = gl.createProgram();
      gl.attachShader(pr, vs); gl.attachShader(pr, fs2); gl.linkProgram(pr);
      gl.useProgram(pr);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 0, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(pr, 'p');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const px = new Uint8Array(4 * 512 * 512);
      gl.readPixels(0, 0, 512, 512, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let sum = 0; for (let j = 0; j < px.length; j += 4093) sum += px[j];
      out['webgl' + ver + '_readPixels'] = sum;
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) { lose.loseContext(); lose.restoreContext(); }
      out['webgl' + ver + '_restore'] = !gl.isContextLost();
    }
    // OffscreenCanvas 2D + WebGL.
    const off = new OffscreenCanvas(256, 256);
    const ox = off.getContext('2d');
    ox.fillStyle = '#123456'; ox.fillRect(0, 0, 256, 256);
    out.offscreen2d = (await off.convertToBlob()).size > 0;
    const offGl = new OffscreenCanvas(128, 128).getContext('webgl');
    out.offscreenWebgl = !!offGl;
    // Audio: OfflineAudioContext render + AnalyserNode (whoer fingerprints both).
    const ac = new OfflineAudioContext(1, 44100, 44100);
    const osc = ac.createOscillator(); osc.type = 'triangle'; osc.frequency.value = 440;
    const comp = ac.createDynamicsCompressor();
    osc.connect(comp); comp.connect(ac.destination); osc.start(0);
    const rendered = await ac.startRendering();
    const ch = rendered.getChannelData(0);
    let aSum = 0; for (let j = 0; j < ch.length; j += 997) aSum += Math.abs(ch[j]);
    out.audio = aSum.toFixed(4);
    // Fonts: measureText across a whoer-style font list.
    const fonts = ['Arial', 'Courier New', 'Times New Roman', 'Verdana', 'Georgia', 'Comic Sans MS', 'Impact', 'Trebuchet MS', 'monospace', 'sans-serif', 'serif'];
    const fc = document.createElement('canvas').getContext('2d');
    out.fonts = fonts.map((f) => { fc.font = '16px ' + f; return fc.measureText('mmmmmmmmmmlli').width.toFixed(2); }).join(',');
    // WebRTC + navigator surfaces.
    const pc = new RTCPeerConnection();
    pc.createDataChannel('probe');
    out.webrtcOffer = (await pc.createOffer()).type;
    pc.close();
    out.hardwareConcurrency = navigator.hardwareConcurrency;
    out.deviceMemory = navigator.deviceMemory;
    out.languages = navigator.languages.join(',');
    out.plugins = navigator.plugins.length;
    document.getElementById('done').textContent = 'FP_DONE ' + JSON.stringify(out);
    window.__FP_DONE__ = out;
  } catch (e) {
    document.getElementById('done').textContent = 'FP_ERROR ' + (e && e.message);
    window.__FP_DONE__ = { error: String(e && e.message) };
  }
})();
</script></body></html>`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpGet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`CDP HTTP ${res.status} for ${url}`);
  return res.json();
}

async function run() {
  const wantWhoer = process.argv.includes('--whoer');
  const keepProfile = process.argv.includes('--keep-profile');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-whoer-'));
  const httpServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HEAVY_PAGE);
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const pageUrl = `http://127.0.0.1:${httpServer.address().port}/heavy.html`;

  const debugPort = 19321 + (process.pid % 100);
  const args = buildLaunchArgs(PROFILE, {
    userDataDir, platform: 'linux',
    extraArgs: ['--headless=new', '--no-sandbox', `--remote-debugging-port=${debugPort}`, '--enable-logging=stderr', '--v=0'],
  });
  // Sanity: the flags under test must be the profile-launch flags.
  if (!args.includes('--disable-breakpad')) throw new Error('expected --disable-breakpad in launch args');
  if (args.includes('--disable-crashpad') || args.includes('--use-angle=d3d11')) {
    throw new Error(`stale/invalid switch present in launch args: ${args.filter((a) => a.includes('crashpad') || a.includes('use-angle')).join(', ')}`);
  }
  const logPath = path.join(userDataDir, 'chrome-stderr.log');
  const logFd = fs.openSync(logPath, 'w');
  const proc = spawn(KERNEL, args, { stdio: ['ignore', logFd, logFd] });
  const results = { kernel: KERNEL, args, crashed: [], pages: {} };
  let ws = null;
  try {
    // Wait for the DevTools endpoint.
    let version = null;
    for (let i = 0; i < 40 && !version; i++) {
      try { version = await cdpGet(`http://127.0.0.1:${debugPort}/json/version`); } catch { await sleep(500); }
    }
    if (!version) throw new Error('DevTools endpoint never came up');
    results.browserVersion = version.Browser;

    ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let msgId = 0;
    const pending = new Map();
    const sessions = new Map(); // sessionId -> targetId
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); }
      if (m.method === 'Inspector.targetCrashed') {
        results.crashed.push({ event: 'Inspector.targetCrashed', at: new Date().toISOString(), sessionId: m.sessionId || null });
      }
      if (m.method === 'Target.targetDestroyed') results.crashed.push({ event: 'Target.targetDestroyed', targetId: m.params.targetId });
    };
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); } }, 30000);
    });
    await send('Target.setDiscoverTargets', { discover: true });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    sessions.set(sessionId, targetId);
    await send('Inspector.enable', {}, sessionId);
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);

    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(`page JS threw: ${JSON.stringify(r.exceptionDetails).exception?.description || r.exceptionDetails.text}`);
      return r.result.value;
    };
    const waitFor = async (expr, timeoutMs, label) => {
      const start = Date.now();
      for (;;) {
        let v = null;
        try { v = await evalJs(expr); } catch { /* target may be reloading; retry */ }
        if (v) return v;
        if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
        await sleep(500);
      }
    };

    // 1. Heavy local page (whoer-equivalent fingerprinting).
    await send('Page.navigate', { url: pageUrl }, sessionId);
    const fp = await waitFor('window.__FP_DONE__ || null', 90000, 'heavy page to finish fingerprinting');
    results.pages.heavy = fp;
    if (fp.error) throw new Error(`heavy page JS error: ${fp.error}`);
    // WebGL spoof must still be active after the fix: the kernel's
    // seed-derived spoof (e.g. "ANGLE (AMD, AMD Radeon 780M ...)") must
    // show, never the host software GL ("ANGLE (Google, Vulkan ...
    // SwiftShader ...)"). NOTE: the profile's webglRenderer preset is
    // NOT expected here — it is applied by inject.js via CDP, which
    // this script does not run; the kernel spoof is what is checked.
    if (!/^ANGLE \(/.test(String(fp.webgl1_renderer || '')) || /SwiftShader|llvmpipe|Subzero/i.test(String(fp.webgl1_renderer || ''))) {
      throw new Error(`WebGL spoof broken: renderer shows host software GL (${fp.webgl1_renderer})`);
    }

    // 2. whoer.net itself (optional; 403 from this VM, still must not crash).
    if (wantWhoer) {
      await send('Page.navigate', { url: 'https://whoer.net' }, sessionId);
      await sleep(20000);
      const alive = await evalJs('({ title: document.title, url: location.href })');
      results.pages.whoer = alive;
    }

    // 3. Control: chrome://crash MUST crash the renderer — proves the
    // detector above is real and a "no crash" is not a silent no-op.
    const crashedBefore = results.crashed.length;
    await send('Page.navigate', { url: 'chrome://crash' }, sessionId);
    for (let i = 0; i < 20 && results.crashed.length === crashedBefore; i++) await sleep(500);
    results.controlCrashed = results.crashed.length > crashedBefore;
    if (!results.controlCrashed) throw new Error('CONTROL FAILED: chrome://crash did not produce Inspector.targetCrashed — detector is broken, "no crash" result is meaningless');

    // The only crashes allowed are the control's.
    const realCrashes = results.crashed.slice(0, crashedBefore);
    if (realCrashes.length) throw new Error(`RENDERER CRASHED on fingerprint page(s): ${JSON.stringify(realCrashes)}`);
    console.log(JSON.stringify({ PASS: true, ...results }, null, 2));
  } finally {
    try { if (ws) ws.close(); } catch {}
    try { proc.kill('SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 1500));
    try { proc.kill('SIGKILL'); } catch {}
    try { fs.closeSync(logFd); } catch {}
    httpServer.close();
    const stderr = fs.readFileSync(logPath, 'utf8');
    const crashLines = stderr.split('\n').filter((l) => /CRASH|RenderProcessHost.*crash|Aw, Snap|Crashpad_NotConnected/i.test(l));
    if (crashLines.length) console.log('--- chrome stderr crash lines ---\n' + crashLines.slice(0, 20).join('\n'));
    if (!keepProfile) { try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {} }
    else console.log('profile kept at ' + userDataDir);
  }
}

run().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
