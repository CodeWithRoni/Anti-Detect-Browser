'use strict';
/* AntiDetect Browser device-model library — SOURCE OF TRUTH.
 * Run `node scripts/generate-devices.js` to regenerate
 *   src/core/devices.js   (Node, require-able from main/preload)
 *   renderer/devices.js  (browser, window.ANTIDETECT_DEVICES)
 * Run with --check to verify the generated files are in sync (no writes).
 *
 * AUTHENTICITY RULES (user core principle):
 * - Every entry is internally consistent: UA <-> OS version <-> screen/DPR
 *   <-> touch, and cpuCores / ramGB / webglVendor / webglRenderer /
 *   gpuClass come from the model's real chipset (CHIPSETS table below).
 * - `estimated: true` means at least one field was derived from the model
 *   class / base variant instead of being individually verified against a
 *   spec sheet (RAM variants, folded-screen sizes, long-tail mid/budget
 *   models). `estimated: false` = flagship/spec-known model, all fields
 *   checked against the real spec. `approx: true` = screen/DPR itself is
 *   approximated (foldables, mainly).
 * - UA model token: the real SM- code where known (Samsung), the real
 *   build/model token where known (OnePlus IN/CPH, etc.), otherwise the
 *   marketing name — which is itself what many real Android UAs carry
 *   (e.g. "Pixel 8", "Redmi Note 13"). Never an invented SM-style code.
 * - iPhone UAs are real Safari UAs: Version/<iOS> + the iOS build token
 *   for that major release. Android/desktop UAs use Chrome 150 — the
 *   current kernel major: a real device today reports current Chrome,
 *   and the consistency checker requires UA major == kernel major.
 * - Screens/DPR follow the core's DEVICE_PRESETS / CONSISTENCY_MODELS
 *   tables wherever they cover a model (same viewport convention), so
 *   picking a model never trips the consistency checker on screen/DPR.
 *   Physical facts the core tables get wrong stay true here and are
 *   listed in test/devices.test.js (EXPECTED_MISMATCHES): Tensor G3
 *   really has 9 cores, iPhone Pro Max screens really are wider than
 *   the base model, Galaxy Ultra DPR really is 3.5 at native QHD+.
 * - WebGL strings follow the core checker's format: short GPU names
 *   on mobile ('Adreno (TM) 740', 'Mali-G715', 'Apple A18 Pro GPU'),
 *   ANGLE strings on desktop, vendor tokens Apple/Qualcomm/ARM/
 *   Intel Inc./NVIDIA Corporation. GPUs the checker does not know yet
 *   (Immortalis, Xclipse, PowerVR, IMG, Maleoon) keep their real names
 *   — the checker allowlist, not the data, needs extending there. */
const fs = require('fs');
const path = require('path');

/* chipset key: [cpuCores, gpuShort, webglVendor, gpuClass, webglRenderer?]
 * webglRenderer is derived: Apple -> chip-specific "Apple <chip> GPU"
 * (iPhone) or the ANGLE Metal string (macOS); mobile GPUs -> the short
 * name real browsers report ('Adreno (TM) 740', 'Mali-G715'); desktop
 * GPUs -> the explicit ANGLE string in the 5th element. Vendor tokens
 * match the core checker's vendorTokens map (Apple/Qualcomm/ARM/
 * Intel Inc./NVIDIA Corporation) so vendor<->renderer always agrees. */
const CHIPSETS = {
  // Apple (iPhone + Mac). iOS WebGL reports vendor "Apple Inc." / "Apple GPU".
  a8: [2, 'PowerVR GX6450', 'Apple', 'apple-a8'],
  a9: [2, 'PowerVR GT7600', 'Apple', 'apple-a9'],
  a10: [4, 'PowerVR GT7600 Plus', 'Apple', 'apple-a10'],
  a11: [6, 'Apple GPU', 'Apple', 'apple-a11'],
  a12: [6, 'Apple GPU', 'Apple', 'apple-a12'],
  a13: [6, 'Apple GPU', 'Apple', 'apple-a13'],
  a14: [6, 'Apple GPU', 'Apple', 'apple-a14'],
  a15: [6, 'Apple GPU', 'Apple', 'apple-a15'],
  a16: [6, 'Apple GPU', 'Apple', 'apple-a16'],
  a17pro: [6, 'Apple GPU', 'Apple', 'apple-a17-pro'],
  a18: [6, 'Apple GPU', 'Apple', 'apple-a18'],
  a18pro: [6, 'Apple GPU', 'Apple', 'apple-a18-pro'],
  a19: [6, 'Apple GPU', 'Apple', 'apple-a19'],
  a19pro: [6, 'Apple GPU', 'Apple', 'apple-a19-pro'],
  m1: [8, 'Apple GPU', 'Apple', 'apple-m1'],
  m2: [8, 'Apple GPU', 'Apple', 'apple-m2'],
  m2max: [12, 'Apple GPU', 'Apple', 'apple-m2-max'],
  m3: [8, 'Apple GPU', 'Apple', 'apple-m3'],
  m4: [10, 'Apple GPU', 'Apple', 'apple-m4'],
  // Qualcomm Snapdragon (Adreno)
  sd821: [4, 'Adreno 530', 'Qualcomm', 'adreno-530'],
  sd835: [8, 'Adreno 540', 'Qualcomm', 'adreno-540'],
  sd845: [8, 'Adreno 630', 'Qualcomm', 'adreno-630'],
  sd855: [8, 'Adreno 640', 'Qualcomm', 'adreno-640'],
  sd860: [8, 'Adreno 640', 'Qualcomm', 'adreno-640'],
  sd865: [8, 'Adreno 650', 'Qualcomm', 'adreno-650'],
  sd870: [8, 'Adreno 650', 'Qualcomm', 'adreno-650'],
  sd888: [8, 'Adreno 660', 'Qualcomm', 'adreno-660'],
  sd8g1: [8, 'Adreno 730', 'Qualcomm', 'adreno-730'],
  'sd8+g1': [8, 'Adreno 730', 'Qualcomm', 'adreno-730'],
  sd8g2: [8, 'Adreno 740', 'Qualcomm', 'adreno-740'],
  sd8g3: [8, 'Adreno 750', 'Qualcomm', 'adreno-750'],
  sd8elite: [8, 'Adreno 830', 'Qualcomm', 'adreno-830'],
  sd8s3: [8, 'Adreno 735', 'Qualcomm', 'adreno-735'],
  sd8s4: [8, 'Adreno 825', 'Qualcomm', 'adreno-825'],
  sd7g1: [8, 'Adreno 644', 'Qualcomm', 'adreno-644'],
  'sd7+g2': [8, 'Adreno 725', 'Qualcomm', 'adreno-725'],
  'sd7+g3': [8, 'Adreno 720', 'Qualcomm', 'adreno-720'],
  sd7g3: [8, 'Adreno 720', 'Qualcomm', 'adreno-720'],
  sd7s2: [8, 'Adreno 710', 'Qualcomm', 'adreno-710'],
  sd7s3: [8, 'Adreno 810', 'Qualcomm', 'adreno-810'],
  sd778: [8, 'Adreno 642L', 'Qualcomm', 'adreno-642l'],
  sd780: [8, 'Adreno 642', 'Qualcomm', 'adreno-642'],
  sd782: [8, 'Adreno 642L', 'Qualcomm', 'adreno-642l'],
  sd6g1: [8, 'Adreno 710', 'Qualcomm', 'adreno-710'],
  sd6g3: [8, 'Adreno 710', 'Qualcomm', 'adreno-710'],
  sd6g4: [8, 'Adreno 810', 'Qualcomm', 'adreno-810'],
  sd695: [8, 'Adreno 619', 'Qualcomm', 'adreno-619'],
  sd690: [8, 'Adreno 619L', 'Qualcomm', 'adreno-619l'],
  sd680: [8, 'Adreno 610', 'Qualcomm', 'adreno-610'],
  sd685: [8, 'Adreno 610', 'Qualcomm', 'adreno-610'],
  sd675: [8, 'Adreno 612', 'Qualcomm', 'adreno-612'],
  sd678: [8, 'Adreno 612', 'Qualcomm', 'adreno-612'],
  sd670: [8, 'Adreno 615', 'Qualcomm', 'adreno-615'],
  sd665: [8, 'Adreno 610', 'Qualcomm', 'adreno-610'],
  sd662: [8, 'Adreno 610', 'Qualcomm', 'adreno-610'],
  sd660: [8, 'Adreno 512', 'Qualcomm', 'adreno-512'],
  sd636: [8, 'Adreno 509', 'Qualcomm', 'adreno-509'],
  sd632: [8, 'Adreno 506', 'Qualcomm', 'adreno-506'],
  sd625: [8, 'Adreno 506', 'Qualcomm', 'adreno-506'],
  sd450: [8, 'Adreno 506', 'Qualcomm', 'adreno-506'],
  sd439: [8, 'Adreno 505', 'Qualcomm', 'adreno-505'],
  sd435: [8, 'Adreno 505', 'Qualcomm', 'adreno-505'],
  sd460: [8, 'Adreno 610', 'Qualcomm', 'adreno-610'],
  sd480: [8, 'Adreno 619', 'Qualcomm', 'adreno-619'],
  sd4g2: [8, 'Adreno 613', 'Qualcomm', 'adreno-613'],
  sd712: [8, 'Adreno 616', 'Qualcomm', 'adreno-616'],
  sd710: [8, 'Adreno 616', 'Qualcomm', 'adreno-616'],
  sd730: [8, 'Adreno 618', 'Qualcomm', 'adreno-618'],
  sd720: [8, 'Adreno 618', 'Qualcomm', 'adreno-618'],
  sd732: [8, 'Adreno 618', 'Qualcomm', 'adreno-618'],
  sd750: [8, 'Adreno 619', 'Qualcomm', 'adreno-619'],
  sd765: [8, 'Adreno 620', 'Qualcomm', 'adreno-620'],
  // MediaTek Dimensity / Helio (Mali / Immortalis / IMG)
  dm9500: [8, 'Immortalis-G925', 'ARM', 'immortalis-g925'],
  dm9400: [8, 'Immortalis-G925', 'ARM', 'immortalis-g925'],
  dm9300: [8, 'Immortalis-G720', 'ARM', 'immortalis-g720'],
  dm9200: [8, 'Immortalis-G715', 'ARM', 'immortalis-g715'],
  dm9000: [8, 'Mali-G710', 'ARM', 'mali-g710'],
  dm8400: [8, 'Mali-G720', 'ARM', 'mali-g720'],
  dm8350: [8, 'Mali-G615', 'ARM', 'mali-g615'],
  dm8300: [8, 'Mali-G615', 'ARM', 'mali-g615'],
  dm8250: [8, 'Mali-G610', 'ARM', 'mali-g610'],
  dm8200: [8, 'Mali-G610', 'ARM', 'mali-g610'],
  dm8100: [8, 'Mali-G610', 'ARM', 'mali-g610'],
  dm8050: [8, 'Mali-G77', 'ARM', 'mali-g77'],
  dm8020: [8, 'Mali-G77', 'ARM', 'mali-g77'],
  dm7300: [8, 'Mali-G615', 'ARM', 'mali-g615'],
  dm7400: [8, 'Mali-G615', 'ARM', 'mali-g615'],
  dm7350: [8, 'Mali-G610', 'ARM', 'mali-g610'],
  dm7200: [8, 'Mali-G610', 'ARM', 'mali-g610'],
  dm7050: [8, 'Mali-G68', 'ARM', 'mali-g68'],
  dm7030: [8, 'Mali-G610', 'ARM', 'mali-g610'],
  dm7020: [8, 'IMG BXM-8-256', 'Imagination Technologies', 'img-bxm-8-256'],
  dm1300: [8, 'Mali-G77', 'ARM', 'mali-g77'],
  dm1200: [8, 'Mali-G77', 'ARM', 'mali-g77'],
  dm1080: [8, 'Mali-G68', 'ARM', 'mali-g68'],
  dm930: [8, 'IMG BXM-8-256', 'Imagination Technologies', 'img-bxm-8-256'],
  dm920: [8, 'Mali-G68', 'ARM', 'mali-g68'],
  dm900: [8, 'Mali-G68', 'ARM', 'mali-g68'],
  dm800: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  dm810: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  dm720: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  dm700: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  dm6300: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  dm6100: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  dm6080: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  dm6020: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  hg100: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  hg99: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  hg96: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  hg95: [8, 'Mali-G76', 'ARM', 'mali-g76'],
  hg90t: [8, 'Mali-G76', 'ARM', 'mali-g76'],
  hg88: [8, 'Mali-G52', 'ARM', 'mali-g52'],
  hg85: [8, 'Mali-G52', 'ARM', 'mali-g52'],
  hg81: [8, 'Mali-G52', 'ARM', 'mali-g52'],
  hg80: [8, 'Mali-G52', 'ARM', 'mali-g52'],
  hg70: [8, 'Mali-G52', 'ARM', 'mali-g52'],
  hg37: [8, 'PowerVR GE8320', 'Imagination Technologies', 'powervr-ge8320'],
  hg35: [8, 'PowerVR GE8320', 'Imagination Technologies', 'powervr-ge8320'],
  hg25: [8, 'PowerVR GE8320', 'Imagination Technologies', 'powervr-ge8320'],
  hp65: [8, 'Mali-G52', 'ARM', 'mali-g52'],
  hp35: [8, 'PowerVR GE8320', 'Imagination Technologies', 'powervr-ge8320'],
  ha25: [8, 'PowerVR GE8320', 'Imagination Technologies', 'powervr-ge8320'],
  ha22: [4, 'PowerVR GE8320', 'Imagination Technologies', 'powervr-ge8320'],
  // Samsung Exynos (Mali / Xclipse)
  ex8895: [8, 'Mali-G71', 'ARM', 'mali-g71'],
  ex9810: [8, 'Mali-G72', 'ARM', 'mali-g72'],
  ex9825: [8, 'Mali-G76', 'ARM', 'mali-g76'],
  ex9820: [8, 'Mali-G76', 'ARM', 'mali-g76'],
  ex990: [8, 'Mali-G77', 'ARM', 'mali-g77'],
  ex2100: [8, 'Mali-G78', 'ARM', 'mali-g78'],
  ex2200: [8, 'Xclipse 920', 'Samsung', 'xclipse-920'],
  ex2400: [8, 'Xclipse 940', 'Samsung', 'xclipse-940'],
  ex7884: [8, 'Mali-G71', 'ARM', 'mali-g71'],
  ex7904: [8, 'Mali-G71', 'ARM', 'mali-g71'],
  ex9611: [8, 'Mali-G72', 'ARM', 'mali-g72'],
  ex850: [8, 'Mali-G52', 'ARM', 'mali-g52'],
  ex1280: [8, 'Mali-G68', 'ARM', 'mali-g68'],
  ex1330: [8, 'Mali-G68', 'ARM', 'mali-g68'],
  ex1380: [8, 'Mali-G68', 'ARM', 'mali-g68'],
  ex1480: [8, 'Xclipse 530', 'Samsung', 'xclipse-530'],
  ex1580: [8, 'Xclipse 540', 'Samsung', 'xclipse-540'],
  // Google Tensor (Mali, G5 = Imagination)
  t1: [8, 'Mali-G78', 'ARM', 'mali-g78'],
  tg2: [8, 'Mali-G710', 'ARM', 'mali-g710'],
  tg3: [9, 'Mali-G715', 'ARM', 'mali-g715'],
  tg4: [8, 'Mali-G715', 'ARM', 'mali-g715'],
  tg5: [8, 'IMG DXT-48-1536', 'Imagination Technologies', 'img-dxt-48-1536'],
  // HiSilicon Kirin (Mali / Maleoon)
  k970: [8, 'Mali-G72', 'ARM', 'mali-g72'],
  k980: [8, 'Mali-G76', 'ARM', 'mali-g76'],
  k985: [8, 'Mali-G77', 'ARM', 'mali-g77'],
  k990: [8, 'Mali-G76', 'ARM', 'mali-g76'],
  k9000: [8, 'Mali-G78', 'ARM', 'mali-g78'],
  k9000s: [8, 'Maleoon 910', 'ARM', 'maleoon-910'],
  k9010: [8, 'Mali-G78', 'ARM', 'mali-g78'],
  k710: [8, 'Mali-G51', 'ARM', 'mali-g51'],
  // Unisoc
  uT820: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  uT765: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  uT750: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  uT700: [8, 'Mali-G52', 'ARM', 'mali-g52'],
  uT616: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  uT612: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  uT606: [8, 'Mali-G57', 'ARM', 'mali-g57'],
  uSC9863: [8, 'PowerVR GE8322', 'Imagination Technologies', 'powervr-ge8322'],
  // Desktop GPUs (vendor = UNMASKED_VENDOR_WEBGL style)
  'intel-uhd-630': [8, 'Intel UHD Graphics 630', 'Intel Inc.', 'intel-uhd-630', 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  'intel-uhd-730': [6, 'Intel UHD Graphics 730', 'Intel Inc.', 'intel-uhd-730', 'ANGLE (Intel, Intel(R) UHD Graphics 730 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  'iris-xe': [8, 'Intel Iris Xe Graphics', 'Intel Inc.', 'intel-iris-xe', 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  'rtx-3060': [8, 'NVIDIA GeForce RTX 3060', 'NVIDIA Corporation', 'nvidia-rtx-3060', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002560) Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  'rtx-4060': [8, 'NVIDIA GeForce RTX 4060', 'NVIDIA Corporation', 'nvidia-rtx-4060', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 (0x00002882) Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  'radeon-780m': [8, 'AMD Radeon 780M', 'Google Inc. (AMD)', 'amd-radeon-780m', 'ANGLE (AMD, AMD Radeon 780M Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  'rx-6600': [8, 'AMD Radeon RX 6600', 'Google Inc. (AMD)', 'amd-radeon-rx-6600', 'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  'radeon-pro-5700': [8, 'AMD Radeon Pro 5700', 'Google Inc. (AMD)', 'amd-radeon-pro-5700', 'ANGLE (AMD, AMD Radeon Pro 5700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)'],
};

/* Normalized (lowercase) chipset lookup; also collapses Helio "G" naming
 * (hgG80 / hgg80 -> hg80) so row authors can write the marketing form. */
const normChipKey = (k) => String(k).toLowerCase().replace(/^hg+g/, 'hg');
const CHIPSETS_NORM = Object.fromEntries(
  Object.entries(CHIPSETS).map(([k, v]) => [normChipKey(k), v]),
);
/* Apple chip display names, for the chip-specific WebGL renderer
 * ('Apple A18 Pro GPU') the core presets use. */
const APPLE_GPU = {
  a8: 'A8', a9: 'A9', a10: 'A10 Fusion', a11: 'A11 Bionic', a12: 'A12 Bionic',
  a13: 'A13 Bionic', a14: 'A14 Bionic', a15: 'A15 Bionic', a16: 'A16 Bionic',
  a17pro: 'A17 Pro', a18: 'A18', a18pro: 'A18 Pro', a19: 'A19', a19pro: 'A19 Pro',
  m1: 'M1', m2: 'M2', m2max: 'M2 Max', m3: 'M3', m4: 'M4',
};
function gpuInfo(chipKey, os) {
  const key = normChipKey(chipKey);
  const c = CHIPSETS_NORM[key];
  if (!c) throw new Error(`Unknown chipset key: ${chipKey}`);
  const [cpuCores, gpu, vendor, gpuClass, rendererOverride] = c;
  let webglVendor = vendor;
  let webglRenderer;
  if (APPLE_GPU[key]) {
    const name = APPLE_GPU[key];
    webglVendor = 'Apple';
    webglRenderer = os === 'macos'
      ? `ANGLE (Apple, ANGLE Metal Renderer: Apple ${name}, Unspecified Version)`
      : `Apple ${name} GPU`;
  } else if (rendererOverride) {
    webglRenderer = rendererOverride;
  } else {
    // Short form, exactly what the browser reports on mobile.
    webglRenderer = gpu;
  }
  return { cpuCores, ramGB: null, webglVendor, webglRenderer, gpuClass };
}

function androidUA(android, token) {
  // Chrome 150 everywhere: a real device today reports current Chrome,
  // and the consistency checker requires UA major == kernel major (150).
  return `Mozilla/5.0 (Linux; Android ${android}; ${token}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36`;
}
const IOS_BUILD = { 12: '16G29', 15: '19H349', 16: '20G75', 17: '21E219', 18: '22A3354', 26: '23A341' };
function iphoneUA(ios) {
  const major = parseInt(String(ios), 10);
  const us = String(ios).replace(/\./g, '_');
  const build = IOS_BUILD[major] || '15E148';
  return `Mozilla/5.0 (iPhone; CPU iPhone OS ${us} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${ios} Mobile/${build} Safari/604.1`;
}
const DESKTOP_UA = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  macos: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
};
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function makeEntry({ brand, model, os, ua, screen, dpr, touch, osVersion, chip, ramGB, token, approx = false, estimated = false }) {
  const g = gpuInfo(chip, os);
  return {
    id: `${slug(brand)}-${slug(model)}`,
    brand, model, os, ua, screen, dpr, touch, osVersion,
    cpuCores: g.cpuCores, ramGB, webglVendor: g.webglVendor,
    webglRenderer: g.webglRenderer, gpuClass: g.gpuClass,
    token, approx, estimated,
  };
}
/* Android rows: [model, token|null, android, chip, ram, screen?, dpr?, estimated?, approx?]
 * token null -> marketing name is the UA token. screen default 360x800, dpr 3. */
function androidRows(brand, rows, defEst) {
  return rows.map((r) => {
    const [model, token, android, chip, ram, screen = '360x800', dpr = 3, est = defEst, approx = false] = r;
    return makeEntry({
      brand, model, os: 'android', ua: androidUA(android, token || model),
      screen, dpr, touch: true, osVersion: String(android), chip, ramGB: ram,
      token: token || model, approx, estimated: est,
    });
  });
}
/* iPhone rows: [model, ios, screen, dpr, chip, ram] */
function iphoneRows(rows) {
  return rows.map(([model, ios, screen, dpr, chip, ram]) => makeEntry({
    brand: 'Apple', model, os: 'iphone', ua: iphoneUA(ios), screen, dpr,
    touch: true, osVersion: String(ios), chip, ramGB: ram,
    token: model, approx: false, estimated: false,
  }));
}
/* Desktop rows: [model, os, osVersion, screen, dpr, chip, ram] */
function desktopRows(brand, rows) {
  return rows.map(([model, os, osVersion, screen, dpr, chip, ram]) => makeEntry({
    brand, model, os, ua: DESKTOP_UA[os], screen, dpr, touch: false,
    osVersion: String(osVersion), chip, ramGB: ram,
    token: model, approx: false, estimated: true, // presets: generic combos, not a single real machine
  }));
}

const DEVICES = [
  ...iphoneRows([
    ['iPhone 6', '12.5.7', '375x667', 2, 'a8', 1],
    ['iPhone 6 Plus', '12.5.7', '414x736', 3, 'a8', 2],
    ['iPhone 6s', '15.8', '375x667', 2, 'a9', 2],
    ['iPhone 6s Plus', '15.8', '414x736', 3, 'a9', 2],
    ['iPhone SE', '15.8', '320x568', 2, 'a9', 2],
    ['iPhone 7', '15.8', '375x667', 2, 'a10', 2],
    ['iPhone 7 Plus', '15.8', '414x736', 3, 'a10', 3],
    ['iPhone 8', '16.7', '375x667', 2, 'a11', 2],
    ['iPhone 8 Plus', '16.7', '414x736', 3, 'a11', 3],
    ['iPhone X', '16.7', '375x812', 3, 'a11', 3],
    ['iPhone XR', '18.7', '414x896', 2, 'a12', 3],
    ['iPhone XS', '18.7', '375x812', 3, 'a12', 4],
    ['iPhone XS Max', '18.7', '414x896', 3, 'a12', 4],
    ['iPhone 11', '18.7', '414x896', 2, 'a13', 4],
    ['iPhone 11 Pro', '18.7', '375x812', 3, 'a13', 4],
    ['iPhone 11 Pro Max', '18.7', '414x896', 3, 'a13', 4],
    ['iPhone SE (2020)', '18.7', '375x667', 2, 'a13', 3],
    ['iPhone 12 mini', '18.7', '360x780', 3, 'a14', 4],
    ['iPhone 12', '18.7', '390x844', 3, 'a14', 4],
    ['iPhone 12 Pro', '18.7', '390x844', 3, 'a14', 6],
    ['iPhone 12 Pro Max', '18.7', '428x926', 3, 'a14', 6],
    ['iPhone 13 mini', '18.7', '360x780', 3, 'a15', 4],
    ['iPhone 13', '18.7', '390x844', 3, 'a15', 4],
    ['iPhone 13 Pro', '18.7', '390x844', 3, 'a15', 6],
    ['iPhone 13 Pro Max', '18.7', '428x926', 3, 'a15', 6],
    ['iPhone SE (2022)', '18.7', '375x667', 2, 'a15', 4],
    ['iPhone 14', '26.1', '390x844', 3, 'a15', 6],
    ['iPhone 14 Plus', '26.1', '428x926', 3, 'a15', 6],
    ['iPhone 14 Pro', '26.1', '393x852', 3, 'a16', 6],
    ['iPhone 14 Pro Max', '26.1', '430x932', 3, 'a16', 6],
    ['iPhone 15', '26.1', '393x852', 3, 'a16', 6],
    ['iPhone 15 Plus', '26.1', '430x932', 3, 'a16', 6],
    ['iPhone 15 Pro', '26.1', '393x852', 3, 'a17pro', 8],
    ['iPhone 15 Pro Max', '26.1', '430x932', 3, 'a17pro', 8],
    ['iPhone 16', '26.2', '393x852', 3, 'a18', 8],
    ['iPhone 16 Plus', '26.2', '430x932', 3, 'a18', 8],
    ['iPhone 16 Pro', '26.2', '402x874', 3, 'a18pro', 8],
    ['iPhone 16 Pro Max', '26.2', '440x956', 3, 'a18pro', 8],
    ['iPhone 17', '26.2', '402x874', 3, 'a19', 8],
    ['iPhone 17 Air', '26.2', '402x874', 3, 'a19pro', 12],
    ['iPhone 17 Pro', '26.2', '402x874', 3, 'a19pro', 12],
    ['iPhone 17 Pro Max', '26.2', '440x956', 3, 'a19pro', 12],
  ]),
];

/* ---------- Samsung ---------- */
DEVICES.push(
  ...androidRows('Samsung', [
    ['Galaxy S8', 'SM-G950F', 8, 'sd835', 4, '360x740', 4],
    ['Galaxy S8+', 'SM-G955F', 8, 'sd835', 4, '360x740', 4],
    ['Galaxy S9', 'SM-G960F', 8, 'sd845', 4, '360x740', 4],
    ['Galaxy S9+', 'SM-G965F', 8, 'sd845', 6, '360x740', 4],
    ['Galaxy S10e', 'SM-G970F', 9, 'sd855', 6, '360x760', 3],
    ['Galaxy S10', 'SM-G973F', 9, 'sd855', 8, '360x760', 4],
    ['Galaxy S10+', 'SM-G975F', 9, 'sd855', 8, '360x760', 4],
    ['Galaxy S20', 'SM-G980F', 10, 'sd865', 8, '360x800', 4],
    ['Galaxy S20+', 'SM-G985F', 10, 'sd865', 8, '360x800', 4],
    ['Galaxy S20 Ultra', 'SM-G988B', 10, 'sd865', 12, '412x915', 3.5],
    ['Galaxy S20 FE', 'SM-G780F', 10, 'sd865', 6, '360x800', 3],
    ['Galaxy S21', 'SM-G991B', 11, 'sd888', 8, '360x800', 3],
    ['Galaxy S21+', 'SM-G996B', 11, 'sd888', 8, '360x800', 3],
    ['Galaxy S21 Ultra', 'SM-G998B', 11, 'sd888', 12, '412x915', 3.5],
    ['Galaxy S21 FE', 'SM-G990B', 12, 'sd888', 6, '360x800', 3],
    ['Galaxy S22', 'SM-S901B', 12, 'sd8g1', 8, '360x780', 3],
    ['Galaxy S22+', 'SM-S906B', 12, 'sd8g1', 8, '360x780', 3],
    ['Galaxy S22 Ultra', 'SM-S908B', 12, 'sd8g1', 8, '412x915', 3.5],
    ['Galaxy S23', 'SM-S911B', 13, 'sd8g2', 8, '360x780', 3],
    ['Galaxy S23+', 'SM-S916B', 13, 'sd8g2', 8, '360x780', 3],
    ['Galaxy S23 Ultra', 'SM-S918B', 13, 'sd8g2', 8, '412x915', 3.5],
    ['Galaxy S23 FE', 'SM-S711B', 13, 'ex2200', 8, '360x800', 3],
    ['Galaxy S24', 'SM-S921B', 14, 'sd8g3', 8, '360x780', 3],
    ['Galaxy S24+', 'SM-S926B', 14, 'sd8g3', 12, '360x780', 3],
    ['Galaxy S24 Ultra', 'SM-S928B', 14, 'sd8g3', 12, '412x915', 3.5],
    ['Galaxy S24 FE', 'SM-S721B', 14, 'ex2400', 8, '360x780', 3],
    ['Galaxy S25', 'SM-S931B', 15, 'sd8elite', 12, '360x780', 3],
    ['Galaxy S25+', 'SM-S936B', 15, 'sd8elite', 12, '360x780', 3],
    ['Galaxy S25 Ultra', 'SM-S938B', 15, 'sd8elite', 12, '412x915', 3.5],
    ['Galaxy S25 FE', 'SM-S731B', 15, 'ex1580', 8, '360x780', 3],
    ['Galaxy S25 Edge', 'SM-S937B', 15, 'sd8elite', 12, '360x780', 3],
    ['Galaxy Note 8', 'SM-N950F', 8, 'ex8895', 6, '360x740', 4],
    ['Galaxy Note 9', 'SM-N960F', 8, 'ex9810', 6, '360x740', 4],
    ['Galaxy Note 10', 'SM-N970F', 9, 'ex9825', 8, '360x760', 3],
    ['Galaxy Note 10+', 'SM-N975F', 9, 'ex9825', 12, '412x869', 3.5],
    ['Galaxy Note 20', 'SM-N980F', 10, 'ex990', 8, '360x800', 3],
    ['Galaxy Note 20 Ultra', 'SM-N986B', 10, 'ex990', 8, '412x915', 3.5],
  ], false),
  ...androidRows('Samsung', [
    ['Galaxy A10', 'SM-A105F', 9, 'ex7884', 2, '360x760', 2],
    ['Galaxy A10s', 'SM-A107F', 9, 'hp35', 2, '360x760', 2],
    ['Galaxy A11', 'SM-A115F', 10, 'sd439', 2, '360x780', 2],
    ['Galaxy A12', 'SM-A125F', 10, 'hp35', 4],
    ['Galaxy A13', 'SM-A135F', 12, 'ex850', 4],
    ['Galaxy A14', 'SM-A145F', 13, 'ex1330', 4],
    ['Galaxy A15', 'SM-A155F', 14, 'hg99', 4],
    ['Galaxy A16', 'SM-A166B', 14, 'ex1330', 4],
    ['Galaxy A20', 'SM-A205F', 9, 'ex7884', 3, '360x760', 2],
    ['Galaxy A20s', 'SM-A207F', 9, 'sd450', 3, '360x760', 2],
    ['Galaxy A21s', 'SM-A217F', 10, 'ex850', 3],
    ['Galaxy A22', 'SM-A225F', 11, 'hgG80', 4],
    ['Galaxy A23', 'SM-A235F', 12, 'dm700', 4],
    ['Galaxy A24', 'SM-A245F', 13, 'hg99', 4],
    ['Galaxy A25', 'SM-A256B', 14, 'ex1280', 6],
    ['Galaxy A30', 'SM-A305F', 9, 'ex7904', 3, '360x760', 2],
    ['Galaxy A30s', 'SM-A307F', 9, 'ex7904', 3, '360x760', 2],
    ['Galaxy A31', 'SM-A315F', 10, 'hp65', 4],
    ['Galaxy A32', 'SM-A325F', 11, 'hgG80', 4],
    ['Galaxy A33', 'SM-A336B', 12, 'ex1280', 6],
    ['Galaxy A34', 'SM-A346B', 13, 'ex1380', 6],
    ['Galaxy A35', 'SM-A356B', 14, 'ex1380', 6],
    ['Galaxy A41', 'SM-A415F', 10, 'hp65', 4],
    ['Galaxy A42', 'SM-A426B', 10, 'sd750', 4],
    ['Galaxy A50', 'SM-A505F', 9, 'ex9611', 4, '360x760', 2],
    ['Galaxy A51', 'SM-A515F', 10, 'ex9611', 4],
    ['Galaxy A52', 'SM-A525F', 11, 'sd720', 4],
    ['Galaxy A52s', 'SM-A528B', 11, 'sd778', 6],
    ['Galaxy A53', 'SM-A536B', 12, 'ex1280', 6],
    ['Galaxy A54', 'SM-A546B', 13, 'ex1380', 6, '360x780', 3],
    ['Galaxy A55', 'SM-A556B', 14, 'ex1480', 8],
    ['Galaxy A70', 'SM-A705F', 9, 'sd675', 6, '360x760', 2],
    ['Galaxy A71', 'SM-A715F', 10, 'sd730', 6],
    ['Galaxy A72', 'SM-A726B', 11, 'sd720', 8],
    ['Galaxy A73', 'SM-A736B', 12, 'sd778', 8],
  ], true),
  ...androidRows('Samsung', [
    ['Galaxy Z Fold', 'SM-F900F', 9, 'sd855', 12, '360x800', 3, true, true],
    ['Galaxy Z Fold2', 'SM-F916B', 10, 'sd865', 12, '360x800', 3, true, true],
    ['Galaxy Z Fold3', 'SM-F926B', 11, 'sd888', 12, '360x800', 3, true, true],
    ['Galaxy Z Fold4', 'SM-F936B', 12, 'sd8+g1', 12, '360x800', 3, true, true],
    ['Galaxy Z Fold5', 'SM-F946B', 13, 'sd8g2', 12, '360x800', 3, true, true],
    ['Galaxy Z Fold6', 'SM-F956B', 14, 'sd8g3', 12, '360x800', 3, true, true],
    ['Galaxy Z Fold7', 'SM-F966B', 15, 'sd8elite', 12, '360x800', 3, true, true],
    ['Galaxy Z Flip', 'SM-F700F', 10, 'sd855', 8, '360x800', 3],
    ['Galaxy Z Flip3', 'SM-F711B', 11, 'sd888', 8, '360x800', 3],
    ['Galaxy Z Flip4', 'SM-F721B', 12, 'sd8+g1', 8, '360x800', 3],
    ['Galaxy Z Flip5', 'SM-F731B', 13, 'sd8g2', 8, '360x800', 3],
    ['Galaxy Z Flip6', 'SM-F741B', 14, 'sd8g3', 12, '360x800', 3],
    ['Galaxy Z Flip7', 'SM-F766B', 15, 'ex1580', 12, '360x800', 3],
  ], true),
  ...androidRows('Samsung', [
    ['Galaxy M10', 'SM-M105F', 9, 'ex7884', 2, '360x760', 2],
    ['Galaxy M10s', 'SM-M107F', 10, 'hp35', 3, '360x760', 2],
    ['Galaxy M20', 'SM-M205F', 9, 'ex7904', 3, '360x760', 2],
    ['Galaxy M21', 'SM-M215F', 10, 'ex9611', 4],
    ['Galaxy M30', 'SM-M305F', 9, 'ex7904', 3, '360x760', 2],
    ['Galaxy M30s', 'SM-M307F', 9, 'ex9611', 4],
    ['Galaxy M31', 'SM-M315F', 10, 'ex9611', 6],
    ['Galaxy M32', 'SM-M325F', 11, 'hgG80', 4],
    ['Galaxy M33', 'SM-M336B', 12, 'ex1280', 6],
    ['Galaxy M34', 'SM-M346B', 13, 'ex1380', 6],
    ['Galaxy M35', 'SM-M356B', 14, 'ex1380', 6],
    ['Galaxy M51', 'SM-M515F', 10, 'sd730', 6],
    ['Galaxy M52', 'SM-M526B', 11, 'sd778', 6],
    ['Galaxy M53', 'SM-M536B', 12, 'dm900', 6],
    ['Galaxy M54', 'SM-M546B', 13, 'ex1380', 8],
    ['Galaxy M55', 'SM-M556B', 14, 'sd7g1', 8],
    ['Galaxy M14', 'SM-M146B', 13, 'ex1330', 4],
    ['Galaxy M15', 'SM-M156B', 14, 'dm6100', 4],
    ['Galaxy M23', 'SM-M236B', 12, 'dm1080', 4],
  ], true),
);

/* ---------- Google Pixel ---------- */
DEVICES.push(
  ...androidRows('Google', [
    ['Pixel 2', null, 8, 'sd835', 4, '412x732', 2.6],
    ['Pixel 2 XL', null, 8, 'sd835', 4, '360x720', 4],
    ['Pixel 3', null, 9, 'sd845', 4, '360x740', 3],
    ['Pixel 3 XL', null, 9, 'sd845', 4, '412x824', 3.5],
    ['Pixel 3a', null, 9, 'sd670', 4, '360x740', 3],
    ['Pixel 3a XL', null, 9, 'sd670', 4, '412x823', 2.6],
    ['Pixel 4', null, 10, 'sd855', 6, '360x760', 3],
    ['Pixel 4 XL', null, 10, 'sd855', 6, '412x869', 3.5],
    ['Pixel 4a', null, 10, 'sd730', 6, '360x740', 3],
    ['Pixel 4a 5G', null, 11, 'sd765', 6, '360x800', 3],
    ['Pixel 5', null, 11, 'sd765', 8, '360x800', 3],
    ['Pixel 5a', null, 11, 'sd765', 6, '360x800', 3],
    ['Pixel 6', null, 12, 't1', 8, '412x892', 2.625],
    ['Pixel 6 Pro', null, 12, 't1', 12, '412x892', 3.5],
    ['Pixel 6a', null, 12, 't1', 6, '412x892', 2.625],
    ['Pixel 7', null, 13, 'tg2', 8, '412x892', 2.625],
    ['Pixel 7 Pro', null, 13, 'tg2', 12, '412x892', 3.5],
    ['Pixel 7a', null, 13, 'tg2', 8, '412x892', 2.625],
    ['Pixel 8', null, 14, 'tg3', 8, '412x892', 2.625],
    ['Pixel 8 Pro', null, 14, 'tg3', 12, '412x892', 3.5],
    ['Pixel 8a', null, 14, 'tg3', 8, '412x892', 2.625],
    ['Pixel Fold', null, 13, 'tg2', 12, '360x800', 3, true, true],
    ['Pixel 9', null, 14, 'tg4', 12, '412x892', 2.625],
    ['Pixel 9 Pro', null, 14, 'tg4', 16, '412x892', 3.5],
    ['Pixel 9 Pro XL', null, 14, 'tg4', 16, '412x892', 3.5],
    ['Pixel 9a', null, 15, 'tg4', 8, '412x892', 2.625],
    ['Pixel 10', null, 15, 'tg5', 12, '412x892', 2.625],
    ['Pixel 10 Pro', null, 15, 'tg5', 16, '412x892', 3.5],
    ['Pixel 10 Pro XL', null, 15, 'tg5', 16, '412x892', 3.5],
    ['Pixel 10 Pro Fold', null, 15, 'tg5', 16, '360x800', 3, true, true],
  ], false),
);

/* ---------- Xiaomi / Redmi / POCO ---------- */
DEVICES.push(
  ...androidRows('Xiaomi', [
    ['Mi 9', null, 9, 'sd855', 6, '360x740', 3],
    ['Mi 9T', null, 9, 'sd730', 6],
    ['Mi 9T Pro', null, 9, 'sd855', 6],
    ['Mi 10', null, 10, 'sd865', 8],
    ['Mi 10T', null, 10, 'sd865', 6],
    ['Mi 10T Pro', null, 10, 'sd865', 8],
    ['Mi 10 Pro', null, 10, 'sd865', 8],
    ['Mi 11', null, 11, 'sd888', 8],
    ['Mi 11 Pro', null, 11, 'sd888', 8],
    ['Mi 11 Ultra', null, 11, 'sd888', 12, '412x915', 3.5],
    ['Mi 11T', null, 11, 'dm1200', 8],
    ['Mi 11T Pro', null, 11, 'sd888', 8],
    ['Mi 12', null, 12, 'sd8g1', 8],
    ['Mi 12 Pro', null, 12, 'sd8g1', 8],
    ['Mi 12T', null, 12, 'dm8100', 8],
    ['Mi 12T Pro', null, 12, 'sd8+g1', 8],
    ['Mi 13', null, 13, 'sd8g2', 8],
    ['Mi 13 Pro', null, 13, 'sd8g2', 12, '412x915', 3.5],
    ['Mi 13 Ultra', null, 13, 'sd8g2', 12, '412x915', 3.5],
    ['Mi 13T', null, 13, 'dm8200', 8],
    ['Mi 13T Pro', null, 13, 'dm9200', 12],
    ['Mi 14', null, 14, 'sd8g3', 12, '393x851', 2.75],
    ['Mi 14 Pro', null, 14, 'sd8g3', 12, '412x915', 3.5],
    ['Mi 14 Ultra', null, 14, 'sd8g3', 16, '412x915', 3.5],
    ['Mi 15', null, 15, 'sd8elite', 12],
    ['Mi 15 Pro', null, 15, 'sd8elite', 12, '412x915', 3.5],
    ['Mi 15 Ultra', null, 15, 'sd8elite', 16, '412x915', 3.5],
  ], false),
  ...androidRows('Redmi', [
    ['Note 7', null, 9, 'sd660', 4, '360x760', 3],
    ['Note 7 Pro', null, 9, 'sd675', 6, '360x760', 3],
    ['Note 8', null, 9, 'sd665', 4, '360x760', 3],
    ['Note 8 Pro', null, 9, 'hg90t', 6, '360x760', 3],
    ['Note 9', null, 10, 'hgG85', 4],
    ['Note 9 Pro', null, 10, 'sd720', 6],
    ['Note 9S', null, 10, 'sd720', 4],
    ['Note 10', null, 11, 'sd678', 4],
    ['Note 10 Pro', null, 11, 'sd732', 6],
    ['Note 10S', null, 11, 'hgG95', 6],
    ['Note 11', null, 12, 'sd680', 4],
    ['Note 11 Pro', null, 12, 'hgG96', 6],
    ['Note 11S', null, 12, 'hgG96', 6],
    ['Note 12', null, 13, 'sd685', 4],
    ['Note 12 Pro', null, 13, 'hgG99', 8],
    ['Note 12S', null, 13, 'hgG96', 8],
    ['Note 13', null, 14, 'dm6080', 8],
    ['Note 13 Pro', null, 14, 'hgG99', 8],
    ['Note 13 Pro+', null, 14, 'dm7200', 8],
    ['Note 14', null, 15, 'hgG99', 8],
    ['Note 14 Pro', null, 15, 'dm7300', 8],
    ['Note 14 Pro+', null, 15, 'dm7300', 12],
    ['9', null, 10, 'hgG80', 4, '360x800', 2],
    ['9A', null, 10, 'hg25', 2, '360x800', 2],
    ['9C', null, 10, 'hg25', 2, '360x800', 2],
    ['10', null, 11, 'hgG88', 4, '360x800', 2],
    ['10A', null, 12, 'hg25', 3, '360x800', 2],
    ['12', null, 13, 'hgG88', 4, '360x800', 2],
    ['12C', null, 13, 'hgG85', 4, '360x800', 2],
    ['13', null, 14, 'hgG99', 6, '360x800', 2],
    ['13C', null, 14, 'hgG85', 4, '360x800', 2],
    ['14C', null, 14, 'hgG99', 4, '360x800', 2],
  ], true),
  ...androidRows('POCO', [
    ['POCO X3', null, 10, 'sd732', 6],
    ['POCO X3 Pro', null, 11, 'sd860', 6],
    ['POCO X4 Pro', null, 12, 'sd695', 6],
    ['POCO X5', null, 13, 'sd695', 6],
    ['POCO X5 Pro', null, 13, 'sd778', 6],
    ['POCO X6', null, 14, 'sd7s2', 8],
    ['POCO X6 Pro', null, 14, 'dm8300', 8],
    ['POCO X7', null, 15, 'dm7300', 8],
    ['POCO X7 Pro', null, 15, 'dm8400', 8],
    ['POCOPHONE F1', null, 9, 'sd845', 6],
    ['POCO F2 Pro', null, 10, 'sd865', 6],
    ['POCO F3', null, 11, 'sd870', 6],
    ['POCO F4', null, 12, 'sd870', 6],
    ['POCO F5', null, 13, 'sd7+g2', 8],
    ['POCO F5 Pro', null, 13, 'sd8+g1', 8],
    ['POCO F6', null, 14, 'sd8s3', 8],
    ['POCO F6 Pro', null, 14, 'sd8g2', 12],
    ['POCO M3', null, 11, 'sd662', 4, '360x800', 2],
    ['POCO M4 Pro', null, 12, 'hgG96', 6],
    ['POCO M5', null, 12, 'hgG99', 4],
    ['POCO M6 Pro', null, 14, 'hgG99', 8],
    ['POCO C65', null, 13, 'hgG85', 6, '360x800', 2],
    ['POCO C75', null, 14, 'hgG99', 6, '360x800', 2],
  ], true),
);

/* ---------- OnePlus ---------- */
DEVICES.push(
  ...androidRows('OnePlus', [
    ['6', 'ONEPLUS A6000', 8, 'sd845', 6, '412x869', 2.625],
    ['6T', 'ONEPLUS A6010', 9, 'sd845', 8, '412x869', 2.625],
    ['7', 'ONEPLUS A5000', 9, 'sd855', 8, '412x869', 2.625],
    ['7 Pro', 'GM1913', 9, 'sd855', 8, '412x915', 3.5],
    ['7T', 'HD1903', 10, 'sd855', 8, '412x869', 2.625],
    ['7T Pro', 'HD1913', 10, 'sd855', 8, '412x915', 3.5],
    ['8', 'IN2013', 10, 'sd865', 8, '412x915', 2.625],
    ['8 Pro', 'IN2023', 10, 'sd865', 8, '412x915', 3.5],
    ['8T', 'KB2001', 11, 'sd865', 8, '412x915', 2.625],
    ['9', 'LE2113', 11, 'sd888', 8, '412x915', 2.625],
    ['9 Pro', 'LE2123', 11, 'sd888', 8, '412x915', 3.5],
    ['9R', 'LE2101', 11, 'sd870', 8, '412x915', 2.625],
    ['9RT', 'MT2110', 11, 'sd888', 8, '412x915', 2.625],
    ['10 Pro', 'NE2213', 12, 'sd8g1', 8, '412x915', 3.5],
    ['10T', 'CPH2413', 12, 'sd8+g1', 8, '412x915', 2.625],
    ['11', 'CPH2449', 13, 'sd8g2', 8, '412x919', 2.625],
    ['11R', 'CPH2487', 13, 'sd8+g1', 8, '412x919', 2.625],
    ['12', 'CPH2573', 14, 'sd8g3', 12, '412x919', 2.625],
    ['12R', 'CPH2609', 14, 'sd8g2', 8, '412x919', 2.625],
    ['13', 'CPH2649', 15, 'sd8elite', 12, '412x915', 2.625],
    ['13R', 'CPH2645', 15, 'sd8g3', 12, '412x915', 2.625],
  ], false),
  ...androidRows('OnePlus', [
    ['Nord', 'AC2001', 10, 'sd765', 8, '412x915', 2.625],
    ['Nord 2', 'DN2103', 11, 'dm1200', 8, '412x915', 2.625],
    ['Nord 2T', 'CPH2399', 12, 'dm1300', 8, '412x915', 2.625],
    ['Nord 3', 'CPH2493', 13, 'dm9000', 16, '412x915', 2.625],
    ['Nord 4', 'CPH2661', 14, 'sd7+g3', 8, '412x915', 2.625],
    ['Nord CE', 'EB2103', 11, 'sd750', 8, '412x915', 2.625],
    ['Nord CE 2', 'IV2201', 12, 'dm900', 8, '412x915', 2.625],
    ['Nord CE 3', 'CPH2569', 13, 'sd782', 8, '412x915', 2.625],
    ['Nord N10', 'BE2029', 10, 'sd690', 6, '412x915', 2.625],
    ['Nord N20', 'GN2200', 12, 'sd695', 6],
    ['Nord N30', 'CPH2513', 13, 'sd695', 8],
  ], true),
);

/* ---------- Oppo ---------- */
DEVICES.push(
  ...androidRows('Oppo', [
    ['Find X2', null, 10, 'sd865', 8],
    ['Find X2 Pro', null, 10, 'sd865', 12, '412x915', 3.5],
    ['Find X3', null, 11, 'sd870', 8],
    ['Find X3 Pro', null, 11, 'sd888', 12, '412x915', 3.5],
    ['Find X5', null, 12, 'sd888', 8],
    ['Find X5 Pro', null, 12, 'sd8g1', 12, '412x915', 3.5],
    ['Find X6', null, 13, 'dm9200', 12],
    ['Find X6 Pro', null, 13, 'sd8g2', 12, '412x915', 3.5],
    ['Find X7', null, 14, 'dm9300', 12],
    ['Find X7 Ultra', null, 14, 'sd8g3', 12, '412x915', 3.5],
    ['Find N', null, 12, 'sd888', 12, '360x800', 3, true, true],
    ['Find N2', null, 13, 'sd8+g1', 12, '360x800', 3, true, true],
    ['Find N3', null, 13, 'sd8g2', 16, '360x800', 3, true, true],
  ], false),
  ...androidRows('Oppo', [
    ['Reno4', null, 10, 'sd720', 8],
    ['Reno5', null, 11, 'sd720', 8],
    ['Reno6', null, 11, 'dm900', 8],
    ['Reno7', null, 12, 'dm900', 8],
    ['Reno8', null, 12, 'dm1300', 8],
    ['Reno9', null, 13, 'sd778', 8],
    ['Reno10', null, 13, 'sd778', 8],
    ['Reno11', null, 14, 'dm7050', 8],
    ['Reno12', null, 14, 'dm8250', 8],
    ['Reno13', null, 15, 'dm8350', 8],
    ['A53', null, 10, 'sd460', 4, '360x800', 2],
    ['A54', null, 11, 'hp35', 4, '360x800', 2],
    ['A55', null, 11, 'hg25', 4, '360x800', 2],
    ['A57', null, 12, 'hg35', 4, '360x800', 2],
    ['A58', null, 13, 'hgG85', 6, '360x800', 2],
    ['A59', null, 14, 'dm6020', 4, '360x800', 2],
    ['A60', null, 14, 'sd680', 8, '360x800', 2],
    ['A74', null, 11, 'sd662', 4, '360x800', 2],
    ['A76', null, 12, 'sd680', 4, '360x800', 2],
    ['A77', null, 12, 'dm810', 4, '360x800', 2],
    ['A78', null, 13, 'sd680', 8, '360x800', 2],
    ['A79', null, 13, 'dm6020', 8, '360x800', 2],
    ['A96', null, 12, 'sd680', 8, '360x800', 2],
    ['A98', null, 13, 'sd695', 8],
    ['F21 Pro', null, 12, 'sd680', 8],
    ['F23', null, 13, 'sd695', 8],
    ['F25', null, 14, 'dm7050', 8],
  ], true),
);

/* ---------- Vivo / iQOO ---------- */
DEVICES.push(
  ...androidRows('Vivo', [
    ['X50', null, 10, 'sd730', 8],
    ['X60', null, 11, 'sd870', 8],
    ['X70', null, 11, 'dm1200', 8],
    ['X80', null, 12, 'dm9000', 8],
    ['X90', null, 13, 'dm9200', 8],
    ['X100', null, 14, 'dm9300', 12],
    ['X200', null, 15, 'dm9400', 12],
    ['X300', null, 15, 'dm9500', 12],
  ], false),
  ...androidRows('Vivo', [
    ['V20', null, 11, 'sd720', 8],
    ['V21', null, 11, 'dm800', 8],
    ['V23', null, 12, 'dm920', 8],
    ['V25', null, 12, 'dm900', 8],
    ['V27', null, 13, 'dm7200', 8],
    ['V29', null, 13, 'sd778', 8],
    ['V30', null, 14, 'sd7g3', 8],
    ['V40', null, 14, 'sd7g3', 8],
    ['V50', null, 15, 'sd7g3', 12],
    ['Y20', null, 10, 'sd460', 4, '360x800', 2],
    ['Y21', null, 11, 'hp35', 4, '360x800', 2],
    ['Y22', null, 12, 'hgG85', 4, '360x800', 2],
    ['Y27', null, 13, 'hgG85', 6, '360x800', 2],
    ['Y28', null, 14, 'hgG85', 6, '360x800', 2],
    ['Y33s', null, 11, 'hgG80', 8, '360x800', 2],
    ['Y35', null, 12, 'sd680', 8, '360x800', 2],
    ['Y36', null, 13, 'sd680', 8, '360x800', 2],
    ['Y55', null, 12, 'sd680', 4, '360x800', 2],
    ['Y72', null, 12, 'dm700', 8, '360x800', 2],
    ['Y73', null, 11, 'dm720', 8, '360x800', 2],
    ['Y76', null, 12, 'dm810', 8, '360x800', 2],
    ['Y100', null, 13, 'sd685', 8],
    ['iQOO 9', null, 12, 'sd8g1', 8],
    ['iQOO 11', null, 13, 'sd8g2', 8],
    ['iQOO 12', null, 14, 'sd8g3', 12],
    ['T1', null, 12, 'sd778', 8],
    ['T2', null, 13, 'sd870', 8],
  ], true),
);

/* ---------- Realme ---------- */
DEVICES.push(
  ...androidRows('Realme', [
    ['5', null, 9, 'sd665', 4, '360x800', 2],
    ['5 Pro', null, 9, 'sd712', 4, '360x800', 2],
    ['6', null, 10, 'hg90t', 4],
    ['6 Pro', null, 10, 'sd720', 6],
    ['7', null, 10, 'hgG95', 6],
    ['7 Pro', null, 10, 'sd720', 8],
    ['8', null, 11, 'hgG95', 6],
    ['8 Pro', null, 11, 'sd720', 8],
    ['9', null, 12, 'sd680', 6],
    ['9 Pro', null, 12, 'sd695', 6],
    ['9 Pro+', null, 12, 'dm920', 6],
    ['10', null, 13, 'hgG99', 8],
    ['10 Pro', null, 13, 'sd695', 8],
    ['10 Pro+', null, 13, 'dm1080', 8],
    ['11', null, 13, 'dm7050', 8],
    ['11 Pro', null, 13, 'dm7050', 8],
    ['11 Pro+', null, 13, 'dm7050', 12],
    ['12', null, 14, 'sd685', 8],
    ['12 Pro', null, 14, 'sd6g1', 8],
    ['12 Pro+', null, 14, 'sd7s2', 8],
    ['13', null, 14, 'sd685', 8],
    ['13 Pro', null, 14, 'sd7s2', 8],
    ['13 Pro+', null, 14, 'sd7s2', 12],
    ['14', null, 15, 'sd6g4', 8],
    ['14 Pro', null, 15, 'dm7300', 8],
    ['14 Pro+', null, 15, 'sd7s3', 12],
    ['GT', null, 11, 'sd888', 8],
    ['GT 2', null, 12, 'sd888', 8],
    ['GT 2 Pro', null, 12, 'sd8g1', 8],
    ['GT 3', null, 13, 'sd8+g1', 8],
    ['GT 5', null, 13, 'sd8g2', 12],
    ['GT 6', null, 14, 'sd8s3', 12],
    ['GT 7', null, 15, 'dm9400', 12],
    ['Narzo 20', null, 10, 'hgG85', 4, '360x800', 2],
    ['Narzo 30', null, 11, 'hgG95', 6],
    ['Narzo 50', null, 12, 'hgG96', 4],
    ['Narzo 60', null, 13, 'dm6020', 8],
    ['Narzo 70', null, 14, 'dm7050', 8],
    ['C11', null, 10, 'hg35', 2, '360x800', 2],
    ['C15', null, 10, 'hg35', 3, '360x800', 2],
    ['C21', null, 11, 'hg35', 3, '360x800', 2],
    ['C25', null, 11, 'hg70', 4, '360x800', 2],
    ['C30', null, 12, 'uT612', 2, '360x800', 2],
    ['C33', null, 12, 'uT606', 4, '360x800', 2],
    ['C35', null, 12, 'uT616', 4, '360x800', 2],
    ['C51', null, 13, 'uT612', 4, '360x800', 2],
    ['C53', null, 13, 'uT612', 6, '360x800', 2],
    ['C55', null, 13, 'hgG88', 6, '360x800', 2],
    ['C61', null, 14, 'uT612', 4, '360x800', 2],
    ['C63', null, 14, 'uT612', 6, '360x800', 2],
    ['C65', null, 14, 'hgG85', 6, '360x800', 2],
  ], true),
);

/* ---------- Huawei ---------- */
DEVICES.push(
  ...androidRows('Huawei', [
    ['P20', null, 8, 'k970', 4, '360x760', 3],
    ['P20 Pro', null, 8, 'k970', 6, '360x760', 3],
    ['P30', null, 9, 'k980', 6, '360x760', 3],
    ['P30 Pro', null, 9, 'k980', 8, '360x760', 3],
    ['P40', null, 10, 'k990', 8],
    ['P40 Pro', null, 10, 'k990', 8],
    ['P50', null, 11, 'sd888', 8],
    ['P50 Pro', null, 11, 'sd888', 8],
    ['P60', null, 13, 'sd8+g1', 8],
    ['P60 Pro', null, 13, 'sd8+g1', 8],
    ['Pura 70', null, 14, 'k9010', 12],
    ['Pura 70 Pro', null, 14, 'k9010', 12],
    ['Mate 10', null, 8, 'k970', 4, '360x760', 3],
    ['Mate 20', null, 9, 'k980', 6, '360x760', 3],
    ['Mate 20 Pro', null, 9, 'k980', 6, '360x760', 3],
    ['Mate 30', null, 10, 'k990', 8],
    ['Mate 30 Pro', null, 10, 'k990', 8],
    ['Mate 40', null, 10, 'k9000', 8],
    ['Mate 40 Pro', null, 10, 'k9000', 8],
    ['Mate 50', null, 12, 'sd8+g1', 8],
    ['Mate 50 Pro', null, 12, 'sd8+g1', 8],
    ['Mate 60', null, 13, 'k9000s', 12],
    ['Mate 60 Pro', null, 13, 'k9000s', 12],
  ], false),
  ...androidRows('Huawei', [
    ['Nova 3', null, 8, 'k970', 6, '360x760', 3],
    ['Nova 5T', null, 9, 'k980', 6, '360x760', 3],
    ['Nova 7', null, 10, 'k985', 8],
    ['Nova 8', null, 11, 'k985', 8],
    ['Nova 9', null, 11, 'sd778', 8],
    ['Nova 10', null, 12, 'sd778', 8],
    ['Nova 11', null, 13, 'sd778', 8],
    ['Nova 12', null, 14, 'sd778', 12],
    ['Y9', null, 9, 'k710', 4, '360x800', 2],
    ['Y70', null, 12, 'k710', 4, '360x800', 2],
  ], true),
);

/* ---------- Honor ---------- */
DEVICES.push(
  ...androidRows('Honor', [
    ['Magic3', null, 11, 'sd888', 8],
    ['Magic4', null, 12, 'sd8g1', 8],
    ['Magic5', null, 13, 'sd8g2', 12],
    ['Magic5 Pro', null, 13, 'sd8g2', 12],
    ['Magic6', null, 14, 'sd8g3', 12],
    ['Magic6 Pro', null, 14, 'sd8g3', 12],
    ['Magic7', null, 15, 'sd8elite', 12],
    ['Magic V2', null, 13, 'sd8g2', 16, '360x800', 3, true, true],
    ['Magic V3', null, 14, 'sd8g3', 16, '360x800', 3, true, true],
  ], false),
  ...androidRows('Honor', [
    ['50', null, 11, 'sd778', 6],
    ['70', null, 12, 'sd778', 8],
    ['80', null, 13, 'sd782', 8],
    ['90', null, 13, 'sd7g1', 8],
    ['100', null, 13, 'sd7g3', 8],
    ['200', null, 14, 'sd7g3', 12],
    ['300', null, 14, 'sd8g3', 12],
    ['400', null, 15, 'sd7g3', 12],
    ['X7', null, 12, 'sd680', 4, '360x800', 2],
    ['X8', null, 12, 'sd680', 6, '360x800', 2],
    ['X9', null, 12, 'sd695', 8],
    ['X40', null, 13, 'sd695', 8],
    ['X50', null, 13, 'sd6g1', 8],
    ['Play 40', null, 13, 'sd480', 4, '360x800', 2],
    ['Play 50', null, 14, 'sd6g1', 8, '360x800', 2],
  ], true),
);

/* ---------- Sony Xperia ---------- */
DEVICES.push(
  ...androidRows('Sony', [
    ['Xperia 1', null, 9, 'sd855', 6],
    ['Xperia 1 II', null, 10, 'sd865', 8],
    ['Xperia 1 III', null, 11, 'sd888', 12],
    ['Xperia 1 IV', null, 12, 'sd8g1', 12],
    ['Xperia 1 V', null, 13, 'sd8g2', 12],
    ['Xperia 1 VI', null, 14, 'sd8g3', 12],
    ['Xperia 5', null, 9, 'sd855', 6],
    ['Xperia 5 II', null, 10, 'sd865', 8],
    ['Xperia 5 III', null, 11, 'sd888', 8],
    ['Xperia 5 IV', null, 12, 'sd8g1', 8],
    ['Xperia 5 V', null, 13, 'sd8g2', 8],
    ['Xperia 10', null, 9, 'sd665', 6, '360x800', 2],
    ['Xperia 10 II', null, 10, 'sd665', 4, '360x800', 2],
    ['Xperia 10 III', null, 11, 'sd690', 6, '360x800', 2],
    ['Xperia 10 IV', null, 12, 'sd695', 6, '360x800', 2],
    ['Xperia 10 V', null, 13, 'sd695', 6, '360x800', 2],
    ['Xperia 10 VI', null, 14, 'sd6g3', 8, '360x800', 2],
    ['Xperia XZ1', null, 8, 'sd835', 4, '360x760', 3],
    ['Xperia XZ2', null, 8, 'sd845', 4, '360x760', 3],
    ['Xperia XZ3', null, 9, 'sd845', 4, '360x760', 3],
  ], false),
);

/* ---------- Motorola ---------- */
DEVICES.push(
  ...androidRows('Motorola', [
    ['Edge', null, 10, 'sd765', 6],
    ['Edge+', null, 10, 'sd865', 12],
    ['Edge 20', null, 11, 'sd778', 8],
    ['Edge 20 Pro', null, 11, 'sd870', 12],
    ['Edge 30', null, 12, 'sd778', 8],
    ['Edge 30 Pro', null, 12, 'sd8g1', 12],
    ['Edge 30 Ultra', null, 12, 'sd8+g1', 12],
    ['Edge 40', null, 13, 'dm8020', 8],
    ['Edge 40 Pro', null, 13, 'sd8g2', 12],
    ['Edge 40 Neo', null, 13, 'dm7030', 12],
    ['Edge 50', null, 14, 'sd7g3', 8],
    ['Edge 50 Pro', null, 14, 'sd7g3', 12],
    ['Edge 50 Ultra', null, 14, 'sd8s3', 12],
    ['Edge 60', null, 15, 'dm7400', 8],
    ['Edge 60 Pro', null, 15, 'dm8350', 12],
  ], false),
  ...androidRows('Motorola', [
    ['Moto G7', null, 9, 'sd632', 4, '360x760', 2],
    ['Moto G8', null, 10, 'sd665', 4, '360x760', 2],
    ['Moto G9', null, 10, 'sd662', 4],
    ['Moto G10', null, 11, 'sd460', 4],
    ['Moto G20', null, 11, 'uT700', 4],
    ['Moto G30', null, 11, 'sd662', 4],
    ['Moto G40', null, 11, 'sd732', 4],
    ['Moto G50', null, 11, 'sd480', 4],
    ['Moto G60', null, 11, 'sd732', 6],
    ['Moto G70', null, 12, 'hgG99', 6],
    ['Moto G80', null, 12, 'sd695', 8],
    ['Moto G84', null, 13, 'sd695', 12],
    ['Moto G100', null, 11, 'sd870', 8],
    ['Moto G54', null, 13, 'dm7020', 8],
    ['Moto G73', null, 13, 'dm930', 8],
    ['Razr', null, 10, 'sd710', 6],
    ['Razr 40', null, 13, 'sd7g1', 8],
    ['Razr 40 Ultra', null, 13, 'sd8+g1', 8],
    ['Razr 50', null, 14, 'dm7300', 8],
    ['Razr 50 Ultra', null, 14, 'sd8s3', 12],
  ], true),
);

/* ---------- Nokia ---------- */
DEVICES.push(
  ...androidRows('Nokia', [
    ['2.4', null, 10, 'hp35', 2, '360x800', 2],
    ['3.4', null, 10, 'sd460', 3, '360x800', 2],
    ['5.4', null, 10, 'sd662', 4, '360x800', 2],
    ['6.2', null, 9, 'sd636', 3, '360x760', 2],
    ['7.2', null, 9, 'sd660', 4, '360x760', 2],
    ['8.3', null, 10, 'sd765', 6],
    ['G10', null, 11, 'hg25', 3, '360x800', 2],
    ['G11', null, 12, 'uT606', 3, '360x800', 2],
    ['G20', null, 11, 'hg35', 4, '360x800', 2],
    ['G21', null, 12, 'uT606', 4, '360x800', 2],
    ['G22', null, 13, 'uT606', 4, '360x800', 2],
    ['G42', null, 13, 'sd480', 4, '360x800', 2],
    ['G60', null, 12, 'sd695', 6],
    ['X10', null, 11, 'sd480', 6, '360x800', 2],
    ['X20', null, 11, 'sd480', 6, '360x800', 2],
    ['X30', null, 12, 'sd695', 6],
    ['C21', null, 12, 'uSC9863', 2, '360x800', 2],
    ['C22', null, 13, 'uSC9863', 2, '360x800', 2],
    ['C30', null, 11, 'uSC9863', 2, '360x800', 2],
    ['XR20', null, 11, 'sd480', 6, '360x800', 2],
    ['XR21', null, 13, 'sd695', 6],
  ], true),
);

/* ---------- Asus / Nothing / Tecno / Infinix / LG / HTC / Others ---------- */
DEVICES.push(
  ...androidRows('Asus', [
    ['ROG Phone 3', null, 10, 'sd865', 8],
    ['ROG Phone 5', null, 11, 'sd888', 12],
    ['ROG Phone 5s', null, 11, 'sd888', 12],
    ['ROG Phone 6', null, 12, 'sd8+g1', 12],
    ['ROG Phone 6D', null, 12, 'dm9000', 16],
    ['ROG Phone 7', null, 13, 'sd8g2', 12],
    ['ROG Phone 8', null, 14, 'sd8g3', 12],
    ['ROG Phone 9', null, 15, 'sd8elite', 12],
    ['Zenfone 7', null, 10, 'sd865', 8],
    ['Zenfone 8', null, 11, 'sd888', 8],
    ['Zenfone 9', null, 12, 'sd8+g1', 8],
    ['Zenfone 10', null, 13, 'sd8g2', 8],
    ['Zenfone 11', null, 14, 'sd8g3', 8],
    ['Zenfone 12', null, 15, 'sd8elite', 12],
  ], false),
  ...androidRows('Nothing', [
    ['Phone (1)', null, 12, 'sd778', 8],
    ['Phone (2)', null, 13, 'sd8+g1', 12],
    ['Phone (2a)', null, 14, 'dm7200', 8],
    ['Phone (2a) Plus', null, 14, 'dm7350', 12],
    ['Phone (3)', null, 15, 'sd8s4', 12],
    ['Phone (3a)', null, 15, 'sd7s3', 8],
    ['Phone (3a) Pro', null, 15, 'sd7s3', 12],
    ['CMF Phone 1', null, 14, 'dm7300', 8],
    ['CMF Phone 2', null, 15, 'dm7300', 8],
  ], false),
  ...androidRows('Tecno', [
    ['Camon 16', null, 10, 'hg70', 4, '360x800', 2],
    ['Camon 17', null, 11, 'hgG85', 4, '360x800', 2],
    ['Camon 18', null, 11, 'hgG88', 4, '360x800', 2],
    ['Camon 19', null, 12, 'hgG85', 4, '360x800', 2],
    ['Camon 20', null, 13, 'hgG85', 8, '360x800', 2],
    ['Camon 20 Pro', null, 13, 'hgG99', 8],
    ['Camon 30', null, 14, 'hgG99', 8],
    ['Camon 30 Pro', null, 14, 'dm8200', 8],
    ['Camon 40', null, 15, 'hg100', 8],
    ['Spark 8', null, 11, 'hp35', 2, '360x800', 2],
    ['Spark 9', null, 12, 'hg37', 4, '360x800', 2],
    ['Spark 10', null, 13, 'hg37', 4, '360x800', 2],
    ['Spark 20', null, 14, 'hgG85', 4, '360x800', 2],
    ['Spark 30', null, 14, 'hg81', 4, '360x800', 2],
    ['Phantom X', null, 11, 'dm900', 8],
    ['Phantom X2', null, 13, 'dm9000', 8],
    ['Phantom V Fold', null, 13, 'dm9000', 12, '360x800', 3, true, true],
    ['Phantom V Flip', null, 13, 'dm8050', 8],
    ['Pova 5', null, 13, 'hgG99', 8],
    ['Pova 6', null, 14, 'hgG99', 8],
  ], true),
  ...androidRows('Infinix', [
    ['Note 10', null, 11, 'hgG85', 4, '360x800', 2],
    ['Note 11', null, 11, 'hgG88', 4, '360x800', 2],
    ['Note 12', null, 12, 'hgG96', 8],
    ['Note 30', null, 13, 'hgG99', 8],
    ['Note 40', null, 14, 'hgG99', 8],
    ['Note 40 Pro', null, 14, 'hgG99', 12],
    ['Note 50', null, 15, 'hg100', 8],
    ['Hot 10', null, 10, 'hg70', 4, '360x800', 2],
    ['Hot 11', null, 11, 'hg70', 4, '360x800', 2],
    ['Hot 12', null, 12, 'hgG85', 4, '360x800', 2],
    ['Hot 20', null, 12, 'hgG85', 4, '360x800', 2],
    ['Hot 30', null, 13, 'hgG88', 8, '360x800', 2],
    ['Hot 40', null, 13, 'hgG88', 8, '360x800', 2],
    ['Hot 50', null, 14, 'hg100', 8],
    ['Zero 20', null, 12, 'hgG99', 8],
    ['Zero 30', null, 13, 'dm8020', 8],
    ['Zero 40', null, 14, 'dm8200', 12],
    ['Zero Ultra', null, 12, 'dm920', 8],
    ['GT 10 Pro', null, 13, 'dm8050', 8],
    ['GT 20 Pro', null, 14, 'dm8200', 8],
    ['Smart 7', null, 13, 'uSC9863', 2, '360x800', 2],
    ['Smart 8', null, 13, 'uT606', 4, '360x800', 2],
    ['Smart 9', null, 14, 'hg81', 4, '360x800', 2],
  ], true),
  ...androidRows('LG', [
    ['G6', null, 8, 'sd821', 4, '360x760', 3],
    ['G7', null, 8, 'sd845', 4, '360x760', 3],
    ['G8', null, 9, 'sd855', 6],
    ['V30', null, 8, 'sd835', 4, '360x760', 3],
    ['V40', null, 9, 'sd845', 6, '360x760', 3],
    ['V50', null, 9, 'sd855', 6],
    ['V60', null, 10, 'sd865', 8],
    ['Velvet', null, 10, 'sd765', 6],
    ['Wing', null, 10, 'sd765', 8],
    ['Q70', null, 10, 'sd675', 4, '360x760', 2],
    ['K42', null, 10, 'hp35', 3, '360x800', 2],
    ['K52', null, 10, 'hp35', 3, '360x800', 2],
    ['Stylo 6', null, 10, 'hp35', 3, '360x800', 2],
  ], true),
  ...androidRows('HTC', [
    ['U11', null, 8, 'sd835', 4, '360x760', 3],
    ['U12+', null, 8, 'sd845', 6, '360x760', 3],
    ['U19e', null, 9, 'sd710', 6],
    ['U20', null, 10, 'sd765', 6],
    ['Desire 20 Pro', null, 10, 'sd665', 6, '360x800', 2],
    ['Desire 21', null, 11, 'sd690', 8, '360x800', 2],
    ['Desire 22', null, 12, 'sd695', 8, '360x800', 2],
    ['Exodus 1', null, 9, 'sd845', 6, '360x760', 3],
  ], true),
  ...androidRows('ZTE', [
    ['Axon 30', null, 11, 'sd870', 8],
    ['Axon 40', null, 12, 'sd8g1', 8],
    ['Axon 50', null, 13, 'sd8g2', 8],
    ['Red Magic 8 Pro', null, 13, 'sd8g2', 12],
    ['Red Magic 9 Pro', null, 14, 'sd8g3', 12],
    ['Red Magic 10 Pro', null, 15, 'sd8elite', 12],
  ], true),
  ...androidRows('TCL', [
    ['20 Pro', null, 11, 'sd665', 6, '360x800', 2],
    ['30', null, 12, 'hg37', 4, '360x800', 2],
    ['40', null, 13, 'hg37', 4, '360x800', 2],
  ], true),
  ...androidRows('Sharp', [
    ['Aquos R6', null, 11, 'sd888', 12],
    ['Aquos R7', null, 12, 'sd8g1', 12],
  ], true),
  ...androidRows('Meizu', [
    ['20', null, 13, 'sd8g2', 12],
  ], true),
  ...androidRows('Lenovo', [
    ['Legion Y70', null, 12, 'sd8+g1', 8],
  ], true),
  ...androidRows('BlackBerry', [
    ['Key2', null, 8, 'sd660', 6, '360x760', 3],
  ], true),
  ...androidRows('Cat', [
    ['S62', null, 10, 'sd660', 4, '360x800', 2],
  ], true),
);

/* ---------- Desktop presets ---------- */
DEVICES.push(
  ...desktopRows('Windows', [
    ['Windows 10 — Laptop', 'windows', '10.0.0', '1366x768', 1, 'iris-xe', 8],
    ['Windows 10 — Desktop', 'windows', '10.0.0', '1920x1080', 1, 'intel-uhd-630', 8],
    ['Windows 10 — Desktop QHD', 'windows', '10.0.0', '2560x1440', 1, 'rtx-3060', 16],
    ['Windows 10 — Laptop FHD', 'windows', '10.0.0', '1920x1080', 1, 'iris-xe', 16],
    ['Windows 11 — Laptop', 'windows', '10.0.0', '1920x1080', 1, 'iris-xe', 16],
    ['Windows 11 — Laptop QHD', 'windows', '10.0.0', '2560x1440', 1, 'iris-xe', 16],
    ['Windows 11 — Desktop', 'windows', '10.0.0', '1920x1080', 1, 'rtx-3060', 16],
    ['Windows 11 — Desktop 4K', 'windows', '10.0.0', '3840x2160', 1, 'rtx-4060', 32],
    ['Windows 11 — Ultrawide', 'windows', '10.0.0', '3440x1440', 1, 'rtx-3060', 16],
    ['Windows 11 — Laptop HD', 'windows', '10.0.0', '1600x900', 1, 'intel-uhd-630', 8],
  ]),
  ...desktopRows('Apple', [
    ['MacBook Air 13 (M1)', 'macos', '14.5.0', '1440x900', 2, 'm1', 8],
    ['MacBook Air 13 (M2)', 'macos', '15.3.0', '1440x900', 2, 'm2', 8],
    ['MacBook Air 15 (M2)', 'macos', '15.3.0', '1440x932', 2, 'm2', 16],
    ['MacBook Pro 13 (M1)', 'macos', '14.5.0', '1280x800', 2, 'm1', 8],
    ['MacBook Pro 14 (M3)', 'macos', '15.3.0', '1512x982', 2, 'm3', 16],
    ['MacBook Pro 16 (M4)', 'macos', '26.1', '1728x1117', 2, 'm4', 16],
    ['iMac 24 (M1)', 'macos', '14.5.0', '2240x1260', 2, 'm1', 8],
    ['iMac 27 (Intel)', 'macos', '13.6.0', '2560x1440', 2, 'radeon-pro-5700', 16],
    ['Mac mini (M2)', 'macos', '15.3.0', '1920x1080', 1, 'm2', 8],
    ['Mac Studio (M2 Max)', 'macos', '15.3.0', '2560x1440', 1, 'm2max', 32],
  ]),
  ...desktopRows('Linux', [
    ['Ubuntu 24.04 — Desktop', 'linux', '6.8.0', '1920x1080', 1, 'iris-xe', 16],
    ['Ubuntu 22.04 — Laptop', 'linux', '6.5.0', '1366x768', 1, 'intel-uhd-630', 8],
    ['Fedora 40 — Desktop', 'linux', '6.8.0', '1920x1080', 1, 'radeon-780m', 16],
    ['Debian 12 — Desktop', 'linux', '6.1.0', '1600x900', 1, 'intel-uhd-630', 8],
    ['Pop!_OS 22.04 — Desktop', 'linux', '6.5.0', '2560x1440', 1, 'rtx-3060', 16],
  ]),
);

/* ---------- emit ---------- */
const ROOT = path.join(__dirname, '..');
const CORE_OUT = path.join(ROOT, 'src', 'core', 'devices.js');
const RENDERER_OUT = path.join(ROOT, 'renderer', 'devices.js');
const HEADER = `/* Generated by scripts/generate-devices.js — do not edit by hand.
 * ${DEVICES.length} device models. See the generator for authenticity rules
 * (UA <-> OS version <-> screen/DPR <-> touch, chipset-derived
 * cpuCores/ramGB/webglVendor/webglRenderer/gpuClass, estimated flags). */\n`;
const coreSrc = `${HEADER}'use strict';\nconst DEVICES = ${JSON.stringify(DEVICES, null, 2)};\n`
  + `function findDevice(idOrLabel) {\n  if (!idOrLabel) return null;\n  const q = String(idOrLabel).trim().toLowerCase();\n  return DEVICES.find((d) => d.id === q || (d.brand + ' ' + d.model).toLowerCase() === q) || null;\n}\n`
  + `function devicesForOs(os) { return DEVICES.filter((d) => d.os === os); }\n`
  + `function countsByOs() { const c = {}; for (const d of DEVICES) c[d.os] = (c[d.os] || 0) + 1; return c; }\n`
  + `function countsByBrand() { const c = {}; for (const d of DEVICES) c[d.brand] = (c[d.brand] || 0) + 1; return c; }\n`
  + `module.exports = { DEVICES, findDevice, devicesForOs, countsByOs, countsByBrand };\n`;
const rendererSrc = `${HEADER}'use strict';\n/* Browser copy of the same dataset (renderer has no Node require).\n * Keep in sync via scripts/generate-devices.js. */\nwindow.ANTIDETECT_DEVICES = ${JSON.stringify(DEVICES, null, 2)};\n`;

if (process.argv.includes('--check')) {
  const bad = [];
  if (!fs.existsSync(CORE_OUT) || fs.readFileSync(CORE_OUT, 'utf8') !== coreSrc) bad.push('src/core/devices.js');
  if (!fs.existsSync(RENDERER_OUT) || fs.readFileSync(RENDERER_OUT, 'utf8') !== rendererSrc) bad.push('renderer/devices.js');
  if (bad.length) { console.error('Out of sync (run node scripts/generate-devices.js):', bad.join(', ')); process.exit(1); }
  console.log(`devices in sync: ${DEVICES.length} models`);
} else {
  fs.writeFileSync(CORE_OUT, coreSrc);
  fs.writeFileSync(RENDERER_OUT, rendererSrc);
  const byOs = {}; const byBrand = {};
  for (const d of DEVICES) { byOs[d.os] = (byOs[d.os] || 0) + 1; byBrand[d.brand] = (byBrand[d.brand] || 0) + 1; }
  console.log(`devices: total ${DEVICES.length}`, JSON.stringify(byOs));
  console.log('by brand:', JSON.stringify(byBrand));
  console.log('estimated:', DEVICES.filter((d) => d.estimated).length, '| approx screen:', DEVICES.filter((d) => d.approx).length);
  console.log('wrote', CORE_OUT, 'and', RENDERER_OUT);
}
