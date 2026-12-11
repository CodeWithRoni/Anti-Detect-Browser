# ixBrowser / AdsPower research + AntiDetect Browser gap closure (v2.1)

Sources (official docs/help/API): ixbrowser.com/update-logs,
ixbrowser.com/guide_question, github.com/ixspyinc/ixbrowser-local-api-python,
help.adspower.com/docs/{creating_browser_profiles,browser_fingerprint,
global_settings,members,groups,proxy_list,Bulk-Create,editing,extensions},
github.com/AdsPower/adspower-browser.

## How they actually work (key workflows)

- **ixBrowser create**: 4 tabs (Platform / Proxy / Fingerprint / Preference).
  Proxy tab: IP Detection toggle (recheck on start; off for static, on for
  residential), type must be chosen (default No proxy), paste
  `host:port:user:pass` auto-splits. Manual proxy cannot save until
  detection passes; result shows exit IP + country/province/city; detection
  node selectable. Fingerprint tab: OS/UA/kernel dropdown, timezone/language/
  geo derived from proxy IP, resolution, random fingerprint. Preference:
  homepage/multiple URLs, last-session restore, block image/audio/video,
  proxy IP + profile name in address bar, cloud backup toggles.
- **ixBrowser open**: separate Chromium window, taskbar icon shows profile
  number + color, start page shows profile name/ID/proxy exit IP/location/UA,
  platform tab opens beside it, IP detection re-runs if toggle on.
- **AdsPower create**: General / Proxy / Platform / Fingerprint / Advanced,
  live fingerprint Overview, defaults auto-generated, "New Fingerprint"
  button. Proxy: type select, paste auto-fill, IP checker selectable
  (IP2Location default), Change IP URL, Saved Proxies, random assign.
  Check Proxy → "Connection test passed!" + exit IP/country/region/city.
  Cookie paste JSON/Netscape/Name=Value + merge. Platform accounts auto-fill
  login on start (up to 10).
- **AdsPower fingerprint defaults**: timezone/location/language **Based on
  IP** by default, resolution predefined per UA, WebRTC
  Forward/Replace/Real/Disabled/Disabled-UDP, MAC custom default, hardware
  noise seed-consistent (canvas/WebGL/audio/media/clientRects/voices).
- **AdsPower open**: proxy detection page by default, "only open with
  available proxy", "don't open if country changed", lock icon + holder
  email when another member uses it, data sync on close (Open inactive until
  sync done), custom taskbar icon.
- **Proxy resources** (both): bound-profile list/count, outbound IP, tags,
  random assign (unused-first), change-IP URL, duplicate prevention, batch
  check/edit; editing a saved proxy updates bound profiles.
- **Bulk**: template import (incl. random proxy id), quick create by count,
  bulk edit fingerprint/kernel/UA/extension/proxy with batch check.
- **Recycle bin**: ~30-day retention, empty bin, restore keeps everything.
- **Transfer**: code-based, optional attached proxy, fingerprint unchanged
  (ixBrowser), records + cancel.
- **Extensions**: ZIP upload or Web Store link, categories, cloud-stored for
  team, manual update, untick removes on next launch.
- **Synchronizer**: master leads, mouse/keyboard/scroll mirror, simulated
  typing, one-click window arrangement.
- **Team**: member groups/roles (Admin/Manager/Employee), authorized groups,
  profile limits, invite codes/email, operation logs, receive-only sync.
- **Local API**: ixBrowser `127.0.0.1:53200/api/v2` action endpoints +
  Python SDK; AdsPower `local.adspower.net:50325/api/v1`, Bearer key,
  start returns selenium address + puppeteer WS + webdriver path,
  headless/ip_tab/proxy_detection/cdp_mask params.

## Gaps closed in v2.1

1. **Pre-open proxy verification** (was: silent open) — check before launch,
   block open on dead proxy, auto-correct HTTP↔SOCKS5, exit info shown;
   Settings toggle. ≈ AdsPower "only open with available proxy" +
   ixBrowser IP Detection.
2. **Proxy check result + type selector** — exit IP/city/region/country/ISP/
   latency, HTTP/HTTPS/SOCKS5 selector, auto-detect + field rewrite,
   multiple check services with fallback (≈ detection node choice).
3. **Profile info start page** — name/number/group/exit IP/location/
   timezone/language/platform/kernel/seed on open, toggle in Settings;
   startup URL opens as second tab.
4. **Based-on-IP** — geo-auto profiles adopt exit-country timezone/language/
   GPS at launch from the pre-open check.
5. **Cookie formats** — JSON + Netscape + Name=Value import; live cookie
   capture on stop; cookie DB + IndexedDB in sync blob.
6. **Proxy library** — bound profiles (#numbers) shown; bulk create proxy
   list 1:1 assignment; sync contract fixed (string shape, masking).
7. **Recycle bin** — empty-bin button, days-to-auto-purge shown, permanent
   delete really deletes (server + local folder/cookies).
8. **Transfer** — include-proxy checkbox, records/cancel on server, new
   seed/number on redeem.
9. **Team contract** — members list endpoint, logs shape, proxy credential
   encryption/masking, open-only member can open, sync on every mutation
   with errors surfaced (not swallowed).
10. **Synchronizer** — tiling fixed (targetId), focus mirroring, throttled/
    ordered events, virtual key codes; verified two real kernel windows.
11. **Local API hardening** — Origin/Host CSRF guard, real wsEndpoint,
    input validation.
12. **Fingerprint consistency** — accept-lang, deviceMemory cap, Win11
    platformVersion, brand=kernel version, Chrome/Edge selector, persistent
    CDP overrides across navigation/new tabs, geolocation permission.

## Remaining gaps (honest, not in this build)

- Tabbed creation wizard + live Overview panel; platform account auto-fill;
  multiple startup URLs / last-session restore.
- MAC address, Do-Not-Track, display-language, custom font list fields;
  WebRTC Forward/Replace modes (kernel limits).
- Member groups/role hierarchy, authorized-group visibility, profile limits,
  invite flow (user's model: members see all leader profiles — kept).
- Extension categories + one-click update; extension binaries still local
  (metadata syncs).
- Global defaults/profile template, block image/video, cache auto-clean,
  account-security (2FA/login alerts) on sync server.
- Local API webdriver path/headless params/SDK; kernel Auto-latest with
  one-click upgrade prompt (download by version exists).
- Windows runtime + user's real proxy + FB/Gmail quality unverified here.
