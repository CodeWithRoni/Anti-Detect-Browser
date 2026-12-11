'use strict';
/* Proxy error taxonomy, real-IP leak gate, launch-flag and mobile
 * emulation tests. Local mock servers only — no real proxies. */
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { checkProxy, classifySocketError, parseProxy } = require('../src/core/proxy');
const {
  buildLaunchArgs, mobileEmulation, classifyProxyConfig, enforceProxyGate, proxyGateError,
} = require('../src/core/launch');
const { randomFingerprint, applyCountry, applyExitGeo, effectiveGeo, resolveConsistency, checkFingerprintConsistency, findDevicePreset } = require('../src/core/fingerprint');
const { buildInjectScript } = require('../src/core/inject');

function startServer(onSocket) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const server = net.createServer((sock) => {
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
      sock.on('error', () => {});
      onSocket(sock);
    });
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      port: server.address().port,
      close: () => { for (const s of sockets) s.destroy(); server.close(); },
    }));
  });
}
const HTTPS_EP = [{ url: 'https://ip-check.invalid/', parse: (j) => (j && j.ip ? { ip: j.ip } : null) }];

test('proxy taxonomy: silent server (accepts TCP, never replies) = whitelist message, both protocols', async () => {
  const silent = await startServer(() => { /* never reply */ });
  try {
    const started = Date.now();
    const err = await checkProxy(`127.0.0.1:${silent.port}:user:pass`, {
      timeoutMs: 2600, silenceMs: 900, endpoints: HTTPS_EP,
    }).then(() => null, (e) => e);
    assert.ok(err, 'must reject');
    assert.strictEqual(err.code, 'PROXY_NO_RESPONSE');
    assert.match(err.message, /HTTP: no response \(IP not whitelisted/);
    assert.match(err.message, /SOCKS5: no response \(IP not whitelisted/);
    assert.match(err.message, /whitelisted in the provider panel/);
    assert.doesNotMatch(err.message, /unexpected response/i);
    assert.strictEqual(err.attempts.length, 2);
    assert.ok(Date.now() - started < 5000, 'bounded by budget');
  } finally { silent.close(); }
});

test('proxy taxonomy: connection refused, both protocols reported', async () => {
  const probe = await startServer(() => {});
  const port = probe.port;
  probe.close();
  await new Promise((r) => setTimeout(r, 50));
  const err = await checkProxy(`127.0.0.1:${port}`, { timeoutMs: 4000, endpoints: HTTPS_EP })
    .then(() => null, (e) => e);
  assert.strictEqual(err.code, 'PROXY_REFUSED');
  assert.match(err.message, /HTTP: connection refused; SOCKS5: connection refused/);
});

test('proxy taxonomy: DNS failure classification', () => {
  const proxy = parseProxy('no-such-host.invalid:8080');
  const err = classifySocketError(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }), proxy, {});
  assert.strictEqual(err.code, 'PROXY_DNS_FAIL');
  assert.match(err.message, /host not found/i);
  const tcp = classifySocketError(Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }), proxy, { connected: false });
  assert.strictEqual(tcp.code, 'PROXY_TCP_TIMEOUT');
});

test('proxy taxonomy: HTTP 407 wrong auth; auto-detect reports both attempts', async () => {
  const srv = await startServer((sock) => {
    sock.on('data', () => sock.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\n\r\n'));
  });
  try {
    const err = await checkProxy(`127.0.0.1:${srv.port}:user:wrong`, {
      timeoutMs: 4000, endpoints: HTTPS_EP, autoDetect: false,
    }).then(() => null, (e) => e);
    assert.strictEqual(err.code, 'PROXY_AUTH_FAILED');
    assert.match(err.message, /407/);
    assert.match(err.message, /wrong username\/password/);

    const both = await checkProxy(`127.0.0.1:${srv.port}:user:wrong`, {
      timeoutMs: 4000, endpoints: HTTPS_EP,
    }).then(() => null, (e) => e);
    assert.match(both.message, /HTTP: authentication failed/);
    assert.match(both.message, /SOCKS5: not SOCKS5/);
    assert.strictEqual(both.attempts.length, 2);
  } finally { srv.close(); }
});

test('proxy taxonomy: SOCKS5 wrong auth and invalid greeting', async () => {
  const srv = await startServer((sock) => {
    let stage = 0;
    sock.on('data', (d) => {
      if (stage === 0) { stage = 1; sock.write(Buffer.from([0x05, 0x02])); }
      else if (stage === 1) { stage = 2; sock.write(Buffer.from([0x01, 0x01])); } // auth failed
    });
  });
  try {
    const err = await checkProxy(`socks5://user:wrong@127.0.0.1:${srv.port}`, {
      timeoutMs: 4000, endpoints: HTTPS_EP, autoDetect: false,
    }).then(() => null, (e) => e);
    assert.strictEqual(err.code, 'PROXY_AUTH_FAILED');
    assert.match(err.message, /SOCKS5 authentication failed/);
  } finally { srv.close(); }

  const junk = await startServer((sock) => {
    sock.on('data', () => sock.end('HELLO THIS IS NOT A PROXY\r\n\r\n'));
  });
  try {
    const err = await checkProxy(`127.0.0.1:${junk.port}`, {
      timeoutMs: 4000, endpoints: HTTPS_EP, autoDetect: false,
    }).then(() => null, (e) => e);
    assert.strictEqual(err.code, 'PROXY_INVALID_RESPONSE');
    assert.match(err.message, /not an HTTP proxy/);
  } finally { junk.close(); }
});

test('proxy taxonomy: CONNECT rejected with status', async () => {
  const srv = await startServer((sock) => {
    sock.on('data', () => sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  });
  try {
    const err = await checkProxy(`127.0.0.1:${srv.port}`, {
      timeoutMs: 4000, endpoints: HTTPS_EP, autoDetect: false,
    }).then(() => null, (e) => e);
    assert.strictEqual(err.code, 'PROXY_CONNECT_REJECTED');
    assert.match(err.message, /HTTP 403/);
  } finally { srv.close(); }
});

test('location auto-match: check returns city lat/lng + timezone; applyExitGeo uses them, custom stays pinned', async () => {
  const srv = await startServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      if (!buf.includes('\r\n\r\n')) return;
      const body = JSON.stringify({
        success: true, ip: '203.0.113.44', country: 'United States', country_code: 'US',
        city: 'Los Angeles', region: 'California', latitude: 34.0522, longitude: -118.2437,
        timezone: { id: 'America/Los_Angeles', abbr: 'PST' },
        connection: { isp: 'Test ISP' },
      });
      sock.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    });
  });
  try {
    const r = await checkProxy(`127.0.0.1:${srv.port}`, {
      timeoutMs: 8000, autoDetect: false,
      endpoints: [{ url: 'http://ipwho.test/', parse: require('../src/core/proxy').CHECK_ENDPOINTS[0].parse }],
    });
    assert.strictEqual(r.ip, '203.0.113.44');
    assert.strictEqual(r.city, 'Los Angeles');
    assert.strictEqual(r.latitude, 34.0522);
    assert.strictEqual(r.longitude, -118.2437);
    assert.strictEqual(r.timezone, 'America/Los_Angeles');

    const fp = applyExitGeo({
      timezone: 'Asia/Dhaka', timezoneMode: 'ip', language: 'bn-BD', languageMode: 'ip',
      geoMode: 'ip', geo: { mode: 'auto' },
    }, r);
    assert.strictEqual(fp.timezone, 'America/Los_Angeles', 'exit timezone beats capital (New York)');
    assert.strictEqual(fp.geo.latitude, 34.0522, 'city lat, not capital');
    assert.strictEqual(fp.geo.longitude, -118.2437);
    assert.strictEqual(fp.language, 'en-US');

    const pinned = applyExitGeo({
      timezone: 'Europe/Berlin', timezoneMode: 'custom', language: 'de-DE', languageMode: 'custom',
      geoMode: 'custom', geo: { mode: 'custom', latitude: 52.52, longitude: 13.405 },
    }, r);
    assert.strictEqual(pinned.timezone, 'Europe/Berlin', 'custom timezone exact');
    assert.strictEqual(pinned.language, 'de-DE');
    assert.deepStrictEqual([pinned.geo.latitude, pinned.geo.longitude], [52.52, 13.405], 'custom geo untouched');
  } finally { srv.close(); }
});

test('proxy check: empty-body / HTTP-error check service falls through to next endpoint', async () => {
  let hits = 0;
  const srv = await startServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      if (!buf.includes('\r\n\r\n')) return;
      hits += 1;
      if (buf.includes('empty.test')) { sock.end(); return; } // empty body
      if (buf.includes('error.test')) { sock.end('HTTP/1.1 500 Server Error\r\nContent-Length: 0\r\n\r\n'); return; }
      const body = JSON.stringify({ ip: '203.0.113.7', country: 'Testland', country_code: 'TS' });
      sock.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    });
  });
  try {
    const parse = (j) => (j && j.ip ? { ip: j.ip, country: j.country || '', countryCode: j.country_code || '', city: '', region: '', isp: '' } : null);
    const r = await checkProxy(`127.0.0.1:${srv.port}`, {
      timeoutMs: 8000, autoDetect: false,
      endpoints: [
        { url: 'http://empty.test/', parse },
        { url: 'http://error.test/', parse },
        { url: 'http://good.test/', parse },
      ],
    });
    assert.strictEqual(r.ip, '203.0.113.7');
    assert.strictEqual(r.country, 'Testland');
    assert.strictEqual(r.scheme, 'http');
    assert.ok(r.normalizedProxy.startsWith('http://127.0.0.1:'));
    assert.strictEqual(hits, 3);
  } finally { srv.close(); }
});

test('proxy check: all services empty => clear service error, never "unexpected response:"', async () => {
  const srv = await startServer((sock) => {
    sock.on('data', () => sock.end());
  });
  try {
    const err = await checkProxy(`127.0.0.1:${srv.port}`, {
      timeoutMs: 6000, autoDetect: false,
      endpoints: [{ url: 'http://empty.test/', parse: (j) => (j && j.ip ? { ip: j.ip } : null) }],
    }).then(() => null, (e) => e);
    assert.strictEqual(err.code, 'PROXY_SERVICE_ERROR');
    assert.match(err.message, /empty response/);
    assert.doesNotMatch(err.message, /unexpected response:\s*$/i);
  } finally { srv.close(); }
});

/* ---------------- real-IP leak gate ---------------- */

test('gate classification: every proxy type', () => {
  assert.deepStrictEqual(classifyProxyConfig({ proxyType: 'direct', proxy: '1.2.3.4:80' }), { configured: false, kind: 'direct' });
  assert.deepStrictEqual(classifyProxyConfig({ proxyType: 'none' }), { configured: false, kind: 'direct' });
  assert.deepStrictEqual(classifyProxyConfig({ proxyType: 'proxy', proxy: '' }), { configured: false, kind: 'direct' }, 'legacy no-proxy profile');
  assert.deepStrictEqual(classifyProxyConfig({}), { configured: false, kind: 'direct' });
  assert.strictEqual(classifyProxyConfig({ proxyType: 'manual', proxy: '' }).configured, true, 'half-filled manual blocks');
  assert.strictEqual(classifyProxyConfig({ proxy: '1.2.3.4:80' }).kind, 'manual');
  assert.strictEqual(classifyProxyConfig({ proxyType: 'library' }).configured, true);
  assert.strictEqual(classifyProxyConfig({ proxyId: 'abc' }).kind, 'library');
  assert.strictEqual(classifyProxyConfig({ proxyType: 'dynamic' }).configured, true);
  assert.strictEqual(classifyProxyConfig({ proxyType: 'ssh' }).configured, true);
});

test('gate: configured proxy + check failure blocks, cleans up, code PROXY_CHECK_FAILED', async () => {
  let cleaned = false;
  const err = await enforceProxyGate(
    { proxyType: 'manual', proxy: '1.2.3.4:8080' },
    {
      resolveProxy: async () => ({
        proxyOverride: 'http://1.2.3.4:8080', configured: true, kind: 'manual',
        cleanup: () => { cleaned = true; },
      }),
      checkProxyFn: async () => { throw Object.assign(new Error('no response (whitelist)'), { code: 'PROXY_NO_RESPONSE' }); },
    },
  ).then(() => null, (e) => e);
  assert.strictEqual(err.code, 'PROXY_CHECK_FAILED');
  assert.strictEqual(err.causeCode, 'PROXY_NO_RESPONSE');
  assert.match(err.message, /NOT opened, so your real IP stays hidden/);
  assert.strictEqual(cleaned, true);
});

test('gate: forceDirect is the only bypass and never resolves/checks', async () => {
  let called = false;
  const r = await enforceProxyGate(
    { proxyType: 'manual', proxy: '1.2.3.4:8080' },
    {
      forceDirect: true,
      resolveProxy: async () => { called = true; throw new Error('must not run'); },
      checkProxyFn: async () => { called = true; throw new Error('must not run'); },
    },
  );
  assert.strictEqual(r.proxyOverride, '');
  assert.strictEqual(called, false);
});

test('gate: direct profile opens without check; resolve failure stays blocked', async () => {
  let checked = false;
  const r = await enforceProxyGate(
    { proxyType: 'direct', proxy: '1.2.3.4:8080' },
    {
      resolveProxy: async () => ({ proxyOverride: '', configured: false, kind: 'direct', cleanup: null }),
      checkProxyFn: async () => { checked = true; },
    },
  );
  assert.strictEqual(r.proxyOverride, '');
  assert.strictEqual(checked, false);

  const err = await enforceProxyGate(
    { proxyType: 'dynamic', dynamicProxy: { url: 'https://x' } },
    {
      resolveProxy: async () => { throw proxyGateError('Proxy could not be prepared — profile NOT opened. Dynamic proxy fetch failed: HTTP 500'); },
      checkProxyFn: async () => { throw new Error('must not run'); },
    },
  ).then(() => null, (e) => e);
  assert.strictEqual(err.code, 'PROXY_CHECK_FAILED');
});

test('gate: success uses checked proxy and applies detected-scheme correction', async () => {
  const r = await enforceProxyGate(
    { proxyType: 'manual', proxy: '1.2.3.4:1080:u:p' },
    {
      resolveProxy: async () => ({ proxyOverride: 'http://u:p@1.2.3.4:1080', configured: true, kind: 'manual', cleanup: null, saveCorrected: true }),
      checkProxyFn: async (proxyStr, opts) => {
        assert.strictEqual(proxyStr, 'http://u:p@1.2.3.4:1080', 'checks the exact string that launches');
        assert.strictEqual(opts.autoDetect, true);
        return { ip: '203.0.113.9', country: 'X', detectedScheme: 'socks5', normalizedProxy: 'socks5://u:p@1.2.3.4:1080' };
      },
    },
  );
  assert.strictEqual(r.proxyOverride, 'socks5://u:p@1.2.3.4:1080');
  assert.strictEqual(r.exitInfo.ip, '203.0.113.9');
});

/* ---------------- launch args ---------------- */

const baseProfile = (fp = {}) => ({
  id: 'p', proxy: '',
  fingerprint: { seed: 42, platform: 'windows', platformVersion: '10.0.0', brand: 'Chrome', brandVersion: '150.0.7871.186', ...fp },
});

test('launch args: crashpad flags valid, win32 GPU stability, no invalid switches', () => {
  // whoer.net crash fix (2026-12-11): --disable-crashpad is NOT a real
  // Chromium 150 switch (absent from chrome/chrome.dll string tables) —
  // it was silently ignored, so it must not be passed. Forcing D3D11
  // (--use-angle=d3d11) is also gone: it disables ANGLE's backend
  // fallback on broken-D3D11 machines. --enable-unsafe-swiftshader only
  // permits the software-WebGL fallback when the GPU process dies.
  const win = buildLaunchArgs(baseProfile(), { userDataDir: '/d', platform: 'win32' });
  assert.ok(win.includes('--disable-breakpad'));
  assert.ok(!win.includes('--disable-crashpad'), '--disable-crashpad is not a real switch');
  assert.ok(!win.includes('--disable-crash-reporter'), 'not a switch in Chromium 150');
  assert.ok(!win.includes('--no-crashpad'), 'not a switch in Chromium 150');
  assert.ok(!win.includes('--use-angle=d3d11'), 'no forced ANGLE backend');
  assert.ok(win.includes('--disable-gpu-sandbox'));
  assert.ok(win.includes('--enable-unsafe-swiftshader'));
  assert.ok(!win.includes('--no-sandbox'), 'renderer sandbox stays on for real launches');
  const linux = buildLaunchArgs(baseProfile(), { userDataDir: '/d', platform: 'linux' });
  assert.ok(linux.includes('--disable-dev-shm-usage'));
  assert.ok(!linux.includes('--use-angle=d3d11'));
  const off = buildLaunchArgs(baseProfile({ hardwareAcceleration: 'off' }), { userDataDir: '/d', platform: 'win32' });
  assert.ok(off.includes('--disable-gpu'));
  assert.ok(!off.includes('--use-angle=d3d11'));
});

test('launch args: webrtc modes', () => {
  const cases = {
    replace: '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    'proxy-only': '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    disabled: '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    default: '--webrtc-ip-handling-policy=default_public_interface_only',
    real: '--webrtc-ip-handling-policy=default_public_and_private_interfaces',
  };
  for (const [mode, flag] of Object.entries(cases)) {
    const args = buildLaunchArgs(baseProfile({ webrtc: mode }), { userDataDir: '/d', platform: 'linux' });
    assert.ok(args.includes(flag), `${mode} -> ${flag}`);
  }
});

test('launch args: disable-spoofing mapping incl. noise/spoof synonyms and GPU conflict', () => {
  const real = buildLaunchArgs(baseProfile({
    canvas: 'real', audio: 'real', fonts: 'real', clientRects: 'real',
    webglImage: 'real', webglMetadata: 'real', webgpu: 'real',
  }), { userDataDir: '/d', platform: 'linux' });
  const spoofArg = real.find((a) => a.startsWith('--disable-spoofing='));
  assert.deepStrictEqual(spoofArg.split('=')[1].split(',').sort(), ['audio', 'canvas', 'clientrects', 'font', 'gpu']);

  // Canvas spoofing is FORCED OFF for every profile (whoer.net crash:
  // kernel canvas-noise readback crashes the renderer), so even an
  // all-noise profile gets --disable-spoofing=canvas — and nothing else.
  const noise = buildLaunchArgs(baseProfile({
    canvas: 'noise', audio: 'spoof', fonts: 'noise', clientRects: 'spoof',
    webglImage: 'noise', webglMetadata: 'noise', webgpu: 'noise',
  }), { userDataDir: '/d', platform: 'linux' });
  const noiseSpoof = noise.find((a) => a.startsWith('--disable-spoofing='));
  assert.strictEqual(noiseSpoof, '--disable-spoofing=canvas', 'canvas noise forced off; other spoofing stays on');

  const conflict = buildLaunchArgs(baseProfile({ webglImage: 'real', webglMetadata: 'noise' }),
    { userDataDir: '/d', platform: 'linux' });
  assert.strictEqual(conflict.find((a) => a.startsWith('--disable-spoofing=')), '--disable-spoofing=canvas', 'canvas forced off even in GPU conflict');

  const gpuOff = buildLaunchArgs(baseProfile({ webgpu: 'disabled' }), { userDataDir: '/d', platform: 'linux' });
  assert.ok(gpuOff.some((a) => a.startsWith('--disable-features=') && a.includes('WebGPU')));
});

test('launch args: timezone/language/resolution modes', () => {
  const off = buildLaunchArgs(baseProfile({
    timezone: 'Asia/Dhaka', timezoneMode: 'off',
    language: 'en-US', acceptLanguage: 'en-US,en', languageMode: 'off',
    screen: '1920x1080', resolutionMode: 'real',
  }), { userDataDir: '/d', platform: 'linux' });
  assert.ok(!off.some((a) => a.startsWith('--timezone=')));
  assert.ok(!off.some((a) => a.startsWith('--lang=')));
  assert.ok(!off.some((a) => a.startsWith('--window-size=')));

  const custom = buildLaunchArgs(baseProfile({
    timezone: 'Europe/Berlin', timezoneMode: 'custom',
    language: 'de-DE', languageMode: 'custom', screen: '1536x864', resolutionMode: 'custom',
  }), { userDataDir: '/d', platform: 'linux' });
  assert.ok(custom.includes('--timezone=Europe/Berlin'));
  assert.ok(custom.includes('--lang=de-DE'));
  assert.ok(custom.includes('--window-size=1536,864'));
});

test('launch args: all five OS choices', () => {
  const win = buildLaunchArgs(baseProfile({ platform: 'windows' }), { userDataDir: '/d', platform: 'win32' });
  assert.ok(win.includes('--fingerprint-platform=windows'));
  const mac = buildLaunchArgs(baseProfile({ platform: 'macos', platformVersion: '15.3.0' }), { userDataDir: '/d', platform: 'win32' });
  assert.ok(mac.includes('--fingerprint-platform=macos'));
  const lin = buildLaunchArgs(baseProfile({ platform: 'linux', platformVersion: '' }), { userDataDir: '/d', platform: 'win32' });
  assert.ok(lin.includes('--fingerprint-platform=linux'));

  const iphone = buildLaunchArgs(baseProfile({ platform: 'iphone', platformVersion: '17.4' }), { userDataDir: '/d', platform: 'win32' });
  assert.ok(iphone.includes('--fingerprint-platform=macos'), 'kernel base for iPhone');
  assert.ok(iphone.some((a) => a.startsWith('--user-agent=Mozilla/5.0 (iPhone; CPU iPhone OS 17_4')));
  assert.ok(iphone.some((a) => a.includes('Safari/604.1')));
  assert.ok(iphone.includes('--window-size=390,844'));
  assert.ok(iphone.includes('--touch-events=enabled'));
  assert.ok(!iphone.some((a) => a.startsWith('--fingerprint-brand=')), 'no Chrome brand vs Safari UA');

  const android = buildLaunchArgs(baseProfile({ platform: 'android', platformVersion: '14' }), { userDataDir: '/d', platform: 'win32' });
  assert.ok(android.includes('--fingerprint-platform=linux'), 'kernel base for Android');
  assert.ok(android.some((a) => a.startsWith('--user-agent=Mozilla/5.0 (Linux; Android 14; Pixel 8)')));
  assert.ok(android.some((a) => a.includes('Mobile Safari/537.36')));
  assert.ok(android.includes('--window-size=412,915'));
  assert.ok(android.includes('--touch-events=enabled'));
});

test('device model + DPR: named models plug in via deviceModel/screen/devicePixelRatio', () => {
  const ip = mobileEmulation({ platform: 'iphone', platformVersion: '17.4', deviceModel: 'iPhone 15 Pro', screen: '393x852', devicePixelRatio: 3 });
  assert.strictEqual(ip.model, 'iPhone 15 Pro');
  assert.strictEqual(ip.userAgentMetadata.model, 'iPhone 15 Pro');
  assert.strictEqual(ip.width, 393);
  assert.strictEqual(ip.height, 852);
  assert.strictEqual(ip.deviceScaleFactor, 3);
  const an = mobileEmulation({ platform: 'android', platformVersion: '14', deviceModel: 'Galaxy S24', screen: '360x780', dpr: 3 });
  assert.strictEqual(an.model, 'Galaxy S24');
  assert.match(an.userAgent, /Android 14; Galaxy S24/);
  assert.strictEqual(an.deviceScaleFactor, 3);
  // legacy deviceScaleFactor field still honoured
  assert.strictEqual(mobileEmulation({ platform: 'android', deviceScaleFactor: 2 }).deviceScaleFactor, 2);
  const desktop = buildLaunchArgs(baseProfile({ screen: '1920x1080', devicePixelRatio: 2 }), { userDataDir: '/d', platform: 'linux' });
  assert.ok(desktop.includes('--force-device-scale-factor=2'));
  const desktop1 = buildLaunchArgs(baseProfile({ screen: '1920x1080', devicePixelRatio: 1 }), { userDataDir: '/d', platform: 'linux' });
  assert.ok(!desktop1.some((a) => a.startsWith('--force-device-scale-factor')));
  const script = buildInjectScript({ fingerprint: { platform: 'windows', devicePixelRatio: 2 } });
  assert.match(script, /devicePixelRatio.*2/);
});

test('mobile emulation spec: metrics, touch, UA metadata', () => {
  const ip = mobileEmulation({ platform: 'iphone', platformVersion: '17.4' });
  assert.strictEqual(ip.width, 390);
  assert.strictEqual(ip.height, 844);
  assert.strictEqual(ip.deviceScaleFactor, 3);
  assert.strictEqual(ip.maxTouchPoints, 5);
  assert.strictEqual(ip.navigatorPlatform, 'iPhone');
  assert.strictEqual(ip.userAgentMetadata.platform, 'iOS');
  assert.strictEqual(ip.userAgentMetadata.mobile, true);
  const an = mobileEmulation({ platform: 'android', platformVersion: '14', screen: '360x800' });
  assert.strictEqual(an.width, 360);
  assert.strictEqual(an.height, 800);
  assert.strictEqual(an.userAgentMetadata.platform, 'Android');
  assert.strictEqual(an.userAgentMetadata.model, 'Pixel 8');
  assert.strictEqual(mobileEmulation({ platform: 'windows' }), null);
});

/* ---------------- fingerprint fields ---------------- */

test('randomFingerprint: all new fields, consistent', () => {
  for (let i = 0; i < 30; i++) {
    const fp = randomFingerprint();
    for (const k of ['canvas', 'audio', 'webglImage', 'webglMetadata', 'fonts', 'clientRects', 'mediaDevices', 'voices', 'webgpu']) {
      assert.strictEqual(fp[k], 'noise', k);
    }
    assert.strictEqual(fp.timezoneMode, 'ip');
    assert.strictEqual(fp.languageMode, 'ip');
    assert.strictEqual(fp.geoMode, 'ip');
    assert.strictEqual(fp.resolutionMode, 'preset');
    assert.ok(fp.deviceName);
    assert.match(fp.macAddress, /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/);
    assert.strictEqual(fp.doNotTrack, false);
    assert.strictEqual(fp.hardwareAcceleration, 'on');
    assert.strictEqual(fp.brandVersion, fp.kernelVersion);
  }
});

test('consistency: resolver derives a coherent device from platform+model', () => {
  const { fingerprint: fp, changes, warnings } = resolveConsistency({ platform: 'iphone', deviceModel: 'iPhone 15 Pro' });
  assert.strictEqual(fp.platformVersion, '17.4');
  assert.strictEqual(fp.screen, '393x852');
  assert.strictEqual(fp.devicePixelRatio, 3);
  assert.strictEqual(fp.hardwareConcurrency, 6);
  assert.strictEqual(fp.touchPoints, 5);
  assert.strictEqual(fp.webglVendor, 'Apple');
  assert.strictEqual(fp.webglRenderer, 'Apple A17 Pro GPU');
  assert.deepStrictEqual(warnings, []);
  assert.ok(changes.some((c) => c.field === 'screen'));
  const s24 = resolveConsistency({ platform: 'windows', deviceModel: 'Galaxy S24' });
  assert.strictEqual(s24.fingerprint.platform, 'android', 'model wins over wrong platform');
  assert.strictEqual(s24.fingerprint.webglRenderer, 'Adreno (TM) 750');
  const clamped = resolveConsistency({ platform: 'windows', deviceMemory: 16 });
  assert.strictEqual(clamped.fingerprint.deviceMemory, 8);
  assert.ok(findDevicePreset('Pixel 8 Pro').webglRenderer, 'Mali-G710');
});

test('consistency: checker flags contradictions, passes clean profiles', () => {
  assert.deepStrictEqual(checkFingerprintConsistency(resolveConsistency({ platform: 'android', deviceModel: 'Pixel 8' }).fingerprint), []);
  const bad = checkFingerprintConsistency({
    platform: 'iphone', deviceModel: 'Galaxy S24',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
    deviceMemory: 16, touchPoints: 5, webglVendor: 'Apple', webglRenderer: 'Adreno (TM) 750',
  });
  const codes = bad.map((w) => w.code);
  for (const c of ['DEVICE_MODEL_PLATFORM_MISMATCH', 'UA_PLATFORM_MISMATCH', 'MEMORY_OVER_CAP', 'WEBGL_VENDOR_RENDERER_MISMATCH', 'WEBGL_PLATFORM_MISMATCH']) {
    assert.ok(codes.includes(c), `missing ${c} in ${codes.join(',')}`);
  }
  assert.ok(bad.every((w) => w.severity && w.field && w.message));
  const winApple = checkFingerprintConsistency({ platform: 'windows', webglRenderer: 'Apple A17 Pro GPU' });
  assert.ok(winApple.some((w) => w.code === 'WEBGL_PLATFORM_MISMATCH'));
  const desktopTouch = checkFingerprintConsistency({ platform: 'windows', touchPoints: 5 });
  assert.ok(desktopTouch.some((w) => w.code === 'TOUCH_ON_DESKTOP'));
});

test('consistency: cross-platform GPU preset is reset + flagged', () => {
  const r = resolveConsistency({ platform: 'windows', webglVendor: 'Apple', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)' });
  assert.strictEqual(r.fingerprint.webglVendor, 'NVIDIA Corporation');
  assert.match(r.fingerprint.webglRenderer, /NVIDIA/);
  assert.deepStrictEqual(r.warnings, []);
  const bad = checkFingerprintConsistency({ platform: 'windows', webglVendor: 'Apple', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)' });
  assert.ok(bad.some((w) => w.code === 'WEBGL_PLATFORM_MISMATCH'));
});

test('consistency: random fingerprints are warning-free; inject applies WebGL preset', () => {
  for (let i = 0; i < 20; i++) {
    const fp = randomFingerprint();
    assert.ok(fp.webglVendor && fp.webglRenderer);
    assert.deepStrictEqual(checkFingerprintConsistency(fp), [], JSON.stringify(fp));
  }
  const script = buildInjectScript({ fingerprint: { webglVendor: 'Apple', webglRenderer: 'Apple A17 Pro GPU', webglMetadata: 'noise' } });
  assert.match(script, /37445/);
  assert.match(script, /Apple A17 Pro GPU/);
  const real = buildInjectScript({ fingerprint: { webglVendor: 'Apple', webglRenderer: 'Apple A17 Pro GPU', webglMetadata: 'real' } });
  assert.doesNotMatch(real, /37445/, 'real GPU must not be overridden');
});

test('applyCountry respectModes + effectiveGeo modes', () => {
  const fp = {
    timezone: 'Asia/Dhaka', timezoneMode: 'custom',
    language: 'bn-BD', languageMode: 'ip',
    geoMode: 'ip', geo: { mode: 'auto' },
  };
  const out = applyCountry(fp, 'US', { respectModes: true });
  assert.strictEqual(out.timezone, 'Asia/Dhaka', 'custom timezone pinned');
  assert.strictEqual(out.language, 'en-US', 'ip language follows exit');
  assert.strictEqual(out.geo.latitude, 38.8951);

  assert.strictEqual(effectiveGeo({ geoMode: 'off', geo: { mode: 'custom', latitude: 1, longitude: 2 } }), null);
  assert.deepStrictEqual(
    effectiveGeo({ geoMode: 'custom', geo: { mode: 'off', latitude: 1, longitude: 2 } }),
    { latitude: 1, longitude: 2, accuracy: 50 },
  );
  assert.strictEqual(effectiveGeo({ geo: { mode: 'off', latitude: 1, longitude: 2 } }), null, 'legacy off');
  assert.ok(effectiveGeo({ geo: { mode: 'auto', latitude: 1, longitude: 2 } }), 'legacy auto');
});

test('inject: DNT, mobile navigator, noise synonyms, webrtc disabled', () => {
  const script = buildInjectScript({
    fingerprint: {
      platform: 'iphone', doNotTrack: true, mediaDevices: 'noise',
      voices: 'noise', webrtc: 'disabled', deviceMemory: 4,
    },
  });
  assert.match(script, /'platform'/);
  assert.match(script, /iPhone/);
  assert.match(script, /Apple Computer, Inc\./);
  assert.match(script, /maxTouchPoints/);
  assert.match(script, /doNotTrack.*'1'/);
  assert.match(script, /enumerateDevices/);
  assert.match(script, /getVoices/);
  assert.match(script, /RTCPeerConnection/);
  const real = buildInjectScript({ fingerprint: { platform: 'windows', mediaDevices: 'real', voices: 'real' } });
  assert.doesNotMatch(real, /enumerateDevices/);
  assert.doesNotMatch(real, /getVoices/);
});
