'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createApp } = require('../src/app');

const ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
const PLAINTEXT_MARKER = 'ANTIDETECT-PLAINTEXT-MARKER-9f27c1-do-not-store-me';

let app;
let base;
let dataDir;
let adminToken;
let memberToken;
let memberId;
let otherToken;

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

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-test-'));
  app = createApp({
    dataDir,
    encryptionKey: ENCRYPTION_KEY,
    adminUsername: 'boss',
    adminPassword: 'boss-password-1',
  });
  const addr = await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('health is public and ok', async () => {
  const r = await req('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('unauthenticated requests are rejected', async () => {
  assert.equal((await req('GET', '/api/me')).status, 401);
  assert.equal((await req('GET', '/api/profiles')).status, 401);
  assert.equal((await req('GET', '/api/me', { token: 'garbage.token.here' })).status, 401);
});

test('login succeeds for bootstrap admin, fails with wrong password', async () => {
  const bad = await req('POST', '/api/auth/login', {
    body: { username: 'boss', password: 'wrong-password' },
  });
  assert.equal(bad.status, 401);

  const good = await req('POST', '/api/auth/login', {
    body: { username: 'boss', password: 'boss-password-1' },
  });
  assert.equal(good.status, 200);
  assert.ok(good.json.token);
  assert.equal(good.json.user.username, 'boss');
  assert.equal(good.json.user.role, 'admin');
  adminToken = good.json.token;

  const me = await req('GET', '/api/me', { token: adminToken });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.username, 'boss');
});

test('login is rate-limited after 10 failed attempts (429)', async () => {
  for (let i = 0; i < 10; i++) {
    const r = await req('POST', '/api/auth/login', {
      body: { username: 'rate-target', password: `wrong-${i}` },
    });
    assert.equal(r.status, 401, `attempt ${i + 1} should be 401`);
  }
  const limited = await req('POST', '/api/auth/login', {
    body: { username: 'rate-target', password: 'wrong-again' },
  });
  assert.equal(limited.status, 429);
  // A different username from the same IP is not locked out.
  const adminStillOk = await req('POST', '/api/auth/login', {
    body: { username: 'boss', password: 'boss-password-1' },
  });
  assert.equal(adminStillOk.status, 200);
});

test('admin creates members; members cannot use admin endpoints', async () => {
  const created = await req('POST', '/api/users', {
    token: adminToken,
    body: { username: 'member1', password: 'member-password-1', role: 'member' },
  });
  assert.equal(created.status, 201);
  memberId = created.json.user.id;
  assert.ok(memberId);

  const created2 = await req('POST', '/api/users', {
    token: adminToken,
    body: { username: 'member2', password: 'member-password-2' },
  });
  assert.equal(created2.status, 201);
  assert.equal(created2.json.user.role, 'member');

  const dup = await req('POST', '/api/users', {
    token: adminToken,
    body: { username: 'MEMBER1', password: 'whatever-123' },
  });
  assert.equal(dup.status, 409);

  const login = await req('POST', '/api/auth/login', {
    body: { username: 'member1', password: 'member-password-1' },
  });
  assert.equal(login.status, 200);
  memberToken = login.json.token;

  const login2 = await req('POST', '/api/auth/login', {
    body: { username: 'member2', password: 'member-password-2' },
  });
  otherToken = login2.json.token;

  assert.equal((await req('GET', '/api/users', { token: memberToken })).status, 403);
  assert.equal(
    (await req('POST', '/api/users', { token: memberToken, body: { username: 'x1y', password: 'password-123' } })).status,
    403
  );
  assert.equal((await req('GET', '/api/audit', { token: memberToken })).status, 403);

  const users = await req('GET', '/api/users', { token: adminToken });
  assert.equal(users.status, 200);
  assert.equal(users.json.users.length, 3);
});

test('profile push/pull; member cannot see unassigned profile, can after assign', async () => {
  const profile = {
    id: 'profile-001',
    name: 'Shop Account A',
    group: 'shop',
    tags: ['fb', 'ads'],
    proxy: { type: 'http', host: '127.0.0.1', port: 8080 },
    fingerprint: { userAgent: 'Mozilla/5.0', platform: 'Win32' },
  };
  const created = await req('POST', '/api/profiles', { token: adminToken, body: { profile } });
  assert.equal(created.status, 201);
  assert.equal(created.json.profile.name, 'Shop Account A');
  assert.equal(created.json.profile.ownerUsername, 'boss');

  // Member does not see it yet.
  let list = await req('GET', '/api/profiles', { token: memberToken });
  assert.equal(list.status, 200);
  assert.equal(list.json.profiles.length, 0);
  assert.equal((await req('GET', '/api/profiles/profile-001/blob', { token: memberToken })).status, 404);

  // Assign to member1.
  const assign = await req('POST', '/api/profiles/profile-001/assign', {
    token: adminToken,
    body: { userIds: [memberId] },
  });
  assert.equal(assign.status, 200);
  assert.deepEqual(assign.json.assignedUserIds, [memberId]);

  list = await req('GET', '/api/profiles', { token: memberToken });
  assert.equal(list.json.profiles.length, 1);
  assert.equal(list.json.profiles[0].id, 'profile-001');

  // Assigned member can update (push) and admin pulls the change.
  const updated = await req('PUT', '/api/profiles/profile-001', {
    token: memberToken,
    body: { profile: { ...profile, name: 'Shop Account A (renamed)' } },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.profile.name, 'Shop Account A (renamed)');

  const adminList = await req('GET', '/api/profiles', { token: adminToken });
  assert.equal(adminList.json.profiles[0].name, 'Shop Account A (renamed)');

  // Member2 (not assigned) still sees nothing; assigned member cannot delete.
  assert.equal((await req('GET', '/api/profiles', { token: otherToken })).json.profiles.length, 0);
  assert.equal((await req('DELETE', '/api/profiles/profile-001', { token: memberToken })).status, 403);
});

test('blob round-trips and is encrypted at rest (no plaintext marker on disk)', async () => {
  const plaintext = Buffer.from(
    JSON.stringify({ cookies: PLAINTEXT_MARKER, localStorage: { k: PLAINTEXT_MARKER } }),
    'utf8'
  );
  const put = await req('PUT', '/api/profiles/profile-001/blob', {
    token: memberToken,
    body: { data: plaintext.toString('base64') },
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.size, plaintext.length);

  const got = await req('GET', '/api/profiles/profile-001/blob', { token: adminToken });
  assert.equal(got.status, 200);
  assert.equal(Buffer.from(got.json.data, 'base64').toString('utf8'), plaintext.toString('utf8'));

  // Unassigned member cannot pull the blob.
  assert.equal((await req('GET', '/api/profiles/profile-001/blob', { token: otherToken })).status, 404);

  // Raw bytes of every file in the data dir (DB, WAL, blob files) must not
  // contain the plaintext marker or its base64 form.
  const marker = Buffer.from(PLAINTEXT_MARKER, 'utf8');
  const markerB64 = Buffer.from(plaintext.toString('base64'), 'utf8');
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
        assert.equal(bytes.includes(marker), false, `plaintext marker found in ${full}`);
        assert.equal(bytes.includes(markerB64), false, `base64 marker found in ${full}`);
      }
    }
  }
  assert.ok(filesChecked >= 2, 'expected DB + blob files on disk');
});

test('lock conflict returns 409 with lockedBy; unlock frees it', async () => {
  const first = await req('POST', '/api/profiles/profile-001/lock', { token: memberToken });
  assert.equal(first.status, 200);
  assert.equal(first.json.ok, true);

  // Same user re-locking is fine (acts as heartbeat).
  assert.equal((await req('POST', '/api/profiles/profile-001/lock', { token: memberToken })).status, 200);
  assert.equal((await req('POST', '/api/profiles/profile-001/heartbeat', { token: memberToken })).status, 200);

  // Admin is authorized to see the profile but still gets a lock conflict.
  const conflict = await req('POST', '/api/profiles/profile-001/lock', { token: adminToken });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.lockedBy, 'member1');
  assert.ok(conflict.json.since);

  // Non-holder member2 cannot even see the profile; admin heartbeat also conflicts.
  assert.equal((await req('POST', '/api/profiles/profile-001/heartbeat', { token: adminToken })).status, 409);

  const unlock = await req('POST', '/api/profiles/profile-001/unlock', { token: memberToken });
  assert.equal(unlock.status, 200);

  const second = await req('POST', '/api/profiles/profile-001/lock', { token: adminToken });
  assert.equal(second.status, 200);
  assert.equal((await req('POST', '/api/profiles/profile-001/unlock', { token: adminToken })).status, 200);
});

test('lock auto-expires without heartbeat', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-test-expiry-'));
  const shortApp = createApp({
    dataDir: dir,
    encryptionKey: ENCRYPTION_KEY,
    adminUsername: 'boss',
    adminPassword: 'boss-password-1',
    lockTtlMs: 250,
  });
  const addr = await shortApp.listen(0, '127.0.0.1');
  const shortBase = `http://127.0.0.1:${addr.port}`;
  const call = async (method, pathname, token, body) => {
    const res = await fetch(`${shortBase}${pathname}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  try {
    const login = await call('POST', '/api/auth/login', null, { username: 'boss', password: 'boss-password-1' });
    const token = login.json.token;
    await call('POST', '/api/users', token, { username: 'member1', password: 'member-password-1' });
    const memberLogin = await call('POST', '/api/auth/login', null, {
      username: 'member1', password: 'member-password-1',
    });
    const mToken = memberLogin.json.token;
    const users = await call('GET', '/api/users', token);
    const mId = users.json.users.find((u) => u.username === 'member1').id;
    await call('POST', '/api/profiles', token, { profile: { id: 'p-exp', name: 'Expiry' } });
    await call('POST', '/api/profiles/p-exp/assign', token, { userIds: [mId] });

    assert.equal((await call('POST', '/api/profiles/p-exp/lock', mToken)).status, 200);
    assert.equal((await call('POST', '/api/profiles/p-exp/lock', token)).status, 409);
    await new Promise((r) => setTimeout(r, 400)); // past the 250ms TTL, no heartbeat
    const after = await call('POST', '/api/profiles/p-exp/lock', token);
    assert.equal(after.status, 200, 'expired lock should be takeable');
  } finally {
    await shortApp.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('admin can reset a password and delete a user', async () => {
  const reset = await req('POST', `/api/users/${memberId}/password`, {
    token: adminToken,
    body: { password: 'new-member-password' },
  });
  assert.equal(reset.status, 200);
  // Password reset revokes previously issued tokens.
  assert.equal((await req('GET', '/api/me', { token: memberToken })).status, 401);
  assert.equal(
    (await req('POST', '/api/auth/login', { body: { username: 'member1', password: 'member-password-1' } })).status,
    401
  );
  const relogin = await req('POST', '/api/auth/login', {
    body: { username: 'member1', password: 'new-member-password' },
  });
  assert.equal(relogin.status, 200);
  memberToken = relogin.json.token;

  const users = await req('GET', '/api/users', { token: adminToken });
  const member2 = users.json.users.find((u) => u.username === 'member2');
  assert.equal((await req('DELETE', `/api/users/${member2.id}`, { token: adminToken })).status, 200);
  // Deleted user's token stops working immediately.
  assert.equal((await req('GET', '/api/me', { token: otherToken })).status, 401);
});

test('audit log contains the expected actions', async () => {
  const r = await req('GET', '/api/audit?limit=200', { token: adminToken });
  assert.equal(r.status, 200);
  const actions = new Set(r.json.entries.map((e) => e.action));
  for (const expected of [
    'login.success',
    'login.failure',
    'login.rate_limited',
    'user.create',
    'user.delete',
    'user.password_reset',
    'profile.create',
    'profile.update',
    'profile.assign',
    'profile.lock',
    'profile.unlock',
    'profile.lock_conflict',
    'blob.push',
    'blob.pull',
  ]) {
    assert.ok(actions.has(expected), `audit log is missing ${expected}`);
  }
});

test('validation and error shapes', async () => {
  const badProfile = await req('POST', '/api/profiles', {
    token: adminToken,
    body: { profile: { id: '../escape', name: 'x' } },
  });
  assert.equal(badProfile.status, 400);
  assert.equal(badProfile.json.error, 'invalid_request');

  const mismatch = await req('PUT', '/api/profiles/profile-001', {
    token: adminToken,
    body: { profile: { id: 'other-id', name: 'x' } },
  });
  assert.equal(mismatch.status, 400);

  const notFound = await req('GET', '/api/nope', { token: adminToken });
  assert.equal(notFound.status, 404);
  assert.ok(!JSON.stringify(notFound.json).includes('at '), 'no stack traces to client');
});
