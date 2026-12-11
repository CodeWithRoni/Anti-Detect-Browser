# AntiDetect Browser sync server — test results

Run: 2026-12-10T17:32:04Z · Node v24.22.1 · `npm test` (node --test) · v2.0.0

```

> antidetect-sync-server@2.0.0 test
> node --test "test/*.test.js"

✔ health is public and ok (89.576464ms)
✔ unauthenticated requests are rejected (29.397065ms)
✔ login succeeds for bootstrap admin, fails with wrong password (366.718045ms)
✔ login is rate-limited after 10 failed attempts (429) (960.421009ms)
✔ admin creates members; members cannot use admin endpoints (357.886696ms)
✔ profile push/pull; member cannot see unassigned profile, can after assign (23.547262ms)
✔ blob round-trips and is encrypted at rest (no plaintext marker on disk) (9.281414ms)
✔ lock conflict returns 409 with lockedBy; unlock frees it (49.873686ms)
✔ lock auto-expires without heartbeat (699.56011ms)
✔ admin can reset a password and delete a user (161.594126ms)
✔ audit log contains the expected actions (2.885252ms)
✔ validation and error shapes (5.244163ms)
✔ register creates an own-team leader with all permissions; duplicates rejected (431.396428ms)
✔ leader profiles belong to the team; outsiders see nothing (404, no public data) (281.787356ms)
✔ member with no grants sees ALL leader profiles, proxy masked, every action 403 (101.025443ms)
✔ grant profile.open+profile.edit: blob/lock/edit work, proxy+fingerprint sub-gates hold (82.201942ms)
✔ wider grants: create (team-owned), proxy/fingerprint edit, clone, bulk, delete+restore (62.825732ms)
✔ recycle bin: soft delete, deleted list, restore, permanent delete (48.620336ms)
✔ transfer codes: round-trip with and without proxy, single-use, expiry, list (121.626392ms)
✔ proxy library: team-visible, masked without proxy.view, mutations need proxy.edit (64.564823ms)
✔ extensions metadata: team-visible, mutations need extension.manage (26.641228ms)
✔ team membership conflicts: already member, already in team, leader with members (186.649432ms)
✔ operation log scoping and team.manage delegation limits (200.180607ms)
✔ leave team: becomes own leader again, own profiles return, re-add by email (22.568503ms)
✔ encrypted at rest: blob marker and proxy password never appear on disk (2.055256ms)
✔ v1 database migrates in place (old admin + profile keep working) (187.176834ms)
✔ login and register rate limits (429) (388.464293ms)
ℹ tests 27
ℹ suites 0
ℹ pass 27
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 3171.511193
```

12 v1 tests (test/server.test.js, unchanged) + 15 v2 tests (test/v2.test.js): register→leader, member sees all profiles + proxy masking, 403 without grant / success with grant (create/edit/delete/blob/lock/clone/bulk/transfer/proxy/extension/team), proxy+fingerprint sub-gates, permission change takes effect, recycle-bin restore/permanent, transfer round-trips with/without proxy + single-use + expiry, proxy library + extensions CRUD, team conflicts (already_in_team/has_own_team), operation-log scoping, team.manage delegation limits, leave/re-add, v1-database in-place migration, login/register rate limits, encrypted-at-rest disk scan (blob marker + proxy password).

Also smoke-tested: production start (NODE_ENV=production + encryption key) serving /api/health and /api/auth/register on 127.0.0.1, and scripts/backup.sh with systemd-style DATA_DIR/ANTIDETECT_BACKUP_DIR (tarball contains antidetect.db + blobs/). Docker not available in this build environment; docker-compose.yml kept as alternative, systemd is the primary deployment path (deploy/antidetect.service).
