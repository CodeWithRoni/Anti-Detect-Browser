'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { SyncClient } = require('./desktop/src/core/sync');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidetect-srv-'));
  const port = 18787;
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, 'server'), env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, ANTIDETECT_ADMIN_USERNAME: 'boss', ANTIDETECT_ADMIN_PASSWORD: 'test-pass-123', ANTIDETECT_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
    const a = new SyncClient({ serverUrl: `http://127.0.0.1:${port}` });
    const login = await a.login('boss', 'test-pass-123');
    await a.request('POST', '/api/users', { username: 'member1', password: 'member-pass-123', role: 'member' });
    const profile = { id: 'prof-int-1', name: 'Integration Profile', group: 'Test', tags: ['x'], proxy: null, fingerprint: { seed: 111111 } };
    await a.pushProfile(profile);
    const blob = Buffer.from('SECRET_COOKIE_MARKER_42').toString('base64');
    await a.putBlob(profile.id, blob);
    const got = await a.getBlob(profile.id);
    const b = new SyncClient({ serverUrl: `http://127.0.0.1:${port}` });
    await b.login('member1', 'member-pass-123');
    const beforeAssign = await b.listProfiles();
    await a.request('POST', `/api/profiles/${profile.id}/assign`, { userIds: [(await b.me()).user?.id || (await b.me()).id] });
    await a.lock(profile.id);
    let conflict = null; try { await b.lock(profile.id); } catch (e) { conflict = { status: e.status, lockedBy: e.lockedBy }; }
    await a.unlock(profile.id); await b.lock(profile.id); await b.unlock(profile.id);
    // scan data dir for plaintext marker
    let leak = false; const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (fs.readFileSync(p).includes('SECRET_COOKIE_MARKER_42')) leak = true; });
    walk(dir);
    const result = { loginUser: login.user, blobRoundTrip: got.data === blob, memberSawBeforeAssign: JSON.stringify(beforeAssign).includes('prof-int-1'), lockConflict: conflict, plaintextLeakOnDisk: leak, serverLog: log.trim().split('\n').slice(0, 3) };
    console.log(JSON.stringify(result, null, 2));
    fs.writeFileSync(path.join(__dirname, 'integration-evidence.json'), JSON.stringify(result, null, 2));
    if (!result.blobRoundTrip || result.memberSawBeforeAssign || !conflict || conflict.status !== 409 || leak) process.exitCode = 1;
  } finally { srv.kill('SIGTERM'); }
})().catch(e => { console.error(e); process.exit(1); });
