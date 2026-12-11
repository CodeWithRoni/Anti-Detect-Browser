'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { extractZipBuffer, crxToZip } = require('./zip');
/** Extract a Chrome Web Store extension ID from a URL or bare ID. */
function parseStoreId(input) {
  const s = String(input || '').trim();
  const m = s.match(/([a-p]{32})(?:[/?#]|$)/) || s.match(/^([a-p]{32})$/);
  if (!m) throw new Error('Could not find a 32-character extension ID in that link');
  return m[1];
}
function crxDownloadUrl(id) {
  return `https://clients2.google.com/service/update2/crx?response=redirect&acceptformat=crx2,crx3&prodversion=150.0.0.0&x=id%3D${id}%26installsource%3Dondemand%26uc`;
}
function readManifest(dir) {
  const file = path.join(dir, 'manifest.json');
  if (!fs.existsSync(file)) throw new Error('Extension has no manifest.json at its root');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  let name = manifest.name || 'Unnamed extension';
  if (String(name).startsWith('__MSG_')) {
    // resolve from _locales/en/messages.json when present
    try {
      const key = String(name).replace(/^__MSG_|__$/g, '');
      const msgs = JSON.parse(fs.readFileSync(path.join(dir, '_locales', manifest.default_locale || 'en', 'messages.json'), 'utf8'));
      if (msgs[key] && msgs[key].message) name = msgs[key].message;
    } catch {}
  }
  return { name, version: manifest.version || '', manifestVersion: manifest.manifest_version || 3 };
}
/**
 * Deterministic id for a zip install, derived from the zip file name (when
 * known) plus the manifest name+version. Reinstalling the same zip — same
 * storeId, or same zip name+version — reuses the id and directory instead
 * of piling up duplicates with fresh random ids.
 */
function zipExtensionId({ fileName = '', name = '', version = '' } = {}) {
  const base = path.basename(String(fileName || '')).replace(/\.(zip|crx)$/i, '').trim().toLowerCase();
  const key = `${base}\n${String(name).trim().toLowerCase()}\n${String(version).trim()}`;
  return 'zip-' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
}
/** Install from a ZIP/CRX buffer into extensionsDir/<id>. Returns metadata. */
function installFromBuffer(buf, extensionsDir, { source = 'zip', storeId = '', fileName = '', zipName = '' } = {}) {
  const zip = crxToZip(buf);
  // Extract to a staging dir first: a zip's stable id depends on its
  // manifest name+version, which is only known after extraction. Staging
  // also means a bad zip never clobbers the currently installed copy.
  fs.mkdirSync(extensionsDir, { recursive: true });
  const staging = path.join(extensionsDir, `.staging-${crypto.randomUUID()}`);
  fs.mkdirSync(staging, { recursive: true });
  try {
    extractZipBuffer(zip, staging);
    // some zips wrap everything in one folder
    let root = staging;
    if (!fs.existsSync(path.join(root, 'manifest.json'))) {
      const subs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
      const inner = subs.find((d) => fs.existsSync(path.join(root, d.name, 'manifest.json')));
      if (inner) root = path.join(root, inner.name);
    }
    const meta = readManifest(root); // throws when manifest.json is missing
    if (storeId && !/^[a-zA-Z0-9_-]+$/.test(storeId)) throw new Error(`Invalid extension id: ${storeId}`);
    const id = storeId || zipExtensionId({ fileName: fileName || zipName, name: meta.name, version: meta.version });
    const dest = path.join(extensionsDir, id);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(root, dest);
    if (root !== staging) fs.rmSync(staging, { recursive: true, force: true });
    return { id, ...meta, source, storeId: storeId || '', path: dest, installedAt: new Date().toISOString() };
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}
async function installFromStore(input, extensionsDir, { fetchImpl = globalThis.fetch } = {}) {
  const storeId = parseStoreId(input);
  let res;
  try { res = await fetchImpl(crxDownloadUrl(storeId), { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/150.0.0.0' } }); }
  catch (e) { throw new Error(`Could not reach Chrome Web Store download server (${e.cause ? e.cause.message : e.message}). Check internet, or upload the extension as ZIP instead.`); }
  if (!res.ok) throw new Error(`Chrome Web Store download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return installFromBuffer(buf, extensionsDir, { source: 'store', storeId });
}
/**
 * Resolve which installed extensions a profile launches with:
 * profile.extensionIds ∪ groupAssignments[profile.group], existing dirs only.
 */
function resolveProfileExtensions(profile, extensions, groupAssignments = {}) {
  const wanted = new Set([...(profile.extensionIds || []), ...((profile.group && groupAssignments[profile.group]) || [])]);
  return (extensions || []).filter((e) => wanted.has(e.id) && e.path && fs.existsSync(path.join(e.path, 'manifest.json')));
}
module.exports = { parseStoreId, crxDownloadUrl, readManifest, installFromBuffer, installFromStore, resolveProfileExtensions, zipExtensionId };
