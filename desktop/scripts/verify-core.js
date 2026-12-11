'use strict';
/* Kernel verification (Linux): mobile emulation + whoer/ip8 crash check.
 * Launches the real fingerprint kernel headless with the exact
 * buildLaunchArgs + inject + applyCdpEmulation path main.js uses.
 * Usage: node scripts/verify-core.js [kernelPath]
 * Evidence JSON + screenshots land in /tmp/antidetect-verify/. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Launcher, freePort, applyCdpEmulation } = require('../src/core/launch');
const { buildInjectScript } = require('../src/core/inject');
const { pageClient, browserClient } = require('../src/core/cdp');
const { randomFingerprint, resolveConsistency } = require('../src/core/fingerprint');

const kernelPath = process.argv[2]
  || path.join(__dirname, '..', '..', 'kernel', 'ungoogled-chromium-150.0.7871.186-1-x86_64_linux', 'chrome');
const outDir = '/tmp/antidetect-verify';
fs.mkdirSync(outDir, { recursive: true });

const PROBE = `(() => ({
  href: location.href, title: document.title,
  userAgent: navigator.userAgent, platform: navigator.platform,
  vendor: navigator.vendor, maxTouchPoints: navigator.maxTouchPoints,
  touch: 'ontouchstart' in window,
  screenW: screen.width, screenH: screen.height,
  innerW: window.innerWidth, innerH: window.innerHeight,
  dpr: window.devicePixelRatio,
  orientation: screen.orientation && screen.orientation.type,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  tzOffsetMin: new Date().getTimezoneOffset(),
  cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory,
  webglVendor: (() => { try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null;
  } catch (e) { return 'error'; } })(),
  doNotTrack: navigator.doNotTrack,
  uaData: navigator.userAgentData ? {
    mobile: navigator.userAgentData.mobile,
    platform: navigator.userAgentData.platform,
    brands: navigator.userAgentData.brands,
  } : null,
  webgl: (() => { try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'masked';
  } catch (e) { return 'error:' + e.message; } })(),
  bodyStart: (document.body ? document.body.innerText : '').slice(0, 300),
}))()`;

async function runCase(name, fingerprint, url, { screenshot = false } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-verify-'));
  const launcher = new Launcher({ kernelPath, dataDir });
  // VM egress requires an authenticated proxy from the environment;
  // route the kernel through AntiDetect Browser's own relay with it (never logged)
  // so external sites are reachable exactly like a proxied profile.
  const egress = process.env.HTTPS_PROXY || process.env.https_proxy || '';
  const profile = { id: name, name, proxy: egress, fingerprint: resolveConsistency(fingerprint).fingerprint };
  const debugPort = await freePort();
  const result = { name, url };
  try {
    const entry = await launcher.launch(profile, {
      debugPort, url: 'about:blank',
      extraArgs: ['--headless=new', '--no-sandbox', '--ignore-certificate-errors'], // VM egress MITM cert; harness only
    });
    result.pid = entry.proc.pid;
    const pc = await pageClient(debugPort, { timeoutMs: 30000 });
    await pc.send('Page.enable', {});
    if (result.emulation === undefined && false) {} // placeholder
    const script = buildInjectScript(profile, {});
    if (script) await pc.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
    result.emulation = await applyCdpEmulation(pc, undefined, profile);
    // Geolocation grant (per-origin, before navigation) like main.js.
    // The granting browser client must STAY OPEN until after the geo
    // check: closing its WebSocket revokes the grant (verified).
    let grantClient = null;
    if (result.emulation && result.emulation.geo) {
      try {
        for (let i = 0; i < 40 && !grantClient; i++) { try { grantClient = await browserClient(debugPort); } catch { await new Promise((r) => setTimeout(r, 500)); } }
        if (grantClient) await grantClient.send('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['geolocation'] }).catch(() => {});
      } catch {}
    }
    await pc.send('Page.navigate', { url });
    const deadline = Date.now() + 45000;
    let probe = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const r = await pc.send('Runtime.evaluate', {
          expression: `document.readyState + '|' + location.href`, returnByValue: true,
        });
        const v = r && r.result && r.result.value;
        if (v && v.startsWith('complete|') && !v.endsWith('about:blank')) break;
      } catch { /* renderer busy/crashed — keep polling until deadline */ }
    }
    await new Promise((r) => setTimeout(r, 3000)); // let fingerprint scripts run
    let ev = await pc.send('Runtime.evaluate', { expression: PROBE, returnByValue: true });
    let probe0 = ev && ev.result && ev.result.value;
    if (probe0 && /security verification|Just a moment/i.test(probe0.title || '') || (probe0 && /security verification/i.test(probe0.bodyStart || ''))) {
      await new Promise((r) => setTimeout(r, 30000)); // Cloudflare bot-check may clear
      ev = await pc.send('Runtime.evaluate', { expression: PROBE, returnByValue: true });
    }
    probe = ev && ev.result && ev.result.value;
    result.probe = probe;
    result.rendererAlive = !!probe;
    // navigator.geolocation (permission granted like main.js does)
    if (result.emulation && result.emulation.geo) {
      try {
        const g = await pc.send('Runtime.evaluate', {
          expression: `new Promise((res) => { const t = setTimeout(() => res({ error: 'timeout' }), 8000); navigator.geolocation.getCurrentPosition((p) => { clearTimeout(t); res({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }); }, (e) => { clearTimeout(t); res({ error: e.message || e.code }); }); })`,
          awaitPromise: true, returnByValue: true,
        });
        result.geoPosition = g && g.result && g.result.value;
      } catch (e) { result.geoPosition = { error: e.message }; }
    }
    result.awSnap = !!(probe && /aw, snap/i.test(probe.bodyStart || ''));
    result.procExitCode = entry.proc.exitCode;
    if (screenshot) {
      try {
        const shot = await pc.send('Page.captureScreenshot', { format: 'png' });
        if (shot && shot.data) {
          result.screenshot = path.join(outDir, `${name}.png`);
          fs.writeFileSync(result.screenshot, Buffer.from(shot.data, 'base64'));
        }
      } catch (e) { result.screenshotError = e.message; }
    }
    pc.close();
    if (grantClient) grantClient.close();
  } catch (e) {
    result.error = e.message;
    if (typeof grantClient !== 'undefined' && grantClient) grantClient.close();
  } finally {
    await launcher.stopAll().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return result;
}

(async () => {
  if (!fs.existsSync(kernelPath)) {
    console.error(`kernel not found: ${kernelPath}`);
    process.exit(2);
  }
  const results = [];
  // Named device models (dataset shape): model + screen + DPR applied.
  results.push(await runCase('iphone-15-pro',
    { ...randomFingerprint(), platform: 'iphone', platformVersion: '17.4', deviceModel: 'iPhone 15 Pro', screen: '393x852', devicePixelRatio: 3, doNotTrack: true },
    'https://example.com/', { screenshot: true }));
  results.push(await runCase('galaxy-s24',
    { ...randomFingerprint(), platform: 'android', platformVersion: '14', deviceModel: 'Galaxy S24', screen: '360x780', devicePixelRatio: 3 },
    'https://example.com/', { screenshot: true }));
  // (c) custom timezone/geo: Europe/Berlin must show exactly, ignoring exit IP.
  results.push(await runCase('windows-custom-tz',
    { ...randomFingerprint(), platform: 'windows', platformVersion: '10.0.0', timezone: 'Europe/Berlin', timezoneMode: 'custom', language: 'de-DE', languageMode: 'custom', geoMode: 'custom', geo: { mode: 'custom', latitude: 52.52, longitude: 13.405 } },
    'https://example.com/', { screenshot: true }));
  results.push(await runCase('windows-geo-test',
    { ...randomFingerprint(), platform: 'windows', platformVersion: '10.0.0', timezone: 'America/Los_Angeles', timezoneMode: 'custom', geoMode: 'custom', geo: { mode: 'custom', latitude: 34.0522, longitude: -118.2437 } },
    'https://browserleaks.com/geo', { screenshot: true }));
  results.push(await runCase('windows-dpr2',
    { ...randomFingerprint(), platform: 'windows', platformVersion: '10.0.0', screen: '1920x1080', devicePixelRatio: 2 },
    'https://example.com/', { screenshot: true }));
  results.push(await runCase('windows-whoer',
    { ...randomFingerprint(), platform: 'windows', platformVersion: '10.0.0' },
    'https://whoer.net/', { screenshot: true }));
  results.push(await runCase('windows-browserscan',
    { ...randomFingerprint(), platform: 'windows', platformVersion: '10.0.0' },
    'https://browserscan.net/', { screenshot: true }));
  results.push(await runCase('windows-ip8',
    { ...randomFingerprint(), platform: 'windows', platformVersion: '10.0.0' },
    'https://ip8.com/', { screenshot: true }));
  const file = path.join(outDir, 'evidence.json');
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  console.log(`evidence: ${file}`);
})().catch((e) => { console.error(e); process.exit(1); });
