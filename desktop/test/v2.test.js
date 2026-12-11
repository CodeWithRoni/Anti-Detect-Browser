'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { Store } = require('../src/core/store');
const { parseBulkImport, parseBulkProxies, bulkEditPatches } = require('../src/core/bulk');
const { fetchDynamicProxy } = require('../src/core/proxy');
const { buildSshArgs, startSshTunnel } = require('../src/core/ssh');
const { upsertCookie, deleteCookie, cookieKey } = require('../src/core/cookies');
const { can, canDo, PERMISSIONS } = require('../src/core/permissions');
const { createLocalApi } = require('../src/core/localapi');
const { Synchronizer, eventToCdpCalls, tileBounds, tileWindows } = require('../src/core/synchronizer');
const { parseStoreId, installFromBuffer, resolveProfileExtensions } = require('../src/core/extensions');
const { randomFingerprint, applyCountry, KERNEL_TAGS } = require('../src/core/fingerprint');
const { buildLaunchArgs } = require('../src/core/launch');
const { packBlob, unpackBlob } = require('../src/core/blob');
const { kernelZipUrl, checkKernelUpdate } = require('../src/core/kernel');
const { numberIconPng, profileTitle } = require('../src/core/profileicon');
const { buildInjectScript } = require('../src/core/inject');
const { SyncClient } = require('../src/core/sync');
const I18N = require('../renderer/i18n');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-v2-'));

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

test('bulk import parsing: JSON, CSV, text lines, errors', () => {
  const json = parseBulkImport(JSON.stringify([{ name: 'A', group: 'G', proxy: '1.2.3.4:8080' }, { name: 'B', tags: ['x'] }]));
  assert.strictEqual(json.profiles.length, 2);
  assert.strictEqual(json.errors.length, 0);
  const csv = parseBulkImport('name,group,tags,proxy\n"FB, Main",Facebook,ads|biz,socks5://u:p@1.2.3.4:1080\nGmail,Google,mail,');
  assert.strictEqual(csv.profiles.length, 2);
  assert.strictEqual(csv.profiles[0].name, 'FB, Main');
  assert.deepStrictEqual(csv.profiles[0].tags, ['ads', 'biz']);
  const text = parseBulkImport('FB 01 | Facebook | 1.2.3.4:8080:u:p\nJust Name\n# comment\nBad | G | 1.2.3.4:notaport');
  assert.strictEqual(text.profiles.length, 2);
  assert.strictEqual(text.errors.length, 1);
  assert.match(text.errors[0].error, /Invalid proxy port/);
  const store = new Store(tmpDir());
  const created = store.importProfiles(json.profiles);
  assert.strictEqual(created.length, 2);
  assert.ok(created[0].number >= 1 && created[1].number > created[0].number, 'numbered');
});

test('bulk edit selected: proxy/group/tags modes + clear', () => {
  const store = new Store(tmpDir());
  const a = store.createProfile({ name: 'A', group: 'Old', tags: ['x', 'y'], proxy: '1.1.1.1:80' });
  const b = store.createProfile({ name: 'B', tags: ['y'] });
  let n = store.bulkEdit([a.id, b.id], { group: 'New', tags: ['z'] }, { tagsMode: 'add' });
  assert.strictEqual(n, 2);
  assert.strictEqual(store.getProfile(a.id).group, 'New');
  assert.deepStrictEqual(store.getProfile(a.id).tags, ['x', 'y', 'z']);
  store.bulkEdit([a.id, b.id], { tags: ['y'] }, { tagsMode: 'remove' });
  assert.deepStrictEqual(store.getProfile(b.id).tags, ['z']);
  store.bulkEdit([a.id], {}, { clear: ['proxy', 'group'] });
  assert.strictEqual(store.getProfile(a.id).proxy, '');
  assert.strictEqual(store.getProfile(a.id).group, '');
  const patches = bulkEditPatches([{ id: '1', tags: [] }], { proxy: '' }, {});
  assert.deepStrictEqual(patches[0].patch, {}, 'empty proxy means keep');
});

test('recycle bin: soft delete, restore, permanent delete, export', () => {
  const store = new Store(tmpDir());
  const p = store.createProfile({ name: 'Trash Me' });
  assert.strictEqual(store.deleteProfile(p.id), true);
  assert.strictEqual(store.listProfiles().length, 0);
  assert.strictEqual(store.listProfiles({ deleted: true }).length, 1);
  assert.strictEqual(store.deleteProfile(p.id), false, 'already deleted');
  assert.strictEqual(store.restoreProfile(p.id), true);
  assert.strictEqual(store.listProfiles().length, 1);
  const exported = store.exportProfiles([p.id]);
  assert.strictEqual(exported[0].name, 'Trash Me');
  assert.strictEqual(exported[0].deletedAt, undefined);
  store.deleteProfile(p.id);
  assert.strictEqual(store.permanentDelete(p.id), true);
  assert.strictEqual(store.listAllProfiles().length, 0);
});

test('transfer + team client against mock server', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push(`${req.method} ${req.url}`);
      const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/api/auth/register') return json(200, { token: 'tok', user: { id: 'u1', username: 'leader' } });
      if (req.url === '/api/me') return json(200, { user: { id: 'u1', username: 'leader' }, team: { leaderId: 'u1', role: 'leader', permissions: PERMISSIONS } });
      if (req.url === '/api/transfer') return json(200, { code: 'MX-TEST-1' });
      if (req.url === '/api/transfer/redeem') return json(200, { profile: { id: 'p9', name: 'Received' } });
      if (req.url === '/api/team/members' && req.method === 'GET') return json(200, { members: [{ id: 'm1', username: 'rahim', permissions: ['profile.open'] }] });
      if (req.url.startsWith('/api/team/members/') && req.method === 'PATCH') return json(200, { ok: true, body: JSON.parse(body) });
      if (req.url.startsWith('/api/logs')) return json(200, { logs: [{ action: 'profile.open' }] });
      if (req.url === '/api/proxies') return json(200, { proxies: [] });
      if (req.url === '/api/extensions') return json(200, { extensions: [] });
      if (req.url === '/api/profiles?deleted=1') return json(200, { profiles: [] });
      return json(404, { error: 'nope' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const client = new SyncClient({ serverUrl: `http://127.0.0.1:${server.address().port}` });
    const reg = await client.register('leader', 'l@example.com', 'pw');
    assert.strictEqual(reg.token, 'tok');
    assert.strictEqual((await client.me()).team.role, 'leader');
    assert.strictEqual((await client.createTransfer('p1')).code, 'MX-TEST-1');
    assert.strictEqual((await client.redeemTransfer('MX-TEST-1')).profile.name, 'Received');
    assert.strictEqual((await client.listMembers()).members[0].username, 'rahim');
    const patched = await client.updateMember('m1', { permissions: ['profile.open', 'profile.edit'] });
    assert.deepStrictEqual(patched.body.permissions, ['profile.open', 'profile.edit']);
    assert.strictEqual((await client.logs()).logs.length, 1);
    await client.listProxies(); await client.listExtensions(); await client.listDeletedProfiles();
    assert.ok(seen.includes('POST /api/transfer/redeem'));
  } finally { server.close(); }
});

test('proxy library CRUD + usage count; bulk proxy parse formats', () => {
  const { proxies, errors } = parseBulkProxies([
    '1.2.3.4:8080', '5.6.7.8:3128:alice:s3cret', 'bob:pw@9.9.9.9:1080',
    'socks5://carol:pw@proxy.example.com:1080', 'https://d:e@10.0.0.1:8443',
    'US Line | socks5://u:p@11.11.11.11:1080 | us,residential', 'bad-line', '# comment',
  ].join('\n'));
  assert.strictEqual(proxies.length, 6);
  assert.strictEqual(errors.length, 1);
  assert.strictEqual(proxies[5].name, 'US Line');
  assert.deepStrictEqual(proxies[5].tags, ['us', 'residential']);
  assert.strictEqual(proxies[2].proxy, 'http://bob:pw@9.9.9.9:1080');
  const store = new Store(tmpDir());
  const px = store.addProxy(proxies[0]);
  const profile = store.createProfile({ name: 'P', proxyId: px.id, proxy: px.proxy });
  assert.strictEqual(store.listProxies()[0].usageCount, 1);
  store.updateProxy(px.id, { name: 'Renamed' });
  assert.strictEqual(store.listProxies()[0].name, 'Renamed');
  assert.strictEqual(store.deleteProxy(px.id), true);
  assert.strictEqual(store.listProxies().length, 0);
  assert.ok(profile.id);
});

test('dynamic proxy extraction: line + JSON mock fetch', async () => {
  const lineFetch = async () => ({ ok: true, text: async () => 'socks5://u:p@1.2.3.4:1080\nextra' });
  assert.strictEqual(await fetchDynamicProxy('https://provider.example/get', { fetchImpl: lineFetch }), 'socks5://u:p@1.2.3.4:1080');
  const jsonFetch = async () => ({ ok: true, text: async () => JSON.stringify({ ip: '5.6.7.8', port: 3128, username: 'a', password: 'b' }) });
  assert.strictEqual(await fetchDynamicProxy('https://x', { fetchImpl: jsonFetch }), 'http://a:b@5.6.7.8:3128');
  await assert.rejects(() => fetchDynamicProxy('https://x', { fetchImpl: async () => ({ ok: false, status: 500, text: async () => '' }) }), /HTTP 500/);
});

test('SSH tunnel command construction + mock spawn', async () => {
  const args = buildSshArgs({ host: 'srv.example.com', port: 2222, user: 'root', keyPath: '/keys/id' }, 10801);
  assert.deepStrictEqual(args.slice(0, 2), ['-D', '127.0.0.1:10801']);
  assert.ok(args.includes('-p') && args.includes('2222'));
  assert.ok(args.includes('-i') && args.includes('/keys/id'));
  assert.strictEqual(args[args.length - 1], 'root@srv.example.com');
  let spawned = null;
  const fakeSpawn = (cmd, a) => { spawned = { cmd, a }; return { exitCode: null, kill() { this.killed = true; } }; };
  const tunnel = await startSshTunnel(
    { host: 'h', user: 'u' },
    { localPort: 10802, spawnImpl: fakeSpawn, waitImpl: async () => {} },
  );
  assert.strictEqual(spawned.cmd, 'ssh');
  assert.strictEqual(tunnel.proxyString, 'socks5://127.0.0.1:10802');
  tunnel.close();
  assert.throws(() => buildSshArgs({}, 1), /host is required/);
});

test('cookie editor logic: upsert replaces, delete by key', () => {
  let cookies = upsertCookie([], { name: 'sid', value: '1', domain: '.example.com' });
  cookies = upsertCookie(cookies, { name: 'sid', value: '2', domain: '.example.com' });
  assert.strictEqual(cookies.length, 1);
  assert.strictEqual(cookies[0].value, '2');
  cookies = upsertCookie(cookies, { name: 'pref', value: 'dark', domain: 'example.com' });
  assert.strictEqual(cookies.length, 2);
  cookies = deleteCookie(cookies, cookieKey(cookies[0]));
  assert.strictEqual(cookies.length, 1);
  assert.strictEqual(cookies[0].name, 'pref');
});

test('permission UI-gating logic (pure)', () => {
  assert.strictEqual(can(null, 'profile.delete'), true, 'local mode: all allowed');
  assert.strictEqual(can({ role: 'leader', permissions: [] }, 'team.manage'), true);
  const member = { role: 'member', permissions: ['profile.open', 'cookie.export'] };
  assert.strictEqual(canDo(member, 'open'), true);
  assert.strictEqual(canDo(member, 'delete'), false);
  assert.strictEqual(canDo(member, 'cookieExport'), true);
  assert.strictEqual(canDo(member, 'cookieImport'), false);
  assert.strictEqual(canDo(member, 'teamManage'), false);
  assert.strictEqual(PERMISSIONS.length, 15);
});

test('local API smoke: auth, profiles CRUD/open/close, groups, proxies, cookies', async () => {
  const store = new Store(tmpDir());
  const jar = new Map();
  const running = new Set();
  const api = createLocalApi({
    store, apiKey: 'secret-key',
    launch: async (id) => { running.add(id); },
    stop: async (id) => running.delete(id),
    runningInfo: (id) => (running.has(id) ? { debugPort: 9222, cdpUrl: 'http://127.0.0.1:9222' } : null),
    cookies: { list: (id) => jar.get(id) || [], set: (id, list) => { jar.set(id, list); return list.length; } },
  });
  const port = await api.listen(0);
  const base = `http://127.0.0.1:${port}/api/v1`;
  const call = (method, pathName, body, key = 'secret-key') => fetch(base + pathName, {
    method, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Api-Key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  try {
    assert.strictEqual((await call('GET', '/profiles', undefined, '')).status, 401);
    const created = await (await call('POST', '/profiles', { name: 'API Profile', group: 'Auto' })).json();
    const id = created.profile.id;
    assert.ok(id);
    const list = await (await call('GET', '/profiles')).json();
    assert.strictEqual(list.profiles.length, 1);
    const opened = await (await call('POST', `/profiles/${id}/open`, {})).json();
    assert.strictEqual(opened.cdp.cdpUrl, 'http://127.0.0.1:9222');
    assert.strictEqual((await (await call('POST', `/profiles/${id}/close`, {})).json()).ok, true);
    await call('PATCH', `/profiles/${id}`, { name: 'Renamed' });
    assert.strictEqual(store.getProfile(id).name, 'Renamed');
    assert.deepStrictEqual((await (await call('GET', '/groups')).json()).groups, ['Auto']);
    const px = await (await call('POST', '/proxies', { name: 'P1', proxy: '1.2.3.4:8080' })).json();
    assert.strictEqual((await (await call('GET', '/proxies')).json()).proxies.length, 1);
    await call('DELETE', `/proxies/${px.proxy.id}`);
    await call('POST', `/profiles/${id}/cookies`, { cookies: [{ name: 'a', value: '1', domain: 'x.com' }] });
    assert.strictEqual((await (await call('GET', `/profiles/${id}/cookies`)).json()).cookies.length, 1);
    await call('DELETE', `/profiles/${id}`);
    assert.strictEqual(store.listProfiles().length, 0, 'soft deleted via API');
    assert.strictEqual((await (await call('GET', '/profiles?deleted=1')).json()).profiles.length, 1);
  } finally { await api.close(); }
});

test('synchronizer event forwarding (mock CDP) + tiling', async () => {
  const sent = [];
  const mockTarget = { send: async (method, params) => { sent.push({ method, params }); } };
  const handlers = {};
  const mockMaster = {
    send: async () => ({}),
    on: (method, fn) => { handlers[method] = fn; },
  };
  const sync = new Synchronizer({ master: mockMaster, targets: [mockTarget, mockTarget] });
  await sync.start();
  assert.ok(handlers['Runtime.bindingCalled'], 'binding handler registered');
  handlers['Runtime.bindingCalled']({ name: '__antidetectSync', payload: JSON.stringify({ type: 'mousePressed', x: 10, y: 20, button: 'left', clickCount: 1 }) });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(sent.filter((s) => s.method === 'Input.dispatchMouseEvent').length, 2, 'forwarded to both targets');
  await sync.forward({ type: 'keyDown', key: 'a', code: 'KeyA', text: 'a' });
  assert.ok(sent.some((s) => s.method === 'Input.dispatchKeyEvent' && s.params.text === 'a'));
  await sync.forward({ type: 'navigate', url: 'https://example.com/' });
  assert.ok(sent.some((s) => s.method === 'Page.navigate'));
  await sync.forward({ type: 'mouseWheel', x: 1, y: 2, deltaY: 120 });
  assert.ok(sent.some((s) => s.params.type === 'mouseWheel' && s.params.deltaY === 120));
  assert.deepStrictEqual(eventToCdpCalls({ type: 'unknown' }), []);
  sync.stop();
  const bounds = tileBounds(4, { width: 1920, height: 1040, x: 0, y: 0 });
  assert.strictEqual(bounds.length, 4);
  assert.deepStrictEqual(bounds[3], { left: 960, top: 520, width: 960, height: 520, windowState: 'normal' });
  const tileSent = [];
  const browserMock = { send: async (method, params) => { tileSent.push({ method, params }); return method === 'Browser.getWindowForTarget' ? { windowId: 7 } : method === 'Target.getTargets' ? { targetInfos: [{ type: 'page', targetId: 't1' }] } : {}; } };
  await tileWindows([browserMock], { width: 800, height: 600, x: 0, y: 0 });
  assert.ok(tileSent.some((s) => s.method === 'Browser.setWindowBounds' && s.params.windowId === 7));
});

test('i18n dictionary completeness EN vs BN', () => {
  const enKeys = Object.keys(I18N.en).sort();
  const bnKeys = Object.keys(I18N.bn).sort();
  assert.deepStrictEqual(bnKeys, enKeys);
  assert.ok(enKeys.length >= 60);
  assert.strictEqual(I18N.en.subtitle, 'Anti Detect Browser');
  assert.strictEqual(I18N.bn.subtitle, 'Anti Detect Browser');
  for (const key of enKeys) assert.ok(String(I18N.bn[key]).length > 0, `bn.${key} empty`);
});

test('extension CRX/ZIP install + assign logic (fixture zip)', () => {
  const dir = tmpDir();
  const zip = makeZip({
    'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Fixture Ext', version: '1.2.3' }),
    'background.js': 'console.log(1)',
  });
  const meta = installFromBuffer(zip, dir, { source: 'zip' });
  assert.strictEqual(meta.name, 'Fixture Ext');
  assert.strictEqual(meta.version, '1.2.3');
  assert.ok(fs.existsSync(path.join(meta.path, 'background.js')));
  // CRX3 wrapper around the same zip
  const crxHeader = Buffer.alloc(12 + 8);
  crxHeader.write('Cr24', 0, 'latin1'); crxHeader.writeUInt32LE(3, 4); crxHeader.writeUInt32LE(8, 8);
  const crxMeta = installFromBuffer(Buffer.concat([crxHeader, zip]), dir, { source: 'store', storeId: 'a'.repeat(32) });
  assert.strictEqual(crxMeta.name, 'Fixture Ext');
  // deflated entry also works
  const deflated = (() => {
    const data = Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Deflated', version: '2.0' }));
    const comp = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from('manifest.json');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(46 + nameBuf.length, 12); eocd.writeUInt32LE(30 + nameBuf.length + comp.length, 16);
    return Buffer.concat([local, nameBuf, comp, central, nameBuf, eocd]);
  })();
  assert.strictEqual(installFromBuffer(deflated, dir, {}).name, 'Deflated');
  // assignment: profile + group union, missing dirs filtered
  const exts = [meta, crxMeta, { id: 'gone', name: 'Gone', path: path.join(dir, 'nope') }];
  const resolved = resolveProfileExtensions(
    { group: 'FB', extensionIds: [meta.id, 'gone'] }, exts, { FB: [crxMeta.id] },
  );
  assert.deepStrictEqual(resolved.map((e) => e.id).sort(), [meta.id, crxMeta.id].sort());
  assert.strictEqual(parseStoreId('https://chromewebstore.google.com/detail/ublock-origin/cjpalhdlnbpafiamejdnhcphjbkeiagm'), 'cjpalhdlnbpafiamejdnhcphjbkeiagm');
  assert.throws(() => parseStoreId('https://example.com/nope'), /extension ID/);
  assert.throws(() => installFromBuffer(makeZip({ 'readme.txt': 'x' }), dir, {}), /manifest\.json/);
});

test('fingerprint: random, country auto-match, v2 launch flags', () => {
  const fp = randomFingerprint();
  assert.ok(fp.seed > 0 && ['windows', 'macos'].includes(fp.platform));
  assert.ok(KERNEL_TAGS.includes(fp.kernelVersion));
  const matched = applyCountry(fp, 'US');
  assert.strictEqual(matched.timezone, 'America/New_York');
  assert.strictEqual(matched.geo.latitude, 38.8951);
  assert.strictEqual(applyCountry(fp, 'XX').timezone, fp.timezone, 'unknown country unchanged');
  const args = buildLaunchArgs({
    proxy: '', portScanProtection: true,
    fingerprint: { ...fp, userAgentMode: 'custom', userAgent: 'CustomUA/1.0', screen: '1536x864', webrtc: 'disabled', fonts: 'real', clientRects: 'real', webgpu: 'disabled' },
  }, { userDataDir: '/d', debugPort: 9222, extensionPaths: ['/ext/a', '/ext/b'] });
  for (const expected of ['--user-agent=CustomUA/1.0', '--window-size=1536,864', '--disable-non-proxied-udp',
    // canvas is forced into --disable-spoofing for every profile (whoer.net
    // crash: kernel canvas-noise readback crashes the renderer).
    '--disable-spoofing=font,clientrects,canvas', '--load-extension=/ext/a,/ext/b', '--remote-debugging-port=9222']) {
    assert.ok(args.includes(expected), `missing ${expected}`);
  }
  assert.ok(args.some((a) => a.startsWith('--host-resolver-rules=MAP localhost')));
  assert.ok(args.some((a) => a.startsWith('--disable-features=WebGPU')));
});

test('blob sync toggles honored (cookies/bookmarks/localStorage/extensionData)', () => {
  const dir = tmpDir();
  const profileDir = path.join(dir, 'profile');
  fs.mkdirSync(path.join(profileDir, 'Default', 'Local Storage', 'leveldb'), { recursive: true });
  fs.mkdirSync(path.join(profileDir, 'Default', 'Local Extension Settings', 'ext1'), { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'Default', 'Bookmarks'), '{}');
  fs.writeFileSync(path.join(profileDir, 'Default', 'Preferences'), '{}');
  fs.writeFileSync(path.join(profileDir, 'Default', 'Local Storage', 'leveldb', '000003.log'), 'ls');
  fs.writeFileSync(path.join(profileDir, 'Default', 'Local Extension Settings', 'ext1', 'data.log'), 'ext');
  const cookiesFile = path.join(dir, 'cookies.json');
  fs.writeFileSync(cookiesFile, '[]');
  const all = packBlob(profileDir, cookiesFile, { cookies: true, bookmarks: true, localStorage: true, extensionData: true });
  assert.strictEqual(all.fileCount, 5);
  const minimal = packBlob(profileDir, cookiesFile, { cookies: false, bookmarks: false, localStorage: false, extensionData: false });
  assert.strictEqual(minimal.fileCount, 1, 'only Preferences');
  const dest = path.join(dir, 'restored');
  assert.strictEqual(unpackBlob(all.data, dest, path.join(dir, 'c.json')), 5);
  assert.ok(fs.existsSync(path.join(dest, 'Default', 'Local Extension Settings', 'ext1', 'data.log')));
});

test('kernel versions: tags, zip URL, update check (mock)', async () => {
  assert.strictEqual(KERNEL_TAGS[0], '150.0.7871.186');
  assert.match(kernelZipUrl('148.0.7778.215', 'win32'), /releases\/download\/148\.0\.7778\.215\/ungoogled-chromium_148\.0\.7778\.215-1\.1_windows_x64\.zip/);
  const fetchImpl = async () => ({ ok: true, json: async () => [{ tag_name: '151.0.0.0' }, { tag_name: '150.0.7871.186' }] });
  const result = await checkKernelUpdate('150.0.7871.186', { fetchImpl });
  assert.strictEqual(result.updateAvailable, true);
  assert.strictEqual(result.latest, '151.0.0.0');
});

test('profile number icon PNG + title + inject script', () => {
  const png = numberIconPng(7);
  assert.deepStrictEqual([...png.slice(0, 4)], [137, 80, 78, 71], 'PNG signature');
  assert.ok(png.length > 200);
  assert.strictEqual(profileTitle(3, 'Gmail Team 01'), 'AntiDetect Browser #3 Gmail Team 01');
  const script = buildInjectScript(
    { fingerprint: { deviceMemory: 16, mediaDevices: 'spoof', voices: 'spoof', platform: 'windows' } },
    { title: 'AntiDetect Browser #3 Gmail Team 01', iconDataUri: 'data:image/png;base64,AAAA' },
  );
  assert.match(script, /deviceMemory/);
  assert.match(script, /enumerateDevices/);
  assert.match(script, /getVoices/);
  assert.match(script, /AntiDetect Browser #3/);
});

test('v2.1 regressions: accept-lang bare codes, explicit direct override, memory cap', () => {
  const profile = { id: 'p', proxy: 'socks5://u:p@1.2.3.4:1080', fingerprint: { seed: 5, platform: 'windows', acceptLanguage: 'bn-BD,bn;q=0.9,en;q=0.8' } };
  const args = buildLaunchArgs(profile, { userDataDir: '/d', relayPort: 9999 });
  assert.ok(args.includes('--accept-lang=bn-BD,bn,en'), args.join(' '));
  assert.ok(args.includes('--disable-quic'));
  const direct = buildLaunchArgs(profile, { userDataDir: '/d', proxyOverride: '' });
  assert.ok(!direct.some((a) => a.startsWith('--proxy-server')), 'explicit direct must not fall back to saved proxy');
  assert.ok(direct.includes('--disable-extensions'));
  for (let i = 0; i < 50; i++) {
    const fp = randomFingerprint();
    assert.ok(fp.deviceMemory <= 8);
    assert.strictEqual(fp.brandVersion, fp.kernelVersion);
    assert.ok(!/;q=/.test(fp.acceptLanguage));
    if (fp.platform === 'windows') assert.ok(['10.0.0', '15.0.0'].includes(fp.platformVersion));
  }
});
