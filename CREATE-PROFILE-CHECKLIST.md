# AntiDetect Browser Create/Edit Profile — AdsPower ∪ ixBrowser union checklist

Sources researched 2026-12-11: AdsPower Help Center "Create a profile"
(help.adspower.com/docs/creating_browser_profiles), "What is browser
fingerprint?" (help.adspower.com/docs/browser_fingerprint), AdsPower Local
API fingerprint_config (localapi-doc-en.adspower.com), ixBrowser update logs
(ixbrowser.com/update-logs), ixBrowser Local API SDK entities
(github.com/ixspyinc/ixbrowser-local-api-python), prior
`RESEARCH-GAPS-v2.1.md`.

Layout: left vertical tabs **Basic (General/Platform) · Proxy ·
Fingerprint · Advanced (Preference)**, right live **Overview** panel,
footer **Cancel / Save & Open / Save**. AdsPower splits General+Platform
and ixBrowser has 4 tabs; AntiDetect Browser merges General+Platform into Basic so the
tab count matches ixBrowser while keeping every AdsPower field.

Status: ✅ works end-to-end in the wizard · ◐ presented + saved on the
profile, launch-side wiring is the core agent's (stored field named) ·
⚠ partial (note says how).

## Basic / General / Platform (AdsPower General+Platform, ixBrowser Platform)

| # | Option | Source | Status |
|---|--------|--------|--------|
| 1 | Profile name | both | ✅ |
| 2 | Group select + create new group inline | both | ✅ (`group:add`) |
| 3 | Tags | AdsPower | ✅ |
| 4 | Remark / note | both | ✅ `notes` |
| 5 | Startup URL (specified URL / homepage) | both | ✅ `startupUrl` |
| 6 | OS selector with icons: Windows / macOS / Linux / **iPhone** / Android | both | ✅ `fingerprint.platform` ∈ windows/macos/linux/iphone/android |
| 7 | System version per OS (Win 10.0.0, macOS 14.5.0, iOS 17.4, Android 14, editable) | both | ✅ `platformVersion` |
| 8 | Browser select (Chrome / Edge brand) | AdsPower | ✅ `brand` — ⚠ no Firefox kernel in AntiDetect Browser (FlowerBrowser equivalent missing; kernel is Chromium-only) |
| 9 | Browser kernel version dropdown (KERNEL_TAGS via state) | both | ✅ `kernelVersion` |
| 10 | User-Agent auto (matches OS+kernel) / custom string | both | ✅ `userAgentMode`/`userAgent` |
| 11 | UA refresh/random button | AdsPower | ✅ regenerates UA (+random kernel from list) |
| 12 | Mobile UA on iPhone (CriOS/EdgiOS Safari-engine UA) & Android (Chrome Mobile / EdgA) | both | ✅ verified in screenshot script |
| 13 | Platform account: platform select (Facebook/Google/TikTok/…/Custom URL) | both | ◐ saved `platformAccounts[0]`; auto-fill on launch not wired in core yet |
| 14 | Platform account username + password | both | ◐ saved; see above |
| 15 | 2FA key | AdsPower | ◐ saved `twoFactorKey` |
| 16 | Up to 10 platform accounts | AdsPower | ⚠ UI edits 1 account (array field supports more) |
| 17 | Cookie paste: JSON / Netscape / Name=Value | both | ✅ imported on save via `cookies:import` |
| 18 | Merge cookies toggle | AdsPower | ⚠ JSON merges with stored (name+domain); Netscape/Name=Value replaces via core parser |
| 19 | Cookie file import / export / editor + stored count | both | ✅ existing IPC |

## Proxy (AdsPower Proxy, ixBrowser Proxy Configuration)

| # | Option | Source | Status |
|---|--------|--------|--------|
| 20 | IP Detection toggle (check before open; block on failure) | ixBrowser (+AdsPower "only open with available proxy") | ✅ `preferences.checkProxyOnOpen`; blocked-open dialog with explicit Open Direct Anyway (`forceDirect:true`), never silent direct |
| 21 | Proxy type: No Proxy / HTTP / HTTPS / SOCKS5 / SSH | both | ✅ radios; saved `proxyType` direct/proxy/ssh + scheme in proxy string |
| 22 | Dynamic extraction URL type (+fetch on open / on check-fail) | AntiDetect Browser/ixBrowser dynamic | ✅ `dynamicProxy` |
| 23 | Paste full string auto-splits: `host:port:user:pass`, `user:pass@host:port`, `scheme://…` | both | ✅ verified (host/port/user filled) |
| 24 | Separate Host / Port / Account / Password fields, two-way synced with paste box | both | ✅ saved as `scheme://user:pass@host:port` |
| 25 | Saved Proxies library select | both | ✅ `proxyId` + fills fields |
| 26 | Random assign saved proxy (unused-first) | AdsPower | ✅ |
| 27 | Check Proxy button | both | ✅ `proxy:check` |
| 28 | Check success: "Connection test passed!" + exit IP / country / state / city / ISP / latency (green) | both | ✅ verified with local SOCKS5 (exit IP + geo + latency shown) |
| 29 | Check failure: clear red message, never blank | both | ✅ core error shown verbatim |
| 30 | Detected-type correction shown + fields rewritten | AntiDetect Browser | ✅ `detectedScheme`/`normalizedProxy` |
| 31 | Match Proxy Country (timezone/language/GPS from exit) | AntiDetect Browser/ixBrowser | ✅ `fingerprint:applyCountry` |
| 32 | Change IP URL | AdsPower | ◐ saved `changeIpUrl`; auto-call on open not wired |
| 33 | IP checker / detection node select | both | ◐ saved `preferences.ipChecker`; core chooses check services |
| 34 | SSH host/port/user/password/key path | both | ✅ `ssh{}` |
| 35 | Purchased proxy / traffic package / proxy shop | both | — excluded by user order (no built-in proxy shop) |

## Fingerprint (AdsPower Fingerprint, ixBrowser Fingerprint Configuration)

Defaults auto-generated; **New Fingerprint** button (Overview + tab header)
regenerates seed + consistent values; seed shown + editable in Overview.

| # | Option | Source | Status |
|---|--------|--------|--------|
| 36 | Live Overview panel (OS, browser+kernel, UA, proxy+exit, timezone, language, resolution, WebRTC, canvas/WebGL/audio, CPU/RAM, seed, mobile touch/viewport) | AdsPower | ✅ updates on every input/change |
| 37 | Timezone: Based on IP / Real / Custom + select | both | ✅ `timezoneMode`+`timezone` |
| 38 | Language: Based on IP / Custom + select | both | ✅ `languageMode`+`language`+`acceptLanguage` |
| 39 | Display language | AdsPower | ◐ saved `displayLanguage` |
| 40 | Geolocation: Based on IP / Custom lat-long / Block | both | ✅ `geo{mode:auto/manual/off}` |
| 41 | Location permission Ask / Always Allow / Block | AdsPower | ◐ saved `geoPermission` |
| 42 | Resolution: Predefined / Random / Custom W×H + preset list | both | ✅ `resolutionMode`+`screen` |
| 43 | Mobile resolution presets (390x844, 393x852, 412x915, 360x800…) on iPhone/Android | both | ✅ verified; desktop presets return on desktop OS |
| 44 | Fonts: Noise / Real / Custom list | both | ✅ mode saved; ◐ custom list `fontsCustom` |
| 45 | Canvas: Noise / Real | both | ✅ `canvas` (legacy `spoof` loads as Noise) |
| 46 | WebGL image: Noise / Real | both | ✅ `webglImage` |
| 47 | WebGL metadata: Noise / Real / Custom vendor+renderer | both | ✅ `webglMetadata`/`webglVendor`/`webglRenderer` |
| 48 | AudioContext: Noise / Real | both | ✅ `audio` |
| 49 | Media devices: Noise / Real / None + mic/cam/speaker counts | both | ✅ mode; ◐ counts `mediaDeviceCounts` |
| 50 | ClientRects: Noise / Real | both | ✅ `clientRects` |
| 51 | Speech voices: Noise / Real | both | ✅ `voices` |
| 52 | WebGPU: Based on WebGL / Real / Disabled | AdsPower | ✅ `webgpu` |
| 53 | WebRTC: Replace / Forward / Proxy Only / Disabled UDP / Disabled / Real | both (5 AdsPower modes + ixBrowser Replace default) | ✅ `webrtc`; core maps modes to kernel behaviour |
| 54 | CPU cores select | both | ✅ `hardwareConcurrency` |
| 55 | RAM / deviceMemory select | both | ✅ `deviceMemory` |
| 56 | Device name: Noise / Real / Custom + random | AdsPower | ◐ saved `deviceNameMode`/`deviceName` |
| 57 | MAC address: Noise / Real / Custom + random, format-validated | both | ◐ saved `macMode`/`macAddress`; invalid format blocks save |
| 58 | Do Not Track: Default / Open / Close | AdsPower | ◐ saved `doNotTrack` |
| 59 | Port scan protection toggle + allowed ports | AdsPower | ✅ `portScanProtection`; ◐ `allowScanPorts` |
| 60 | Hardware acceleration: Default / On / Off | AdsPower | ◐ saved `hardwareAcceleration` |
| 61 | TLS fingerprint: Default / Disable TLS features | AdsPower | ◐ saved `tlsMode` |
| 62 | Fingerprint seed display + regenerate | AntiDetect Browser | ✅ |
| 63 | Random fingerprint on each open | AdsPower | ◐ `preferences.randomFingerprintOnOpen` (Advanced tab) |

## Advanced / Preference (AdsPower Advanced, ixBrowser Preference Settings)

| # | Option | Source | Status |
|---|--------|--------|--------|
| 64 | Multiple startup URLs (one per line) | both | ◐ `preferences.startupUrls` (first also `startupUrl`) |
| 65 | Restore last session | ixBrowser | ◐ `preferences.restoreLastSession` |
| 66 | Block images / audio / video | ixBrowser | ◐ `preferences.blockImages/blockAudio/blockVideo` |
| 67 | Show bookmarks bar | ixBrowser | ◐ `preferences.showBookmarksBar` |
| 68 | Block notification requests | ixBrowser | ◐ `preferences.blockNotifications` |
| 69 | Disable password-save prompt | ixBrowser | ◐ `preferences.blockPasswordSave` |
| 70 | Block restore-pages prompt | ixBrowser | ◐ `preferences.blockRestorePrompt` |
| 71 | Keep cookies valid | ixBrowser | ◐ `preferences.keepCookiesValid` |
| 72 | Show profile info page on open | ixBrowser | ◐ `preferences.showProfileInfoPage` |
| 73 | Show proxy IP + profile name in address bar | ixBrowser | ◐ `preferences.showProxyInAddressBar` |
| 74 | Data sync: cookies / bookmarks / localStorage / IndexedDB / extension data / saved passwords / history | both | ✅ `syncPrefs` (cookies/bookmarks/localStorage/extensionData already synced; indexedDb/passwords/history saved) |
| 75 | Extension assignment per profile | both | ✅ `extensionIds` (loads on launch) |
| 76 | Check-proxy-on-open note/toggle | both | ✅ toggle lives in Proxy tab (#20), Advanced explains sync |

## Totals

- **76 union options** presented in the wizard (35 excluded only: proxy
  shop, by user order; Firefox kernel has no AntiDetect Browser kernel to select).
- ✅ fully working in UI+save: 47 · ◐ presented+saved, core launch wiring
  pending: 26 · ⚠ partial: 3 (#8 Firefox, #16 multi-account count,
  #18 cookie merge formats).
- Editing old profiles: legacy `spoof` → Noise, missing new fields get
  defaults, old platform values (windows/macos/linux/android) load; new
  `iphone` value saves as-is for core emulation mapping.
- Blocked-open: launch failure `PROXY_CHECK_FAILED` (code or message)
  shows dialog with the core message + [Open Direct Anyway]
  (`profile:launch` id, `{forceDirect:true}`) / [Cancel]. Verified live
  with a dead proxy (screenshot-wizard-blocked.png).
