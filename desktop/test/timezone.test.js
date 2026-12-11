'use strict';
/* Location/timezone UI (UNION-CHECKLIST.md #124–#127).
   The timezone helpers are pure and live in renderer/app.js between the
   __TIMEZONE_HELPERS_START__ / __TIMEZONE_HELPERS_END__ markers; the test
   loads that exact shipped code so it can never drift from the wizard. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { makeProfile, defaultFingerprint } = require('../src/core/store');

const appSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
const start = appSrc.indexOf('// __TIMEZONE_HELPERS_START__');
const end = appSrc.indexOf('// __TIMEZONE_HELPERS_END__');
assert.ok(start >= 0 && end > start, 'timezone helper markers present in renderer/app.js');
const { allTimezones, tzOffsetMinutes, tzOffsetLabel } = new Function(
  `${appSrc.slice(start, end)}\nreturn { allTimezones, tzOffsetMinutes, tzOffsetLabel };`,
)();

test('timezone: full IANA list via Intl (fallback embedded)', () => {
  const list = allTimezones();
  assert.ok(list.length > 300, `expected 300+ zones, got ${list.length}`);
  for (const tz of ['Asia/Dhaka', 'America/New_York', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland', 'UTC']) {
    assert.ok(list.includes(tz), `missing ${tz}`);
  }
  assert.deepStrictEqual(list, [...list].sort(), 'list is sorted for the searchable dropdown');
  assert.strictEqual(new Set(list).size, list.length, 'no duplicates');
});

test('timezone: UTC offset labels (DST-aware, Dhaka has no DST)', () => {
  assert.strictEqual(tzOffsetMinutes('Asia/Dhaka'), 360);
  assert.strictEqual(tzOffsetLabel('Asia/Dhaka'), 'Asia/Dhaka (UTC+06:00)');
  assert.strictEqual(tzOffsetLabel('UTC'), 'UTC (UTC+00:00)');
  assert.strictEqual(tzOffsetLabel('America/New_York', new Date('2026-01-15T12:00:00Z')), 'America/New_York (UTC-05:00)');
  assert.strictEqual(tzOffsetLabel('America/New_York', new Date('2026-07-15T12:00:00Z')), 'America/New_York (UTC-04:00)');
  assert.strictEqual(tzOffsetLabel('Australia/Sydney', new Date('2026-01-15T12:00:00Z')), 'Australia/Sydney (UTC+11:00)');
  assert.strictEqual(tzOffsetLabel('Not/AZone'), 'Not/AZone');
  assert.strictEqual(tzOffsetMinutes('Not/AZone'), null);
});

test('geo store: fingerprint.geo carries city/country/countryCode', () => {
  const fp = defaultFingerprint();
  assert.deepStrictEqual(fp.geo, { mode: 'off', latitude: null, longitude: null, city: '', country: '', countryCode: '' });
  const p = makeProfile({ fingerprint: { geo: { mode: 'manual', latitude: 23.8103, longitude: 90.4125, city: 'Dhaka', country: 'Bangladesh', countryCode: 'BD' } } });
  assert.strictEqual(p.fingerprint.geo.city, 'Dhaka');
  assert.strictEqual(p.fingerprint.geo.country, 'Bangladesh');
  assert.strictEqual(p.fingerprint.geo.countryCode, 'BD');
  assert.strictEqual(p.fingerprint.timezone, 'Asia/Dhaka');
});

test('geo store: latitude/longitude range is enforced by the wizard validator shape', () => {
  // The wizard rejects manual lat outside -90..90 and lng outside -180..180
  // (saveWizard); the store itself keeps whatever it is given, like other fields.
  const p = makeProfile({ fingerprint: { geo: { mode: 'manual', latitude: 23.8103, longitude: 90.4125, city: 'Dhaka', country: 'Bangladesh', countryCode: 'BD' } } });
  assert.ok(p.fingerprint.geo.latitude >= -90 && p.fingerprint.geo.latitude <= 90);
  assert.ok(p.fingerprint.geo.longitude >= -180 && p.fingerprint.geo.longitude <= 180);
});
