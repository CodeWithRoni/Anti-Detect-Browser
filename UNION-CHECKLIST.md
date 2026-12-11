# AntiDetect Browser — TOTAL antidetect union checklist (all major products)

Researched 2026-12-11 (web, official docs/help/feature pages + reviews).
Base: `CREATE-PROFILE-CHECKLIST.md` (AdsPower ∪ ixBrowser, 76 options, #1–#76 —
unchanged, not repeated here except where a new product adds a variant).
This file extends it with every distinct option found in the other products.

Products: **Dolphin Anty, GoLogin (Orbita), Multilogin (Mimic/Stealthfox, Multilogin X),
Incogniton, Kameleo (Chroma), Hidemyacc (Marco), Linken Sphere 2**,
plus ixBrowser/AdsPower as the base.

Status: ✅ works end-to-end in the wizard/UI · ◐ presented + saved on the
profile, launch-side wiring is the core agent's (stored field named) ·
⚠ partial (note says how) · ✕ infeasible / excluded (reason given).

## Per-product research summary

### Dolphin Anty (Chromium-only; Win/macOS/Linux)
- Create: name, profile **type** (Facebook/Google/TikTok/Crypto/Do-not-specify),
  proxy `protocol:ip:port:login:password` (HTTP/SOCKS4/SOCKS5/SSH), proxy checked
  before save, **IP rotation link / one-click change-IP**, New Fingerprint.
- Organisation: **folders (= groups), tags, statuses (warming/live/banned/…),
  notes, color labels**, search/sort, mass actions, trash bin, Quick Profile by OS.
- Fingerprint: OS, UA, Canvas, WebGL + WebGL Info, ClientRects, Client Hints,
  fonts, WebRTC ("Altered" default = proxy IP), timezone/language/geo matched to
  proxy, CPU/memory, screen, media devices, **device name**, X-Browser-Validation
  spoofed automatically. Chrome **or Firefox** engine, desktop or mobile OS
  fingerprint (mobile fingerprints not shipped yet, per 2026 reviews).
- Automation: **Scenarios** (no-code drag-and-drop builder), **Cookie Robot**
  (auto warm-up), Synchronizer, Local API + Remote API, **MCP for AI agents**.
- Team: roles Admin / Team Lead / User, per-user profile-create limits, shared
  profiles/proxies/folders/scenarios/extensions, activity logging.
- Proxy manager: bulk import/assign, spam-database check, share across team.
  No native proxy tagging (unlike AdsPower).

### GoLogin — Orbita (custom Chromium fork; Win/macOS/Linux)
- Profile editor tabs: **Overview** (OS: Win 10/11, Mac Intel/ARM, Linux, Android;
  New Fingerprint; Profile Summary panel), **Proxy** (GoLogin proxy / your proxy /
  without proxy), **Timezone** (fill from external IP toggle), **Extensions**,
  **Bookmarks** (`folder::name::url` / `name::url` / `url`), **Geolocation**
  (Prompt/Allow/Block + fill from IP), **Advanced** (~50–53 parameters).
- Advanced: Navigator (UA, screen resolution, CPU threads, RAM), **Fonts list
  masking** (curated list), **Media devices masking** (video/audio-in/audio-out
  counts), Hardware (Canvas Noise/Off/**Block**, ClientRects Noise/Off, Audio
  Noise/Off, WebGL Image Noise/Off, WebGL Metadata vendor/renderer),
  Storage options (localStorage on/off…), **Browser plugins** (PDF viewer /
  Widevine, disabled by default), **custom DNS** (`dns: 8.8.8.8`), `autoLang`,
  `imagesEnabled`, `mediaAutoplayEnabled`, `devicePixelRatio`, `osSpec`
  (win11 / M1–M5 / A18), noise amounts per surface (canvas/audio 0.1, WebGL/
  ClientRects 0.5), **battery emulation**, screen DPR / color depth / touch.
- Cloud profiles, cloud fingerprint DB, **Orbit(a) engine-level spoofing**,
  free proxies for testing, API + Selenium/Puppeteer/Playwright, team
  workspaces, profile folders, notes. Android-cloud profiles exist.

### Multilogin — Mimic (Chromium) + Stealthfox (Firefox); Multilogin X
- **Two engines**: Mimic (Chromium) and Stealthfox (Firefox) — the only product
  with a real Firefox engine; fingerprints from a **real-device database**,
  55+ harmonised parameters (canvas, WebGL, AudioContext, fonts, hardware,
  geo, TLS/JA3-JA4 at engine level).
- Profiles: local + cloud-synced, folders, **tag/notes**, bulk create by
  template, quick clone, import/export, **throwaway one-time profiles**,
  recycle bin (restore / permanent delete), extension/bookmark/kernel managers.
- **Cookie Robot** (auto warm-up with realistic browsing), **real Android cloud
  phones** (Android 10–16, real IMEI/Android ID/MAC, 300+ apps) in Multilogin X.
- Automation: local API + Selenium/Puppeteer/Playwright + CLI; workspaces,
  granular roles, shareable cloud profiles; built-in residential/mobile
  proxies (150 countries). Win/macOS/Linux.

### Incogniton (Chromium; Win/macOS)
- New Profile: name, OS (Win/macOS/Linux), **language-by-IP**, fingerprint
  (Canvas/AudioContext/WebGL masked, font substitution, media device counts),
  proxy (HTTP/HTTPS/SOCKS5/SSH, built-in proxy shop + **free proxies in 9
  countries**), WebRTC "fake + via proxy", geolocation "by proxy IP",
  Check Proxy before save.
- **Cookie management**: import/export (Netscape/JSON), **Cookie Collector**
  (auto-visits a URL list to gather cookies), cookie generation.
- Bulk creator (CSV/Excel import with proxies+settings), team, Selenium/
  Playwright/Puppeteer + Python/TS SDKs, REST API. Cookie Robot on
  Entrepreneur+ plan.

### Kameleo — Chroma (custom Chromium; Win/macOS + Android app)
- **Fingerprint database search** (search real fingerprints by device type /
  OS family / browser product), profile from fingerprint ID; desktop + **true
  mobile profiles** (Android/iOS, genuine device model/brand/build, screen
  sizes + **DPI**, native mobile fingerprint combos, GPS spoofing).
- Customisable: Canvas, WebGL, AudioContext, fonts, **plugins + MIME types**,
  screen + color depth, device memory, CPU, timezone/locale, geolocation/GPS,
  navigator properties, WebRTC. Browsers: Chrome, Firefox, Safari, Edge.
- Proxies: HTTP/SOCKS/SSH authenticated, rotation, usage monitoring.
- Local API (Python client), Selenium/Playwright/Puppeteer, headless/headful,
  multi-tab per profile (each tab own proxy+fingerprint — unusual),
  profile export/import, templates. No free plan.

### Hidemyacc — Marco engine (Chromium; Win/macOS/Linux)
- Profile creation: Standard (manual), **Default Templates** (saved settings
  applied to new profiles), **Duplication** (copy all or selected attributes),
  Bulk creation, **Import with Magic Link** (copy a real device's fingerprint;
  also migrates profiles from Multilogin/AdsPower), **Quick Profile**
  (temporary, no saved data, doesn't count to plan limit).
- OS: Windows/macOS/Linux/Android/iOS; browsers Chrome/Brave/Opera/Edge/
  Yandex/Safari (macOS+iOS). Fingerprint: WebGL/Canvas/AudioContext/fonts/CPU/
  RAM/GPU, timezone/language/geolocation auto-matched to proxy IP, WebRTC Fake
  or Disable. Firefox 158/159 available alongside Chrome (Nov 2026).
- **Automation 3.0**: drag-and-drop builder, **Record** (actions → script),
  Script Store (Cookie Robot / warm-up, human emulation: cursor, scroll,
  pauses), spreadsheet input, conditions, screenshots, export variables.
- Proxy Store + free residential proxy data per plan, Proxy Manager with
  per-proxy profile counts, team (folders, sub-accounts, Permission & Limits,
  one-click transfers), Synchronizer, API/Selenium/Puppeteer/Playwright.

### Linken Sphere 2 (clean Chromium; Win 10/11 64-bit, macOS 13+)
- Sessions on **Desktops** (workspaces per member/subteam/project); **Presets**
  (named templates: name/tags/connection/fingerprint/start pages/bookmarks/
  extensions) for 1-click creation; Desktop + Mobile presets.
- Session: name, tags, **description** (account type, readiness status,
  platform logo), connection **HTTP/SOCKS5/SSH/DIRECT/TOR/LOCALHOST/free
  proxies**, network settings (geo, language, timezone, WebRTC spoofing,
  **custom DNS**), data (bookmarks, extensions, start pages, password manager).
- Fingerprint: **Standard / Hybrid 2.0** (real device + noise) / **real-device
  config pool**; noise on Canvas/WebGL/ClientRects/Audio/WebGPU/MediaDevices;
  dynamic Chrome subversions from a valid pool; **WebRTC Adaptive** (default);
  X-Browser / X-Client-Data headers handled for Google sign-in.
- Configs: Chrome/Brave/Opera/Edge/Safari; mobile Android/iPhoneOS/iPadOS.
  MISC: **DoNotTrack, restore open tabs, save history/passwords, memory
  saving mode, image display, pop-ups, hardware acceleration, Chrome UI**.
  Cloud sync per-type (cookies, LocalStorage, IndexedDB, Service Workers,
  extension data, history, passwords). **Warm-up** (auto traversal with click
  depth/time/traffic source), text-input simulation, **AdCrusher** (one
  checkbox), proxy analytics + IPQualityScore, **Trash 72h**, **Time Machine**
  (point-in-time backups), action history, local REST API (Pro+), QUIC/HTTP/3
  + WebTransport over SOCKS5 UDP, closed ports.

## New union options (#77–#122)

| # | Option | Source | Status |
|---|--------|--------|--------|
| 77 | Profile status: Active / Warming / Live / Banned / Archived (+ filter + pill in list) | Dolphin, Linken | ✅ `status` |
| 78 | Color label (8 colours, dot next to profile name) | Dolphin | ✅ `colorLabel` |
| 79 | Profile type preset: General / Facebook / Google / TikTok / Amazon / eBay / Crypto / Shopping | Dolphin | ◐ `profileType`; per-type bookmark/start-page presets not applied yet |
| 80 | Homepage URL (distinct from startup URL) | GoLogin, Linken | ◐ `preferences.homepage`; core opens startupUrl/startupUrls today |
| 81 | OS spec: Win 10 / Win 11 / Mac Intel / Mac ARM / Linux / Android / iOS | GoLogin `osSpec` | ◐ `fingerprint.osSpec` |
| 82 | Device model (Pixel 8 / iPhone 15 / Galaxy S24…) | Kameleo | ◐ `fingerprint.deviceModel` |
| 83 | Browser brands Brave / Opera (in addition to Chrome/Edge) | Hidemyacc, Kameleo, Linken | ◐ `brand`; UA builder maps Chrome/Edge today — core's job |
| 84 | SOCKS4 proxy type | Dolphin, Kameleo | ◐ `proxyType='socks4'`, proxy `socks4://…`; core proxy.js supports http/https/socks5 only — check fails honestly, launch not wired |
| 85 | TOR connection type | Linken | ◐ `proxyType='tor'`; needs local Tor daemon (127.0.0.1:9050) + core support |
| 86 | Localhost connection type (local proxy port) | Linken | ⚠ `proxyType='localhost'`, stored as `http://127.0.0.1:PORT` so the core HTTP path can use it; wizard Check disabled pending core |
| 87 | Custom DNS per profile (e.g. 8.8.8.8) | GoLogin, Linken | ◐ `preferences.customDns` |
| 88 | Proxy notes (provider / expiry / rotation) | Dolphin (proxy notes) | ◐ `proxyNotes` |
| 89 | Rotate proxy on open (call Change-IP URL every open) | Dolphin, AdsPower #32 | ◐ `preferences.rotateProxyOnOpen` (reuses `changeIpUrl`) |
| 90 | Last-checked proxy country saved + shown in list (`US · United States`) | Dolphin proxy list, Linken session list | ✅ `proxyCountry`/`proxyCountryCode` (from last successful check; kept on edit) |
| 91 | Color depth: 24 / 30 / 32-bit | GoLogin, Multilogin, Kameleo | ◐ `fingerprint.colorDepth` |
| 92 | Device pixel ratio: 1 / 1.25 / 1.5 / 2 / 2.5 / 3 | GoLogin | ◐ `fingerprint.devicePixelRatio` |
| 93 | Touch points: 0 / 5 / 10 | GoLogin (touch support) | ◐ `fingerprint.touchPoints` (mobile defaults to 5 on fill) |
| 94 | Battery: mode Noise/Real/Custom + level % + charging | GoLogin, MeetLogin | ◐ `fingerprint.batteryMode/batteryLevel/batteryCharging` |
| 95 | Sensors (accelerometer / gyroscope / motion): Noise / Real | GoLogin sensor surface | ◐ `fingerprint.sensorMode` |
| 96 | Canvas noise intensity 0–1 | GoLogin (canvas.noise) | ◐ `fingerprint.canvasNoise` (default 0.1) |
| 97 | AudioContext noise intensity 0–1 | GoLogin (audioContext.noise) | ◐ `fingerprint.audioNoise` (default 0.1) |
| 98 | WebGL noise intensity 0–1 | GoLogin (webGL.noise) | ◐ `fingerprint.webglNoise` (default 0.5) |
| 99 | ClientRects noise intensity 0–1 | GoLogin (clientRects noise) | ◐ `fingerprint.clientRectsNoise` (default 0.5) |
| 100 | WebGL vendor presets: Intel UHD 630 / NVIDIA RTX 3060 / AMD RX 6800 / Apple M1 | GoLogin, Kameleo, task brief | ✅ preset select fills vendor+renderer, saves `webglPreset` + custom |
| 101 | Canvas mode Block (in addition to Noise/Real) | GoLogin (Block = detectable, not recommended) | ◐ `fingerprint.canvas='block'` |
| 102 | Font list masking toggle (curated list vs real fonts) | GoLogin | ◐ `fingerprint.fontsMasking` (default on) |
| 103 | Client Hints mode: Default / Noise / Real (Sec-CH-UA, X-Browser-Validation) | Dolphin, Linken | ◐ `fingerprint.clientHints` |
| 104 | Fingerprint generation: Standard / Hybrid (real device + noise) / Real-device DB | Linken, GoLogin, Kameleo | ◐ `fingerprint.generationMode`; `realdb` has no cloud DB in AntiDetect Browser (see ✕ below) |
| 105 | Browser plugins: enable PDF viewer / Widevine (default off) | GoLogin | ◐ `fingerprint.enablePlugins` |
| 106 | WebRTC Adaptive mode (follows connection type) | Linken (default there) | ◐ `fingerprint.webrtc='adaptive'`; core maps the other modes today |
| 107 | WebRTC public-IP override | GoLogin (WebRTC IP override) | ◐ `fingerprint.webrtcPublicIp` |
| 108 | Geolocation accuracy (metres) | Kameleo (GPS precision), GoLogin | ◐ `fingerprint.geoAccuracy` (top-level; core `effectiveGeo` reads `geo.accuracy` — core to map) |
| 109 | Search engine: Google / Bing / DuckDuckGo / Yahoo / Baidu / Yandex | GoLogin, Linken MISC | ◐ `preferences.searchEngine` |
| 110 | New tab page: Homepage / Blank / Startup URLs | Linken, GoLogin | ◐ `preferences.newTabPage` |
| 111 | Download folder (empty = browser default) | Linken, GoLogin | ◐ `preferences.downloadFolder` |
| 112 | Ask where to save each download | Linken, GoLogin | ◐ `preferences.askDownloadLocation` |
| 113 | Media autoplay on/off | GoLogin `mediaAutoplayEnabled` | ◐ `preferences.mediaAutoplay` (default on) |
| 114 | Block pop-ups | Linken MISC | ◐ `preferences.blockPopups` |
| 115 | Save browsing history | Linken MISC | ◐ `preferences.saveHistory` (default on) |
| 116 | Save passwords in the profile | Linken MISC | ◐ `preferences.savePasswords` |
| 117 | Memory saver mode | Linken MISC | ◐ `preferences.memorySaver` |
| 118 | Auto language from proxy location | GoLogin `autoLang` | ◐ `preferences.autoLang` (default on) |
| 119 | Quick / temporary profile — don't keep data after close | Hidemyacc, Multilogin throwaway | ◐ `preferences.quickProfile`; core must skip persisting on close |
| 120 | Re-import stored cookies on open | (task brief: cookie auto-import on open) | ◐ `preferences.cookieAutoRefresh` |
| 121 | Bookmarks: `folder::name::url` / `name::url` / `url`, one per line | GoLogin Bookmarks tab | ◐ `preferences.bookmarksText` |
| 122 | Cookie Robot / warm-up: enable + URL list visited on open | Dolphin, Incogniton, Multilogin, Linken, Hidemyacc | ◐ `preferences.warmupEnabled/warmupUrls`; auto-visit engine not built (see ✕) |
| 123 | Fingerprint consistency indicator in the Overview panel — warns on contradictions (iPhone UA + desktop WebGL, Android UA + Windows platform, deviceMemory > 8, platformVersion/UA mismatch, touch on desktop, screen/DPR mismatch for the chosen model, UA/kernel major mismatch, OS-spec mismatch) | User core principle: every device as authentic as possible (Multilogin/GoLogin real-device consistency; Dolphin "automatic option keeps parameters consistent") | ✅ live in the Overview (`#ovConsistency`); warn-only, never blocks saving. Pure `checkFingerprintConsistency()` in `renderer/app.js` (tested in `test/consistency.test.js`), model table aligned with the core's `DEVICE_PRESETS`. The core agent has since also exported `checkFingerprintConsistency` / `resolveConsistency` from `src/core/fingerprint.js` (structured `{code, severity, field, message}` warnings + a 25-model preset table); the renderer mirror returns plain strings for the UI. Single-source-of-truth follow-up (not done here — needs a main.js IPC channel, core agent's area): route the wizard check through the core export instead of the mirror |
| 124 | Manual timezone: FULL IANA list, searchable dropdown, UTC offset shown (e.g. "Asia/Dhaka (UTC+06:00)") | User addition (all antidetect products offer manual timezone; none shows offsets in the picker) | ✅ `allTimezones()` from `Intl.supportedValuesOf('timeZone')` (400+ zones; UTC added — `supportedValuesOf` omits bare UTC) with embedded ~90-zone fallback; `tzOffsetLabel()` is DST-aware (offset for today). Invalid custom timezone blocks save with a message, like the MAC check |
| 125 | Manual location: latitude/longitude number fields + city + country fields | GoLogin geolocation tab, Kameleo GPS spoofing, Linken geo settings | ✅ `fingerprint.geo {mode, latitude, longitude, city, country, countryCode}` in `src/core/store.js`; lat/lng are number inputs (-90…90 / -180…180, out-of-range blocks save); city text + 60-country select; Match Proxy Country fills city/country too |
| 126 | Map-style location picker (offline-friendly) | User addition (no reference product ships an offline picker; all use lat/lng fields) | ✅ clickable/draggable world-grid canvas (`#geoMap`, equirectangular graticule, marker at current coords, no tiles, no network). A tile-based map was NOT built: it needs network access and would break offline use — stated here, not hidden |
| 127 | Timezone / Language / Geolocation mode radios drive the custom fields (disabled unless Custom) | GoLogin (fill-from-IP toggles), AdsPower/ixBrowser Based-on-IP modes | ✅ `syncModeFields()` in `updateOverview()`: timezone input, language select and all geo fields (+ map) are disabled unless their mode is Custom; the current timezone's offset is shown next to the field. CDP application of the values is the core agent's job |

## Already covered by existing AntiDetect Browser features (no new field)

- Workspaces / Desktops (Linken desktops, Multilogin workspaces) → **groups**
  (`group` + group filter); a workspace is a group in AntiDetect Browser.
- Profile templates / presets (Linken preset, Hidemyacc templates, Kameleo
  templates) → **partial**: bulk create + clone + `profileType` cover most;
  no saved named-template object yet.
- Backup / restore → **partial**: atomic store writes + corrupt-file backup +
  profile export/import + recycle bin; no scheduled snapshots (Linken Time
  Machine) yet.
- Per-profile extensions, bookmarks bar toggle, startup URLs, session restore,
  block images/audio/video, sync toggles → already #64–#76.
- SOCKS5/HTTP/HTTPS/SSH proxies, change-IP URL, dynamic extraction, proxy
  library, bulk proxy import/assign, proxy check with exit geo → already #20–#34.
- Synchronizer, Local API (CDP), team roles/permissions, transfer, recycle
  bin → already in the app (see RESEARCH-GAPS-v2.1.md).

## Infeasible / excluded (not implemented, with reason)

| Option | Source | Reason |
|---|---|---|
| Firefox kernel / Stealthfox engine | Multilogin, Hidemyacc, Dolphin | No Firefox kernel in AntiDetect Browser (Chromium-only); needs a second engine build + maintenance. Same as base #8. |
| Safari browser / Safari kernel | Hidemyacc, Kameleo, Linken | No Safari engine on Windows/Linux; iPhone Safari UA exists via CriOS. |
| Real-device fingerprint cloud DB (search by device/browser) | GoLogin, Kameleo, Linken config pool, Multilogin | Needs a licensed/maintained cloud database of real fingerprints; AntiDetect Browser generates from seed locally. `generationMode='realdb'` is saved but has no DB behind it. |
| Real Android cloud phones (real IMEI / Android ID / MAC) | Multilogin X | Needs hosted real phone hardware; local emulation cannot provide genuine identifiers. |
| Built-in proxy shop / free proxy pool | Dolphin, Incogniton, Linken, GoLogin | Excluded by user order (same as base #35 — no built-in proxy shop). |
| No-code scenario / automation builder (drag-and-drop, Record, Script Store) | Dolphin Scenarios, Hidemyacc Automation | A scenario engine + recorder + runner is a separate subsystem; Local API + Synchronizer already exist for scripted automation. |
| Cookie Robot / warm-up auto-visit engine | Dolphin, Incogniton, Multilogin, Hidemyacc | Warm-up URLs are saved (#122); the engine that opens them and browses realistically on open is core/automation work, not a wizard field. |
| MCP server for AI agents | Dolphin | Needs an MCP server speaking the agent protocol; Local API covers programmatic control today. |
| Chrome-UI switch / interface themes | Linken MISC | Kernel window UI is fixed; not a profile field. |
| Time Machine point-in-time backups | Linken | Needs scheduled snapshotting + restore UI; store has atomic writes + export only. |
| IPQualityScore / proxy analytics / spam-DB check | Linken, Dolphin | Needs a third-party scoring subscription; proxy check shows exit IP/geo/ISP/latency instead. |
| X-Browser-Validation header spoofing at engine level | Dolphin, Linken | Engine-level header work is core's; `clientHints` (#103) is saved for it. |

## Totals

- Base (AdsPower ∪ ixBrowser, #1–#76): ✅ 47 · ◐ 26 · ⚠ 3.
- New in this file (#77–#127, 51 options): ✅ 9 · ◐ 41 · ⚠ 1.
- **Union total: 127 options — ✅ 56 · ◐ 67 · ⚠ 4** (plus 12 infeasible/excluded
  items listed above with reasons; proxy shop excluded by user order).
- New fields are defaults-only additions in `src/core/store.js`
  (`makeProfile`/`defaultFingerprint`) and wizard fields in
  `renderer/index.html` + `renderer/app.js` (+ `.color-dot` in `style.css`).
  Old profiles load fine: missing new keys get defaults on fill; store tests
  in `test/union.test.js` cover defaults, clone, export and legacy load.
- Profile list polish: status pill (Active/Warming/Live/Banned/Archived) under
  the running/stopped state, color-label dot before the name, proxy country
  code + name in the Proxy cell, color depth / DPR in the Fingerprint cell,
  profile-status filter in the toolbar.
- Screenshots: `screenshot-wizard-basic.png`, `screenshot-wizard-proxy.png`,
  `screenshot-wizard-fingerprint.png`, `screenshot-wizard-fingerprint-2.png`,
  `screenshot-wizard-fingerprint-3.png`,
  `screenshot-wizard-consistency-warn.png`, `screenshot-wizard-consistency-ok.png`,
  `screenshot-wizard-geo.png` (timezone/geolocation section: full IANA
  searchable dropdown, city/country fields, world-grid picker),
  `screenshot-wizard-advanced.png` (regenerated by `scripts/wizard-screenshots.js`).
