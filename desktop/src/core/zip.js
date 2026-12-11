'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
/** Minimal ZIP reader (store + deflate) — enough for CRX/extension ZIPs, no deps. */
function listZipEntries(buf) {
  // find End Of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a ZIP file (no end-of-central-directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('Corrupt ZIP central directory');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    entries.push({ name, method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
function readEntry(buf, entry) {
  const off = entry.localOff;
  if (buf.readUInt32LE(off) !== 0x04034b50) throw new Error('Corrupt ZIP local header');
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const start = off + 30 + nameLen + extraLen;
  const comp = buf.slice(start, start + entry.compSize);
  if (entry.method === 0) return Buffer.from(comp);
  if (entry.method === 8) return zlib.inflateRawSync(comp);
  throw new Error(`Unsupported ZIP compression method ${entry.method}`);
}
function extractZipBuffer(buf, destDir) {
  const entries = listZipEntries(buf);
  const root = path.resolve(destDir);
  let written = 0;
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    const dest = path.resolve(path.join(root, entry.name));
    if (!dest.startsWith(root + path.sep)) continue; // traversal guard
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, readEntry(buf, entry));
    written++;
  }
  return written;
}
/** Strip CRX2/CRX3 header, return embedded ZIP buffer. Plain ZIP passes through. */
function crxToZip(buf) {
  if (buf.length > 4 && buf.slice(0, 4).toString('latin1') === 'Cr24') {
    const version = buf.readUInt32LE(4);
    if (version === 3) {
      const headerLen = buf.readUInt32LE(8);
      return buf.slice(12 + headerLen);
    }
    if (version === 2) {
      const pubLen = buf.readUInt32LE(8);
      const sigLen = buf.readUInt32LE(12);
      return buf.slice(16 + pubLen + sigLen);
    }
    throw new Error(`Unsupported CRX version ${version}`);
  }
  return buf;
}
module.exports = { listZipEntries, readEntry, extractZipBuffer, crxToZip };
