'use strict';
const { parseProxy, formatProxy } = require('./proxy');
/**
 * Bulk profile import parsing. Accepts:
 *  - JSON array of profile objects (or {profiles:[...]}), or JSON-lines
 *  - CSV with header (name,group,tags,proxy,startupUrl,notes) — tags separated by |
 *  - Plain text lines: name | group | proxy   (pipe or tab separated; name only is fine)
 * Returns {profiles:[input...], errors:[{line,error}]}
 * One bad item/line never rejects the rest: it lands in `errors` and the
 * good ones still import.
 */
const CSV_FIELDS = {
  name: 'name', group: 'group', tags: 'tags', proxy: 'proxy', startupurl: 'startupUrl',
  notes: 'notes', proxytype: 'proxyType', proxyid: 'proxyId', portscanprotection: 'portScanProtection',
};
function parseBulkImport(text) {
  const raw = String(text || '').trim();
  if (!raw) return { profiles: [], errors: [{ line: 0, error: 'Empty import' }] };
  if (raw.startsWith('[') || raw.startsWith('{')) {
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) {
      // Maybe JSON-lines (one object per line): import the good lines.
      const lines = raw.split(/\r?\n/);
      if (lines.filter((l) => l.trim()).length > 1) {
        const profiles = [], errors = [];
        lines.forEach((line, idx) => {
          const s = line.trim();
          if (!s || s.startsWith('#')) return;
          try {
            const item = JSON.parse(s);
            if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Not an object');
            profiles.push(normalizeImport(item));
          } catch (err) { errors.push({ line: idx + 1, error: err.message }); }
        });
        if (profiles.length || errors.length) return { profiles, errors };
      }
      return { profiles: [], errors: [{ line: 0, error: e.message }] };
    }
    const arr = Array.isArray(parsed) ? parsed : parsed.profiles;
    if (!Array.isArray(arr)) return { profiles: [], errors: [{ line: 0, error: 'JSON must be an array or {"profiles":[...]}' }] };
    const profiles = [], errors = [];
    arr.forEach((item, i) => {
      try {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Not an object');
        profiles.push(normalizeImport(item));
      } catch (e) { errors.push({ line: i + 1, error: e.message }); }
    });
    return { profiles, errors };
  }
  // Split into records. Quoted CSV fields may contain commas and newlines,
  // so when the first record looks like a CSV header, parse quote-aware
  // records for the whole text; otherwise plain lines.
  const firstLine = raw.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#')) || '';
  const header = detectHeader(splitCsvLine(firstLine));
  const records = header ? splitCsvRecords(raw) : raw.split(/\r?\n/).map((line, i) => ({ line: i + 1, text: line }));
  const profiles = [], errors = [];
  records.forEach((record, idx) => {
    const line = record.text;
    if (!line.trim() || line.trim().startsWith('#')) return;
    if (header && idx === records.findIndex((r) => r.text.trim() && !r.text.trim().startsWith('#'))) return; // header row
    try {
      if (header) {
        const cells = splitCsvLine(line);
        const obj = {};
        header.forEach((h, i) => { if (h) obj[h] = (cells[i] || '').trim(); });
        if (obj.tags) obj.tags = obj.tags.split('|').map((t) => t.trim()).filter(Boolean);
        profiles.push(normalizeImport(obj));
      } else {
        const parts = line.includes('|') ? line.split('|').map((s) => s.trim())
          : line.includes('\t') ? line.split('\t').map((s) => s.trim())
          : splitCsvLine(line).map((s) => s.trim());
        const [name, group, proxy, startupUrl] = parts;
        if (!name) throw new Error('Missing profile name');
        profiles.push(normalizeImport({ name, group, proxy, startupUrl }));
      }
    } catch (e) { errors.push({ line: record.line, error: e.message }); }
  });
  return { profiles, errors };
}
/** Header row = at least two known field names (or name + one more). */
function detectHeader(cells) {
  const mapped = cells.map((c) => CSV_FIELDS[c.trim().toLowerCase()] || null);
  const known = mapped.filter(Boolean).length;
  return known >= 2 ? mapped : null;
}
/** Quote-aware CSV record splitter: newlines inside "..." stay in the field. */
function splitCsvRecords(text) {
  const records = [];
  let cur = '', inQ = false, lineNo = 1, startLine = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (inQ && text[i + 1] === '"') { cur += '""'; i++; }
      else { inQ = !inQ; cur += c; }
    } else if (c === '\n' && !inQ) {
      records.push({ line: startLine, text: cur.replace(/\r$/, '') });
      cur = ''; lineNo++; startLine = lineNo;
    } else {
      if (c === '\n') lineNo++;
      cur += c;
    }
  }
  if (cur.trim() || records.length === 0) records.push({ line: startLine, text: cur.replace(/\r$/, '') });
  return records;
}
function splitCsvLine(line) {
  const out = []; let cur = '', inQ = false, fieldStart = true;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else if (c === '"' && (fieldStart || cur.trim() === '')) { inQ = true; cur = ''; fieldStart = false; }
    else if (c === ',') { out.push(cur); cur = ''; fieldStart = true; }
    else { cur += c; if (c.trim()) fieldStart = false; }
  }
  out.push(cur);
  return out;
}
function deepCopy(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}
function normalizeImport(item) {
  const tags = Array.isArray(item.tags) ? item.tags.map((t) => String(t))
    : typeof item.tags === 'string' ? item.tags.split(/[|,]/).map((t) => t.trim()).filter(Boolean) : [];
  const out = {
    name: String(item.name || 'Imported Profile').trim() || 'Imported Profile',
    group: String(item.group || '').trim(),
    tags,
    proxy: String(item.proxy || '').trim(),
    startupUrl: String(item.startupUrl || '').trim(),
    notes: String(item.notes || ''),
  };
  if (out.proxy) { parseProxy(out.proxy); } // validate, throws with clear message
  // Round-trip fidelity: keep the connection mode + its config. Identity
  // fields (id/number/deletedAt) are deliberately NOT carried over — the
  // store assigns a fresh id/number and regenerates the fingerprint seed.
  if (['proxy', 'ssh', 'dynamic', 'direct'].includes(item.proxyType)) out.proxyType = item.proxyType;
  if (item.proxyId) out.proxyId = String(item.proxyId);
  if (item.ssh && typeof item.ssh === 'object') out.ssh = deepCopy(item.ssh);
  if (item.dynamicProxy && typeof item.dynamicProxy === 'object') out.dynamicProxy = deepCopy(item.dynamicProxy);
  if (item.portScanProtection !== undefined) {
    out.portScanProtection = item.portScanProtection === true || /^(1|true|yes)$/i.test(String(item.portScanProtection).trim());
  }
  if (item.fingerprint && typeof item.fingerprint === 'object') out.fingerprint = deepCopy(item.fingerprint);
  if (Array.isArray(item.extensionIds)) out.extensionIds = [...item.extensionIds];
  if (item.syncPrefs && typeof item.syncPrefs === 'object') out.syncPrefs = { ...item.syncPrefs };
  return out;
}
/** Bulk proxy import: one per line, all supported formats. Returns {proxies, errors}. */
function parseBulkProxies(text) {
  const proxies = [], errors = [];
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    // allow "name | proxy | tag1,tag2"
    let name = '', proxyStr = s, tags = [];
    if (s.includes('|')) {
      const parts = s.split('|').map((x) => x.trim());
      if (parts.length >= 2 && /[:@]/.test(parts[1])) { name = parts[0]; proxyStr = parts[1]; tags = (parts[2] || '').split(',').map((t) => t.trim()).filter(Boolean); }
    }
    try {
      const p = parseProxy(proxyStr);
      if (!p) throw new Error('Empty proxy');
      proxies.push({ name: name || `${p.host}:${p.port}`, proxy: formatProxy(p), scheme: p.scheme, host: p.host, port: p.port, tags });
    } catch (e) { errors.push({ line: i + 1, error: e.message, text: s }); }
  });
  return { proxies, errors };
}
/**
 * Bulk-edit selected profiles. patch may contain proxy/group/tags/startupUrl;
 * empty-string fields are ignored unless listed in `clear` (e.g. clear:['proxy']).
 * tagsMode: 'replace' | 'add' | 'remove'. Pure: returns [{id, patch}].
 * Setting or clearing the raw proxy string disconnects the profile from the
 * proxy library (proxyId cleared) and resets the connection mode:
 * set -> 'proxy', clear -> 'direct'.
 */
function bulkEditPatches(profiles, patch = {}, { clear = [], tagsMode = 'replace' } = {}) {
  return profiles.map((p) => {
    const out = {};
    for (const field of ['group', 'startupUrl']) {
      if (clear.includes(field)) out[field] = '';
      else if (patch[field] !== undefined && patch[field] !== '') out[field] = patch[field];
    }
    if (clear.includes('proxy')) {
      out.proxy = '';
      out.proxyId = '';
      out.proxyType = 'direct';
    } else if (patch.proxy !== undefined && patch.proxy !== '') {
      out.proxy = patch.proxy;
      out.proxyId = '';
      out.proxyType = 'proxy';
    } else if (patch.proxyId !== undefined) {
      // Library assignment without a raw string: link to the library entry.
      out.proxyId = patch.proxyId;
      if (patch.proxyId) out.proxyType = 'proxy';
    }
    if (clear.includes('tags')) out.tags = [];
    else if (Array.isArray(patch.tags) && patch.tags.length) {
      if (tagsMode === 'add') out.tags = [...new Set([...(p.tags || []), ...patch.tags])];
      else if (tagsMode === 'remove') out.tags = (p.tags || []).filter((t) => !patch.tags.includes(t));
      else out.tags = [...patch.tags];
    }
    return { id: p.id, patch: out };
  });
}
module.exports = { parseBulkImport, parseBulkProxies, bulkEditPatches, splitCsvLine, normalizeImport };
