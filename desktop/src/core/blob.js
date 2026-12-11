'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/**
 * Essential-data blob: cookies.json + Bookmarks + Local Storage leveldb
 * (NOT cache). Archive = JSON {files:{relpath:base64}} -> gzip -> base64,
 * matching the sync contract PUT/GET /api/profiles/:id/blob {data}.
 */
const ESSENTIAL = [
  { from: 'profile', rel: 'Default/Bookmarks' },
  { from: 'profile', rel: 'Default/Preferences' },
];
function collectDir(profileDir, relDir, files) {
  const dir = path.join(profileDir, relDir);
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) collectDir(profileDir, rel, files);
    else if (entry.isFile()) files[rel] = fs.readFileSync(path.join(profileDir, rel)).toString('base64');
  }
}
/** syncPrefs: {cookies, bookmarks, localStorage, extensionData} toggles honored here. */
function collectFiles(profileDir, cookiesFile, syncPrefs = {}) {
  const prefs = { cookies: true, bookmarks: true, localStorage: true, extensionData: false, ...syncPrefs };
  const files = {};
  if (prefs.cookies && cookiesFile && fs.existsSync(cookiesFile)) {
    files['cookies.json'] = fs.readFileSync(cookiesFile).toString('base64');
  }
  for (const { rel } of ESSENTIAL) {
    if (rel.endsWith('Bookmarks') && !prefs.bookmarks) continue;
    const full = path.join(profileDir, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) files[rel] = fs.readFileSync(full).toString('base64');
  }
  if (prefs.cookies) {
    // real browser cookie DB so live sessions survive machine change
    for (const rel of ['Default/Network/Cookies', 'Default/Cookies']) {
      const full = path.join(profileDir, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) files[rel] = fs.readFileSync(full).toString('base64');
    }
  }
  if (prefs.localStorage) {
    collectDir(profileDir, 'Default/Local Storage/leveldb', files);
    collectDir(profileDir, 'Default/IndexedDB', files);
    collectDir(profileDir, 'Default/Session Storage', files);
  }
  if (prefs.extensionData) {
    collectDir(profileDir, 'Default/Local Extension Settings', files);
    collectDir(profileDir, 'Default/Sync Extension Settings', files);
  }
  return files;
}
function packBlob(profileDir, cookiesFile, syncPrefs) {
  const files = collectFiles(profileDir, cookiesFile, syncPrefs);
  const json = JSON.stringify({ version: 1, packedAt: new Date().toISOString(), files });
  return { data: zlib.gzipSync(Buffer.from(json)).toString('base64'), fileCount: Object.keys(files).length };
}
function unpackBlob(base64, profileDir, cookiesFile) {
  const json = zlib.gunzipSync(Buffer.from(base64, 'base64')).toString('utf8');
  const archive = JSON.parse(json);
  let restored = 0;
  for (const [rel, b64] of Object.entries(archive.files || {})) {
    let dest;
    if (rel === 'cookies.json') dest = cookiesFile;
    else {
      dest = path.join(profileDir, rel);
      const root = path.resolve(profileDir);
      if (!path.resolve(dest).startsWith(root + path.sep)) continue; // traversal guard
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(b64, 'base64'));
    restored++;
  }
  return restored;
}
module.exports = { packBlob, unpackBlob, collectFiles };
