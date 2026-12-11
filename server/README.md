# AntiDetect Browser Sync Server

**AntiDetect Browser.** Team profile sync server for AntiDetect Browser
(ixBrowser-style antidetect browser). Desktop/Android apps register, log
in, sync profile metadata + an encrypted "essential data" blob per
profile, and take a lock while a profile is open so two people never run
the same profile at once.

- **Stack:** Node 24 built-ins only — `node:http`, `node:sqlite`,
  `node:crypto`. Zero npm dependencies, no external services.
- **Storage:** one SQLite file (`data/antidetect.db`, WAL) + one encrypted
  file per profile blob (`data/blobs/<profileId>.enc`).
- **Profiles are unlimited** — no count caps anywhere. The only size
  limit is per-blob (default 50 MB decoded, `ANTIDETECT_MAX_BLOB_BYTES`).
- **Default:** local storage (no server). The server in this folder is retained but disabled by default; if you re-enable it, its public URL would be `https://antidetect.example.com` (TODO: replace with your own domain — docs only, nothing in this folder deploys itself; see Deployment at the bottom).
- **v1 databases migrate in place** on first start (new columns/tables
  are added; existing users/profiles keep working).

## Account & team model (v2)

- **Anyone can register** (`POST /api/auth/register` with username,
  email, password). A fresh account is **leader of its own team** and
  implicitly holds every permission in that team.
- A **leader adds members** by username or email
  (`POST /api/team/members`); the target must already be registered.
  There is no invite/accept step — adding is immediate, so only add
  people who agreed to join.
- A **member sees ALL of the leader's profiles** (list + get metadata),
  but can only perform the actions the leader granted. Every mutation is
  gated server-side; missing permission → `403` with
  `requiredPermission` in the body.
- **Profiles belong to the team** (the leader), not to whoever created
  them. A member-created profile stays with the team if the member
  leaves or is removed.
- **One team at a time:** a user belongs to at most one team as a
  member. Adding someone who is already a member of another team →
  `409 already_in_team` (they must leave / be removed first). Adding a
  leader who has members of their own → `409 has_own_team` (they must
  remove their members first, so nobody is orphaned). Adding someone
  already in your team → `409 already_member`.
- A member's **own pre-join profiles/proxies/extensions are not moved**:
  they stay under their own leader id, invisible while they are a
  member of your team, and visible again when they leave
  (`POST /api/team/leave`) or are removed — at which point they are
  leader of their own team again.
- Permission changes and team changes **take effect immediately**
  (the user row is re-read on every request; tokens stay valid).
- The optional **server admin** (bootstrapped from env on an empty DB,
  role `admin`) is separate from team leaders: it sees/manages
  everything, manages accounts via `/api/users`, and reads the global
  `/api/audit` log. Registered users are never admins, and the admin
  cannot be added as a team member.

### Permissions

Exact strings; leader has all implicitly (in their own team only —
being leader of your own team grants nothing in somebody else's team):

| Permission | Gates |
|---|---|
| `profile.open` | Lock/heartbeat, blob GET **and** blob PUT (whoever may open a profile pulls its cookie/session blob and pushes it back on close) |
| `profile.create` | Create a profile; also required to redeem a transfer code into the team |
| `profile.edit` | Update profile metadata |
| `profile.delete` | Soft-delete, restore, permanent delete, bulk-delete |
| `profile.clone` | Clone a profile (metadata + blob) |
| `profile.bulk` | Bulk upsert / bulk-delete endpoints (plus the per-item create/edit/delete gates) |
| `proxy.view` | See proxy credentials (otherwise masked `***`); also required to create a transfer code with `includeProxy: true` |
| `proxy.edit` | Proxy library create/update/delete; changing a profile's proxy fields; creating a profile that carries proxy credentials |
| `cookie.import` | Reserved for desktop-UI enforcement (cookie data travels inside the `profile.open`-gated blob; no dedicated server endpoint in v2) |
| `cookie.export` | Same as `cookie.import` |
| `fingerprint.edit` | Changing a profile's `fingerprint` fields on update |
| `profile.transfer` | Create transfer codes |
| `extension.manage` | Extension metadata create/update/delete |
| `team.manage` | Add/remove members, change member permissions, see full team operation log |
| `api.use` | Reserved (no public API-key surface in v2); stored/returned for the desktop app |

Notes:

- Updating a profile only requires `proxy.edit` / `fingerprint.edit`
  when those portions actually **change**. Round-tripping the masked
  proxy (`***`) a member without `proxy.view` received is not a change
  and never overwrites the real credentials.
- `team.manage` delegation limits: only the leader can grant/revoke
  `team.manage`, and a `team.manage` member cannot change their own
  permissions or remove the leader. Treat `team.manage` as near-leader
  trust anyway — they can grant themselves everything except
  `team.manage` itself via another account they control.
- Legacy v1 **profile assignments** still exist as an explicit
  cross-team share: the owning team's leader assigns a profile to an
  outside user, who then holds implicit `profile.open` / `profile.edit`
  / `proxy.view` on that one profile only. Team members don't need
  assignments (they already see everything).

### Locking (single opener)

`POST /lock` succeeds if the profile is free, already locked by you, or
the previous lock expired; otherwise `409 {lockedBy, since}`. Locks
auto-expire after 3 minutes without a heartbeat (`ANTIDETECT_LOCK_TTL_MS`);
apps should heartbeat about every 60 s while a profile is open and
`/unlock` on close. The holder can always unlock (even if
`profile.open` was revoked mid-session); the team leader / server admin
can force-unlock. Locking is cooperative: the server does not refuse a
blob push from a non-holder, so apps must lock before opening.

### Recycle bin

`DELETE /api/profiles/:id` is a **soft delete** (`deletedAt` set, lock
released). Deleted profiles are excluded from the normal list, shown by
`?deleted=1` (`?deleted=all` shows everything), and cannot be
opened/locked/blobbed/edited/cloned/transferred (`409 profile_deleted`)
until restored (`POST /api/profiles/:id/restore`). Permanent deletion
(`DELETE /api/profiles/:id/permanent`) requires the soft delete first
and removes metadata, assignments, lock and blob. Restore/permanent
require `profile.delete`.

### Transfer codes

`POST /api/transfer {profileId, includeProxy}` (`profile.transfer`;
plus `proxy.view` when `includeProxy` is true) snapshots the profile
metadata + blob at creation time and returns a one-time code
(`MX-XXXX-XXXX-XXXX`, shown once; only its SHA-256 hash is stored) that
expires after **7 days**. `POST /api/transfer/redeem {code}` creates a
copy (new id, profile + blob) in the redeemer's team; proxy data is
included only if the code was created with `includeProxy: true`,
otherwise it is stripped entirely. Codes are single-use
(`410 code_used` / `410 code_expired` / `404 code_not_found`), redeem
attempts are rate-limited, and members need `profile.create` to redeem
into their team. `GET /api/transfer` lists the team's outgoing codes
and codes the caller redeemed (status `active|redeemed|expired`; codes
themselves are never listed back). Later edits to — or deletion of —
the source profile do not change what a code delivers.

### Encryption at rest

Blobs are stored as `MXB1 | IV(12) | authTag(16) | ciphertext` using
AES-256-GCM with `ANTIDETECT_ENCRYPTION_KEY`; stored bytes never contain
the plaintext (verified by test). Proxy passwords inside profile
metadata and proxy-library usernames/passwords are encrypted with the
same key (`enc:v1:<base64>`) and decrypted only for `proxy.view`
holders; everyone else sees `***`. **If the key is lost, blobs and
proxy credentials are unrecoverable** — back the key up separately
from the data backups.

## API

All bodies JSON. Errors: `{ "error": "<code>", "message": "<text>" }`
(403s add `requiredPermission`; lock conflicts add `lockedBy`/`since`).
No stack traces are ever sent. Invisible resources return `404` so
existence is not leaked; there is no public profile data — everything
except health/register/login needs a Bearer token.

### Auth & team

| Method & path | Who | Description |
|---|---|---|
| `GET /api/health` | public | `{ok:true}` |
| `POST /api/auth/register` | public | `{username,email,password}` → `201 {token, user, team}`; new account leads its own team. Rate-limited per IP (default 60/hour → `429`). Duplicate username/email → `409`. |
| `POST /api/auth/login` | public | `{username,password}` (username **or email**) → `{token, user, team}`. Rate-limited: 10 failed attempts / 15 min per IP+identifier → `429`. |
| `GET /api/me` | any | `{user:{id,username,email,role}, team:{leaderId,leaderUsername,role:'leader'\|'member',permissions:[...]}}` |
| `GET /api/team` | any | `{team, members:[{id,userId,username,email,role,permissions,joinedAt}] (leader first, all permissions), allPermissions:[...]}` |
| `POST /api/team/members` | leader / `team.manage` | `{username}` or `{email}`, optional `permissions:[...]` (default none) → `201 {member}`. Conflicts: `409 already_member` / `already_in_team` / `has_own_team`; unregistered → `404`. |
| `PATCH /api/team/members/:userId` | leader / `team.manage` | `{permissions:[...]}` replaces grants; takes effect immediately. Leader cannot be edited; only leader grants/revokes `team.manage`. |
| `DELETE /api/team/members/:userId` | leader / `team.manage` | Removes member (they become own leader; their locks/assignments on team profiles are dropped). |
| `POST /api/team/leave` | member | Leave the team, become own leader again → `{ok, team}`. |

### Profiles

Profile `id`: 1–128 chars of letters/digits/`.`/`-`/`_`, **globally
unique** (use UUIDs). `name` required (≤200 chars). All other fields
(`group`, `tags`, `proxy`, `fingerprint`, …) are stored as-is (JSON),
so the desktop app can evolve its schema without server changes.
Server-managed fields (`leaderId`, `ownerId`, `createdBy`,
`assignedUserIds`, `deletedAt`, `lockedBy`, `hasBlob`, …) are added on
read and override same-named client fields. `ownerId`/`ownerUsername`
are v1 aliases of `leaderId`/`leaderUsername`.

| Method & path | Permission | Description |
|---|---|---|
| `GET /api/profiles` | any team member | All team profiles (metadata; proxy credentials masked without `proxy.view`). Query: `?deleted=1` recycle bin, `?deleted=all`, `?group=`, `?search=` (name/tags). |
| `POST /api/profiles` | `profile.create` (new) / `profile.edit` (existing id = upsert) | `{profile:{id,name,...}}` → `201` created / `200` updated |
| `GET /api/profiles/:id` | any team member | Single profile |
| `PUT /api/profiles/:id` | `profile.edit` (+ sub-gates) | Full update; id must match URL. Unknown id = create (`profile.create`). |
| `PATCH /api/profiles/:id` | `profile.edit` (+ sub-gates) | Partial update merged over stored profile |
| `DELETE /api/profiles/:id` | `profile.delete` | Soft delete → recycle bin |
| `POST /api/profiles/:id/restore` | `profile.delete` | Restore from recycle bin |
| `DELETE /api/profiles/:id/permanent` | `profile.delete` | Permanent delete (soft-delete first) |
| `POST /api/profiles/:id/clone` | `profile.clone` | `{id?, name?}` → `201` copy incl. blob |
| `POST /api/profiles/bulk` | `profile.bulk` + per-item gates | `{profiles:[...]}` (1–500) upsert, all-or-nothing validation → `{profiles, created, updated}` |
| `POST /api/profiles/bulk-delete` | `profile.bulk` + `profile.delete` | `{ids:[...]}` soft-delete → `{ok, deleted, skipped}` |
| `POST /api/profiles/:id/assign` | owning leader / admin | Legacy cross-team share: `{userIds:[...]}` replaces assignment list |
| `PUT /api/profiles/:id/blob` | `profile.open` | `{data:"<base64>"}` stored AES-256-GCM encrypted. Max 50 MB decoded by default. |
| `GET /api/profiles/:id/blob` | `profile.open` | `{data:"<base64>", size, sha256, updatedAt, updatedBy}`; `404 blob_not_found` if none yet |
| `POST /api/profiles/:id/lock` | `profile.open` | `200 {ok, lockedBy, since, lockTtlMs}` or `409 {lockedBy, since}` |
| `POST /api/profiles/:id/unlock` | holder / leader / admin | Idempotent |
| `POST /api/profiles/:id/heartbeat` | `profile.open` (holder) | Extends the lock |

### Transfer, proxies, extensions, logs

| Method & path | Permission | Description |
|---|---|---|
| `POST /api/transfer` | `profile.transfer` (+`proxy.view` if `includeProxy`) | `{profileId, includeProxy}` → `201 {code, expiresAt, transfer}`; 7-day expiry |
| `POST /api/transfer/redeem` | `profile.create` (members) | `{code}` → `201 {profile, transfer}` copy in redeemer's team; single-use |
| `GET /api/transfer` | any | Outgoing + redeemed-by-me transfer records with status |
| `GET /api/proxies` / `GET /api/proxies/:id` | any team member | Team proxy library; credentials masked without `proxy.view` |
| `POST /api/proxies` | `proxy.edit` | `{proxy:{id?,name,type,host,port,username,password,...}}` (flat body also accepted) |
| `PUT`/`PATCH /api/proxies/:id` | `proxy.edit` | Partial update; masked `***` credentials are preserved, not overwritten |
| `DELETE /api/proxies/:id` | `proxy.edit` | Delete from library |
| `GET /api/extensions` / `GET /api/extensions/:id` | any team member | Team extension metadata |
| `POST /api/extensions` | `extension.manage` | `{extension:{id?,name,source:'webstore'\|'zip',storeId,fileName,assignedProfileIds,assignedGroupIds}}` (`profileIds`/`groupIds` aliases accepted; `storeId` required for webstore, `fileName` for zip) |
| `PUT`/`PATCH /api/extensions/:id` | `extension.manage` | Partial update (incl. assignments) |
| `DELETE /api/extensions/:id` | `extension.manage` | Delete metadata |
| `GET /api/logs?limit=100&action=` | any | Team operation log, newest first (max 500). Leader + `team.manage` see all team entries; other members see only their own. Covers register/login, member add/remove/leave, permission changes, profile CRUD/clone/bulk, lock/unlock/conflict, blob push/pull, transfer create/redeem, proxy/extension changes. |
| `GET /api/audit?limit=100` | server admin | Legacy global audit log |
| `GET/POST /api/users`, `DELETE /api/users/:id`, `POST /api/users/:id/password` | server admin | Legacy account management (create with optional email/role; password reset revokes tokens; deleting a leader frees their members to lead their own teams) |

## Environment variables

See `.env.example` for the annotated list. The important ones:

| Variable | Required | Notes |
|---|---|---|
| `ANTIDETECT_ENCRYPTION_KEY` | **Yes in production** | 32 bytes base64 or 64 hex chars. Server refuses to start in production without it; locally it falls back to an ephemeral key with a loud warning (blobs unreadable after restart). |
| `ANTIDETECT_ADMIN_USERNAME` / `ANTIDETECT_ADMIN_PASSWORD` | No | Optional server-admin bootstrap, first run on empty DB only. Registration works without it. |
| `ANTIDETECT_TOKEN_SECRET` | No | HMAC secret for tokens. If unset, derived from the encryption key. |
| `ANTIDETECT_TOKEN_TTL_HOURS` | No | Default `168` (7 days). |
| `ANTIDETECT_LOCK_TTL_MS` | No | Default `180000` (3 min). |
| `ANTIDETECT_LOGIN_MAX_ATTEMPTS` / `ANTIDETECT_LOGIN_WINDOW_MS` | No | Defaults `10` / `900000` (15 min), per IP+identifier on failures. |
| `ANTIDETECT_REGISTER_MAX_ATTEMPTS` / `ANTIDETECT_REGISTER_WINDOW_MS` | No | Defaults `60` / `3600000` (1 hour), per IP. |
| `ANTIDETECT_TRANSFER_TTL_MS` | No | Default `604800000` (7 days). |
| `ANTIDETECT_MAX_BLOB_BYTES` | No | Default `52428800` (50 MB decoded). |
| `ANTIDETECT_MAX_BODY_BYTES` | No | Default `2097152` (2 MB) for non-blob JSON. |
| `ANTIDETECT_CORS_ORIGINS` | No | Comma-separated browser origins. Unset = no CORS (right for the desktop app). |
| `ANTIDETECT_TRUST_PROXY` | systemd/Docker set `1` | Trust `X-Forwarded-For` for rate limiting. Only behind your own Nginx. |
| `PORT` / `HOST` / `DATA_DIR` | Local runs | Defaults `8787` / `127.0.0.1` / `./data`. |

Generate secrets:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"  # encryption key
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"     # token secret (optional)
```

## Run locally

```sh
cd server
cp .env.example .env   # fill in ANTIDETECT_ENCRYPTION_KEY
# Node does not auto-load .env; export it or pass values inline:
set -a; . ./.env; set +a
npm start              # http://127.0.0.1:8787
curl http://127.0.0.1:8787/api/health
```

## Tests

```sh
npm test
```

`node --test` boots the real server on ephemeral ports with temp data
dirs. `test/server.test.js` keeps the v1 behaviour covered (bootstrap
admin, assignments, lock conflict/expiry, blob encryption scan, audit,
rate limit); `test/v2.test.js` covers registration → leader, member
visibility + masking, 403-without-grant / success-with-grant for
create/edit/delete/blob/lock/clone/bulk/transfer/proxy/extension/team,
proxy+fingerprint sub-gates, permission changes taking effect,
recycle-bin restore/permanent, transfer round-trips with/without
proxy + single-use + expiry, proxy library and extension CRUD, team
conflicts (`already_in_team`, `has_own_team`), operation-log scoping,
`team.manage` delegation limits, leave/re-add, v1-database migration,
login/register rate limits, and scanning the whole data dir to prove
blob plaintext and proxy passwords are never on disk.

## Deployment (VPS, when approved — not done yet)

Target (only if you re-enable the server; local storage is the default for now): `https://antidetect.example.com` on the existing VPS. **The VPS
has no Docker**, so the primary path is an **isolated systemd service**:
dedicated `antidetect` user, `MemoryMax=512M`, `CPUQuota=50%`, binds
**127.0.0.1:8787 only**, sandboxed filesystem, Nginx HTTPS vhost in
front. Nothing else on the VPS is modified except one new Nginx vhost
and the DNS record. Ready-made files: `deploy/antidetect.service`,
`deploy/nginx-antidetect.conf`.

1. **DNS (Cloudflare):** add an `A` record `antidetect` → the VPS IP with
   proxy status **DNS only (grey cloud)**, so Let's Encrypt issuance
   and the real client IP work directly. (No DNS change has been made
   yet; do this only when deployment is approved.)
2. **Install Node 24** if absent (NodeSource or official tarball) and
   confirm `node --version` ≥ 24. No npm install step exists (zero
   dependencies).
3. **User + directories:**
   ```sh
   sudo useradd --system --home /var/lib/antidetect --shell /usr/sbin/nologin antidetect
   sudo mkdir -p /opt/antidetect /var/lib/antidetect/data /var/backups/antidetect /etc/antidetect
   # copy this server/ folder to /opt/antidetect/server (git clone or rsync)
   sudo chown -R antidetect:antidetect /var/lib/antidetect /var/backups/antidetect
   sudo chown -R root:antidetect /opt/antidetect/server   # code read-only for the service user
   ```
4. **Configure secrets:**
   ```sh
   sudo cp /opt/antidetect/server/.env.example /etc/antidetect/antidetect.env
   sudoedit /etc/antidetect/antidetect.env   # set ANTIDETECT_ENCRYPTION_KEY (generated,
                                    # backed up separately); admin bootstrap optional
   sudo chmod 600 /etc/antidetect/antidetect.env
   sudo chown root:antidetect /etc/antidetect/antidetect.env
   ```
5. **Service:**
   ```sh
   sudo cp /opt/antidetect/server/deploy/antidetect.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now antidetect
   systemctl status antidetect
   curl http://127.0.0.1:8787/api/health    # {"ok":true}
   ```
6. **Nginx vhost + HTTPS:**
   ```sh
   sudo cp /opt/antidetect/server/deploy/nginx-antidetect.conf \
       /etc/nginx/sites-available/antidetect.example.com
   sudo ln -s /etc/nginx/sites-available/antidetect.example.com /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d antidetect.example.com   # or the VPS's existing
                                                   # Hestia/acme.sh tooling
   curl https://antidetect.example.com/api/health   # {"ok":true}
   ```
   The vhost sets `client_max_body_size 70m` (50 MB blob ≈ 67 MB
   base64 JSON) and forwards `X-Forwarded-For`/`X-Forwarded-Proto`;
   the unit sets `ANTIDETECT_TRUST_PROXY=1` to match.
7. **Daily backup cron** (as the `antidetect` user; `sudo crontab -u antidetect -e`):
   ```cron
   15 3 * * * DATA_DIR=/var/lib/antidetect/data ANTIDETECT_BACKUP_DIR=/var/backups/antidetect sh /opt/antidetect/server/scripts/backup.sh >> /var/log/antidetect-backup.log 2>&1
   ```
   Tarballs (consistent SQLite snapshot + encrypted blobs) land in
   `/var/backups/antidetect/`, newest 14 kept. For an **off-server copy**,
   set `ANTIDETECT_BACKUP_REMOTE=user@backup-host:/path/` in the cron line
   (key-based SSH + rsync; see `scripts/backup.sh`) or add an
   `rclone copy` line. Backups hold encrypted blobs — keep
   `ANTIDETECT_ENCRYPTION_KEY` backed up separately or restores are useless.
8. **Update later:** copy new code to `/opt/antidetect/server` (keep a
   `server.prev` copy for rollback), then
   `sudo systemctl restart antidetect` and check `/api/health`. Data in
   `/var/lib/antidetect/data` is untouched; schema migrations run in place.
9. **Rollback:** `sudo systemctl stop antidetect`, restore the previous
   code copy (`server.prev`), `sudo systemctl start antidetect`. If a
   migration ever needs undoing, restore the pre-update backup tarball
   (below). **Full removal:** stop+disable the service, remove the
   unit, Nginx vhost (+ reload), cron line and DNS record, and delete
   `/opt/antidetect`, `/var/lib/antidetect`, `/var/backups/antidetect`,
   `/etc/antidetect` and the `antidetect` user. No other service is touched.

### Restore from backup

```sh
sudo systemctl stop antidetect
sudo -u antidetect sh -c 'rm -rf /var/lib/antidetect/data/* && tar -xzf /var/backups/antidetect/antidetect-backup-YYYYMMDD-HHMMSS.tar.gz -C /var/lib/antidetect/data'
sudo systemctl start antidetect
curl http://127.0.0.1:8787/api/health
```
(Requires the same `ANTIDETECT_ENCRYPTION_KEY` in `/etc/antidetect/antidetect.env`.)

### Docker alternative

`docker-compose.yml` + `Dockerfile` remain as an alternative for hosts
that do have Docker: container capped at 512 MB / 0.5 CPU, loopback-only
`127.0.0.1:8787`, non-root, read-only rootfs, `antidetect-data` volume,
`./backups` bind mount. `cp .env.example .env`, fill in the key,
`docker compose up -d --build`, then the same Nginx vhost as above.
Backup: `docker exec antidetect-server sh /app/scripts/backup.sh`.

## Architecture

```
Desktop/Android app (each team device)
        │  HTTPS, Authorization: Bearer <token>
        ▼
Nginx on VPS (antidetect.example.com, HTTPS)
        │  reverse proxy
        ▼
127.0.0.1:8787 ── systemd service "antidetect" (MemoryMax 512M, CPUQuota 50%)
                    ├─ Node 24 server (src/server.js → src/app.js)
                    ├─ /var/lib/antidetect/data
                    │    ├─ antidetect.db   (users/teams, profiles, proxies,
                    │    │               extensions, transfers, locks, log)
                    │    └─ blobs/*.enc (AES-256-GCM encrypted)
                    └─ /var/backups/antidetect (daily tar.gz, keep 14, rsync off-server)
```

| File | Purpose |
|---|---|
| `src/server.js` | Entry point: port/host env, graceful shutdown |
| `src/app.js` | Router + all endpoint handlers, permissions, rate limiting, headers |
| `src/db.js` | SQLite open + v2 schema + v1 migration + audit writer |
| `src/auth.js` | scrypt password hashing, HMAC-signed expiring tokens |
| `src/blobCrypto.js` | AES-256-GCM blob encryption, key parsing |
| `test/server.test.js` | v1 behaviour end-to-end tests |
| `test/v2.test.js` | v2 team/permission/transfer/etc. end-to-end tests |
| `scripts/backup.sh` | Consistent DB snapshot + blobs tar.gz with rotation + optional rsync |
| `deploy/antidetect.service` | Isolated systemd unit |
| `deploy/nginx-antidetect.conf` | Nginx vhost example |

## Security notes

- Passwords: scrypt (N=16384, r=8, p=1, 64-byte hash, per-user salt),
  timing-safe comparison; unknown identifiers verify against a dummy hash.
- Tokens: HMAC-SHA256 signed, expiry enforced, user re-checked in DB per
  request (deletion, team/permission change and password reset take
  effect immediately). No server-side session store.
- Rate limits: login failures per IP+identifier, registrations per IP,
  failed transfer redeems per IP+user → `429`.
- Blobs and proxy credentials AES-256-GCM encrypted at rest; key only
  from env, never stored. Transfer codes stored only as SHA-256 hashes.
- Permissions enforced server-side on every mutation; invisible
  resources 404; proxy credentials masked without `proxy.view`,
  including the transfer-code exfiltration path.
- Headers on every response: `nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'`,
  `Cache-Control: no-store`, HSTS when behind HTTPS. CORS off unless
  explicitly allow-listed.
- Body size limits, strict id/username/email validation, parameterized
  SQL everywhere, generic error bodies (no stack traces).
- Service isolation: dedicated user, memory/CPU caps, loopback-only
  bind, `ProtectSystem=strict`, `NoNewPrivileges`, private tmp/devices.
- Residual risks to know: anyone with VPS root or the env key can
  decrypt blobs; a stolen token works until it expires (7 days default)
  or the password is reset / account deleted; a member with
  `profile.open` can read that profile's cookie blob by design;
  `team.manage` is near-leader trust (see Permissions notes); public
  registration means anyone can create an account and their own team —
  the server itself holds no public data, but watch disk usage from
  blob uploads (per-blob cap exists; there is no per-account quota).
  Keep HTTPS on and passwords strong/unique.
