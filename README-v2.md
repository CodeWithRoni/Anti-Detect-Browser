# Mirexa v2.0.0 — Anti Detect Browser

Team-only ixBrowser-style antidetect browser. All ixBrowser features implemented
except #24 built-in proxy shop and #45 plans/payment (user-excluded).
Unlimited profiles, no artificial limits. Anyone registers → own team leader;
leader adds members; members see all leader profiles but only perform granted
actions (15 granular permissions, server-enforced 403 + UI gating, desktop+APK).

## Deliverables (verified to exist)
- `desktop/dist/Mirexa-2.0.0-portable.exe` (74,416,296 B, unsigned)
- `desktop/dist/Mirexa-2.0.0-windows-x64.zip` (111,269,703 B)
- `android/Mirexa-2.0.0.apk` (49,917 B, release-signed, com.swaptech.mirexa)
- `brand/` logo SVG/PNG set/favicon.ico/logo-preview.png
- Screenshots: screenshot.png, screenshot-team.png, screenshot-sync.png
  (taken minutes before final logo swap; exe/APK contain the new logo)

## Feature matrix (user list numbering)
Done: 1-10 profiles (CRUD/clone, bulk create/import/edit, batches, groups/tags,
recycle bin, transfer codes, export/import, context menu); 11-17 fingerprint
(canvas/WebGL/audio, UA/platform/kernel select+download, proxy-country
timezone/language/GPS, resolution/fonts/CPU/RAM, WebRTC modes, random);
18-23 proxy (HTTP/HTTPS/SOCKS5, SSH tunnel, library, bulk import, check,
dynamic extraction URL); 25-28 cookies import/export/editor, encrypted cloud
sync, per-profile backup toggles; 29-33 team (register/leader/member,
granular permissions, sharing, operation log, single-opener lock);
34-36 extensions (Web Store CRX, ZIP upload, per-profile/group assign);
37 synchronizer (CDP mirror + tiling); 38 local API; 39 CDP endpoint for
Puppeteer/Playwright/Selenium; 40 light/dark; 41 EN/BN UI; 42 kernel update
check/download; 44 port-scan protection toggle.
Partial (honest): 16 ClientRects/WebGPU/media/voices — kernel flags where
supported, deviceMemory/media/voices via CDP injection; 43 taskbar indicator
= window title "Mirexa #N name" + colored favicon (Chromium cannot set
per-profile taskbar icon); 44 blocks localhost/*.local name resolution, not
127.0.0.1 literals; WebRTC "disabled" = non-proxied UDP off + strict policy.
Excluded: 24 proxy shop, 45 plans/payment.

## Tests (re-run at integration, all pass)
Desktop 27/27, Server 27/27, Android unit 35/35. APK also live-tested against
real v2 server API shapes. Not verified: Windows runtime on user PC, real
proxy/SSH/dynamic/Web Store download, synchronizer on two live windows,
Facebook/Gmail fingerprint quality, APK on real phone.

## Deployment (next step, not done)
Server → VPS isolated systemd service (dedicated user, MemoryMax=512M,
CPUQuota=50%, 127.0.0.1:8787) behind Nginx HTTPS for
mirexa.swaptechbd.com; Cloudflare DNS-only A record → VPS IP; backup cron +
off-server rsync. Full steps: server/README.md, server/deploy/.
Android keystore android/mirexa-release.jks must be backed up privately.
