'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');
const { KERNEL_TAGS } = require('./fingerprint');

const KERNEL_VERSION = '150.0.7871.186';
const WINDOWS_KERNEL_ZIP = `https://github.com/adryfish/fingerprint-chromium/releases/download/${KERNEL_VERSION}/ungoogled-chromium_${KERNEL_VERSION}-1.1_windows_x64.zip`;

/** Auto-detect a dev kernel next to the app: ../kernel/ungoogled-chromium-.../chrome(.exe) */
function detectDevKernel(appRoot) {
  const candidates = [];
  for (const base of [path.join(appRoot, '..', 'kernel'), path.join(appRoot, 'kernel')]) {
    try {
      for (const name of fs.readdirSync(base)) {
        candidates.push(path.join(base, name, process.platform === 'win32' ? 'chrome.exe' : 'chrome'));
      }
    } catch {}
  }
  return candidates.find((c) => fs.existsSync(c)) || '';
}
function download(url, dest, onProgress = () => {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'AntiDetect-Browser/2.1' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects > 5) return reject(new Error('Too many redirects downloading kernel'));
        return resolve(download(res.headers.location, dest, onProgress, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Kernel download failed: HTTP ${res.statusCode}`)); }
      const total = Number(res.headers['content-length'] || 0);
      let got = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (c) => { got += c.length; onProgress(got, total); });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(dest)));
      out.on('error', reject);
      res.on('error', reject);
    }).on('error', reject);
  });
}
function extractZip(zip, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      execFile('powershell.exe', ['-NoProfile', '-Command',
        `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`],
        (err, stdout, stderr) => err ? reject(new Error(`Extract failed: ${stderr || err.message}`)) : resolve());
    } else {
      execFile('unzip', ['-o', '-q', zip, '-d', destDir],
        (err, stdout, stderr) => err ? reject(new Error(`Extract failed (unzip): ${stderr || err.message}`)) : resolve());
    }
  });
}
/** Check the extracted kernel dir contains the files a launch needs.
 *  `exe` is the chrome executable found by findChromeExe; the other
 *  files must sit next to it. NOTE on crashpad: on Linux the handler
 *  IS a separate binary (chrome_crashpad_handler) and is required; on
 *  Windows it is NOT a separate file — the handler runs as
 *  chrome.exe --type=crashpad-handler (see launch.js) — so a Windows
 *  kernel without chrome_crashpad_handler.exe is complete, and the
 *  Windows release zip indeed ships none. Do not "fix" that by
 *  requiring it here. */
function verifyKernelDir(dir, platform = process.platform) {
  const exe = findChromeExe(dir);
  if (!exe) throw new Error('Kernel extracted but the chrome executable was not found inside');
  const exeDir = path.dirname(exe);
  const expected = platform === 'win32'
    ? ['chrome.exe', 'chrome.dll', 'libEGL.dll', 'libGLESv2.dll', 'D3DCompiler_47.dll', 'vk_swiftshader.dll']
    : platform === 'darwin'
      ? []
      : ['chrome', 'chrome_crashpad_handler', 'libEGL.so', 'libGLESv2.so', 'libvk_swiftshader.so'];
  const missing = expected.filter((f) => !fs.existsSync(path.join(exeDir, f)));
  if (missing.length) {
    throw new Error(`Kernel incomplete in ${exeDir}: missing ${missing.join(', ')} — re-download it from Settings`);
  }
  return exe;
}
function findChromeExe(dir) {
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isFile() && (e.name === 'chrome.exe' || e.name === 'chrome')) return full;
      if (e.isDirectory()) stack.push(full);
    }
  }
  return '';
}
/** First-run download of the Windows kernel zip, extracted under userData/kernel. */
function kernelZipUrl(tag, platform = process.platform) {
  const base = `https://github.com/adryfish/fingerprint-chromium/releases/download/${tag}`;
  if (platform === 'win32') return `${base}/ungoogled-chromium_${tag}-1.1_windows_x64.zip`;
  if (platform === 'darwin') return `${base}/ungoogled-chromium_${tag}-1.1_macos.dmg`;
  return `${base}/ungoogled-chromium-${tag}-1-x86_64_linux.tar.xz`;
}
/** Download a selected kernel version into userData/kernels/<tag>/. */
async function downloadKernelVersion(userDataDir, tag, onProgress = () => {}, platform = process.platform) {
  if (!KERNEL_TAGS.includes(tag)) throw new Error(`Unknown kernel version ${tag}`);
  if (platform === 'darwin') throw new Error('macOS kernel download is not automated yet — download the DMG from the fingerprint-chromium releases page and set the kernel path in Settings.');
  const kernelDir = path.join(userDataDir, 'kernels', tag);
  fs.mkdirSync(kernelDir, { recursive: true });
  const archive = path.join(kernelDir, platform === 'win32' ? 'kernel-windows-x64.zip' : 'kernel-linux-x64.tar.xz');
  await download(kernelZipUrl(tag, platform), archive, onProgress);
  if (platform === 'win32') await extractZip(archive, kernelDir);
  else await new Promise((resolve, reject) => execFile('tar', ['-xf', archive, '-C', kernelDir],
    (err, stdout, stderr) => err ? reject(new Error(`Extract failed (tar): ${stderr || err.message}`)) : resolve()));
  // Verifies the chrome executable AND its sibling files (incl. the
  // Linux crashpad handler). Throws on an incomplete extraction.
  const exe = verifyKernelDir(kernelDir, platform);
  return exe;
}
async function downloadWindowsKernel(userDataDir, onProgress = () => {}) {
  return downloadKernelVersion(userDataDir, KERNEL_TAGS[0], onProgress);
}
/** Check GitHub releases for a newer fingerprint-chromium tag. */
async function checkKernelUpdate(currentTag = KERNEL_TAGS[0], { fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl('https://api.github.com/repos/adryfish/fingerprint-chromium/releases?per_page=10', {
    headers: { 'User-Agent': 'AntiDetect-Browser/2.1', Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`GitHub releases check failed: HTTP ${res.status}`);
  const releases = await res.json();
  const tags = (Array.isArray(releases) ? releases : []).map((r) => r.tag_name).filter(Boolean);
  const latest = tags[0] || currentTag;
  return { current: currentTag, latest, updateAvailable: latest !== currentTag, tags };
}
module.exports = { KERNEL_VERSION, WINDOWS_KERNEL_ZIP, KERNEL_TAGS, kernelZipUrl, detectDevKernel, downloadWindowsKernel, downloadKernelVersion, checkKernelUpdate, findChromeExe, verifyKernelDir };
