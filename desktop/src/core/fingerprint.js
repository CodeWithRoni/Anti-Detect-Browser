'use strict';
const crypto = require('crypto');
/** Known fingerprint-chromium release tags (from kernel/README-upstream.md). */
const KERNEL_TAGS = [
  '150.0.7871.186', '148.0.7778.215', '144.0.7559.132', '142.0.7444.175',
  '139.0.7258.154', '138.0.7204.183', '136.0.7103.113', '135.0.7049.95',
  '134.0.6998.165', '133.0.6943.126', '132.0.6834.159',
];
const UA_PRESETS = {
  auto: '',
  chrome150win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  chrome148win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
  chrome150mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  edge150win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0',
  chrome150linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  iphone17safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  chrome150android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36',
};
const SCREENS = ['1920x1080', '1366x768', '1536x864', '1440x900', '1600x900', '1280x720', '2560x1440', '1512x982', '1728x1117'];
/** Capital-city coords + timezone + language for common proxy countries. */
const COUNTRIES = {
  BD: { name: 'Bangladesh', tz: 'Asia/Dhaka', lang: 'bn-BD', lat: 23.8103, lon: 90.4125 },
  US: { name: 'United States', tz: 'America/New_York', lang: 'en-US', lat: 38.8951, lon: -77.0363 },
  GB: { name: 'United Kingdom', tz: 'Europe/London', lang: 'en-GB', lat: 51.5074, lon: -0.1278 },
  DE: { name: 'Germany', tz: 'Europe/Berlin', lang: 'de-DE', lat: 52.52, lon: 13.405 },
  FR: { name: 'France', tz: 'Europe/Paris', lang: 'fr-FR', lat: 48.8566, lon: 2.3522 },
  NL: { name: 'Netherlands', tz: 'Europe/Amsterdam', lang: 'nl-NL', lat: 52.3676, lon: 4.9041 },
  SG: { name: 'Singapore', tz: 'Asia/Singapore', lang: 'en-SG', lat: 1.3521, lon: 103.8198 },
  AE: { name: 'UAE', tz: 'Asia/Dubai', lang: 'ar-AE', lat: 25.2048, lon: 55.2708 },
  IN: { name: 'India', tz: 'Asia/Kolkata', lang: 'en-IN', lat: 28.6139, lon: 77.209 },
  PK: { name: 'Pakistan', tz: 'Asia/Karachi', lang: 'en-PK', lat: 33.7294, lon: 73.0931 },
  ID: { name: 'Indonesia', tz: 'Asia/Jakarta', lang: 'id-ID', lat: -6.2088, lon: 106.8456 },
  MY: { name: 'Malaysia', tz: 'Asia/Kuala_Lumpur', lang: 'ms-MY', lat: 3.139, lon: 101.6869 },
  TH: { name: 'Thailand', tz: 'Asia/Bangkok', lang: 'th-TH', lat: 13.7563, lon: 100.5018 },
  VN: { name: 'Vietnam', tz: 'Asia/Ho_Chi_Minh', lang: 'vi-VN', lat: 21.0278, lon: 105.8342 },
  PH: { name: 'Philippines', tz: 'Asia/Manila', lang: 'en-PH', lat: 14.5995, lon: 120.9842 },
  JP: { name: 'Japan', tz: 'Asia/Tokyo', lang: 'ja-JP', lat: 35.6762, lon: 139.6503 },
  KR: { name: 'South Korea', tz: 'Asia/Seoul', lang: 'ko-KR', lat: 37.5665, lon: 126.978 },
  AU: { name: 'Australia', tz: 'Australia/Sydney', lang: 'en-AU', lat: -33.8688, lon: 151.2093 },
  CA: { name: 'Canada', tz: 'America/Toronto', lang: 'en-CA', lat: 43.6532, lon: -79.3832 },
  BR: { name: 'Brazil', tz: 'America/Sao_Paulo', lang: 'pt-BR', lat: -15.8267, lon: -47.9218 },
  RU: { name: 'Russia', tz: 'Europe/Moscow', lang: 'ru-RU', lat: 55.7558, lon: 37.6173 },
  TR: { name: 'Turkey', tz: 'Europe/Istanbul', lang: 'tr-TR', lat: 39.9334, lon: 32.8597 },
  ES: { name: 'Spain', tz: 'Europe/Madrid', lang: 'es-ES', lat: 40.4168, lon: -3.7038 },
  IT: { name: 'Italy', tz: 'Europe/Rome', lang: 'it-IT', lat: 41.9028, lon: 12.4964 },
  PL: { name: 'Poland', tz: 'Europe/Warsaw', lang: 'pl-PL', lat: 52.2297, lon: 21.0122 },
  UA: { name: 'Ukraine', tz: 'Europe/Kyiv', lang: 'uk-UA', lat: 50.4501, lon: 30.5234 },
  EG: { name: 'Egypt', tz: 'Africa/Cairo', lang: 'ar-EG', lat: 30.0444, lon: 31.2357 },
  NG: { name: 'Nigeria', tz: 'Africa/Lagos', lang: 'en-NG', lat: 9.0765, lon: 7.3986 },
  ZA: { name: 'South Africa', tz: 'Africa/Johannesburg', lang: 'en-ZA', lat: -25.7479, lon: 28.2293 },
  MX: { name: 'Mexico', tz: 'America/Mexico_City', lang: 'es-MX', lat: 19.4326, lon: -99.1332 },
  AR: { name: 'Argentina', tz: 'America/Argentina/Buenos_Aires', lang: 'es-AR', lat: -34.6037, lon: -58.3816 },
  HK: { name: 'Hong Kong', tz: 'Asia/Hong_Kong', lang: 'zh-HK', lat: 22.3193, lon: 114.1694 },
  TW: { name: 'Taiwan', tz: 'Asia/Taipei', lang: 'zh-TW', lat: 25.033, lon: 121.5654 },
  CN: { name: 'China', tz: 'Asia/Shanghai', lang: 'zh-CN', lat: 39.9042, lon: 116.4074 },
  SA: { name: 'Saudi Arabia', tz: 'Asia/Riyadh', lang: 'ar-SA', lat: 24.7136, lon: 46.6753 },
  QA: { name: 'Qatar', tz: 'Asia/Qatar', lang: 'ar-QA', lat: 25.2854, lon: 51.531 },
  NP: { name: 'Nepal', tz: 'Asia/Kathmandu', lang: 'ne-NP', lat: 27.7103, lon: 85.3222 },
  LK: { name: 'Sri Lanka', tz: 'Asia/Colombo', lang: 'si-LK', lat: 6.9271, lon: 79.8612 },
  CH: { name: 'Switzerland', tz: 'Europe/Zurich', lang: 'de-CH', lat: 46.948, lon: 7.4474 },
  SE: { name: 'Sweden', tz: 'Europe/Stockholm', lang: 'sv-SE', lat: 59.3293, lon: 18.0686 },
};
function countryInfo(code) { return COUNTRIES[String(code || '').toUpperCase()] || null; }
/** Data-driven spoof-surface mapping (follow-up fields add a row here
 *  + a store default; launch.js/inject.js read the tables, no rewrite).
 *  fingerprint field -> kernel --disable-spoofing token (null = no
 *  kernel token; handled in inject.js / CDP instead). Values
 *  'noise'/'spoof' = spoofing ON, 'real' = spoofing OFF for that surface.
 *  GPU is one kernel toggle shared by webglImage/webglMetadata/webgpu. */
const SPOOF_SURFACES = {
  canvas: 'canvas', audio: 'audio', fonts: 'font', clientRects: 'clientrects',
  webglImage: 'gpu', webglMetadata: 'gpu', webgpu: 'gpu',
  mediaDevices: null, voices: null, // inject.js (enumerateDevices/getVoices)
  doNotTrack: null, // inject.js (navigator.doNotTrack) + CDP DNT header
  webglVendor: null, webglRenderer: null, // kernel removed these in 144+; follow-up decides a path
};
const GPU_SURFACES = ['webglImage', 'webglMetadata', 'webgpu'];
/** Noise/spoof synonyms: wizard saves 'noise', older profiles 'spoof'. */
const isNoise = (v) => v === 'noise' || v === 'spoof' || v === 'on';
const isReal = (v) => v === 'real' || v === 'off' || v === 'none';
/**
 * Apply proxy-country auto-match to a fingerprint (returns new object).
 * With respectModes, fields the user pinned (timezoneMode/languageMode/
 * geoMode 'custom' or 'off', geo.mode 'custom') are NOT overwritten —
 * only 'ip'/'auto' fields follow the exit IP. Without it (explicit
 * "apply country" action) everything is set, as before.
 */
function applyCountry(fp, countryCode, { respectModes = false, latitude = null, longitude = null, timezone = null } = {}) {
  const c = countryInfo(countryCode);
  if (!c) return { ...fp };
  const out = { ...fp };
  const tzPinned = respectModes && (fp.timezoneMode === 'custom' || fp.timezoneMode === 'off');
  const langPinned = respectModes && (fp.languageMode === 'custom' || fp.languageMode === 'off');
  const geoPinned = respectModes && (fp.geoMode === 'custom' || fp.geoMode === 'off'
    || (fp.geo && fp.geo.mode === 'custom'));
  // Exit-IP timezone wins over the capital-city timezone when the
  // check service reported one (e.g. proxy in Los Angeles, not NYC).
  // 'custom'/'off' timezoneMode pins fingerprint.timezone exactly.
  if (!tzPinned) out.timezone = timezone || c.tz;
  if (!langPinned) {
    out.language = c.lang;
    out.acceptLanguage = `${c.lang},${c.lang.split('-')[0]},en`;
  }
  if (!geoPinned) {
    // City lat/lng from the exit-IP check wins over the capital-city
    // fallback — a Los Angeles proxy must geolocate to Los Angeles.
    const lat = latitude != null ? Number(latitude) : c.lat;
    const lon = longitude != null ? Number(longitude) : c.lon;
    out.geo = { mode: 'auto', countryCode: String(countryCode).toUpperCase(), latitude: lat, longitude: lon };
  }
  return out;
}
/** Apply a proxy check result (exit IP geo) to a fingerprint.
 *  Convenience wrapper used by launch + tests: exit = checkProxy result. */
function applyExitGeo(fp, exit = {}) {
  if (!exit || !exit.countryCode) return { ...fp };
  return applyCountry(fp, exit.countryCode, {
    respectModes: true,
    latitude: exit.latitude != null ? exit.latitude : null,
    longitude: exit.longitude != null ? exit.longitude : null,
    timezone: exit.timezone || null,
  });
}
/** Device pixel ratio for a fingerprint, from whichever field the
 *  wizard/dataset saved: devicePixelRatio (store) / dpr / deviceScaleFactor.
 *  Dataset models plug in by setting deviceModel + screen +
 *  devicePixelRatio; launch/inject read this one helper. */
function fingerprintDpr(fp = {}, fallback = 1) {
  const raw = fp.devicePixelRatio ?? fp.dpr ?? fp.deviceScaleFactor;
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
/** Does any field want to follow the exit IP? (legacy geo.mode auto counts) */
function followsExitIp(fp = {}) {
  return fp.timezoneMode === 'ip' || fp.languageMode === 'ip' || fp.geoMode === 'ip'
    || (fp.geo && fp.geo.mode === 'auto');
}
/**
 * Effective geolocation override, or null. geoMode ('ip'|'custom'|'off')
 * wins over legacy geo.mode ('auto'|'custom'|'off'); coordinates come
 * from fp.geo (filled from exit IP by applyCountry, or user-entered).
 */
function effectiveGeo(fp = {}) {
  const mode = fp.geoMode || (fp.geo && fp.geo.mode) || 'off';
  if (mode === 'off' || mode === 'none') return null;
  const geo = fp.geo || {};
  const lat = geo.latitude != null ? geo.latitude : fp.latitude;
  const lon = geo.longitude != null ? geo.longitude : fp.longitude;
  if (lat == null || lon == null || Number.isNaN(Number(lat)) || Number.isNaN(Number(lon))) return null;
  return { latitude: Number(lat), longitude: Number(lon), accuracy: Number(geo.accuracy) || Number(fp.geoAccuracy) || 50 };
}

/* ------------------------------------------------------------------ *
 * Consistency: one device, one story. UA <-> platform <-> OS version
 * <-> WebGL vendor/renderer <-> screen/DPR <-> CPU/RAM <-> touch.
 * DEVICE_PRESETS is the data table: new models add a row (dataset
 * agent), resolver/checker/launch/inject read it — no code rewrite.
 * WebGL renderer strings are the values real browsers report through
 * WEBGL_debug_renderer_info (ANGLE-style on Chromium).
 * ------------------------------------------------------------------ */
const DEVICE_PRESETS = [
  // iPhone (Safari WebGL renderer = Apple <chip> GPU)
  { match: /iphone\s*16\s*pro/i, model: 'iPhone 16 Pro', platform: 'iphone', platformVersion: '18.2', screen: '402x874', dpr: 3, cores: 6, memory: 8, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A18 Pro GPU' },
  { match: /iphone\s*16/i, model: 'iPhone 16', platform: 'iphone', platformVersion: '18.2', screen: '393x852', dpr: 3, cores: 6, memory: 8, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A18 GPU' },
  { match: /iphone\s*15\s*pro/i, model: 'iPhone 15 Pro', platform: 'iphone', platformVersion: '17.4', screen: '393x852', dpr: 3, cores: 6, memory: 8, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A17 Pro GPU' },
  { match: /iphone\s*15/i, model: 'iPhone 15', platform: 'iphone', platformVersion: '17.4', screen: '393x852', dpr: 3, cores: 6, memory: 6, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A16 Bionic GPU' },
  { match: /iphone\s*14\s*pro/i, model: 'iPhone 14 Pro', platform: 'iphone', platformVersion: '17.4', screen: '393x852', dpr: 3, cores: 6, memory: 6, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A16 Bionic GPU' },
  { match: /iphone\s*13/i, model: 'iPhone 13', platform: 'iphone', platformVersion: '17.4', screen: '390x844', dpr: 3, cores: 6, memory: 4, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A15 GPU' },
  { match: /iphone\s*se/i, model: 'iPhone SE', platform: 'iphone', platformVersion: '17.4', screen: '375x667', dpr: 2, cores: 6, memory: 4, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A15 GPU' },
  { match: /iphone/i, model: 'iPhone', platform: 'iphone', platformVersion: '17.4', screen: '390x844', dpr: 3, cores: 6, memory: 6, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A16 Bionic GPU' },
  // Android flagships (Snapdragon = Adreno/Qualcomm, Tensor/Exynos = Mali/ARM, Dimensity = Mali/ARM)
  { match: /galaxy\s*s24\s*ultra/i, model: 'Galaxy S24 Ultra', platform: 'android', platformVersion: '14', screen: '412x915', dpr: 3, cores: 8, memory: 8, touch: 5, webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750' },
  { match: /galaxy\s*s24/i, model: 'Galaxy S24', platform: 'android', platformVersion: '14', screen: '360x780', dpr: 3, cores: 8, memory: 8, touch: 5, webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750' },
  { match: /galaxy\s*s23/i, model: 'Galaxy S23', platform: 'android', platformVersion: '14', screen: '360x780', dpr: 3, cores: 8, memory: 8, touch: 5, webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 740' },
  { match: /galaxy\s*a54/i, model: 'Galaxy A54', platform: 'android', platformVersion: '14', screen: '360x780', dpr: 2.625, cores: 8, memory: 8, touch: 5, webglVendor: 'ARM', webglRenderer: 'Mali-G68' },
  { match: /pixel\s*8\s*pro/i, model: 'Pixel 8 Pro', platform: 'android', platformVersion: '14', screen: '412x892', dpr: 2.625, cores: 8, memory: 8, touch: 5, webglVendor: 'ARM', webglRenderer: 'Mali-G710' },
  { match: /pixel\s*8/i, model: 'Pixel 8', platform: 'android', platformVersion: '14', screen: '412x892', dpr: 2.625, cores: 8, memory: 8, touch: 5, webglVendor: 'ARM', webglRenderer: 'Mali-G710' },
  { match: /pixel\s*7/i, model: 'Pixel 7', platform: 'android', platformVersion: '14', screen: '412x892', dpr: 2.625, cores: 8, memory: 8, touch: 5, webglVendor: 'ARM', webglRenderer: 'Mali-G710' },
  { match: /pixel\s*6/i, model: 'Pixel 6', platform: 'android', platformVersion: '13', screen: '412x892', dpr: 2.625, cores: 8, memory: 8, touch: 5, webglVendor: 'ARM', webglRenderer: 'Mali-G78' },
  { match: /oneplus\s*12/i, model: 'OnePlus 12', platform: 'android', platformVersion: '14', screen: '412x919', dpr: 2.625, cores: 8, memory: 8, touch: 5, webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750' },
  { match: /oneplus\s*11/i, model: 'OnePlus 11', platform: 'android', platformVersion: '14', screen: '412x919', dpr: 2.625, cores: 8, memory: 8, touch: 5, webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 740' },
  { match: /xiaomi\s*14/i, model: 'Xiaomi 14', platform: 'android', platformVersion: '14', screen: '393x851', dpr: 2.75, cores: 8, memory: 8, touch: 5, webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750' },
  { match: /redmi\s*note\s*13/i, model: 'Redmi Note 13 Pro', platform: 'android', platformVersion: '14', screen: '393x851', dpr: 2.75, cores: 8, memory: 8, touch: 5, webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 619' },
  // Desktop
  { match: /macbook\s*pro/i, model: 'MacBook Pro', platform: 'macos', platformVersion: '15.3.0', screen: '1512x982', dpr: 2, cores: 12, memory: 8, touch: 0, webglVendor: 'Apple', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)' },
  { match: /macbook/i, model: 'MacBook', platform: 'macos', platformVersion: '15.3.0', screen: '1440x900', dpr: 2, cores: 8, memory: 8, touch: 0, webglVendor: 'Apple', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)' },
  { match: /imac/i, model: 'iMac', platform: 'macos', platformVersion: '15.3.0', screen: '1920x1080', dpr: 2, cores: 8, memory: 8, touch: 0, webglVendor: 'Apple', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)' },
  { match: /thinkpad/i, model: 'ThinkPad', platform: 'windows', platformVersion: '10.0.0', screen: '1920x1080', dpr: 1, cores: 8, memory: 8, touch: 0, webglVendor: 'Intel Inc.', webglRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { match: /xps/i, model: 'Dell XPS', platform: 'windows', platformVersion: '10.0.0', screen: '1920x1080', dpr: 1, cores: 12, memory: 8, touch: 0, webglVendor: 'Intel Inc.', webglRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
];
function findDevicePreset(deviceModel) {
  if (!deviceModel) return null;
  const name = String(deviceModel);
  return DEVICE_PRESETS.find((d) => d.match.test(name)) || null;
}
/** Platform-family defaults when no model preset matches. */
const PLATFORM_DEFAULTS = {
  iphone: { platformVersion: '17.4', cores: 6, memory: 6, touch: 5, webglVendor: 'Apple', webglRenderer: 'Apple A16 Bionic GPU' },
  android: { platformVersion: '14', cores: 8, memory: 8, touch: 5, webglVendor: 'Qualcomm', webglRenderer: 'Adreno (TM) 750' },
  windows: { platformVersion: '10.0.0', cores: 8, memory: 8, touch: 0, webglVendor: 'NVIDIA Corporation', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002560) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  macos: { platformVersion: '15.3.0', cores: 8, memory: 8, touch: 0, webglVendor: 'Apple', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)' },
  linux: { platformVersion: '', cores: 8, memory: 8, touch: 0, webglVendor: 'Intel Inc.', webglRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
};
/** Parse the OS token out of a UA string (or null). */
function parseUaOs(userAgent = '') {
  const ua = String(userAgent);
  let m = ua.match(/iPhone; CPU iPhone OS (\d+_\d+)/);
  if (m) return { platform: 'iphone', version: m[1].replace(/_/g, '.') };
  m = ua.match(/Android (\d+(?:\.\d+)?)/);
  if (m) return { platform: 'android', version: m[1] };
  if (/Windows NT 10\.0/.test(ua)) return { platform: 'windows', version: '10.0.0' };
  if (/Windows NT/.test(ua)) return { platform: 'windows', version: null };
  m = ua.match(/Macintosh; Intel Mac OS X (\d+_\d+)/);
  if (m) return { platform: 'macos', version: m[1].replace(/_/g, '.') + '.0' };
  if (/X11; Linux/.test(ua)) return { platform: 'linux', version: '' };
  return null;
}
const NAVIGATOR_PLATFORM = { windows: 'Win32', macos: 'MacIntel', linux: 'Linux x86_64', iphone: 'iPhone', android: 'Linux armv8l' };
/**
 * Pure consistency check. Returns warnings:
 * [{ code, severity: 'error'|'warning', field, message }]
 * 'error' = a page can see the contradiction directly (UA vs platform,
 * touch on desktop, memory above Chrome's cap); 'warning' = suspicious
 * but not directly provable from one field (screen/DPR vs model).
 */
function checkFingerprintConsistency(fp = {}) {
  const warnings = [];
  const warn = (code, severity, field, message) => warnings.push({ code, severity, field, message });
  const platform = String(fp.platform || '').toLowerCase();
  const preset = findDevicePreset(fp.deviceModel);
  const isMobile = platform === 'iphone' || platform === 'android';
  if (preset && preset.platform !== platform) {
    warn('DEVICE_MODEL_PLATFORM_MISMATCH', 'error', 'deviceModel',
      `Device model "${fp.deviceModel}" is a ${preset.platform} device but platform is "${platform}" — a page sees a ${preset.platform} UA with a ${platform} platform`);
  }
  const uaOs = parseUaOs(fp.userAgent || '');
  if (uaOs && uaOs.platform !== platform) {
    warn('UA_PLATFORM_MISMATCH', 'error', 'userAgent',
      `User-Agent is ${uaOs.platform} but platform is "${platform}" — navigator.userAgent and navigator.platform contradict each other`);
  }
  if (uaOs && fp.platformVersion) {
    const pv = String(fp.platformVersion).replace(/_/g, '.');
    const osVer = uaOs.version;
    if (osVer && platform === 'iphone' && pv.split('.')[0] !== osVer.split('.')[0]) {
      warn('PLATFORM_VERSION_MISMATCH', 'warning', 'platformVersion', `platformVersion ${pv} does not match iOS ${osVer} in the User-Agent`);
    }
    if (osVer && platform === 'android' && pv.split('.')[0] !== osVer.split('.')[0]) {
      warn('PLATFORM_VERSION_MISMATCH', 'warning', 'platformVersion', `platformVersion ${pv} does not match Android ${osVer} in the User-Agent`);
    }
  }
  if (fp.deviceMemory != null && Number(fp.deviceMemory) > 8) {
    warn('MEMORY_OVER_CAP', 'error', 'deviceMemory', `deviceMemory ${fp.deviceMemory}GB exceeds Chrome's real cap of 8GB — real Chrome never reports more`);
  }
  if (fp.hardwareConcurrency != null && Number(fp.hardwareConcurrency) > 64) {
    warn('CPU_UNREALISTIC', 'warning', 'hardwareConcurrency', `hardwareConcurrency ${fp.hardwareConcurrency} is unrealistic for a consumer device`);
  }
  if (!isMobile && (fp.touchPoints > 0 || fp.maxTouchPoints > 0)) {
    warn('TOUCH_ON_DESKTOP', 'error', 'touchPoints', `Touch points set on a desktop platform ("${platform}") — desktops report maxTouchPoints 0`);
  }
  // No TOUCH_MISSING_MOBILE warning: stored profiles default
  // touchPoints to 0, but mobile touch (maxTouchPoints 5) is applied
  // unconditionally by CDP in main.js, so a stored 0 is not a leak.
  if (preset) {
    const screen = fp.screen || (fp.resolution && `${fp.resolution.width}x${fp.resolution.height}`);
    if (screen && screen !== preset.screen) {
      warn('SCREEN_MODEL_MISMATCH', 'warning', 'screen', `Screen ${screen} does not match ${preset.model} (${preset.screen})`);
    }
    const dpr = fingerprintDpr(fp, null);
    if (dpr != null && dpr !== preset.dpr) {
      warn('DPR_MODEL_MISMATCH', 'warning', 'devicePixelRatio', `DPR ${dpr} does not match ${preset.model} (DPR ${preset.dpr})`);
    }
    if (fp.hardwareConcurrency != null && preset.cores && Number(fp.hardwareConcurrency) !== preset.cores) {
      warn('CPU_MODEL_MISMATCH', 'warning', 'hardwareConcurrency', `CPU cores ${fp.hardwareConcurrency} do not match ${preset.model} (${preset.cores} cores)`);
    }
  }
  // WebGL vendor/renderer must agree with each other and the platform.
  const vendor = String(fp.webglVendor || '');
  const renderer = String(fp.webglRenderer || '');
  if (vendor && renderer) {
    const vendorTokens = { Apple: /apple/i, Qualcomm: /adreno/i, ARM: /mali/i, 'NVIDIA Corporation': /nvidia|geforce/i, 'Intel Inc.': /intel|iris/i, 'ATI Technologies Inc.': /amd|radeon/i, 'Google Inc.': /angle/i };
    const re = vendorTokens[vendor];
    if (re && !re.test(renderer)) {
      warn('WEBGL_VENDOR_RENDERER_MISMATCH', 'error', 'webglRenderer', `WebGL vendor "${vendor}" does not match renderer "${renderer}"`);
    }
  }
  if (vendor && platform === 'iphone' && vendor !== 'Apple') {
    warn('WEBGL_PLATFORM_MISMATCH', 'error', 'webglVendor', `iPhone WebGL vendor must be Apple, not "${vendor}"`);
  }
  if (vendor && platform === 'android' && !['Qualcomm', 'ARM'].includes(vendor)) {
    warn('WEBGL_PLATFORM_MISMATCH', 'warning', 'webglVendor', `Android WebGL vendor is usually Qualcomm (Adreno) or ARM (Mali), not "${vendor}"`);
  }
  if (renderer && platform === 'iphone' && !/apple/i.test(renderer)) {
    warn('WEBGL_PLATFORM_MISMATCH', 'error', 'webglRenderer', `iPhone WebGL renderer must be an Apple GPU, not "${renderer}"`);
  }
  if (renderer && platform === 'android' && !/adreno|mali/i.test(renderer)) {
    warn('WEBGL_PLATFORM_MISMATCH', 'error', 'webglRenderer', `Android WebGL renderer must be Adreno or Mali, not "${renderer}"`);
  }
  if (renderer && platform === 'windows' && /apple\s+(a\d+|m\d+)/i.test(renderer)) {
    warn('WEBGL_PLATFORM_MISMATCH', 'error', 'webglRenderer', `Windows WebGL renderer cannot be an Apple GPU: "${renderer}"`);
  }
  if (renderer && /metal renderer/i.test(renderer) && platform !== 'macos' && platform !== 'iphone') {
    warn('WEBGL_PLATFORM_MISMATCH', 'error', 'webglRenderer', `Metal renderer "${renderer}" only exists on Apple platforms, not "${platform}"`);
  }
  if (vendor && platform === 'windows' && vendor === 'Apple') {
    warn('WEBGL_PLATFORM_MISMATCH', 'error', 'webglVendor', 'Windows WebGL vendor cannot be Apple');
  }
  if (vendor && platform === 'linux' && vendor === 'Apple') {
    warn('WEBGL_PLATFORM_MISMATCH', 'error', 'webglVendor', 'Linux WebGL vendor cannot be Apple');
  }
  return warnings;
}
/**
 * Consistency resolver (pure). Fills missing fields from the device
 * preset / platform defaults, fixes hard contradictions, and reports
 * every change: { fingerprint, changes: [{field, from, to, reason}],
 * warnings } — warnings are checkFingerprintConsistency(resolved).
 * Never invents a field the wizard set explicitly except where the
 * value is impossible (deviceMemory > 8 is clamped to Chrome's cap).
 */
function resolveConsistency(fp = {}) {
  const out = { ...fp };
  const changes = [];
  const set = (field, value, reason) => {
    const from = out[field];
    if (from === value) return;
    out[field] = value;
    changes.push({ field, from: from == null ? null : from, to: value, reason });
  };
  const platform = String(out.platform || '').toLowerCase();
  const preset = findDevicePreset(out.deviceModel);
  if (preset && preset.platform !== platform) {
    set('platform', preset.platform, `device model "${out.deviceModel}" is a ${preset.platform} device`);
  }
  const effPlatform = String(out.platform || '').toLowerCase();
  const defaults = preset || PLATFORM_DEFAULTS[effPlatform] || {};
  // A named device model DEFINES its hardware: OS version, screen/DPR
  // (unless the user chose a custom resolution), CPU cores, RAM and
  // GPU. Random/stale values from another platform must not survive
  // (e.g. iPhone profile keeping a Windows NVIDIA renderer).
  if (preset) {
    set('platformVersion', preset.platformVersion, `${preset.model} OS version`);
    if (String(out.resolutionMode || 'predefined').toLowerCase() !== 'custom') {
      set('screen', preset.screen, `${preset.model} screen`);
      set('devicePixelRatio', preset.dpr, `${preset.model} DPR`);
    }
    set('hardwareConcurrency', preset.cores, `${preset.model} CPU cores`);
    set('deviceMemory', Math.min(8, preset.memory), `${preset.model} RAM (Chrome caps deviceMemory at 8)`);
    set('webglVendor', preset.webglVendor, `${preset.model} GPU vendor`);
    set('webglRenderer', preset.webglRenderer, `${preset.model} GPU renderer`);
  } else {
    if (defaults.platformVersion != null && !out.platformVersion) set('platformVersion', defaults.platformVersion, 'platform default');
    if (defaults.cores && !out.hardwareConcurrency) set('hardwareConcurrency', defaults.cores, `${effPlatform} CPU cores`);
    if (defaults.memory && !out.deviceMemory) set('deviceMemory', Math.min(8, defaults.memory), 'device RAM (Chrome caps deviceMemory at 8)');
    if (defaults.webglVendor && !out.webglVendor) set('webglVendor', defaults.webglVendor, 'GPU vendor for this device');
    if (defaults.webglRenderer && !out.webglRenderer) set('webglRenderer', defaults.webglRenderer, 'GPU renderer for this device');
    // Cross-platform GPU preset (e.g. Apple/Metal left over from a
    // macOS random draw on a Windows profile) is a visible lie.
    const gpuCrossPlatform = (effPlatform === 'iphone' && out.webglVendor !== 'Apple')
      || (effPlatform === 'android' && !['Qualcomm', 'ARM'].includes(out.webglVendor))
      || ((effPlatform === 'windows' || effPlatform === 'linux') && out.webglVendor === 'Apple')
      || ((effPlatform === 'windows' || effPlatform === 'linux') && /metal renderer/i.test(String(out.webglRenderer || '')))
      || ((effPlatform === 'windows' || effPlatform === 'linux' || effPlatform === 'macos') && /adreno|mali/i.test(String(out.webglRenderer || '')));
    if (gpuCrossPlatform && defaults.webglVendor) {
      set('webglVendor', defaults.webglVendor, 'GPU vendor reset to this platform');
      set('webglRenderer', defaults.webglRenderer, 'GPU renderer reset to this platform');
    }
  }
  if (Number(out.deviceMemory) > 8) set('deviceMemory', 8, 'Chrome deviceMemory cap is 8');
  const touch = defaults.touch != null ? defaults.touch : (effPlatform === 'iphone' || effPlatform === 'android' ? 5 : 0);
  if (out.touchPoints !== touch) set('touchPoints', touch, 'touch points for this platform');
  return { fingerprint: out, changes, warnings: checkFingerprintConsistency(out) };
}

const pick = (arr) => arr[crypto.randomInt(arr.length)];
/** Locally-administered unicast MAC (overview/store only — a web page
 *  cannot read the MAC address, and faking a JS property would be a
 *  detectable lie, so launch/inject deliberately do not expose it). */
function randomMacAddress() {
  const b = crypto.randomBytes(6);
  b[0] = (b[0] & 0xfc) | 0x02;
  return [...b].map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join(':');
}
function randomDeviceName(platform) {
  const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
  if (platform === 'macos') return pick(['MacBook Pro', 'MacBook Air', 'iMac']) + ` (${tag.slice(0, 4)})`;
  if (platform === 'android') return pick(['Pixel 8', 'Galaxy S24', 'Pixel 7a']);
  if (platform === 'linux') return `DESKTOP-${tag}`;
  return `DESKTOP-${tag}`;
}
/** One-click random fingerprint (consistent platform/screen/cores/RAM). */
function randomFingerprint(over = {}) {
  const platform = pick(['windows', 'windows', 'windows', 'macos']);
  const fp = {
    seed: crypto.randomInt(1, 0x7fffffff),
    platform,
    platformVersion: platform === 'macos' ? pick(['14.5.0', '15.3.0', '13.6.0']) : pick(['10.0.0', '10.0.0', '15.0.0']),
    brand: pick(['Chrome', 'Chrome', 'Chrome', 'Edge']),
    brandVersion: KERNEL_TAGS[0], // must equal kernelVersion or UA-CH contradicts UA
    hardwareConcurrency: pick([4, 6, 8, 8, 12, 16]),
    deviceMemory: pick([4, 8, 8]), // real Chrome caps deviceMemory at 8
    screen: platform === 'macos' ? pick(['1512x982', '1728x1117', '1440x900']) : pick(SCREENS.slice(0, 7)),
    timezone: 'Asia/Dhaka', language: 'en-US', acceptLanguage: 'en-US,en',
    userAgentMode: 'auto', userAgent: '', kernelVersion: KERNEL_TAGS[0],
    webrtc: 'proxy-only',
    // Per-surface noise toggles (wizard vocabulary; 'spoof' from older
    // profiles is accepted everywhere these are read).
    canvas: 'noise', audio: 'noise', webglImage: 'noise', webglMetadata: 'noise',
    fonts: 'noise', clientRects: 'noise', webgpu: 'noise',
    mediaDevices: 'noise', voices: 'noise',
    // 'ip' = follow proxy exit country at launch, 'custom' = values
    // below, 'off' = do not spoof (real system value shows).
    timezoneMode: 'ip', languageMode: 'ip', geoMode: 'ip',
    geo: { mode: 'auto' },
    touchPoints: 0,
    resolutionMode: 'preset',
    deviceName: randomDeviceName(platform),
    devicePixelRatio: 1,
    macAddress: randomMacAddress(),
    doNotTrack: false,
    hardwareAcceleration: 'on',
    ...over,
  };
  // Resolve consistency (fills WebGL preset, cores/RAM, touch, OS
  // version from platform/model); explicit `over` values are kept
  // unless impossible (deviceMemory > 8 clamped).
  return resolveConsistency(fp).fingerprint;
}
module.exports = { KERNEL_TAGS, UA_PRESETS, SCREENS, COUNTRIES, SPOOF_SURFACES, GPU_SURFACES, countryInfo, applyCountry, followsExitIp, effectiveGeo, isNoise, isReal, randomMacAddress, randomDeviceName, fingerprintDpr, DEVICE_PRESETS, findDevicePreset, PLATFORM_DEFAULTS, parseUaOs, checkFingerprintConsistency, resolveConsistency, applyExitGeo, randomFingerprint };
