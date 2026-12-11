'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
/** Per-profile colored number icon (PNG generated in pure JS) + window title. */
const COLORS = ['#0EDAC6', '#1075E9', '#0FA6DA', '#e5484d', '#f59e0b', '#06b6d4', '#ec4899', '#22c55e', '#6366f1', '#f97316'];
function colorFor(n) { return COLORS[Math.abs(Number(n) || 0) % COLORS.length]; }
function profileTitle(number, name) { return `AntiDetect Browser #${number} ${name || ''}`.trim(); }
// 3x5 digit font
const DIGITS = {
  0: ['111', '101', '101', '101', '111'], 1: ['010', '110', '010', '010', '111'],
  2: ['111', '001', '111', '100', '111'], 3: ['111', '001', '111', '001', '111'],
  4: ['101', '101', '111', '001', '001'], 5: ['111', '100', '111', '001', '111'],
  6: ['111', '100', '111', '101', '111'], 7: ['111', '001', '010', '010', '010'],
  8: ['111', '101', '111', '101', '111'], 9: ['111', '101', '111', '001', '111'],
};
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function hexRgb(hex) { return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]; }
/** 64x64 rounded-square-ish PNG with the profile number in white. */
function numberIconPng(number) {
  const size = 64;
  const [r, g, b] = hexRgb(colorFor(number));
  const raw = Buffer.alloc(size * (1 + size * 4));
  const text = String(number);
  const scale = text.length > 2 ? 3 : 5;
  const tw = text.length * 4 * scale - scale, th = 5 * scale;
  const ox = Math.floor((size - tw) / 2), oy = Math.floor((size - th) / 2);
  const lit = (x, y) => {
    const dx = x - ox, dy = y - oy;
    if (dx < 0 || dy < 0 || dy >= th) return false;
    const di = Math.floor(dx / (4 * scale));
    if (di >= text.length) return false;
    const col = Math.floor((dx - di * 4 * scale) / scale);
    if (col > 2) return false;
    const row = Math.floor(dy / scale);
    return DIGITS[text[di]][row][col] === '1';
  };
  for (let y = 0; y < size; y++) {
    const rowOff = y * (1 + size * 4);
    raw[rowOff] = 0;
    for (let x = 0; x < size; x++) {
      const o = rowOff + 1 + x * 4;
      // rounded corners
      const corner = (x < 10 && y < 10 && (10 - x) ** 2 + (10 - y) ** 2 > 100) ||
        (x > 53 && y < 10 && (x - 53) ** 2 + (10 - y) ** 2 > 100) ||
        (x < 10 && y > 53 && (10 - x) ** 2 + (y - 53) ** 2 > 100) ||
        (x > 53 && y > 53 && (x - 53) ** 2 + (y - 53) ** 2 > 100);
      if (corner) { raw[o + 3] = 0; continue; }
      if (lit(x, y)) { raw[o] = 255; raw[o + 1] = 255; raw[o + 2] = 255; }
      else { raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; }
      raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function ensureProfileIcon(dir, number) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `antidetect-${number}.png`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, numberIconPng(number));
  return file;
}
module.exports = { COLORS, colorFor, profileTitle, numberIconPng, ensureProfileIcon };
