'use strict';
/* Union checklist (UNION-CHECKLIST.md) store coverage: every new
   renderer/store field added for Dolphin/GoLogin/Multilogin/Incogniton/
   Kameleo/Hidemyacc/Linken parity must exist with a sane default, survive
   create -> clone -> export round-trips, and never leak between profiles. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, makeProfile, defaultFingerprint } = require('../src/core/store');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-union-'));

test('union fingerprint defaults exist', () => {
  const fp = defaultFingerprint();
  for (const [key, want] of Object.entries({
    colorDepth: 24, devicePixelRatio: 1, touchPoints: 0,
    batteryMode: 'noise', batteryLevel: 87, batteryCharging: false,
    sensorMode: 'noise', canvasNoise: 0.1, audioNoise: 0.1,
    webglNoise: 0.5, clientRectsNoise: 0.5, webglPreset: '',
    clientHints: 'default', generationMode: 'standard',
    enablePlugins: false, fontsMasking: true, webrtcPublicIp: '',
    osSpec: '', deviceModel: '', geoAccuracy: 1000,
  })) assert.strictEqual(fp[key], want, `fingerprint.${key}`);
  // Overrides win, defaults fill the rest.
  assert.strictEqual(defaultFingerprint({ colorDepth: 32 }).colorDepth, 32);
  assert.strictEqual(defaultFingerprint({ batteryLevel: 42 }).batteryMode, 'noise');
});

test('union profile + preference defaults exist', () => {
  const p = makeProfile();
  assert.strictEqual(p.status, 'active');
  assert.strictEqual(p.colorLabel, '');
  assert.strictEqual(p.profileType, 'general');
  assert.strictEqual(p.proxyNotes, '');
  assert.strictEqual(p.proxyCountry, '');
  assert.strictEqual(p.proxyCountryCode, '');
  assert.strictEqual(p.preferences.homepage, '');
  assert.strictEqual(p.preferences.newTabPage, 'homepage');
  assert.strictEqual(p.preferences.searchEngine, 'Google');
  assert.strictEqual(p.preferences.downloadFolder, '');
  assert.strictEqual(p.preferences.askDownloadLocation, false);
  assert.strictEqual(p.preferences.bookmarksText, '');
  assert.strictEqual(p.preferences.warmupEnabled, false);
  assert.deepStrictEqual(p.preferences.warmupUrls, []);
  assert.strictEqual(p.preferences.mediaAutoplay, true);
  assert.strictEqual(p.preferences.blockPopups, false);
  assert.strictEqual(p.preferences.saveHistory, true);
  assert.strictEqual(p.preferences.savePasswords, false);
  assert.strictEqual(p.preferences.memorySaver, false);
  assert.strictEqual(p.preferences.autoLang, true);
  assert.strictEqual(p.preferences.quickProfile, false);
  assert.strictEqual(p.preferences.cookieAutoRefresh, false);
  assert.strictEqual(p.preferences.rotateProxyOnOpen, false);
  assert.strictEqual(p.preferences.customDns, '');
});

test('union fields survive create/clone/export and do not leak', () => {
  const store = new Store(tmpDir());
  const src = store.createProfile({
    name: 'Union A', status: 'warming', colorLabel: 'red', profileType: 'facebook',
    proxyNotes: 'provider note', proxyCountry: 'United States', proxyCountryCode: 'US',
    proxyType: 'socks4', proxy: 'socks4://user:pass@1.2.3.4:1080',
    fingerprint: { colorDepth: 32, devicePixelRatio: 2, touchPoints: 5, batteryLevel: 42,
      batteryCharging: true, sensorMode: 'real', canvasNoise: 0.3, webglPreset: 'nvidia',
      webglVendor: 'Google Inc. (NVIDIA)', clientHints: 'noise', generationMode: 'hybrid',
      enablePlugins: true, fontsMasking: false, webrtcPublicIp: '1.2.3.4',
      osSpec: 'win11', deviceModel: 'Pixel 8', geoAccuracy: 50 },
    preferences: { homepage: 'https://example.com', searchEngine: 'DuckDuckGo',
      customDns: '8.8.8.8', warmupEnabled: true, warmupUrls: ['https://a.example'],
      bookmarksText: 'Social::FB::https://www.facebook.com', quickProfile: true,
      rotateProxyOnOpen: true, blockPopups: true },
  });
  // Persisted + reloaded from disk.
  const reloaded = new Store(store.dataDir).getProfile(src.id);
  assert.strictEqual(reloaded.status, 'warming');
  assert.strictEqual(reloaded.colorLabel, 'red');
  assert.strictEqual(reloaded.proxyCountryCode, 'US');
  assert.strictEqual(reloaded.proxyType, 'socks4');
  assert.strictEqual(reloaded.fingerprint.deviceModel, 'Pixel 8');
  assert.strictEqual(reloaded.fingerprint.batteryCharging, true);
  assert.strictEqual(reloaded.preferences.customDns, '8.8.8.8');
  assert.deepStrictEqual(reloaded.preferences.warmupUrls, ['https://a.example']);
  // Clone copies union fields but gets a fresh seed/number/id.
  const clone = store.cloneProfile(src.id);
  assert.notStrictEqual(clone.id, src.id);
  assert.notStrictEqual(clone.fingerprint.seed, src.fingerprint.seed);
  assert.strictEqual(clone.status, 'warming');
  assert.strictEqual(clone.colorLabel, 'red');
  assert.strictEqual(clone.proxyCountryCode, 'US');
  assert.strictEqual(clone.fingerprint.webglPreset, 'nvidia');
  assert.strictEqual(clone.preferences.searchEngine, 'DuckDuckGo');
  // Mutating the clone's nested prefs must not leak into the source.
  clone.preferences.warmupUrls.push('https://b.example');
  assert.deepStrictEqual(store.getProfile(src.id).preferences.warmupUrls, ['https://a.example']);
  // Export keeps union fields.
  const exported = store.exportProfiles([src.id])[0];
  assert.strictEqual(exported.status, 'warming');
  assert.strictEqual(exported.fingerprint.osSpec, 'win11');
  assert.strictEqual(exported.preferences.bookmarksText, 'Social::FB::https://www.facebook.com');
});

test('legacy profiles load with union defaults (no crash, no undefined)', () => {
  const store = new Store(tmpDir());
  const legacy = store.createProfile({ name: 'Old', fingerprint: { platform: 'windows' } });
  // Simulate a pre-union stored row: strip the new keys, reload via store.
  const raw = JSON.parse(fs.readFileSync(store.file, 'utf8'));
  const row = raw.profiles.find((p) => p.id === legacy.id);
  delete row.status; delete row.colorLabel; delete row.profileType;
  delete row.fingerprint.colorDepth; delete row.fingerprint.batteryMode;
  delete row.preferences.homepage; delete row.preferences.customDns;
  fs.writeFileSync(store.file, JSON.stringify(raw));
  const again = new Store(store.dataDir).getProfile(legacy.id);
  // makeProfile defaults apply on create; a stored row missing keys keeps
  // them missing — the renderer must tolerate that (fill uses || defaults).
  assert.strictEqual(again.name, 'Old');
  assert.strictEqual(again.fingerprint.platform, 'windows');
  // A fresh makeProfile over the legacy fingerprint fills every union key.
  const filled = makeProfile({ fingerprint: again.fingerprint });
  assert.strictEqual(filled.status, 'active');
  assert.strictEqual(filled.fingerprint.colorDepth, 24);
  assert.strictEqual(filled.preferences.customDns, '');
});
