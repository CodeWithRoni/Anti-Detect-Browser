'use strict';
const http = require('http');
const { parseProxy } = require('./proxy');
/**
 * Local automation API on 127.0.0.1 (configurable port + API key).
 * Handlers injected by main: {store, launch(id), stop(id), runningInfo(id),
 * cookies: {list(id), set(id, cookies)}}. See README for curl examples.
 *
 * Hardening (the API is reachable by any local process, and by web pages
 * trying CSRF / DNS-rebinding against 127.0.0.1):
 *  - Any request carrying an Origin header is rejected (browsers always
 *    send Origin on cross-origin requests; CLI/automation clients don't),
 *    even when no API key is configured.
 *  - The Host header must be a loopback name/address, which defeats
 *    DNS-rebinding (attacker domain resolving to 127.0.0.1).
 *  - Invalid JSON bodies are a 400, never a silently-created blank profile.
 *  - Client-supplied id/number/deletedAt are ignored on create/patch.
 *  - Proxy strings are validated with parseProxy before they are stored.
 */
function isLoopbackHost(hostHeader) {
  if (!hostHeader) return false;
  let host = String(hostHeader).trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end < 0) return false;
    host = host.slice(1, end);
  } else {
    host = host.split(':')[0];
  }
  host = host.replace(/\.$/, '');
  if (host === 'localhost' || host === '::1') return true;
  const m = host.match(/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  return !!m && m.slice(1).every((octet) => Number(octet) <= 255);
}
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}
/** Strip server-owned identity fields a client must not set. */
function sanitizeInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Request body must be a JSON object');
  }
  const { id: _id, number: _number, deletedAt: _deletedAt, createdAt: _createdAt, ...rest } = body;
  return rest;
}
function validateProxyField(input, { required = false } = {}) {
  if (input.proxy === undefined) {
    if (required) throw httpError(400, 'proxy is required');
    return;
  }
  if (typeof input.proxy !== 'string') throw httpError(400, 'proxy must be a string');
  if (!input.proxy.trim()) {
    if (required) throw httpError(400, 'proxy is required');
    return; // empty = direct / clear, allowed for profiles
  }
  try { parseProxy(input.proxy); } catch (e) { throw httpError(400, e.message); }
}
function createLocalApi({ store, launch, stop, runningInfo = () => null, cookies, apiKey = '' }) {
  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };
    try {
      // CSRF / DNS-rebinding guards run before auth and before body read,
      // and apply even when apiKey is empty.
      if (req.headers.origin) return send(403, { error: 'Requests with an Origin header are not allowed' });
      if (!isLoopbackHost(req.headers.host)) return send(403, { error: 'Host header must be a loopback address' });
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathName = url.pathname.replace(/\/+$/, '') || '/';
      if (apiKey) {
        const given = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (given !== apiKey) return send(401, { error: 'Invalid or missing API key (X-Api-Key header)' });
      }
      const body = await readBody(req);
      const seg = pathName.split('/').filter(Boolean); // ['api','v1',...]
      if (seg[0] !== 'api' || seg[1] !== 'v1') return send(404, { error: 'Use /api/v1/...' });
      const rest = seg.slice(2);
      const profileView = (p) => ({ ...p, running: !!runningInfo(p.id), cdp: runningInfo(p.id) });

      if (rest[0] === 'profiles') {
        if (rest.length === 1 && req.method === 'GET') {
          const deleted = url.searchParams.get('deleted') === '1';
          return send(200, { profiles: store.listProfiles({ deleted }).map(profileView) });
        }
        if (rest.length === 1 && req.method === 'POST') {
          const input = sanitizeInput(body);
          validateProxyField(input);
          return send(201, { profile: profileView(store.createProfile(input)) });
        }
        const id = decodeURIComponent(rest[1] || '');
        const profile = store.getProfile(id);
        if (!profile) return send(404, { error: 'Profile not found' });
        if (rest.length === 2 && req.method === 'GET') return send(200, { profile: profileView(profile) });
        if (rest.length === 2 && (req.method === 'PATCH' || req.method === 'PUT')) {
          const input = sanitizeInput(body);
          validateProxyField(input);
          return send(200, { profile: profileView(store.updateProfile(id, input)) });
        }
        if (rest.length === 2 && req.method === 'DELETE') {
          // Stop the browser first so its files are not locked / orphaned
          // and it does not keep running after the profile is gone.
          if (typeof stop === 'function') await stop(id);
          const permanent = url.searchParams.get('permanent') === '1';
          return send(200, { ok: permanent ? store.permanentDelete(id) : store.deleteProfile(id) });
        }
        if (rest[2] === 'open' && req.method === 'POST') {
          await launch(id);
          return send(200, { ok: true, profile: profileView(store.getProfile(id)), cdp: runningInfo(id) });
        }
        if (rest[2] === 'close' && req.method === 'POST') {
          return send(200, { ok: typeof stop === 'function' ? await stop(id) : false });
        }
        if (rest[2] === 'clone' && req.method === 'POST') {
          return send(201, { profile: profileView(store.cloneProfile(id)) });
        }
        if (rest[2] === 'cookies' && req.method === 'GET') {
          return send(200, { cookies: cookies.list(id) });
        }
        if (rest[2] === 'cookies' && req.method === 'POST') {
          const list = Array.isArray(body) || typeof body === 'string' ? body : body.cookies;
          if (list === undefined) throw httpError(400, 'Expected {"cookies":[...]} or a cookie array/text');
          return send(200, { ok: true, count: cookies.set(id, list) });
        }
      }
      if (rest[0] === 'groups' && req.method === 'GET') return send(200, { groups: store.listGroups() });
      if (rest[0] === 'groups' && req.method === 'POST') return send(201, { groups: store.addGroup(sanitizeInput(body).name) });
      if (rest[0] === 'proxies') {
        if (rest.length === 1 && req.method === 'GET') return send(200, { proxies: store.listProxies() });
        if (rest.length === 1 && req.method === 'POST') {
          const input = sanitizeInput(body);
          validateProxyField(input, { required: true });
          return send(201, { proxy: store.addProxy(input) });
        }
        const pid = decodeURIComponent(rest[1] || '');
        if (req.method === 'DELETE') return send(200, { ok: store.deleteProxy(pid) });
        if (req.method === 'PATCH' || req.method === 'PUT') {
          if (!store.listProxies().some((px) => px.id === pid)) return send(404, { error: 'Proxy not found' });
          const input = sanitizeInput(body);
          validateProxyField(input, { required: input.proxy !== undefined });
          return send(200, { proxy: store.updateProxy(pid, input) });
        }
      }
      if (rest[0] === 'extensions' && req.method === 'GET') return send(200, { extensions: store.listExtensions() });
      return send(404, { error: `No route ${req.method} ${pathName}` });
    } catch (e) {
      return send(e.status || 400, { error: e.message });
    }
  });
  return {
    server,
    listen(port) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server.address().port));
      });
    },
    close() { return new Promise((r) => server.close(() => r())); },
  };
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let tooLarge = false;
    req.on('data', (c) => {
      data += c;
      if (data.length > 5 * 1024 * 1024 && !tooLarge) {
        tooLarge = true;
        reject(httpError(413, 'Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (!data.trim()) return resolve({});
      try { resolve(JSON.parse(data)); }
      catch { reject(httpError(400, 'Invalid JSON body')); }
    });
    req.on('error', () => { if (!tooLarge) reject(httpError(400, 'Could not read request body')); });
  });
}
module.exports = { createLocalApi, isLoopbackHost };
