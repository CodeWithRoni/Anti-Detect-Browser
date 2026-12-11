'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { Store } = require('../src/core/store');
const { parseBulkImport, bulkEditPatches } = require('../src/core/bulk');
const { normalizeCookies, parseCookieText, saveCookies, loadCookies } = require('../src/core/cookies');
const { createLocalApi } = require('../src/core/localapi');
const { installFromBuffer } = require('../src/core/extensions');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-audit-'));

/** Build a minimal stored-method ZIP buffer (fixture). */
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralSize, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}
const extZip = (name, version) => makeZip({
  'manifest.json': JSON.stringify({ manifest_version: 3, name, version }),
  'background.js': 'console.log(1)',
});

test('H4: bulkEdit proxy set/clear clears proxyId and resets proxyType', () => {
  const store = new Store(tmpDir());
  const lib = store.addProxy({ name: 'Lib', proxy: '1.1.1.1:8080' });
  const p = store.createProfile({ name: 'A', proxy: lib.proxy, proxyId: lib.id, proxyType: 'ssh', ssh: { host: 'h' } });
  store.bulkEdit([p.id], { proxy: '2.2.2.2:3128' });
  let after = store.getProfile(p.id);
  assert.strictEqual(after.proxy, '2.2.2.2:3128');
  assert.strictEqual(after.proxyId, '', 'raw proxy set disconnects library link');
  assert.strictEqual(after.proxyType, 'proxy');
  store.updateProfile(p.id, { proxyId: lib.id, proxyType: 'dynamic' });
  store.bulkEdit([p.id], {}, { clear: ['proxy'] });
  after = store.getProfile(p.id);
  assert.strictEqual(after.proxy, '');
  assert.strictEqual(after.proxyId, '');
  assert.strictEqual(after.proxyType, 'direct');
  // pure helper agrees, and empty proxy still means "keep"
  assert.deepStrictEqual(bulkEditPatches([{ id: 'x', tags: [] }], { proxy: '' })[0].patch, {});
});

test('H5: exportProfiles([]) exports none; undefined exports all', () => {
  const store = new Store(tmpDir());
  store.createProfile({ name: 'A' });
  store.createProfile({ name: 'B' });
  assert.deepStrictEqual(store.exportProfiles([]), []);
  assert.strictEqual(store.exportProfiles().length, 2);
  assert.strictEqual(store.exportProfiles(undefined).length, 2);
});

test('H5: export/import round-trip preserves connection config, regenerates seed+number', () => {
  const store = new Store(tmpDir());
  const src = store.createProfile({
    name: 'SSH One', proxyType: 'ssh',
    ssh: { host: 'srv.example.com', port: 2222, user: 'root' },
    dynamicProxy: { url: 'https://provider.example/get', fetchOnOpen: true },
    portScanProtection: true, proxy: '3.3.3.3:1080',
  });
  store.createProfile({ name: 'Filler' }); // so numbers differ from a fresh import sequence check below
  const exported = store.exportProfiles([src.id]);
  // exported copy is deep: mutating it must not touch the store
  exported[0].ssh.host = 'mutated.example.com';
  assert.strictEqual(store.getProfile(src.id).ssh.host, 'srv.example.com');
  exported[0].ssh.host = 'srv.example.com';

  // Via bulk JSON import (the UI path) into a fresh store.
  const parsed = parseBulkImport(JSON.stringify(exported));
  assert.strictEqual(parsed.errors.length, 0);
  assert.strictEqual(parsed.profiles[0].proxyType, 'ssh');
  assert.deepStrictEqual(parsed.profiles[0].ssh, src.ssh);
  assert.deepStrictEqual(parsed.profiles[0].dynamicProxy, src.dynamicProxy);
  assert.strictEqual(parsed.profiles[0].portScanProtection, true);
  const fresh = new Store(tmpDir());
  const [imported] = fresh.importProfiles(parsed.profiles);
  assert.strictEqual(imported.proxyType, 'ssh');
  assert.deepStrictEqual(imported.ssh, src.ssh);
  assert.deepStrictEqual(imported.dynamicProxy, src.dynamicProxy);
  assert.strictEqual(imported.portScanProtection, true);
  assert.notStrictEqual(imported.fingerprint.seed, src.fingerprint.seed, 'seed regenerated');
  assert.notStrictEqual(imported.id, src.id, 'bulk import assigns a fresh id');

  // Direct store import also regenerates seed + number.
  const other = new Store(tmpDir());
  other.createProfile({ name: 'X' });
  other.createProfile({ name: 'Y' });
  const [direct] = other.importProfiles(exported);
  assert.notStrictEqual(direct.fingerprint.seed, src.fingerprint.seed);
  assert.strictEqual(direct.number, 3, 'number regenerated, not copied');
  assert.strictEqual(direct.proxyType, 'ssh');
  assert.strictEqual(direct.portScanProtection, true);
});

test('clone deep-copies ssh/dynamicProxy and does not share cookies file', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  const src = store.createProfile({
    name: 'Src', proxyType: 'dynamic',
    ssh: { host: 'h1', opts: { jump: 'j1' } },
    dynamicProxy: { url: 'https://x.example', fetchOnOpen: true },
  });
  fs.mkdirSync(path.dirname(store.cookiesFile(src.id)), { recursive: true });
  fs.writeFileSync(store.cookiesFile(src.id), '[{"name":"sid","value":"secret","domain":"example.com"}]');
  const clone = store.cloneProfile(src.id);
  assert.notStrictEqual(clone.ssh, src.ssh);
  assert.notStrictEqual(clone.dynamicProxy, src.dynamicProxy);
  clone.ssh.host = 'changed';
  clone.ssh.opts.jump = 'changed';
  clone.dynamicProxy.url = 'https://changed.example';
  assert.strictEqual(store.getProfile(src.id).ssh.host, 'h1');
  assert.strictEqual(store.getProfile(src.id).ssh.opts.jump, 'j1');
  assert.strictEqual(store.getProfile(src.id).dynamicProxy.url, 'https://x.example');
  assert.notStrictEqual(store.cookiesFile(clone.id), store.cookiesFile(src.id));
  assert.ok(!fs.existsSync(store.cookiesFile(clone.id)), 'clone must not share/copy the cookies file');
  assert.notStrictEqual(store.profileDir(clone.id), store.profileDir(src.id));
});

test('C6: permanentDelete removes profile folder + cookies file from disk', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  const p = store.createProfile({ name: 'Gone' });
  fs.mkdirSync(path.join(store.profileDir(p.id), 'Default'), { recursive: true });
  fs.writeFileSync(path.join(store.profileDir(p.id), 'Default', 'Bookmarks'), '{}');
  fs.mkdirSync(path.dirname(store.cookiesFile(p.id)), { recursive: true });
  fs.writeFileSync(store.cookiesFile(p.id), '[]');
  assert.strictEqual(store.permanentDelete(p.id), true);
  assert.ok(!fs.existsSync(store.profileDir(p.id)), 'profile folder removed');
  assert.ok(!fs.existsSync(store.cookiesFile(p.id)), 'cookies file removed');
  assert.strictEqual(store.permanentDelete(p.id), false);
  // traversal id cannot delete outside the data dir
  const outside = path.join(dir, 'outside.txt');
  fs.writeFileSync(outside, 'keep');
  const evil = store.createProfile({ id: '../outside', name: 'Evil' });
  store.permanentDelete(evil.id);
  assert.ok(fs.existsSync(outside), 'path traversal must not delete outside files');
});

test('store: duplicate profile id rejected on create and import', () => {
  const store = new Store(tmpDir());
  const p = store.createProfile({ name: 'A' });
  assert.throws(() => store.createProfile({ id: p.id, name: 'B' }), /Duplicate profile id/);
  assert.throws(() => store.importProfiles([{ id: p.id, name: 'C' }]), /Duplicate profile id/);
  assert.throws(() => store.importProfiles([{ id: 'new-1', name: 'D' }, { id: 'new-1', name: 'E' }]), /Duplicate profile id/);
  assert.strictEqual(store.listAllProfiles().length, 1, 'failed import applied nothing');
});

test('store: corrupt antidetect.json is backed up and store starts empty', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'antidetect.json'), '{not json!!');
  const store = new Store(dir); // must not throw
  assert.deepStrictEqual(store.listProfiles(), []);
  const backups = fs.readdirSync(dir).filter((f) => /^antidetect\.json\.corrupt-\d+/.test(f));
  assert.strictEqual(backups.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, backups[0]), 'utf8'), '{not json!!');
  const p = store.createProfile({ name: 'After' }); // store still usable
  assert.ok(p.id);
  assert.strictEqual(new Store(dir).listProfiles().length, 1);
  // valid JSON but wrong shape is also treated as corrupt
  const dir2 = tmpDir();
  fs.writeFileSync(path.join(dir2, 'antidetect.json'), '["array"]');
  assert.deepStrictEqual(new Store(dir2).listProfiles(), []);
  assert.strictEqual(fs.readdirSync(dir2).filter((f) => f.includes('.corrupt-')).length, 1);
});

test('store: group rename to empty rejected; rename migrates groupExtensions', () => {
  const store = new Store(tmpDir());
  const p = store.createProfile({ name: 'A', group: 'Old' });
  store.addGroup('Old');
  store.setGroupExtensions('Old', ['ext-1', 'ext-2']);
  store.setGroupExtensions('New', ['ext-2', 'ext-3']);
  assert.throws(() => store.renameGroup('Old', ''), /cannot be empty/);
  assert.throws(() => store.renameGroup('Old', '   '), /cannot be empty/);
  assert.strictEqual(store.getProfile(p.id).group, 'Old', 'rejected rename changed nothing');
  store.renameGroup('Old', 'New');
  assert.strictEqual(store.getProfile(p.id).group, 'New');
  assert.deepStrictEqual([...store.data.groupExtensions.New].sort(), ['ext-1', 'ext-2', 'ext-3'], 'assignments merged');
  assert.strictEqual(store.data.groupExtensions.Old, undefined);
});

test('bulk import: one bad JSON item / CSV row does not reject the rest', () => {
  const json = parseBulkImport(JSON.stringify([
    { name: 'Good1', proxy: '1.2.3.4:8080' },
    { name: 'Bad', proxy: '1.2.3.4:notaport' },
    'not-an-object',
    { name: 'Good2' },
  ]));
  assert.deepStrictEqual(json.profiles.map((p) => p.name), ['Good1', 'Good2']);
  assert.strictEqual(json.errors.length, 2);
  assert.strictEqual(json.errors[0].line, 2);

  const csv = parseBulkImport([
    'name,group,tags,proxy,notes',
    '"FB, Main",Facebook,"ads|biz",socks5://u:p@1.2.3.4:1080,"say ""hi"", ok"',
    'Bad,G,,1.2.3.4:nope,x',
    'Multi,G,,,"line one',
    'line two"',
    'Last,G,,,done',
  ].join('\n'));
  assert.deepStrictEqual(csv.profiles.map((p) => p.name), ['FB, Main', 'Multi', 'Last']);
  assert.deepStrictEqual(csv.profiles[0].tags, ['ads', 'biz']);
  assert.strictEqual(csv.profiles[0].notes, 'say "hi", ok', 'quoted CSV field with comma + doubled quotes');
  assert.strictEqual(csv.profiles[1].notes, 'line one\nline two', 'quoted field spanning lines');
  assert.strictEqual(csv.errors.length, 1);
  assert.strictEqual(csv.errors[0].line, 3);
});

test('cookies: sameSite case-insensitive, string expiry, hostOnly preserved', () => {
  const out = normalizeCookies([
    { name: 'a', value: '1', domain: 'example.com', sameSite: 'lax', expires: '1893456000', hostOnly: true },
    { name: 'b', value: '2', domain: '.example.com', sameSite: 'NONE', expirationDate: '1893456000000', hostOnly: false },
    { name: 'c', value: '3', domain: 'sub.example.com', sameSite: 'no_restriction', expires: '2030-01-01T00:00:00Z' },
    { name: 'd', value: '4', domain: 'example.com', sameSite: 'unspecified', expires: -1 },
  ]);
  assert.strictEqual(out[0].sameSite, 'Lax');
  assert.strictEqual(out[0].expires, 1893456000, 'numeric-string expiry');
  assert.strictEqual(out[0].hostOnly, true);
  assert.strictEqual(out[0].domain, 'example.com', 'hostOnly keeps bare host');
  assert.strictEqual(out[1].sameSite, 'None');
  assert.strictEqual(out[1].secure, true, 'SameSite=None forces secure');
  assert.strictEqual(out[1].expires, 1893456000, 'ms string expiry converted to s');
  assert.strictEqual(out[1].hostOnly, false);
  assert.strictEqual(out[1].domain, '.example.com', 'domain cookie keeps leading dot');
  assert.strictEqual(out[2].sameSite, 'None');
  assert.strictEqual(out[2].expires, 1893456000, 'ISO string expiry');
  assert.strictEqual(out[3].sameSite, undefined);
  assert.strictEqual(out[3].expires, undefined, 'session cookie has no expiry');
});

test('cookies: Netscape txt and Name=Value text parsing (JSON still works)', () => {
  const netscape = [
    '# Netscape HTTP Cookie File',
    '.example.com\tTRUE\t/\tTRUE\t1893456000\tsid\tabc123',
    '#HttpOnly_.example.com\tTRUE\t/\tFALSE\t0\tsecret\ts3cret',
    'host.example.com\tFALSE\t/app\tFALSE\t1893456000\tpref\tdark',
  ].join('\n');
  const fromNetscape = normalizeCookies(netscape);
  assert.strictEqual(fromNetscape.length, 3);
  assert.deepStrictEqual(
    (({ name, value, domain, secure, expires, hostOnly }) => ({ name, value, domain, secure, expires, hostOnly }))(fromNetscape[0]),
    { name: 'sid', value: 'abc123', domain: '.example.com', secure: true, expires: 1893456000, hostOnly: false },
  );
  assert.strictEqual(fromNetscape[1].httpOnly, true, '#HttpOnly_ prefix honored');
  assert.strictEqual(fromNetscape[1].expires, undefined, 'expiry 0 = session');
  assert.strictEqual(fromNetscape[2].hostOnly, true);
  assert.strictEqual(fromNetscape[2].path, '/app');

  const pairs = normalizeCookies('sid=abc; pref=dark\ntheme=light');
  assert.deepStrictEqual(pairs.map((c) => [c.name, c.value]), [['sid', 'abc'], ['pref', 'dark'], ['theme', 'light']]);
  const withDomain = normalizeCookies('example.com sid=abc', undefined);
  assert.strictEqual(withDomain[0].domain, 'example.com');
  const setCookie = normalizeCookies('sid=abc; Domain=.example.com; Path=/app; Secure; HttpOnly; SameSite=lax');
  assert.strictEqual(setCookie.length, 1);
  assert.strictEqual(setCookie[0].domain, '.example.com');
  assert.strictEqual(setCookie[0].path, '/app');
  assert.strictEqual(setCookie[0].secure, true);
  assert.strictEqual(setCookie[0].httpOnly, true);
  assert.strictEqual(setCookie[0].sameSite, 'Lax');
  assert.strictEqual(parseCookieText('a=1', 'fallback.example.com')[0].domain, 'fallback.example.com');
  assert.strictEqual(normalizeCookies('a=1', 'fallback.example.com')[0].domain, 'fallback.example.com');

  // JSON string and object forms keep working; garbage throws.
  assert.strictEqual(normalizeCookies('[{"name":"x","value":"1","domain":"e.com"}]').length, 1);
  assert.strictEqual(normalizeCookies({ cookies: [{ name: 'x', value: '1', domain: 'e.com' }] }).length, 1);
  assert.throws(() => normalizeCookies('   '), /No cookies found/);
  assert.throws(() => normalizeCookies({ nope: 1 }), /JSON array/);

  // Bare Name=Value cookies survive a save/load round-trip in the jar.
  const dir = tmpDir();
  const file = path.join(dir, 'cookies.json');
  saveCookies(file, pairs);
  assert.strictEqual(loadCookies(file).length, 3);
});

test('extensions: reinstall same storeId / zip name+version reuses id, no duplicates', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  const extDir = store.extensionsDir();
  const zip = extZip('Fixture Ext', '1.2.3');
  const first = installFromBuffer(zip, extDir, { source: 'zip', fileName: 'fixture.zip' });
  store.addExtension(first);
  const again = installFromBuffer(zip, extDir, { source: 'zip', fileName: 'fixture.zip' });
  assert.strictEqual(again.id, first.id, 'same zip name+version reuses id');
  store.addExtension(again);
  assert.strictEqual(store.listExtensions().length, 1, 'no duplicate entries');
  // same manifest, different zip file name: store still dedupes by name+version
  const renamed = installFromBuffer(zip, extDir, { source: 'zip', fileName: 'other-name.zip' });
  const kept = store.addExtension(renamed);
  assert.strictEqual(kept.id, first.id);
  assert.strictEqual(store.listExtensions().length, 1);
  // store install: id is the storeId, reinstall reuses it
  const storeId = 'a'.repeat(32);
  const s1 = installFromBuffer(extZip('Store Ext', '2.0'), extDir, { source: 'store', storeId });
  store.addExtension(s1);
  const s2 = installFromBuffer(extZip('Store Ext', '2.1'), extDir, { source: 'store', storeId });
  assert.strictEqual(s2.id, storeId);
  store.addExtension(s2);
  assert.strictEqual(store.listExtensions().filter((e) => e.storeId === storeId).length, 1);
  assert.strictEqual(store.listExtensions().find((e) => e.storeId === storeId).version, '2.1', 'reinstall updates in place');
  // a genuinely different extension still gets its own entry
  store.addExtension(installFromBuffer(extZip('Other Ext', '1.0'), extDir, { source: 'zip', fileName: 'other.zip' }));
  assert.strictEqual(store.listExtensions().length, 3);
});

function rawRequest(port, { method = 'GET', pathName = '/api/v1/profiles', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathName, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('H6: local API hardening (Origin/Host, bad JSON, identity fields, proxy validation, stop-on-delete, proxy 404)', async () => {
  const store = new Store(tmpDir());
  const stopped = [];
  const jar = new Map();
  const api = createLocalApi({
    store, apiKey: '', // no key: guards must still apply
    launch: async () => {},
    stop: async (id) => { stopped.push(id); return true; },
    runningInfo: () => null,
    cookies: {
      list: (id) => jar.get(id) || [],
      set: (id, list) => { const c = normalizeCookies(list); jar.set(id, c); return c.length; },
    },
  });
  const port = await api.listen(0);
  try {
    // CSRF: Origin header rejected even with empty apiKey
    let r = await rawRequest(port, { headers: { Origin: 'https://evil.example.com' } });
    assert.strictEqual(r.status, 403);
    r = await rawRequest(port, { method: 'POST', headers: { Origin: 'http://127.0.0.1', 'Content-Type': 'application/json' }, body: '{"name":"CSRF"}' });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(store.listProfiles().length, 0, 'CSRF attempt created nothing');
    // DNS rebinding: non-loopback Host rejected
    r = await rawRequest(port, { headers: { Host: 'evil.example.com' } });
    assert.strictEqual(r.status, 403);
    r = await rawRequest(port, { headers: { Host: 'localhost.evil.example.com' } });
    assert.strictEqual(r.status, 403);
    r = await rawRequest(port, { headers: { Host: `localhost:${port}` } });
    assert.strictEqual(r.status, 200, 'localhost Host allowed');

    // Invalid JSON -> 400, no blank profile
    r = await rawRequest(port, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(store.listProfiles().length, 0);
    r = await rawRequest(port, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '["array"]' });
    assert.strictEqual(r.status, 400, 'non-object body rejected');

    // Client-supplied id/number/deletedAt ignored on create + patch
    r = await rawRequest(port, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'client-id', number: 999, deletedAt: '2020-01-01T00:00:00Z', name: 'API One' }),
    });
    assert.strictEqual(r.status, 201);
    const created = r.body.profile;
    assert.notStrictEqual(created.id, 'client-id');
    assert.notStrictEqual(created.number, 999);
    assert.strictEqual(created.deletedAt, null);
    r = await rawRequest(port, {
      method: 'PATCH', pathName: `/api/v1/profiles/${created.id}`, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'hijack', number: 555, deletedAt: '2020-01-01T00:00:00Z', name: 'Renamed' }),
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.profile.id, created.id);
    assert.strictEqual(r.body.profile.number, created.number);
    assert.strictEqual(r.body.profile.deletedAt, null);
    assert.strictEqual(r.body.profile.name, 'Renamed');

    // Proxy validation on profile create/patch and proxy create/patch
    r = await rawRequest(port, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'BadProxy', proxy: '1.2.3.4:notaport' }) });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(store.listProfiles().length, 1, 'invalid proxy profile not created');
    r = await rawRequest(port, { method: 'PATCH', pathName: `/api/v1/profiles/${created.id}`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proxy: 'ftp://1.2.3.4:21' }) });
    assert.strictEqual(r.status, 400);
    r = await rawRequest(port, { method: 'POST', pathName: '/api/v1/proxies', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'P', proxy: 'bad proxy!!' }) });
    assert.strictEqual(r.status, 400);
    r = await rawRequest(port, { method: 'POST', pathName: '/api/v1/proxies', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'client-proxy-id', name: 'P', proxy: '1.2.3.4:8080' }) });
    assert.strictEqual(r.status, 201);
    assert.notStrictEqual(r.body.proxy.id, 'client-proxy-id');
    const proxyId = r.body.proxy.id;
    r = await rawRequest(port, { method: 'PATCH', pathName: `/api/v1/proxies/${proxyId}`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proxy: '1.2.3.4:nope' }) });
    assert.strictEqual(r.status, 400);
    // Missing proxy PATCH -> 404 (not 400)
    r = await rawRequest(port, { method: 'PATCH', pathName: '/api/v1/proxies/does-not-exist', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'X' }) });
    assert.strictEqual(r.status, 404);

    // Cookie text via API (Name=Value string)
    r = await rawRequest(port, { method: 'POST', pathName: `/api/v1/profiles/${created.id}/cookies`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cookies: 'sid=abc; pref=dark' }) });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.count, 2);

    // DELETE stops the running profile first
    r = await rawRequest(port, { method: 'DELETE', pathName: `/api/v1/profiles/${created.id}` });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(stopped, [created.id], 'stop handler called on DELETE');
    assert.strictEqual(store.listProfiles().length, 0);
    r = await rawRequest(port, { method: 'DELETE', pathName: `/api/v1/profiles/${created.id}?permanent=1` });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(stopped, [created.id, created.id], 'stop also called on permanent DELETE');
    assert.strictEqual(store.listAllProfiles().length, 0);
  } finally { await api.close(); }
});
