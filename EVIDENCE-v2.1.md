# AntiDetect Browser v2.1.0 — fix + evidence report

User rejected v2.0.0: profile opened, but proxy set + check did not work.
APK dropped by user (not touched).

## Root causes of proxy-check failure

1. **Single plain-HTTP check service**: check did an absolute-form HTTP GET to
   `ip-api.com:80` only. Proxies that only allow CONNECT, block port 80, or
   block that service (common residential pools) failed the check even when
   the browser itself would work over HTTPS.
2. **No proxy-type selector**: a SOCKS5 proxy pasted as `host:port:user:pass`
   was silently treated as HTTP and failed. ixBrowser/AdsPower have an
   explicit HTTP/HTTPS/SOCKS5 type choice.
3. **Relay only handled the first request per connection**: Chromium reuses
   proxy connections for plain HTTP; the 2nd request went without auth
   (407) via HTTP upstream, or to the wrong origin via SOCKS5.
4. **`https://` proxies spoken to in plaintext** (accepted by parser, dead).
5. Error messages were raw (`ECONNREFUSED`, `HTTP 407`) with no guidance.

## Fixes

- Proxy check now tunnels (CONNECT/SOCKS5) to several HTTPS IP services
  (ipify → ipwho.is → ipapi.co → ip-api fallback), shows exit IP, city,
  region, country, ISP, latency. If the entered type fails it auto-retries
  the other type (HTTP ↔ SOCKS5), reports "detected type" and rewrites the
  field to the correct normalized form.
- HTTP/HTTPS/SOCKS5 type selector in profile dialog + Proxy Resources.
- Relay forwards each HTTP request on a reused connection with auth injected
  every time; detects response completion (content-length/chunked).
- HTTPS proxy scheme: TLS to proxy (SNI) in check, tunnel and relay.
- Friendly errors: auth failed / connection refused / host not found /
  timeout / closed (wrong type or IP not whitelisted).
- Pre-open proxy verification (Settings toggle, default on): profile does
  NOT open on a dead proxy (real-IP protection), type mistakes auto-corrected
  and saved before launch.
- `--disable-quic` when proxied; explicit-direct override no longer falls
  back to a stale saved proxy; missing library/SSH config errors clearly.

## Other real bugs found by exercising the app (all fixed)

- `acceptLanguage` with `;q=` passed to `--accept-lang` →
  `navigator.languages = ["bn-BD","bn;q=0.9",...]` instant bot tell. Now bare
  codes everywhere + sanitized at launch. Verified live: `["en-US","en"]`.
- CDP fingerprint extras (deviceMemory/media/voices/title/favicon/geo) died
  on first navigation because the CDP client was closed; geolocation never
  granted. Now persistent per-profile CDP session + Target auto-attach for
  new tabs + `Browser.grantPermissions`.
- Cookies injected after startup navigation (first load logged-out), one bad
  cookie failed the whole jar. Now launch `about:blank`, inject one-by-one
  (real count reported), then navigate. ms-epoch expiry + SameSite=None
  secure fix.
- Impossible fingerprint values: deviceMemory 16/32 (Chrome caps at 8),
  platformVersion 11.0.0 (not a real UA-CH value; Win11 → 15.0.0),
  brandVersion independent of kernel (UA vs UA-CH contradiction), brand
  hardcoded Chrome on save (now Chrome/Edge selector).
- Synchronizer: tiling called `Browser.getWindowForTarget({})` (always
  error) → now passes page targetId; mousemove throttled; events queued in
  order; virtual key codes; focus mirroring (typing went nowhere in target
  windows because focus wasn't mirrored — verified fixed with two real
  kernel windows: master typed "hi", target received "hi").
- Extensions: none assigned still loaded leftovers from profile dir → now
  `--disable-extensions`; Web Store download failure now explains + suggests
  ZIP. ZIP install + content script verified in real kernel. Web Store
  download itself could not be verified from this VM (Google unreachable).
- SSH: ConnectTimeout, stderr surfaced, tunnel killed on timeout, key-file
  requirement enforced with clear error.
- CDP client: send timeout + sessionId support.
- Kernel download always fetched Windows zip → platform-aware (win zip /
  linux tar.xz / mac clear error). Kernel stderr now logged per profile
  (`antidetect-kernel.log`) instead of discarded.
- UI: `hidden` attribute overridden by CSS (SSH/dynamic fields always
  visible), proxy input squeezed by type selector — both fixed, screenshot
  verified.
- Screen "resolution" relabelled "Window size" (kernel has no resolution
  flag); WebRTC modes relabelled honestly.

## Evidence (commands)

- `node desktop/scripts/e2e.js` — **15/15 PASS**: real local auth HTTP +
  SOCKS5 proxies; check success both, auto-detect both directions, wrong
  password + unreachable clear errors; relay reused-connection both
  upstreams (origin saw /one and /two); kernel launched through each proxy
  (page loaded via proxy, exit IP fetched in-page), Windows UA, Asia/Dhaka,
  languages `["en-US","en"]`, different WebGL per seed (Intel Iris Xe vs
  RTX 4060), zero WebRTC host candidates. Output: `e2e-evidence.json`.
- `node desktop/scripts/ui-e2e.js` — **PASS**: real Electron UI (xvfb),
  New Profile, SOCKS5 pasted as `host:port:user:pass`, Check →
  "✓ Exit IP … Washington, District of Columbia, United States (US) ·
  Fastly, Inc. · 632ms · detected type: SOCKS5 (updated)", field rewritten,
  saved, profile row present. Screenshot: `screenshot-proxy-check.png`.
- Synchronizer two-kernel test: master typed "hi" → target "hi".
- Extension ZIP install + launch: content-script marker present in page.
- Desktop tests **41/41**, server tests **38/38** (incl. 11 desktop-shaped
  contract tests: string-proxy masking/encryption disk scan, members list,
  logs shape, proxy-library round-trip, extension store/zip, permanent
  delete, transfer includeProxy + seed change, open-only lock flow).

## Not verified (honest limits)

- Windows runtime on user's PC (exe launch, kernel download, SmartScreen).
  Linux kernel path verified end-to-end; Windows uses same code + relay.
- User's real proxy provider, Facebook/Gmail fingerprint quality.
- Chrome Web Store CRX download (network to Google blocked in this VM);
  ZIP path verified.
- SSH against a real SSH server (unit + error paths only).
- Sync server not deployed (no VPS/DNS changes in this task); team features
  verified against local server instance only.

## Audit round 2 (desktop/server contract) — criticals fixed

Independent audit exercised real HTTP + Electron + kernel and found the
desktop/server data contract had diverged (demo mode hid it): string-proxy
passwords plaintext + visible without proxy.view; open-only member could
not open (push-before-lock 403); team members list 405; logs shape mismatch;
proxy-library/extension sync always 400 swallowed; live session cookies not
synced; permanent delete only soft + local data left; most mutations never
synced and errors swallowed; export-all on empty selection; import kept
identical seed; local API CSRF-open with empty key; synchronizer typing
lost without focus mirroring. All fixed + contract tests added; see
RESEARCH-GAPS-v2.1.md for ixBrowser/AdsPower workflow research and which
gaps were closed vs remain.
