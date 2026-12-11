'use strict';
/* UI end-to-end: launch real Electron app (xvfb), create profile in the UI,
   set a SOCKS5 proxy pasted as host:port:user:pass, click Check, verify the
   result line, save, screenshot. Run: node scripts/ui-e2e.js */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { pageClient } = require('../src/core/cdp');

function startSocks() {
  return new Promise((resolve) => {
    const srv = net.createServer((sock) => {
      let stage = 0; let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (stage === 0) { if (buf.length < 2) return; const n = buf[1]; if (buf.length < 2 + n) return; buf = buf.slice(2 + n); sock.write(Buffer.from([5, 2])); stage = 1; }
        else if (stage === 1) {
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
          const up = net.connect(port, host, () => {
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
  const socks = await startSocks();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-ui-'));
  const debugPort = 19000 + Math.floor(Math.random() * 2000);
  const electron = path.join(__dirname, '..', 'node_modules', '.bin', 'electron');
  const proc = spawn('xvfb-run', ['-a', electron, '.', '--no-sandbox', `--remote-debugging-port=${debugPort}`], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, ANTIDETECT_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const cleanup = () => { try { process.kill(-proc.pid, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch {} } socks.srv.close(); };
  try {
    const client = await pageClient(debugPort, { timeoutMs: 30000 });
    await client.send('Page.enable');
    await new Promise((r) => setTimeout(r, 2500));
    const ev = async (expr) => {
      const { result, exceptionDetails } = await client.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails).slice(0, 400));
      return result.value;
    };
    console.log('title:', await ev('document.title'));
    await ev(`document.querySelector('#btnNew').click()`);
    await new Promise((r) => setTimeout(r, 600));
    await ev(`document.querySelector('#fName').value = 'Proxy Test Profile'`);
    await ev(`document.querySelector('#fProxy').value = '127.0.0.1:${socks.port}:user:pass123'`);
    await ev(`document.querySelector('#btnCheckProxy').click()`);
    let result = '';
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      result = await ev(`document.querySelector('#proxyCheckResult').textContent`);
      if (/✓|✕/.test(result)) break;
    }
    console.log('proxy check result:', result);
    console.log('proxy field after check:', await ev(`document.querySelector('#fProxy').value`));
    console.log('scheme select after check:', await ev(`document.querySelector('#fProxyScheme').value`));
    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    const shotPath = path.join(__dirname, '..', '..', 'screenshot-proxy-check.png');
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
    console.log('screenshot:', shotPath);
    await ev(`document.querySelector('#btnSaveProfile').click()`);
    await new Promise((r) => setTimeout(r, 1200));
    const rows = await ev(`document.querySelectorAll('#profileRows tr').length`);
    const rowText = await ev(`(document.querySelector('#profileRows')||{}).innerText || ''`);
    console.log('profile rows:', rows, JSON.stringify(rowText.slice(0, 200)));
    const ok = /✓ Exit IP/.test(result) && rows >= 1;
    console.log(ok ? 'UI-E2E PASS' : 'UI-E2E FAIL');
    client.close();
    cleanup();
    process.exit(ok ? 0 : 1);
  } catch (e) {
    console.error('UI-E2E error:', e.message);
    console.error(log.slice(-1500));
    cleanup();
    process.exit(2);
  }
}
main();
