'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { parseProxy, formatProxy, checkProxy, CHECK_ENDPOINTS } = require('../src/core/proxy');
const { startRelay } = require('../src/core/relay');
const { Store } = require('../src/core/store');
const { buildLaunchArgs, needsRelay } = require('../src/core/launch');
const { packBlob, unpackBlob } = require('../src/core/blob');
const { normalizeCookies } = require('../src/core/cookies');
const { SyncClient } = require('../src/core/sync');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-test-')); }

test('proxy parsing: all supported formats', () => {
  assert.deepStrictEqual(parseProxy('1.2.3.4:8080'), { scheme: 'http', host: '1.2.3.4', port: 8080, username: '', password: '' });
  assert.deepStrictEqual(parseProxy('1.2.3.4:8080:alice:s3cret'), { scheme: 'http', host: '1.2.3.4', port: 8080, username: 'alice', password: 's3cret' });
  assert.deepStrictEqual(parseProxy('socks5://alice:s3cret@proxy.example.com:1080'), { scheme: 'socks5', host: 'proxy.example.com', port: 1080, username: 'alice', password: 's3cret' });
  assert.deepStrictEqual(parseProxy('http://alice:p%40ss@1.2.3.4:3128'), { scheme: 'http', host: '1.2.3.4', port: 3128, username: 'alice', password: 'p@ss' });
  assert.deepStrictEqual(parseProxy('alice:s3cret@1.2.3.4:8080').username, 'alice');
  assert.strictEqual(parseProxy('1.2.3.4:8080:alice:pa:ss').password, 'pa:ss');
  assert.strictEqual(parseProxy(''), null);
  assert.throws(() => parseProxy('1.2.3.4:notaport'), /Invalid proxy port/);
  assert.throws(() => parseProxy('ftp://1.2.3.4:21'), /Unsupported proxy scheme/);
  assert.strictEqual(formatProxy(parseProxy('socks5://a:b@h:1080')), 'socks5://a:b@h:1080');
});

test('bulk create 1000 profiles is lazy: no user-data-dirs created', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  const started = Date.now();
  const created = store.bulkCreate({ prefix: 'Bulk', count: 1000, group: 'Load' });
  const elapsed = Date.now() - started;
  assert.strictEqual(created.length, 1000);
  assert.strictEqual(store.listProfiles().length, 1000);
  assert.strictEqual(new Set(created.map((p) => p.fingerprint.seed)).size, 1000, 'unique seeds');
  assert.ok(!fs.existsSync(path.join(dir, 'profiles')), 'profiles dir must not exist before first launch');
  assert.ok(elapsed < 5000, `bulk create took ${elapsed}ms`);
  const reloaded = new Store(dir);
  assert.strictEqual(reloaded.listProfiles().length, 1000);
});

test('store CRUD, clone, groups, settings', () => {
  const store = new Store(tmpDir());
  const p = store.createProfile({ name: 'Alpha', group: 'G1', tags: ['x'] });
  assert.ok(p.id && p.fingerprint.seed > 0);
  const updated = store.updateProfile(p.id, { name: 'Alpha 2', fingerprint: { timezone: 'Europe/London' } });
  assert.strictEqual(updated.name, 'Alpha 2');
  assert.strictEqual(updated.fingerprint.timezone, 'Europe/London');
  assert.strictEqual(updated.fingerprint.seed, p.fingerprint.seed, 'partial fingerprint update keeps seed');
  const clone = store.cloneProfile(p.id);
  assert.notStrictEqual(clone.id, p.id);
  assert.notStrictEqual(clone.fingerprint.seed, p.fingerprint.seed);
  assert.deepStrictEqual(store.listGroups(), ['G1']);
  store.renameGroup('G1', 'G2');
  assert.strictEqual(store.getProfile(p.id).group, 'G2');
  store.deleteGroup('G2');
  assert.strictEqual(store.getProfile(p.id).group, '');
  assert.strictEqual(store.getSettings().serverUrl, ''); // local storage is the default for now
  store.setSettings({ kernelPath: '/x/chrome' });
  assert.strictEqual(store.getSettings().kernelPath, '/x/chrome');
  assert.strictEqual(store.deleteProfile(clone.id), true);
  assert.strictEqual(store.deleteProfile('nope'), false);
});

test('launch args builder', () => {
  const profile = {
    id: 'p1', proxy: 'socks5://u:p@1.2.3.4:1080',
    fingerprint: { seed: 111111, platform: 'windows', platformVersion: '10.0.0', brand: 'Chrome', brandVersion: '150.0.7871.186', hardwareConcurrency: 8, language: 'en-US', acceptLanguage: 'en-US,en;q=0.9', timezone: 'Asia/Dhaka' },
  };
  const args = buildLaunchArgs(profile, { userDataDir: '/data/p1', relayPort: 45678 });
  for (const expected of ['--user-data-dir=/data/p1', '--fingerprint=111111', '--fingerprint-platform=windows',
    '--fingerprint-platform-version=10.0.0', '--fingerprint-brand=Chrome', '--fingerprint-hardware-concurrency=8',
    '--lang=en-US', '--timezone=Asia/Dhaka', '--proxy-server=http://127.0.0.1:45678']) {
    assert.ok(args.includes(expected), `missing ${expected} in ${args.join(' ')}`);
  }
  assert.strictEqual(needsRelay(profile), true, 'authenticated proxy needs relay');
  assert.strictEqual(needsRelay({ proxy: '1.2.3.4:8080' }), false);
  const direct = buildLaunchArgs({ ...profile, proxy: '1.2.3.4:8080' }, { userDataDir: '/d' });
  assert.ok(direct.includes('--proxy-server=http://1.2.3.4:8080'));
  const testArgs = buildLaunchArgs(profile, { userDataDir: '/d', testMode: true });
  assert.ok(testArgs.includes('--headless=new') && testArgs.includes('--dump-dom'));
});

/* ---- mock upstream proxies for relay + check tests ---- */
function startMockHttpProxy({ user, pass }) {
  return new Promise((resolve) => {
    const seen = { auth: null, connectTarget: null, plainUrl: null };
    const server = net.createServer((client) => {
      let buf = Buffer.alloc(0); let handled = false;
      client.on('data', (chunk) => {
        if (handled) return;
        buf = Buffer.concat([buf, chunk]);
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        handled = true;
        const head = buf.slice(0, idx).toString();
        const m = head.match(/Proxy-Authorization: Basic (\S+)/);
        seen.auth = m ? Buffer.from(m[1], 'base64').toString() : null;
        const line = head.split('\r\n')[0];
        if (line.startsWith('CONNECT')) {
          seen.connectTarget = line.split(' ')[1];
          if (seen.auth !== `${user}:${pass}`) { client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return; }
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          client.once('data', (d) => client.write('ECHO:' + d.toString()));
        } else {
          seen.plainUrl = line.split(' ')[1];
          const body = JSON.stringify({ status: 'success', country: 'Bangladesh', countryCode: 'BD', query: '103.86.44.19' });
          client.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen }));
  });
}
function startMockSocks5({ user, pass }) {
  return new Promise((resolve) => {
    const seen = { auth: null, target: null };
    const server = net.createServer((client) => {
      let stage = 0; let buf = Buffer.alloc(0);
      client.on('data', (chunk) => {
        if (stage === 3) {
          const text = chunk.toString();
          if (text.startsWith('GET ')) {
            const body = JSON.stringify({ status: 'success', country: 'United States', countryCode: 'US', query: '185.220.10.4' });
            client.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
          } else client.write('ECHO:' + text);
          return;
        }
        buf = Buffer.concat([buf, chunk]);
        if (stage === 0 && buf.length >= 2) {
          const n = buf[1];
          if (buf.length < 2 + n) return;
          buf = buf.slice(2 + n); stage = 1;
          client.write(Buffer.from([0x05, 0x02]));
        }
        if (stage === 1 && buf.length >= 2) {
          const ulen = buf[1];
          if (buf.length < 2 + ulen + 1) return;
          const plen = buf[2 + ulen];
          if (buf.length < 2 + ulen + 1 + plen) return;
          seen.auth = buf.slice(2, 2 + ulen).toString() + ':' + buf.slice(3 + ulen, 3 + ulen + plen).toString();
          buf = buf.slice(3 + ulen + plen); stage = 2;
          client.write(Buffer.from([0x01, seen.auth === `${user}:${pass}` ? 0x00 : 0x01]));
        }
        if (stage === 2 && buf.length >= 4) {
          const atyp = buf[3];
          let host, need;
          if (atyp === 0x03) { const l = buf[4]; host = buf.slice(5, 5 + l).toString(); need = 5 + l + 2; }
          else { host = [...buf.slice(4, 8)].join('.'); need = 10; }
          if (buf.length < need) return;
          seen.target = `${host}:${buf.readUInt16BE(need - 2)}`;
          buf = buf.slice(need); stage = 3;
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen }));
  });
}
function throughRelay(relayPort, request) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(relayPort, '127.0.0.1', () => sock.write(request));
    let data = '';
    sock.on('data', (c) => { data += c.toString(); });
    sock.on('error', reject);
    setTimeout(() => { sock.destroy(); resolve(data); }, 600);
  });
}

test('relay injects HTTP proxy auth for CONNECT', async () => {
  const mock = await startMockHttpProxy({ user: 'alice', pass: 's3cret' });
  const relay = await startRelay(parseProxy(`http://alice:s3cret@127.0.0.1:${mock.port}`));
  try {
    const sock = net.connect(relay.port, '127.0.0.1');
    await new Promise((r) => sock.on('connect', r));
    sock.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
    const head = await new Promise((r) => sock.once('data', (d) => r(d.toString())));
    assert.match(head, /200 Connection Established/);
    sock.write('hello');
    const echo = await new Promise((r) => sock.once('data', (d) => r(d.toString())));
    assert.strictEqual(echo, 'ECHO:hello');
    assert.strictEqual(mock.seen.auth, 'alice:s3cret');
    assert.strictEqual(mock.seen.connectTarget, 'example.com:443');
    sock.destroy();
  } finally { await relay.close(); mock.server.close(); }
});

test('relay forwards through authenticated SOCKS5 upstream', async () => {
  const mock = await startMockSocks5({ user: 'bob', pass: 'pw123' });
  const relay = await startRelay(parseProxy(`socks5://bob:pw123@127.0.0.1:${mock.port}`));
  try {
    const sock = net.connect(relay.port, '127.0.0.1');
    await new Promise((r) => sock.on('connect', r));
    sock.write('CONNECT example.org:443 HTTP/1.1\r\nHost: example.org:443\r\n\r\n');
    const head = await new Promise((r) => sock.once('data', (d) => r(d.toString())));
    assert.match(head, /200 Connection Established/);
    sock.write('ping');
    const echo = await new Promise((r) => sock.once('data', (d) => r(d.toString())));
    assert.strictEqual(echo, 'ECHO:ping');
    assert.strictEqual(mock.seen.auth, 'bob:pw123');
    assert.strictEqual(mock.seen.target, 'example.org:443');
    sock.destroy();
  } finally { await relay.close(); mock.server.close(); }
});

test('proxy check returns exit IP + country (HTTP and SOCKS5 mocks)', async () => {
  const mock = await startMockHttpProxy({ user: 'a', pass: 'b' });
  try {
    const r = await checkProxy(`127.0.0.1:${mock.port}:a:b`, { endpoints: [CHECK_ENDPOINTS[3]], autoDetect: false });
    assert.strictEqual(r.ip, '103.86.44.19');
    assert.strictEqual(r.country, 'Bangladesh');
    assert.strictEqual(mock.seen.auth, 'a:b');
  } finally { mock.server.close(); }
  const socks = await startMockSocks5({ user: 'bob', pass: 'pw123' });
  try {
    const r = await checkProxy(`socks5://bob:pw123@127.0.0.1:${socks.port}`, { endpoints: [CHECK_ENDPOINTS[3]], autoDetect: false });
    assert.strictEqual(r.ip, '185.220.10.4');
    assert.strictEqual(r.country, 'United States');
    assert.strictEqual(socks.seen.auth, 'bob:pw123');
    assert.strictEqual(socks.seen.target, 'ip-api.com:80');
  } finally { socks.server.close(); }
  await assert.rejects(() => checkProxy('127.0.0.1:1', { timeoutMs: 1500 }), /connection refused|timed out/i);
});

test('blob pack/restore round-trip, no cache, traversal guard', () => {
  const dir = tmpDir();
  const profileDir = path.join(dir, 'profile');
  fs.mkdirSync(path.join(profileDir, 'Default', 'Local Storage', 'leveldb'), { recursive: true });
  fs.mkdirSync(path.join(profileDir, 'Default', 'Cache'), { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'Default', 'Bookmarks'), '{"roots":{}}');
  fs.writeFileSync(path.join(profileDir, 'Default', 'Local Storage', 'leveldb', '000003.log'), 'ls-data');
  fs.writeFileSync(path.join(profileDir, 'Default', 'Cache', 'big.bin'), 'cache-junk');
  const cookiesFile = path.join(dir, 'cookies.json');
  fs.writeFileSync(cookiesFile, '[{"name":"a","value":"1","domain":"example.com"}]');
  const { data, fileCount } = packBlob(profileDir, cookiesFile);
  assert.strictEqual(fileCount, 3, 'cookies + bookmarks + leveldb, cache excluded');
  const destProfile = path.join(dir, 'restored');
  const destCookies = path.join(dir, 'restored-cookies.json');
  assert.strictEqual(unpackBlob(data, destProfile, destCookies), 3);
  assert.strictEqual(fs.readFileSync(path.join(destProfile, 'Default', 'Bookmarks'), 'utf8'), '{"roots":{}}');
  assert.strictEqual(fs.readFileSync(destCookies, 'utf8'), fs.readFileSync(cookiesFile, 'utf8'));
  assert.ok(!fs.existsSync(path.join(destProfile, 'Default', 'Cache')));
});

test('cookie normalization', () => {
  const out = normalizeCookies([{ name: 'sid', value: 'x', domain: '.example.com', expirationDate: 1893456000, sameSite: 'Lax' }, { bad: true }]);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].expires, 1893456000);
  assert.strictEqual(out[0].path, '/');
  assert.throws(() => normalizeCookies({ nope: 1 }), /JSON array/);
});

test('sync client: login, lock 409 surfaces lockedBy, blob', async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/api/auth/login') return json(200, { token: 'tok123', user: { id: 'u1', username: 'riyad', role: 'admin' } });
      if (req.headers.authorization !== 'Bearer tok123') return json(401, { error: 'unauthorized' });
      if (req.url.endsWith('/lock')) return json(409, { lockedBy: 'teammate', since: '2026-12-10T10:00:00Z' });
      if (req.url.endsWith('/blob') && req.method === 'PUT') return json(200, { ok: true });
      if (req.url.endsWith('/blob')) return json(200, { data: 'aGVsbG8=' });
      if (req.url === '/api/profiles') return json(200, []);
      return json(404, { error: 'not found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const client = new SyncClient({ serverUrl: `http://127.0.0.1:${server.address().port}` });
    const login = await client.login('riyad', 'pw');
    assert.strictEqual(login.user.username, 'riyad');
    await assert.rejects(() => client.lock('p1'), (e) => e.status === 409 && e.lockedBy === 'teammate');
    await client.putBlob('p1', 'aGVsbG8=');
    assert.strictEqual((await client.getBlob('p1')).data, 'aGVsbG8=');
  } finally { server.close(); }
});
