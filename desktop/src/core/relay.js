'use strict';
const net = require('net');
const tls = require('tls');
const { tunnel } = require('./proxy');

/**
 * Local unauthenticated HTTP proxy relay on 127.0.0.1 that forwards through an
 * authenticated upstream (HTTP or SOCKS5). The fingerprint kernel's
 * --proxy-server does not support password auth, so the kernel points here:
 *   --proxy-server=http://127.0.0.1:<port>
 */
function startRelay(upstream, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((client) => handleClient(client, upstream, timeoutMs));
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        server,
        close: () => new Promise((r) => { server.close(() => r()); if (server.closeAllConnections) server.closeAllConnections(); }),
      });
    });
  });
}

function handleClient(client, upstream, timeoutMs) {
  client.on('error', () => client.destroy());
  let buf = Buffer.alloc(0);
  const onData = async (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const idx = buf.indexOf('\r\n\r\n');
    if (idx < 0) { if (buf.length > 65536) client.destroy(); return; }
    client.removeListener('data', onData);
    const head = buf.slice(0, idx).toString('latin1');
    const rest = buf.slice(idx + 4);
    const lines = head.split('\r\n');
    const m = lines[0].match(/^(\S+)\s+(\S+)\s+HTTP\/1\.[01]$/);
    if (!m) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const [, method, target] = m;
    try {
      if (method.toUpperCase() === 'CONNECT') {
        const { host, port } = splitAuthority(target, 443);
        const up = await tunnel(upstream, host, port, timeoutMs);
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length) up.write(rest);
        pipeBoth(client, up);
      } else {
        // Plain HTTP: Chromium REUSES proxy connections, so we must parse and
        // forward EACH request with auth injected — blind piping sends the
        // 2nd request without auth (407) or to the wrong origin (SOCKS5).
        await forwardHttpRequests(client, upstream, timeoutMs, buf);
      }
    } catch (e) {
      try { client.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n\r\nAntiDetect Browser relay: ${e.message}\r\n`); } catch {}
    }
  };
  client.on('data', onData);
}

/** Forward sequential HTTP requests on one client connection, one upstream
 *  connection per request, auth injected every time. */
async function forwardHttpRequests(client, upstream, timeoutMs, initial) {
  let buf = initial;
  const readMore = () => new Promise((resolve) => {
    const onData = (c) => { cleanup(); buf = Buffer.concat([buf, c]); resolve(true); };
    client.resume();
    const onEnd = () => { cleanup(); resolve(false); };
    const cleanup = () => { client.removeListener('data', onData); client.removeListener('end', onEnd); client.removeListener('close', onEnd); };
    client.on('data', onData); client.on('end', onEnd); client.on('close', onEnd);
  });
  while (!client.destroyed) {
    let idx = buf.indexOf('\r\n\r\n');
    while (idx < 0) { if (buf.length > 65536) { client.destroy(); return; } if (!await readMore()) return; idx = buf.indexOf('\r\n\r\n'); }
    const head = buf.slice(0, idx).toString('latin1');
    const lines = head.split('\r\n');
    const m = lines[0].match(/^(\S+)\s+(\S+)\s+HTTP\/1\.[01]$/);
    if (!m) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const [, method, target] = m;
    if (method.toUpperCase() === 'CONNECT') { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const cl = Number((head.match(/content-length:\s*(\d+)/i) || [])[1] || 0);
    while (buf.length < idx + 4 + cl) { if (!await readMore()) return; }
    const body = buf.slice(idx + 4, idx + 4 + cl);
    buf = buf.slice(idx + 4 + cl);
    const url = new URL(target);
    const host = url.hostname, port = Number(url.port || 80);
    let up;
    if (upstream.scheme === 'socks5') {
      up = await tunnel(upstream, host, port, timeoutMs);
      const headers = lines.slice(1).filter((l) => !/^proxy-/i.test(l) && !/^connection:/i.test(l));
      headers.push('Connection: close');
      up.write(`${method} ${url.pathname + url.search} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
    } else {
      up = await connectUpstream(upstream, timeoutMs);
      const headers = lines.slice(1).filter((l) => !/^proxy-authorization:/i.test(l) && !/^connection:/i.test(l) && !/^proxy-connection:/i.test(l));
      headers.push('Connection: close', 'Proxy-Connection: close');
      if (upstream.username) headers.push(`Proxy-Authorization: Basic ${Buffer.from(`${upstream.username}:${upstream.password}`).toString('base64')}`);
      up.write(`${method} ${target} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
    }
    if (body.length) up.write(body);
    client.pause(); // buffer any pipelined next request instead of dropping it
    await new Promise((resolve) => {
      let resp = Buffer.alloc(0); let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      up.on('data', (c) => {
        resp = Buffer.concat([resp, c]);
        if (!client.write(c)) { up.pause(); client.once('drain', () => up.resume()); }
        // Detect response completion (content-length / chunked terminator)
        // instead of waiting for upstream close — proxies often keep alive.
        const hi = resp.indexOf('\r\n\r\n');
        if (hi >= 0) {
          const head = resp.slice(0, hi).toString('latin1');
          const bodyLen = resp.length - (hi + 4);
          const clm = head.match(/content-length:\s*(\d+)/i);
          if (clm && bodyLen >= Number(clm[1])) finish();
          else if (/transfer-encoding:\s*chunked/i.test(head) && resp.slice(hi + 4).includes('\r\n0\r\n\r\n')) finish();
          else if (/^HTTP\/1\.[01] (204|304)/.test(head)) finish();
        }
        if (resp.length > 1048576) resp = resp.slice(-65536);
      });
      up.on('end', finish); up.on('close', finish);
      up.on('error', () => { try { client.write('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n'); } catch {} finish(); });
      setTimeout(finish, timeoutMs);
    });
    up.destroy();
    // Chromium may pipeline/reuse: loop for the next request on this socket.
    // If nothing more arrives promptly, readMore waits until client closes.
    if (buf.length === 0) {
      const more = await Promise.race([readMore(), new Promise((r) => setTimeout(() => r(false), 30000))]);
      if (!more) { client.end(); return; }
    }
  }
}
function connectUpstream(upstream, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = upstream.scheme === 'https'
      ? tls.connect({ host: upstream.host, port: upstream.port, servername: net.isIP(upstream.host) ? undefined : upstream.host })
      : net.connect(upstream.port, upstream.host);
    const t = setTimeout(() => { sock.destroy(); reject(new Error(`Proxy connect timeout after ${timeoutMs}ms`)); }, timeoutMs);
    sock.on('error', (e) => { clearTimeout(t); reject(e); });
    sock.on(upstream.scheme === 'https' ? 'secureConnect' : 'connect', () => { clearTimeout(t); resolve(sock); });
  });
}
function pipeBoth(a, b) {
  a.pipe(b); b.pipe(a);
  a.on('error', () => b.destroy());
  b.on('error', () => a.destroy());
  a.on('close', () => b.destroy());
  b.on('close', () => a.destroy());
}
function splitAuthority(target, defaultPort) {
  if (target.startsWith('[')) {
    const end = target.indexOf(']');
    const host = target.slice(1, end);
    const port = Number(target.slice(end + 1).replace(/^:/, '')) || defaultPort;
    return { host, port };
  }
  const ci = target.lastIndexOf(':');
  if (ci < 0) return { host: target, port: defaultPort };
  return { host: target.slice(0, ci), port: Number(target.slice(ci + 1)) || defaultPort };
}
module.exports = { startRelay, splitAuthority };
