'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { randomFingerprint, KERNEL_TAGS } = require('./fingerprint');

const DEFAULT_SERVER_URL = ''; // Local storage is the default for now - no sync server. Set a server URL in Settings to enable sync.

function newId() { return crypto.randomUUID(); }
function randomSeed() { return crypto.randomInt(1, 0x7fffffff); } // positive 32-bit int
/** Deep copy for plain JSON-shaped config (ssh/dynamicProxy/fingerprint). */
function deepCopy(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}
/** rm -rf `target` only if it is strictly inside `baseDir` (traversal guard). */
function removeInside(baseDir, target) {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(target);
  if (resolved === base || !resolved.startsWith(base + path.sep)) return false;
  fs.rmSync(resolved, { recursive: true, force: true });
  return true;
}

function defaultFingerprint(over = {}) {
  return {
    seed: randomSeed(),
    platform: 'windows',
    platformVersion: '10.0.0',
    brand: 'Chrome',
    brandVersion: '150.0.7871.186',
    hardwareConcurrency: 8,
    timezone: 'Asia/Dhaka',
    language: 'en-US',
    acceptLanguage: 'en-US,en',
    userAgentMode: 'auto', userAgent: '', kernelVersion: KERNEL_TAGS[0],
    deviceMemory: 8, screen: '1920x1080', webrtc: 'proxy-only',
    fonts: 'spoof', clientRects: 'spoof', webgpu: 'spoof',
    mediaDevices: 'spoof', voices: 'spoof',
    // Geolocation: mode auto = follow proxy exit IP, manual = fields below,
    // off = blocked. City/country are display + consistency data; CDP
    // application of lat/lng is core's job.
    geo: { mode: 'off', latitude: null, longitude: null, city: '', country: '', countryCode: '' },
    // Wizard (AdsPower/ixBrowser union) fields. 'noise' == legacy 'spoof'.
    canvas: 'noise', audio: 'noise', webglImage: 'noise',
    webglMetadata: 'noise', webglVendor: '', webglRenderer: '',
    timezoneMode: 'ip', languageMode: 'ip', resolutionMode: 'predefined',
    deviceName: '', deviceNameMode: 'noise', macAddress: '', macMode: 'noise',
    doNotTrack: 'default', hardwareAcceleration: 'default',
    displayLanguage: '', fontsCustom: '', geoPermission: 'ask', geoAccuracy: 1000,
    mediaDeviceCounts: { audioinput: 1, videoinput: 1, audiooutput: 1 },
    allowScanPorts: '', tlsMode: 'default',
    // Union additions (Dolphin/GoLogin/Multilogin/Kameleo/Hidemyacc/Linken).
    // Presented + saved; launch-side application is core's job (see UNION-CHECKLIST.md).
    colorDepth: 24, devicePixelRatio: 1, dpr: 1, touchPoints: 0,
    batteryMode: 'noise', batteryLevel: 87, batteryCharging: false,
    sensorMode: 'noise', canvasNoise: 0.1, audioNoise: 0.1, webglNoise: 0.5,
    clientRectsNoise: 0.5, webglPreset: '', clientHints: 'default',
    generationMode: 'standard', enablePlugins: false, fontsMasking: true,
    webrtcPublicIp: '', osSpec: '', deviceModel: '', gpuClass: '',
    ...deepCopy(over),
  };
}
function makeProfile(input = {}) {
  const now = new Date().toISOString();
  return {
    id: input.id || newId(),
    name: input.name || 'New Profile',
    group: input.group || '',
    tags: Array.isArray(input.tags) ? [...input.tags] : [],
    proxy: input.proxy || '',
    notes: input.notes || '',
    // Union additions: Dolphin/Linken-style organisation + proxy metadata.
    status: input.status || 'active', // active | warming | live | banned | archived
    colorLabel: input.colorLabel || '', // '', red, orange, yellow, green, blue, violet, pink, grey
    profileType: input.profileType || 'general', // general | facebook | google | tiktok | amazon | ebay | crypto | shopping
    proxyNotes: input.proxyNotes || '',
    proxyCountry: input.proxyCountry || '', // last checked exit country name
    proxyCountryCode: input.proxyCountryCode || '', // last checked exit country code (US, GB, …)
    startupUrl: input.startupUrl || '',
    proxyId: input.proxyId || '',
    proxyType: input.proxyType || 'proxy', // proxy | ssh | dynamic | direct | socks4 | tor | localhost
    ssh: deepCopy(input.ssh || null),
    dynamicProxy: deepCopy(input.dynamicProxy || null), // {url, fetchOnOpen, fetchOnCheckFail}
    extensionIds: Array.isArray(input.extensionIds) ? [...input.extensionIds] : [],
    syncPrefs: { cookies: true, bookmarks: true, localStorage: true, extensionData: false, indexedDb: true, passwords: false, history: false, ...(input.syncPrefs || {}) },
    // Preference / Advanced tab (ixBrowser Preference + AdsPower Advanced).
    preferences: {
      blockImages: false, blockAudio: false, blockVideo: false,
      restoreLastSession: false, startupUrls: [], showBookmarksBar: true,
      blockNotifications: false, blockPasswordSave: false, blockRestorePrompt: false,
      keepCookiesValid: false, checkProxyOnOpen: true, onlyOpenWithProxy: true,
      randomFingerprintOnOpen: false, showProfileInfoPage: true,
      showProxyInAddressBar: false, ipChecker: 'auto',
      // Union additions (GoLogin/Linken/Dolphin/Hidemyacc browser settings).
      homepage: '', newTabPage: 'homepage', // homepage | blank | startupUrls
      searchEngine: 'Google', downloadFolder: '', askDownloadLocation: false,
      bookmarksText: '', // GoLogin format, one per line: folder::name::url | name::url | url
      warmupEnabled: false, warmupUrls: [], // Cookie Robot / warm-up: visit on open
      mediaAutoplay: true, blockPopups: false,
      saveHistory: true, savePasswords: false, memorySaver: false,
      autoLang: true, quickProfile: false, cookieAutoRefresh: false,
      rotateProxyOnOpen: false, customDns: '',
      ...(deepCopy(input.preferences || {})),
    },
    platformAccounts: Array.isArray(input.platformAccounts) ? deepCopy(input.platformAccounts) : [],
    changeIpUrl: input.changeIpUrl || '',
    portScanProtection: !!input.portScanProtection,
    number: input.number || null,
    deletedAt: input.deletedAt || null,
    fingerprint: defaultFingerprint(input.fingerprint || {}),
    createdAt: input.createdAt || now,
    updatedAt: now,
    lastOpenedAt: input.lastOpenedAt || null,
  };
}

/**
 * JSON file store with atomic writes. Handles thousands of profiles.
 * LAZY: creating a profile never creates its user-data-dir; that happens
 * only on first launch (see launcher).
 */
class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'antidetect.json');
    this.data = { profiles: [], groups: [], proxies: [], extensions: [], groupExtensions: {}, settings: { kernelPath: '', kernels: {}, serverUrl: DEFAULT_SERVER_URL, token: '', user: null, team: null, language: 'en', localApi: { enabled: false, port: 39217, apiKey: '' } } };
    this.load();
  }
  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return this.data; // first run: start empty
      throw e;
    }
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      // Corrupt store must not crash the app: preserve the bad file for
      // forensics/recovery and start empty.
      this.backupCorruptFile();
      return this.data;
    }
    this.data.profiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
    this.data.groups = Array.isArray(parsed.groups) ? parsed.groups : [];
    this.data.proxies = Array.isArray(parsed.proxies) ? parsed.proxies : [];
    this.data.extensions = Array.isArray(parsed.extensions) ? parsed.extensions : [];
    this.data.groupExtensions = (parsed.groupExtensions && typeof parsed.groupExtensions === 'object' && !Array.isArray(parsed.groupExtensions))
      ? parsed.groupExtensions : {};
    this.data.settings = { ...this.data.settings, ...((parsed.settings && typeof parsed.settings === 'object') ? parsed.settings : {}) };
    return this.data;
  }
  backupCorruptFile() {
    let dest = `${this.file}.corrupt-${Date.now()}`;
    for (let n = 1; fs.existsSync(dest); n++) dest = `${this.file}.corrupt-${Date.now()}-${n}`;
    try { fs.renameSync(this.file, dest); }
    catch { try { fs.copyFileSync(this.file, dest); } catch { /* start empty regardless */ } }
    return dest;
  }
  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file); // atomic on same filesystem
  }
  // profiles
  listProfiles({ deleted = false } = {}) { return this.data.profiles.filter((p) => deleted ? !!p.deletedAt : !p.deletedAt); }
  listAllProfiles() { return this.data.profiles; }
  nextNumber() { return this.data.profiles.reduce((m, p) => Math.max(m, p.number || 0), 0) + 1; }
  getProfile(id) { return this.data.profiles.find((p) => p.id === id) || null; }
  createProfile(input = {}) {
    if (input && input.id && this.getProfile(input.id)) {
      throw new Error(`Duplicate profile id: ${input.id}`);
    }
    const p = makeProfile(input || {});
    if (!p.number) p.number = this.nextNumber();
    this.data.profiles.push(p);
    this.save();
    return p;
  }
  bulkCreate({ prefix = 'Profile', count = 1, startAt = 1, group = '', tags = [], proxy = '', fingerprint = {} } = {}) {
    count = Math.max(0, Math.floor(count)); // unlimited: no cap
    const created = [];
    for (let i = 0; i < count; i++) {
      const p = makeProfile({
        name: `${prefix} ${startAt + i}`,
        group, tags: [...tags], proxy,
        fingerprint: { ...fingerprint, seed: randomSeed() },
      });
      p.number = this.nextNumber();
      this.data.profiles.push(p);
      created.push(p);
    }
    this.save(); // single write for the whole batch
    return created;
  }
  updateProfile(id, patch) {
    const p = this.getProfile(id);
    if (!p) throw new Error('Profile not found');
    const { id: _ignore, createdAt: _c, ...rest } = patch || {};
    Object.assign(p, deepCopy(rest));
    if (patch && patch.fingerprint) p.fingerprint = { ...p.fingerprint, ...deepCopy(patch.fingerprint) };
    p.updatedAt = new Date().toISOString();
    this.save();
    return p;
  }
  cloneProfile(id, name) {
    const src = this.getProfile(id);
    if (!src) throw new Error('Profile not found');
    const copy = makeProfile({
      name: name || `${src.name} (copy)`,
      group: src.group, tags: [...src.tags], proxy: src.proxy, notes: src.notes,
      status: src.status || 'active', colorLabel: src.colorLabel || '',
      profileType: src.profileType || 'general', proxyNotes: src.proxyNotes || '',
      proxyCountry: src.proxyCountry || '', proxyCountryCode: src.proxyCountryCode || '',
      startupUrl: src.startupUrl, proxyId: src.proxyId, proxyType: src.proxyType,
      // Deep copies: mutating the clone's ssh/dynamic config must never
      // leak back into the source profile (no shared references).
      ssh: deepCopy(src.ssh || null), dynamicProxy: deepCopy(src.dynamicProxy || null),
      extensionIds: [...(src.extensionIds || [])],
      syncPrefs: { ...(src.syncPrefs || {}) }, portScanProtection: src.portScanProtection,
      preferences: deepCopy(src.preferences || {}),
      platformAccounts: deepCopy(src.platformAccounts || []), changeIpUrl: src.changeIpUrl || '',
      fingerprint: { ...deepCopy(src.fingerprint || {}), seed: randomSeed() }, // fresh identity
    });
    // Fresh id => fresh profileDir + cookiesFile: the clone deliberately
    // does NOT copy or share the source's cookies file / user-data-dir.
    copy.number = this.nextNumber();
    this.data.profiles.push(copy);
    this.save();
    return copy;
  }
  /** Soft delete -> recycle bin. */
  deleteProfile(id) {
    const p = this.getProfile(id);
    if (!p || p.deletedAt) return false;
    p.deletedAt = new Date().toISOString();
    this.save();
    return true;
  }
  restoreProfile(id) {
    const p = this.getProfile(id);
    if (!p || !p.deletedAt) return false;
    p.deletedAt = null;
    this.save();
    return true;
  }
  permanentDelete(id) {
    const before = this.data.profiles.length;
    this.data.profiles = this.data.profiles.filter((p) => p.id !== id);
    if (this.data.profiles.length === before) return false;
    this.save();
    // Remove the on-disk user-data-dir + stored cookies too, otherwise a
    // "deleted forever" profile's session data lingers on disk. Paths are
    // containment-checked so a crafted id can never escape the data dir.
    removeInside(path.join(this.dataDir, 'profiles'), this.profileDir(id));
    removeInside(path.join(this.dataDir, 'cookies'), this.cookiesFile(id));
    return true;
  }
  importProfiles(inputs) {
    const list = Array.isArray(inputs) ? inputs : [];
    // Reject duplicate ids up front (against the store and within the
    // batch) so a failed import never half-applies.
    const seen = new Set(this.data.profiles.map((p) => p.id));
    for (const input of list) {
      if (input && input.id) {
        if (seen.has(input.id)) throw new Error(`Duplicate profile id: ${input.id}`);
        seen.add(input.id);
      }
    }
    const created = [];
    for (const input of list) {
      const p = makeProfile(input || {});
      // Imported identity must differ from the source: fresh number and a
      // regenerated fingerprint seed, while connection config
      // (proxyType/ssh/dynamicProxy/portScanProtection) is preserved.
      p.number = this.nextNumber();
      const oldSeed = input && input.fingerprint && input.fingerprint.seed;
      do { p.fingerprint.seed = randomSeed(); } while (oldSeed && p.fingerprint.seed === oldSeed);
      p.deletedAt = null;
      this.data.profiles.push(p);
      created.push(p);
    }
    this.save();
    return created;
  }
  bulkEdit(ids, patch, opts) {
    const { bulkEditPatches } = require('./bulk');
    const targets = ids.map((id) => this.getProfile(id)).filter(Boolean);
    for (const { id, patch: p } of bulkEditPatches(targets, patch, opts)) {
      Object.assign(this.getProfile(id), p, { updatedAt: new Date().toISOString() });
    }
    this.save();
    return targets.length;
  }
  exportProfiles(ids) {
    // An explicit selection (even an empty one) exports exactly that
    // selection: exportProfiles([]) exports NONE, never everything.
    // Only a missing argument means "export all".
    const list = Array.isArray(ids)
      ? ids.map((id) => this.getProfile(id)).filter(Boolean)
      : this.listProfiles();
    return list.map(({ deletedAt, ...rest }) => deepCopy(rest));
  }
  // proxy library
  listProxies() {
    return this.data.proxies.map((px) => ({ ...px, usageCount: this.data.profiles.filter((p) => !p.deletedAt && (p.proxyId === px.id || p.proxy === px.proxy)).length }));
  }
  addProxy(input = {}) {
    const px = { id: input.id || newId(), name: input.name || input.proxy || 'Proxy', proxy: input.proxy || '', tags: input.tags || [], createdAt: new Date().toISOString() };
    this.data.proxies.push(px); this.save(); return px;
  }
  updateProxy(id, patch) {
    const px = this.data.proxies.find((x) => x.id === id);
    if (!px) throw new Error('Proxy not found');
    Object.assign(px, patch, { id }); this.save(); return px;
  }
  deleteProxy(id) {
    const before = this.data.proxies.length;
    this.data.proxies = this.data.proxies.filter((x) => x.id !== id);
    if (this.data.proxies.length === before) return false;
    this.save(); return true;
  }
  // extensions
  listExtensions() { return this.data.extensions; }
  addExtension(meta) {
    // Reinstalling the same extension must not duplicate it: match by id,
    // by Chrome Web Store id, or (zip installs) by name+version, and keep
    // the original id so profile/group assignments stay valid.
    const existing = this.data.extensions.findIndex((e) => e.id === meta.id
      || (meta.storeId && e.storeId && e.storeId === meta.storeId)
      || (!meta.storeId && !e.storeId && meta.name && e.name === meta.name
        && String(e.version || '') === String(meta.version || '')));
    if (existing >= 0) {
      const kept = { ...meta, id: this.data.extensions[existing].id };
      this.data.extensions[existing] = kept;
      this.save(); return kept;
    }
    this.data.extensions.push(meta);
    this.save(); return meta;
  }
  deleteExtension(id) {
    const before = this.data.extensions.length;
    this.data.extensions = this.data.extensions.filter((e) => e.id !== id);
    for (const p of this.data.profiles) p.extensionIds = (p.extensionIds || []).filter((x) => x !== id);
    for (const g of Object.keys(this.data.groupExtensions)) this.data.groupExtensions[g] = this.data.groupExtensions[g].filter((x) => x !== id);
    if (this.data.extensions.length === before) return false;
    this.save(); return true;
  }
  setGroupExtensions(group, ids) { this.data.groupExtensions[group] = [...ids]; this.save(); return this.data.groupExtensions; }
  extensionsDir() { return path.join(this.dataDir, 'extensions'); }
  touchOpened(id) {
    const p = this.getProfile(id);
    if (p) { p.lastOpenedAt = new Date().toISOString(); this.save(); }
    return p;
  }
  // groups
  listGroups() {
    const fromProfiles = new Set(this.listProfiles().map((p) => p.group).filter(Boolean));
    return [...new Set([...this.data.groups, ...fromProfiles])].sort();
  }
  addGroup(name) {
    name = String(name || '').trim();
    if (name && !this.data.groups.includes(name)) { this.data.groups.push(name); this.save(); }
    return this.listGroups();
  }
  renameGroup(oldName, newName) {
    const target = String(newName || '').trim();
    if (!target) throw new Error('Group name cannot be empty');
    if (target === oldName) return this.listGroups();
    this.data.groups = [...new Set(this.data.groups.map((g) => (g === oldName ? target : g)))];
    if (!this.data.groups.includes(target)) this.data.groups.push(target);
    for (const p of this.data.profiles) if (p.group === oldName) p.group = target;
    // Migrate the group's extension assignment to the new name (merging
    // with any assignment the target group already has).
    if (Object.prototype.hasOwnProperty.call(this.data.groupExtensions, oldName)) {
      const merged = [...new Set([...(this.data.groupExtensions[target] || []), ...(this.data.groupExtensions[oldName] || [])])];
      this.data.groupExtensions[target] = merged;
      delete this.data.groupExtensions[oldName];
    }
    this.save();
    return this.listGroups();
  }
  deleteGroup(name) {
    this.data.groups = this.data.groups.filter((g) => g !== name);
    for (const p of this.data.profiles) if (p.group === name) p.group = '';
    this.save();
    return this.listGroups();
  }
  // settings
  getSettings() { return { ...this.data.settings }; }
  setSettings(patch) { Object.assign(this.data.settings, patch || {}); this.save(); return this.getSettings(); }
  profileDir(id) { return path.join(this.dataDir, 'profiles', id); }
  cookiesFile(id) { return path.join(this.dataDir, 'cookies', `${id}.json`); }
}
module.exports = { Store, makeProfile, defaultFingerprint, randomSeed, newId, DEFAULT_SERVER_URL, randomFingerprint };
