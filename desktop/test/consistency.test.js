'use strict';
/* Fingerprint consistency indicator (UNION-CHECKLIST.md #123).
   The checker is pure and lives in renderer/app.js between the
   __CONSISTENCY_CHECK_START__ / __CONSISTENCY_CHECK_END__ markers; the
   test loads that exact shipped code (plus the PLATFORM_LABELS stub the
   function reads) so the test can never drift from the wizard. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const appSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
const start = appSrc.indexOf('// __CONSISTENCY_CHECK_START__');
const end = appSrc.indexOf('// __CONSISTENCY_CHECK_END__');
assert.ok(start >= 0 && end > start, 'consistency markers present in renderer/app.js');
const stub = "const PLATFORM_LABELS = { windows: 'Windows', macos: 'macOS', linux: 'Linux', iphone: 'iPhone', android: 'Android' };\n";
const checkFingerprintConsistency = new Function(
  `${stub}${appSrc.slice(start, end)}\nreturn checkFingerprintConsistency;`,
)();

const base = {
  platform: 'windows', platformVersion: '10.0.0', brand: 'Chrome',
  kernelVersion: '150.0.7871.186', screen: '1920x1080', deviceMemory: 8,
  devicePixelRatio: 1, touchPoints: 0, webglVendor: '', webglRenderer: '',
  webglPreset: '', osSpec: '', deviceModel: '',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
};

test('consistency: a coherent Windows desktop passes', () => {
  assert.deepStrictEqual(checkFingerprintConsistency(base), []);
  assert.deepStrictEqual(checkFingerprintConsistency({
    ...base, platform: 'iphone', platformVersion: '17.4', screen: '393x852',
    devicePixelRatio: 3, touchPoints: 5, deviceModel: 'iPhone 15',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/150.0.0.0 Mobile/15E148 Safari/604.1',
  }), []);
});

test('consistency: Android UA on Windows platform is flagged', () => {
  const w = checkFingerprintConsistency({
    ...base, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36',
  });
  assert.ok(w.some((x) => /Android/.test(x) && /Windows/.test(x)), JSON.stringify(w));
});

test('consistency: iPhone UA + desktop WebGL, touch on desktop, RAM > 8', () => {
  const w = checkFingerprintConsistency({
    ...base, platform: 'iphone', platformVersion: '17.4', screen: '390x844',
    devicePixelRatio: 3, touchPoints: 5, deviceMemory: 16,
    webglPreset: 'nvidia', webglVendor: 'Google Inc. (NVIDIA)',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/150.0.0.0 Mobile/15E148 Safari/604.1',
  });
  assert.ok(w.some((x) => /desktop GPU/.test(x)), JSON.stringify(w));
  const w2 = checkFingerprintConsistency({ ...base, touchPoints: 5 });
  assert.ok(w2.some((x) => /Touch points/.test(x)), JSON.stringify(w2));
  const w3 = checkFingerprintConsistency({ ...base, deviceMemory: 16 });
  assert.ok(w3.some((x) => /deviceMemory above 8/.test(x)), JSON.stringify(w3));
});

test('consistency: platformVersion/UA mismatch, kernel major, screen/DPR vs model', () => {
  const ios = checkFingerprintConsistency({
    ...base, platform: 'iphone', platformVersion: '16.0', screen: '390x844',
    devicePixelRatio: 3, touchPoints: 5,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/150.0.0.0 Mobile/15E148 Safari/604.1',
  });
  assert.ok(ios.some((x) => /iOS 17\.4.*16\.0|System Version is 16\.0/.test(x)), JSON.stringify(ios));
  const kernel = checkFingerprintConsistency({ ...base, kernelVersion: '148.0.7778.215' });
  assert.ok(kernel.some((x) => /Chrome 150.*kernel is Chrome 148/.test(x)), JSON.stringify(kernel));
  const model = checkFingerprintConsistency({
    ...base, platform: 'android', platformVersion: '14', screen: '1920x1080',
    devicePixelRatio: 1, touchPoints: 5, deviceModel: 'Pixel 8',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36',
  });
  assert.ok(model.some((x) => /Pixel 8.*412x892/.test(x)), JSON.stringify(model));
  assert.ok(model.some((x) => /DPR ~2\.625/.test(x)), JSON.stringify(model));
  assert.ok(model.some((x) => /desktop size/.test(x)), JSON.stringify(model));
  // OS Spec was removed from the wizard (user, 2026-12-11): a stale
  // osSpec value must be ignored, never warned about.
  const spec = checkFingerprintConsistency({ ...base, osSpec: 'mac-arm' });
  assert.deepStrictEqual(spec, [], JSON.stringify(spec));
});

test('consistency: warnings are advisory strings only (never a throw / block)', () => {
  for (const fp of [{}, { platform: 'nonsense' }, { platform: 'windows', userAgent: '' }]) {
    const w = checkFingerprintConsistency(fp);
    assert.ok(Array.isArray(w), 'always returns an array');
    assert.ok(w.every((x) => typeof x === 'string'));
  }
});
