# AntiDetect Browser Desktop v2.0.0

**AntiDetect Browser.** Team-only antidetect browser (ixBrowser-style layout/workflow, own name, logo and code — no ixBrowser assets). Electron, Windows-first, English UI with বাংলা (BN) switcher and dark-mode toggle. **Unlimited profiles, no caps anywhere**; profile browser folders are created lazily on first launch only.

Kernel: [adryfish/fingerprint-chromium](https://github.com/adryfish/fingerprint-chromium) (default 150.0.7871.186; other known tags selectable in Settings / per profile).

## Run

```bash
cd desktop
npm install
npm start            # Electron app
npm test             # unit tests (node --test) — 27 tests
npm run integration  # two-profile fingerprint probe against ../kernel/probe.html
```

On Windows, open **Settings → Download Kernel** on first run (downloads the selected fingerprint-chromium Windows zip from GitHub releases, extracts under the app data dir), or point **Kernel path** at an existing `chrome.exe`. **Check for Kernel Update** queries the GitHub releases API for `adryfish/fingerprint-chromium`.

Data lives in the Electron user-data dir (`data/antidetect.json`, atomic writes). Override with `ANTIDETECT_DATA_DIR`.

## Features (v2)

### Profiles
- CRUD/clone, bulk create, **bulk import** (JSON array / CSV with header / `name | group | proxy` text lines / file), **bulk edit selected** (proxy/group/tags replace-add-remove + clear), open in batches, groups/tags, search/filter/pagination.
- **Recycle bin**: delete is soft; restore or delete forever (synced via `?deleted=1` / restore / permanent endpoints when logged in).
- **Transfer codes**: right-click a profile → Transfer → one-time code; receiving account redeems in Team / Sync.
- **Export/import JSON** file (selected or single profile, right-click menu).
- **Right-click context menu** on profile rows (open/stop, edit, clone, cookie editor, regenerate seed, export, transfer, delete).
- Per-profile **number chip + window title** `AntiDetect Browser #N name` (kept via CDP injection) and a generated colored number icon PNG (`data/icons/antidetect-N.png`, also set as page favicon). Honest limitation: Chromium has no supported flag to set the Windows taskbar window icon per profile, so the taskbar shows the kernel icon; the number is visible in the window title and tab favicon.

### Fingerprint
Per profile: seed, platform Windows/macOS/Linux + version, brand/version, **kernel version selection** (known fingerprint-chromium tags; download selected kernel in Settings), **User-Agent auto / preset / custom string**, CPU cores, **RAM (deviceMemory)**, **screen resolution** (`--window-size`), timezone/language, **GPS** (off / auto = proxy-country capital / manual coordinates, applied via CDP `Emulation.setGeolocationOverride`), **proxy-country auto-match** button (timezone + language + GPS from proxy check country; ~40-country capital table), **WebRTC mode** (proxy-only / default / disabled), fonts strategy, ClientRects, WebGPU, media-devices list, speech-voices list, **one-click random fingerprint**, **port-scan protection** toggle.

Flag honesty (only documented kernel flags + standard Chromium flags; see `../kernel/README-upstream.md`):
- Kernel flags used: `--fingerprint`, `--fingerprint-platform(-version)`, `--fingerprint-brand(-version)`, `--fingerprint-hardware-concurrency`, `--lang`, `--accept-lang`, `--timezone`, `--disable-non-proxied-udp`, `--disable-spoofing=font,clientrects` (real fonts/ClientRects, Chrome 144+ kernel).
- Standard Chromium flags: `--user-agent` (custom/preset UA), `--window-size`, `--force-webrtc-ip-handling-policy`, `--disable-features=WebGPU`, `--load-extension`, `--remote-debugging-port`, `--host-resolver-rules` (port-scan protection blocks `localhost`/`*.localhost`/`*.local` name resolution — partial: direct `127.0.0.1` IP-literal requests are not covered by host-resolver rules).
- No kernel flag exists for deviceMemory, media devices, or voices: these are applied by a CDP-injected script (`Page.addScriptToEvaluateOnNewDocument`) overriding `navigator.deviceMemory`, `mediaDevices.enumerateDevices`, and `speechSynthesis.getVoices`. WebGPU "spoof" relies on the kernel seed; only "disabled" adds a flag. WebRTC "disabled" = non-proxied UDP disabled + strict IP-handling policy (WebRTC itself is not fully removed).

### Proxy
- HTTP/HTTPS/SOCKS5 (`host:port`, `host:port:user:pass`, `user:pass@host:port`, `scheme://…`), authenticated proxies via per-profile localhost relay (kernel `--proxy-server` has no password auth), exit-IP/country/latency check.
- **SSH proxy**: spawns `ssh -D 127.0.0.1:<port>` per profile (host/port/user/key path; key-based auth, `BatchMode=yes`), used as SOCKS5; tunnel closes with the profile.
- **Proxy resources library**: CRUD, tags, usage count, assign to selected profiles, bulk import (all formats, optional `name | proxy | tags`), sync via `/api/proxies` (push on change, Pull from Server).
- **Dynamic proxy extraction URL**: fetched on open and/or when the saved proxy check fails; first line (or JSON `{proxy}` / `{ip,port,…}`) parsed as the proxy.

### Data
- Cookie import/export JSON, **cookie editor UI** (list/add/delete; live via CDP when running, stored jar otherwise; injected on launch).
- **Cloud-sync toggles per profile** (cookies / bookmarks / localStorage / extension data) honored in the essential-data blob pack (gzip+base64; cache never synced).

### Team
- **Register/login** (anyone can register and becomes their own team leader), sync server optional (local storage is the default for now; a server URL can be set in Settings), local/offline mode fully works without login.
- **Team view**: members list, add by username/email, **per-member permission checkboxes** (15 permissions: `profile.open/create/edit/delete/clone/bulk`, `proxy.view/edit`, `cookie.import/export`, `fingerprint.edit`, `profile.transfer`, `extension.manage`, `team.manage`, `api.use`), remove member. Members see all of the leader's profiles; UI disables ungranted actions (server also enforces).
- **Operation log view** (`GET /api/logs`), profile lock/heartbeat/blob sync while in use.

### Extensions
- Install from **Chrome Web Store link/ID** (CRX downloaded from Google's update endpoint, CRX2/CRX3 header stripped, unzipped locally with a built-in ZIP reader) or **custom ZIP/CRX upload**.
- Assign **per profile** (editor checkboxes) and **per group** (Extensions view); launch uses `--load-extension` + `--disable-extensions-except` for the assigned set. Metadata syncs via `/api/extensions` (binaries stay local; other machines install from the same store ID/ZIP).

### Automation
- **Synchronizer**: pick master + target running profiles; mouse/keyboard/scroll mirrored via injected capture script → CDP `Input.dispatchMouseEvent`/`dispatchKeyEvent`, navigation polled and mirrored via `Page.navigate`; **Tile Windows** arranges windows in a grid via CDP `Browser.setWindowBounds`.
- **CDP endpoint per profile**: every launch uses `--remote-debugging-port` on 127.0.0.1; endpoint shown in the profile list, Synchronizer view, and Local API responses.
- **Local API server** on `127.0.0.1` (Settings: enable, port, API key).

## Local API

Enable in **Settings → Local API Server**, then:

```bash
KEY=your-api-key   # omit header if no key set (localhost only)
curl -H "X-Api-Key: $KEY" http://127.0.0.1:39217/api/v1/profiles
curl -H "X-Api-Key: $KEY" -X POST http://127.0.0.1:39217/api/v1/profiles \
  -H 'Content-Type: application/json' -d '{"name":"API Profile","group":"Auto"}'
curl -H "X-Api-Key: $KEY" -X POST http://127.0.0.1:39217/api/v1/profiles/<id>/open
# → {"ok":true,"profile":{...},"cdp":{"debugPort":51234,"cdpUrl":"http://127.0.0.1:51234",...}}
curl -H "X-Api-Key: $KEY" -X POST http://127.0.0.1:39217/api/v1/profiles/<id>/close
curl -H "X-Api-Key: $KEY" http://127.0.0.1:39217/api/v1/groups
curl -H "X-Api-Key: $KEY" http://127.0.0.1:39217/api/v1/proxies
curl -H "X-Api-Key: $KEY" http://127.0.0.1:39217/api/v1/profiles/<id>/cookies
curl -H "X-Api-Key: $KEY" -X PATCH http://127.0.0.1:39217/api/v1/profiles/<id> \
  -H 'Content-Type: application/json' -d '{"name":"Renamed"}'
curl -H "X-Api-Key: $KEY" -X DELETE http://127.0.0.1:39217/api/v1/profiles/<id>   # recycle bin
```

Routes: `GET/POST /api/v1/profiles` (`?deleted=1`), `GET/PATCH/DELETE /api/v1/profiles/:id` (`?permanent=1`), `POST …/open|close|clone`, `GET/POST …/cookies`, `GET/POST /api/v1/groups`, `GET/POST/PATCH/DELETE /api/v1/proxies`, `GET /api/v1/extensions`.

### Puppeteer / Playwright / Selenium via CDP

```js
// Puppeteer
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:51234' });
// Playwright
const browser = await chromium.connectOverCDP('http://127.0.0.1:51234');
```

```python
# Selenium
options = webdriver.ChromeOptions()
options.debugger_address = "127.0.0.1:51234"
driver = webdriver.Chrome(options=options)
```

## Server API contract (client)

`POST /api/auth/register {username,email,password}`, `POST /api/auth/login` → `{token,user}`; `GET /api/me` → `{user, team:{leaderId,role,permissions[]}}`; `GET/POST/PATCH/DELETE /api/team/members…`; `GET /api/logs`; `POST /api/transfer` + `/api/transfer/redeem`; `/api/proxies` CRUD; `/api/extensions` CRUD; profiles CRUD + recycle (`?deleted=1`, restore, permanent); blob + lock/unlock/heartbeat. Default: local storage (no server), configurable in Team / Settings.

## Tests

`npm test` — **27/27 pass** (10 v1 + 17 v2): proxy parsing/relay/check mocks, bulk-create 1,000 lazy profiles, bulk import (JSON/CSV/text) + bulk edit, recycle bin, transfer/team client (mock server), proxy library + bulk proxy formats, dynamic proxy mock fetch, SSH tunnel command (mock spawn), cookie editor logic, permission gating (pure), Local API smoke over HTTP (auth + CRUD + open/close + cookies), synchronizer event forwarding (mock CDP) + tiling, i18n EN/BN key completeness, extension CRX/ZIP unzip + assign (fixture), fingerprint random/country/launch flags, blob sync toggles, kernel tags/update check (mock), number-icon PNG + inject script.

## Not verified / limitations

- Windows runtime behaviour (kernel download/extract, `taskkill` stop, portable exe, SSH `ssh.exe`) — built here, not run on Windows.
- Live sync against the real server (client tested against mocks implementing the contract); real Chrome Web Store CRX download and real third-party/dynamic/SSH proxies untested end-to-end here.
- Synchronizer/CDP extras verified by unit mocks, not against two live kernel windows in this build.
- Taskbar window icon per profile is not settable via Chromium flags (title + favicon only, see above). Port-scan protection is partial (name resolution only).
- No code signing — Windows SmartScreen will warn on first run.

## Packaging

```bash
npx electron-builder --win zip --x64 -c.win.signAndEditExecutable=false
npx electron-builder --win portable --x64 -c.win.signAndEditExecutable=false
# → dist/AntiDetect-Browser-2.0.0-windows-x64.zip, dist/AntiDetect-Browser-2.0.0-portable.exe
```

(`signAndEditExecutable=false` is also set in `package.json` build config so Linux builds without wine succeed; the in-app icon still shows. For embedded exe icon/version info, build on Windows with `npm run dist:win`.)

## Layout

```
src/main.js            Electron main: IPC, launch/sync orchestration, local API, synchronizer
src/preload.js         contextBridge API
src/core/store.js      JSON store: profiles/groups/proxies/extensions/settings, recycle bin
src/core/proxy.js      proxy parsing, tunnel clients, exit-IP check, dynamic extraction
src/core/relay.js      localhost authenticated-proxy relay
src/core/ssh.js        SSH -D tunnel per profile
src/core/launch.js     launch-args builder + process launcher/stop
src/core/fingerprint.js kernel tags, UA presets, country table, random fingerprint
src/core/bulk.js       bulk import / bulk proxy parse / bulk edit
src/core/permissions.js team permission model + UI gating (pure)
src/core/extensions.js Web Store CRX + ZIP install, assignment resolution
src/core/zip.js        minimal ZIP/CRX reader (no deps)
src/core/cdp.js        persistent CDP client
src/core/synchronizer.js input/navigation mirroring + window tiling
src/core/localapi.js   127.0.0.1 automation API
src/core/inject.js     CDP page overrides (deviceMemory/media/voices/title/icon)
src/core/profileicon.js per-profile colored number icon PNG generator
src/core/sync.js       sync server API client (full contract)
src/core/blob.js       essential-data pack/restore honoring sync toggles
src/core/cookies.js    cookie normalize/store/editor + CDP inject/export
src/core/kernel.js     kernel detect/download by version, update check
renderer/              panel UI (index.html, app.js, style.css, i18n.js EN/BN; ?demo=1 preview)
test/                  core.test.js (v1) + v2.test.js
```
