'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { Store, randomSeed } = require('./core/store');
const { parseProxy, checkProxy, maskProxy, fetchDynamicProxy } = require('./core/proxy');
const { parseBulkImport, parseBulkProxies } = require('./core/bulk');
const { Launcher, freePort, classifyProxyConfig, proxyGateError, enforceProxyGate, applyCdpEmulation } = require('./core/launch');
const { SyncClient } = require('./core/sync');
const { packBlob, unpackBlob } = require('./core/blob');
const cookiesCore = require('./core/cookies');
const kernelCore = require('./core/kernel');
const { KERNEL_TAGS, randomFingerprint, applyCountry, applyExitGeo, followsExitIp, effectiveGeo, checkFingerprintConsistency, resolveConsistency, UA_PRESETS } = require('./core/fingerprint');
const { startSshTunnel } = require('./core/ssh');
const extCore = require('./core/extensions');
const { pageClient, browserClient } = require('./core/cdp');
const { Synchronizer, tileWindows } = require('./core/synchronizer');
const { createLocalApi } = require('./core/localapi');
const { profileTitle, ensureProfileIcon, numberIconPng } = require('./core/profileicon');
const { buildInjectScript } = require('./core/inject');
const { PERMISSIONS } = require('./core/permissions');

let win = null;
let store = null;
let launcher = null;
let localApi = null;
let synchronizer = null;
let syncClients = [];
const heartbeats = new Map();
const syncSessions = new Map();
const cdpSessions = new Map(); // profileId -> persistent browser CDP client

function dataDir() {
  return process.env.MIREXA_DATA_DIR || path.join(app.getPath('userData'), 'data');
}
function syncClient() {
  const s = store.getSettings();
  return new SyncClient({ serverUrl: s.serverUrl, token: s.token });
}
function loggedIn() { return !!store.getSettings().token; }
function broadcast(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }
function runningInfo(id) {
  const entry = launcher && launcher.running.get(id);
  if (!entry) return null;
  const profile = store.getProfile(id);
  return {
    debugPort: entry.debugPort,
    cdpUrl: entry.debugPort ? `http://127.0.0.1:${entry.debugPort}` : null,
    wsEndpoint: (cdpSessions.get(id) && cdpSessions.get(id).wsUrl) || (entry.debugPort ? `http://127.0.0.1:${entry.debugPort}` : null),
    title: profile ? profileTitle(profile.number || 0, profile.name) : '',
    startedAt: entry.startedAt,
  };
}
function statePayload() {
  const settings = store.getSettings();
  const running = launcher ? launcher.runningIds() : [];
  return {
    version: app.getVersion(),
    profiles: store.listProfiles(),
    deletedProfiles: store.listProfiles({ deleted: true }),
    groups: store.listGroups(),
    proxies: store.listProxies(),
    extensions: store.listExtensions(),
    groupExtensions: store.data.groupExtensions,
    settings: { ...settings, token: undefined, loggedIn: loggedIn() },
    running,
    runningInfo: Object.fromEntries(running.map((id) => [id, runningInfo(id)])),
    synchronizer: synchronizer ? { running: true, forwarded: synchronizer.forwarded } : { running: false },
    localApi: localApi ? { running: true, port: localApi.port } : { running: false },
    kernelTags: KERNEL_TAGS,
    permissions: PERMISSIONS,
    platform: process.platform,
  };
}
function pushState() { broadcast('state', statePayload()); }
function myPermissions() {
  const s = store.getSettings();
  if (!s.token) return null;
  const team = s.team || {};
  if (['leader', 'admin', 'owner'].includes(team.role || (s.user && s.user.role))) return 'all';
  return team.permissions || [];
}
function canSyncEdit() { const p = myPermissions(); return p === 'all' || (Array.isArray(p) && (p.includes('profile.edit') || p.includes('profile.create'))); }
/** Push one profile to server; surface errors instead of swallowing. */
async function syncPush(profile) {
  if (!loggedIn() || !profile) return;
  try { await syncClient().pushProfile(profile); }
  catch (e) { broadcast('notice', { type: 'error', message: `Sync failed for ${profile.name}: ${e.message}` }); }
}
async function syncCall(fn, label) {
  if (!loggedIn()) return;
  try { await fn(syncClient()); }
  catch (e) { broadcast('notice', { type: 'error', message: `${label}: ${e.message}` }); }
}
/** Capture live cookies into stored jar before stop (session sync). */
async function captureLiveCookies(id) {
  const entry = launcher && launcher.running.get(id);
  if (!entry || !entry.debugPort) return;
  try {
    const cookies = await cookiesCore.exportCookiesViaCdp(entry.debugPort);
    if (cookies.length) cookiesCore.saveCookies(store.cookiesFile(id), cookies);
  } catch {}
}

async function onProfileStopped(profileId) {
  const cdp = cdpSessions.get(profileId);
  if (cdp) { cdpSessions.delete(profileId); cdp.close(); }
  const hb = heartbeats.get(profileId);
  if (hb) { clearInterval(hb); heartbeats.delete(profileId); }
  const session = syncSessions.get(profileId);
  syncSessions.delete(profileId);
  if (session && session.locked && loggedIn()) {
    try {
      const profile = store.getProfile(profileId);
      const { data, fileCount } = packBlob(store.profileDir(profileId), store.cookiesFile(profileId), profile && profile.syncPrefs);
      await syncClient().putBlob(profileId, data);
      broadcast('notice', { type: 'ok', message: `Synced profile data (${fileCount} files) to server.` });
    } catch (e) {
      broadcast('notice', { type: 'error', message: `Blob upload failed: ${e.message}` });
    }
    try { await syncClient().unlock(profileId); } catch {}
  }
  pushState();
}

/**
 * Resolve the effective proxy for a launch (manual / library / dynamic
 * / ssh / direct). Returns { proxyOverride, cleanup, configured, kind,
 * autoDetect, saveCorrected }:
 *  - proxyOverride ''  = explicit direct (never falls back to saved proxy)
 *  - proxyOverride str = the exact proxy the kernel will use
 *  - configured=true   = real-IP gate applies: check must pass or the
 *                        launch throws PROXY_CHECK_FAILED
 * Every failure here (SSH tunnel, dynamic fetch, missing library entry,
 * incomplete config) is wrapped as PROXY_CHECK_FAILED so the renderer
 * can offer the explicit "Open direct anyway / Cancel" dialog. Nothing
 * in here ever silently degrades a configured proxy to direct.
 */
async function resolveLaunchProxy(profile) {
  const { configured, kind } = classifyProxyConfig(profile);
  let cleanup = null;
  try {
    if (!configured) return { proxyOverride: '', cleanup, configured, kind };
    if (kind === 'ssh') {
      if (!profile.ssh || !profile.ssh.host) throw new Error('SSH proxy selected but no SSH host configured');
      if (!profile.ssh.keyPath) throw new Error('SSH proxy needs a key file path (password SSH is not supported)');
      const localPort = await freePort();
      const tunnel = await startSshTunnel(profile.ssh, { localPort });
      cleanup = () => tunnel.close();
      // Local SOCKS endpoint: protocol is known, no auto-detect, and a
      // corrected scheme must never replace the tunnel address.
      return { proxyOverride: tunnel.proxyString, cleanup, configured, kind, autoDetect: false };
    }
    if (kind === 'dynamic') {
      const dyn = profile.dynamicProxy || {};
      if (!dyn.url && !profile.proxy) throw new Error('Dynamic proxy selected but no extraction URL configured');
      if (dyn.url && dyn.fetchOnOpen !== false) {
        return { proxyOverride: await fetchDynamicProxy(dyn.url), cleanup, configured, kind };
      }
      if (dyn.url && dyn.fetchOnCheckFail) {
        // Keep the saved proxy if it still works; fetch a fresh one
        // only when it fails (the gate then re-checks the fresh one).
        let savedOk = false;
        if (profile.proxy) {
          try { await checkProxy(profile.proxy, { timeoutMs: 12000 }); savedOk = true; } catch {}
        }
        if (!savedOk) return { proxyOverride: await fetchDynamicProxy(dyn.url), cleanup, configured, kind };
        return { proxyOverride: profile.proxy, cleanup, configured, kind };
      }
      if (!profile.proxy) throw new Error('Dynamic proxy has no saved proxy and fetching on open is off');
      return { proxyOverride: profile.proxy, cleanup, configured, kind };
    }
    if (kind === 'library') {
      const lib = profile.proxyId ? store.data.proxies.find((x) => x.id === profile.proxyId) : null;
      if (lib) return { proxyOverride: lib.proxy, cleanup, configured, kind };
      if (profile.proxyId) throw new Error('Assigned proxy library entry no longer exists — reassign a proxy');
      if (profile.proxy) return { proxyOverride: profile.proxy, cleanup, configured, kind };
      throw new Error('Proxy library selected but no proxy assigned to this profile');
    }
    // manual
    if (!profile.proxy) throw new Error('Manual proxy selected but no proxy entered (host:port:user:pass)');
    parseProxy(profile.proxy); // validate before any launch attempt
    return { proxyOverride: profile.proxy, cleanup, configured, kind, saveCorrected: true };
  } catch (e) {
    if (cleanup) { try { cleanup(); } catch {} }
    if (e.code === 'PROXY_CHECK_FAILED') throw e;
    throw proxyGateError(
      `Proxy could not be prepared — profile NOT opened, so your real IP stays hidden. ${e.message}`,
      e,
    );
  }
}

/** Persistent CDP session per running profile: inject script + geolocation
 *  must survive navigation and apply to NEW tabs, so the client stays open
 *  with Target auto-attach (closing it removes addScript registrations). */
async function setupCdpSession(profile, debugPort) {
  // Kernel may not have its DevTools endpoint up yet when launch
  // returns; retry instead of dropping inject/geo/mobile entirely.
  let client = null;
  let lastErr = null;
  for (let i = 0; i < 40 && !client; i++) {
    try { client = await browserClient(debugPort); }
    catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 500)); }
  }
  if (!client) throw lastErr || new Error('CDP browser endpoint never came up');
  cdpSessions.set(profile.id, client);
  const title = profileTitle(profile.number || 0, profile.name);
  const iconFile = ensureProfileIcon(path.join(dataDir(), 'icons'), profile.number || 0);
  const iconDataUri = 'data:image/png;base64,' + fs.readFileSync(iconFile).toString('base64');
  const script = buildInjectScript(profile, { title, iconDataUri });
  const hasGeo = !!effectiveGeo(profile.fingerprint || {});
  if (hasGeo) {
    await client.send('Browser.grantPermissions', { permissions: ['geolocation'] }).catch(() => {});
  }
  const applyToSession = async (sessionId) => {
    await client.send('Page.enable', {}, sessionId).catch(() => {});
    if (script) {
      await client.send('Page.addScriptToEvaluateOnNewDocument', { source: script }, sessionId).catch(() => {});
      await client.send('Runtime.evaluate', { expression: script }, sessionId).catch(() => {});
    }
    await applyCdpEmulation(client, sessionId, profile).catch(() => {});
  };
  client.on('Target.attachedToTarget', (params) => {
    if (params.targetInfo && params.targetInfo.type === 'page') applyToSession(params.sessionId).catch(() => {});
  });
  await client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
  // apply to already-open page targets too
  try {
    const { targetInfos } = await client.send('Target.getTargets', {});
    for (const t of (targetInfos || []).filter((x) => x.type === 'page')) {
      const { sessionId } = await client.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      await applyToSession(sessionId);
    }
  } catch {}
  return client;
}

function writeInfoPage(profile, launchObj) {
  const fp = (launchObj && launchObj.fingerprint) || profile.fingerprint || {};
  const exit = profile._exitInfo || {};
  const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dir = path.join(dataDir(), 'info');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${profile.id}.html`);
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>Mirexa #${esc(profile.number)} ${esc(profile.name)}</title>
<body style="font-family:Segoe UI,Arial,sans-serif;background:#f4f6fa;color:#17203a;display:flex;align-items:center;justify-content:center;min-height:96vh;margin:0">
<div style="background:#fff;border:1px solid #e3e8f2;border-radius:18px;padding:36px 44px;max-width:560px;width:90%;box-shadow:0 12px 40px rgba(20,30,60,.08)">
<div style="font-size:26px;font-weight:800">Mirexa <span style="color:#6b7a99;font-size:13px;letter-spacing:2px">ANTI DETECT BROWSER</span></div>
<h1 style="margin:18px 0 4px">#${esc(profile.number)} ${esc(profile.name)}</h1>
<p style="color:#6b7a99;margin:0 0 20px">${esc(profile.group || 'No group')}${profile.proxy ? ' · proxy connected' : ' · direct connection'}</p>
<table style="width:100%;border-collapse:collapse;font-size:14px">
<tr><td style="padding:7px 0;color:#6b7a99">Exit IP</td><td><b>${esc(exit.ip || (profile.proxy ? 'checking…' : 'direct'))}</b> ${esc([exit.city, exit.country].filter(Boolean).join(', '))}</td></tr>
<tr><td style="padding:7px 0;color:#6b7a99">Timezone / Language</td><td>${esc(fp.timezone)} · ${esc(fp.language)}</td></tr>
<tr><td style="padding:7px 0;color:#6b7a99">Platform</td><td>${esc(fp.platform)} ${esc(fp.platformVersion || '')} · ${esc(fp.brand || 'Chrome')} ${esc(fp.kernelVersion || '')}</td></tr>
<tr><td style="padding:7px 0;color:#6b7a99">Fingerprint seed</td><td>#${esc(fp.seed)}</td></tr>
${fp.deviceName ? `<tr><td style="padding:7px 0;color:#6b7a99">Device name</td><td>${esc(fp.deviceName)}</td></tr>` : ''}
</table>
<p style="color:#6b7a99;font-size:13px;margin-top:20px">This is your Mirexa profile start page. Open any site in a new tab — traffic goes through this profile's proxy and fingerprint.</p>
</div></body>`);
  return file;
}
/**
 * Launch a profile. REAL-IP LEAK GATE: if a proxy is configured (any
 * type except direct/none) the proxy is resolved and checked first;
 * any failure throws err.code === 'PROXY_CHECK_FAILED' and the profile
 * is NOT opened. The only way past the gate is the explicit
 * { forceDirect: true } option (renderer shows "Open direct anyway /
 * Cancel" after catching PROXY_CHECK_FAILED). The old
 * checkProxyOnOpen setting no longer disables the gate.
 */
async function launchProfile(profileId, opts = {}) {
  const forceDirect = !!(opts && opts.forceDirect);
  const profile = store.getProfile(profileId);
  if (!profile) throw new Error('Profile not found');
  if (profile.deletedAt) throw new Error('Profile is in the recycle bin — restore it first');
  if (launcher.isRunning(profileId)) throw new Error('Profile is already running');
  let locked = false;
  if (loggedIn()) {
    const client = syncClient();
    if (canSyncEdit()) await client.pushProfile(profile); // open-only members must not be blocked by edit gate
    try {
      await client.lock(profileId);
      locked = true;
    } catch (e) {
      if (e.status === 409) throw new Error(`In use by ${e.lockedBy || 'another team member'}${e.since ? ` since ${e.since}` : ''}`);
      throw e;
    }
    try {
      const blob = await client.getBlob(profileId);
      if (blob && blob.data) unpackBlob(blob.data, store.profileDir(profileId), store.cookiesFile(profileId));
    } catch (e) {
      if (e.status !== 404) { try { await client.unlock(profileId); } catch {} throw new Error(`Could not pull profile data: ${e.message}`); }
    }
  }
  let proxyOverride = '';
  let cleanup = null;
  if (forceDirect) {
    broadcast('notice', { type: 'error', message: `Opening ${profile.name} DIRECT without proxy (your real IP will be visible) — you chose this after the proxy check failed.` });
  }
  try {
    const gated = await enforceProxyGate(profile, {
      forceDirect,
      resolveProxy: resolveLaunchProxy,
      checkProxyFn: checkProxy,
    });
    proxyOverride = gated.proxyOverride;
    cleanup = gated.cleanup;
    if (gated.exitInfo) {
      profile._exitInfo = gated.exitInfo;
      if (gated.exitInfo.detectedScheme && gated.exitInfo.normalizedProxy) {
        if (gated.saveCorrected) store.updateProfile(profileId, { proxy: gated.exitInfo.normalizedProxy });
        broadcast('notice', { type: 'ok', message: `Proxy type corrected to ${gated.exitInfo.detectedScheme.toUpperCase()} — exit IP ${gated.exitInfo.ip} (${gated.exitInfo.country || gated.exitInfo.countryCode})` });
      }
    }
  } catch (e) {
    if (locked) { try { await syncClient().unlock(profileId); } catch {} }
    throw e; // PROXY_CHECK_FAILED — renderer offers force-direct dialog
  }
  // Based-on-IP: fields set to follow the exit IP (timezoneMode/
  // languageMode/geoMode 'ip', or legacy geo.mode 'auto') adopt the
  // exit country; custom/off fields are left exactly as configured.
  let launchProfileObj = profile;
  if (profile._exitInfo && profile.fingerprint && followsExitIp(profile.fingerprint) && profile._exitInfo.countryCode) {
    launchProfileObj = { ...profile, fingerprint: applyExitGeo(profile.fingerprint, profile._exitInfo) };
  }
  // Consistency: resolve the fingerprint to the chosen device model
  // (fills/corrects OS version, screen/DPR, cores/RAM, GPU preset,
  // touch — see fingerprint.js resolveConsistency), then log any
  // remaining contradiction. Shape: [{code, severity, field, message}].
  {
    const resolved = resolveConsistency(launchProfileObj.fingerprint || {});
    if (resolved.changes.length) {
      launchProfileObj = { ...launchProfileObj, fingerprint: resolved.fingerprint };
      console.warn(`[mirexa] fingerprint consistency fixes for ${profile.name}:`, JSON.stringify(resolved.changes));
    }
    const fpWarnings = checkFingerprintConsistency(launchProfileObj.fingerprint || {});
    if (fpWarnings.length) {
      console.warn(`[mirexa] fingerprint consistency warnings for ${profile.name}:`, JSON.stringify(fpWarnings));
      broadcast('notice', { type: 'warning', message: `Fingerprint warnings for ${profile.name}: ${fpWarnings.map((w) => w.message).join('; ')}` });
    }
  }
  const debugPort = await freePort(); // CDP always exposed (automation + cookies + synchronizer)
  const extensions = extCore.resolveProfileExtensions(profile, store.listExtensions(), store.data.groupExtensions);
  const kernels = store.getSettings().kernels || {};
  const kernelPath = (profile.fingerprint && kernels[profile.fingerprint.kernelVersion]) || null;
  try {
    const entry = await launcher.launch(launchProfileObj, {
      debugPort, proxyOverride, kernelPath, onCleanup: cleanup, url: 'about:blank',
      extensionPaths: extensions.map((e) => e.path),
    });
    syncSessions.set(profileId, { locked });
    store.touchOpened(profileId);
    if (locked) {
      const hb = setInterval(() => { syncClient().heartbeat(profileId).catch(() => {}); }, 30000);
      heartbeats.set(profileId, hb);
    }
    entry.exitPromise.then(() => onProfileStopped(profileId));
    // CDP session + cookies BEFORE first navigation, so the startup page
    // loads logged-in with fingerprint overrides already in place.
    (async () => {
      try { await setupCdpSession(launchProfileObj, debugPort); } catch {}
      const storedCookies = cookiesCore.loadCookies(store.cookiesFile(profileId));
      if (storedCookies.length) {
        try {
          const n = await cookiesCore.injectCookies(debugPort, storedCookies);
          broadcast('notice', { type: 'ok', message: `Injected ${n}/${storedCookies.length} cookies into ${profile.name}.` });
        } catch (e) { broadcast('notice', { type: 'error', message: `Cookie injection failed: ${e.message}` }); }
      }
      const target = profile.startupUrl || 'about:blank';
      try {
        const pc = await pageClient(debugPort, { timeoutMs: 20000 });
        if (store.getSettings().showInfoPage !== false) {
          const infoFile = writeInfoPage(profile, launchProfileObj);
          await pc.send('Page.navigate', { url: 'file://' + infoFile });
          if (target !== 'about:blank') {
            const bc = cdpSessions.get(profileId);
            if (bc) await bc.send('Target.createTarget', { url: target }).catch(() => {});
          }
        } else if (target !== 'about:blank') {
          await pc.send('Page.navigate', { url: target });
        }
        // Startup check pages (user, 2026-12-11): whoer.net + ip8.com
        // always open as extra tabs, so IP + fingerprint are visible at
        // once. Toggle in Settings ("Open whoer.net + ip8.com on launch").
        if (store.getSettings().startupCheckPages !== false) {
          const bc = cdpSessions.get(profileId);
          if (bc) {
            await bc.send('Target.createTarget', { url: 'https://whoer.net' }).catch(() => {});
            await bc.send('Target.createTarget', { url: 'https://ip8.com' }).catch(() => {});
          }
        }
        pc.close();
      } catch (e) {
        broadcast('notice', { type: 'error', message: `Profile window did not come up (kernel problem?): ${e.message}. See mirexa-kernel.log in the profile folder.` });
      }
    })().finally(() => { delete profile._exitInfo; });
  } catch (e) {
    delete profile._exitInfo;
    if (cleanup) cleanup();
    if (locked) { try { await syncClient().unlock(profileId); } catch {} }
    throw e;
  }
  pushState();
  return { ok: true, cdp: runningInfo(profileId) };
}

async function applyLocalApiSettings() {
  const cfg = store.getSettings().localApi || {};
  if (localApi) { await localApi.close().catch(() => {}); localApi = null; }
  if (!cfg.enabled) { pushState(); return { running: false }; }
  const api = createLocalApi({
    store,
    launch: (id) => launchProfile(id),
    stop: async (id) => { const s = await launcher.stop(id); pushState(); return s; },
    runningInfo,
    cookies: {
      list: (id) => cookiesCore.loadCookies(store.cookiesFile(id)),
      set: (id, list) => { const c = cookiesCore.normalizeCookies(list); cookiesCore.saveCookies(store.cookiesFile(id), c); return c.length; },
    },
    apiKey: cfg.apiKey || '',
  });
  const port = await api.listen(Number(cfg.port) || 39217);
  localApi = { ...api, port };
  pushState();
  return { running: true, port };
}

function registerIpc() {
  const handle = (name, fn) => ipcMain.handle(name, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (e) {
      return {
        ok: false, error: e.message, status: e.status, lockedBy: e.lockedBy,
        // Renderer keys the "Open direct anyway / Cancel" dialog off
        // code === 'PROXY_CHECK_FAILED'.
        code: e.code, causeCode: e.causeCode, attempts: e.attempts,
      };
    }
  });
  handle('state:get', () => statePayload());
  // profiles
  handle('profile:create', async (input) => { const p = store.createProfile(input); await syncPush(p); pushState(); return p; });
  handle('profile:bulkCreate', async (opts) => {
    const created = store.bulkCreate(opts);
    if (opts && Array.isArray(opts.proxies) && opts.proxies.length) {
      created.forEach((p, i) => store.updateProfile(p.id, { proxy: opts.proxies[i % opts.proxies.length], proxyType: 'proxy', proxyId: '' }));
    }
    if (loggedIn() && created.length <= 200) for (const p of created) await syncPush(store.getProfile(p.id));
    else if (loggedIn()) broadcast('notice', { type: 'ok', message: `${created.length} profiles created locally — use Push All in Team / Sync to upload them.` });
    pushState(); return { count: created.length };
  });
  handle('profile:bulkImport', async (text) => {
    const { profiles, errors } = parseBulkImport(text);
    const created = store.importProfiles(profiles);
    if (loggedIn() && created.length <= 200) for (const p of created) await syncPush(p);
    pushState();
    return { count: created.length, errors };
  });
  handle('profile:bulkEdit', async (ids, patch, opts) => { const n = store.bulkEdit(ids, patch, opts); if (loggedIn()) for (const id of ids) await syncPush(store.getProfile(id)); pushState(); return { count: n }; });
  handle('profile:update', async (id, patch) => { const p = store.updateProfile(id, patch); await syncPush(p); pushState(); return p; });
  handle('profile:clone', async (id) => { const p = store.cloneProfile(id); await syncPush(p); pushState(); return p; });
  handle('profile:delete', async (id) => {
    if (launcher.isRunning(id)) { await captureLiveCookies(id); await launcher.stop(id); }
    const removed = store.deleteProfile(id);
    await syncCall((c) => c.deleteProfile(id), 'Server delete failed');
    pushState(); return { removed };
  });
  handle('profile:restore', async (id) => {
    const ok = store.restoreProfile(id);
    await syncCall((c) => c.restoreProfile(id), 'Server restore failed');
    pushState(); return { ok };
  });
  handle('profile:permanentDelete', async (id) => {
    if (launcher.isRunning(id)) await launcher.stop(id);
    const ok = store.permanentDelete(id);
    await syncCall((c) => c.permanentDeleteProfile(id), 'Server permanent delete failed');
    pushState(); return { ok };
  });
  handle('profile:export', (ids) => store.exportProfiles(ids));
  handle('profile:launch', (id, opts) => launchProfile(id, opts || {}));
  handle('profile:stop', async (id) => { await captureLiveCookies(id); const stopped = await launcher.stop(id); pushState(); return { stopped }; });
  handle('profile:openBatch', async (ids, delayMs = 700, opts = {}) => {
    // Batch respects the gate: a profile whose proxy check fails is
    // reported in results (code PROXY_CHECK_FAILED) and NOT opened
    // direct. forceDirect only applies if the caller explicitly
    // passes it for the whole batch.
    const results = [];
    for (const id of ids) {
      try { await launchProfile(id, { forceDirect: !!(opts && opts.forceDirect) }); results.push({ id, ok: true }); }
      catch (e) { results.push({ id, ok: false, error: e.message, code: e.code }); }
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    }
    pushState();
    return { results, opened: results.filter((r) => r.ok).length };
  });
  handle('profile:regenSeed', (id) => {
    const p = store.getProfile(id);
    const updated = store.updateProfile(id, { fingerprint: { ...p.fingerprint, seed: randomSeed() } });
    pushState(); return updated;
  });
  handle('fingerprint:random', (over) => randomFingerprint(over || {}));
  // Consistency API for the wizard: check returns
  // [{code, severity, field, message}]; resolve returns
  // {fingerprint, changes, warnings} (see fingerprint.js).
  handle('fingerprint:checkConsistency', (fp) => checkFingerprintConsistency(fp || {}));
  handle('fingerprint:resolveConsistency', (fp) => resolveConsistency(fp || {}));
  handle('fingerprint:applyCountry', (fp, countryCode) => applyCountry(fp || {}, countryCode));
  handle('fingerprint:uaPresets', () => UA_PRESETS);
  // groups
  handle('group:add', (name) => { const g = store.addGroup(name); pushState(); return g; });
  handle('group:rename', (oldName, newName) => { const g = store.renameGroup(oldName, newName); pushState(); return g; });
  handle('group:delete', (name) => { const g = store.deleteGroup(name); pushState(); return g; });
  handle('group:setExtensions', (group, ids) => { const r = store.setGroupExtensions(group, ids); pushState(); return r; });
  // proxies
  handle('proxy:check', async (proxyStr) => checkProxy(proxyStr));
  handle('proxy:mask', (proxyStr) => maskProxy(proxyStr));
  handle('proxy:dynamicFetch', (url) => fetchDynamicProxy(url));
  handle('proxies:list', () => store.listProxies());
  handle('proxies:add', async (input) => {
    parseProxy(input.proxy);
    const px = store.addProxy(input);
    await syncCall((c) => c.createProxy(px), 'Proxy sync failed');
    pushState(); return px;
  });
  handle('proxies:update', async (id, patch) => {
    if (patch.proxy) parseProxy(patch.proxy);
    const px = store.updateProxy(id, patch);
    await syncCall((c) => c.updateProxy(id, px), 'Proxy sync failed');
    pushState(); return px;
  });
  handle('proxies:delete', async (id) => {
    const ok = store.deleteProxy(id);
    await syncCall((c) => c.deleteProxy(id), 'Proxy sync failed');
    pushState(); return { ok };
  });
  handle('proxies:bulkImport', async (text) => {
    const { proxies, errors } = parseBulkProxies(text);
    const added = proxies.map((p) => store.addProxy(p));
    for (const px of added) await syncCall((c) => c.createProxy(px), 'Proxy sync failed');
    pushState();
    return { count: added.length, errors };
  });
  handle('proxies:assign', (proxyId, profileIds) => {
    const lib = store.data.proxies.find((p) => p.id === proxyId);
    if (!lib) throw new Error('Proxy not found');
    for (const id of profileIds) store.updateProfile(id, { proxyId, proxy: lib.proxy, proxyType: 'proxy' });
    pushState();
    return { count: profileIds.length };
  });
  handle('proxies:syncPull', async () => {
    const remote = await syncClient().listProxies();
    const list = Array.isArray(remote) ? remote : (remote.proxies || []);
    let added = 0;
    for (const item of list) {
      if (!item || !item.proxy) continue;
      if (store.data.proxies.some((p) => p.id === item.id)) store.updateProxy(item.id, item);
      else { store.addProxy(item); added++; }
    }
    pushState();
    return { added, total: list.length };
  });
  // cookies
  handle('cookies:import', (id, text) => {
    let cookies;
    try { cookies = cookiesCore.normalizeCookies(JSON.parse(text)); }
    catch { cookies = cookiesCore.normalizeCookies(text); } // Netscape / Name=Value text
    cookiesCore.saveCookies(store.cookiesFile(id), cookies);
    return { count: cookies.length };
  });
  handle('cookies:export', async (id) => {
    const entry = launcher.running.get(id);
    if (entry && entry.debugPort) {
      try {
        const cookies = await cookiesCore.exportCookiesViaCdp(entry.debugPort);
        cookiesCore.saveCookies(store.cookiesFile(id), cookies);
        return { cookies, source: 'browser' };
      } catch {}
    }
    return { cookies: cookiesCore.loadCookies(store.cookiesFile(id)), source: 'stored' };
  });
  handle('cookies:count', (id) => cookiesCore.loadCookies(store.cookiesFile(id)).length);
  handle('cookies:list', async (id) => {
    const entry = launcher.running.get(id);
    if (entry && entry.debugPort) {
      try {
        const cookies = await cookiesCore.exportCookiesViaCdp(entry.debugPort);
        cookiesCore.saveCookies(store.cookiesFile(id), cookies);
        return { cookies, source: 'browser' };
      } catch {}
    }
    return { cookies: cookiesCore.loadCookies(store.cookiesFile(id)), source: 'stored' };
  });
  handle('cookies:upsert', async (id, cookie) => {
    const cookies = cookiesCore.upsertCookie(cookiesCore.loadCookies(store.cookiesFile(id)), cookie);
    cookiesCore.saveCookies(store.cookiesFile(id), cookies);
    const entry = launcher.running.get(id);
    if (entry && entry.debugPort) await cookiesCore.injectCookies(entry.debugPort, cookies).catch(() => {});
    return { cookies, count: cookies.length };
  });
  handle('cookies:delete', async (id, key) => {
    const cookies = cookiesCore.deleteCookie(cookiesCore.loadCookies(store.cookiesFile(id)), key);
    cookiesCore.saveCookies(store.cookiesFile(id), cookies);
    const entry = launcher.running.get(id);
    if (entry && entry.debugPort) {
      const [domain, pathPart, name] = String(key).split('|');
      try { const pc = await pageClient(entry.debugPort); await pc.send('Network.deleteCookies', { name, domain, path: pathPart || '/' }); pc.close(); } catch {}
    }
    return { cookies, count: cookies.length };
  });
  // extensions
  handle('extensions:list', () => store.listExtensions());
  handle('extensions:installStore', async (input) => {
    const meta = await extCore.installFromStore(input, store.extensionsDir());
    store.addExtension(meta);
    await syncCall((c) => c.createExtension({ id: meta.id, name: meta.name, version: meta.version, source: meta.source, storeId: meta.storeId }), 'Extension sync failed');
    pushState(); return meta;
  });
  handle('extensions:installZip', async (base64, fileName) => {
    const meta = extCore.installFromBuffer(Buffer.from(base64, 'base64'), store.extensionsDir(), { source: 'zip', fileName });
    store.addExtension(meta);
    await syncCall((c) => c.createExtension({ id: meta.id, name: meta.name, version: meta.version, source: 'zip' }), 'Extension sync failed');
    pushState(); return meta;
  });
  handle('extensions:delete', async (id) => {
    const meta = store.listExtensions().find((e) => e.id === id);
    const ok = store.deleteExtension(id);
    if (meta && meta.path) fs.rmSync(meta.path, { recursive: true, force: true });
    await syncCall((c) => c.deleteExtension(id), 'Extension sync failed');
    pushState(); return { ok };
  });
  handle('extensions:syncPull', async () => {
    const remote = await syncClient().listExtensions();
    const list = Array.isArray(remote) ? remote : (remote.extensions || []);
    return { total: list.length, remote: list };
  });
  // settings / kernel
  handle('settings:set', async (patch) => {
    const { token, user, team, ...safe } = patch || {};
    const s = store.setSettings(safe);
    if (safe.kernelPath !== undefined && launcher) launcher.kernelPath = safe.kernelPath;
    if (safe.localApi !== undefined) await applyLocalApiSettings().catch((e) => broadcast('notice', { type: 'error', message: `Local API: ${e.message}` }));
    pushState();
    return { ...s, token: undefined, loggedIn: loggedIn() };
  });
  handle('kernel:detect', () => kernelCore.detectDevKernel(path.join(__dirname, '..')));
  handle('kernel:tags', () => KERNEL_TAGS);
  handle('kernel:checkUpdate', () => kernelCore.checkKernelUpdate());
  handle('kernel:download', async (tag) => {
    const version = tag || KERNEL_TAGS[0];
    const exe = await kernelCore.downloadKernelVersion(app.getPath('userData'), version, (got, total) => {
      broadcast('kernel:progress', { got, total, percent: total ? Math.round((got / total) * 100) : null });
    });
    const kernels = { ...(store.getSettings().kernels || {}), [version]: exe };
    store.setSettings({ kernelPath: exe, kernels });
    if (launcher) launcher.kernelPath = exe;
    pushState();
    return { kernelPath: exe, version };
  });
  handle('kernel:browse', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Select browser kernel executable',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'Executable', extensions: ['exe'] }] : [],
    });
    if (result.canceled || !result.filePaths[0]) return { kernelPath: store.getSettings().kernelPath };
    store.setSettings({ kernelPath: result.filePaths[0] });
    if (launcher) launcher.kernelPath = result.filePaths[0];
    pushState();
    return { kernelPath: result.filePaths[0] };
  });
  // synchronizer
  handle('sync2:start', async (masterId, targetIds) => {
    if (synchronizer) { synchronizer.stop(); for (const c of syncClients) c.close(); syncClients = []; synchronizer = null; }
    const masterEntry = launcher.running.get(masterId);
    if (!masterEntry || !masterEntry.debugPort) throw new Error('Master profile is not running');
    const targets = [];
    for (const id of targetIds || []) {
      const entry = launcher.running.get(id);
      if (entry && entry.debugPort) targets.push(await pageClient(entry.debugPort));
    }
    if (!targets.length) throw new Error('No running target profiles selected');
    const master = await pageClient(masterEntry.debugPort);
    syncClients = [master, ...targets];
    synchronizer = new Synchronizer({
      master, targets,
      getMasterUrl: async () => {
        const r = await master.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true });
        return r && r.result && r.result.value;
      },
    });
    const result = await synchronizer.start();
    pushState();
    return result;
  });
  handle('sync2:stop', () => {
    const result = synchronizer ? synchronizer.stop() : { ok: true, forwarded: 0 };
    for (const c of syncClients) c.close();
    syncClients = []; synchronizer = null;
    pushState();
    return result;
  });
  handle('sync2:tile', async (ids) => {
    const clients = [];
    for (const id of ids) {
      const entry = launcher.running.get(id);
      if (entry && entry.debugPort) clients.push(await browserClient(entry.debugPort));
    }
    if (!clients.length) throw new Error('No running profiles to tile');
    try {
      const screen = { width: 1920, height: 1040, x: 0, y: 0 };
      try {
        const { screen: electronScreen } = require('electron');
        const area = electronScreen.getPrimaryDisplay().workArea;
        screen.width = area.width; screen.height = area.height; screen.x = area.x; screen.y = area.y;
      } catch {}
      return { bounds: await tileWindows(clients, screen) };
    } finally { for (const c of clients) c.close(); }
  });
  // team / sync server
  async function afterAuth(data) {
    store.setSettings({ token: data.token, user: data.user });
    try {
      const me = await syncClient().me();
      store.setSettings({ user: me.user || data.user, team: me.team || null });
    } catch {}
    pushState();
    return store.getSettings().user;
  }
  handle('sync:register', async (username, email, password, serverUrl) => {
    if (serverUrl) store.setSettings({ serverUrl });
    const data = await syncClient().register(username, email, password);
    if (data && data.token) return afterAuth(data);
    return data; // { ok, codeSent, emailSent } — verify with sync:verifyCode
  });
  handle('sync:requestCode', async (email) => {
    return syncClient().requestCode(email);
  });
  handle('sync:verifyCode', async (email, code) => {
    const data = await syncClient().verifyCode(email, code);
    if (data && data.token) return afterAuth(data);
    return data;
  });
  handle('sync:login', async (username, password, serverUrl) => {
    if (serverUrl) store.setSettings({ serverUrl });
    const data = await syncClient().login(username, password);
    return afterAuth(data);
  });
  handle('sync:logout', () => { store.setSettings({ token: '', user: null, team: null }); pushState(); return { ok: true }; });
  handle('sync:me', async () => {
    const me = await syncClient().me();
    store.setSettings({ user: me.user, team: me.team || null });
    pushState();
    return me;
  });
  handle('sync:pull', async () => {
    const remote = await syncClient().listProfiles();
    const list = Array.isArray(remote) ? remote : (remote.profiles || []);
    let added = 0, updated = 0;
    for (const item of list) {
      const profile = item.profile || item;
      if (!profile || !profile.id) continue;
      if (store.getProfile(profile.id)) { store.updateProfile(profile.id, profile); updated++; }
      else { if (!profile.number) profile.number = store.nextNumber(); store.data.profiles.push(profile); added++; }
    }
    store.save(); pushState();
    return { added, updated, total: list.length };
  });
  handle('sync:pushAll', async () => {
    const client = syncClient();
    let pushed = 0;
    for (const p of store.listProfiles()) { await client.pushProfile(p); pushed++; }
    return { pushed };
  });
  handle('team:members', () => syncClient().listMembers());
  handle('team:addMember', (member) => syncClient().addMember(member));
  handle('team:updateMember', (id, patch) => syncClient().updateMember(id, patch));
  handle('team:removeMember', (id) => syncClient().removeMember(id));
  handle('team:logs', (limit) => syncClient().logs(limit || 100));
  handle('transfer:create', async (profileId, includeProxy) => {
    const profile = store.getProfile(profileId);
    if (profile) await syncClient().pushProfile(profile);
    return syncClient().createTransfer(profileId, !!includeProxy);
  });
  handle('transfer:redeem', async (code) => {
    const result = await syncClient().redeemTransfer(code);
    const profile = result && (result.profile || result);
    if (profile && profile.id && !store.getProfile(profile.id)) {
      if (!profile.number) profile.number = store.nextNumber();
      store.data.profiles.push(profile);
      store.save();
    }
    pushState();
    return result;
  });
  handle('users:list', () => syncClient().listUsers());
  handle('users:create', (user) => syncClient().createUser(user));
  handle('users:delete', (id) => syncClient().deleteUser(id));
  handle('shell:openDataDir', () => shell.openPath(dataDir()));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 640,
    backgroundColor: '#f4f6fa',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  const query = {};
  if (process.env.MIREXA_DEMO) query.demo = '1';
  if (process.env.MIREXA_SCREENSHOT_VIEW) query.view = process.env.MIREXA_SCREENSHOT_VIEW;
  if (process.env.MIREXA_SCREENSHOT_LANG) query.lang = process.env.MIREXA_SCREENSHOT_LANG;
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query });
  if (process.env.MIREXA_SCREENSHOT) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 2200));
      const image = await win.webContents.capturePage();
      fs.writeFileSync(process.env.MIREXA_SCREENSHOT, image.toPNG());
      app.quit();
    });
  }
}

app.whenReady().then(async () => {
  store = new Store(dataDir());
  const settings = store.getSettings();
  let kernelPath = settings.kernelPath;
  if (!kernelPath || !fs.existsSync(kernelPath)) {
    kernelPath = kernelCore.detectDevKernel(path.join(__dirname, '..')) || kernelPath;
    if (kernelPath) store.setSettings({ kernelPath });
  }
  launcher = new Launcher({
    kernelPath,
    dataDir: dataDir(),
    onStateChange: () => pushState(),
  });
  registerIpc();
  createWindow();
  if ((store.getSettings().localApi || {}).enabled) {
    applyLocalApiSettings().catch(() => {});
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', async () => {
  if (synchronizer) synchronizer.stop();
  if (localApi) await localApi.close().catch(() => {});
  if (launcher) await launcher.stopAll().catch(() => {});
  if (process.platform !== 'darwin') app.quit();
});
