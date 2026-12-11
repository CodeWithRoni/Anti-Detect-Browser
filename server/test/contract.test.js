'use strict';

/**
 * Desktop<->server sync contract tests, using DESKTOP-shaped payloads:
 * profile.proxy is a string, proxy library items are
 * {id, name, proxy: string, tags}, extensions are
 * {id, name, version, source: 'store'|'zip', storeId}.
 * Covers audit fixes C1, C3, C4, C6, H8 (and the C2 open-only flow).
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createApp } = require('../src/app');
const { SyncClient } = require('../../desktop/src/core/sync');

const ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
const PROXY_SECRET = 'Str1ng-Pr0xy-Secret-9f2';
const SSH_SECRET = 'Ssh-Secret-71ab';
const DYN_SECRET = 'Dyn-Token-Secret-55cd';
const LIB_SECRET = 'Lib-Pr0xy-Secret-31ef';
const OBJ_SECRET = 'Obj-Pr0xy-Secret-64aa';
const ALL_SECRETS = [PROXY_SECRET, SSH_SECRET, DYN_SECRET, LIB_SECRET, OBJ_SECRET];

let app;
let base;
let dataDir;
const users = {};

async function req(method, pathname, { token, body } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json };
}

async function register(name) {
  const r = await req('POST', '/api/auth/register', {
    body: { username: name, email: `${name}@example.com`, password: `${name}-password-1` },
  });
  assert.equal(r.status, 201, `register ${name}: ${JSON.stringify(r.json)}`);
  assert.ok(r.json.codeSent, `register ${name} sends a verification code`);
  // Email-code flow: verify with the test hook code (ANTIDETECT_TEST_CODE).
  const v = await req('POST', '/api/auth/verify', {
    body: { email: `${name}@example.com`, code: process.env.ANTIDETECT_TEST_CODE || '123456' },
  });
  assert.equal(v.status, 201, `verify ${name}: ${JSON.stringify(v.json)}`);
  users[name] = { token: v.json.token, id: v.json.user.id, username: name };
  return users[name];
}

function desktopProfile(over = {}) {
  return {
    id: 'dp1',
    name: 'Desktop Profile One',
    group: 'shop',
    tags: ['fb'],
    proxy: `socks5://pxuser:${PROXY_SECRET}@proxy.example.com:1080`,
    proxyId: '',
    proxyType: 'proxy',
    ssh: { host: 'ssh.example.com', port: 22, user: 'sshuser', keyPath: '/home/x/.ssh/id_ed25519', password: SSH_SECRET },
    dynamicProxy: { url: `https://dyn.example.com/get?token=${DYN_SECRET}`, fetchOnOpen: true, fetchOnCheckFail: false },
    extensionIds: [],
    number: 7,
    fingerprint: { seed: 424242, platform: 'windows', timezone: 'Asia/Dhaka' },
    ...over,
  };
}

function assertNoSecretsOnDisk() {
  const stack = [dataDir];
  let files = 0;
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else {
        files++;
        const bytes = fs.readFileSync(full);
        for (const secret of ALL_SECRETS) {
          assert.equal(bytes.includes(Buffer.from(secret)), false, `plaintext secret in ${full}`);
        }
        assert.equal(bytes.includes(Buffer.from('pxuser')), false, `proxy username plaintext in ${full}`);
        assert.equal(bytes.includes(Buffer.from('sshuser')), false, `ssh username plaintext in ${full}`);
      }
    }
  }
  assert.ok(files >= 2);
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-contract-test-'));
  app = createApp({ dataDir, encryptionKey: ENCRYPTION_KEY });
  const addr = await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${addr.port}`;
  await register('cleader');
  await register('cmember');
  await register('crecipient');
  const add = await req('POST', '/api/team/members', {
    token: users.cleader.token,
    body: { username: 'cmember', permissions: ['profile.open', 'profile.create', 'profile.edit'] },
  });
  assert.equal(add.status, 201, JSON.stringify(add.json));
});

after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('C1: string proxy + ssh/dynamic encrypted at rest, masked without proxy.view, full with it', async () => {
  const leader = users.cleader.token;
  const created = await req('POST', '/api/profiles', { token: leader, body: { profile: desktopProfile() } });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.profile.proxy, desktopProfile().proxy); // leader has proxy.view
  assert.equal(created.json.profile.ssh.user, 'sshuser');
  assert.ok(created.json.profile.dynamicProxy.url.includes(DYN_SECRET));

  // Member without proxy.view: list + single GET carry no credentials.
  const list = await req('GET', '/api/profiles', { token: users.cmember.token });
  assert.equal(list.status, 200);
  const mine = list.json.profiles.find((p) => p.id === 'dp1');
  assert.ok(mine, 'member sees leader profile');
  assert.equal(mine.proxy, 'socks5://***:***@proxy.example.com:1080');
  assert.equal(mine.ssh.user, '***');
  assert.equal(mine.ssh.password, '***');
  assert.equal(mine.ssh.keyPath, '***');
  assert.equal(mine.ssh.host, 'ssh.example.com');
  assert.equal(mine.dynamicProxy.url, 'https://dyn.example.com/get?token=***');
  const listText = JSON.stringify(list.json);
  for (const secret of ALL_SECRETS) assert.ok(!listText.includes(secret), `secret leaked in list: ${secret}`);
  assert.ok(!listText.includes('pxuser') && !listText.includes('sshuser'));

  assertNoSecretsOnDisk();
});

test('C1: profile.create without proxy.edit cannot create with proxy/ssh/dynamic credentials', async () => {
  const t = users.cmember.token;
  const withProxy = await req('POST', '/api/profiles', {
    token: t,
    body: { profile: desktopProfile({ id: 'dp-nope1', ssh: null, dynamicProxy: null }) },
  });
  assert.equal(withProxy.status, 403);
  assert.equal(withProxy.json.requiredPermission, 'proxy.edit');

  const colonStyle = await req('POST', '/api/profiles', {
    token: t,
    body: { profile: desktopProfile({ id: 'dp-nope2', proxy: `h.example.com:1080:u:${PROXY_SECRET}`, ssh: null, dynamicProxy: null }) },
  });
  assert.equal(colonStyle.status, 403);

  const withSsh = await req('POST', '/api/profiles', {
    token: t,
    body: { profile: desktopProfile({ id: 'dp-nope3', proxy: '', proxyType: 'ssh', dynamicProxy: null }) },
  });
  assert.equal(withSsh.status, 403);

  const withDyn = await req('POST', '/api/profiles', {
    token: t,
    body: { profile: desktopProfile({ id: 'dp-nope4', proxy: '', proxyType: 'dynamic', ssh: null }) },
  });
  assert.equal(withDyn.status, 403);

  // No credentials: plain host:port and direct are fine.
  const plain = await req('POST', '/api/profiles', {
    token: t,
    body: { profile: desktopProfile({ id: 'dp-plain', proxy: 'plain.example.com:8080', ssh: null, dynamicProxy: null, number: 8 }) },
  });
  assert.equal(plain.status, 201, JSON.stringify(plain.json));
  const direct = await req('POST', '/api/profiles', {
    token: t,
    body: { profile: desktopProfile({ id: 'dp-direct', proxy: '', proxyType: 'direct', ssh: null, dynamicProxy: null, number: 9 }) },
  });
  assert.equal(direct.status, 201);
});

test('C1: masked round-trip edit keeps stored credentials; changing proxy host needs proxy.edit', async () => {
  const t = users.cmember.token;
  const got = await req('GET', '/api/profiles/dp1', { token: t });
  assert.equal(got.status, 200);
  const masked = got.json.profile;
  const edited = await req('PUT', '/api/profiles/dp1', {
    token: t,
    body: { profile: { ...masked, name: 'Desktop Profile One (renamed)' } },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.ok(!JSON.stringify(edited.json).includes(PROXY_SECRET));

  const leaderView = await req('GET', '/api/profiles/dp1', { token: users.cleader.token });
  assert.equal(leaderView.json.profile.proxy, desktopProfile().proxy);
  assert.equal(leaderView.json.profile.ssh.user, 'sshuser');
  assert.equal(leaderView.json.profile.ssh.password, SSH_SECRET);
  assert.ok(leaderView.json.profile.dynamicProxy.url.includes(DYN_SECRET));

  const hostChange = await req('PUT', '/api/profiles/dp1', {
    token: t,
    body: { profile: { ...masked, proxy: 'socks5://***:***@other.example.com:1080' } },
  });
  assert.equal(hostChange.status, 403);
  assert.equal(hostChange.json.requiredPermission, 'proxy.edit');
});

test('C3: GET /api/team/members scoped to caller team; logs return logs + entries shape', async () => {
  const asMember = await req('GET', '/api/team/members', { token: users.cmember.token });
  assert.equal(asMember.status, 200, JSON.stringify(asMember.json));
  assert.deepEqual(asMember.json.members.map((m) => m.username).sort(), ['cleader', 'cmember']);
  const leaderRow = asMember.json.members.find((m) => m.username === 'cleader');
  assert.equal(leaderRow.role, 'leader');
  assert.ok(leaderRow.id && leaderRow.email && Array.isArray(leaderRow.permissions));
  const memberRow = asMember.json.members.find((m) => m.username === 'cmember');
  assert.equal(memberRow.role, 'member');
  assert.deepEqual([...memberRow.permissions].sort(), ['profile.create', 'profile.edit', 'profile.open']);

  // Outsider leads their own team: sees only themselves.
  const asOutsider = await req('GET', '/api/team/members', { token: users.crecipient.token });
  assert.deepEqual(asOutsider.json.members.map((m) => m.username), ['crecipient']);

  const logs = await req('GET', '/api/logs?limit=50', { token: users.cleader.token });
  assert.equal(logs.status, 200);
  assert.ok(Array.isArray(logs.json.logs) && Array.isArray(logs.json.entries));
  assert.equal(logs.json.logs.length, logs.json.entries.length);
  assert.ok(logs.json.logs.length > 0);
  for (const entry of logs.json.logs) {
    assert.ok('id' in entry && 'username' in entry && 'action' in entry && 'detail' in entry && 'createdAt' in entry);
  }
  assert.ok(logs.json.logs.some((e) => e.action === 'profile.create'));
});

test('C4: proxy library desktop string shape round-trips, masked without proxy.view', async () => {
  const leader = users.cleader.token;
  // Bare desktop item, exactly as SyncClient.createProxy sends it.
  const created = await req('POST', '/api/proxies', {
    token: leader,
    body: { id: 'lib-d1', name: 'BD Residential', proxy: `lib.example.com:1080:libuser:${LIB_SECRET}`, tags: ['bd', 'residential'] },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.proxy.proxy, `lib.example.com:1080:libuser:${LIB_SECRET}`);
  assert.deepEqual(created.json.proxy.tags, ['bd', 'residential']);
  assert.equal(created.json.proxy.host, 'lib.example.com');

  const memberList = await req('GET', '/api/proxies', { token: users.cmember.token });
  const item = memberList.json.proxies.find((x) => x.id === 'lib-d1');
  assert.equal(item.proxy, 'lib.example.com:1080:***:***');
  assert.deepEqual(item.tags, ['bd', 'residential']);
  assert.ok(!JSON.stringify(memberList.json).includes(LIB_SECRET));
  assert.ok(!JSON.stringify(memberList.json).includes('libuser'));

  // proxy.edit without proxy.view: masked round-trip must not destroy creds.
  await req('PATCH', `/api/team/members/${users.cmember.id}`, {
    token: leader,
    body: { permissions: ['profile.open', 'profile.create', 'profile.edit', 'proxy.edit'] },
  });
  const patched = await req('PATCH', '/api/proxies/lib-d1', {
    token: users.cmember.token,
    body: { id: 'lib-d1', name: 'BD Residential 2', proxy: item.proxy, tags: ['bd'] },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  const leaderView = await req('GET', '/api/proxies/lib-d1', { token: leader });
  assert.equal(leaderView.json.proxy.proxy, `lib.example.com:1080:libuser:${LIB_SECRET}`);
  assert.equal(leaderView.json.proxy.name, 'BD Residential 2');
  assert.deepEqual(leaderView.json.proxy.tags, ['bd']);

  // Legacy object shape still accepted and returned with a .proxy string.
  const obj = await req('POST', '/api/proxies', {
    token: leader,
    body: { proxy: { id: 'lib-o1', name: 'Obj', type: 'socks5', host: 'o.example.com', port: 1080, username: 'ouser', password: OBJ_SECRET } },
  });
  assert.equal(obj.status, 201, JSON.stringify(obj.json));
  assert.ok(obj.json.proxy.proxy.includes(OBJ_SECRET));
  const memberList2 = await req('GET', '/api/proxies', { token: users.cmember.token });
  assert.ok(!JSON.stringify(memberList2.json).includes(OBJ_SECRET));
  assert.ok(!JSON.stringify(memberList2.json).includes(LIB_SECRET));

  assertNoSecretsOnDisk();
});

test('C4: extension store/zip desktop shapes accepted', async () => {
  const leader = users.cleader.token;
  const store = await req('POST', '/api/extensions', {
    token: leader,
    body: { id: 'ext-store', name: 'uBlock Origin', version: '1.61.0', source: 'store', storeId: 'cjpalhdlnbpafiamejdnhcphjbkeiagm' },
  });
  assert.equal(store.status, 201, JSON.stringify(store.json));
  assert.equal(store.json.extension.source, 'store');
  assert.equal(store.json.extension.storeId, 'cjpalhdlnbpafiamejdnhcphjbkeiagm');
  assert.equal(store.json.extension.version, '1.61.0');

  const zip = await req('POST', '/api/extensions', {
    token: leader,
    body: { id: 'ext-zip', name: 'Custom Tool', version: '2.0.0', source: 'zip' }, // no fileName
  });
  assert.equal(zip.status, 201, JSON.stringify(zip.json));
  assert.equal(zip.json.extension.source, 'zip');
  assert.equal(zip.json.extension.version, '2.0.0');

  const list = await req('GET', '/api/extensions', { token: users.cmember.token });
  assert.deepEqual(list.json.extensions.map((e) => e.id).sort(), ['ext-store', 'ext-zip']);
});

test('C6: permanent delete via ?permanent=1 (sync client route) and /permanent route', async () => {
  const leader = users.cleader.token;
  const client = new SyncClient({ serverUrl: base, token: leader });

  await req('POST', '/api/profiles', {
    token: leader,
    body: { profile: desktopProfile({ id: 'dp-del', proxy: '', ssh: null, dynamicProxy: null }) },
  });
  // Permanent before soft-delete is refused on both routes.
  assert.equal((await req('DELETE', '/api/profiles/dp-del?permanent=1', { token: leader })).status, 409);
  assert.equal((await req('DELETE', '/api/profiles/dp-del', { token: leader })).status, 200);
  const perm = await client.permanentDeleteProfile('dp-del'); // DELETE ?permanent=1
  assert.equal(perm.ok, true);
  assert.equal((await req('GET', '/api/profiles/dp-del', { token: leader })).status, 404);

  await req('POST', '/api/profiles', {
    token: leader,
    body: { profile: desktopProfile({ id: 'dp-del2', proxy: '', ssh: null, dynamicProxy: null }) },
  });
  assert.equal((await req('DELETE', '/api/profiles/dp-del2', { token: leader })).status, 200);
  assert.equal((await req('DELETE', '/api/profiles/dp-del2/permanent', { token: leader })).status, 200);
  assert.equal((await req('GET', '/api/profiles/dp-del2', { token: leader })).status, 404);
});

test('H8: transfer includeProxy false strips proxy/ssh/dynamic; seed + number change', async () => {
  const leaderClient = new SyncClient({ serverUrl: base, token: users.cleader.token });
  const created = await leaderClient.createTransfer('dp1', false);
  assert.ok(created.code);
  assert.equal(created.transfer.includeProxy, false);

  const redeemed = await req('POST', '/api/transfer/redeem', {
    token: users.crecipient.token,
    body: { code: created.code },
  });
  assert.equal(redeemed.status, 201, JSON.stringify(redeemed.json));
  const copy = redeemed.json.profile;
  assert.notEqual(copy.id, 'dp1');
  assert.equal(copy.proxy, '');
  assert.equal(copy.ssh, null);
  assert.equal(copy.dynamicProxy, null);
  assert.equal(copy.proxyType, 'direct');
  assert.notEqual(copy.fingerprint.seed, 424242);
  assert.notEqual(copy.number, 7);
  const text = JSON.stringify(redeemed.json);
  for (const secret of ALL_SECRETS) assert.ok(!text.includes(secret));
});

test('H8: transfer includeProxy true carries credentials; seed + number still change; cancel works', async () => {
  const leaderClient = new SyncClient({ serverUrl: base, token: users.cleader.token });
  const created = await leaderClient.createTransfer('dp1', true);
  assert.equal(created.transfer.includeProxy, true);

  const redeemed = await req('POST', '/api/transfer/redeem', {
    token: users.crecipient.token,
    body: { code: created.code },
  });
  assert.equal(redeemed.status, 201, JSON.stringify(redeemed.json));
  const copy = redeemed.json.profile;
  assert.equal(copy.proxy, desktopProfile().proxy);
  assert.equal(copy.ssh.user, 'sshuser');
  assert.ok(copy.dynamicProxy.url.includes(DYN_SECRET));
  assert.notEqual(copy.fingerprint.seed, 424242);
  assert.notEqual(copy.number, 7);

  // Records + cancel: a cancelled code can no longer be redeemed.
  const pending = await leaderClient.createTransfer('dp1', false);
  const records = await leaderClient.listTransfers();
  assert.ok(records.transfers.some((t) => t.id === pending.transfer.id && t.status === 'active'));
  const cancelled = await leaderClient.cancelTransfer(pending.transfer.id);
  assert.equal(cancelled.ok, true);
  const redeemCancelled = await req('POST', '/api/transfer/redeem', {
    token: users.crecipient.token,
    body: { code: pending.code },
  });
  assert.equal(redeemCancelled.status, 404);

  assertNoSecretsOnDisk();
});

test('C1: pre-fix plaintext credential rows are re-encrypted on startup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-legacy-test-'));
  let legacy = createApp({ dataDir: dir, encryptionKey: ENCRYPTION_KEY });
  let addr = await legacy.listen(0, '127.0.0.1');
  const legacyBase = `http://127.0.0.1:${addr.port}`;
  const reg = await fetch(`${legacyBase}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'legacyboss', email: 'legacyboss@example.com', password: 'legacy-password-1' }),
  });
  const regJson = await reg.json();
  assert.ok(regJson.codeSent, 'legacy register sends a verification code');
  const ver = await fetch(`${legacyBase}/api/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'legacyboss@example.com', code: process.env.ANTIDETECT_TEST_CODE || '123456' }),
  });
  assert.equal(ver.status, 201, 'legacy verify');
  const { token, user } = await ver.json();
  // Simulate a row written by the pre-fix server: plaintext string proxy.
  const now = new Date().toISOString();
  legacy.db.prepare(
    'INSERT INTO profiles (id, owner_id, created_by, metadata, deleted_at, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)'
  ).run('legacy1', user.id, user.id, JSON.stringify(desktopProfile({ id: 'legacy1' })), now, now, 'legacyboss');
  await legacy.close();

  legacy = createApp({ dataDir: dir, encryptionKey: ENCRYPTION_KEY });
  addr = await legacy.listen(0, '127.0.0.1');
  try {
    const row = legacy.db.prepare('SELECT metadata FROM profiles WHERE id = ?').get('legacy1');
    assert.ok(!row.metadata.includes(PROXY_SECRET), 'startup scan re-encrypted string proxy');
    assert.ok(!row.metadata.includes(SSH_SECRET) && !row.metadata.includes(DYN_SECRET));
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/profiles/legacy1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = await res.json();
    assert.equal(json.profile.proxy, desktopProfile().proxy); // still readable by proxy.view
  } finally {
    await legacy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C2: profile.open-only member can lock/heartbeat/unlock and pull blob; update gate still blocks', async () => {
  const leader = users.cleader.token;
  await req('PUT', '/api/profiles/dp1/blob', {
    token: leader,
    body: { data: Buffer.from('cookie-blob').toString('base64') },
  });
  await req('PATCH', `/api/team/members/${users.cmember.id}`, {
    token: leader,
    body: { permissions: ['profile.open'] },
  });
  const t = users.cmember.token;
  assert.equal((await req('POST', '/api/profiles/dp1/lock', { token: t })).status, 200);
  assert.equal((await req('POST', '/api/profiles/dp1/heartbeat', { token: t })).status, 200);
  assert.equal((await req('GET', '/api/profiles/dp1/blob', { token: t })).status, 200);
  assert.equal((await req('POST', '/api/profiles/dp1/unlock', { token: t })).status, 200);
  // Server profile.edit gate intentionally left in place (desktop must not
  // push metadata updates for open-only members).
  const got = await req('GET', '/api/profiles/dp1', { token: t });
  const put = await req('PUT', '/api/profiles/dp1', { token: t, body: { profile: got.json.profile } });
  assert.equal(put.status, 403);
  assert.equal(put.json.requiredPermission, 'profile.edit');
});
