'use strict';
/* Real end-to-end evidence: local auth proxies + real kernel launch.
   Run: node scripts/e2e.js  (needs ../../kernel Linux build or ANTIDETECT_KERNEL) */
const net = require('net');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkProxy } = require('../src/core/proxy');
const { startRelay } = require('../src/core/relay');
const { parseProxy } = require('../src/core/proxy');
const { Launcher, freePort } = require('../src/core/launch');
const { pageClient } = require('../src/core/cdp');

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail || ''}`);
}

function startEcho() {
  return new Promise((resolve) => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      seen.push({ url: req.url, auth: req.headers['proxy-authorization'] || null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'success', query: '203.0.113.77', country: 'Testland', countryCode: 'TL', n: seen.length }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, seen }));
  });
}
function startHttpProxy() {
  return new Promise((resolve) => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      seen.push({ url: req.url, auth: !!req.headers['proxy-authorization'] });
      if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('user:pass123').toString('base64')) {
        res.writeHead(407, { 'Proxy-Authenticate': 'Basic' }); return res.end('auth');
      }
      const u = new URL(req.url);
      const host = u.hostname === 'test.example' ? '127.0.0.1' : u.hostname;
      const r = http.request({ host, port: u.port || 80, path: u.pathname + u.search, headers: { host: u.host } }, (pr) => {
        res.writeHead(pr.statusCode, pr.headers); pr.pipe(res);
      });
      r.on('error', (e) => { res.writeHead(502); res.end(String(e)); });
      r.end();
    });
    srv.on('connect', (req, sock) => {
      seen.push({ connect: req.url, auth: !!req.headers['proxy-authorization'] });
      if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('user:pass123').toString('base64')) {
        sock.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\n\r\n'); return;
      }
      const [h, p] = req.url.split(':');
      const up = net.connect(Number(p), h === 'test.example' ? '127.0.0.1' : h, () => {
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.pipe(sock); sock.pipe(up);
      });
      up.on('error', () => sock.destroy());
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, seen }));
  });
}
function startSocks() {
  return new Promise((resolve) => {
    const srv = net.createServer((sock) => {
      let stage = 0; let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (stage === 0) {
          if (buf.length < 2) return; const n = buf[1]; if (buf.length < 2 + n) return;
          buf = buf.slice(2 + n); sock.write(Buffer.from([5, 2])); stage = 1;
        } else if (stage === 1) {
          if (buf.length < 2) return; const ul = buf[1]; if (buf.length < 2 + ul + 1) return;
          const u = buf.slice(2, 2 + ul).toString(); const pl = buf[2 + ul];
          if (buf.length < 3 + ul + pl) return;
          const pw = buf.slice(3 + ul, 3 + ul + pl).toString(); buf = buf.slice(3 + ul + pl);
          if (u !== 'user' || pw !== 'pass123') { sock.end(Buffer.from([1, 1])); return; }
          sock.write(Buffer.from([1, 0])); stage = 2;
        } else if (stage === 2) {
          if (buf.length < 4) return; const atyp = buf[3]; let host; let off;
          if (atyp === 1) { if (buf.length < 10) return; host = [...buf.slice(4, 8)].join('.'); off = 8; }
          else if (atyp === 3) { const l = buf[4]; if (buf.length < 5 + l + 2) return; host = buf.slice(5, 5 + l).toString(); off = 5 + l; }
          else { sock.destroy(); return; }
          const port = buf.readUInt16BE(off); const rest = buf.slice(off + 2);
          const up = net.connect(port, host === 'test.example' ? '127.0.0.1' : host, () => {
            sock.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
            if (rest.length) up.write(rest); up.pipe(sock); sock.pipe(up);
          });
          up.on('error', () => sock.destroy());
          stage = 3;
        }
      });
      sock.on('error', () => {});
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

async function main() {
  const echo = await startEcho();
  const hp = await startHttpProxy();
  const sp = await startSocks();
  console.log(`echo=${echo.port} httpProxy=${hp.port} socks5=${sp.port}`);

  // --- proxy check (real internet IP services through local auth proxies) ---
  const cases = [
    ['check HTTP auth', `127.0.0.1:${hp.port}:user:pass123`, true],
    ['check SOCKS5 auth', `socks5://user:pass123@127.0.0.1:${sp.port}`, true],
    ['check SOCKS5 pasted plain (auto-detect)', `127.0.0.1:${sp.port}:user:pass123`, true],
    ['check HTTP pasted as socks5 (auto-detect)', `socks5://user:pass123@127.0.0.1:${hp.port}`, true],
    ['check wrong password rejected', `127.0.0.1:${hp.port}:user:WRONG`, false],
    ['check unreachable rejected', '127.0.0.1:59999:user:pass', false],
  ];
  for (const [name, p, shouldPass] of cases) {
    const t = Date.now();
    try {
      const r = await checkProxy(p);
      record(name, shouldPass, `ip=${r.ip} country=${r.country} city=${r.city} isp=${r.isp} ${Date.now() - t}ms${r.detectedScheme ? ' detected=' + r.detectedScheme : ''}`);
    } catch (e) {
      record(name, !shouldPass, `${e.message} (${Date.now() - t}ms)`);
    }
  }

  // --- relay: two sequential plain-HTTP requests on ONE connection ---
  for (const [label, upstream] of [
    ['relay HTTP upstream, reused connection', `http://user:pass123@127.0.0.1:${hp.port}`],
    ['relay SOCKS5 upstream, reused connection', `socks5://user:pass123@127.0.0.1:${sp.port}`],
  ]) {
    const relay = await startRelay(parseProxy(upstream));
    const before = echo.seen.length;
    const bodies = await new Promise((resolve, reject) => {
      const sock = net.connect(relay.port, '127.0.0.1');
      let data = ''; let sent = 0;
      const timer = setTimeout(() => reject(new Error('relay test timeout: ' + data.slice(0, 200))), 10000);
      sock.on('connect', () => {
        sock.write(`GET http://test.example:${echo.port}/one HTTP/1.1\r\nHost: test.example:${echo.port}\r\nConnection: keep-alive\r\n\r\n`);
        sent = 1;
      });
      sock.on('data', (c) => {
        data += c.toString();
        const count = (data.match(/Testland/g) || []).length;
        if (count === 1 && sent === 1) {
          sent = 2;
          sock.write(`GET http://test.example:${echo.port}/two HTTP/1.1\r\nHost: test.example:${echo.port}\r\nConnection: close\r\n\r\n`);
        } else if (count >= 2) { clearTimeout(timer); sock.destroy(); resolve(data); }
      });
      sock.on('error', reject);
    }).catch((e) => 'ERROR ' + e.message);
    const hits = echo.seen.slice(before).map((x) => x.url);
    record(label, hits.includes('/one') && hits.includes('/two'), `origin saw ${JSON.stringify(hits)}`);
    await relay.close();
  }

  // --- kernel launch through proxy, fingerprint values ---
  const kernel = process.env.ANTIDETECT_KERNEL ||
    path.join(__dirname, '..', '..', 'kernel', 'ungoogled-chromium-150.0.7871.186-1-x86_64_linux', 'chrome');
  if (!fs.existsSync(kernel)) { record('kernel present', false, kernel); finish(echo, hp, sp); return; }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-e2e-'));
  const launcher = new Launcher({ kernelPath: kernel, dataDir });
  const mkProfile = (id, seed, proxy) => ({
    id, name: id, number: 1, proxy, proxyType: 'proxy', startupUrl: 'about:blank',
    fingerprint: {
      seed, platform: 'windows', platformVersion: '15.0.0', brand: 'Chrome', brandVersion: '150.0.7871.186',
      hardwareConcurrency: 8, deviceMemory: 8, screen: '1920x1080', timezone: 'Asia/Dhaka',
      language: 'en-US', acceptLanguage: 'en-US,en', webrtc: 'proxy-only', kernelVersion: '150.0.7871.186',
      geo: { mode: 'off' },
    },
  });
  const fps = {};
  for (const [id, seed, proxy] of [
    ['p1', 111111, `http://user:pass123@127.0.0.1:${hp.port}`],
    ['p2', 987654, `socks5://user:pass123@127.0.0.1:${sp.port}`],
  ]) {
    const debugPort = await freePort();
    await launcher.launch(mkProfile(id, seed, proxy), {
      debugPort, url: 'about:blank',
      extraArgs: ['--headless=new', '--disable-gpu', '--no-sandbox'],
    });
    const client = await pageClient(debugPort);
    await client.send('Page.enable');
    await client.send('Page.navigate', { url: `http://test.example:${echo.port}/page` });
    await new Promise((r) => setTimeout(r, 2500));
    const expr = `(async () => {
      const out = { ua: navigator.userAgent, platform: navigator.platform, langs: navigator.languages,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone, hwc: navigator.hardwareConcurrency,
        title: document.title, body: document.body ? document.body.innerText.slice(0,80) : '' };
      const c = document.createElement('canvas'); c.width=200; c.height=50;
      const x = c.getContext('2d'); x.font='16px Arial'; x.fillText('AntiDetect Browser fingerprint', 2, 20);
      out.canvas = c.toDataURL().slice(-40);
      try { const gl = document.createElement('canvas').getContext('webgl');
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        out.webgl = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'n/a'; } catch(e) { out.webgl = 'err'; }
      try { const r = await fetch('https://api64.ipify.org?format=json'); out.exitIp = (await r.json()).ip; }
      catch(e) { out.exitIp = 'fetch-failed: ' + e.message; }
      out.ice = await new Promise((res) => { const cand = [];
        try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
          pc.createDataChannel('x');
          pc.onicecandidate = (e) => { if (e.candidate) cand.push(e.candidate.candidate); };
          pc.createOffer().then((o) => pc.setLocalDescription(o));
          setTimeout(() => res(cand), 3500);
        } catch(e) { res(['err:' + e.message]); } });
      return out;
    })()`;
    const { result, exceptionDetails } = await client.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) record(`kernel ${id} evaluate`, false, JSON.stringify(exceptionDetails).slice(0, 300));
    else {
      fps[id] = result.value;
      record(`kernel ${id} via proxy`, /Testland/.test(result.value.body) && !!result.value.exitIp && !/failed/.test(result.value.exitIp),
        `body=${JSON.stringify(result.value.body)} exitIp=${result.value.exitIp}`);
      record(`kernel ${id} fingerprint`, /Windows NT/.test(result.value.ua) && result.value.tz === 'Asia/Dhaka' &&
        JSON.stringify(result.value.langs) === '["en-US","en"]',
        `ua=${result.value.ua.slice(0, 60)} tz=${result.value.tz} langs=${JSON.stringify(result.value.langs)} hwc=${result.value.hwc} webgl=${result.value.webgl}`);
      const hostCands = (result.value.ice || []).filter((c) => / typ host/.test(c));
      record(`kernel ${id} WebRTC no host leak`, hostCands.length === 0, `candidates=${JSON.stringify(result.value.ice)}`);
    }
    client.close();
    await launcher.stop(id);
  }
  if (fps.p1 && fps.p2) {
    record('two profiles different canvas/WebGL', fps.p1.canvas !== fps.p2.canvas || fps.p1.webgl !== fps.p2.webgl,
      `p1 webgl=${fps.p1.webgl} | p2 webgl=${fps.p2.webgl}`);
  }
  finish(echo, hp, sp);
}
function finish(echo, hp, sp) {
  const failed = results.filter((r) => !r.ok);
  console.log(`\nE2E: ${results.length - failed.length}/${results.length} passed`);
  fs.writeFileSync(path.join(__dirname, '..', '..', 'e2e-evidence.json'),
    JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
  echo.srv.close(); hp.srv.close(); sp.srv.close();
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error('E2E crashed:', e); process.exit(2); });
