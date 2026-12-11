# AntiDetect Browser

Team-only (4 people) ixBrowser-style antidetect browser system. Own name, logo and code; layout/workflow parity with ixBrowser, no ixBrowser assets. Unlimited profiles, no artificial caps. No billing/licensing/public signup.

## Layout

- `desktop/` — Electron desktop app (Windows-first, English UI). See `desktop/README.md`.
- `server/` — Node sync server (built-ins only, SQLite, AES-256-GCM blob encryption). See `server/README.md`.
- `kernel/` — fingerprint-chromium 150.0.7871.186 Linux build used for local validation + `probe.html`.
- `kernel-validation.json` — measured fingerprint values for two seeds.
- `integration-test.js` / `integration-evidence.json` — desktop sync client against the real server, locally.
- `screenshot.png` — desktop panel with sample profiles.

## Architecture

```
Team PC (AntiDetect Browser desktop)                VPS (later, not deployed yet)
┌─────────────────────────┐             ┌──────────────────────────────────┐
│ Profile panel (Electron)│  HTTPS      │ Nginx :443 antidetect.example.com │
│ fingerprint-chromium    │ ──────────► │  └─► container 127.0.0.1:8787    │
│ per profile: own        │  metadata,  │      caps: 512MB RAM, 0.5 CPU    │
│ user-data-dir, proxy,   │  encrypted  │      SQLite + encrypted blobs    │
│ fingerprint seed        │  blob, lock │      daily backup + off-server   │
└─────────────────────────┘             └──────────────────────────────────┘
Browser runs on the team PC (real Windows fingerprint, PC RAM limits
parallel profiles). VPS only syncs. Default: local storage (no server). A sync server URL can be set in Settings if you re-enable the server.
```

Authenticated proxies: upstream kernel `--proxy-server` does not support
password auth, so the desktop app runs a per-profile localhost relay that
injects proxy credentials (HTTP and SOCKS5 upstream supported).

## Verified locally (2026-12-10)

- Kernel: seeds 111111 vs 987654 → canvas `d043aad8` vs `fc829999`,
  hardwareConcurrency 8 vs 18, WebGL Intel Iris Xe vs NVIDIA RTX 4060,
  Windows UA/platform spoofed on Linux, `--timezone`/`--lang` effective.
- Desktop tests 10/10, server tests 12/12 (re-run by coordinator).
- Cross-integration: desktop SyncClient ↔ real server — login, member
  creation, profile push, blob round-trip, member cannot see unassigned
  profile, lock conflict `409 lockedBy=boss`, no plaintext marker on disk.
- Bulk create 1000 profiles ~15ms, zero user-data-dirs until first launch.
- Windows artifacts exist and were verified by contents:
  `desktop/dist/AntiDetect-Browser-1.0.0-windows-x64.zip` (107MB),
  `desktop/dist/AntiDetect-Browser-1.0.0-portable.exe` (71MB). Unsigned, exe icon/version
  resource not embedded (built on Linux without wine; see desktop README).

## Not verified yet

- Windows runtime: portable exe launch, first-run kernel zip download/extract,
  profile launch on a real Windows PC, SmartScreen behaviour.
- Real third-party proxy check/launch; CDP cookie injection in a live session.
- Fingerprint quality on real sites (Facebook/Gmail) — needs team testing.
- Docker container build/run (Docker absent in build VM; compose YAML parsed,
  caps 512m/0.5 CPU, bind 127.0.0.1:8787).
- VPS deployment: NOT done. No server/DNS touched in this build.

## Deployment (later, on explicit approval)

Full steps in `server/README.md`. Summary: Cloudflare A record
`antidetect` → VPS IP, **DNS-only (grey cloud)** for API sync + Let's Encrypt on
the VPS; AntiDetect Browser files and sync server both live on the VPS; container isolated
with CPU/RAM caps behind Nginx HTTPS vhost for `antidetect.example.com`;
daily backup with off-server copy; rollback = compose down + remove vhost,
cron and DNS record — other VPS services untouched. Verify existing services
(Hisab Ghor, your other VPS services, mail, Guest Browser) before/after.

## Phase 3 (not built)

Synchronizer (mirror actions across profiles), local API/automation (RPA),
profile transfer between members, extension management UI, kernel auto-update,
Windows code signing.
