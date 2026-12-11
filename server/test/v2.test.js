'use strict';

/**
 * AntiDetect Browser v2 end-to-end tests: public registration -> own team leader,
 * leader adds members, members see ALL leader profiles but only perform
 * granted actions (403 otherwise), proxy masking, recycle bin, transfer
 * codes, proxy library, extensions metadata, operation log scoping,
 * leaving a team, rate limiting, encryption at rest.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createApp, PERMISSIONS } = require('../src/app');

const ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
const BLOB_MARKER = 'V2-BLOB-MARKER-7d31-do-not-store-plaintext';
const PROXY_PASSWORD = 'PXSECRET-pw-9182-do-not-store-plaintext';

let app;
let base;
let dataDir;
const users = {}; // name -> { token, id, username, email }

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
  try {
    json = await res.json();
  } catch {
    /* empty body */
  }
  return { status: res.status, json, headers: res.headers };
}

async function register(name) {
  const username = name;
  const email = `${name}@example.com`;
  const r = await req('POST', '/api/auth/register', {
    body: { username, email, password: `${name}-password-1` },
  });
  assert.equal(r.status, 201, `register ${name}: ${JSON.stringify(r.json)}`);
  assert.ok(r.json.codeSent, `register ${name} sends a verification code`);
  // Email-code flow: verify with the test hook code (ANTIDETECT_TEST_CODE).
  const v = await req('POST', '/api/auth/verify', {
    body: { email, code: process.env.ANTIDETECT_TEST_CODE || '123456' },
  });
  assert.equal(v.status, 201, `verify ${name}: ${JSON.stringify(v.json)}`);
  users[name] = { token: v.json.token, id: v.json.user.id, username, email };
  return v;
}

const PROFILE_P1 = {
  id: 'p1',
  name: 'Leader Profile One',
  group: 'shop',
  tags: ['fb'],
  proxy: { type: 'http', host: 'proxy.example.com', port: 8080, username: 'pxuser', password: PROXY_PASSWORD },
  fingerprint: { userAgent: 'Mozilla/5.0', platform: 'Win32' },
};

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-v2-test-'));
  app = createApp({ dataDir, encryptionKey: ENCRYPTION_KEY });
  const addr = await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('register creates an own-team leader with all permissions; duplicates rejected', async () => {
  const r = await register('leaderA');
  assert.equal(r.json.user.username, 'leaderA');
  assert.equal(r.json.user.email, 'leaderA@example.com');
  assert.equal(r.json.team.role, 'leader');
  assert.equal(r.json.team.leaderId, r.json.user.id);
  assert.equal(r.json.team.leaderUsername, 'leaderA');
  assert.deepEqual([...r.json.team.permissions].sort(), [...PERMISSIONS].sort());
  assert.equal(PERMISSIONS.length, 15);

  const me = await req('GET', '/api/me', { token: users.leaderA.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.team.role, 'leader');

  // Duplicate username / email, bad email, short password.
  assert.equal(
    (await req('POST', '/api/auth/register', {
      body: { username: 'LEADERA', email: 'other@example.com', password: 'password-123' },
    })).status,
    409
  );
  assert.equal(
    (await req('POST', '/api/auth/register', {
      body: { username: 'someoneelse', email: 'LeaderA@example.com', password: 'password-123' },
    })).status,
    409
  );
  assert.equal(
    (await req('POST', '/api/auth/register', {
      body: { username: 'validname', email: 'not-an-email', password: 'password-123' },
    })).status,
    400
  );
  assert.equal(
    (await req('POST', '/api/auth/register', {
      body: { username: 'validname', email: 'v@example.com', password: 'short' },
    })).status,
    400
  );

  // Login by email works too.
  const byEmail = await req('POST', '/api/auth/login', {
    body: { username: 'leaderA@example.com', password: 'leaderA-password-1' },
  });
  assert.equal(byEmail.status, 200);
  assert.equal(byEmail.json.team.role, 'leader');
});

test('leader profiles belong to the team; outsiders see nothing (404, no public data)', async () => {
  const created = await req('POST', '/api/profiles', { token: users.leaderA.token, body: { profile: PROFILE_P1 } });
  assert.equal(created.status, 201);
  assert.equal(created.json.profile.leaderId, users.leaderA.id);
  assert.equal(created.json.profile.proxy.password, PROXY_PASSWORD); // leader has proxy.view

  const p2 = await req('POST', '/api/profiles', {
    token: users.leaderA.token,
    body: { profile: { id: 'p2', name: 'Leader Profile Two' } },
  });
  assert.equal(p2.status, 201);

  const blob = Buffer.from(JSON.stringify({ cookies: BLOB_MARKER }), 'utf8');
  const put = await req('PUT', '/api/profiles/p1/blob', {
    token: users.leaderA.token,
    body: { data: blob.toString('base64') },
  });
  assert.equal(put.status, 200);

  await register('memberB');
  await register('outsiderC');

  // memberB is still leader of their own team and makes an own profile.
  const own = await req('POST', '/api/profiles', {
    token: users.memberB.token,
    body: { profile: { id: 'own-b', name: 'B Own Profile' } },
  });
  assert.equal(own.status, 201);

  // Outsider: empty list, invisible profile/blob/lock are 404.
  const list = await req('GET', '/api/profiles', { token: users.outsiderC.token });
  assert.equal(list.status, 200);
  assert.equal(list.json.profiles.length, 0);
  assert.equal((await req('GET', '/api/profiles/p1', { token: users.outsiderC.token })).status, 404);
  assert.equal((await req('GET', '/api/profiles/p1/blob', { token: users.outsiderC.token })).status, 404);
  assert.equal((await req('POST', '/api/profiles/p1/lock', { token: users.outsiderC.token })).status, 404);

  // Unauthenticated: nothing.
  assert.equal((await req('GET', '/api/profiles')).status, 401);
  assert.equal((await req('GET', '/api/team')).status, 401);
  assert.equal((await req('GET', '/api/logs')).status, 401);
});

test('member with no grants sees ALL leader profiles, proxy masked, every action 403', async () => {
  const add = await req('POST', '/api/team/members', {
    token: users.leaderA.token,
    body: { username: 'memberB' },
  });
  assert.equal(add.status, 201);
  assert.deepEqual(add.json.member.permissions, []);

  const me = await req('GET', '/api/me', { token: users.memberB.token });
  assert.equal(me.json.team.role, 'member');
  assert.equal(me.json.team.leaderId, users.leaderA.id);
  assert.equal(me.json.team.leaderUsername, 'leaderA');
  assert.deepEqual(me.json.team.permissions, []);

  const team = await req('GET', '/api/team', { token: users.memberB.token });
  assert.equal(team.status, 200);
  assert.equal(team.json.members.length, 2);
  assert.equal(team.json.members[0].role, 'leader');
  assert.equal(team.json.members[1].username, 'memberB');

  // Sees all of the leader's profiles, not their own pre-join profile.
  const list = await req('GET', '/api/profiles', { token: users.memberB.token });
  const ids = list.json.profiles.map((p) => p.id).sort();
  assert.deepEqual(ids, ['p1', 'p2']);
  const p1 = list.json.profiles.find((p) => p.id === 'p1');
  assert.equal(p1.proxy.host, 'proxy.example.com'); // host visible
  assert.equal(p1.proxy.username, '***'); // credentials masked
  assert.equal(p1.proxy.password, '***');
  assert.equal(p1.proxy.masked, true);

  const t = users.memberB.token;
  const cases = [
    ['create', await req('POST', '/api/profiles', { token: t, body: { profile: { id: 'nope1', name: 'Nope' } } }), 'profile.create'],
    ['edit', await req('PUT', '/api/profiles/p1', { token: t, body: { profile: { ...PROFILE_P1, name: 'Hacked' } } }), 'profile.edit'],
    ['delete', await req('DELETE', '/api/profiles/p1', { token: t }), 'profile.delete'],
    ['blob get', await req('GET', '/api/profiles/p1/blob', { token: t }), 'profile.open'],
    ['blob put', await req('PUT', '/api/profiles/p1/blob', { token: t, body: { data: Buffer.from('x').toString('base64') } }), 'profile.open'],
    ['lock', await req('POST', '/api/profiles/p1/lock', { token: t }), 'profile.open'],
    ['clone', await req('POST', '/api/profiles/p1/clone', { token: t, body: {} }), 'profile.clone'],
    ['bulk', await req('POST', '/api/profiles/bulk', { token: t, body: { profiles: [{ id: 'nope2', name: 'Nope' }] } }), 'profile.bulk'],
    ['transfer', await req('POST', '/api/transfer', { token: t, body: { profileId: 'p1', includeProxy: false } }), 'profile.transfer'],
    ['proxy create', await req('POST', '/api/proxies', { token: t, body: { proxy: { name: 'x', host: 'h.example.com' } } }), 'proxy.edit'],
    ['extension create', await req('POST', '/api/extensions', { token: t, body: { extension: { name: 'x', source: 'zip', fileName: 'x.zip' } } }), 'extension.manage'],
    ['team add', await req('POST', '/api/team/members', { token: t, body: { username: 'outsiderC' } }), 'team.manage'],
  ];
  for (const [label, r, permission] of cases) {
    assert.equal(r.status, 403, `${label} should be 403, got ${r.status}`);
    assert.equal(r.json.requiredPermission, permission, `${label} requiredPermission`);
  }

  // Profile was not renamed by the failed edit.
  const check = await req('GET', '/api/profiles/p1', { token: users.leaderA.token });
  assert.equal(check.json.profile.name, 'Leader Profile One');
});

test('grant profile.open+profile.edit: blob/lock/edit work, proxy+fingerprint sub-gates hold', async () => {
  const patch = await req('PATCH', `/api/team/members/${users.memberB.id}`, {
    token: users.leaderA.token,
    body: { permissions: ['profile.open', 'profile.edit'] },
  });
  assert.equal(patch.status, 200);
  assert.deepEqual(patch.json.member.permissions, ['profile.open', 'profile.edit']);

  // Unknown permission strings are rejected.
  assert.equal(
    (await req('PATCH', `/api/team/members/${users.memberB.id}`, {
      token: users.leaderA.token,
      body: { permissions: ['profile.fly'] },
    })).status,
    400
  );

  const t = users.memberB.token;
  const blob = await req('GET', '/api/profiles/p1/blob', { token: t });
  assert.equal(blob.status, 200);
  assert.ok(Buffer.from(blob.json.data, 'base64').toString('utf8').includes(BLOB_MARKER));

  assert.equal((await req('POST', '/api/profiles/p1/lock', { token: t })).status, 200);
  // Single-opener: leader gets 409 with lockedBy while member holds it.
  const conflict = await req('POST', '/api/profiles/p1/lock', { token: users.leaderA.token });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.lockedBy, 'memberB');
  assert.equal((await req('POST', '/api/profiles/p1/heartbeat', { token: t })).status, 200);
  assert.equal((await req('POST', '/api/profiles/p1/unlock', { token: t })).status, 200);

  // Edit with the masked proxy round-tripped: allowed, real credentials kept.
  const maskedProfile = {
    ...PROFILE_P1,
    name: 'Leader Profile One (renamed by member)',
    proxy: { ...PROFILE_P1.proxy, username: '***', password: '***', masked: true },
  };
  const edited = await req('PUT', '/api/profiles/p1', { token: t, body: { profile: maskedProfile } });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  const leaderView = await req('GET', '/api/profiles/p1', { token: users.leaderA.token });
  assert.equal(leaderView.json.profile.proxy.password, PROXY_PASSWORD);
  assert.equal(leaderView.json.profile.proxy.username, 'pxuser');

  // Changing proxy fields needs proxy.edit; fingerprint needs fingerprint.edit.
  const proxyChange = await req('PUT', '/api/profiles/p1', {
    token: t,
    body: { profile: { ...maskedProfile, proxy: { ...maskedProfile.proxy, host: 'other.example.com' } } },
  });
  assert.equal(proxyChange.status, 403);
  assert.equal(proxyChange.json.requiredPermission, 'proxy.edit');

  const fpChange = await req('PUT', '/api/profiles/p1', {
    token: t,
    body: { profile: { ...maskedProfile, fingerprint: { userAgent: 'Other', platform: 'Win32' } } },
  });
  assert.equal(fpChange.status, 403);
  assert.equal(fpChange.json.requiredPermission, 'fingerprint.edit');

  // Create still not granted.
  assert.equal(
    (await req('POST', '/api/profiles', { token: t, body: { profile: { id: 'nope3', name: 'Nope' } } })).status,
    403
  );
});

test('wider grants: create (team-owned), proxy/fingerprint edit, clone, bulk, delete+restore', async () => {
  const grant = [
    'profile.open', 'profile.create', 'profile.edit', 'profile.delete',
    'profile.clone', 'profile.bulk', 'proxy.view', 'proxy.edit', 'fingerprint.edit',
  ];
  const patch = await req('PATCH', `/api/team/members/${users.memberB.id}`, {
    token: users.leaderA.token,
    body: { permissions: grant },
  });
  assert.equal(patch.status, 200);

  const t = users.memberB.token;
  // Now proxy credentials are visible to the member.
  const p1 = await req('GET', '/api/profiles/p1', { token: t });
  assert.equal(p1.json.profile.proxy.password, PROXY_PASSWORD);

  // Member-created profile belongs to the leader's team; leader sees it.
  const created = await req('POST', '/api/profiles', {
    token: t,
    body: { profile: { id: 'p3', name: 'Member Made', proxy: { type: 'socks5', host: 'h.example.com', port: 1080, username: 'u', password: 'p' } } },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.profile.leaderId, users.leaderA.id);
  assert.equal(created.json.profile.createdBy, users.memberB.id);
  const leaderList = await req('GET', '/api/profiles', { token: users.leaderA.token });
  assert.ok(leaderList.json.profiles.some((p) => p.id === 'p3'));

  // Proxy + fingerprint changes now allowed.
  const edited = await req('PATCH', '/api/profiles/p1', {
    token: t,
    body: { profile: { fingerprint: { userAgent: 'New UA', platform: 'Win32' } } },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.profile.fingerprint.userAgent, 'New UA');
  assert.equal(edited.json.profile.proxy.password, PROXY_PASSWORD);

  // Clone copies metadata + blob.
  const clone = await req('POST', '/api/profiles/p1/clone', { token: t, body: { id: 'p1-clone' } });
  assert.equal(clone.status, 201);
  assert.equal(clone.json.profile.hasBlob, true);
  const cloneBlob = await req('GET', '/api/profiles/p1-clone/blob', { token: t });
  assert.equal(cloneBlob.status, 200);
  assert.ok(Buffer.from(cloneBlob.json.data, 'base64').toString('utf8').includes(BLOB_MARKER));

  // Bulk upsert + bulk soft-delete.
  const bulk = await req('POST', '/api/profiles/bulk', {
    token: t,
    body: { profiles: [{ id: 'bulk-1', name: 'Bulk One' }, { id: 'bulk-2', name: 'Bulk Two' }] },
  });
  assert.equal(bulk.status, 200);
  assert.equal(bulk.json.created, 2);
  const bulkDelete = await req('POST', '/api/profiles/bulk-delete', { token: t, body: { ids: ['bulk-2'] } });
  assert.equal(bulkDelete.status, 200);
  assert.equal(bulkDelete.json.deleted, 1);

  // Soft delete + restore by the member (profile.delete granted).
  assert.equal((await req('DELETE', '/api/profiles/bulk-1', { token: t })).status, 200);
  const deletedList = await req('GET', '/api/profiles?deleted=1', { token: users.leaderA.token });
  assert.deepEqual(deletedList.json.profiles.map((p) => p.id).sort(), ['bulk-1', 'bulk-2']);
  const normalList = await req('GET', '/api/profiles', { token: users.leaderA.token });
  assert.ok(!normalList.json.profiles.some((p) => p.id === 'bulk-1'));
  assert.equal((await req('POST', '/api/profiles/bulk-1/restore', { token: t })).status, 200);

  // Permission change takes effect immediately: revoke all, create is 403 again.
  await req('PATCH', `/api/team/members/${users.memberB.id}`, {
    token: users.leaderA.token,
    body: { permissions: [] },
  });
  assert.equal(
    (await req('POST', '/api/profiles', { token: t, body: { profile: { id: 'nope4', name: 'Nope' } } })).status,
    403
  );
});

test('recycle bin: soft delete, deleted list, restore, permanent delete', async () => {
  const t = users.leaderA.token;
  assert.equal((await req('DELETE', '/api/profiles/p2', { token: t })).status, 200);
  const deleted = await req('GET', '/api/profiles?deleted=1', { token: t });
  assert.ok(deleted.json.profiles.some((p) => p.id === 'p2' && p.deletedAt));
  // Deleted profiles cannot be opened/locked/blobbed.
  assert.equal((await req('POST', '/api/profiles/p2/lock', { token: t })).status, 409);
  assert.equal((await req('GET', '/api/profiles/p2/blob', { token: t })).status, 409);
  // Permanent delete requires the soft delete first (p3 is not deleted).
  assert.equal((await req('DELETE', '/api/profiles/p3/permanent', { token: t })).status, 409);
  // Restore, delete again, then permanent.
  assert.equal((await req('POST', '/api/profiles/p2/restore', { token: t })).status, 200);
  assert.equal((await req('POST', '/api/profiles/p2/restore', { token: t })).status, 409);
  assert.equal((await req('DELETE', '/api/profiles/p2', { token: t })).status, 200);
  assert.equal((await req('DELETE', '/api/profiles/p2/permanent', { token: t })).status, 200);
  assert.equal((await req('GET', '/api/profiles/p2', { token: t })).status, 404);
});

test('transfer codes: round-trip with and without proxy, single-use, expiry, list', async () => {
  const leader = users.leaderA.token;
  // With proxy: outsiderC redeems into their own team, credentials included.
  const withProxy = await req('POST', '/api/transfer', {
    token: leader,
    body: { profileId: 'p1', includeProxy: true },
  });
  assert.equal(withProxy.status, 201);
  assert.match(withProxy.json.code, /^MX-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const expiresInMs = new Date(withProxy.json.expiresAt).getTime() - Date.now();
  assert.ok(expiresInMs > 6.9 * 24 * 3600 * 1000 && expiresInMs <= 7 * 24 * 3600 * 1000);

  const redeemed = await req('POST', '/api/transfer/redeem', {
    token: users.outsiderC.token,
    body: { code: withProxy.json.code.toLowerCase() }, // case-insensitive
  });
  assert.equal(redeemed.status, 201, JSON.stringify(redeemed.json));
  assert.notEqual(redeemed.json.profile.id, 'p1');
  assert.equal(redeemed.json.profile.leaderId, users.outsiderC.id);
  assert.equal(redeemed.json.profile.proxy.password, PROXY_PASSWORD);
  assert.equal(redeemed.json.profile.hasBlob, true);
  const redeemedBlob = await req('GET', `/api/profiles/${redeemed.json.profile.id}/blob`, {
    token: users.outsiderC.token,
  });
  assert.ok(Buffer.from(redeemedBlob.json.data, 'base64').toString('utf8').includes(BLOB_MARKER));

  // Single-use.
  const again = await req('POST', '/api/transfer/redeem', {
    token: users.outsiderC.token,
    body: { code: withProxy.json.code },
  });
  assert.equal(again.status, 410);
  assert.equal(again.json.error, 'code_used');

  // Without proxy: proxy stripped entirely.
  await register('leaderD');
  const noProxy = await req('POST', '/api/transfer', {
    token: leader,
    body: { profileId: 'p1', includeProxy: false },
  });
  assert.equal(noProxy.status, 201);
  const redeemed2 = await req('POST', '/api/transfer/redeem', {
    token: users.leaderD.token,
    body: { code: noProxy.json.code },
  });
  assert.equal(redeemed2.status, 201);
  assert.equal(redeemed2.json.profile.proxy, undefined);
  assert.equal(redeemed2.json.profile.hasBlob, true);

  // Unknown + expired codes.
  assert.equal(
    (await req('POST', '/api/transfer/redeem', { token: users.leaderD.token, body: { code: 'MX-AAAA-AAAA-AAAA' } })).status,
    404
  );
  const expiring = await req('POST', '/api/transfer', {
    token: leader,
    body: { profileId: 'p1', includeProxy: false },
  });
  app.db
    .prepare('UPDATE transfers SET expires_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 1000).toISOString(), expiring.json.transfer.id);
  const expired = await req('POST', '/api/transfer/redeem', {
    token: users.leaderD.token,
    body: { code: expiring.json.code },
  });
  assert.equal(expired.status, 410);
  assert.equal(expired.json.error, 'code_expired');

  // Transfer records list: leader sees outgoing with statuses.
  const list = await req('GET', '/api/transfer', { token: leader });
  assert.equal(list.status, 200);
  assert.equal(list.json.transfers.length, 3);
  assert.ok(list.json.transfers.every((x) => x.direction === 'outgoing'));
  assert.equal(list.json.transfers.filter((x) => x.status === 'redeemed').length, 2);
  assert.equal(list.json.transfers.filter((x) => x.status === 'expired').length, 1);
  // Codes themselves are never listed back.
  assert.ok(!JSON.stringify(list.json).includes(withProxy.json.code));
});

test('proxy library: team-visible, masked without proxy.view, mutations need proxy.edit', async () => {
  const leader = users.leaderA.token;
  const created = await req('POST', '/api/proxies', {
    token: leader,
    body: { proxy: { id: 'lib-1', name: 'BD Residential', type: 'socks5', host: 'lib.example.com', port: 1080, username: 'libuser', password: PROXY_PASSWORD } },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.proxy.password, PROXY_PASSWORD);

  // Member with proxy.edit but NOT proxy.view: masked, can edit, masked
  // round-trip does not overwrite stored credentials.
  await req('PATCH', `/api/team/members/${users.memberB.id}`, {
    token: leader,
    body: { permissions: ['proxy.edit'] },
  });
  const t = users.memberB.token;
  const list = await req('GET', '/api/proxies', { token: t });
  assert.equal(list.json.proxies.length, 1);
  assert.equal(list.json.proxies[0].username, '***');
  assert.equal(list.json.proxies[0].password, '***');
  assert.equal(list.json.proxies[0].host, 'lib.example.com');

  const updated = await req('PUT', '/api/proxies/lib-1', {
    token: t,
    body: { proxy: { name: 'BD Residential 2', username: '***', password: '***' } },
  });
  assert.equal(updated.status, 200);
  const leaderView = await req('GET', '/api/proxies/lib-1', { token: leader });
  assert.equal(leaderView.json.proxy.name, 'BD Residential 2');
  assert.equal(leaderView.json.proxy.password, PROXY_PASSWORD);
  assert.equal(leaderView.json.proxy.username, 'libuser');

  const second = await req('POST', '/api/proxies', {
    token: t,
    body: { proxy: { id: 'lib-2', name: 'Temp', host: 'temp.example.com', port: 8080 } },
  });
  assert.equal(second.status, 201);
  assert.equal((await req('DELETE', '/api/proxies/lib-2', { token: t })).status, 200);

  // Without proxy.edit: mutations 403, list still visible (masked).
  await req('PATCH', `/api/team/members/${users.memberB.id}`, { token: leader, body: { permissions: [] } });
  assert.equal((await req('POST', '/api/proxies', { token: t, body: { proxy: { name: 'x', host: 'h' } } })).status, 403);
  assert.equal((await req('PUT', '/api/proxies/lib-1', { token: t, body: { proxy: { name: 'y' } } })).status, 403);
  assert.equal((await req('DELETE', '/api/proxies/lib-1', { token: t })).status, 403);
  assert.equal((await req('GET', '/api/proxies', { token: t })).status, 200);
  // Other teams cannot see the library at all.
  assert.equal((await req('GET', '/api/proxies', { token: users.leaderD.token })).json.proxies.length, 0);
  assert.equal((await req('GET', '/api/proxies/lib-1', { token: users.leaderD.token })).status, 404);
});

test('extensions metadata: team-visible, mutations need extension.manage', async () => {
  const leader = users.leaderA.token;
  const t = users.memberB.token;
  assert.equal(
    (await req('POST', '/api/extensions', { token: t, body: { extension: { name: 'Nope', source: 'zip', fileName: 'n.zip' } } })).status,
    403
  );
  const webstore = await req('POST', '/api/extensions', {
    token: leader,
    body: { extension: { id: 'ext-1', name: 'uBlock Origin', source: 'webstore', storeId: 'cjpalhdlnbpafiamejdnhcphjbkeiagm', assignedProfileIds: ['p1'], assignedGroupIds: ['shop'] } },
  });
  assert.equal(webstore.status, 201);
  assert.deepEqual(webstore.json.extension.assignedProfileIds, ['p1']);
  assert.deepEqual(webstore.json.extension.assignedGroupIds, ['shop']);

  const zip = await req('POST', '/api/extensions', {
    token: leader,
    body: { extension: { id: 'ext-2', name: 'Custom Tool', source: 'zip', fileName: 'custom.zip' } },
  });
  assert.equal(zip.status, 201);
  // Validation: store needs storeId, source enum. Zip needs no fileName
  // (desktop shape {id, name, version, source: 'zip'}).
  assert.equal((await req('POST', '/api/extensions', { token: leader, body: { extension: { name: 'x', source: 'webstore' } } })).status, 400);
  const zipNoFile = await req('POST', '/api/extensions', {
    token: leader,
    body: { extension: { id: 'ext-3', name: 'Zip No File', version: '1.0', source: 'zip' } },
  });
  assert.equal(zipNoFile.status, 201);
  assert.equal(zipNoFile.json.extension.source, 'zip');
  assert.equal((await req('DELETE', '/api/extensions/ext-3', { token: leader })).status, 200);
  assert.equal((await req('POST', '/api/extensions', { token: leader, body: { extension: { name: 'x', source: 'ftp' } } })).status, 400);

  // Member sees the list; with extension.manage can update + delete.
  const list = await req('GET', '/api/extensions', { token: t });
  assert.equal(list.json.extensions.length, 2);
  await req('PATCH', `/api/team/members/${users.memberB.id}`, {
    token: leader,
    body: { permissions: ['extension.manage'] },
  });
  const updated = await req('PATCH', '/api/extensions/ext-1', {
    token: t,
    body: { extension: { assignedProfileIds: ['p1', 'p3'] } },
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.json.extension.assignedProfileIds, ['p1', 'p3']);
  assert.equal((await req('DELETE', '/api/extensions/ext-2', { token: t })).status, 200);
  assert.equal((await req('GET', '/api/extensions', { token: users.leaderD.token })).json.extensions.length, 0);
});

test('team membership conflicts: already member, already in team, leader with members', async () => {
  const leader = users.leaderA.token;
  // Already a member of this team.
  const dup = await req('POST', '/api/team/members', { token: leader, body: { username: 'memberB' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error, 'already_member');
  // Member of another team cannot be added elsewhere.
  const steal = await req('POST', '/api/team/members', { token: users.leaderD.token, body: { username: 'memberB' } });
  assert.equal(steal.status, 409);
  assert.equal(steal.json.error, 'already_in_team');
  // Unregistered target.
  assert.equal(
    (await req('POST', '/api/team/members', { token: leader, body: { username: 'ghostuser' } })).status,
    404
  );
  // A leader who has members cannot join another team.
  await register('leaderF');
  await register('memberG');
  assert.equal(
    (await req('POST', '/api/team/members', { token: users.leaderF.token, body: { email: 'memberG@example.com' } })).status,
    201
  );
  const absorb = await req('POST', '/api/team/members', { token: leader, body: { username: 'leaderF' } });
  assert.equal(absorb.status, 409);
  assert.equal(absorb.json.error, 'has_own_team');
  // Removing a member frees them; leader can then be added after removing theirs.
  assert.equal((await req('DELETE', `/api/team/members/${users.memberG.id}`, { token: users.leaderF.token })).status, 200);
  const gMe = await req('GET', '/api/me', { token: users.memberG.token });
  assert.equal(gMe.json.team.role, 'leader');
});

test('operation log scoping and team.manage delegation limits', async () => {
  const leader = users.leaderA.token;
  const t = users.memberB.token;
  await req('PATCH', `/api/team/members/${users.memberB.id}`, { token: leader, body: { permissions: [] } });

  // Leader sees the whole team's log.
  const leaderLogs = await req('GET', '/api/logs?limit=200', { token: leader });
  assert.equal(leaderLogs.status, 200);
  const actions = new Set(leaderLogs.json.entries.map((e) => e.action));
  for (const expected of [
    'auth.register', 'login.success', 'team.member_add', 'team.permissions_update',
    'profile.create', 'profile.update', 'profile.delete', 'profile.restore',
    'profile.clone', 'profile.lock', 'profile.unlock', 'blob.push', 'blob.pull',
    'transfer.create', 'proxy.create', 'extension.create',
  ]) {
    assert.ok(actions.has(expected), `leader log missing ${expected}`);
  }
  assert.ok(leaderLogs.json.entries.some((e) => e.username === 'memberB'));

  // Plain member sees only their own entries.
  const memberLogs = await req('GET', '/api/logs?limit=200', { token: t });
  assert.ok(memberLogs.json.entries.length > 0);
  assert.ok(memberLogs.json.entries.every((e) => e.userId === users.memberB.id));

  // With team.manage the member sees all team entries and can manage
  // members, but cannot grant team.manage or edit their own permissions.
  await req('PATCH', `/api/team/members/${users.memberB.id}`, {
    token: leader,
    body: { permissions: ['team.manage'] },
  });
  const managerLogs = await req('GET', '/api/logs?limit=200', { token: t });
  assert.ok(managerLogs.json.entries.some((e) => e.username === 'leaderA'));

  await register('memberE');
  const added = await req('POST', '/api/team/members', {
    token: t,
    body: { username: 'memberE', permissions: ['profile.open'] },
  });
  assert.equal(added.status, 201);
  assert.equal(
    (await req('PATCH', `/api/team/members/${users.memberE.id}`, {
      token: t,
      body: { permissions: ['profile.open', 'team.manage'] },
    })).status,
    403
  );
  assert.equal(
    (await req('PATCH', `/api/team/members/${users.memberB.id}`, {
      token: t,
      body: { permissions: ['team.manage', 'profile.delete'] },
    })).status,
    403
  );
  assert.equal((await req('DELETE', `/api/team/members/${users.leaderA.id}`, { token: t })).status, 400);
  // Leader removes memberE again.
  assert.equal((await req('DELETE', `/api/team/members/${users.memberE.id}`, { token: leader })).status, 200);
});

test('leave team: becomes own leader again, own profiles return, re-add by email', async () => {
  const t = users.memberB.token;
  const leave = await req('POST', '/api/team/leave', { token: t });
  assert.equal(leave.status, 200);
  assert.equal(leave.json.team.role, 'leader');
  assert.equal(leave.json.team.leaderId, users.memberB.id);

  const list = await req('GET', '/api/profiles', { token: t });
  assert.deepEqual(list.json.profiles.map((p) => p.id), ['own-b']);
  assert.equal((await req('GET', '/api/profiles/p1', { token: t })).status, 404);

  // Leaving again is an error; leader roster no longer contains memberB.
  assert.equal((await req('POST', '/api/team/leave', { token: t })).status, 400);
  const roster = await req('GET', '/api/team', { token: users.leaderA.token });
  assert.ok(!roster.json.members.some((m) => m.username === 'memberB'));

  // Leader log recorded the departure.
  const logs = await req('GET', '/api/logs?limit=50', { token: users.leaderA.token });
  assert.ok(logs.json.entries.some((e) => e.action === 'team.leave' && e.username === 'memberB'));

  // Re-add by email with a single grant.
  const readd = await req('POST', '/api/team/members', {
    token: users.leaderA.token,
    body: { email: 'memberB@example.com', permissions: ['profile.open'] },
  });
  assert.equal(readd.status, 201);
  assert.deepEqual(readd.json.member.permissions, ['profile.open']);
  assert.equal((await req('GET', '/api/profiles/p1/blob', { token: t })).status, 200);
  assert.equal(
    (await req('POST', '/api/profiles', { token: t, body: { profile: { id: 'nope5', name: 'Nope' } } })).status,
    403
  );
});

test('encrypted at rest: blob marker and proxy password never appear on disk', async () => {
  const stack = [dataDir];
  let filesChecked = 0;
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else {
        filesChecked++;
        const bytes = fs.readFileSync(full);
        assert.equal(bytes.includes(Buffer.from(BLOB_MARKER)), false, `blob plaintext in ${full}`);
        assert.equal(bytes.includes(Buffer.from(PROXY_PASSWORD)), false, `proxy password plaintext in ${full}`);
      }
    }
  }
  assert.ok(filesChecked >= 3, 'expected DB + blob files on disk');
});

test('v1 database migrates in place (old admin + profile keep working)', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const { hashPassword } = require('../src/auth');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-v1-migrate-'));
  // Build a v1-shaped database exactly as the old schema created it.
  const old = new DatabaseSync(path.join(dir, 'antidetect.db'));
  old.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL, password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','member')), token_version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL);
    CREATE UNIQUE INDEX idx_users_username_lower ON users (lower(username));
    CREATE TABLE profiles (id TEXT PRIMARY KEY, owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      metadata TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
    CREATE TABLE profile_assignments (profile_id TEXT NOT NULL, user_id TEXT NOT NULL,
      PRIMARY KEY (profile_id, user_id));
    CREATE TABLE profile_locks (profile_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL,
      acquired_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE blobs (profile_id TEXT PRIMARY KEY, size INTEGER NOT NULL, encrypted_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user_id TEXT,
      username TEXT, action TEXT NOT NULL, target_type TEXT, target_id TEXT, details TEXT, ip TEXT);
  `);
  const now = new Date().toISOString();
  old.prepare('INSERT INTO users VALUES (?, ?, ?, ?, 0, ?)').run(
    'v1-admin-id', 'v1boss', hashPassword('v1boss-password-1'), 'admin', now
  );
  old.prepare('INSERT INTO profiles VALUES (?, ?, ?, ?, ?, ?)').run(
    'v1-profile', 'v1-admin-id', JSON.stringify({ id: 'v1-profile', name: 'From V1' }), now, now, 'v1boss'
  );
  old.close();

  const migrated = createApp({ dataDir: dir, encryptionKey: ENCRYPTION_KEY });
  const addr = await migrated.listen(0, '127.0.0.1');
  const migratedBase = `http://127.0.0.1:${addr.port}`;
  try {
    const login = await fetch(`${migratedBase}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'v1boss', password: 'v1boss-password-1' }),
    }).then((r) => r.json());
    assert.ok(login.token);
    assert.equal(login.team.role, 'leader');
    const profiles = await fetch(`${migratedBase}/api/profiles`, {
      headers: { Authorization: `Bearer ${login.token}` },
    }).then((r) => r.json());
    assert.deepEqual(profiles.profiles.map((p) => p.id), ['v1-profile']);
    assert.equal(profiles.profiles[0].deletedAt, null);
  } finally {
    await migrated.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('login and register rate limits (429)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-v2-rate-'));
  const limited = createApp({
    dataDir: dir,
    encryptionKey: ENCRYPTION_KEY,
    loginMaxAttempts: 3,
    registerMaxAttempts: 2,
  });
  const addr = await limited.listen(0, '127.0.0.1');
  const limitedBase = `http://127.0.0.1:${addr.port}`;
  const call = async (method, pathname, body) => {
    const res = await fetch(`${limitedBase}${pathname}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  try {
    assert.equal((await call('POST', '/api/auth/register', {
      username: 'rateuser', email: 'rate@example.com', password: 'rate-password-1',
    })).status, 201);
    for (let i = 0; i < 3; i++) {
      assert.equal((await call('POST', '/api/auth/login', {
        username: 'rateuser', password: `wrong-${i}`,
      })).status, 401);
    }
    assert.equal((await call('POST', '/api/auth/login', {
      username: 'rateuser', password: 'rate-password-1',
    })).status, 429);

    assert.equal((await call('POST', '/api/auth/register', {
      username: 'rateuser2', email: 'rate2@example.com', password: 'rate-password-1',
    })).status, 201);
    assert.equal((await call('POST', '/api/auth/register', {
      username: 'rateuser3', email: 'rate3@example.com', password: 'rate-password-1',
    })).status, 429);
  } finally {
    await limited.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
