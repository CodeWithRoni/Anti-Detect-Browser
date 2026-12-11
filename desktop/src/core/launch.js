'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { parseProxy } = require('./proxy');
const { isNoise, isReal, effectiveGeo, fingerprintDpr, SPOOF_SURFACES, GPU_SURFACES } = require('./fingerprint');
const { startRelay } = require('./relay');

/**
 * Mobile emulation spec for iphone/android profiles, or null for
 * desktop platforms. The kernel is desktop Chromium and its
 * --fingerprint-platform only accepts windows/linux/macos (upstream
 * README), so mobile is layered: kernel base platform (macos for
 * iPhone, linux for Android) + mobile UA + mobile window + CDP
 * Emulation overrides in main.js + inject.js navigator consistency.
 * Honest limits: no Safari/WebKit engine for iPhone, WebGL renderer
 * remains the kernel's desktop GPU spoof, no real sensors/telephony.
 */
function mobileEmulation(fp = {}) {
  const platform = String(fp.platform || '').toLowerCase();
  if (platform !== 'iphone' && platform !== 'android') return null;
  const screen = parseScreen(fp);
  if (platform === 'iphone') {
    const ios = String(fp.platformVersion || '17.4').replace(/_/g, '.');
    const iosUa = ios.replace(/\./g, '_');
    const model = fp.deviceModel || 'iPhone';
    return {
      platform, kernelPlatform: 'macos', model,
      width: screen ? screen.width : 390,
      height: screen ? screen.height : 844,
      deviceScaleFactor: fingerprintDpr(fp, 3),
      maxTouchPoints: 5, mobile: true, orientation: 'portraitPrimary',
      navigatorPlatform: 'iPhone', vendor: 'Apple Computer, Inc.',
      userAgent: (fp.userAgentMode === 'custom' && fp.userAgent) ? fp.userAgent
        : `Mozilla/5.0 (iPhone; CPU iPhone OS ${iosUa} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${ios} Mobile/15E148 Safari/604.1`,
      userAgentMetadata: {
        brands: [], fullVersionList: [],
        platform: 'iOS', platformVersion: ios,
        architecture: 'arm', bitness: '64', model, mobile: true, wow64: false,
      },
    };
  }
  const androidVer = String(fp.platformVersion || '14').replace(/_/g, '.');
  const model = fp.deviceModel || (/pixel|galaxy|sm-|redmi|oneplus/i.test(fp.deviceName || '') ? fp.deviceName : 'Pixel 8');
  const chromeVer = String(fp.brandVersion || '150.0.7871.186').split('.').slice(0, 1).join('.') + '.0.0.0';
  return {
    platform, kernelPlatform: 'linux', model,
    width: screen ? screen.width : 412,
    height: screen ? screen.height : 915,
    deviceScaleFactor: fingerprintDpr(fp, 2.625),
    maxTouchPoints: 5, mobile: true, orientation: 'portraitPrimary',
    navigatorPlatform: 'Linux armv8l', vendor: 'Google Inc.',
    userAgent: (fp.userAgentMode === 'custom' && fp.userAgent) ? fp.userAgent
      : `Mozilla/5.0 (Linux; Android ${androidVer}; ${model}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Mobile Safari/537.36`,
    userAgentMetadata: {
      brands: [{ brand: 'Chromium', version: chromeVer.split('.')[0] }, { brand: 'Google Chrome', version: chromeVer.split('.')[0] }],
      fullVersionList: [{ brand: 'Chromium', version: chromeVer }, { brand: 'Google Chrome', version: chromeVer }],
      platform: 'Android', platformVersion: androidVer,
      architecture: 'arm', bitness: '64', model, mobile: true, wow64: false,
    },
  };
}
function parseScreen(fp = {}) {
  const raw = fp.screen || fp.resolution;
  if (raw && typeof raw === 'object' && raw.width && raw.height) {
    return { width: Number(raw.width), height: Number(raw.height) };
  }
  const m = String(raw || '').match(/^(\d+)x(\d+)$/);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

/**
 * Classify a profile's proxy configuration for the real-IP leak gate.
 * configured=true means the profile must NEVER open direct silently:
 * launch either goes through the proxy or fails with
 * PROXY_CHECK_FAILED (renderer may then offer explicit force-direct).
 * Legacy profiles (proxyType 'proxy'/unset, no proxy string, no
 * library id) are direct — that is how no-proxy profiles were stored.
 * Explicit new types (manual/library/dynamic/ssh) stay configured
 * even when incomplete, so a half-filled wizard blocks instead of
 * leaking.
 */
function classifyProxyConfig(profile = {}) {
  const type = String(profile.proxyType || '').toLowerCase();
  if (type === 'direct' || type === 'none') return { configured: false, kind: 'direct' };
  if (type === 'ssh') return { configured: true, kind: 'ssh' };
  if (type === 'dynamic') return { configured: true, kind: 'dynamic' };
  if (type === 'library') return { configured: true, kind: 'library' };
  if (profile.proxyId) return { configured: true, kind: 'library' };
  if (type === 'manual') return { configured: true, kind: 'manual' };
  if (profile.proxy) return { configured: true, kind: 'manual' };
  return { configured: false, kind: 'direct' };
}
function proxyGateError(message, cause) {
  const err = new Error(message);
  err.code = 'PROXY_CHECK_FAILED';
  if (cause) { err.cause = cause; err.causeCode = cause.code; err.attempts = cause.attempts; }
  return err;
}

/** Pure builder for kernel CLI args (unit-tested).
 *  `platform` is the HOST os (win32/darwin/linux) for stability flags. */
function buildLaunchArgs(profile, { userDataDir, relayPort = null, debugPort = null, testMode = false, extraArgs = [], proxyOverride = undefined, extensionPaths = [], platform = process.platform } = {}) {
  const fp = profile.fingerprint || {};
  const hostPlatform = platform;
  const mobile = mobileEmulation(fp);
  const fpPlatform = String(fp.platform || 'windows').toLowerCase();
  // Kernel --fingerprint-platform accepts windows/linux/macos only.
  const kernelPlatform = mobile ? mobile.kernelPlatform
    : (['windows', 'linux', 'macos'].includes(fpPlatform) ? fpPlatform : 'windows');
  const args = [
    `--user-data-dir=${userDataDir}`,
    `--fingerprint=${fp.seed || 123456789}`,
    `--fingerprint-platform=${kernelPlatform}`,
  ];
  if (fp.platformVersion && !mobile) args.push(`--fingerprint-platform-version=${fp.platformVersion}`);
  // iPhone/Safari has no UA-CH brands; a Chrome brand would contradict
  // the Safari UA, so brand flags are skipped for iphone profiles.
  if (fp.brand && fpPlatform !== 'iphone') args.push(`--fingerprint-brand=${fp.brand}`);
  if (fp.brandVersion && fpPlatform !== 'iphone') args.push(`--fingerprint-brand-version=${fp.brandVersion}`);
  if (fp.hardwareConcurrency) args.push(`--fingerprint-hardware-concurrency=${fp.hardwareConcurrency}`);
  if (fp.languageMode !== 'off') {
    if (fp.language) args.push(`--lang=${fp.language}`);
    if (fp.acceptLanguage) args.push(`--accept-lang=${String(fp.acceptLanguage).split(',').map((x) => x.split(';')[0].trim()).filter(Boolean).join(',')}`); // bare codes only, ;q= breaks navigator.languages
  }
  if (fp.timezoneMode !== 'off' && fp.timezone) args.push(`--timezone=${fp.timezone}`);
  const effectiveProxy = proxyOverride === undefined ? profile.proxy : proxyOverride; // ''/null override = explicit direct
  if (relayPort) {
    // authenticated upstream is behind our local relay (kernel lacks proxy password auth)
    args.push(`--proxy-server=http://127.0.0.1:${relayPort}`);
  } else if (effectiveProxy) {
    const p = parseProxy(effectiveProxy);
    if (p && !p.username) args.push(`--proxy-server=${p.scheme}://${p.host.includes(':') ? '[' + p.host + ']' : p.host}:${p.port}`);
  }
  // --- fingerprint / privacy flags (documented kernel flags + standard Chromium flags) ---
  if (mobile) {
    args.push(`--user-agent=${mobile.userAgent}`);
    args.push(`--window-size=${mobile.width},${mobile.height}`);
    args.push('--touch-events=enabled');
  } else {
    if ((fp.userAgentMode === 'custom' || fp.userAgentMode === 'preset' || !fp.userAgentMode) && fp.userAgent) {
      args.push(`--user-agent=${fp.userAgent}`);
    }
    const screen = parseScreen(fp);
    if (screen && !['real', 'off', 'none'].includes(String(fp.resolutionMode || '').toLowerCase())) {
      args.push(`--window-size=${screen.width},${screen.height}`);
    }
    // Desktop DPR (1 or 2): Chromium switch; CDP metrics override is
    // mobile-only, so headed desktop windows get the model DPR too.
    const dpr = fingerprintDpr(fp, 1);
    if (dpr !== 1) args.push(`--force-device-scale-factor=${dpr}`);
  }
  // WebRTC modes. Kernel documents --disable-non-proxied-udp (default
  // on); the policy switch present in the Chromium 150 binary is
  // --webrtc-ip-handling-policy (the --force- spelling is absent).
  // 'replace' (show proxy IP) cannot synthesize an ICE candidate with
  // the proxy IP from launch flags; proxied-UDP-only is the real
  // equivalent — candidates, if any, come via the proxy path.
  // Data-driven WebRTC table: wizard values -> Chromium policy.
  // 'replace' (show proxy IP) has no candidate-synthesis flag, so it
  // maps to proxied-UDP-only like 'proxy-only' (see comment above).
  const WEBRTC_POLICIES = {
    'proxy-only': 'disable_non_proxied_udp', replace: 'disable_non_proxied_udp',
    disabled: 'disable_non_proxied_udp', default: 'default_public_interface_only',
    real: 'default_public_and_private_interfaces',
  };
  const webrtc = String(fp.webrtc || 'proxy-only').toLowerCase();
  if (WEBRTC_POLICIES[webrtc]) {
    if (WEBRTC_POLICIES[webrtc] === 'disable_non_proxied_udp') args.push('--disable-non-proxied-udp');
    args.push(`--webrtc-ip-handling-policy=${WEBRTC_POLICIES[webrtc]}`);
  }
  // --disable-spoofing (kernel, Chrome 144+): font,audio,canvas,clientrects,gpu.
  // 'noise'/'spoof' = spoofing ON (default); 'real' turns that surface off.
  // The kernel has ONE gpu toggle covering WebGL image + metadata +
  // WebGPU adapter: it is disabled only when a GPU surface is 'real'
  // and none is explicitly 'noise' (noise wins conflicts, privacy-first).
  // Generic mapping from SPOOF_SURFACES: one kernel token per surface;
  // the shared 'gpu' token is added only if a GPU surface is 'real'
  // and none is explicitly 'noise' (noise wins conflicts, privacy-first).
  const disableSpoofing = [];
  for (const [field, token] of Object.entries(SPOOF_SURFACES)) {
    if (!token || token === 'gpu' || !isReal(fp[field])) continue;
    disableSpoofing.push(token);
  }
  if (GPU_SURFACES.some((f) => isReal(fp[f])) && !GPU_SURFACES.some((f) => isNoise(fp[f]))) {
    disableSpoofing.push('gpu');
  }
  // CANVAS SPOOFING IS ALWAYS OFF — kernel bug in fingerprint-chromium
  // 150.0.7871.186, reproduced 2026-12-11 on the Linux kernel headless
  // and reported by the user on Windows (whoer.net "Aw, Snap!"): with
  // canvas noise ON, pixel readback from a 2D canvas crashes the
  // renderer — getImageData() at ANY size (even 280x60, any seed, any
  // --fingerprint-platform), toDataURL() on large canvases (1024x1024).
  // whoer.net draws a large canvas and reads it back, so the tab dies;
  // ip8.com survived because its canvas use is lighter. With canvas
  // spoofing off (or with no --fingerprint flags at all) the same pages
  // complete fine, and WebGL image noise is NOT affected (readPixels
  // works — verified). The user-facing canvas setting is therefore
  // overridden here no matter what the profile asks for.
  // Tradeoff, stated plainly: until the kernel fixes its canvas noise
  // (no newer release exists as of 2026-12-11 — 150.0.7871.186 is the
  // latest tag), the canvas fingerprint is the REAL host canvas, so
  // profiles on one machine share it. A crashing browser is worse
  // than a real canvas fingerprint. Re-enable by deleting the forced
  // push below once a fixed kernel ships — and re-run
  // test/whoer-renderer-crash.js, which fails loudly if the crash
  // comes back.
  disableSpoofing.push('canvas');
  if (disableSpoofing.length) args.push(`--disable-spoofing=${[...new Set(disableSpoofing)].join(',')}`);
  const disableFeatures = ['Translate'];
  if (['disabled', 'off'].includes(String(fp.webgpu || '').toLowerCase())) disableFeatures.unshift('WebGPU'); // single merged arg: repeated --disable-features flags do not merge
  args.push(`--disable-features=${disableFeatures.join(',')}`);
  // deviceName / macAddress: store + overview only. No web API exposes
  // them; inventing JS properties would be detectable, so no flag.
  // doNotTrack: navigator.doNotTrack via inject.js + DNT header via
  // CDP in main.js (no Chromium switch exists in this kernel).
  if (profile.portScanProtection) {
    // Block name resolution for localhost/*.local inside the profile (partial:
    // direct 127.0.0.1 IP-literal requests are not covered by host-resolver rules).
    args.push('--host-resolver-rules=MAP localhost ~NOTFOUND, MAP *.localhost ~NOTFOUND, MAP *.local ~NOTFOUND');
  }
  if (extensionPaths && extensionPaths.length) {
    args.push(`--load-extension=${extensionPaths.join(',')}`);
    args.push(`--disable-extensions-except=${extensionPaths.join(',')}`);
  } else {
    args.push('--disable-extensions'); // none assigned: don't load leftovers from profile dir
  }
  if (relayPort || effectiveProxy) args.push('--disable-quic'); // QUIC/UDP must not bypass the proxy
  args.push('--no-first-run', '--no-default-browser-check');
  // --- crash / GPU stability (whoer.net "Aw, Snap!" on Windows) ---
  // Switch audit by string scan of the Chromium 150 binaries (Linux
  // `chrome` + Windows `chrome.dll`, 2026-12-11):
  //   --disable-breakpad            EXISTS (real switch, kept below)
  //   --disable-crashpad            DOES NOT EXIST — removed. It was
  //     passed before and silently ignored; the old comment claiming
  //     it was "verified by string scan" was wrong.
  //   --disable-crash-reporter, --no-crashpad: do not exist either.
  // Crashpad on Windows needs NO separate binary: the handler runs as
  // chrome.exe --type=crashpad-handler over the CHROME_CRASHPAD_PIPE_NAME
  // pipe (chrome.dll has no reference to a chrome_crashpad_handler.exe
  // file), and the Windows release zip ships no such file — that is
  // normal, not a missing file. With --disable-breakpad the handler
  // still starts (verified on Linux: it spawns and children get
  // --crashpad-handler-pid either way), so the sad-tab text
  // "Crashpad_NotConnectedToHandler" only ever says the crash could
  // not be captured — it never names the crash itself. The actual
  // crash was the kernel canvas-noise readback bug (see the forced
  // --disable-spoofing=canvas above), not crashpad.
  args.push('--disable-breakpad');
  const hwAccelOff = String(fp.hardwareAcceleration || 'on').toLowerCase() === 'off';
  if (hwAccelOff || testMode) {
    args.push('--disable-gpu', '--enable-unsafe-swiftshader'); // WebGL via SwiftShader still works
  } else {
    // --enable-unsafe-swiftshader only PERMITS the software-WebGL
    // fallback when the GPU process dies; it changes nothing while
    // hardware GL works. Without it Chromium 150 refuses the automatic
    // fallback ("Automatic fallback to software WebGL has been
    // deprecated...") and WebGL goes dead after a GPU-process crash.
    args.push('--enable-unsafe-swiftshader');
    if (hostPlatform === 'win32') {
      // No --use-angle=d3d11 any more: forcing D3D11 disables ANGLE's
      // own backend fallback, so a machine with a broken D3D11 path
      // gets a dead GPU process (and dead/crashing WebGL) on heavy
      // pages like whoer.net instead of falling back. Chromium's
      // default on Windows is D3D11 anyway on healthy machines.
      // --disable-gpu-sandbox stays: the documented fix for
      // portable-Chromium GPU-process crashes on Windows.
      // Renderer sandbox stays ON (no --no-sandbox) — profiles visit
      // untrusted sites.
      args.push('--disable-gpu-sandbox');
    }
  }
  if (hostPlatform === 'win32') args.push('--noerrdialogs');
  if (hostPlatform === 'linux') args.push('--disable-dev-shm-usage');
  if (debugPort) args.push(`--remote-debugging-port=${debugPort}`, '--remote-debugging-address=127.0.0.1');
  if (testMode) args.push('--headless=new', '--no-sandbox', '--dump-dom', '--virtual-time-budget=5000');
  const deduped = [...new Set(args)];
  deduped.push(...extraArgs);
  return deduped;
}

/**
 * Real-IP leak gate (pure, unit-tested with injected resolve/check):
 *  - forceDirect: explicit user choice — resolver/checker never run,
 *    returns explicit-direct override ''.
 *  - not configured: direct, no check.
 *  - configured: resolve, then check the EXACT proxy string that will
 *    be launched; any failure cleans up (SSH tunnel etc.) and throws
 *    err.code === 'PROXY_CHECK_FAILED'. Never returns direct.
 */
async function enforceProxyGate(profile, { forceDirect = false, resolveProxy, checkProxyFn }) {
  if (forceDirect) {
    return { proxyOverride: '', cleanup: null, configured: false, kind: 'direct', forceDirect: true, exitInfo: null };
  }
  const resolved = await resolveProxy(profile); // throws PROXY_CHECK_FAILED itself
  if (!resolved.configured) return { ...resolved, exitInfo: null };
  try {
    const exitInfo = await checkProxyFn(resolved.proxyOverride, {
      timeoutMs: 30000,
      autoDetect: resolved.autoDetect !== false,
    });
    let proxyOverride = resolved.proxyOverride;
    if (exitInfo && exitInfo.detectedScheme && exitInfo.normalizedProxy) {
      proxyOverride = exitInfo.normalizedProxy;
    }
    return { ...resolved, proxyOverride, exitInfo };
  } catch (e) {
    if (resolved.cleanup) { try { resolved.cleanup(); } catch {} }
    throw proxyGateError(
      `Proxy check failed — profile NOT opened, so your real IP stays hidden. ${e.message}`,
      e,
    );
  }
}

/**
 * CDP emulation for one page session (used by main.js for every target,
 * incl. new tabs via auto-attach): geolocation override, iPhone/Android
 * device metrics + touch + UA override, and the DNT header. Each call
 * is best-effort so one unsupported domain never blocks launch.
 */
async function applyCdpEmulation(client, sessionId, profile) {
  const fp = (profile && profile.fingerprint) || {};
  // Timezone override (CDP) in addition to the kernel --timezone flag:
  // Intl.DateTimeFormat().resolvedOptions().timeZone must agree with
  // the kernel flag. 'off' means the real system timezone shows.
  // 'custom' uses fingerprint.timezone exactly (see fingerprint.js).
  if (fp.timezoneMode !== 'off' && fp.timezone) {
    await client.send('Emulation.setTimezoneOverride', { timezoneId: fp.timezone }, sessionId).catch(() => {});
  }
  const geo = effectiveGeo(fp);
  if (geo) {
    // Permission: granted on the persistent browser client in
    // main.js setupCdpSession (Browser.grantPermissions, before
    // navigation). NOTE: a grant is revoked when its CDP WebSocket
    // closes, so it must never be done on a throwaway client.
    await client.send('Emulation.setGeolocationOverride', {
      latitude: geo.latitude, longitude: geo.longitude, accuracy: geo.accuracy,
    }, sessionId).catch(() => {});
  }
  const mobile = mobileEmulation(fp);
  if (mobile) {
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: mobile.width, height: mobile.height,
      deviceScaleFactor: mobile.deviceScaleFactor, mobile: true,
      screenWidth: mobile.width, screenHeight: mobile.height,
      screenOrientation: { type: mobile.orientation, angle: 0 },
    }, sessionId).catch(() => {});
    await client.send('Emulation.setTouchEmulationEnabled', {
      enabled: true, maxTouchPoints: mobile.maxTouchPoints,
    }, sessionId).catch(() => {});
    await client.send('Emulation.setUserAgentOverride', {
      userAgent: mobile.userAgent,
      platform: mobile.navigatorPlatform,
      userAgentMetadata: mobile.userAgentMetadata,
    }, sessionId).catch(() => {});
  }
  if (fp.doNotTrack === true) {
    await client.send('Network.enable', {}, sessionId).catch(() => {});
    await client.send('Network.setExtraHTTPHeaders', { headers: { DNT: '1' } }, sessionId).catch(() => {});
  }
  return { geo: !!geo, mobile: mobile ? mobile.platform : null };
}

function needsRelay(profile, proxyOverride) {
  const str = proxyOverride === undefined ? profile.proxy : proxyOverride;
  if (!str) return false;
  const p = parseProxy(str);
  return !!(p && p.username);
}

class Launcher {
  constructor({ kernelPath, dataDir, onStateChange = () => {} }) {
    this.kernelPath = kernelPath;
    this.dataDir = dataDir;
    this.onStateChange = onStateChange;
    this.running = new Map(); // id -> {proc, relay, debugPort, startedAt, stopping}
  }
  isRunning(id) { return this.running.has(id); }
  runningIds() { return [...this.running.keys()]; }
  profileDir(id) { return path.join(this.dataDir, 'profiles', id); }

  async launch(profile, { url = null, debugPort = null, proxyOverride = undefined, extensionPaths = [], kernelPath = null, onCleanup = null, extraArgs = [] } = {}) {
    if (this.running.has(profile.id)) throw new Error('Profile is already running');
    const exe = kernelPath || this.kernelPath;
    if (!exe || !fs.existsSync(exe)) {
      throw new Error(`Browser kernel not found at "${exe || ''}". Set the kernel path in Settings or download it there.`);
    }
    const userDataDir = this.profileDir(profile.id);
    fs.mkdirSync(userDataDir, { recursive: true }); // lazy dir creation: first launch only
    let relay = null;
    if (needsRelay(profile, proxyOverride)) relay = await startRelay(parseProxy(proxyOverride === undefined ? profile.proxy : proxyOverride));
    const args = buildLaunchArgs(profile, { userDataDir, relayPort: relay ? relay.port : null, debugPort, proxyOverride, extensionPaths, extraArgs });
    const target = url || profile.startupUrl || 'about:blank';
    args.push(target);
    const logPath = path.join(userDataDir, 'antidetect-kernel.log');
    let logFd = null;
    try { logFd = fs.openSync(logPath, 'a'); } catch {}
    const proc = spawn(exe, args, {
      detached: process.platform !== 'win32',
      stdio: ['ignore', logFd != null ? logFd : 'ignore', logFd != null ? logFd : 'ignore'],
      windowsHide: false,
    });
    if (logFd != null) { try { fs.closeSync(logFd); } catch {} }
    const entry = { proc, relay, debugPort, startedAt: Date.now(), stopping: false, exitPromise: null, cdpUrl: debugPort ? `http://127.0.0.1:${debugPort}` : null };
    entry.exitPromise = new Promise((resolve) => {
      proc.on('exit', (code, signal) => {
        this.running.delete(profile.id);
        if (relay) relay.close().catch(() => {});
        if (onCleanup) { try { onCleanup(); } catch {} }
        this.onStateChange(profile.id, 'stopped');
        resolve({ code, signal });
      });
      proc.on('error', (err) => {
        this.running.delete(profile.id);
        if (relay) relay.close().catch(() => {});
        if (onCleanup) { try { onCleanup(); } catch {} }
        this.onStateChange(profile.id, 'stopped');
        resolve({ code: null, signal: null, error: err });
      });
    });
    this.running.set(profile.id, entry);
    this.onStateChange(profile.id, 'running');
    return entry;
  }

  async stop(id) {
    const entry = this.running.get(id);
    if (!entry) return false;
    entry.stopping = true;
    const pid = entry.proc.pid;
    if (process.platform === 'win32') {
      await new Promise((resolve) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => resolve()));
    } else {
      try { process.kill(-pid, 'SIGTERM'); } catch { try { entry.proc.kill('SIGTERM'); } catch {} }
      const exited = await Promise.race([
        entry.exitPromise.then(() => true),
        new Promise((r) => setTimeout(() => r(false), 4000)),
      ]);
      if (!exited) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
    }
    await entry.exitPromise;
    return true;
  }
  async stopAll() { for (const id of [...this.running.keys()]) await this.stop(id); }
}

/** Find a free TCP port (for CDP remote debugging). */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = require('net').createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
module.exports = { buildLaunchArgs, needsRelay, Launcher, freePort, mobileEmulation, parseScreen, classifyProxyConfig, proxyGateError, enforceProxyGate, applyCdpEmulation };
