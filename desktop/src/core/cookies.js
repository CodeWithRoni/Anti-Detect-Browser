'use strict';
const fs = require('fs');
const path = require('path');

const SAME_SITE = {
  strict: 'Strict', lax: 'Lax', none: 'None',
  no_restriction: 'None', 'no-restriction': 'None', // Chrome export spelling
  // 'unspecified' intentionally omitted
};
function parseExpiry(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  let n;
  if (typeof raw === 'string' && !/^-?\d+(\.\d+)?$/.test(raw.trim())) {
    const parsed = Date.parse(raw); // ISO / RFC date string
    if (Number.isNaN(parsed)) return null;
    n = parsed / 1000;
  } else {
    n = Number(raw); // number or numeric string (seconds or ms epoch)
  }
  if (!Number.isFinite(n) || n <= 0) return null; // -1/0 = session cookie
  return n > 1e12 ? Math.floor(n / 1000) : n; // ms epoch -> s
}
/**
 * Parse cookie text: Netscape cookies.txt and/or Name=Value pairs.
 *  - Netscape: domain<TAB>includeSubdomains<TAB>path<TAB>secure<TAB>expiry<TAB>name<TAB>value
 *    (also the space-separated variant, and `#HttpOnly_` prefixed lines)
 *  - Name=Value: one per line or `a=1; b=2` Cookie-header style, with
 *    optional Set-Cookie attributes (domain=, path=, expires=, secure,
 *    httponly, samesite=) and an optional leading domain (`example.com a=1`).
 * Bare Name=Value pairs get `defaultDomain` ('' when unknown).
 * Returns raw cookie objects; run through normalizeCookies for CDP shape.
 */
function parseCookieText(text, defaultDomain = '') {
  const cookies = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) { httpOnly = true; line = line.slice('#HttpOnly_'.length); }
    else if (line.startsWith('#')) continue; // comment / Netscape header
    // Netscape format: 7 tab-separated fields (value may contain tabs).
    let fields = line.split('\t');
    if (fields.length < 7) {
      const spaced = line.split(/\s+/);
      if (spaced.length >= 7 && /^(true|false)$/i.test(spaced[1]) && /^(true|false)$/i.test(spaced[3])
        && /^-?\d+$/.test(spaced[4])) fields = spaced;
    }
    if (fields.length >= 7 && /^(true|false)$/i.test(fields[1].trim()) && /^(true|false)$/i.test(fields[3].trim())) {
      const [domain, includeSub, pathPart, secure, expiry, name] = fields.map((f) => f.trim());
      const value = fields.slice(6).join('\t');
      if (name) {
        cookies.push({
          name, value, domain, path: pathPart || '/',
          secure: /^true$/i.test(secure), httpOnly,
          hostOnly: !/^true$/i.test(includeSub),
          expires: expiry,
        });
      }
      continue;
    }
    // Name=Value form.
    let domain = defaultDomain || '';
    const domainPrefix = line.match(/^([a-z0-9.-]+\.[a-z]{2,})\s+(?=[^=\s;]+=)/i);
    if (domainPrefix) { domain = domainPrefix[1]; line = line.slice(domainPrefix[0].length); }
    let current = null;
    for (const part of line.split(';')) {
      const seg = part.trim();
      if (!seg) continue;
      const eq = seg.indexOf('=');
      const key = (eq >= 0 ? seg.slice(0, eq) : seg).trim();
      const value = eq >= 0 ? seg.slice(eq + 1).trim() : '';
      const lower = key.toLowerCase();
      if (current && ['domain', 'path', 'expires', 'max-age', 'samesite'].includes(lower) && eq >= 0) {
        if (lower === 'domain') current.domain = value;
        else if (lower === 'path') current.path = value || '/';
        else if (lower === 'expires') current.expires = value;
        else if (lower === 'max-age') current.expires = Math.floor(Date.now() / 1000) + Number(value || 0);
        else if (lower === 'samesite') current.sameSite = value;
      } else if (current && (lower === 'secure' || lower === 'httponly') && eq < 0) {
        if (lower === 'secure') current.secure = true; else current.httpOnly = true;
      } else if (eq > 0 && key) {
        current = { name: key, value, domain, path: '/', secure: false, httpOnly };
        cookies.push(current);
      }
    }
  }
  return cookies;
}
/**
 * Normalize imported cookies to CDP shape. Input may be a JSON array,
 * {cookies:[...]}, a JSON string, or cookie text (Netscape / Name=Value).
 * `opts` may be a default domain string or {domain} for bare Name=Value.
 */
function normalizeCookies(input, opts = {}) {
  const defaultDomain = typeof opts === 'string' ? opts : (opts.domain || '');
  let arr = null;
  if (typeof input === 'string') {
    const text = input.trim();
    if (text.startsWith('[') || text.startsWith('{')) {
      try { return normalizeCookies(JSON.parse(text), opts); } catch { /* fall through to text parsing */ }
    }
    arr = parseCookieText(text, defaultDomain);
    if (!arr.length) throw new Error('No cookies found: expected a JSON array, {"cookies":[...]}, Netscape cookies.txt, or Name=Value pairs');
    // Text cookies may legitimately have no domain yet (bare Name=Value);
    // keep them instead of dropping them like domain-less JSON entries.
    return arr.filter((c) => c && c.name).map((c) => normalizeOne(c));
  }
  arr = Array.isArray(input) ? input : (input && Array.isArray(input.cookies) ? input.cookies : null);
  if (!arr && input && typeof input.cookies === 'string') return normalizeCookies(input.cookies, opts);
  if (!arr) throw new Error('Cookie file must be a JSON array, {"cookies":[...]}, Netscape cookies.txt, or Name=Value pairs');
  // Domain-less entries are kept (bare Name=Value imports persist in the
  // jar; injection simply skips what CDP rejects).
  return arr.filter((c) => c && c.name).map((c) => normalizeOne(c));
}
function normalizeOne(c) {
  let domain = c.domain || '';
  if (!domain && c.url) { try { domain = new URL(c.url).hostname; } catch { domain = ''; } }
  const out = {
    name: String(c.name),
    value: String(c.value ?? ''),
    domain: String(domain || ''),
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
  // Preserve host-only vs domain-cookie semantics as far as the stored
  // jar can: hostOnly cookies carry the bare host (no leading dot),
  // domain cookies the dotted domain.
  if (c.hostOnly !== undefined && c.hostOnly !== null) {
    out.hostOnly = !!c.hostOnly;
    if (out.hostOnly) out.domain = out.domain.replace(/^\./, '');
    else if (out.domain && !out.domain.startsWith('.')) out.domain = '.' + out.domain;
  }
  const exp = parseExpiry(c.expires ?? c.expirationDate ?? c.expiry);
  if (exp) out.expires = exp;
  if (c.sameSite) {
    const mapped = SAME_SITE[String(c.sameSite).trim().toLowerCase()];
    if (mapped) { out.sameSite = mapped; if (mapped === 'None') out.secure = true; }
  }
  return out;
}
function saveCookies(file, cookies) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cookies, null, 2));
}
function loadCookies(file) {
  try { return normalizeCookies(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}

/** Minimal CDP client over the built-in WebSocket (Node >= 22 / Electron). */
async function cdpCall(wsUrl, method, params = {}, timeoutMs = 10000) {
  if (typeof WebSocket === 'undefined') throw new Error('WebSocket not available in this runtime');
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error(`CDP ${method} timeout`)); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id !== 1) return;
      clearTimeout(timer); try { ws.close(); } catch {}
      if (msg.error) reject(new Error(`CDP ${method}: ${msg.error.message}`));
      else resolve(msg.result);
    };
    ws.onerror = (e) => { clearTimeout(timer); reject(new Error(`CDP connection failed: ${e.message || 'error'}`)); };
  });
}
async function waitForDebugPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || targets[0];
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch (e) { lastErr = e; }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Browser debugging port ${port} did not come up: ${lastErr ? lastErr.message : 'no page target'}`);
}
async function injectCookies(debugPort, cookies) {
  if (!cookies.length) return 0;
  const wsUrl = await waitForDebugPort(debugPort);
  await cdpCall(wsUrl, 'Network.enable');
  // one-by-one: a single invalid cookie must not fail the whole jar
  let ok = 0;
  for (const c of cookies) {
    // CDP Network.setCookie has no hostOnly parameter; the dotted/bare
    // domain already encodes it, so strip the stored-jar-only field.
    const { hostOnly: _hostOnly, ...param } = c;
    try { const r = await cdpCall(wsUrl, 'Network.setCookie', param); if (!r || r.success !== false) ok++; } catch {}
  }
  return ok;
}
async function exportCookiesViaCdp(debugPort) {
  const wsUrl = await waitForDebugPort(debugPort);
  await cdpCall(wsUrl, 'Network.enable');
  const result = await cdpCall(wsUrl, 'Network.getAllCookies');
  return normalizeCookies(result.cookies || []);
}
/** Cookie editor logic over the stored jar (pure). */
function cookieKey(c) { return `${c.domain}|${c.path || '/'}|${c.name}`; }
function upsertCookie(cookies, cookie) {
  const [normalized] = normalizeCookies([cookie]);
  if (!normalized || !normalized.domain) throw new Error('Cookie needs name and domain');
  const out = cookies.filter((c) => cookieKey(c) !== cookieKey(normalized));
  out.push(normalized);
  return out;
}
function deleteCookie(cookies, key) { return cookies.filter((c) => cookieKey(c) !== key); }
module.exports = { normalizeCookies, parseCookieText, saveCookies, loadCookies, injectCookies, exportCookiesViaCdp, cookieKey, upsertCookie, deleteCookie, cdpCall, waitForDebugPort };
