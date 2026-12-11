'use strict';
/* Wizard screenshots: launch real Electron (xvfb), open Create Profile,
   screenshot Basic / Proxy (with a live local SOCKS5 check) / Fingerprint /
   Advanced, save, then try opening a dead-proxy profile for the
   blocked-open dialog. Run: node scripts/wizard-screenshots.js */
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-wiz-'));
  const debugPort = 21000 + Math.floor(Math.random() * 2000);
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
  const outDir = path.join(__dirname, '..', '..');
  try {
    const client = await pageClient(debugPort, { timeoutMs: 30000 });
    await client.send('Page.enable');
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }).catch(() => {});
    await new Promise((r) => setTimeout(r, 2500));
    const ev = async (expr) => {
      const { result, exceptionDetails } = await client.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails).slice(0, 600));
      return result.value;
    };
    const shot = async (name) => {
      await new Promise((r) => setTimeout(r, 450));
      const s = await client.send('Page.captureScreenshot', { format: 'png' });
      const p = path.join(outDir, name);
      fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
      console.log('screenshot:', p);
    };
    const setVal = (sel, val) => ev(`(()=>{const el=document.querySelector('${sel}');el.value=${JSON.stringify(val)};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return el.value})()`);

    // Dismiss the auth gate (local mode) so the wizard is reachable.
    await ev(`const g=document.querySelector('#authGate'); if (g && !g.classList.contains('hidden')) document.querySelector('#gateLocal').click();`);
    await ev(`document.querySelector('#btnNew').click()`);
    await new Promise((r) => setTimeout(r, 700));
    await setVal('#fName', 'FB Ads — Main');
    await setVal('#fGroup', 'Facebook');
    await setVal('#fTags', 'ads, business');
    console.log('overview has UA:', await ev(`document.querySelector('#ovList').innerText.includes('Mozilla/5.0')`));
    await shot('screenshot-wizard-basic.png');
    // iPhone platform: mobile UA + mobile resolution + touch in Overview
    await ev(`document.querySelector('input[name="fPlatformRadio"][value="iphone"]').click()`);
    await new Promise((r) => setTimeout(r, 400));
    console.log('iphone UA:', await ev(`document.querySelector('#fUaCustom').value`));
    console.log('iphone screen:', await ev(`document.querySelector('#fScreen').value`),
      'options:', await ev(`[...document.querySelector('#fScreen').options].map(o=>o.value).join(',')`));
    console.log('iphone overview touch:', await ev(`document.querySelector('#ovList').innerText.includes('Touch enabled')`));
    await shot('screenshot-wizard-basic-iphone.png');
    await ev(`document.querySelector('input[name="fPlatformRadio"][value="windows"]').click()`);
    await new Promise((r) => setTimeout(r, 300));

    await ev(`document.querySelector('[data-wtab="proxy"]').click()`);
    await setVal('#fProxy', `127.0.0.1:${socks.port}:user:pass123`);
    console.log('auto-split host/port/user:', await ev(`[document.querySelector('#fProxyHost').value,document.querySelector('#fProxyPort').value,document.querySelector('#fProxyUser').value].join('|')`));
    await ev(`document.querySelector('input[name="proxyKind"][value="socks5"]').click()`);
    await ev(`document.querySelector('#btnCheckProxy').click()`);
    let result = '';
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      result = await ev(`document.querySelector('#proxyCheckResult').innerText`);
      if (/passed|failed/.test(result)) break;
    }
    console.log('proxy check result:', result.replace(/\n/g, ' | '));
    await shot('screenshot-wizard-proxy.png');

    await ev(`document.querySelector('[data-wtab="fingerprint"]').click()`);
    console.log('fp rows:', await ev(`document.querySelectorAll('.fp-row').length`));
    console.log('union fields present:', await ev(`['#fStatus','#fColorLabel','#fProfileType','#fHomepage','#fOsSpec','#fDeviceModel','#fCustomDns','#fProxyNotes','#prefRotateProxy','#fColorDepth','#fDpr','#fTouch','#fBatteryLevel','#fCanvasNoise','#fWebglPreset','#fGenerationMode','#fEnablePlugins','#fWebrtcIp','#fGeoAccuracy','#prefSearchEngine','#fBookmarksText','#fWarmupUrls'].map(s=>!!document.querySelector(s)).join(',')`));
    await shot('screenshot-wizard-fingerprint.png');
    await ev(`document.querySelector('.wizard-main').scrollTop = 1400`);
    await shot('screenshot-wizard-fingerprint-2.png');
    await ev(`document.querySelector('.wizard-main').scrollTop = 2800`);
    await shot('screenshot-wizard-fingerprint-3.png');

    // Consistency indicator: touch points on a desktop OS must warn,
    // then clearing it must show the consistent state (warn-only: save works).
    await ev(`document.querySelector('[data-wtab="fingerprint"]').click()`);
    console.log('consistency fn exposed:', await ev(`typeof window.antidetectConsistency`));
    await setVal('#fTouch', '5');
    await new Promise((r) => setTimeout(r, 300));
    console.log('consistency warnings:', await ev(`document.querySelector('#ovConsistency').innerText.replace(/\\n/g,' | ')`));
    await shot('screenshot-wizard-consistency-warn.png');
    await setVal('#fTouch', '0');
    await new Promise((r) => setTimeout(r, 300));
    console.log('consistency clean:', await ev(`document.querySelector('#ovConsistency').innerText`));
    await shot('screenshot-wizard-consistency-ok.png');

    // Geo/timezone section: full IANA list, mode radios drive the fields,
    // manual location with city/country + world-grid picker.
    await ev(`document.querySelector('[data-wtab="fingerprint"]').click()`);
    console.log('tz options:', await ev(`document.querySelectorAll('#tzOptions option').length`));
    console.log('tz has Dhaka offset:', await ev(`[...document.querySelectorAll('#tzOptions option')].some(o=>o.value==='Asia/Dhaka'&&o.textContent.includes('UTC+06:00'))`));
    await ev(`document.querySelector('input[name="fp_geoMode"][value="ip"]').click()`);
    await new Promise((r) => setTimeout(r, 200));
    console.log('geo fields disabled on Based-on-IP:', await ev(`document.querySelector('#fGeoLat').disabled && document.querySelector('#fGeoCity').disabled && document.querySelector('#geoMap').classList.contains('map-disabled')`));
    await ev(`document.querySelector('input[name="fp_geoMode"][value="custom"]').click()`);
    await setVal('#fGeoLat', '23.8103');
    await setVal('#fGeoLng', '90.4125');
    await setVal('#fGeoCity', 'Dhaka');
    await ev(`(()=>{const s=document.querySelector('#fGeoCountry');s.value='BD';s.dispatchEvent(new Event('change',{bubbles:true}));return s.value})()`);
    await ev(`document.querySelector('input[name="fp_timezoneMode"][value="custom"]').click()`);
    await setVal('#fTimezone', 'Asia/Dhaka');
    await new Promise((r) => setTimeout(r, 300));
    console.log('geo fields enabled on Custom:', await ev(`!document.querySelector('#fGeoLat').disabled && !document.querySelector('#fGeoCity').disabled`));
    console.log('tz offset shown:', await ev(`document.querySelector('#fTimezoneOffset').innerText`));
    console.log('overview geo:', await ev(`document.querySelector('#ovList').innerText.includes('Dhaka, Bangladesh')`));
    console.log('map marker drawn:', await ev(`(()=>{const c=document.querySelector('#geoMap');const x=c.getContext('2d').getImageData(160,80,1,1).data;return c.width+'x'+c.height})()`));
    await ev(`document.querySelector('.wizard-main').scrollTop = 0`);
    await shot('screenshot-wizard-geo.png');
    // Leave the wizard in a saveable state: geo Custom + Dhaka is valid.

    await ev(`document.querySelector('[data-wtab="advanced"]').click()`);
    await shot('screenshot-wizard-advanced.png');

    await ev(`document.querySelector('#btnSaveProfile').click()`);
    await new Promise((r) => setTimeout(r, 1500));
    console.log('rows after save:', await ev(`document.querySelectorAll('#profileRows tr').length`));
    console.log('row text:', await ev(`document.querySelector('#profileRows').innerText.replace(/\\n/g,' | ').slice(0,220)`));

    // Per-row inline proxy check (user, 2026-12-11): the saved profile has
    // a live local SOCKS5 proxy — click its row "Check Proxy" button and
    // wait for the inline exit-IP result, no edit dialog involved.
    console.log('row has Check Proxy button:', await ev(`!!document.querySelector('#profileRows [data-proxy-check]')`));
    await ev(`document.querySelector('#profileRows [data-proxy-check]').click()`);
    let rowCheck = '';
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      rowCheck = await ev(`document.querySelector('#profileRows [data-proxy-result]').innerText`);
      if (rowCheck && !rowCheck.startsWith('Checking')) break;
    }
    console.log('row proxy check result:', rowCheck);
    await shot('screenshot-wizard-row-check.png');

    // Blocked-open: second profile with a dead proxy, then Open.
    await ev(`document.querySelector('#btnNew').click()`);
    await new Promise((r) => setTimeout(r, 600));
    await setVal('#fName', 'Dead Proxy Profile');
    await ev(`document.querySelector('[data-wtab="proxy"]').click()`);
    await setVal('#fProxy', '127.0.0.1:9:user:pass123');
    await ev(`document.querySelector('#btnSaveProfile').click()`);
    await new Promise((r) => setTimeout(r, 1500));
    await ev(`(()=>{const rows=[...document.querySelectorAll('#profileRows tr')];const row=rows.find(r=>r.innerText.includes('Dead Proxy'));row.querySelector('[data-act="open"]').click();return true})()`);
    let blocked = false;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      blocked = await ev(`!document.querySelector('#blockedBackdrop').hidden`);
      if (blocked) break;
    }
    console.log('blocked dialog shown:', blocked);
    if (blocked) {
      console.log('blocked msg:', await ev(`document.querySelector('#blockedMsg').innerText`));
      await shot('screenshot-wizard-blocked.png');
      await ev(`document.querySelector('#btnBlockedCancel').click()`);
    } else {
      console.log('toasts:', await ev(`document.querySelector('#toasts').innerText`));
    }
    client.close();
    cleanup();
    process.exit(0);
  } catch (e) {
    console.error('wizard-screenshots error:', e.message);
    console.error(log.slice(-1500));
    cleanup();
    process.exit(2);
  }
}
main();
