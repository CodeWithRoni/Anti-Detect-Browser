'use strict';
const net = require('net');
const tls = require('tls');

/** Parse proxy strings: host:port | host:port:user:pass | scheme://user:pass@host:port | user:pass@host:port */
function parseProxy(input) {
  if (!input) return null;
  let s = String(input).trim();
  if (!s) return null;
  let scheme = 'http';
  const schemeMatch = s.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.+)$/);
  if (schemeMatch) {
    scheme = schemeMatch[1].toLowerCase();
    s = schemeMatch[2];
    if (scheme === 'socks5h') scheme = 'socks5';
    if (!['http', 'https', 'socks5'].includes(scheme)) throw new Error(`Unsupported proxy scheme: ${scheme}`);
  }
  let username = '', password = '';
  const at = s.lastIndexOf('@');
  if (at >= 0) {
    const cred = s.slice(0, at);
    s = s.slice(at + 1);
    const ci = cred.indexOf(':');
    if (ci >= 0) { username = decodeURIComponent(cred.slice(0, ci)); password = decodeURIComponent(cred.slice(ci + 1)); }
    else username = decodeURIComponent(cred);
  }
  // host may be [ipv6]
  let host, rest;
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) throw new Error('Invalid IPv6 proxy host');
    host = s.slice(1, end); rest = s.slice(end + 1).replace(/^:/, '');
  } else {
    const parts = s.split(':');
    host = parts[0]; rest = parts.slice(1).join(':');
    if (!username && parts.length >= 4) {
      // host:port:user:pass (password may contain colons)
      const port = parts[1];
      username = parts[2]; password = parts.slice(3).join(':');
      rest = port;
    } else if (!username && parts.length === 3) {
      throw new Error('Proxy format host:port:user requires a password (host:port:user:pass)');
    }
  }
  const port = Number(rest);
  if (!host) throw new Error('Proxy host is empty');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid proxy port: ${rest}`);
  return { scheme, host, port, username, password };
}

function formatProxy(p) {
  if (!p) return '';
  const auth = p.username ? `${encodeURIComponent(p.username)}${p.password ? ':' + encodeURIComponent(p.password) : ''}@` : '';
  const host = p.host.includes(':') ? `[${p.host}]` : p.host;
  return `${p.scheme}://${auth}${host}:${p.port}`;
}
function maskProxy(input) {
  try { const p = parseProxy(input); if (!p) return ''; if (p.password) p.password = '••••'; return formatProxy(p); }
  catch { return String(input || ''); }
}

/* ------------------------------------------------------------------ *
 * Error taxonomy. Every failure gets a stable `code`, a human message
 * that is never empty, and `short` (one-line summary used when both
 * protocol attempts fail). Codes:
 *   PROXY_DNS_FAIL          host name does not resolve
 *   PROXY_REFUSED           TCP connection refused
 *   PROXY_TCP_TIMEOUT       TCP connect never completed (firewall/drop)
 *   PROXY_NO_RESPONSE       TCP connected but proxy never replied
 *                           (classic IP-whitelist / wrong-protocol sign)
 *   PROXY_CLOSED            proxy closed/reset before replying
 *   PROXY_AUTH_FAILED       407 / SOCKS auth rejected
 *   PROXY_CONNECT_REJECTED  CONNECT / SOCKS connect refused with status
 *   PROXY_INVALID_RESPONSE  reply is not the expected protocol
 *   PROXY_TLS_FAILED        TLS to an https proxy failed
 *   PROXY_SERVICE_ERROR     tunnel worked, IP-check service failed
 *                           (HTTP error / empty body / bad JSON / timeout)
 *   PROXY_CHECK_FAILED      both protocol attempts failed (see .attempts)
 * ------------------------------------------------------------------ */
class ProxyError extends Error {
  constructor(code, message, { scheme = '', host = '', port = '', short = '', attempts = null, cause = null } = {}) {
    super(message && String(message).trim() ? message : 'Proxy check failed for an unknown reason');
    this.name = 'ProxyError';
    this.code = code;
    this.scheme = scheme;
    this.host = host;
    this.port = port;
    this.short = short || this.message;
    if (attempts) this.attempts = attempts;
    if (cause) this.cause = cause;
  }
}
const schemeLabel = (s) => (s === 'socks5' ? 'SOCKS5' : String(s || 'http').toUpperCase());
const where = (p) => `${p.host}:${p.port}`;

function proxyError(code, proxy, message, short) {
  return new ProxyError(code, message, { scheme: proxy.scheme, host: proxy.host, port: proxy.port, short });
}

/** Classify a raw socket error by phase. `state`: {connected, received} */
function classifySocketError(e, proxy, state = {}) {
  if (e instanceof ProxyError) return e;
  const code = (e && e.code) || '';
  const label = schemeLabel(proxy.scheme);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA') {
    return proxyError('PROXY_DNS_FAIL', proxy,
      `Proxy host not found: ${proxy.host} — check the host name (DNS lookup failed)`,
      'host not found (DNS)');
  }
  if (code === 'ECONNREFUSED') {
    return proxyError('PROXY_REFUSED', proxy,
      `Cannot connect to proxy ${where(proxy)} — connection refused. Check host/port; the proxy may be offline or not listening on that port`,
      'connection refused');
  }
  if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    if (!state.connected) {
      return proxyError('PROXY_TCP_TIMEOUT', proxy,
        `Connecting to proxy ${where(proxy)} timed out — the address did not answer at all. It may be offline, firewalled, or your IP is not whitelisted by the provider`,
        'connect timed out (no answer — offline, firewalled, or IP not whitelisted)');
    }
    return noResponseError(proxy, label);
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || /socket hang up/i.test(String(e && e.message))) {
    if (state.received) {
      return proxyError('PROXY_CLOSED', proxy,
        `Proxy ${where(proxy)} closed the connection mid-reply (${label}) — wrong proxy type (HTTP vs SOCKS5) or the provider dropped the session`,
        'closed the connection mid-reply');
    }
    return proxyError('PROXY_CLOSED', proxy,
      `Proxy ${where(proxy)} accepted then closed the connection without replying (${label}) — usually wrong proxy type (HTTP vs SOCKS5), or your IP is not whitelisted by the provider`,
      'closed without replying (wrong type or IP not whitelisted)');
  }
  if (/certificate|self.signed|TLS|SSL|handshake/i.test(String(e && e.message)) && proxy.scheme === 'https') {
    return proxyError('PROXY_TLS_FAILED', proxy,
      `TLS connection to https proxy ${where(proxy)} failed: ${e.message}`,
      `TLS failed: ${e.message}`);
  }
  const msg = String((e && e.message) || e || 'unknown network error');
  return proxyError(state.connected ? 'PROXY_CLOSED' : 'PROXY_TCP_TIMEOUT', proxy,
    `Proxy ${where(proxy)} (${label}) failed: ${msg}`, msg);
}

function noResponseError(proxy, label = schemeLabel(proxy.scheme), waitedMs = null) {
  const waited = waitedMs ? ` within ${Math.round(waitedMs / 1000)}s` : '';
  return proxyError('PROXY_NO_RESPONSE', proxy,
    `Proxy ${where(proxy)} accepted the connection but never replied to the ${label} request${waited}. This usually means your IP is not whitelisted by the proxy provider, or the proxy type is wrong (HTTP vs SOCKS5). Whitelist your current IP in the provider panel, or check the proxy type/port`,
    'no response (IP not whitelisted, or wrong proxy type)');
}
function closedNoReplyError(proxy) {
  const label = schemeLabel(proxy.scheme);
  return proxyError('PROXY_CLOSED', proxy,
    `Proxy ${where(proxy)} closed the connection without replying to the ${label} request — usually wrong proxy type (HTTP vs SOCKS5), or your IP is not whitelisted by the provider`,
    'closed without replying (wrong type or IP not whitelisted)');
}

/**
 * Open a TCP (or TLS, for https proxies) connection to the proxy itself.
 * Resolves once connected; rejects with a classified ProxyError. The
 * overall deadline covers connect + handshake: `deadline` (epoch ms)
 * and `silenceMs` cap how long we wait for the proxy to say anything.
 */
function connectToProxy(proxy, { timeoutMs = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    const state = { connected: false, received: false };
    const sock = proxy.scheme === 'https'
      ? tls.connect({ host: proxy.host, port: proxy.port, servername: net.isIP(proxy.host) ? undefined : proxy.host })
      : net.connect(proxy.port, proxy.host);
    let done = false;
    const fail = (e) => { if (!done) { done = true; clearTimeout(timer); sock.destroy(); reject(classifySocketError(e, proxy, state)); } };
    const timer = setTimeout(() => {
      fail(proxyError('PROXY_TCP_TIMEOUT', proxy,
        `Connecting to proxy ${where(proxy)} timed out after ${Math.round(timeoutMs / 1000)}s — the address did not answer. It may be offline, firewalled, or your IP is not whitelisted by the provider`,
        'connect timed out (no answer — offline, firewalled, or IP not whitelisted)'));
    }, timeoutMs);
    sock.on('error', fail);
    sock.on(proxy.scheme === 'https' ? 'secureConnect' : 'connect', () => {
      if (done) return;
      done = true; clearTimeout(timer);
      sock.removeAllListeners('error');
      state.connected = true;
      resolve(sock);
    });
  });
}

function socks5Connect(proxy, targetHost, targetPort, timeoutMs = 12000) {
  const started = Date.now();
  const deadline = started + timeoutMs;
  return (async () => {
    const sock = await connectToProxy(proxy, { timeoutMs });
    return new Promise((resolve, reject) => {
      let stage = 0; let buf = Buffer.alloc(0); let done = false; let received = false;
      const fail = (e) => {
        if (done) return;
        done = true; clearTimeout(timer); sock.destroy();
        reject(e instanceof ProxyError ? e : classifySocketError(e, proxy, { connected: true, received }));
      };
      const remain = Math.max(1, deadline - Date.now());
      const timer = setTimeout(() => {
        if (!received) fail(noResponseError(proxy, 'SOCKS5', timeoutMs));
        else fail(proxyError('PROXY_NO_RESPONSE', proxy,
          `SOCKS5 proxy ${where(proxy)} stopped replying mid-handshake — the provider may have dropped the session, or your IP is not whitelisted`,
          'stopped replying mid-handshake'));
      }, remain);
      sock.on('error', fail);
      sock.on('close', () => { if (!done) fail(received ? proxyError('PROXY_CLOSED', proxy,
        `SOCKS5 proxy ${where(proxy)} closed the connection mid-handshake`,
        'closed mid-handshake') : closedNoReplyError(proxy)); });
      sock.write(Buffer.from([0x05, 0x02, 0x00, 0x02])); // no-auth + user/pass
      sock.on('data', (chunk) => {
        if (done) return;
        received = true;
        buf = Buffer.concat([buf, chunk]);
        try {
          if (stage === 0) {
            if (buf.length < 2) return;
            if (buf[0] !== 0x05) return fail(proxyError('PROXY_INVALID_RESPONSE', proxy,
              `${where(proxy)} is not a SOCKS5 proxy — its greeting reply was invalid (first byte 0x${buf[0].toString(16)}). It is probably an HTTP proxy, or something else is listening on that port`,
              'not SOCKS5 (invalid greeting — probably HTTP)'));
            const method = buf[1]; buf = buf.slice(2);
            if (method === 0x02) {
              const u = Buffer.from(proxy.username || ''), pw = Buffer.from(proxy.password || '');
              sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([pw.length]), pw]));
              stage = 1;
            } else if (method === 0x00) { sendConnect(); }
            else if (method === 0xff) return fail(proxyError('PROXY_AUTH_FAILED', proxy,
              `SOCKS5 proxy ${where(proxy)} refused all authentication methods — it needs a username/password${proxy.username ? ' and rejected the one provided' : ' (none was provided)'}`,
              'authentication refused (no acceptable method)'));
            else return fail(proxyError('PROXY_INVALID_RESPONSE', proxy,
              `SOCKS5 proxy ${where(proxy)} chose an unsupported auth method (0x${method.toString(16)})`,
              'unsupported SOCKS5 auth method'));
          } else if (stage === 1) {
            if (buf.length < 2) return;
            if (buf[1] !== 0x00) return fail(proxyError('PROXY_AUTH_FAILED', proxy,
              `SOCKS5 authentication failed for ${where(proxy)} — wrong username/password`,
              'authentication failed (wrong username/password)'));
            buf = buf.slice(2); sendConnect();
          } else if (stage === 2) {
            if (buf.length < 4) return;
            if (buf[0] !== 0x05) return fail(proxyError('PROXY_INVALID_RESPONSE', proxy,
              `SOCKS5 proxy ${where(proxy)} sent an invalid connect reply`,
              'invalid SOCKS5 connect reply'));
            if (buf[1] !== 0x00) {
              const reasons = { 1: 'general failure', 2: 'connection not allowed by ruleset', 3: 'network unreachable', 4: 'host unreachable', 5: 'connection refused by target', 6: 'TTL expired', 7: 'command not supported', 8: 'address type not supported' };
              return fail(proxyError('PROXY_CONNECT_REJECTED', proxy,
                `SOCKS5 proxy ${where(proxy)} rejected the connection to ${targetHost}:${targetPort} (${reasons[buf[1]] || 'code ' + buf[1]})`,
                `connect rejected (${reasons[buf[1]] || 'code ' + buf[1]})`));
            }
            const atyp = buf[3];
            let need = 4;
            if (atyp === 0x01) need += 4 + 2;
            else if (atyp === 0x03) { if (buf.length < 5) return; need += 1 + buf[4] + 2; }
            else if (atyp === 0x04) need += 16 + 2;
            else return fail(proxyError('PROXY_INVALID_RESPONSE', proxy,
              `SOCKS5 proxy ${where(proxy)} sent a bad address type in its reply`,
              'bad address type in SOCKS5 reply'));
            if (buf.length < need) return;
            const extra = buf.slice(need);
            done = true; clearTimeout(timer);
            sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close');
            if (extra.length) sock.unshift(extra);
            resolve(sock);
          }
        } catch (e) { fail(e); }
      });
      function sendConnect() {
        stage = 2;
        let addr;
        if (net.isIPv4(targetHost)) addr = Buffer.concat([Buffer.from([0x01]), Buffer.from(targetHost.split('.').map(Number))]);
        else if (net.isIPv6(targetHost)) {
          const parts = targetHost.split(':'); const bytes = [];
          let groups = parts;
          const emptyIdx = parts.indexOf('');
          if (emptyIdx >= 0) {
            const left = parts.slice(0, emptyIdx).filter(Boolean), right = parts.slice(emptyIdx + 1).filter(Boolean);
            groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
          }
          for (const g of groups) { const v = parseInt(g || '0', 16); bytes.push(v >> 8, v & 0xff); }
          addr = Buffer.concat([Buffer.from([0x04]), Buffer.from(bytes)]);
        } else {
          const h = Buffer.from(targetHost);
          addr = Buffer.concat([Buffer.from([0x03, h.length]), h]);
        }
        const portBuf = Buffer.alloc(2); portBuf.writeUInt16BE(targetPort);
        sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addr, portBuf]));
      }
    });
  })();
}

function httpProxyConnect(proxy, targetHost, targetPort, timeoutMs = 12000) {
  const started = Date.now();
  const deadline = started + timeoutMs;
  return (async () => {
    const sock = await connectToProxy(proxy, { timeoutMs });
    return new Promise((resolve, reject) => {
      let buf = Buffer.alloc(0); let done = false; let received = false;
      const fail = (e) => {
        if (done) return;
        done = true; clearTimeout(timer); sock.destroy();
        reject(e instanceof ProxyError ? e : classifySocketError(e, proxy, { connected: true, received }));
      };
      const remain = Math.max(1, deadline - Date.now());
      const timer = setTimeout(() => {
        if (!received) fail(noResponseError(proxy, 'HTTP', timeoutMs));
        else fail(proxyError('PROXY_NO_RESPONSE', proxy,
          `HTTP proxy ${where(proxy)} stopped replying mid-handshake — the provider may have dropped the session, or your IP is not whitelisted`,
          'stopped replying mid-handshake'));
      }, remain);
      sock.on('error', fail);
      sock.on('close', () => { if (!done) fail(received ? proxyError('PROXY_CLOSED', proxy,
        `HTTP proxy ${where(proxy)} closed the connection before completing the CONNECT reply`,
        'closed before completing CONNECT reply') : closedNoReplyError(proxy)); });
      const authority = `${targetHost.includes(':') ? '[' + targetHost + ']' : targetHost}:${targetPort}`;
      let req = `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Connection: keep-alive\r\n`;
      if (proxy.username) req += `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n`;
      req += '\r\n';
      sock.write(req);
      sock.on('data', (chunk) => {
        if (done) return;
        received = true;
        buf = Buffer.concat([buf, chunk]);
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) {
          if (buf.length > 65536) return fail(proxyError('PROXY_INVALID_RESPONSE', proxy,
            `HTTP proxy ${where(proxy)} sent an oversized CONNECT response`,
            'oversized CONNECT response'));
          // Early protocol-mismatch detection: a SOCKS5 server answers with
          // binary, not "HTTP/". Don't wait for a header terminator.
          const head4 = buf.slice(0, 4).toString('latin1');
          if (buf.length >= 4 && head4 !== 'HTTP') {
            return fail(proxyError('PROXY_INVALID_RESPONSE', proxy,
              `${where(proxy)} is not an HTTP proxy — its reply to CONNECT was not HTTP. It is probably a SOCKS5 proxy, or something else is listening on that port`,
              'not HTTP (reply was not HTTP — probably SOCKS5)'));
          }
          return;
        }
        const head = buf.slice(0, idx).toString('latin1');
        const m = head.match(/^HTTP\/1\.[01] (\d{3})([^\r\n]*)/);
        if (!m) return fail(proxyError('PROXY_INVALID_RESPONSE', proxy,
          `${where(proxy)} is not an HTTP proxy — its reply to CONNECT was not a valid HTTP response. It is probably a SOCKS5 proxy, or something else is listening on that port`,
          'not HTTP (invalid CONNECT reply — probably SOCKS5)'));
        const status = Number(m[1]);
        if (status === 407) return fail(proxyError('PROXY_AUTH_FAILED', proxy,
          `Proxy authentication failed for ${where(proxy)} (HTTP 407) — wrong username/password${proxy.username ? '' : ' (none was provided)'}`,
          'authentication failed (HTTP 407, wrong username/password)'));
        if (status !== 200) return fail(proxyError('PROXY_CONNECT_REJECTED', proxy,
          `HTTP proxy ${where(proxy)} rejected CONNECT to ${targetHost}:${targetPort} with HTTP ${status}${(m[2] || '').trim() ? ' ' + m[2].trim() : ''}`,
          `CONNECT rejected (HTTP ${status})`));
        const extra = buf.slice(idx + 4);
        done = true; clearTimeout(timer);
        sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close');
        if (extra.length) sock.unshift(extra);
        resolve(sock);
      });
    });
  })();
}

/** Open a TCP tunnel to target through proxy (any supported scheme). */
async function tunnel(proxy, targetHost, targetPort, timeoutMs = 12000) {
  if (proxy.scheme === 'socks5') return socks5Connect(proxy, targetHost, targetPort, timeoutMs);
  return httpProxyConnect(proxy, targetHost, targetPort, timeoutMs);
}

/* IP-check services, richest first so one tunnel usually gives country
 * too. Service-level failures fall through to the next endpoint. */
const CHECK_ENDPOINTS = [
  { url: 'https://ipwho.is/', parse: (j) => j && j.success !== false && j.ip ? { ip: j.ip, country: j.country || '', countryCode: j.country_code || '', city: j.city || '', region: j.region || '', isp: (j.connection && (j.connection.isp || j.connection.org)) || '', latitude: j.latitude, longitude: j.longitude, timezone: (j.timezone && j.timezone.id) || '' } : null },
  { url: 'https://ipapi.co/json/', parse: (j) => j && j.ip ? { ip: j.ip, country: j.country_name || '', countryCode: j.country_code || '', city: j.city || '', region: j.region || '', isp: j.org || '', latitude: j.latitude, longitude: j.longitude, timezone: j.timezone || '' } : null },
  { url: 'https://api64.ipify.org?format=json', parse: (j) => j && j.ip ? { ip: j.ip, country: '', countryCode: '', city: '', region: '', isp: '' } : null },
  { url: 'http://ip-api.com/json/?fields=status,message,country,countryCode,regionName,city,isp,query,lat,lon,timezone', parse: (j) => j && j.status === 'success' ? { ip: j.query, country: j.country || '', countryCode: j.countryCode || '', city: j.city || '', region: j.regionName || '', isp: j.isp || '', latitude: j.lat, longitude: j.lon, timezone: j.timezone || '' } : null },
];

function serviceError(proxy, message, short) {
  return proxyError('PROXY_SERVICE_ERROR', proxy, message, short || message);
}

/**
 * Fetch one check-service URL through the proxy.
 * `deadline` bounds the whole fetch; `silenceMs` caps how long the proxy
 * handshake itself may stay silent (whitelist detection).
 */
async function fetchViaProxy(proxy, urlStr, { deadline, silenceMs = 12000, serviceMs = 8000 } = {}) {
  const url = new URL(urlStr);
  const isHttps = url.protocol === 'https:';
  const port = Number(url.port || (isHttps ? 443 : 80));
  const remain = () => Math.max(1, Math.min(serviceMs, deadline - Date.now()));
  const handshakeMs = () => Math.max(1, Math.min(silenceMs, deadline - Date.now()));
  let sock;
  if (isHttps || proxy.scheme === 'socks5') {
    sock = await tunnel(proxy, url.hostname, port, handshakeMs());
  } else {
    // plain HTTP target through HTTP proxy: absolute-form request
    sock = await connectToProxy(proxy, { timeoutMs: handshakeMs() });
    let req = `GET ${urlStr} HTTP/1.1\r\nHost: ${url.host}\r\nUser-Agent: AntiDetect-Browser/2.1\r\nAccept: application/json\r\nConnection: close\r\n`;
    if (proxy.username) req += `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n`;
    sock.write(req + '\r\n');
    return readHttpJson(sock, proxy, urlStr, remain());
  }
  if (isHttps) {
    sock = await new Promise((resolve, reject) => {
      const t = setTimeout(() => { sock.destroy(); reject(serviceError(proxy,
        `Proxy tunnel to ${url.hostname} opened, but the secure (TLS) connection to the IP-check service timed out — the proxy may block or break HTTPS to that service`,
        'TLS to check service timed out')); }, remain());
      const ts = tls.connect({ socket: sock, servername: url.hostname }, () => { clearTimeout(t); resolve(ts); });
      ts.on('error', (e) => { clearTimeout(t); reject(serviceError(proxy,
        `Proxy tunnel to ${url.hostname} opened, but TLS to the IP-check service failed (${e.message}) — the proxy may intercept or block HTTPS`,
        `TLS to check service failed (${e.message})`)); });
    });
  }
  sock.write(`GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\nUser-Agent: AntiDetect-Browser/2.1\r\nAccept: application/json\r\nConnection: close\r\n\r\n`);
  return readHttpJson(sock, proxy, urlStr, remain());
}

function readHttpJson(sock, proxy, urlStr, timeoutMs) {
  const serviceHost = (() => { try { return new URL(urlStr).host; } catch { return 'IP-check service'; } })();
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0); let settled = false;
    const fail = (e) => { if (!settled) { settled = true; clearTimeout(t); sock.destroy(); reject(e); } };
    const t = setTimeout(() => fail(serviceError(proxy,
      `Proxy connected, but the IP-check service (${serviceHost}) did not answer in time through this proxy`,
      'check service timed out through proxy')), timeoutMs);
    sock.on('data', (c) => {
      data = Buffer.concat([data, c]);
      if (data.length > 262144) fail(serviceError(proxy,
        `IP-check service (${serviceHost}) sent an unexpectedly large response through this proxy`,
        'check service response too large'));
    });
    sock.on('error', (e) => {
      // A 407 to a plain-HTTP absolute-form request arrives as a normal
      // response, handled on close. Socket errors here are service-level:
      // the tunnel already proved the proxy itself answers.
      fail(serviceError(proxy,
        `Connection through the proxy to the IP-check service (${serviceHost}) broke: ${e.message}`,
        `check service connection broke (${e.message})`));
    });
    sock.on('close', () => {
      if (settled) return;
      settled = true; clearTimeout(t);
      const raw = data.toString('utf8');
      if (!raw.trim()) {
        return reject(serviceError(proxy,
          `Proxy connected, but the IP-check service (${serviceHost}) returned an empty response through this proxy`,
          'check service returned an empty response'));
      }
      const headEnd = raw.indexOf('\r\n\r\n');
      const head = headEnd >= 0 ? raw.slice(0, headEnd) : '';
      const status = (head.match(/^HTTP\/1\.[01] (\d{3})/) || [])[1];
      if (status === '407') {
        return reject(proxyError('PROXY_AUTH_FAILED', proxy,
          `Proxy authentication failed for ${where(proxy)} (HTTP 407) — wrong username/password${proxy.username ? '' : ' (none was provided)'}`,
          'authentication failed (HTTP 407, wrong username/password)'));
      }
      if (status && status !== '200') {
        return reject(serviceError(proxy,
          `IP-check service (${serviceHost}) answered HTTP ${status} through this proxy`,
          `check service answered HTTP ${status}`));
      }
      let body = headEnd >= 0 ? raw.slice(headEnd + 4) : raw;
      if (/transfer-encoding:\s*chunked/i.test(head)) body = dechunk(body);
      if (!body.trim()) {
        return reject(serviceError(proxy,
          `Proxy connected, but the IP-check service (${serviceHost}) returned an empty response through this proxy`,
          'check service returned an empty response'));
      }
      try { resolve(JSON.parse(body.trim())); }
      catch {
        const snippet = body.trim().replace(/\s+/g, ' ').slice(0, 80);
        reject(serviceError(proxy,
          `IP-check service (${serviceHost}) returned data that is not valid JSON through this proxy${snippet ? `: "${snippet}"` : ''}`,
          'check service returned invalid data'));
      }
    });
  });
}

/* Tunnel-level failures repeat on every endpoint, so stop and let the
 * other protocol be tried. Service errors and per-target CONNECT
 * rejections may be endpoint-specific, so try the next service. */
const FATAL_FOR_ATTEMPT = new Set([
  'PROXY_DNS_FAIL', 'PROXY_REFUSED', 'PROXY_TCP_TIMEOUT', 'PROXY_NO_RESPONSE',
  'PROXY_CLOSED', 'PROXY_AUTH_FAILED', 'PROXY_INVALID_RESPONSE', 'PROXY_TLS_FAILED',
]);

async function checkProxyOnce(proxy, { deadline, endpoints, silenceMs, endpointMs }) {
  const started = Date.now();
  let lastErr = null;
  for (const ep of endpoints) {
    const remain = deadline - Date.now();
    if (remain < 500) break;
    try {
      const json = await fetchViaProxy(proxy, ep.url, {
        deadline, silenceMs, serviceMs: endpointMs,
      });
      const info = ep.parse(json);
      if (info && info.ip) {
        if (!info.country && deadline - Date.now() > 1500) {
          // best-effort geo for the exit IP (through the same proxy)
          try {
            const g = await fetchViaProxy(proxy, `https://ipwho.is/${info.ip}`, {
              deadline: Math.min(deadline, Date.now() + 4000), silenceMs,
            });
            if (g && g.success !== false) {
              info.country = g.country || ''; info.countryCode = g.country_code || '';
              info.city = g.city || ''; info.region = g.region || '';
              info.isp = (g.connection && (g.connection.isp || g.connection.org)) || '';
              if (g.latitude != null) info.latitude = g.latitude;
              if (g.longitude != null) info.longitude = g.longitude;
              if (g.timezone && g.timezone.id) info.timezone = g.timezone.id;
            }
          } catch {}
        }
        return { ...info, latencyMs: Date.now() - started, scheme: proxy.scheme, normalizedProxy: formatProxy(proxy) };
      }
      lastErr = serviceError(proxy,
        'IP-check service answered through this proxy but returned no exit IP',
        'check service returned no exit IP');
    } catch (e) {
      lastErr = e instanceof ProxyError ? e : classifySocketError(e, proxy, {});
      if (FATAL_FOR_ATTEMPT.has(lastErr.code)) break;
    }
  }
  throw lastErr || serviceError(proxy, 'Proxy check failed — no IP-check service answered through this proxy', 'no check service answered');
}

/**
 * Check proxy like ixBrowser: exit IP + country/city/ISP + latency.
 * Tries the entered protocol first, then the other (HTTP <-> SOCKS5),
 * because users commonly paste host:port:user:pass without knowing the
 * type. `timeoutMs` is the TOTAL budget for both attempts (default
 * 30s); a silent proxy is declared after `silenceMs` (default 12s).
 * On total failure the error reports BOTH attempts, e.g.
 * "HTTP: no response (IP not whitelisted…); SOCKS5: no response (…)".
 */
async function checkProxy(input, { timeoutMs = 30000, endpoints = CHECK_ENDPOINTS, autoDetect = true, silenceMs = 12000, endpointMs = 8000 } = {}) {
  const proxy = typeof input === 'string' ? parseProxy(input) : input;
  if (!proxy) throw new Error('No proxy configured — enter host:port:user:pass');
  const total = Math.max(1000, timeoutMs);
  const overallDeadline = Date.now() + total;
  // First attempt gets the larger share; a fast failure leaves the rest
  // of the budget to the second protocol.
  const firstDeadline = autoDetect
    ? Math.min(overallDeadline, Date.now() + Math.max(800, Math.floor(total * 0.6)))
    : overallDeadline;
  try {
    return await checkProxyOnce(proxy, { deadline: firstDeadline, endpoints, silenceMs, endpointMs });
  } catch (firstErr) {
    if (!autoDetect) throw firstErr;
    const altScheme = proxy.scheme === 'socks5' ? 'http' : 'socks5';
    const alt = { ...proxy, scheme: altScheme };
    const secondDeadline = overallDeadline;
    try {
      const r = await checkProxyOnce(alt, { deadline: secondDeadline, endpoints, silenceMs, endpointMs });
      return { ...r, detectedScheme: altScheme };
    } catch (secondErr) {
      const attempts = [
        { scheme: proxy.scheme, code: firstErr.code || 'PROXY_CHECK_FAILED', message: firstErr.short || firstErr.message },
        { scheme: altScheme, code: secondErr.code || 'PROXY_CHECK_FAILED', message: secondErr.short || secondErr.message },
      ];
      const sameCode = attempts[0].code === attempts[1].code;
      throw new ProxyError(
        sameCode ? attempts[0].code : 'PROXY_CHECK_FAILED',
        `Proxy check failed for ${where(proxy)} — ${schemeLabel(proxy.scheme)}: ${attempts[0].message}; ${schemeLabel(altScheme)}: ${attempts[1].message}. Check host/port/username/password and proxy type, and make sure your current IP is whitelisted in the provider panel`,
        { scheme: proxy.scheme, host: proxy.host, port: proxy.port, attempts, short: attempts.map((a) => `${schemeLabel(a.scheme)}: ${a.message}`).join('; ') },
      );
    }
  }
}
function dechunk(body) {
  let out = '', rest = body;
  while (rest.length) {
    const nl = rest.indexOf('\r\n'); if (nl < 0) break;
    const size = parseInt(rest.slice(0, nl), 16);
    if (!size) break;
    out += rest.slice(nl + 2, nl + 2 + size);
    rest = rest.slice(nl + 2 + size + 2);
  }
  return out;
}
/** Dynamic proxy extraction: GET url, first non-empty line is the proxy. */
async function fetchDynamicProxy(url, { fetchImpl = globalThis.fetch } = {}) {
  if (!url) throw new Error('Dynamic proxy URL is empty');
  let res;
  try { res = await fetchImpl(url, { headers: { 'User-Agent': 'AntiDetect-Browser/2.0' } }); }
  catch (e) { throw new Error(`Dynamic proxy fetch failed: ${e.message}`); }
  if (!res.ok) throw new Error(`Dynamic proxy fetch failed: HTTP ${res.status}`);
  const text = await res.text();
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) throw new Error('Dynamic proxy response was empty');
  // some providers return JSON {proxy:"..."} or {ip,port,...}
  let candidate = line;
  if (line.startsWith('{')) {
    try {
      const j = JSON.parse(text);
      candidate = j.proxy || (j.ip && j.port ? `${j.ip}:${j.port}${j.username ? `:${j.username}:${j.password || ''}` : ''}` : line);
    } catch {}
  }
  const parsed = parseProxy(candidate);
  if (!parsed) throw new Error(`Dynamic proxy response is not a proxy: ${line.slice(0, 80)}`);
  return formatProxy(parsed);
}
module.exports = {
  parseProxy, formatProxy, maskProxy, socks5Connect, httpProxyConnect, tunnel,
  checkProxy, fetchDynamicProxy, CHECK_ENDPOINTS, ProxyError, classifySocketError,
};
