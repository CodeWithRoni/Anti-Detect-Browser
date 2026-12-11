'use strict';

const crypto = require('node:crypto');

/**
 * Parse ANTIDETECT_ENCRYPTION_KEY. Accepts:
 *  - base64 of exactly 32 bytes, or
 *  - 64 hex characters.
 * Returns a 32-byte Buffer, or null when unset. Throws on a malformed key
 * (failing loudly beats silently encrypting with the wrong key).
 */
function parseEncryptionKey(value) {
  if (!value) return null;
  const v = String(value).trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, 'hex');
  const buf = Buffer.from(v, 'base64');
  if (buf.length === 32) return buf;
  throw new Error(
    'ANTIDETECT_ENCRYPTION_KEY must be 32 bytes encoded as base64 or 64 hex characters. ' +
      'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"'
  );
}

const MAGIC = Buffer.from('MXB1'); // AntiDetect Browser Blob v1
const IV_LEN = 12;
const TAG_LEN = 16;

/** AES-256-GCM. File layout: MAGIC(4) | IV(12) | authTag(16) | ciphertext */
function encryptBlob(plaintext, key) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

function decryptBlob(stored, key) {
  if (!Buffer.isBuffer(stored) || stored.length < MAGIC.length + IV_LEN + TAG_LEN) {
    throw new Error('blob file is truncated or corrupt');
  }
  if (!stored.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('blob file has an unknown format');
  }
  const iv = stored.subarray(MAGIC.length, MAGIC.length + IV_LEN);
  const tag = stored.subarray(MAGIC.length + IV_LEN, MAGIC.length + IV_LEN + TAG_LEN);
  const ciphertext = stored.subarray(MAGIC.length + IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

module.exports = { parseEncryptionKey, encryptBlob, decryptBlob };
