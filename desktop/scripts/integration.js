'use strict';
/**
 * Integration: launch two profiles through the app's own launch-args logic
 * (testMode headless dump-dom) with different seeds against probe.html and
 * verify separate user-data-dirs + differing fingerprints.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { Store } = require('../src/core/store');
const { buildLaunchArgs } = require('../src/core/launch');
const { detectDevKernel } = require('../src/core/kernel');

const desktopRoot = path.join(__dirname, '..');
const kernelPath = process.env.ANTIDETECT_KERNEL || detectDevKernel(desktopRoot);
const probe = path.join(desktopRoot, '..', 'kernel', 'probe.html');
if (!kernelPath || !fs.existsSync(kernelPath)) { console.error('Kernel not found:', kernelPath); process.exit(1); }
if (!fs.existsSync(probe)) { console.error('Probe not found:', probe); process.exit(1); }

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-integration-'));
const store = new Store(dataDir);
const seeds = [111111, 987654];
const results = [];

for (const seed of seeds) {
  const profile = store.createProfile({
    name: `Integration ${seed}`,
    fingerprint: { seed, platform: 'windows', platformVersion: '10.0.0', hardwareConcurrency: 8, timezone: 'Asia/Dhaka', language: 'en-US', acceptLanguage: 'en-US,en;q=0.9' },
  });
  const userDataDir = store.profileDir(profile.id);
  const dirExistedBefore = fs.existsSync(userDataDir);
  fs.mkdirSync(userDataDir, { recursive: true }); // what Launcher.launch does on first launch
  const args = buildLaunchArgs(profile, { userDataDir, testMode: true });
  args.push('file://' + probe);
  const run = spawnSync(kernelPath, args, { encoding: 'utf8', timeout: 90000 });
  const dom = run.stdout || '';
  const m = dom.match(/FPJSON:(\{.*?\})<\/pre>/s) || dom.match(/FPJSON:(\{[^<]*)/);
  let fp = null;
  if (m) { try { fp = JSON.parse(m[1]); } catch {} }
  results.push({
    seed, profileId: profile.id, userDataDir,
    dirExistedBeforeLaunch: dirExistedBefore,
    dirExistsAfterLaunch: fs.existsSync(userDataDir),
    dirEntries: fs.existsSync(userDataDir) ? fs.readdirSync(userDataDir).slice(0, 12) : [],
    exitCode: run.status,
    fingerprint: fp,
    stderrTail: (run.stderr || '').slice(-400),
  });
  console.log(`seed ${seed}: exit=${run.status} canvas=${fp && fp.canvas} platform=${fp && fp.platform} tz=${fp && fp.tz} hwc=${fp && fp.hwc}`);
}
const [a, b] = results;
const evidence = {
  ranAt: new Date().toISOString(),
  kernelPath,
  probe,
  dataDir,
  profiles: results,
  checks: {
    separateUserDataDirs: a.userDataDir !== b.userDataDir && a.dirExistsAfterLaunch && b.dirExistsAfterLaunch,
    lazyDirs: !a.dirExistedBeforeLaunch && !b.dirExistedBeforeLaunch,
    bothProbed: !!(a.fingerprint && b.fingerprint),
    canvasDiffers: !!(a.fingerprint && b.fingerprint && a.fingerprint.canvas !== b.fingerprint.canvas),
    platformSpoofedWindows: !!(a.fingerprint && /Win/.test(a.fingerprint.platform || '')),
    timezoneApplied: !!(a.fingerprint && a.fingerprint.tz === 'Asia/Dhaka'),
  },
};
evidence.pass = Object.values(evidence.checks).every(Boolean);
fs.writeFileSync(path.join(desktopRoot, 'test-evidence.json'), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence.checks, null, 2));
console.log(evidence.pass ? 'INTEGRATION PASS' : 'INTEGRATION FAIL');
process.exit(evidence.pass ? 0 : 1);
