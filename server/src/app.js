'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { openDb, audit } = require('./db');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');
const { parseEncryptionKey, encryptBlob, decryptBlob } = require('./blobCrypto');
const { sendVerificationCode } = require('./mail');

const USERNAME_RE = /^[A-Za-z0-9._-]{3,64}$/;
const PROFILE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The exact v2 permission strings. A team leader implicitly holds all of
 * them inside their own team; a member holds only what the leader granted
 * (stored on the user row, re-read on every request, so changes take
 * effect immediately). Enforced server-side with 403s — see README.md.
 *
 * Notes: cookie.import / cookie.export and api.use have no dedicated
 * server endpoint in v2 (cookie data travels inside the profile blob,
 * gated by profile.open; there is no public API-key surface yet), so they
 * are stored/returned for the desktop app to enforce its UI, and reserved
 * for future endpoints.
 */
const PERMISSIONS = [
  'profile.open',
  'profile.create',
  'profile.edit',
  'profile.delete',
  'profile.clone',
  'profile.bulk',
  'proxy.view',
  'proxy.edit',
  'cookie.import',
  'cookie.export',
  'fingerprint.edit',
  'profile.transfer',
  'extension.manage',
  'team.manage',
  'api.use',
];
const PERMISSION_SET = new Set(PERMISSIONS);

/** Implicit permissions of a legacy cross-team profile assignment. */
const ASSIGNED_PERMISSIONS = ['profile.open', 'profile.edit', 'proxy.view'];

function intFromEnv(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

/** Stable stringify for change detection (key order independent). */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/**
 * Build the AntiDetect Browser sync server (v2).
 *
 * Options (all optional; env vars are the defaults so tests can override):
 *   dataDir, encryptionKey (Buffer|string), tokenSecret, tokenTtlMs,
 *   lockTtlMs, loginMaxAttempts, loginWindowMs, registerMaxAttempts,
 *   registerWindowMs, maxBodyBytes, maxBlobBytes, transferTtlMs,
 *   corsOrigins (array), trustProxy (bool), adminUsername, adminPassword,
 *   production (bool — requires a real encryption key)
 *
 * Returns { server, db, dataDir, blobsDir, config, listen(), close() }.
 * The server is not listening until listen() is called.
 */
function createApp(options = {}) {
  const production = options.production ?? process.env.NODE_ENV === 'production';
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data');

  let encryptionKey =
    options.encryptionKey instanceof Buffer
      ? options.encryptionKey
      : parseEncryptionKey(options.encryptionKey || process.env.ANTIDETECT_ENCRYPTION_KEY);
  if (!encryptionKey) {
    if (production) {
      throw new Error(
        'ANTIDETECT_ENCRYPTION_KEY is required in production. Generate one with: ' +
          'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"'
      );
    }
    encryptionKey = crypto.randomBytes(32);
    console.warn(
      '[antidetect] WARNING: ANTIDETECT_ENCRYPTION_KEY not set — using an ephemeral key. ' +
        'Profile blobs will be unreadable after restart. Set it in .env (see .env.example).'
    );
  }
  if (encryptionKey.length !== 32) throw new Error('encryption key must be 32 bytes');

  // Token secret: explicit env wins; otherwise derive deterministically from
  // the encryption key so a single secret in .env is enough to run safely.
  const tokenSecret =
    options.tokenSecret ||
    process.env.ANTIDETECT_TOKEN_SECRET ||
    crypto.createHmac('sha256', encryptionKey).update('antidetect-token-secret-v1').digest('hex');

  const config = {
    dataDir,
    tokenTtlMs: options.tokenTtlMs ?? intFromEnv('ANTIDETECT_TOKEN_TTL_HOURS', 168) * 3600 * 1000,
    lockTtlMs: options.lockTtlMs ?? intFromEnv('ANTIDETECT_LOCK_TTL_MS', 3 * 60 * 1000),
    loginMaxAttempts: options.loginMaxAttempts ?? intFromEnv('ANTIDETECT_LOGIN_MAX_ATTEMPTS', 10),
    loginWindowMs: options.loginWindowMs ?? intFromEnv('ANTIDETECT_LOGIN_WINDOW_MS', 15 * 60 * 1000),
    registerMaxAttempts: options.registerMaxAttempts ?? intFromEnv('ANTIDETECT_REGISTER_MAX_ATTEMPTS', 60),
    registerWindowMs: options.registerWindowMs ?? intFromEnv('ANTIDETECT_REGISTER_WINDOW_MS', 60 * 60 * 1000),
    transferTtlMs: options.transferTtlMs ?? intFromEnv('ANTIDETECT_TRANSFER_TTL_MS', 7 * 24 * 3600 * 1000),
    maxBodyBytes: options.maxBodyBytes ?? intFromEnv('ANTIDETECT_MAX_BODY_BYTES', 2 * 1024 * 1024),
    maxBlobBytes: options.maxBlobBytes ?? intFromEnv('ANTIDETECT_MAX_BLOB_BYTES', 50 * 1024 * 1024),
    corsOrigins:
      options.corsOrigins ??
      (process.env.ANTIDETECT_CORS_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    trustProxy: options.trustProxy ?? process.env.ANTIDETECT_TRUST_PROXY === '1',
  };

  const { db, blobsDir } = openDb(dataDir);

  // ---- Optional first-run server-admin bootstrap ---------------------------
  // v2 has public registration (anyone can register and becomes their own
  // team leader), so this is no longer required to use the server. If the
  // env vars are set and the DB is empty, a server-wide admin account is
  // created (role 'admin': sees/manages everything, reads the global audit
  // log, manages accounts via /api/users). Regular registered users are
  // never admins.
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (userCount === 0) {
    const adminUsername = options.adminUsername || process.env.ANTIDETECT_ADMIN_USERNAME;
    const adminPassword = options.adminPassword || process.env.ANTIDETECT_ADMIN_PASSWORD;
    if (adminUsername && adminPassword) {
      if (!USERNAME_RE.test(adminUsername)) {
        throw new Error('ANTIDETECT_ADMIN_USERNAME must be 3-64 chars of letters, digits, dot, dash or underscore');
      }
      if (adminPassword.length < 8) throw new Error('ANTIDETECT_ADMIN_PASSWORD must be at least 8 characters');
      db.prepare(
        'INSERT INTO users (id, username, email, password_hash, role, leader_id, permissions, created_at) VALUES (?, ?, NULL, ?, ?, NULL, ?, ?)'
      ).run(
        crypto.randomUUID(),
        adminUsername,
        hashPassword(adminPassword),
        'admin',
        '[]',
        new Date().toISOString()
      );
      console.log(`[antidetect] bootstrap admin "${adminUsername}" created`);
    }
  }

  // ---- Rate limiting (in-memory sliding windows) ---------------------------
  function makeRateLimiter(maxAttempts, windowMs) {
    const failures = new Map(); // key -> number[] (timestamps)
    return {
      limited(key) {
        const now = Date.now();
        const arr = (failures.get(key) || []).filter((t) => now - t < windowMs);
        failures.set(key, arr);
        return arr.length >= maxAttempts;
      },
      record(key) {
        const arr = failures.get(key) || [];
        arr.push(Date.now());
        failures.set(key, arr);
      },
      clear(key) {
        failures.delete(key);
      },
    };
  }
  const loginLimiter = makeRateLimiter(config.loginMaxAttempts, config.loginWindowMs);
  const registerLimiter = makeRateLimiter(config.registerMaxAttempts, config.registerWindowMs);
  // Failed transfer-code redeems, per user+IP, to blunt code guessing.
  const redeemLimiter = makeRateLimiter(20, 15 * 60 * 1000);

  // ---- HTTP helpers ---------------------------------------------------------
  function clientIp(req) {
    if (config.trustProxy) {
      const xff = req.headers['x-forwarded-for'];
      if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function sendJson(req, res, status, obj) {
    const body = JSON.stringify(obj);
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cross-Origin-Resource-Policy': 'same-site',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    };
    if (req.headers['x-forwarded-proto'] === 'https') {
      headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    }
    const origin = req.headers.origin;
    if (origin && (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin))) {
      headers['Access-Control-Allow-Origin'] = config.corsOrigins.includes('*') ? '*' : origin;
      headers['Vary'] = 'Origin';
    }
    res.writeHead(status, headers);
    res.end(body);
  }

  function sendError(req, res, status, error, message, extra = {}) {
    sendJson(req, res, status, { error, message, ...extra });
  }

  function forbidden(req, res, permission) {
    return sendError(req, res, 403, 'forbidden', `missing permission: ${permission}`, {
      requiredPermission: permission,
    });
  }

  function readJsonBody(req, limitBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let tooLarge = false;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > limitBytes) {
          tooLarge = true;
          chunks.length = 0;
          return; // keep draining so the socket stays sane
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (tooLarge) {
          const err = new Error('request body too large');
          err.status = 413;
          err.code = 'body_too_large';
          return reject(err);
        }
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (!text) return resolve({});
        try {
          resolve(JSON.parse(text));
        } catch {
          const err = new Error('request body is not valid JSON');
          err.status = 400;
          err.code = 'invalid_json';
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  // ---- Users, teams, permissions -------------------------------------------
  function getUserRow(id) {
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
  }

  function storedPermissions(userRow) {
    const parsed = parseJson(userRow.permissions || '[]', []);
    return Array.isArray(parsed) ? parsed.filter((p) => PERMISSION_SET.has(p)) : [];
  }

  /**
   * The caller's team context. leaderId is the team the caller currently
   * belongs to (their own id when they lead their own team). Permissions
   * are effective inside that team only: being leader of your own team
   * grants nothing in somebody else's team.
   */
  function teamContext(userRow) {
    const isLeader = !userRow.leader_id;
    const leaderId = userRow.leader_id || userRow.id;
    const isAdmin = userRow.role === 'admin';
    const permissions = isAdmin || isLeader ? [...PERMISSIONS] : storedPermissions(userRow);
    return {
      user: userRow,
      leaderId,
      isLeader,
      isAdmin,
      role: isLeader ? 'leader' : 'member',
      permissions,
      has(permission) {
        return permissions.includes(permission);
      },
    };
  }

  function authenticate(req) {
    const header = req.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return null;
    const payload = verifyToken(match[1].trim(), tokenSecret);
    if (!payload) return null;
    // Re-read the user so deletion, team changes, permission changes and
    // password resets take effect at once.
    const user = getUserRow(payload.sub);
    if (!user) return null;
    if ((payload.tv ?? 0) !== user.token_version) return null; // password was reset
    return teamContext(user);
  }

  function publicUser(u) {
    return { id: u.id, username: u.username, email: u.email || null, role: u.role };
  }

  function teamSummary(ctx) {
    const leader = getUserRow(ctx.leaderId);
    return {
      leaderId: ctx.leaderId,
      leaderUsername: leader ? leader.username : null,
      role: ctx.role,
      permissions: ctx.permissions,
    };
  }

  function issueToken(userRow) {
    return signToken(
      { sub: userRow.id, username: userRow.username, role: userRow.role, tv: userRow.token_version },
      tokenSecret,
      config.tokenTtlMs
    );
  }

  function log(ctx, req, action, { targetType = null, targetId = null, details = null, teamId } = {}) {
    audit(db, {
      teamId: teamId === undefined ? (ctx ? ctx.leaderId : null) : teamId,
      userId: ctx ? ctx.user.id : null,
      username: ctx ? ctx.user.username : null,
      action,
      targetType,
      targetId,
      details,
      ip: req ? clientIp(req) : null,
    });
  }

  function validatePermissionsInput(value) {
    if (!Array.isArray(value) || value.some((p) => typeof p !== 'string')) {
      return 'permissions must be an array of permission strings';
    }
    const unknown = value.filter((p) => !PERMISSION_SET.has(p));
    if (unknown.length) return `unknown permission(s): ${unknown.join(', ')}`;
    return null;
  }

  // ---- Proxy credential protection ------------------------------------------
  // Proxy passwords inside profile metadata (and proxy-library usernames /
  // passwords) are encrypted at rest with the same AES-256-GCM key as the
  // blobs, stored as "enc:v1:<base64>". On read they are decrypted only
  // for proxy.view holders; everyone else sees "***" masking.
  const SECRET_PREFIX = 'enc:v1:';
  const PROXY_SECRET_KEYS = /^(password|pass|passwd|secret|token)$/i;
  const PROXY_CREDENTIAL_KEYS = /^(username|user|password|pass|passwd|secret|token)$/i;

  function encryptSecret(plain) {
    if (typeof plain !== 'string' || plain === '' || plain.startsWith(SECRET_PREFIX)) return plain;
    return SECRET_PREFIX + encryptBlob(Buffer.from(plain, 'utf8'), encryptionKey).toString('base64');
  }

  function decryptSecret(stored) {
    if (typeof stored !== 'string' || !stored.startsWith(SECRET_PREFIX)) return stored;
    try {
      return decryptBlob(Buffer.from(stored.slice(SECRET_PREFIX.length), 'base64'), encryptionKey).toString('utf8');
    } catch {
      return null; // wrong key / corrupt: never leak the ciphertext form
    }
  }

  // Desktop canonical profile shape carries the proxy as a STRING
  // ("socks5://user:pass@host:port" or "host:port:user:pass"), plus
  // optional ssh {host,port,user,keyPath,password?} and
  // dynamicProxy {url,...} objects. All credential material in those
  // shapes is encrypted at rest and masked without proxy.view, exactly
  // like the legacy object-shaped proxy.
  const SSH_SECRET_KEYS = /^(user|username|password|pass|passwd|secret|token|keyPath|key|privateKey)$/i;

  function decodeSafe(v) {
    try { return decodeURIComponent(v); } catch { return v; }
  }

  /**
   * Parse a desktop proxy string. Styles: scheme://[user[:pass]@]host:port,
   * user:pass@host:port, host:port:user:pass, host:port. Null if invalid.
   */
  function parseProxyString(input) {
    if (typeof input !== 'string') return null;
    const s = input.trim();
    if (!s) return null;
    let scheme = null;
    let rest = s;
    let style = 'plain';
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.+)$/.exec(s);
    if (schemeMatch) {
      scheme = schemeMatch[1].toLowerCase();
      rest = schemeMatch[2];
      style = 'url';
    }
    let username = '';
    let password = '';
    let hasCreds = false;
    const at = rest.lastIndexOf('@');
    if (at >= 0) {
      const cred = rest.slice(0, at);
      rest = rest.slice(at + 1);
      const ci = cred.indexOf(':');
      username = decodeSafe(ci >= 0 ? cred.slice(0, ci) : cred);
      password = decodeSafe(ci >= 0 ? cred.slice(ci + 1) : '');
      hasCreds = true;
      if (!scheme) style = 'at';
    }
    let host;
    let portStr;
    if (rest.startsWith('[')) {
      const close = rest.indexOf(']');
      if (close < 0) return null;
      host = rest.slice(1, close);
      const after = rest.slice(close + 1);
      if (!after.startsWith(':')) return null;
      portStr = after.slice(1);
    } else {
      const parts = rest.split(':');
      if (!hasCreds && parts.length >= 4) {
        host = parts[0];
        portStr = parts[1];
        username = parts[2];
        password = parts.slice(3).join(':');
        hasCreds = true;
        style = 'colon';
      } else if (parts.length === 2) {
        host = parts[0];
        portStr = parts[1];
      } else {
        return null;
      }
    }
    if (!host || !/^\d+$/.test(portStr)) return null;
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { scheme, host, port, username, password, hasCreds, style };
  }

  function formatProxyString(parsed, { mask = false, dropCreds = false } = {}) {
    const host = parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host;
    const showCreds = parsed.hasCreds && !dropCreds;
    const user = mask && parsed.username ? '***' : parsed.username;
    const pass = mask && parsed.password ? '***' : parsed.password;
    if (parsed.style === 'colon') {
      return showCreds ? `${parsed.host}:${parsed.port}:${user}:${pass}` : `${parsed.host}:${parsed.port}`;
    }
    if (parsed.style === 'at') {
      if (!showCreds) return `${host}:${parsed.port}`;
      return pass || parsed.password ? `${user}:${pass}@${host}:${parsed.port}` : `${user}@${host}:${parsed.port}`;
    }
    const scheme = parsed.scheme || 'http';
    if (!showCreds) return `${scheme}://${host}:${parsed.port}`;
    const auth = pass || parsed.password ? `${encodeURIComponent(user)}:${encodeURIComponent(pass)}@` : `${encodeURIComponent(user)}@`;
    // Masked markers must stay literal "***", not percent-encoded.
    return `${scheme}://${auth.replace(/%2A/g, '*')}${host}:${parsed.port}`;
  }

  /** Mask credentials in a proxy string, keeping scheme/host/port visible. */
  function maskProxyString(value) {
    if (typeof value !== 'string' || value === '') return value;
    const parsed = parseProxyString(value);
    if (!parsed) {
      // Unparseable but credential-looking: never show it to non-viewers.
      return value.includes('@') || value.split(':').length > 2 ? '***' : value;
    }
    if (!parsed.hasCreds) return value;
    return formatProxyString(parsed, { mask: true });
  }

  /** True when a proxy string carries real (non-masked) credentials. */
  function proxyStringHasCredentials(value) {
    if (typeof value !== 'string' || value === '' || value === '***') return false;
    if (value.startsWith(SECRET_PREFIX)) return true; // encrypted credential blob
    const parsed = parseProxyString(value);
    if (!parsed) return value.includes('@') || value.split(':').length > 2;
    if (!parsed.hasCreds) return false;
    return (parsed.username !== '' && parsed.username !== '***') ||
      (parsed.password !== '' && parsed.password !== '***');
  }

  /**
   * Replace masked "***" credentials in an incoming proxy string with the
   * stored ones (keeping the incoming scheme/host/port, so a proxy.edit
   * holder without proxy.view can move the proxy without seeing secrets).
   * With no stored credentials the masked parts are dropped.
   */
  function unmaskProxyString(incoming, existingPlain) {
    if (typeof incoming !== 'string') return incoming;
    if (incoming === '***') return typeof existingPlain === 'string' ? existingPlain : '';
    const parsed = parseProxyString(incoming);
    if (!parsed || !parsed.hasCreds) return incoming;
    if (parsed.username !== '***' && parsed.password !== '***') return incoming;
    const existing = typeof existingPlain === 'string' ? parseProxyString(existingPlain) : null;
    if (!existing || !existing.hasCreds) return formatProxyString(parsed, { dropCreds: true });
    return formatProxyString({
      ...parsed,
      username: parsed.username === '***' ? existing.username : parsed.username,
      password: parsed.password === '***' ? existing.password : parsed.password,
    });
  }

  const SENSITIVE_QUERY_RE = /([?&](?:token|key|api[_-]?key|password|pass|secret|auth|access_token)=)[^&#]*/gi;

  /** Mask userinfo + sensitive query values in a dynamic-proxy URL. */
  function maskUrlCredentials(url) {
    if (typeof url !== 'string' || url === '') return url;
    return url
      .replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@]*@/i, '$1***:***@')
      .replace(SENSITIVE_QUERY_RE, '$1***');
  }

  function urlHasRealCredentials(url) {
    if (typeof url !== 'string' || url === '') return false;
    const userinfo = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/@]*)@/i.exec(url);
    if (userinfo && userinfo[1] !== '***:***' && userinfo[1] !== '***') return true;
    let m;
    const re = new RegExp(SENSITIVE_QUERY_RE.source, 'gi');
    while ((m = re.exec(url)) !== null) {
      if (!m[0].endsWith('=***')) return true;
    }
    return false;
  }

  /** Restore a masked dynamic-proxy URL from the stored one when it matches. */
  function unmaskUrl(incoming, existingPlain) {
    if (typeof incoming !== 'string' || !incoming.includes('***')) return incoming;
    if (typeof existingPlain !== 'string' || existingPlain === '') return incoming;
    if (maskUrlCredentials(existingPlain) === incoming) return existingPlain;
    // Same endpoint (ignoring userinfo/query): keep stored credentials.
    const endpoint = (u) => u.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@]*@/i, '$1').split('?')[0];
    if (endpoint(incoming) === endpoint(existingPlain)) return existingPlain;
    return incoming;
  }

  function dynamicContainers(metadata) {
    return ['dynamicProxy', 'dynamic'].filter((k) => metadata[k] !== undefined && metadata[k] !== null);
  }

  /** Copy of profile metadata with proxy credentials encrypted for storage. */
  function protectMetadata(metadata) {
    const copy = JSON.parse(JSON.stringify(metadata));
    if (typeof copy.proxy === 'string') {
      if (copy.proxy && !copy.proxy.startsWith(SECRET_PREFIX) && proxyStringHasCredentials(copy.proxy)) {
        copy.proxy = encryptSecret(copy.proxy);
      }
    } else if (copy.proxy && typeof copy.proxy === 'object' && !Array.isArray(copy.proxy)) {
      for (const key of Object.keys(copy.proxy)) {
        if (PROXY_SECRET_KEYS.test(key) && typeof copy.proxy[key] === 'string') {
          copy.proxy[key] = encryptSecret(copy.proxy[key]);
        }
      }
      delete copy.proxy.masked;
    }
    if (copy.ssh && typeof copy.ssh === 'object' && !Array.isArray(copy.ssh)) {
      for (const key of Object.keys(copy.ssh)) {
        if (SSH_SECRET_KEYS.test(key) && typeof copy.ssh[key] === 'string' &&
            copy.ssh[key] !== '' && copy.ssh[key] !== '***') {
          copy.ssh[key] = encryptSecret(copy.ssh[key]);
        }
      }
      delete copy.ssh.masked;
    }
    for (const key of dynamicContainers(copy)) {
      const dyn = copy[key];
      if (typeof dyn === 'string') {
        if (dyn && !dyn.startsWith(SECRET_PREFIX)) copy[key] = encryptSecret(dyn);
      } else if (dyn && typeof dyn === 'object' && !Array.isArray(dyn)) {
        if (typeof dyn.url === 'string' && dyn.url && !dyn.url.startsWith(SECRET_PREFIX)) {
          dyn.url = encryptSecret(dyn.url); // dynamic URLs often embed a token
        }
        delete dyn.masked;
      }
    }
    for (const key of Object.keys(copy)) {
      if (/^proxy(password|pass|secret|token)$/i.test(key) && typeof copy[key] === 'string') {
        copy[key] = encryptSecret(copy[key]);
      }
    }
    delete copy.proxyMasked;
    return copy;
  }

  /**
   * Copy of stored metadata prepared for a reader: proxy credentials
   * decrypted when canViewProxy, masked ("***") otherwise. The full
   * proxy string is only ever presented with proxy.view.
   */
  function presentMetadata(metadata, canViewProxy) {
    const copy = JSON.parse(JSON.stringify(metadata));
    const apply = (obj, key) => {
      const value = obj[key];
      if (typeof value !== 'string' || value === '') return;
      if (canViewProxy) {
        const plain = decryptSecret(value);
        if (plain === null) delete obj[key];
        else obj[key] = plain;
      } else {
        obj[key] = '***';
      }
    };
    if (typeof copy.proxy === 'string') {
      if (copy.proxy.startsWith(SECRET_PREFIX)) {
        const plain = decryptSecret(copy.proxy);
        copy.proxy = plain === null ? '' : canViewProxy ? plain : maskProxyString(plain);
      } else if (!canViewProxy) {
        copy.proxy = maskProxyString(copy.proxy); // legacy plaintext rows
      }
    } else if (copy.proxy && typeof copy.proxy === 'object' && !Array.isArray(copy.proxy)) {
      let maskedAny = false;
      for (const key of Object.keys(copy.proxy)) {
        if (PROXY_CREDENTIAL_KEYS.test(key)) {
          if (!canViewProxy && typeof copy.proxy[key] === 'string' && copy.proxy[key] !== '') maskedAny = true;
          apply(copy.proxy, key);
        }
      }
      if (maskedAny) copy.proxy.masked = true;
      else delete copy.proxy.masked;
    }
    if (copy.ssh && typeof copy.ssh === 'object' && !Array.isArray(copy.ssh)) {
      let maskedAny = false;
      for (const key of Object.keys(copy.ssh)) {
        if (SSH_SECRET_KEYS.test(key)) {
          if (!canViewProxy && typeof copy.ssh[key] === 'string' && copy.ssh[key] !== '') maskedAny = true;
          apply(copy.ssh, key);
        }
      }
      if (maskedAny) copy.ssh.masked = true;
      else delete copy.ssh.masked;
    }
    for (const key of dynamicContainers(copy)) {
      const dyn = copy[key];
      if (typeof dyn === 'string') {
        const plain = dyn.startsWith(SECRET_PREFIX) ? decryptSecret(dyn) : dyn;
        copy[key] = plain === null ? '' : canViewProxy ? plain : maskUrlCredentials(plain);
      } else if (dyn && typeof dyn === 'object' && !Array.isArray(dyn) && typeof dyn.url === 'string' && dyn.url) {
        const plain = dyn.url.startsWith(SECRET_PREFIX) ? decryptSecret(dyn.url) : dyn.url;
        if (plain === null) delete dyn.url;
        else if (canViewProxy) { dyn.url = plain; delete dyn.masked; }
        else {
          dyn.url = maskUrlCredentials(plain);
          if (dyn.url !== plain) dyn.masked = true;
          else delete dyn.masked;
        }
      }
    }
    for (const key of Object.keys(copy)) {
      if (/^proxy(username|user|password|pass|secret|token)$/i.test(key)) apply(copy, key);
    }
    delete copy.proxyMasked;
    return copy;
  }

  /** True when the metadata carries actual proxy credentials. */
  function hasProxyCredentials(metadata) {
    if (!metadata || typeof metadata !== 'object') return false;
    const proxy = metadata.proxy;
    if (typeof proxy === 'string' && proxyStringHasCredentials(proxy)) return true;
    if (proxy && typeof proxy === 'object' && !Array.isArray(proxy)) {
      for (const key of Object.keys(proxy)) {
        if (PROXY_CREDENTIAL_KEYS.test(key) && typeof proxy[key] === 'string' && proxy[key] !== '' && proxy[key] !== '***') {
          return true;
        }
      }
    }
    if (metadata.ssh && typeof metadata.ssh === 'object' && !Array.isArray(metadata.ssh)) {
      for (const key of Object.keys(metadata.ssh)) {
        if (SSH_SECRET_KEYS.test(key) && typeof metadata.ssh[key] === 'string' &&
            metadata.ssh[key] !== '' && metadata.ssh[key] !== '***') {
          return true;
        }
      }
    }
    for (const key of dynamicContainers(metadata)) {
      const dyn = metadata[key];
      const url = typeof dyn === 'string' ? dyn : dyn && typeof dyn === 'object' ? dyn.url : null;
      // A dynamic-proxy endpoint URL is itself a credential (token-bearing);
      // a fully masked round-trip of one is not.
      if (typeof url === 'string' && url !== '' && url !== '***' &&
          (urlHasRealCredentials(url) || !url.includes('***'))) {
        return true;
      }
    }
    return Object.keys(metadata).some(
      (key) =>
        /^proxy(username|user|password|pass|secret|token)$/i.test(key) &&
        typeof metadata[key] === 'string' &&
        metadata[key] !== '' &&
        metadata[key] !== '***'
    );
  }

  /**
   * Replace masked "***" credentials in `copy` (string proxy, object
   * proxy, ssh, dynamic) with the stored values from `existingPlain`
   * (already decrypted via presentMetadata(..., true)), or drop them
   * when there is nothing stored. Mutates and returns copy.
   */
  function unmaskCredentials(copy, existingPlain) {
    const existing = existingPlain || {};
    if (typeof copy.proxy === 'string') {
      copy.proxy = unmaskProxyString(copy.proxy, typeof existing.proxy === 'string' ? existing.proxy : null);
    } else if (copy.proxy && typeof copy.proxy === 'object' && !Array.isArray(copy.proxy)) {
      delete copy.proxy.masked;
      for (const key of Object.keys(copy.proxy)) {
        if (copy.proxy[key] === '***') {
          if (existing.proxy && typeof existing.proxy === 'object' && existing.proxy[key] !== undefined) {
            copy.proxy[key] = existing.proxy[key];
          } else {
            delete copy.proxy[key];
          }
        }
      }
    }
    if (copy.ssh && typeof copy.ssh === 'object' && !Array.isArray(copy.ssh)) {
      delete copy.ssh.masked;
      for (const key of Object.keys(copy.ssh)) {
        if (copy.ssh[key] === '***') {
          if (existing.ssh && typeof existing.ssh === 'object' && existing.ssh[key] !== undefined) {
            copy.ssh[key] = existing.ssh[key];
          } else {
            delete copy.ssh[key];
          }
        }
      }
    }
    for (const key of dynamicContainers(copy)) {
      const dyn = copy[key];
      const existingDyn = existing[key];
      const existingUrl = typeof existingDyn === 'string' ? existingDyn
        : existingDyn && typeof existingDyn === 'object' ? existingDyn.url : null;
      if (typeof dyn === 'string') {
        copy[key] = unmaskUrl(dyn, existingUrl);
      } else if (dyn && typeof dyn === 'object' && !Array.isArray(dyn)) {
        delete dyn.masked;
        if (typeof dyn.url === 'string') dyn.url = unmaskUrl(dyn.url, existingUrl);
      }
    }
    for (const key of Object.keys(copy)) {
      if (copy[key] === '***' && /^proxy/i.test(key)) {
        if (existing[key] !== undefined) copy[key] = existing[key];
        else delete copy[key];
      }
    }
    delete copy.proxyMasked;
    return copy;
  }

  /**
   * The proxy portion of a profile, normalized for change detection:
   * decrypted (when stored), with masked "***" credentials replaced by the
   * existing values so a member without proxy.view who round-trips the
   * masked payload does not count as "changing the proxy" and never
   * overwrites the real credentials.
   */
  function normalizedProxy(metadata, existingMetadata) {
    const pick = (m) => {
      if (!m || typeof m !== 'object') return null;
      const out = {};
      if (m.proxy !== undefined) out.proxy = m.proxy;
      if (m.ssh !== undefined) out.ssh = m.ssh;
      if (m.dynamicProxy !== undefined) out.dynamicProxy = m.dynamicProxy;
      if (m.dynamic !== undefined) out.dynamic = m.dynamic;
      for (const key of Object.keys(m)) {
        if ((/^proxy[A-Z]/.test(key) && key !== 'proxyMasked') || key === 'proxyId') out[key] = m[key];
      }
      return Object.keys(out).length ? out : null;
    };
    const incoming = pick(presentMetadata(metadata || {}, true));
    if (!incoming) return null;
    const existing = existingMetadata ? pick(presentMetadata(existingMetadata, true)) : null;
    return unmaskCredentials(incoming, existing);
  }

  function proxyChanged(incomingMetadata, existingMetadata) {
    return (
      stableStringify(normalizedProxy(incomingMetadata, existingMetadata)) !==
      stableStringify(normalizedProxy(existingMetadata, null))
    );
  }

  function fingerprintChanged(incomingMetadata, existingMetadata) {
    return (
      stableStringify(incomingMetadata ? incomingMetadata.fingerprint ?? null : null) !==
      stableStringify(existingMetadata ? existingMetadata.fingerprint ?? null : null)
    );
  }

  /**
   * Merge a client-sent profile over the stored one for credential safety:
   * masked "***" proxy credentials are replaced with the stored values
   * (decrypted form; protectMetadata re-encrypts before storage), so a
   * masked round-trip never destroys the stored credentials.
   */
  function restoreMaskedCredentials(incoming, existingMetadata) {
    const copy = JSON.parse(JSON.stringify(incoming));
    const existing = existingMetadata ? presentMetadata(existingMetadata, true) : null;
    return unmaskCredentials(copy, existing);
  }

  // ---- Profiles --------------------------------------------------------------
  function getProfileRow(id) {
    return db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) || null;
  }

  function assignedUserIds(profileId) {
    return db
      .prepare('SELECT user_id FROM profile_assignments WHERE profile_id = ?')
      .all(profileId)
      .map((r) => r.user_id);
  }

  function isAssigned(ctx, profileRow) {
    return db
      .prepare('SELECT 1 AS x FROM profile_assignments WHERE profile_id = ? AND user_id = ?')
      .get(profileRow.id, ctx.user.id)
      ? true
      : false;
  }

  /**
   * A profile is visible to: the server admin, every member of the team
   * that owns it (leader + members — members see ALL of the leader's
   * profiles), and legacy cross-team assignees. Everyone else gets 404 so
   * existence is not leaked; there is no public profile data.
   */
  function canSeeProfile(ctx, row) {
    if (!row) return false;
    if (ctx.isAdmin) return true;
    if (row.owner_id && row.owner_id === ctx.leaderId) return true;
    return isAssigned(ctx, row);
  }

  /**
   * Permission check scoped to a profile: team permissions apply only to
   * profiles owned by the caller's own team; a cross-team assignee holds
   * only ASSIGNED_PERMISSIONS on that profile. (Being leader of your own
   * team grants nothing over another team's profile.)
   */
  function profilePerm(ctx, row, permission) {
    if (ctx.isAdmin) return true;
    if (row && row.owner_id && row.owner_id === ctx.leaderId) return ctx.has(permission);
    if (row && isAssigned(ctx, row)) return ASSIGNED_PERMISSIONS.includes(permission);
    return false;
  }

  function activeLock(profileId) {
    const lock = db.prepare('SELECT * FROM profile_locks WHERE profile_id = ?').get(profileId);
    if (!lock) return null;
    if (lock.expires_at <= Date.now()) return null; // expired; cleaned up on next lock
    return lock;
  }

  function serializeProfile(ctx, row) {
    const stored = parseJson(row.metadata, {});
    const canViewProxy = profilePerm(ctx, row, 'proxy.view');
    const metadata = presentMetadata(stored, canViewProxy);
    const leader = row.owner_id ? getUserRow(row.owner_id) : null;
    const lock = activeLock(row.id);
    const blob = db
      .prepare('SELECT size, sha256, updated_at, updated_by FROM blobs WHERE profile_id = ?')
      .get(row.id);
    return {
      ...metadata,
      id: row.id,
      // Profiles belong to the team; ownerId is kept as a v1 alias.
      leaderId: row.owner_id,
      ownerId: row.owner_id,
      ownerUsername: leader ? leader.username : null,
      leaderUsername: leader ? leader.username : null,
      createdBy: row.created_by || null,
      assignedUserIds: assignedUserIds(row.id),
      deletedAt: row.deleted_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
      lockedBy: lock ? lock.username : null,
      lockSince: lock ? lock.acquired_at : null,
      hasBlob: Boolean(blob),
      blobSize: blob ? blob.size : null,
      blobSha256: blob ? blob.sha256 : null,
      blobUpdatedAt: blob ? blob.updated_at : null,
    };
  }

  function blobPath(profileId) {
    // profileId is regex-validated, so this cannot escape blobsDir.
    return path.join(blobsDir, `${profileId}.enc`);
  }

  function validateProfileInput(profile) {
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
      return 'body must be { profile: { id, name, ... } }';
    }
    if (typeof profile.id !== 'string' || !PROFILE_ID_RE.test(profile.id)) {
      return 'profile.id must be 1-128 chars of letters, digits, dot, dash or underscore';
    }
    if (typeof profile.name !== 'string' || !profile.name.trim() || profile.name.length > 200) {
      return 'profile.name is required (max 200 chars)';
    }
    return null;
  }

  /** Insert a brand-new profile into the caller's team. Caller checked perms. */
  function insertProfile(ctx, profile, req, action = 'profile.create', details = null) {
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO profiles (id, owner_id, created_by, metadata, deleted_at, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)'
    ).run(
      profile.id,
      ctx.leaderId,
      ctx.user.id,
      JSON.stringify(protectMetadata(profile)),
      now,
      now,
      ctx.user.username
    );
    log(ctx, req, action, { targetType: 'profile', targetId: profile.id, details });
    return getProfileRow(profile.id);
  }

  function updateProfileRow(ctx, row, profile, req) {
    const existing = parseJson(row.metadata, {});
    const restored = restoreMaskedCredentials(profile, existing);
    db.prepare('UPDATE profiles SET metadata = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
      JSON.stringify(protectMetadata(restored)),
      new Date().toISOString(),
      ctx.user.username,
      row.id
    );
    log(ctx, req, 'profile.update', { targetType: 'profile', targetId: row.id });
    return getProfileRow(row.id);
  }

  /**
   * Shared create/update gate logic. Returns an error descriptor
   * {status, error, message, extra} or null when the write may proceed.
   *  - new profile: profile.create (+ proxy.edit if it carries credentials)
   *  - existing visible profile: profile.edit, plus proxy.edit when the
   *    proxy portion changes, plus fingerprint.edit when the fingerprint
   *    portion changes. Round-tripping the masked proxy is not a change.
   */
  function profileWriteGate(ctx, existingRow, profile) {
    if (!existingRow) {
      if (!ctx.has('profile.create')) {
        return { status: 403, error: 'forbidden', message: 'missing permission: profile.create', extra: { requiredPermission: 'profile.create' } };
      }
      if (hasProxyCredentials(profile) && !ctx.has('proxy.edit')) {
        return { status: 403, error: 'forbidden', message: 'missing permission: proxy.edit', extra: { requiredPermission: 'proxy.edit' } };
      }
      return null;
    }
    if (!profilePerm(ctx, existingRow, 'profile.edit')) {
      return { status: 403, error: 'forbidden', message: 'missing permission: profile.edit', extra: { requiredPermission: 'profile.edit' } };
    }
    const existing = parseJson(existingRow.metadata, {});
    if (proxyChanged(profile, existing) && !profilePerm(ctx, existingRow, 'proxy.edit')) {
      return { status: 403, error: 'forbidden', message: 'missing permission: proxy.edit', extra: { requiredPermission: 'proxy.edit' } };
    }
    if (fingerprintChanged(profile, existing) && !profilePerm(ctx, existingRow, 'fingerprint.edit')) {
      return { status: 403, error: 'forbidden', message: 'missing permission: fingerprint.edit', extra: { requiredPermission: 'fingerprint.edit' } };
    }
    return null;
  }

  function gateError(req, res, gate) {
    return sendError(req, res, gate.status, gate.error, gate.message, gate.extra || {});
  }

  // ---- Auth handlers ---------------------------------------------------------
  // Test hook only: a fixed verification code for the automated test
  // suite (ANTIDETECT_TEST_CODE=123456). Never set in production — without
  // it codes are random 6-digit values.
  function makeVerificationCode() {
    const t = process.env.ANTIDETECT_TEST_CODE;
    if (t && /^\d{6}$/.test(t)) return t;
    return String(Math.floor(100000 + Math.random() * 900000));
  }
  async function handleRegister(req, res) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!USERNAME_RE.test(username)) {
      return sendError(req, res, 400, 'invalid_request', 'username must be 3-64 chars of letters, digits, dot, dash or underscore');
    }
    if (!EMAIL_RE.test(email) || email.length > 254) {
      return sendError(req, res, 400, 'invalid_request', 'a valid email is required');
    }
    if (password.length < 8) {
      return sendError(req, res, 400, 'invalid_request', 'password must be at least 8 characters');
    }
    const ip = clientIp(req);
    if (registerLimiter.limited(ip)) {
      return sendError(req, res, 429, 'rate_limited', 'too many registrations from this address, try again later');
    }
    registerLimiter.record(ip);
    if (db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(username)) {
      return sendError(req, res, 409, 'username_taken', 'that username already exists');
    }
    if (db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(email)) {
      return sendError(req, res, 409, 'email_taken', 'that email is already registered');
    }
    // Email-code registration (user, 2026-12-11): the account is created
    // only after the emailed code is verified (handleVerify below).
    const code = makeVerificationCode();
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    db.prepare(
      `INSERT INTO pending_registrations (email, email_display, username, password_hash, code_hash, expires_at, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?) ON CONFLICT(email) DO UPDATE SET
       email_display = excluded.email_display, username = excluded.username, password_hash = excluded.password_hash,
       code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`
    ).run(email.toLowerCase(), email, username, hashPassword(password), codeHash, expiresAt, new Date().toISOString());
    const sent = await sendVerificationCode(email, code);
    if (!sent.sent) console.log(`[antidetect] verification code for ${email}: ${code} (email not sent: ${sent.reason} — configure ANTIDETECT_SMTP_* to send from antidetect@example.com)`);
    return sendJson(req, res, 201, { ok: true, codeSent: true, emailSent: sent.sent, email });
  }

  /** POST /api/auth/request-code { email } — resend the verification code. */
  async function handleRequestCode(req, res) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL_RE.test(email)) return sendError(req, res, 400, 'invalid_request', 'a valid email is required');
    const ip = clientIp(req);
    if (registerLimiter.limited(ip)) return sendError(req, res, 429, 'rate_limited', 'too many code requests, try again later');
    registerLimiter.record(ip);
    const pending = db.prepare('SELECT * FROM pending_registrations WHERE email = ?').get(email);
    if (!pending) return sendError(req, res, 404, 'not_found', 'no pending registration for this email — register first');
    const code = makeVerificationCode();
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    db.prepare('UPDATE pending_registrations SET code_hash = ?, expires_at = ?, attempts = 0 WHERE email = ?').run(codeHash, expiresAt, email);
    const sent = await sendVerificationCode(email, code);
    if (!sent.sent) console.log(`[antidetect] verification code for ${email}: ${code} (email not sent: ${sent.reason})`);
    return sendJson(req, res, 200, { ok: true, codeSent: true, emailSent: sent.sent });
  }

  /** POST /api/auth/verify { email, code } — verify code, create account, log in. */
  async function handleVerify(req, res) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) {
      return sendError(req, res, 400, 'invalid_request', 'a valid email and 6-digit code are required');
    }
    const pending = db.prepare('SELECT * FROM pending_registrations WHERE email = ?').get(email);
    if (!pending) return sendError(req, res, 404, 'not_found', 'no pending registration for this email — register first');
    if (new Date(pending.expires_at).getTime() <= Date.now()) {
      db.prepare('DELETE FROM pending_registrations WHERE email = ?').run(email);
      return sendError(req, res, 410, 'code_expired', 'the code expired — request a new one');
    }
    if (Number(pending.attempts) >= 5) {
      db.prepare('DELETE FROM pending_registrations WHERE email = ?').run(email);
      return sendError(req, res, 429, 'too_many_attempts', 'too many wrong codes — register again');
    }
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    if (codeHash !== pending.code_hash) {
      db.prepare('UPDATE pending_registrations SET attempts = attempts + 1 WHERE email = ?').run(email);
      return sendError(req, res, 400, 'invalid_code', 'wrong verification code');
    }
    if (db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(pending.username)) {
      db.prepare('DELETE FROM pending_registrations WHERE email = ?').run(email);
      return sendError(req, res, 409, 'username_taken', 'that username already exists');
    }
    if (db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(email)) {
      db.prepare('DELETE FROM pending_registrations WHERE email = ?').run(email);
      return sendError(req, res, 409, 'email_taken', 'that email is already registered');
    }
    const id = crypto.randomUUID();
    const displayEmail = pending.email_display || email;
    db.prepare(
      'INSERT INTO users (id, username, email, password_hash, role, leader_id, permissions, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)'
    ).run(id, pending.username, displayEmail, pending.password_hash, 'member', '[]', new Date().toISOString());
    db.prepare('DELETE FROM pending_registrations WHERE email = ?').run(email);
    const userRow = getUserRow(id);
    const ctx = teamContext(userRow); // a fresh account leads its own team
    log(ctx, req, 'auth.register', { targetType: 'user', targetId: id, details: { username: pending.username, email: displayEmail } });
    return sendJson(req, res, 201, {
      token: issueToken(userRow),
      user: publicUser(userRow),
      team: teamSummary(ctx),
    });
  }

  async function handleLogin(req, res) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    // Accept username or email, in either field.
    const identifier =
      (typeof body.username === 'string' && body.username.trim()) ||
      (typeof body.email === 'string' && body.email.trim()) ||
      '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!identifier || !password) {
      return sendError(req, res, 400, 'invalid_request', 'username (or email) and password are required');
    }
    const ip = clientIp(req);
    const rateKey = `${ip}|${identifier.toLowerCase()}`;
    if (loginLimiter.limited(rateKey)) {
      audit(db, { username: identifier, action: 'login.rate_limited', ip });
      return sendError(req, res, 429, 'rate_limited', 'too many failed login attempts, try again later');
    }
    const user = db
      .prepare('SELECT * FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)')
      .get(identifier, identifier);
    // Verify against a dummy hash for unknown users to keep timing uniform.
    const ok = user
      ? verifyPassword(password, user.password_hash)
      : (verifyPassword(password, DUMMY_HASH), false);
    if (!ok) {
      loginLimiter.record(rateKey);
      audit(db, {
        teamId: user ? user.leader_id || user.id : null,
        userId: user ? user.id : null,
        username: identifier,
        action: 'login.failure',
        ip,
      });
      return sendError(req, res, 401, 'invalid_credentials', 'username or password is incorrect');
    }
    loginLimiter.clear(rateKey);
    const ctx = teamContext(user);
    log(ctx, req, 'login.success', { targetType: 'user', targetId: user.id });
    return sendJson(req, res, 200, {
      token: issueToken(user),
      user: publicUser(user),
      team: teamSummary(ctx),
    });
  }

  // ---- Team handlers ---------------------------------------------------------
  function teamRoster(ctx) {
    const leader = getUserRow(ctx.leaderId);
    const members = db
      .prepare('SELECT * FROM users WHERE leader_id = ? ORDER BY joined_at, created_at')
      .all(ctx.leaderId);
    const roster = [];
    if (leader) {
      roster.push({
        id: leader.id,
        userId: leader.id,
        username: leader.username,
        email: leader.email || null,
        role: 'leader',
        permissions: [...PERMISSIONS],
        joinedAt: leader.created_at,
      });
    }
    for (const m of members) {
      roster.push({
        id: m.id,
        userId: m.id,
        username: m.username,
        email: m.email || null,
        role: 'member',
        permissions: storedPermissions(m),
        joinedAt: m.joined_at || null,
      });
    }
    return roster;
  }

  function handleGetTeam(req, res, ctx) {
    return sendJson(req, res, 200, {
      team: teamSummary(ctx),
      members: teamRoster(ctx),
      allPermissions: [...PERMISSIONS],
    });
  }

  /** Remove a member's locks/assignments on this team's profiles. */
  function detachFromTeam(leaderId, userId) {
    db.prepare(
      `DELETE FROM profile_locks WHERE user_id = ? AND profile_id IN
         (SELECT id FROM profiles WHERE owner_id = ?)`
    ).run(userId, leaderId);
    db.prepare(
      `DELETE FROM profile_assignments WHERE user_id = ? AND profile_id IN
         (SELECT id FROM profiles WHERE owner_id = ?)`
    ).run(userId, leaderId);
  }

  async function handleAddMember(req, res, ctx) {
    if (!ctx.has('team.manage')) return forbidden(req, res, 'team.manage');
    const body = await readJsonBody(req, config.maxBodyBytes);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!username && !email) {
      return sendError(req, res, 400, 'invalid_request', 'username or email of a registered user is required');
    }
    let permissions = [];
    if (body.permissions !== undefined) {
      const invalid = validatePermissionsInput(body.permissions);
      if (invalid) return sendError(req, res, 400, 'invalid_request', invalid);
      permissions = [...new Set(body.permissions)];
      if (!ctx.isLeader && permissions.includes('team.manage')) {
        return sendError(req, res, 403, 'forbidden', 'only the team leader can grant team.manage');
      }
    }
    const target = username
      ? db.prepare('SELECT * FROM users WHERE lower(username) = lower(?)').get(username)
      : db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(email);
    if (!target) {
      return sendError(req, res, 404, 'user_not_found', 'no registered user with that username/email');
    }
    if (target.id === ctx.user.id) {
      return sendError(req, res, 400, 'invalid_request', 'you cannot add yourself to your own team');
    }
    if (target.role === 'admin') {
      return sendError(req, res, 409, 'cannot_add_admin', 'the server admin cannot be added as a team member');
    }
    if (target.leader_id === ctx.leaderId) {
      return sendError(req, res, 409, 'already_member', 'that user is already a member of this team');
    }
    if (target.leader_id) {
      // A user belongs to at most one team as a member. They must leave
      // their current team (or be removed from it) before joining another.
      return sendError(req, res, 409, 'already_in_team', 'that user already belongs to another team; they must leave it first');
    }
    const ownMembers = db.prepare('SELECT COUNT(*) AS c FROM users WHERE leader_id = ?').get(target.id).c;
    if (ownMembers > 0) {
      // A leader with members of their own cannot be absorbed into another
      // team (their members would be orphaned). They must remove their
      // members first.
      return sendError(req, res, 409, 'has_own_team', 'that user leads a team with members; they must remove their members first');
    }
    // The target's own profiles/proxies/extensions stay under their own
    // leader id: invisible while they are a member here, visible again if
    // they leave. Nothing is moved or shared implicitly.
    const now = new Date().toISOString();
    db.prepare('UPDATE users SET leader_id = ?, permissions = ?, joined_at = ? WHERE id = ?').run(
      ctx.leaderId,
      JSON.stringify(permissions),
      now,
      target.id
    );
    log(ctx, req, 'team.member_add', {
      targetType: 'user',
      targetId: target.id,
      details: { username: target.username, permissions },
    });
    const updated = getUserRow(target.id);
    return sendJson(req, res, 201, {
      member: {
        id: updated.id,
        userId: updated.id,
        username: updated.username,
        email: updated.email || null,
        role: 'member',
        permissions: storedPermissions(updated),
        joinedAt: updated.joined_at,
      },
    });
  }

  async function handlePatchMember(req, res, ctx, targetId) {
    if (!ctx.has('team.manage')) return forbidden(req, res, 'team.manage');
    const body = await readJsonBody(req, config.maxBodyBytes);
    const invalid = validatePermissionsInput(body.permissions);
    if (invalid) return sendError(req, res, 400, 'invalid_request', invalid);
    const permissions = [...new Set(body.permissions)];
    if (targetId === ctx.leaderId) {
      return sendError(req, res, 400, 'invalid_request', 'the team leader implicitly has all permissions and cannot be edited');
    }
    const target = getUserRow(targetId);
    if (!target || target.leader_id !== ctx.leaderId) {
      return sendError(req, res, 404, 'not_found', 'that user is not a member of this team');
    }
    if (!ctx.isLeader) {
      if (targetId === ctx.user.id) {
        return sendError(req, res, 403, 'forbidden', 'only the team leader can change your own permissions');
      }
      const before = storedPermissions(target);
      if (permissions.includes('team.manage') !== before.includes('team.manage')) {
        return sendError(req, res, 403, 'forbidden', 'only the team leader can grant or revoke team.manage');
      }
    }
    db.prepare('UPDATE users SET permissions = ? WHERE id = ?').run(JSON.stringify(permissions), targetId);
    log(ctx, req, 'team.permissions_update', {
      targetType: 'user',
      targetId,
      details: { username: target.username, permissions },
    });
    return sendJson(req, res, 200, {
      member: {
        id: target.id,
        userId: target.id,
        username: target.username,
        email: target.email || null,
        role: 'member',
        permissions,
        joinedAt: target.joined_at || null,
      },
    });
  }

  function handleRemoveMember(req, res, ctx, targetId) {
    if (!ctx.has('team.manage')) return forbidden(req, res, 'team.manage');
    if (targetId === ctx.leaderId) {
      return sendError(req, res, 400, 'invalid_request', 'the team leader cannot be removed');
    }
    if (targetId === ctx.user.id) {
      return sendError(req, res, 400, 'invalid_request', 'use POST /api/team/leave to leave the team yourself');
    }
    const target = getUserRow(targetId);
    if (!target || target.leader_id !== ctx.leaderId) {
      return sendError(req, res, 404, 'not_found', 'that user is not a member of this team');
    }
    detachFromTeam(ctx.leaderId, targetId);
    db.prepare("UPDATE users SET leader_id = NULL, permissions = '[]', joined_at = NULL WHERE id = ?").run(targetId);
    log(ctx, req, 'team.member_remove', {
      targetType: 'user',
      targetId,
      details: { username: target.username },
    });
    return sendJson(req, res, 200, { ok: true });
  }

  function handleLeaveTeam(req, res, ctx) {
    if (ctx.isLeader) {
      return sendError(req, res, 400, 'invalid_request', 'you lead your own team; there is no team to leave');
    }
    const formerLeaderId = ctx.leaderId;
    detachFromTeam(formerLeaderId, ctx.user.id);
    db.prepare("UPDATE users SET leader_id = NULL, permissions = '[]', joined_at = NULL WHERE id = ?").run(ctx.user.id);
    // Log into the former team's log so the leader can see the departure.
    log(ctx, req, 'team.leave', { targetType: 'user', targetId: ctx.user.id, teamId: formerLeaderId });
    const fresh = teamContext(getUserRow(ctx.user.id));
    return sendJson(req, res, 200, { ok: true, team: teamSummary(fresh) });
  }

  // ---- Profile handlers --------------------------------------------------------
  function handleListProfiles(req, res, ctx, url) {
    const deletedParam = url.searchParams.get('deleted');
    let rows;
    if (ctx.isAdmin) {
      rows = db.prepare('SELECT * FROM profiles ORDER BY updated_at DESC').all();
    } else {
      rows = db
        .prepare(
          `SELECT DISTINCT p.* FROM profiles p
           LEFT JOIN profile_assignments a ON a.profile_id = p.id
           WHERE p.owner_id = ? OR a.user_id = ?
           ORDER BY p.updated_at DESC`
        )
        .all(ctx.leaderId, ctx.user.id);
    }
    if (deletedParam === '1' || deletedParam === 'true') {
      rows = rows.filter((r) => r.deleted_at);
    } else if (deletedParam !== 'all') {
      rows = rows.filter((r) => !r.deleted_at);
    }
    const group = url.searchParams.get('group');
    const search = (url.searchParams.get('search') || '').toLowerCase();
    let profiles = rows.map((r) => serializeProfile(ctx, r));
    if (group) profiles = profiles.filter((p) => p.group === group || p.groupId === group);
    if (search) {
      profiles = profiles.filter(
        (p) =>
          String(p.name || '').toLowerCase().includes(search) ||
          (Array.isArray(p.tags) && p.tags.some((t) => String(t).toLowerCase().includes(search)))
      );
    }
    return sendJson(req, res, 200, { profiles });
  }

  async function handleUpsertProfile(req, res, ctx, pathId, { partial = false } = {}) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    let profile = body.profile;
    if (partial) {
      // PATCH: merge the partial profile over the stored one.
      const row = getProfileRow(pathId);
      if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
      if (row.deleted_at) return sendError(req, res, 409, 'profile_deleted', 'profile is in the recycle bin; restore it first');
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        return sendError(req, res, 400, 'invalid_request', 'body must be { profile: { ...fields to change } }');
      }
      profile = { ...presentMetadata(parseJson(row.metadata, {}), true), ...profile, id: pathId };
    }
    const invalid = validateProfileInput(profile);
    if (invalid) return sendError(req, res, 400, 'invalid_request', invalid);
    if (pathId && profile.id !== pathId) {
      return sendError(req, res, 400, 'invalid_request', 'profile.id must match the id in the URL');
    }
    const existing = getProfileRow(profile.id);
    if (existing && !canSeeProfile(ctx, existing)) {
      // Do not leak that an invisible profile exists. Profile ids must be
      // globally unique (use UUIDs); pick a different id.
      return sendError(req, res, 404, 'not_found', 'profile not found');
    }
    if (existing && existing.deleted_at) {
      return sendError(req, res, 409, 'profile_deleted', 'profile is in the recycle bin; restore it first');
    }
    const gate = profileWriteGate(ctx, existing, profile);
    if (gate) return gateError(req, res, gate);
    if (existing) {
      const row = updateProfileRow(ctx, existing, profile, req);
      return sendJson(req, res, 200, { profile: serializeProfile(ctx, row) });
    }
    const row = insertProfile(ctx, profile, req);
    return sendJson(req, res, 201, { profile: serializeProfile(ctx, row) });
  }

  function handleDeleteProfile(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.delete')) return forbidden(req, res, 'profile.delete');
    if (row.deleted_at) {
      return sendJson(req, res, 200, { ok: true, deletedAt: row.deleted_at }); // idempotent
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE profiles SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
      now, now, ctx.user.username, profileId
    );
    db.prepare('DELETE FROM profile_locks WHERE profile_id = ?').run(profileId);
    log(ctx, req, 'profile.delete', {
      targetType: 'profile', targetId: profileId, details: { soft: true },
    });
    return sendJson(req, res, 200, { ok: true, deletedAt: now });
  }

  function handleRestoreProfile(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.delete')) return forbidden(req, res, 'profile.delete');
    if (!row.deleted_at) return sendError(req, res, 409, 'not_deleted', 'profile is not in the recycle bin');
    db.prepare('UPDATE profiles SET deleted_at = NULL, updated_at = ?, updated_by = ? WHERE id = ?').run(
      new Date().toISOString(), ctx.user.username, profileId
    );
    log(ctx, req, 'profile.restore', { targetType: 'profile', targetId: profileId });
    return sendJson(req, res, 200, { ok: true, profile: serializeProfile(ctx, getProfileRow(profileId)) });
  }

  function handlePermanentDeleteProfile(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.delete')) return forbidden(req, res, 'profile.delete');
    if (!row.deleted_at) {
      return sendError(req, res, 409, 'not_deleted', 'soft-delete the profile first (DELETE /api/profiles/:id), then delete permanently');
    }
    db.prepare('DELETE FROM profiles WHERE id = ?').run(profileId); // cascades assignments/locks/blob row
    try { fs.unlinkSync(blobPath(profileId)); } catch { /* no blob file is fine */ }
    log(ctx, req, 'profile.delete_permanent', { targetType: 'profile', targetId: profileId });
    return sendJson(req, res, 200, { ok: true });
  }

  /** Copy a profile's encrypted blob file + row onto a new profile id. */
  function copyBlob(sourceId, targetId, username) {
    const blob = db.prepare('SELECT * FROM blobs WHERE profile_id = ?').get(sourceId);
    if (!blob || !fs.existsSync(blobPath(sourceId))) return false;
    fs.copyFileSync(blobPath(sourceId), blobPath(targetId));
    try { fs.chmodSync(blobPath(targetId), 0o600); } catch { /* best effort */ }
    db.prepare(
      `INSERT INTO blobs (profile_id, size, encrypted_size, sha256, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(profile_id) DO UPDATE SET size = excluded.size,
         encrypted_size = excluded.encrypted_size, sha256 = excluded.sha256,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    ).run(targetId, blob.size, blob.encrypted_size, blob.sha256, new Date().toISOString(), username);
    return true;
  }

  async function handleCloneProfile(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.clone')) return forbidden(req, res, 'profile.clone');
    if (row.deleted_at) return sendError(req, res, 409, 'profile_deleted', 'profile is in the recycle bin; restore it first');
    const body = await readJsonBody(req, config.maxBodyBytes);
    const newId = typeof body.id === 'string' && body.id ? body.id : crypto.randomUUID();
    if (!PROFILE_ID_RE.test(newId)) {
      return sendError(req, res, 400, 'invalid_request', 'id must be 1-128 chars of letters, digits, dot, dash or underscore');
    }
    if (getProfileRow(newId)) return sendError(req, res, 409, 'id_taken', 'a profile with that id already exists');
    const source = presentMetadata(parseJson(row.metadata, {}), true);
    const profile = {
      ...source,
      id: newId,
      name:
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 200)
          : `${source.name || 'Profile'} copy`.slice(0, 200),
    };
    const created = insertProfile(ctx, profile, req, 'profile.clone', { sourceProfileId: profileId });
    copyBlob(profileId, newId, ctx.user.username);
    return sendJson(req, res, 201, { profile: serializeProfile(ctx, created) });
  }

  async function handleBulkProfiles(req, res, ctx) {
    if (!ctx.has('profile.bulk')) return forbidden(req, res, 'profile.bulk');
    const body = await readJsonBody(req, config.maxBodyBytes);
    if (!Array.isArray(body.profiles) || body.profiles.length === 0 || body.profiles.length > 500) {
      return sendError(req, res, 400, 'invalid_request', 'body must be { profiles: [ ... ] } with 1-500 profiles');
    }
    // Validate everything (shape, visibility, per-item create/edit gates)
    // before writing anything, so a bulk call never half-applies.
    const plan = [];
    const seen = new Set();
    for (const profile of body.profiles) {
      const invalid = validateProfileInput(profile);
      if (invalid) return sendError(req, res, 400, 'invalid_request', invalid);
      if (seen.has(profile.id)) {
        return sendError(req, res, 400, 'invalid_request', `duplicate profile id in bulk request: ${profile.id}`);
      }
      seen.add(profile.id);
      const existing = getProfileRow(profile.id);
      if (existing && !canSeeProfile(ctx, existing)) {
        return sendError(req, res, 404, 'not_found', 'profile not found');
      }
      if (existing && existing.deleted_at) {
        return sendError(req, res, 409, 'profile_deleted', `profile ${profile.id} is in the recycle bin; restore it first`);
      }
      const gate = profileWriteGate(ctx, existing, profile);
      if (gate) return gateError(req, res, gate);
      plan.push({ profile, existing });
    }
    let created = 0;
    let updated = 0;
    const out = [];
    db.exec('BEGIN');
    try {
      for (const { profile, existing } of plan) {
        if (existing) {
          out.push(serializeProfile(ctx, updateProfileRow(ctx, existing, profile, req)));
          updated++;
        } else {
          out.push(serializeProfile(ctx, insertProfile(ctx, profile, req)));
          created++;
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    log(ctx, req, 'profile.bulk_upsert', { details: { created, updated } });
    return sendJson(req, res, 200, { profiles: out, created, updated });
  }

  async function handleBulkDeleteProfiles(req, res, ctx) {
    if (!ctx.has('profile.bulk')) return forbidden(req, res, 'profile.bulk');
    if (!ctx.has('profile.delete')) return forbidden(req, res, 'profile.delete');
    const body = await readJsonBody(req, config.maxBodyBytes);
    if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 500 ||
        body.ids.some((x) => typeof x !== 'string')) {
      return sendError(req, res, 400, 'invalid_request', 'body must be { ids: ["...", ...] } with 1-500 ids');
    }
    const now = new Date().toISOString();
    let deleted = 0;
    const skipped = [];
    for (const id of [...new Set(body.ids)]) {
      const row = getProfileRow(id);
      if (!row || !canSeeProfile(ctx, row) || !profilePerm(ctx, row, 'profile.delete')) {
        skipped.push(id);
        continue;
      }
      if (!row.deleted_at) {
        db.prepare('UPDATE profiles SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
          now, now, ctx.user.username, id
        );
        db.prepare('DELETE FROM profile_locks WHERE profile_id = ?').run(id);
        deleted++;
      }
    }
    log(ctx, req, 'profile.bulk_delete', { details: { deleted, skipped } });
    return sendJson(req, res, 200, { ok: true, deleted, skipped });
  }

  async function handleAssign(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    // Legacy cross-team share: only the owning team's leader (or the
    // server admin) may assign. Team members already see every profile.
    if (!ctx.isAdmin && !(ctx.isLeader && row.owner_id === ctx.leaderId)) {
      return sendError(req, res, 403, 'forbidden', 'only the owning team leader or an admin can assign this profile');
    }
    const body = await readJsonBody(req, config.maxBodyBytes);
    if (!Array.isArray(body.userIds) || body.userIds.some((x) => typeof x !== 'string')) {
      return sendError(req, res, 400, 'invalid_request', 'body must be { userIds: ["...", ...] }');
    }
    const userIds = [...new Set(body.userIds)].filter((id) => id !== row.owner_id);
    for (const id of userIds) {
      if (!getUserRow(id)) {
        return sendError(req, res, 400, 'invalid_request', `unknown user id: ${id}`);
      }
    }
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM profile_assignments WHERE profile_id = ?').run(profileId);
      const insert = db.prepare('INSERT INTO profile_assignments (profile_id, user_id) VALUES (?, ?)');
      for (const id of userIds) insert.run(profileId, id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    log(ctx, req, 'profile.assign', { targetType: 'profile', targetId: profileId, details: { userIds } });
    return sendJson(req, res, 200, { ok: true, assignedUserIds: userIds });
  }

  // Blob sync is gated by profile.open for BOTH directions: whoever may
  // open the profile may pull its cookie/session blob and push the updated
  // one back on close. (cookie.import/export are desktop-UI permissions;
  // the blob itself is the open-gated unit.)
  async function handlePutBlob(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.open')) return forbidden(req, res, 'profile.open');
    if (row.deleted_at) return sendError(req, res, 409, 'profile_deleted', 'profile is in the recycle bin; restore it first');
    // base64 inflates by ~4/3; allow headroom over the decoded-size cap.
    const bodyLimit = Math.ceil(config.maxBlobBytes * 1.4) + 1024 * 1024;
    const body = await readJsonBody(req, bodyLimit);
    if (typeof body.data !== 'string') {
      return sendError(req, res, 400, 'invalid_request', 'body must be { data: "<base64>" }');
    }
    if (!/^[A-Za-z0-9+/=\s]*$/.test(body.data)) {
      return sendError(req, res, 400, 'invalid_request', 'data is not valid base64');
    }
    const plaintext = Buffer.from(body.data, 'base64');
    if (plaintext.length > config.maxBlobBytes) {
      return sendError(req, res, 413, 'blob_too_large',
        `blob exceeds the ${config.maxBlobBytes}-byte limit (ANTIDETECT_MAX_BLOB_BYTES)`);
    }
    const encrypted = encryptBlob(plaintext, encryptionKey);
    const finalPath = blobPath(profileId);
    const tmpPath = `${finalPath}.tmp-${crypto.randomUUID()}`;
    fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 });
    fs.renameSync(tmpPath, finalPath); // atomic replace
    const sha256 = crypto.createHash('sha256').update(plaintext).digest('hex');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO blobs (profile_id, size, encrypted_size, sha256, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(profile_id) DO UPDATE SET size = excluded.size,
         encrypted_size = excluded.encrypted_size, sha256 = excluded.sha256,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    ).run(profileId, plaintext.length, encrypted.length, sha256, now, ctx.user.username);
    log(ctx, req, 'blob.push', { targetType: 'profile', targetId: profileId, details: { size: plaintext.length } });
    return sendJson(req, res, 200, { ok: true, size: plaintext.length, sha256, updatedAt: now });
  }

  function handleGetBlob(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.open')) return forbidden(req, res, 'profile.open');
    if (row.deleted_at) return sendError(req, res, 409, 'profile_deleted', 'profile is in the recycle bin; restore it first');
    const blob = db.prepare('SELECT * FROM blobs WHERE profile_id = ?').get(profileId);
    if (!blob || !fs.existsSync(blobPath(profileId))) {
      return sendError(req, res, 404, 'blob_not_found', 'no blob stored for this profile yet');
    }
    let plaintext;
    try {
      plaintext = decryptBlob(fs.readFileSync(blobPath(profileId)), encryptionKey);
    } catch (err) {
      console.error(`[antidetect] blob decrypt failed for profile ${profileId}:`, err.message);
      return sendError(req, res, 500, 'blob_decrypt_failed',
        'stored blob could not be decrypted (wrong ANTIDETECT_ENCRYPTION_KEY or corrupt file)');
    }
    log(ctx, req, 'blob.pull', { targetType: 'profile', targetId: profileId, details: { size: plaintext.length } });
    return sendJson(req, res, 200, {
      data: plaintext.toString('base64'),
      size: plaintext.length,
      sha256: blob.sha256,
      updatedAt: blob.updated_at,
      updatedBy: blob.updated_by,
    });
  }

  function handleLock(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.open')) return forbidden(req, res, 'profile.open');
    if (row.deleted_at) return sendError(req, res, 409, 'profile_deleted', 'profile is in the recycle bin; restore it first');
    const now = Date.now();
    const existing = db.prepare('SELECT * FROM profile_locks WHERE profile_id = ?').get(profileId);
    if (existing && existing.expires_at > now && existing.user_id !== ctx.user.id) {
      log(ctx, req, 'profile.lock_conflict', {
        targetType: 'profile', targetId: profileId,
        details: { lockedBy: existing.username, since: existing.acquired_at },
      });
      return sendError(req, res, 409, 'locked', 'profile is locked by another user', {
        lockedBy: existing.username,
        since: existing.acquired_at,
      });
    }
    const tookOverExpired = Boolean(existing && existing.expires_at <= now && existing.user_id !== ctx.user.id);
    const acquiredAt = existing && existing.user_id === ctx.user.id && existing.expires_at > now
      ? existing.acquired_at
      : new Date(now).toISOString();
    db.prepare(
      `INSERT INTO profile_locks (profile_id, user_id, username, acquired_at, heartbeat_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(profile_id) DO UPDATE SET user_id = excluded.user_id,
         username = excluded.username, acquired_at = excluded.acquired_at,
         heartbeat_at = excluded.heartbeat_at, expires_at = excluded.expires_at`
    ).run(profileId, ctx.user.id, ctx.user.username, acquiredAt, new Date(now).toISOString(), now + config.lockTtlMs);
    log(ctx, req, 'profile.lock', {
      targetType: 'profile', targetId: profileId,
      details: tookOverExpired ? { tookOverExpiredLockFrom: existing.username } : null,
    });
    return sendJson(req, res, 200, { ok: true, lockedBy: ctx.user.username, since: acquiredAt, lockTtlMs: config.lockTtlMs });
  }

  function handleUnlock(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    const lock = activeLock(profileId);
    if (!lock) return sendJson(req, res, 200, { ok: true }); // idempotent
    const isHolder = lock.user_id === ctx.user.id;
    // The holder can always release their own lock (even if profile.open
    // was revoked mid-session); the team leader / server admin can force.
    const canForce = ctx.isAdmin || (ctx.isLeader && row.owner_id === ctx.leaderId);
    if (!isHolder && !canForce) {
      if (!profilePerm(ctx, row, 'profile.open')) return forbidden(req, res, 'profile.open');
      return sendError(req, res, 409, 'locked', 'profile is locked by another user', {
        lockedBy: lock.username, since: lock.acquired_at,
      });
    }
    db.prepare('DELETE FROM profile_locks WHERE profile_id = ?').run(profileId);
    log(ctx, req, 'profile.unlock', {
      targetType: 'profile', targetId: profileId,
      details: !isHolder ? { forcedFrom: lock.username } : null,
    });
    return sendJson(req, res, 200, { ok: true });
  }

  function handleHeartbeat(req, res, ctx, profileId) {
    const row = getProfileRow(profileId);
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.open')) return forbidden(req, res, 'profile.open');
    const lock = activeLock(profileId);
    if (!lock) return sendError(req, res, 409, 'not_locked', 'profile is not locked; call /lock first');
    if (lock.user_id !== ctx.user.id) {
      return sendError(req, res, 409, 'locked', 'profile is locked by another user', {
        lockedBy: lock.username, since: lock.acquired_at,
      });
    }
    const now = Date.now();
    db.prepare('UPDATE profile_locks SET heartbeat_at = ?, expires_at = ? WHERE profile_id = ?')
      .run(new Date(now).toISOString(), now + config.lockTtlMs, profileId);
    return sendJson(req, res, 200, { ok: true, lockTtlMs: config.lockTtlMs });
  }

  // ---- Transfer codes ----------------------------------------------------------
  function transferBlobPath(transferId) {
    return path.join(blobsDir, `transfer-${transferId}.enc`);
  }

  function makeTransferCode() {
    // Human-readable, unambiguous alphabet (no 0/O/1/I/L).
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const bytes = crypto.randomBytes(12);
    const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
    return `MX-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
  }

  function hashTransferCode(code) {
    const normalized = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
    return crypto.createHash('sha256').update(`antidetect-transfer:${normalized}`).digest('hex');
  }

  function serializeTransfer(row, ctx) {
    const status = row.redeemed_at
      ? 'redeemed'
      : new Date(row.expires_at).getTime() <= Date.now()
        ? 'expired'
        : 'active';
    return {
      id: row.id,
      direction: row.source_leader_id === ctx.leaderId ? 'outgoing' : 'incoming',
      profileId: row.source_profile_id,
      profileName: row.profile_name,
      includeProxy: Boolean(row.include_proxy),
      hasBlob: Boolean(row.has_blob),
      status,
      createdBy: row.created_by_username,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      redeemedBy: row.redeemed_by_username || null,
      redeemedAt: row.redeemed_at || null,
      newProfileId: row.new_profile_id || null,
    };
  }

  /**
   * Remove every proxy credential carrier from a transfer snapshot:
   * string/object proxy, proxyId, ssh, dynamicProxy/dynamic, proxy*
   * fields. Desktop-shaped profiles keep their canonical empty values
   * (proxy: '', ssh/dynamicProxy: null, proxyType: 'direct').
   */
  function stripProxyFromSnapshot(snapshot) {
    const wasStringProxy = typeof snapshot.proxy === 'string';
    delete snapshot.proxy;
    if (wasStringProxy) snapshot.proxy = '';
    if ('proxyId' in snapshot) snapshot.proxyId = '';
    if ('ssh' in snapshot) snapshot.ssh = null;
    if ('dynamicProxy' in snapshot) snapshot.dynamicProxy = null;
    delete snapshot.dynamic;
    if ('proxyType' in snapshot) snapshot.proxyType = 'direct';
    for (const key of Object.keys(snapshot)) {
      if (/^proxy[A-Z]/.test(key) && key !== 'proxyType' && key !== 'proxyId') delete snapshot[key];
    }
    delete snapshot.proxyMasked;
    return snapshot;
  }

  async function handleCreateTransfer(req, res, ctx) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    const profileId = typeof body.profileId === 'string' ? body.profileId : '';
    const includeProxy = body.includeProxy === true;
    const row = profileId ? getProfileRow(profileId) : null;
    if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
    if (!profilePerm(ctx, row, 'profile.transfer')) return forbidden(req, res, 'profile.transfer');
    if (row.deleted_at) return sendError(req, res, 409, 'profile_deleted', 'profile is in the recycle bin; restore it first');
    if (includeProxy && !profilePerm(ctx, row, 'proxy.view')) {
      // Otherwise a member who cannot see proxy credentials could exfiltrate
      // them by transferring the profile to an account they control.
      return forbidden(req, res, 'proxy.view');
    }
    // Snapshot metadata now (so later edits/deletion of the source do not
    // change what the code delivers). Proxy is stripped entirely unless
    // includeProxy; credentials stay encrypted at rest either way.
    let snapshot = presentMetadata(parseJson(row.metadata, {}), true);
    if (!includeProxy) snapshot = stripProxyFromSnapshot(snapshot);
    const transferId = crypto.randomUUID();
    const code = makeTransferCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.transferTtlMs).toISOString();
    const blob = db.prepare('SELECT * FROM blobs WHERE profile_id = ?').get(profileId);
    const hasBlob = Boolean(blob && fs.existsSync(blobPath(profileId)));
    if (hasBlob) {
      fs.copyFileSync(blobPath(profileId), transferBlobPath(transferId));
      try { fs.chmodSync(transferBlobPath(transferId), 0o600); } catch { /* best effort */ }
    }
    db.prepare(
      `INSERT INTO transfers (id, code_hash, source_profile_id, profile_name, metadata,
         include_proxy, has_blob, blob_size, blob_sha256, source_leader_id, created_by,
         created_by_username, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      transferId,
      hashTransferCode(code),
      profileId,
      snapshot.name || null,
      JSON.stringify(protectMetadata(snapshot)),
      includeProxy ? 1 : 0,
      hasBlob ? 1 : 0,
      hasBlob ? blob.size : null,
      hasBlob ? blob.sha256 : null,
      row.owner_id,
      ctx.user.id,
      ctx.user.username,
      now.toISOString(),
      expiresAt
    );
    log(ctx, req, 'transfer.create', {
      targetType: 'profile', targetId: profileId,
      details: { transferId, includeProxy, expiresAt },
    });
    return sendJson(req, res, 201, {
      code, // shown once; only its hash is stored
      expiresAt,
      transfer: serializeTransfer(db.prepare('SELECT * FROM transfers WHERE id = ?').get(transferId), ctx),
    });
  }

  async function handleRedeemTransfer(req, res, ctx) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!code) return sendError(req, res, 400, 'invalid_request', 'code is required');
    const rateKey = `${clientIp(req)}|${ctx.user.id}`;
    if (redeemLimiter.limited(rateKey)) {
      return sendError(req, res, 429, 'rate_limited', 'too many failed redeem attempts, try again later');
    }
    const row = db.prepare('SELECT * FROM transfers WHERE code_hash = ?').get(hashTransferCode(code));
    if (!row) {
      redeemLimiter.record(rateKey);
      return sendError(req, res, 404, 'code_not_found', 'transfer code not found');
    }
    if (row.redeemed_at) {
      redeemLimiter.record(rateKey);
      return sendError(req, res, 410, 'code_used', 'transfer code has already been redeemed');
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      redeemLimiter.record(rateKey);
      try { fs.unlinkSync(transferBlobPath(row.id)); } catch { /* already gone */ }
      return sendError(req, res, 410, 'code_expired', 'transfer code has expired');
    }
    // Redeeming creates a profile in the redeemer's team, so members need
    // profile.create (leaders hold it implicitly).
    if (!ctx.has('profile.create')) return forbidden(req, res, 'profile.create');

    let snapshot = presentMetadata(parseJson(row.metadata, {}), true);
    if (!row.include_proxy) snapshot = stripProxyFromSnapshot(snapshot);
    const newId = crypto.randomUUID();
    // Fresh identity for the recipient copy: a new fingerprint seed and a
    // new profile number in the recipient's team, so the copy never
    // shares the source profile's identity.
    const oldSeed = snapshot.fingerprint && typeof snapshot.fingerprint === 'object'
      ? snapshot.fingerprint.seed : null;
    let newSeed = crypto.randomInt(1, 0x7fffffff);
    while (newSeed === oldSeed) newSeed = crypto.randomInt(1, 0x7fffffff);
    const oldNumber = typeof snapshot.number === 'number' ? snapshot.number : null;
    let maxNumber = 0;
    for (const r of db.prepare('SELECT metadata FROM profiles WHERE owner_id = ?').all(ctx.leaderId)) {
      const n = parseJson(r.metadata, {}).number;
      if (typeof n === 'number' && n > maxNumber) maxNumber = n;
    }
    let newNumber = maxNumber + 1;
    if (newNumber === oldNumber) newNumber += 1;
    const nowIso = new Date().toISOString();
    const profile = {
      ...snapshot,
      id: newId,
      number: newNumber,
      fingerprint: {
        ...(snapshot.fingerprint && typeof snapshot.fingerprint === 'object' ? snapshot.fingerprint : {}),
        seed: newSeed,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
      lastOpenedAt: null,
      deletedAt: null,
    };
    const created = insertProfile(ctx, profile, req, 'transfer.redeem', {
      transferId: row.id,
      sourceProfileId: row.source_profile_id,
      includeProxy: Boolean(row.include_proxy),
    });
    if (row.has_blob && fs.existsSync(transferBlobPath(row.id))) {
      fs.copyFileSync(transferBlobPath(row.id), blobPath(newId));
      try { fs.chmodSync(blobPath(newId), 0o600); } catch { /* best effort */ }
      const encryptedSize = fs.statSync(blobPath(newId)).size;
      db.prepare(
        'INSERT INTO blobs (profile_id, size, encrypted_size, sha256, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(newId, row.blob_size || 0, encryptedSize, row.blob_sha256 || '', new Date().toISOString(), ctx.user.username);
    }
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE transfers SET redeemed_by = ?, redeemed_by_username = ?, redeemed_at = ?, new_profile_id = ? WHERE id = ?'
    ).run(ctx.user.id, ctx.user.username, now, newId, row.id);
    try { fs.unlinkSync(transferBlobPath(row.id)); } catch { /* already gone */ }
    redeemLimiter.clear(rateKey);
    return sendJson(req, res, 201, {
      profile: serializeProfile(ctx, created),
      transfer: serializeTransfer(db.prepare('SELECT * FROM transfers WHERE id = ?').get(row.id), ctx),
    });
  }

  /** Cancel an active outgoing transfer code (record + blob snapshot removed). */
  function handleCancelTransfer(req, res, ctx, transferId) {
    const row = db.prepare('SELECT * FROM transfers WHERE id = ?').get(transferId);
    if (!row) return sendError(req, res, 404, 'not_found', 'transfer not found');
    const canCancel = ctx.isAdmin || row.created_by === ctx.user.id ||
      (ctx.isLeader && row.source_leader_id === ctx.leaderId);
    if (!canCancel) return sendError(req, res, 404, 'not_found', 'transfer not found');
    if (row.redeemed_at) return sendError(req, res, 409, 'already_redeemed', 'transfer code has already been redeemed');
    db.prepare('DELETE FROM transfers WHERE id = ?').run(transferId);
    try { fs.unlinkSync(transferBlobPath(transferId)); } catch { /* already gone */ }
    log(ctx, req, 'transfer.cancel', {
      targetType: 'profile', targetId: row.source_profile_id, details: { transferId },
    });
    return sendJson(req, res, 200, { ok: true, cancelled: true });
  }

  function handleListTransfers(req, res, ctx) {
    const rows = db
      .prepare(
        `SELECT * FROM transfers
         WHERE source_leader_id = ? OR redeemed_by = ?
         ORDER BY created_at DESC LIMIT 200`
      )
      .all(ctx.leaderId, ctx.user.id);
    return sendJson(req, res, 200, { transfers: rows.map((r) => serializeTransfer(r, ctx)) });
  }

  // ---- Proxy library -------------------------------------------------------------
  /**
   * Proxy library. Desktop canonical item: {id, name, proxy: string, tags}.
   * The legacy object shape {name, type, host, port, username, password}
   * is still accepted. Items are always returned with a `.proxy` string
   * (full only with proxy.view, masked otherwise) plus the object fields
   * for compat. The original desktop string is kept encrypted in
   * metadata._proxyString so its exact format round-trips; the parsed
   * username/password columns are encrypted too.
   */
  function proxyLibraryFullString(row) {
    const metadata = parseJson(row.metadata, {});
    if (typeof metadata._proxyString === 'string' && metadata._proxyString) {
      const plain = decryptSecret(metadata._proxyString);
      if (plain !== null) return plain;
    }
    const username = row.username ? decryptSecret(row.username) : null;
    const password = row.password ? decryptSecret(row.password) : null;
    return formatProxyString({
      scheme: row.type || 'http',
      host: row.host,
      port: row.port || 0,
      username: username || '',
      password: password || '',
      hasCreds: Boolean(username || password),
      style: 'url',
    });
  }

  function serializeProxy(ctx, row) {
    const canView = ctx.has('proxy.view');
    const { _proxyString, ...metadata } = parseJson(row.metadata, {});
    const username = row.username ? decryptSecret(row.username) : null;
    const password = row.password ? decryptSecret(row.password) : null;
    const fullString = proxyLibraryFullString(row);
    return {
      ...metadata,
      id: row.id,
      leaderId: row.leader_id,
      name: row.name,
      tags: Array.isArray(metadata.tags) ? metadata.tags : [],
      type: row.type || null,
      host: row.host,
      port: row.port,
      username: username ? (canView ? username : '***') : null,
      password: password ? (canView ? password : '***') : null,
      ...(canView ? {} : username || password ? { masked: true } : {}),
      proxy: canView ? fullString : maskProxyString(fullString),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
    };
  }

  /**
   * Normalize a proxy-library create/update body (desktop string shape or
   * legacy object shape, wrapped in {proxy:{...}} or bare) into columns.
   * Returns {error} or {id, name, tags, type, host, port, username,
   * password, proxyString, rest, touchedObjectFields}.
   */
  function normalizeProxyInput(body, { partial = false } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { error: 'body must be a proxy item { name, proxy, tags }' };
    }
    const item = body.proxy && typeof body.proxy === 'object' && !Array.isArray(body.proxy)
      ? body.proxy
      : body;
    const out = { rest: {} };
    if (typeof item.id === 'string' && item.id) out.id = item.id;
    if (item.name !== undefined) {
      if (typeof item.name !== 'string' || item.name.length > 200) {
        return { error: 'proxy.name must be a string (max 200 chars)' };
      }
      out.name = item.name.trim();
    }
    if (item.tags !== undefined) {
      if (!Array.isArray(item.tags) || item.tags.some((t) => typeof t !== 'string')) {
        return { error: 'proxy.tags must be an array of strings' };
      }
      out.tags = [...item.tags];
    }
    let parsed = null;
    if (typeof item.proxy === 'string') {
      out.proxyString = item.proxy.trim();
      if (out.proxyString) {
        parsed = parseProxyString(out.proxyString);
        if (!parsed) {
          return { error: 'proxy string must be host:port, host:port:user:pass or scheme://user:pass@host:port' };
        }
      }
    } else if (item.proxy !== undefined && item.proxy !== null) {
      return { error: 'proxy.proxy must be a string' };
    }
    const pick = (key, fromParsed) => {
      if (item[key] !== undefined) return item[key];
      return parsed ? fromParsed : undefined;
    };
    out.type = pick('type', parsed && parsed.scheme ? parsed.scheme : undefined);
    out.host = pick('host', parsed ? parsed.host : undefined);
    out.port = pick('port', parsed ? parsed.port : undefined);
    out.username = pick('username', parsed && parsed.hasCreds ? parsed.username : undefined);
    out.password = pick('password', parsed && parsed.hasCreds ? parsed.password : undefined);
    out.touchedObjectFields = ['type', 'host', 'port', 'username', 'password']
      .some((k) => item[k] !== undefined);
    if (!partial) {
      if (!out.name) out.name = out.host && out.port ? `${out.host}:${out.port}` : '';
      if (!out.name) return { error: 'proxy.name is required (max 200 chars)' };
      if (typeof out.host !== 'string' || !out.host.trim() || out.host.length > 255) {
        return { error: 'proxy.host is required (max 255 chars)' };
      }
    } else {
      if (out.name !== undefined && !out.name) return { error: 'proxy.name must not be empty' };
      if (out.host !== undefined && (typeof out.host !== 'string' || !out.host.trim() || out.host.length > 255)) {
        return { error: 'proxy.host must be a non-empty string (max 255 chars)' };
      }
    }
    if (out.port !== undefined && out.port !== null) {
      if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) {
        return { error: 'proxy.port must be an integer between 1 and 65535' };
      }
    }
    if (out.type !== undefined && out.type !== null &&
        (typeof out.type !== 'string' || out.type.length > 32)) {
      return { error: 'proxy.type must be a short string (e.g. http, https, socks5)' };
    }
    for (const key of ['username', 'password']) {
      if (out[key] !== undefined && out[key] !== null &&
          (typeof out[key] !== 'string' || out[key].length > 512)) {
        return { error: `proxy.${key} must be a string (max 512 chars)` };
      }
    }
    const known = new Set(['id', 'name', 'proxy', 'tags', 'type', 'host', 'port', 'username',
      'password', 'leaderId', 'masked', 'createdAt', 'updatedAt', 'updatedBy', 'usageCount']);
    for (const key of Object.keys(item)) {
      if (!known.has(key)) out.rest[key] = item[key];
    }
    return out;
  }

  async function handleCreateProxy(req, res, ctx) {
    if (!ctx.has('proxy.edit')) return forbidden(req, res, 'proxy.edit');
    const body = await readJsonBody(req, config.maxBodyBytes);
    const input = normalizeProxyInput(body);
    if (input.error) return sendError(req, res, 400, 'invalid_request', input.error);
    const id = input.id || crypto.randomUUID();
    if (!PROFILE_ID_RE.test(id)) {
      return sendError(req, res, 400, 'invalid_request', 'proxy.id must be 1-128 chars of letters, digits, dot, dash or underscore');
    }
    if (db.prepare('SELECT id FROM proxies WHERE id = ?').get(id)) {
      return sendError(req, res, 409, 'id_taken', 'a proxy with that id already exists');
    }
    const metadata = { ...input.rest, tags: input.tags || [] };
    if (input.proxyString) metadata._proxyString = encryptSecret(input.proxyString);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO proxies (id, leader_id, name, type, host, port, username, password, metadata, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id, ctx.leaderId, input.name, input.type || null, input.host.trim(),
      input.port ?? null,
      input.username ? encryptSecret(input.username) : null,
      input.password ? encryptSecret(input.password) : null,
      JSON.stringify(metadata), now, now, ctx.user.username
    );
    log(ctx, req, 'proxy.create', { targetType: 'proxy', targetId: id, details: { name: input.name } });
    const row = db.prepare('SELECT * FROM proxies WHERE id = ?').get(id);
    return sendJson(req, res, 201, { proxy: serializeProxy(ctx, row) });
  }

  function getTeamProxy(ctx, id) {
    const row = db.prepare('SELECT * FROM proxies WHERE id = ?').get(id);
    if (!row || (row.leader_id !== ctx.leaderId && !ctx.isAdmin)) return null;
    return row;
  }

  async function handleUpdateProxy(req, res, ctx, id) {
    const row = getTeamProxy(ctx, id);
    if (!row) return sendError(req, res, 404, 'not_found', 'proxy not found');
    if (!ctx.has('proxy.edit')) return forbidden(req, res, 'proxy.edit');
    const body = await readJsonBody(req, config.maxBodyBytes);
    const input = normalizeProxyInput(body, { partial: true });
    if (input.error) return sendError(req, res, 400, 'invalid_request', input.error);
    // Masked "***" credentials round-tripped by a proxy.edit holder without
    // proxy.view must not overwrite the stored secrets.
    const keepOr = (incoming, stored) => {
      if (incoming === undefined) return stored;
      if (incoming === '***') return stored;
      if (incoming === null || incoming === '') return null;
      return encryptSecret(incoming);
    };
    const metadata = { ...parseJson(row.metadata, {}), ...input.rest };
    if (input.tags !== undefined) metadata.tags = input.tags;
    let { type, host, port, username, password } = {
      type: row.type, host: row.host, port: row.port,
      username: row.username, password: row.password,
    };
    if (input.proxyString !== undefined) {
      if (input.proxyString === '') {
        // Clearing the string clears credentials; host/port columns stay.
        username = null;
        password = null;
        delete metadata._proxyString;
      } else {
        const unmasked = unmaskProxyString(input.proxyString, proxyLibraryFullString(row));
        const parsed = parseProxyString(unmasked);
        type = parsed.scheme || type;
        host = parsed.host;
        port = parsed.port;
        username = parsed.hasCreds && parsed.username ? encryptSecret(parsed.username) : null;
        password = parsed.hasCreds && parsed.password ? encryptSecret(parsed.password) : null;
        metadata._proxyString = encryptSecret(unmasked);
      }
    } else if (input.touchedObjectFields) {
      // Object-shape edit: columns win, stored string is regenerated on read.
      if (input.type !== undefined) type = input.type || null;
      if (input.host !== undefined) host = input.host.trim();
      if (input.port !== undefined) port = input.port;
      username = keepOr(input.username, row.username);
      password = keepOr(input.password, row.password);
      delete metadata._proxyString;
    }
    db.prepare(
      `UPDATE proxies SET name = ?, type = ?, host = ?, port = ?, username = ?, password = ?,
         metadata = ?, updated_at = ?, updated_by = ? WHERE id = ?`
    ).run(
      input.name !== undefined ? input.name : row.name,
      type, host, port, username, password,
      JSON.stringify(metadata),
      new Date().toISOString(),
      ctx.user.username,
      id
    );
    log(ctx, req, 'proxy.update', { targetType: 'proxy', targetId: id });
    return sendJson(req, res, 200, { proxy: serializeProxy(ctx, db.prepare('SELECT * FROM proxies WHERE id = ?').get(id)) });
  }

  function handleDeleteProxy(req, res, ctx, id) {
    const row = getTeamProxy(ctx, id);
    if (!row) return sendError(req, res, 404, 'not_found', 'proxy not found');
    if (!ctx.has('proxy.edit')) return forbidden(req, res, 'proxy.edit');
    db.prepare('DELETE FROM proxies WHERE id = ?').run(id);
    log(ctx, req, 'proxy.delete', { targetType: 'proxy', targetId: id, details: { name: row.name } });
    return sendJson(req, res, 200, { ok: true });
  }

  // ---- Extensions metadata ---------------------------------------------------------
  function serializeExtension(row) {
    const metadata = parseJson(row.metadata, {});
    return {
      ...metadata,
      id: row.id,
      leaderId: row.leader_id,
      name: row.name,
      source: row.source === 'webstore' ? 'store' : row.source,
      storeId: row.store_id || null,
      fileName: row.file_name || null,
      assignedProfileIds: parseJson(row.assigned_profile_ids, []),
      assignedGroupIds: parseJson(row.assigned_group_ids, []),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
    };
  }

  function stringArrayOrNull(value) {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) return null;
    return [...new Set(value)];
  }

  function validateExtensionInput(ext, { partial = false } = {}) {
    if (!ext || typeof ext !== 'object' || Array.isArray(ext)) {
      return 'body must be { extension: { name, source, ... } }';
    }
    if (!partial || ext.name !== undefined) {
      if (typeof ext.name !== 'string' || !ext.name.trim() || ext.name.length > 200) {
        return 'extension.name is required (max 200 chars)';
      }
    }
    if (!partial || ext.source !== undefined) {
      if (ext.source !== 'store' && ext.source !== 'webstore' && ext.source !== 'zip') {
        return 'extension.source must be "store" or "zip"';
      }
    }
    if ((ext.source === 'store' || ext.source === 'webstore') && !partial &&
        (typeof ext.storeId !== 'string' || !ext.storeId.trim())) {
      return 'extension.storeId is required for store extensions';
    }
    // Zip extensions need no fileName: desktop shape is
    // {id, name, version, source: 'zip'} (fileName optional compat).
    if (ext.fileName !== undefined && ext.fileName !== null &&
        (typeof ext.fileName !== 'string' || ext.fileName.length > 255)) {
      return 'extension.fileName must be a string (max 255 chars)';
    }
    if (ext.version !== undefined && ext.version !== null &&
        (typeof ext.version !== 'string' || ext.version.length > 64)) {
      return 'extension.version must be a string (max 64 chars)';
    }
    for (const key of ['assignedProfileIds', 'profileIds', 'assignedGroupIds', 'groupIds']) {
      if (ext[key] !== undefined && stringArrayOrNull(ext[key]) === null) {
        return `extension.${key} must be an array of strings`;
      }
    }
    return null;
  }

  function extensionMetadataOf(ext) {
    const {
      id, name, source, storeId, fileName, leaderId,
      assignedProfileIds, profileIds, assignedGroupIds, groupIds, ...rest
    } = ext;
    return rest;
  }

  async function handleCreateExtension(req, res, ctx) {
    if (!ctx.has('extension.manage')) return forbidden(req, res, 'extension.manage');
    const body = await readJsonBody(req, config.maxBodyBytes);
    const ext = body.extension && typeof body.extension === 'object' ? body.extension : body;
    const invalid = validateExtensionInput(ext);
    if (invalid) return sendError(req, res, 400, 'invalid_request', invalid);
    const id = typeof ext.id === 'string' && ext.id ? ext.id : crypto.randomUUID();
    if (!PROFILE_ID_RE.test(id)) {
      return sendError(req, res, 400, 'invalid_request', 'extension.id must be 1-128 chars of letters, digits, dot, dash or underscore');
    }
    if (db.prepare('SELECT id FROM extensions WHERE id = ?').get(id)) {
      return sendError(req, res, 409, 'id_taken', 'an extension with that id already exists');
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO extensions (id, leader_id, name, source, store_id, file_name,
         assigned_profile_ids, assigned_group_ids, metadata, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id, ctx.leaderId, ext.name.trim(), ext.source === 'store' ? 'webstore' : ext.source,
      ext.storeId ? String(ext.storeId).trim() : null,
      ext.fileName ? String(ext.fileName).trim() : null,
      JSON.stringify(stringArrayOrNull(ext.assignedProfileIds ?? ext.profileIds) || []),
      JSON.stringify(stringArrayOrNull(ext.assignedGroupIds ?? ext.groupIds) || []),
      JSON.stringify(extensionMetadataOf(ext)), now, now, ctx.user.username
    );
    log(ctx, req, 'extension.create', { targetType: 'extension', targetId: id, details: { name: ext.name, source: ext.source } });
    const row = db.prepare('SELECT * FROM extensions WHERE id = ?').get(id);
    return sendJson(req, res, 201, { extension: serializeExtension(row) });
  }

  function getTeamExtension(ctx, id) {
    const row = db.prepare('SELECT * FROM extensions WHERE id = ?').get(id);
    if (!row || (row.leader_id !== ctx.leaderId && !ctx.isAdmin)) return null;
    return row;
  }

  async function handleUpdateExtension(req, res, ctx, id) {
    const row = getTeamExtension(ctx, id);
    if (!row) return sendError(req, res, 404, 'not_found', 'extension not found');
    if (!ctx.has('extension.manage')) return forbidden(req, res, 'extension.manage');
    const body = await readJsonBody(req, config.maxBodyBytes);
    const ext = body.extension && typeof body.extension === 'object' ? body.extension : body;
    const invalid = validateExtensionInput(ext, { partial: true });
    if (invalid) return sendError(req, res, 400, 'invalid_request', invalid);
    const profileIds = stringArrayOrNull(ext.assignedProfileIds ?? ext.profileIds);
    const groupIds = stringArrayOrNull(ext.assignedGroupIds ?? ext.groupIds);
    const metadata = { ...parseJson(row.metadata, {}), ...extensionMetadataOf(ext) };
    db.prepare(
      `UPDATE extensions SET name = ?, source = ?, store_id = ?, file_name = ?,
         assigned_profile_ids = ?, assigned_group_ids = ?, metadata = ?, updated_at = ?, updated_by = ?
       WHERE id = ?`
    ).run(
      ext.name !== undefined ? ext.name.trim() : row.name,
      ext.source !== undefined ? (ext.source === 'store' ? 'webstore' : ext.source) : row.source,
      ext.storeId !== undefined ? (ext.storeId ? String(ext.storeId).trim() : null) : row.store_id,
      ext.fileName !== undefined ? (ext.fileName ? String(ext.fileName).trim() : null) : row.file_name,
      JSON.stringify(profileIds === undefined ? parseJson(row.assigned_profile_ids, []) : profileIds),
      JSON.stringify(groupIds === undefined ? parseJson(row.assigned_group_ids, []) : groupIds),
      JSON.stringify(metadata),
      new Date().toISOString(),
      ctx.user.username,
      id
    );
    log(ctx, req, 'extension.update', { targetType: 'extension', targetId: id });
    return sendJson(req, res, 200, { extension: serializeExtension(db.prepare('SELECT * FROM extensions WHERE id = ?').get(id)) });
  }

  function handleDeleteExtension(req, res, ctx, id) {
    const row = getTeamExtension(ctx, id);
    if (!row) return sendError(req, res, 404, 'not_found', 'extension not found');
    if (!ctx.has('extension.manage')) return forbidden(req, res, 'extension.manage');
    db.prepare('DELETE FROM extensions WHERE id = ?').run(id);
    log(ctx, req, 'extension.delete', { targetType: 'extension', targetId: id, details: { name: row.name } });
    return sendJson(req, res, 200, { ok: true });
  }

  // ---- Operation log ---------------------------------------------------------------
  function serializeLogEntry(r) {
    const details = r.details ? parseJson(r.details, null) : null;
    return {
      id: r.id,
      ts: r.ts,
      createdAt: r.ts,
      teamId: r.team_id || null,
      userId: r.user_id,
      username: r.username,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      details,
      detail: details,
      ip: r.ip,
    };
  }

  function logLimit(url) {
    const limitParam = Number(url.searchParams.get('limit'));
    return Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 500) : 100;
  }

  /**
   * GET /api/logs — team-scoped operation log. The leader and members
   * holding team.manage see every entry recorded for their team; other
   * members see only their own entries.
   */
  function handleLogs(req, res, ctx, url) {
    const limit = logLimit(url);
    const action = url.searchParams.get('action');
    let rows;
    if (ctx.isLeader || ctx.has('team.manage')) {
      rows = action
        ? db.prepare('SELECT * FROM audit_log WHERE team_id = ? AND action = ? ORDER BY id DESC LIMIT ?')
            .all(ctx.leaderId, action, limit)
        : db.prepare('SELECT * FROM audit_log WHERE team_id = ? ORDER BY id DESC LIMIT ?')
            .all(ctx.leaderId, limit);
    } else {
      rows = action
        ? db.prepare('SELECT * FROM audit_log WHERE user_id = ? AND action = ? ORDER BY id DESC LIMIT ?')
            .all(ctx.user.id, action, limit)
        : db.prepare('SELECT * FROM audit_log WHERE user_id = ? ORDER BY id DESC LIMIT ?')
            .all(ctx.user.id, limit);
    }
    const entries = rows.map(serializeLogEntry);
    return sendJson(req, res, 200, { logs: entries, entries });
  }

  /** Legacy server-admin global audit log. */
  function handleAudit(req, res, url) {
    const rows = db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(logLimit(url));
    const entries = rows.map(serializeLogEntry);
    return sendJson(req, res, 200, { logs: entries, entries });
  }

  // ---- Server-admin account management (legacy /api/users) -------------------------
  function requireAdmin(req, res, ctx) {
    if (!ctx.isAdmin) {
      sendError(req, res, 403, 'forbidden', 'admin role required');
      return false;
    }
    return true;
  }

  async function handleCreateUser(req, res, ctx) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const role = body.role === undefined ? 'member' : body.role;
    if (!USERNAME_RE.test(username)) {
      return sendError(req, res, 400, 'invalid_request', 'username must be 3-64 chars of letters, digits, dot, dash or underscore');
    }
    if (email && !EMAIL_RE.test(email)) {
      return sendError(req, res, 400, 'invalid_request', 'email is not valid');
    }
    if (password.length < 8) {
      return sendError(req, res, 400, 'invalid_request', 'password must be at least 8 characters');
    }
    if (role !== 'admin' && role !== 'member') {
      return sendError(req, res, 400, 'invalid_request', 'role must be "admin" or "member"');
    }
    if (db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(username)) {
      return sendError(req, res, 409, 'username_taken', 'that username already exists');
    }
    if (email && db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(email)) {
      return sendError(req, res, 409, 'email_taken', 'that email is already registered');
    }
    const id = crypto.randomUUID();
    db.prepare(
      'INSERT INTO users (id, username, email, password_hash, role, leader_id, permissions, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)'
    ).run(id, username, email || null, hashPassword(password), role, '[]', new Date().toISOString());
    log(ctx, req, 'user.create', { targetType: 'user', targetId: id, details: { username, role } });
    return sendJson(req, res, 201, { user: { id, username, email: email || null, role } });
  }

  function handleDeleteUser(req, res, ctx, targetId) {
    if (targetId === ctx.user.id) {
      return sendError(req, res, 400, 'invalid_request', 'you cannot delete your own account');
    }
    const target = getUserRow(targetId);
    if (!target) return sendError(req, res, 404, 'not_found', 'user not found');
    if (target.role === 'admin') {
      const admins = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get().c;
      if (admins <= 1) return sendError(req, res, 400, 'invalid_request', 'cannot delete the last admin');
    }
    // Owned team profiles survive (owner_id -> NULL; server admin still
    // sees them); members of a deleted leader become leaders of their own
    // teams (leader_id -> NULL); assignments/locks/proxies/extensions of
    // the deleted user's own team cascade away.
    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
    log(ctx, req, 'user.delete', { targetType: 'user', targetId, details: { username: target.username } });
    return sendJson(req, res, 200, { ok: true });
  }

  async function handleResetPassword(req, res, ctx, targetId) {
    const body = await readJsonBody(req, config.maxBodyBytes);
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8) {
      return sendError(req, res, 400, 'invalid_request', 'password must be at least 8 characters');
    }
    const target = getUserRow(targetId);
    if (!target) return sendError(req, res, 404, 'not_found', 'user not found');
    db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
      .run(hashPassword(password), targetId);
    log(ctx, req, 'user.password_reset', { targetType: 'user', targetId, details: { username: target.username } });
    return sendJson(req, res, 200, { ok: true });
  }

  // ---- One-time at-rest re-encryption --------------------------------------
  // Rows written before string-proxy/ssh/dynamic credential protection
  // may hold plaintext credentials in metadata. Re-encrypt them in place
  // on startup (idempotent: already-encrypted values are left alone).
  for (const table of ['profiles', 'transfers']) {
    const rows = db.prepare(`SELECT id, metadata FROM ${table}`).all();
    const update = db.prepare(`UPDATE ${table} SET metadata = ? WHERE id = ?`);
    for (const row of rows) {
      const metadata = parseJson(row.metadata, null);
      if (!metadata || typeof metadata !== 'object') continue;
      const protectedJson = JSON.stringify(protectMetadata(metadata));
      if (protectedJson !== row.metadata) update.run(protectedJson, row.id);
    }
  }

  // ---- Router ----------------------------------------------------------------------
  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method;
    const seg = pathname.split('/').filter(Boolean).map((s) => {
      try { return decodeURIComponent(s); } catch { return s; }
    });

    if (method === 'OPTIONS') {
      const origin = req.headers.origin;
      if (origin && (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin))) {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': config.corsOrigins.includes('*') ? '*' : origin,
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        });
        return res.end();
      }
      return sendError(req, res, 403, 'forbidden', 'CORS origin not allowed');
    }

    if (pathname === '/' && method === 'GET') {
      return sendJson(req, res, 200, { ok: true, name: 'antidetect-sync-server' });
    }
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(req, res, 200, { ok: true });
    }
    if (pathname === '/api/auth/register' && method === 'POST') {
      return handleRegister(req, res);
    }
    if (pathname === '/api/auth/request-code' && method === 'POST') {
      return handleRequestCode(req, res);
    }
    if (pathname === '/api/auth/verify' && method === 'POST') {
      return handleVerify(req, res);
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      return handleLogin(req, res);
    }

    const isApi = seg[0] === 'api';
    if (!isApi) return sendError(req, res, 404, 'not_found', 'not found');

    const ctx = authenticate(req);
    if (!ctx) return sendError(req, res, 401, 'unauthorized', 'a valid Bearer token is required');

    // /api/me
    if (pathname === '/api/me' && method === 'GET') {
      return sendJson(req, res, 200, { user: publicUser(ctx.user), team: teamSummary(ctx) });
    }

    // /api/team...
    if (seg[1] === 'team') {
      if (seg.length === 2 && method === 'GET') return handleGetTeam(req, res, ctx);
      if (seg.length === 3 && seg[2] === 'members' && method === 'GET') {
        // Desktop contract: roster of the caller's own team only
        // (leader + members), never another team's members.
        return sendJson(req, res, 200, { members: teamRoster(ctx), team: teamSummary(ctx) });
      }
      if (seg.length === 3 && seg[2] === 'members' && method === 'POST') return handleAddMember(req, res, ctx);
      if (seg.length === 3 && seg[2] === 'leave' && method === 'POST') return handleLeaveTeam(req, res, ctx);
      if (seg.length === 4 && seg[2] === 'members' && method === 'PATCH') {
        return handlePatchMember(req, res, ctx, seg[3]);
      }
      if (seg.length === 4 && seg[2] === 'members' && method === 'DELETE') {
        return handleRemoveMember(req, res, ctx, seg[3]);
      }
      return sendError(req, res, 405, 'method_not_allowed', 'method not allowed');
    }

    // /api/logs (team-scoped operation log)
    if (pathname === '/api/logs') {
      if (method !== 'GET') return sendError(req, res, 405, 'method_not_allowed', 'method not allowed');
      return handleLogs(req, res, ctx, url);
    }

    // /api/audit (legacy, server admin only)
    if (pathname === '/api/audit') {
      if (method !== 'GET') return sendError(req, res, 405, 'method_not_allowed', 'method not allowed');
      if (!requireAdmin(req, res, ctx)) return;
      return handleAudit(req, res, url);
    }

    // /api/users... (legacy, server admin only)
    if (seg[1] === 'users') {
      if (!requireAdmin(req, res, ctx)) return;
      if (seg.length === 2 && method === 'GET') {
        const users = db
          .prepare('SELECT id, username, email, role, leader_id, permissions, created_at FROM users ORDER BY created_at')
          .all()
          .map((u) => ({
            id: u.id,
            username: u.username,
            email: u.email || null,
            role: u.role,
            leaderId: u.leader_id || null,
            permissions: u.leader_id ? storedPermissions(u) : [...PERMISSIONS],
            createdAt: u.created_at,
          }));
        return sendJson(req, res, 200, { users });
      }
      if (seg.length === 2 && method === 'POST') return handleCreateUser(req, res, ctx);
      if (seg.length === 3 && method === 'DELETE') return handleDeleteUser(req, res, ctx, seg[2]);
      if (seg.length === 4 && seg[3] === 'password' && method === 'POST') {
        return handleResetPassword(req, res, ctx, seg[2]);
      }
      return sendError(req, res, 405, 'method_not_allowed', 'method not allowed');
    }

    // /api/profiles...
    if (seg[1] === 'profiles') {
      if (seg.length === 2 && method === 'GET') return handleListProfiles(req, res, ctx, url);
      if (seg.length === 2 && method === 'POST') return handleUpsertProfile(req, res, ctx, null);
      if (seg.length === 3 && seg[2] === 'bulk' && method === 'POST') return handleBulkProfiles(req, res, ctx);
      if (seg.length === 3 && seg[2] === 'bulk-delete' && method === 'POST') {
        return handleBulkDeleteProfiles(req, res, ctx);
      }
      if (seg.length >= 3) {
        const profileId = seg[2];
        if (!PROFILE_ID_RE.test(profileId)) {
          return sendError(req, res, 400, 'invalid_request', 'invalid profile id');
        }
        if (seg.length === 3 && method === 'PUT') return handleUpsertProfile(req, res, ctx, profileId);
        if (seg.length === 3 && method === 'PATCH') {
          return handleUpsertProfile(req, res, ctx, profileId, { partial: true });
        }
        if (seg.length === 3 && method === 'DELETE') {
          const permanent = url.searchParams.get('permanent');
          if (permanent === '1' || permanent === 'true') {
            return handlePermanentDeleteProfile(req, res, ctx, profileId);
          }
          return handleDeleteProfile(req, res, ctx, profileId);
        }
        if (seg.length === 3 && method === 'GET') {
          const row = getProfileRow(profileId);
          if (!row || !canSeeProfile(ctx, row)) return sendError(req, res, 404, 'not_found', 'profile not found');
          return sendJson(req, res, 200, { profile: serializeProfile(ctx, row) });
        }
        if (seg.length === 4 && seg[3] === 'restore' && method === 'POST') {
          return handleRestoreProfile(req, res, ctx, profileId);
        }
        if (seg.length === 4 && seg[3] === 'permanent' && method === 'DELETE') {
          return handlePermanentDeleteProfile(req, res, ctx, profileId);
        }
        if (seg.length === 4 && seg[3] === 'clone' && method === 'POST') {
          return handleCloneProfile(req, res, ctx, profileId);
        }
        if (seg.length === 4 && seg[3] === 'assign' && method === 'POST') return handleAssign(req, res, ctx, profileId);
        if (seg.length === 4 && seg[3] === 'blob' && method === 'PUT') return handlePutBlob(req, res, ctx, profileId);
        if (seg.length === 4 && seg[3] === 'blob' && method === 'GET') return handleGetBlob(req, res, ctx, profileId);
        if (seg.length === 4 && seg[3] === 'lock' && method === 'POST') return handleLock(req, res, ctx, profileId);
        if (seg.length === 4 && seg[3] === 'unlock' && method === 'POST') return handleUnlock(req, res, ctx, profileId);
        if (seg.length === 4 && seg[3] === 'heartbeat' && method === 'POST') return handleHeartbeat(req, res, ctx, profileId);
      }
      return sendError(req, res, 405, 'method_not_allowed', 'method not allowed');
    }

    // /api/transfer...
    if (seg[1] === 'transfer') {
      if (seg.length === 2 && method === 'GET') return handleListTransfers(req, res, ctx);
      if (seg.length === 2 && method === 'POST') return handleCreateTransfer(req, res, ctx);
      if (seg.length === 3 && seg[2] === 'redeem' && method === 'POST') return handleRedeemTransfer(req, res, ctx);
      if (seg.length === 3 && method === 'DELETE') return handleCancelTransfer(req, res, ctx, seg[2]);
      if (seg.length === 4 && seg[3] === 'cancel' && method === 'POST') return handleCancelTransfer(req, res, ctx, seg[2]);
      return sendError(req, res, 405, 'method_not_allowed', 'method not allowed');
    }

    // /api/proxies...
    if (seg[1] === 'proxies') {
      if (seg.length === 2 && method === 'GET') {
        const rows = ctx.isAdmin
          ? db.prepare('SELECT * FROM proxies ORDER BY created_at').all()
          : db.prepare('SELECT * FROM proxies WHERE leader_id = ? ORDER BY created_at').all(ctx.leaderId);
        return sendJson(req, res, 200, { proxies: rows.map((r) => serializeProxy(ctx, r)) });
      }
      if (seg.length === 2 && method === 'POST') return handleCreateProxy(req, res, ctx);
      if (seg.length === 3 && method === 'GET') {
        const row = getTeamProxy(ctx, seg[2]);
        if (!row) return sendError(req, res, 404, 'not_found', 'proxy not found');
        return sendJson(req, res, 200, { proxy: serializeProxy(ctx, row) });
      }
      if (seg.length === 3 && (method === 'PUT' || method === 'PATCH')) {
        return handleUpdateProxy(req, res, ctx, seg[2]);
      }
      if (seg.length === 3 && method === 'DELETE') return handleDeleteProxy(req, res, ctx, seg[2]);
      return sendError(req, res, 405, 'method_not_allowed', 'method not allowed');
    }

    // /api/extensions...
    if (seg[1] === 'extensions') {
      if (seg.length === 2 && method === 'GET') {
        const rows = ctx.isAdmin
          ? db.prepare('SELECT * FROM extensions ORDER BY created_at').all()
          : db.prepare('SELECT * FROM extensions WHERE leader_id = ? ORDER BY created_at').all(ctx.leaderId);
        return sendJson(req, res, 200, { extensions: rows.map(serializeExtension) });
      }
      if (seg.length === 2 && method === 'POST') return handleCreateExtension(req, res, ctx);
      if (seg.length === 3 && method === 'GET') {
        const row = getTeamExtension(ctx, seg[2]);
        if (!row) return sendError(req, res, 404, 'not_found', 'extension not found');
        return sendJson(req, res, 200, { extension: serializeExtension(row) });
      }
      if (seg.length === 3 && (method === 'PUT' || method === 'PATCH')) {
        return handleUpdateExtension(req, res, ctx, seg[2]);
      }
      if (seg.length === 3 && method === 'DELETE') return handleDeleteExtension(req, res, ctx, seg[2]);
      return sendError(req, res, 405, 'method_not_allowed', 'method not allowed');
    }

    return sendError(req, res, 404, 'not_found', 'not found');
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      if (err && err.status) {
        return sendError(req, res, err.status, err.code || 'error', err.message);
      }
      console.error('[antidetect] unhandled error:', err);
      if (!res.headersSent) sendError(req, res, 500, 'internal_error', 'internal server error');
      else res.end();
    });
  });
  server.headersTimeout = 30 * 1000;
  server.requestTimeout = 120 * 1000;

  return {
    server,
    db,
    dataDir,
    blobsDir,
    config,
    listen(port = 0, host = '127.0.0.1') {
      return new Promise((resolve) => {
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => {
          try { db.close(); } catch { /* already closed */ }
          resolve();
        });
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    },
  };
}

// Precomputed at load so unknown-user logins pay the same scrypt cost.
const DUMMY_HASH = hashPassword(crypto.randomBytes(24).toString('hex'));

module.exports = { createApp, PERMISSIONS };
