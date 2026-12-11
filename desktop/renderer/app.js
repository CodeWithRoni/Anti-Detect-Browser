'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PAGE_SIZE = 50;
let state = { profiles: [], deletedProfiles: [], groups: [], proxies: [], extensions: [], groupExtensions: {}, settings: {}, running: [], runningInfo: {}, kernelTags: [] };
let page = 1;
let editingId = null;
let transferId = null;
let authMode = 'login';
const selected = new Set();
const params = new URLSearchParams(location.search);

/* ---------- i18n ---------- */
const I18N = window.ANTIDETECT_I18N || { en: {}, bn: {} };
let lang = params.get('lang') || localStorage.getItem('antidetect-lang') || 'en';
const t = (key) => (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
function applyI18n() {
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  $$('#nav button').forEach((button) => {
    const label = button.querySelector('[data-i18n]').textContent;
    button.title = label;
    button.setAttribute('aria-label', label);
  });
  $('#search').placeholder = t('searchPlaceholder');
  $('#langSelect').value = lang;
  const sl = $('#settingsLang'); if (sl) sl.value = lang;
  document.documentElement.lang = lang;
}
function setLang(next) {
  lang = next; localStorage.setItem('antidetect-lang', next);
  applyI18n(); render();
  if (!demoMode) api('settings:set', { language: next }).catch(() => {});
}

/* ---------- permissions (mirror of src/core/permissions.js) ---------- */
const ACTION_PERMISSIONS = {
  open: 'profile.open', stop: 'profile.open', create: 'profile.create', edit: 'profile.edit',
  delete: 'profile.delete', clone: 'profile.clone', bulkCreate: 'profile.bulk',
  bulkImport: 'profile.bulk', bulkEdit: 'profile.bulk', recycleRestore: 'profile.delete',
  recyclePurge: 'profile.delete', transfer: 'profile.transfer',
  cookieImport: 'cookie.import', cookieExport: 'cookie.export', cookieEdit: 'cookie.import',
  fingerprint: 'fingerprint.edit', proxyView: 'proxy.view', proxyEdit: 'proxy.edit',
  extensions: 'extension.manage', teamManage: 'team.manage', localApi: 'api.use',
};
const ALL_PERMISSIONS = [...new Set(Object.values(ACTION_PERMISSIONS))];
function teamInfo() {
  const s = state.settings || {};
  if (!s.loggedIn) return null;
  return s.team || { role: (s.user && s.user.role) || 'member', permissions: [] };
}
function canDo(action) {
  const team = teamInfo();
  if (!team) return true;
  if (['leader', 'admin', 'owner'].includes(team.role)) return true;
  const perm = ACTION_PERMISSIONS[action];
  return !perm || (team.permissions || []).includes(perm);
}
function applyPermissionGating() {
  $$('[data-perm]').forEach((el) => {
    const allowed = canDo(el.dataset.perm);
    el.disabled = !allowed;
    el.title = allowed ? '' : 'No permission — ask your team leader';
    el.classList.toggle('perm-denied', !allowed);
  });
}

/* ---------- demo mode (screenshots / browser preview) ---------- */
const demoMode = params.has('demo') || !window.antidetect;
function demoState() {
  const now = Date.now();
  const mk = (i, name, group, tags, proxy, platform, tz, mins) => ({
    id: 'demo-' + i, number: i, name, group, tags, proxy, proxyId: '', proxyType: proxy ? 'proxy' : 'direct',
    notes: '', startupUrl: '', status: i === 5 ? 'warming' : i === 8 ? 'archived' : 'active',
    colorLabel: i === 1 ? 'green' : i === 2 ? 'yellow' : i === 5 ? 'red' : '',
    profileType: group === 'Facebook' ? 'facebook' : group === 'Google' ? 'google' : group === 'TikTok' ? 'tiktok' : 'general',
    proxyNotes: '', proxyCountry: i === 1 ? 'United States' : i === 2 ? 'United States' : i === 5 ? 'Bangladesh' : '',
    proxyCountryCode: i === 1 ? 'US' : i === 2 ? 'US' : i === 5 ? 'BD' : '',
    extensionIds: i === 1 ? ['ext-ublock'] : [],
    syncPrefs: { cookies: true, bookmarks: true, localStorage: true, extensionData: false },
    preferences: { homepage: '', newTabPage: 'homepage', searchEngine: 'Google', warmupEnabled: false, warmupUrls: [] },
    fingerprint: { seed: 100000000 + i * 7919, platform, platformVersion: '10.0.0', brand: $('#fBrand').value, brandVersion: '150.0.7871.186', hardwareConcurrency: 8, deviceMemory: 8, screen: '1920x1080', timezone: tz, language: 'en-US', kernelVersion: '150.0.7871.186', webrtc: 'proxy-only', userAgentMode: 'auto', geo: { mode: 'auto' }, colorDepth: 24, devicePixelRatio: 1, batteryMode: 'noise', batteryLevel: 87 },
    createdAt: new Date(now - 86400000 * 9).toISOString(),
    lastOpenedAt: mins == null ? null : new Date(now - mins * 60000).toISOString(),
  });
  const profiles = [
    mk(1, 'FB Ads — Main', 'Facebook', ['ads', 'business'], 'socks5://user:••••@185.220.10.4:1080', 'windows', 'America/New_York', 4),
    mk(2, 'FB Ads — Backup', 'Facebook', ['ads'], 'http://user:••••@45.91.22.8:8080', 'windows', 'America/Chicago', 65),
    mk(3, 'Gmail Team 01', 'Google', ['mail'], '103.86.44.19:3128:user:••••', 'windows', 'Asia/Dhaka', 12),
    mk(4, 'Gmail Team 02', 'Google', ['mail'], '', 'macos', 'Europe/London', 300),
    mk(5, 'TikTok Shop BD', 'TikTok', ['shop'], 'socks5://user:••••@139.99.5.21:1080', 'windows', 'Asia/Dhaka', 28),
    mk(6, 'Amazon Seller', 'E-commerce', ['seller'], 'http://user:••••@72.10.164.9:8080', 'windows', 'America/Los_Angeles', 1440),
    mk(7, 'Fiverr — Riyad', 'Freelance', [], '', 'windows', 'Asia/Dhaka', 90),
    mk(8, 'Upwork Agency', 'Freelance', ['agency'], 'socks5://user:••••@51.158.90.2:1080', 'windows', 'Europe/Berlin', null),
  ];
  return {
    version: '2.1.0', profiles,
    deletedProfiles: [{ ...mk(9, 'Old Test Profile', 'Facebook', [], '', 'windows', 'Asia/Dhaka', 5000), deletedAt: new Date(now - 86400000).toISOString() }],
    groups: ['Facebook', 'Google', 'TikTok', 'E-commerce', 'Freelance'],
    proxies: [
      { id: 'px1', name: 'US Residential', proxy: 'socks5://user:••••@185.220.10.4:1080', tags: ['us', 'residential'], usageCount: 1 },
      { id: 'px2', name: 'BD ISP', proxy: '103.86.44.19:3128:user:••••', tags: ['bd'], usageCount: 1 },
      { id: 'px3', name: 'DE Datacenter', proxy: 'http://user:••••@51.158.90.2:8080', tags: ['de'], usageCount: 0 },
    ],
    extensions: [
      { id: 'ext-ublock', name: 'uBlock Origin', version: '1.60.0', source: 'store', storeId: 'cjpalhdlnbpafiamejdnhcphjbkeiagm' },
      { id: 'ext-cookie', name: 'Cookie Editor', version: '1.13.0', source: 'zip' },
    ],
    groupExtensions: { Facebook: ['ext-ublock'] },
    settings: { kernelPath: 'C:\\AntiDetect Browser\\kernel\\chrome.exe', serverUrl: '', loggedIn: true,
      user: { username: 'riyad', role: 'leader' }, team: { leaderId: 'u1', role: 'leader', permissions: ALL_PERMISSIONS },
      language: 'en', localApi: { enabled: true, port: 39217, apiKey: '' } },
    running: ['demo-1', 'demo-3'],
    runningInfo: {
      'demo-1': { debugPort: 51234, cdpUrl: 'http://127.0.0.1:51234', title: 'AntiDetect Browser #1 FB Ads — Main' },
      'demo-3': { debugPort: 51235, cdpUrl: 'http://127.0.0.1:51235', title: 'AntiDetect Browser #3 Gmail Team 01' },
    },
    synchronizer: { running: false }, localApi: { running: true, port: 39217 },
    kernelTags: ['150.0.7871.186', '148.0.7778.215', '144.0.7559.132', '142.0.7444.175', '139.0.7258.154'],
  };
}
let demoData = demoMode ? demoState() : null;
async function api(channel, ...args) {
  if (demoMode) return demoApi(channel, ...args);
  const res = await window.antidetect.invoke(channel, ...args);
  if (!res.ok) {
    const err = new Error(res.error || 'Operation failed');
    if (res.code) err.code = res.code;
    if (res.status) err.status = res.status;
    throw err;
  }
  return res.data;
}
function demoApi(channel, ...args) {
  if (channel === 'state:get') return Promise.resolve(JSON.parse(JSON.stringify(demoData)));
  if (channel === 'cookies:count') return Promise.resolve(3);
  if (channel === 'cookies:list') return Promise.resolve({ source: 'stored', cookies: [
    { name: 'session', value: 'abc123', domain: '.example.com', path: '/', secure: true, httpOnly: true },
    { name: 'pref', value: 'dark', domain: 'example.com', path: '/' }] });
  if (channel === 'proxy:check') return Promise.resolve({ ip: '185.220.10.4', country: 'United States', countryCode: 'US', region: 'Virginia', city: 'Ashburn', isp: 'Example ISP', latencyMs: 212, scheme: 'socks5' });
  if (channel === 'fingerprint:random') return Promise.resolve({ seed: 987654321, platform: 'windows', platformVersion: '10.0.0', brand: $('#fBrand').value, brandVersion: '150.0.7871.186', hardwareConcurrency: 12, deviceMemory: 16, screen: '1536x864', timezone: 'Asia/Dhaka', language: 'en-US', kernelVersion: '150.0.7871.186', webrtc: 'proxy-only', userAgentMode: 'auto', fonts: 'noise', clientRects: 'noise', webgpu: 'noise', mediaDevices: 'noise', voices: 'noise', canvas: 'noise', audio: 'noise', webglImage: 'noise', webglMetadata: 'noise', timezoneMode: 'ip', languageMode: 'ip', resolutionMode: 'predefined', geo: { mode: 'auto' } });
  if (channel === 'fingerprint:applyCountry') return Promise.resolve({ ...args[0], timezone: 'America/New_York', language: 'en-US', geo: { mode: 'auto', countryCode: 'US', latitude: 38.8951, longitude: -77.0363 } });
  if (channel === 'team:members') return Promise.resolve({ members: [
    { id: 'm1', username: 'rahim', email: 'rahim@example.com', role: 'member', permissions: ['profile.open', 'profile.create', 'profile.edit', 'cookie.import', 'cookie.export'] },
    { id: 'm2', username: 'karim', email: 'karim@example.com', role: 'member', permissions: ['profile.open', 'proxy.view', 'profile.clone', 'profile.bulk'] },
    { id: 'm3', username: 'sumon', email: 'sumon@example.com', role: 'member', permissions: ['profile.open'] },
  ] });
  if (channel === 'team:logs') return Promise.resolve({ logs: [
    { id: 3, username: 'rahim', action: 'profile.open', detail: 'FB Ads — Main', createdAt: new Date(Date.now() - 600000).toISOString() },
    { id: 2, username: 'riyad', action: 'team.member.add', detail: 'sumon', createdAt: new Date(Date.now() - 3600000).toISOString() },
    { id: 1, username: 'karim', action: 'profile.create', detail: 'Gmail Team 02', createdAt: new Date(Date.now() - 86400000).toISOString() },
  ] });
  if (channel === 'transfer:create') return Promise.resolve({ code: 'MX-7K2P-9Q4D' });
  if (channel === 'kernel:checkUpdate') return Promise.resolve({ current: '150.0.7871.186', latest: '150.0.7871.186', updateAvailable: false });
  return Promise.resolve({});
}
if (!demoMode && window.antidetect) {
  window.antidetect.on('state', (s) => { state = s; render(); });
  window.antidetect.on('notice', (n) => toast(n.message, n.type));
  window.antidetect.on('kernel:progress', (p) => {
    $('#kernelProgress').textContent = p.percent != null ? `Downloading kernel… ${p.percent}%` : `Downloading kernel… ${(p.got / 1048576).toFixed(1)} MB`;
  });
}
function toast(message, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type; el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 5200);
}
async function guard(fn) { try { return await fn(); } catch (e) { toast(e.message, 'error'); } }
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name; a.click();
}

/* ---------- navigation / rendering ---------- */
const VIEWS = {
  profiles: ['profileList', 'subtitleProfiles', 'browserProfile'],
  groups: ['profileGroups', 'subtitleGroups', 'browserProfile'],
  recycle: ['recycleBin', 'subtitleRecycle', 'browserProfile'],
  proxies: ['proxyResources', 'subtitleProxies', 'resources'],
  extensions: ['extensions', 'subtitleExtensions', 'resources'],
  synchronizer: ['synchronizer', 'subtitleSync', 'automation'],
  team: ['teamSync', 'subtitleTeam', 'team'],
  logs: ['operationLogs', 'subtitleLogs', 'team'],
  settings: ['settings', 'subtitleSettings', 'system'],
};
let currentView = 'profiles';
function switchView(view) {
  currentView = view;
  $$('#nav button').forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  $$('.view').forEach((v) => { v.hidden = v.id !== 'view-' + view; });
  const [title, sub, section] = VIEWS[view];
  $('#viewTitle').textContent = t(title);
  $('#viewSub').textContent = t(sub);
  $('#crumbSection').textContent = t(section);
  $('#crumbPage').textContent = t(title);
  if (view === 'team') refreshMembers();
  if (view === 'logs') refreshLogs();
  render();
}
$$('#nav button').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));

function maskProxyStr(p) {
  if (!p) return `<span class="muted">${t('directNoProxy')}</span>`;
  const masked = esc(p.replace(/(:\/\/[^:@/]+:)[^@/]+@/, '$1••••@').replace(/^([^:]+:\d+:[^:]+:).+$/, '$1••••'));
  return `<span class="mono" title="${masked}">${masked}</span>`;
}
function proxyCell(p) {
  const country = p.proxyCountryCode ? ` <span class="tag proxy-country-chip">${esc(p.proxyCountryCode)}${p.proxyCountry ? ' · ' + esc(p.proxyCountry) : ''}</span>` : '';
  if (p.proxyType === 'ssh' && p.ssh) return `<span class="mono">ssh://${esc(p.ssh.user || '')}@${esc(p.ssh.host || '')}:${esc(p.ssh.port || 22)}</span><div class="psub">SSH tunnel</div>`;
  if (p.proxyType === 'tor') return `<span class="mono">tor</span><div class="psub">Tor network (127.0.0.1:9050)</div>`;
  if (p.proxyType === 'localhost') return `<span class="mono">${esc(p.proxy || 'localhost')}</span><div class="psub">Local proxy</div>`;
  if (p.proxyType === 'dynamic') return `<span class="mono">dynamic</span><div class="psub">${esc((p.dynamicProxy && p.dynamicProxy.url || '').slice(0, 42))}…</div>`;
  if (!p.proxy) return maskProxyStr(p.proxy);
  // Per-row inline proxy check (user, 2026-12-11): runs the check for this
  // profile only and shows the exit IP / country / latency right here,
  // without opening the edit dialog. Handled by the delegated
  // [data-proxy-check] listener below.
  return maskProxyStr(p.proxy) + country
    + `<div class="proxy-row-check"><button class="btn small row-proxy-button" data-proxy-check="${esc(p.proxy)}">${rowIcon('check')}<span>Check Proxy</span></button><span class="proxy-result muted" data-proxy-result aria-live="polite"></span></div>`;
}
function fmtTime(iso) {
  if (!iso) return `<span class="muted">${t('never')}</span>`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return `<span class="muted">${t('never')}</span>`;
  const mins = Math.round((Date.now() - d) / 60000);
  const rel = mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.round(mins / 60)}h ago` : `${Math.round(mins / 1440)}d ago`;
  return `<time datetime="${d.toISOString()}" title="${esc(d.toLocaleString())}">
    <span class="row-primary">${rel}</span>
    <span class="row-meta">${esc(d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }))}</span>
    <span class="row-meta">${esc(d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }))}</span>
  </time>`;
}
function filteredProfiles() {
  const q = $('#search').value.trim().toLowerCase();
  const group = $('#groupFilter').value;
  const status = $('#statusFilter').value;
  const pstatus = $('#profileStatusFilter') ? $('#profileStatusFilter').value : '';
  return state.profiles.filter((p) => {
    if (group && p.group !== group) return false;
    if (pstatus && (p.status || 'active') !== pstatus) return false;
    const running = state.running.includes(p.id);
    if (status === 'running' && !running) return false;
    if (status === 'stopped' && running) return false;
    if (!q) return true;
    return `${p.name} ${p.group} ${(p.tags || []).join(' ')} ${p.proxy} ${p.fingerprint && p.fingerprint.seed}`.toLowerCase().includes(q);
  });
}
const CHIP_COLORS = ['#0EDAC6', '#1075E9', '#0FA6DA', '#e5484d', '#f59e0b', '#06b6d4', '#ec4899', '#22c55e', '#6366f1', '#f97316'];
const chipColor = (n) => CHIP_COLORS[Math.abs(Number(n) || 0) % CHIP_COLORS.length];
const COLOR_LABELS = { red: '#e5484d', orange: '#f97316', yellow: '#f59e0b', green: '#22c55e', blue: '#1075E9', violet: '#7c5cff', pink: '#ec4899', grey: '#94a3b8' };
const PROFILE_STATUSES = { active: 'Active', warming: 'Warming', live: 'Live', banned: 'Banned', archived: 'Archived' };
const ROW_ICON_PATHS = {
  edit: '<path d="m12 5 3 3M4 16l1-4L13 4a2 2 0 0 1 3 3l-8 8-4 1Z"/>',
  clone: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/>',
  delete: '<path d="M3 5h14M7 5V3h6v2m2 0-.7 11H5.7L5 5m3 4v4m4-4v4"/>',
  check: '<path d="M2 10h4l2-5 4 10 2-5h4"/>',
  group: '<path d="M3 6a1 1 0 0 1 1-1h4l2 2h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>',
};
function rowIcon(name) { return `<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ROW_ICON_PATHS[name]}</svg>`; }
const statusPill = (status) => {
  const key = Object.hasOwn(PROFILE_STATUSES, status) ? status : 'active';
  return `<span class="row-lifecycle lifecycle-${key}">${PROFILE_STATUSES[key]}</span>`;
};

function render() {
  const running = new Set(state.running);
  $('#navProfileCount').textContent = state.profiles.length;
  $('#navRecycleCount').textContent = (state.deletedProfiles || []).length;
  $('#statTotal').textContent = state.profiles.length;
  $('#statRunning').textContent = state.running.length;
  $('#statGroups').textContent = state.groups.length;
  $('#statProxy').textContent = state.profiles.filter((p) => p.proxy || p.proxyType === 'ssh' || p.proxyType === 'dynamic').length;
  const s = state.settings || {};
  $('#syncStatus').textContent = s.loggedIn ? `● ${t('synced')} · ${s.user ? s.user.username : ''}` : `○ ${t('localMode')}`;
  $('#topSync').innerHTML = s.loggedIn
    ? `<span class="dot on"></span>${t('synced')} · ${esc(s.user ? s.user.username : '')}`
    : `<span class="dot off"></span>${t('localMode')}`;
  $('#userName').textContent = s.loggedIn && s.user ? s.user.username : 'Local';
  $('#userAvatar').textContent = (s.loggedIn && s.user ? s.user.username : 'M').charAt(0).toUpperCase();
  if ($('#userMenuName')) {
    $('#userMenuName').textContent = s.loggedIn && s.user ? s.user.username : 'Local';
    $('#userMenuAvatar').textContent = (s.loggedIn && s.user ? s.user.username : 'M').charAt(0).toUpperCase();
    $('#userMenuSub').textContent = s.loggedIn ? (s.user && s.user.email ? s.user.email : 'Signed in') : 'Local mode';
    const lg = $('#userMenuLogout');
    if (lg) lg.textContent = s.loggedIn ? '↩ Log Out' : '↩ Go to Log In';
  }
  $('#kernelLine').textContent = 'Kernel: ' + (s.kernelPath ? s.kernelPath.split(/[\\/]/).slice(-2).join('/') : 'not set');
  $('#kernelLine').title = s.kernelPath || '';
  $('#versionLine').textContent = 'AntiDetect Browser v' + (state.version || '2.1.0');
  const gf = $('#groupFilter');
  const current = gf.value;
  gf.innerHTML = `<option value="">${t('allGroups')}</option>` + state.groups.map((g) => `<option ${g === current ? 'selected' : ''}>${esc(g)}</option>`).join('');
  $('#groupOptions').innerHTML = state.groups.map((g) => `<option value="${esc(g)}">`).join('');

  const list = filteredProfiles();
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (page > pages) page = pages;
  const slice = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  $('#profileRows').innerHTML = slice.map((p) => {
    const isRunning = running.has(p.id);
    const fp = p.fingerprint || {};
    const info = state.runningInfo && state.runningInfo[p.id];
    return `<tr data-row="${p.id}">
      <td class="cb"><input type="checkbox" class="row-check" data-id="${p.id}" ${selected.has(p.id) ? 'checked' : ''}></td>
      <td><span class="no-chip row-number" style="--number-hue:${chipColor(p.number)}">${esc(p.number ?? '')}</span></td>
      <td class="row-detail row-profile">
        <div class="pname row-primary" title="${esc(p.name)}">${p.colorLabel && COLOR_LABELS[p.colorLabel] ? `<span class="color-dot" style="background:${COLOR_LABELS[p.colorLabel]}" title="Color label: ${esc(p.colorLabel)}"></span>` : ''}${esc(p.name)}</div>
        ${fp.language ? `<div class="row-meta">${esc(fp.language)}</div>` : ''}
        ${fp.timezone ? `<div class="row-meta" title="${esc(fp.timezone)}">${esc(fp.timezone)}</div>` : ''}
        ${info && info.cdpUrl ? `<div class="row-meta row-endpoint" title="${esc(info.cdpUrl)}">CDP <span>${esc(info.cdpUrl)}</span></div>` : ''}
      </td>
      <td>${p.group ? `<span class="tag group row-group">${rowIcon('group')}${esc(p.group)}</span>` : '<span class="muted">—</span>'}</td>
      <td><div class="row-tags">${(p.tags || []).map((tg) => `<span class="tag row-tag">${esc(tg)}</span>`).join('') || '<span class="muted">-</span>'}</div></td>
      <td class="row-detail row-proxy">${proxyCell(p)}</td>
      <td class="row-detail row-device">
        <div class="mono row-primary">#${esc(fp.seed)}</div>
        <div class="row-meta">${esc([fp.platform, fp.hardwareConcurrency && `${fp.hardwareConcurrency} cores`].filter(Boolean).join(' · '))}</div>
        <div class="row-meta">${esc([fp.screen, `${fp.colorDepth || 24}-bit`].filter(Boolean).join(' · '))}</div>
        ${fp.devicePixelRatio && fp.devicePixelRatio !== 1 ? `<div class="row-meta">DPR ${esc(fp.devicePixelRatio)}</div>` : ''}
      </td>
      <td class="row-detail row-status"><div class="row-state"><span class="status ${isRunning ? 'running' : 'stopped'}"><span class="dot"></span>${isRunning ? t('running') : t('stopped')}</span>${statusPill(p.status)}</div></td>
      <td class="row-detail row-opened">${fmtTime(p.lastOpenedAt)}</td>
      <td class="actions">
        ${isRunning
          ? `<button class="op-btn stop" data-act="stop" data-id="${p.id}" ${canDo('stop') ? '' : 'disabled'}>${t('stop')}</button>`
          : `<button class="op-btn open" data-act="open" data-id="${p.id}" ${canDo('open') ? '' : 'disabled'}>${t('open')}</button>`}
        <div class="row-tools">
          ${['edit', 'clone', 'delete'].map((action) => `<button type="button" class="icon-btn${action === 'delete' ? ' danger' : ''}" data-act="${action}" data-id="${p.id}" title="${esc(t(action))}" aria-label="${esc(t(action))}" ${canDo(action) ? '' : 'disabled'}>${rowIcon(action)}</button>`).join('')}
        </div>
      </td></tr>`;
  }).join('');
  $('#emptyState').hidden = list.length > 0;
  $('#pagerInfo').textContent = list.length ? `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, list.length)} / ${list.length} ${t('profilesWord')}` : '';
  $('#pageInfo').textContent = `${t('page')} ${page} / ${pages}`;
  $('#pagePrev').disabled = page <= 1;
  $('#pageNext').disabled = page >= pages;
  renderGroups(); renderRecycle(); renderProxies(); renderExtensions(); renderSynchronizer(); renderTeam(); renderSettings();
  applyPermissionGating();
}
function renderGroups() {
  $('#groupList').innerHTML = state.groups.length ? state.groups.map((g) => {
    const count = state.profiles.filter((p) => p.group === g).length;
    const exts = (state.groupExtensions && state.groupExtensions[g]) || [];
    return `<div class="list-row"><span class="tag group">${esc(g)}</span><span class="muted">${count} ${t('profilesWord')}</span>
      ${exts.length ? `<span class="tag">🧩 ${exts.length}</span>` : ''}<span class="spacer"></span>
      <button class="btn small" data-group-rename="${esc(g)}">Rename</button>
      <button class="btn small danger-ghost" data-group-delete="${esc(g)}">${t('delete')}</button></div>`;
  }).join('') : '<p class="muted">No groups yet.</p>';
}
function renderRecycle() {
  const list = state.deletedProfiles || [];
  $('#recycleList').innerHTML = list.length ? list.map((p) =>
    `<div class="list-row"><span class="no-chip row-number" style="--number-hue:${chipColor(p.number)}">${esc(p.number ?? '')}</span>
     <div><strong>${esc(p.name)}</strong><div class="psub">Deleted ${p.deletedAt ? new Date(p.deletedAt).toLocaleString() : ''}${p.deletedAt ? ' · auto-purge in ' + Math.max(0, 30 - Math.floor((Date.now() - new Date(p.deletedAt)) / 86400000)) + ' days' : ''}</div></div>
     <span class="spacer"></span>
     <button class="btn small" data-recycle-restore="${p.id}" ${canDo('recycleRestore') ? '' : 'disabled'}>${t('restore')}</button>
     <button class="btn small danger-ghost" data-recycle-purge="${p.id}" ${canDo('recyclePurge') ? '' : 'disabled'}>${t('permanentDelete')}</button></div>`).join('')
    : '<p class="muted">Recycle bin is empty.</p>';
}
function renderProxies() {
  const list = state.proxies || [];
  $('#proxyList').innerHTML = list.length ? list.map((px) =>
    `<div class="list-row"><div><strong>${esc(px.name)}</strong><div class="psub">${maskProxyStr(px.proxy)}</div></div>
     ${(px.tags || []).map((tg) => `<span class="tag">${esc(tg)}</span>`).join('')}
     <span class="muted" title="${esc(state.profiles.filter((pr) => pr.proxyId === px.id).map((pr) => '#' + pr.number + ' ' + pr.name).join(', '))}">${state.profiles.filter((pr) => pr.proxyId === px.id).length} ${t('profilesWord')}: ${esc(state.profiles.filter((pr) => pr.proxyId === px.id).map((pr) => '#' + pr.number).join(' '))}</span><span class="spacer"></span>
     <button class="btn small" data-proxy-check="${esc(px.proxy)}">Check</button>
     <button class="btn small" data-proxy-assign="${px.id}" ${canDo('proxyEdit') ? '' : 'disabled'}>Assign Selected</button>
     <button class="btn small danger-ghost" data-proxy-delete="${px.id}" ${canDo('proxyEdit') ? '' : 'disabled'}>${t('delete')}</button>
     <span class="muted" data-proxy-result></span></div>`).join('')
    : '<p class="muted">Proxy library is empty. Add one above or bulk-import below.</p>';
}
function renderExtensions() {
  const list = state.extensions || [];
  $('#extensionList').innerHTML = list.length ? list.map((e) => {
    const assigned = state.profiles.filter((p) => (p.extensionIds || []).includes(e.id)).length;
    return `<div class="list-row"><span class="ext-ic">🧩</span>
     <div><strong>${esc(e.name)}</strong><div class="psub">v${esc(e.version || '?')} · ${esc(e.source || '')} · ${assigned} ${t('profilesWord')}</div></div>
     <span class="spacer"></span>
     <select data-ext-group="${e.id}"><option value="">Assign to group…</option>${state.groups.map((g) => `<option>${esc(g)}</option>`).join('')}</select>
     <button class="btn small danger-ghost" data-ext-delete="${e.id}" ${canDo('extensions') ? '' : 'disabled'}>${t('delete')}</button></div>`;
  }).join('') : '<p class="muted">No extensions installed yet.</p>';
}
function renderSynchronizer() {
  const runningProfiles = state.profiles.filter((p) => state.running.includes(p.id));
  const masterSel = $('#syncMaster');
  const curMaster = masterSel.value;
  masterSel.innerHTML = runningProfiles.length
    ? runningProfiles.map((p) => `<option value="${p.id}" ${p.id === curMaster ? 'selected' : ''}>#${esc(p.number)} ${esc(p.name)}</option>`).join('')
    : '<option value="">— open profiles first —</option>';
  $('#syncTargets').innerHTML = runningProfiles.length ? runningProfiles.map((p) =>
    `<label class="check-row"><input type="checkbox" class="sync-target" value="${p.id}"> #${esc(p.number)} ${esc(p.name)}</label>`).join('')
    : '<p class="muted">No running profiles.</p>';
  $('#cdpList').innerHTML = runningProfiles.length ? runningProfiles.map((p) => {
    const info = state.runningInfo[p.id] || {};
    return `<div class="list-row"><span class="no-chip row-number" style="--number-hue:${chipColor(p.number)}">${esc(p.number)}</span>
      <div><strong>${esc(p.name)}</strong><div class="psub mono">${esc(info.cdpUrl || '—')}</div></div></div>`;
  }).join('') : '<p class="muted">No running profiles.</p>';
  const sync = state.synchronizer || {};
  $('#sync2Result').textContent = sync.running ? `● Synchronizer running — ${sync.forwarded || 0} events forwarded` : '';
  $('#sync2Result').className = 'result-line' + (sync.running ? ' ok' : '');
}
function renderTeam() {
  const s = state.settings || {};
  if (document.activeElement !== $('#serverUrl')) $('#serverUrl').value = s.serverUrl || '';
  $('#loginForm').hidden = !!s.loggedIn;
  $('#loggedInBox').hidden = !s.loggedIn;
  if (s.loggedIn && s.user) {
    $('#meName').textContent = s.user.username;
    const team = teamInfo();
    $('#meRole').textContent = team ? team.role : (s.user.role || 'member');
    $('#memberRoleTag').textContent = team && team.role === 'leader' ? 'Leader' : 'Member';
    $('#mePerms').textContent = team && team.role !== 'leader'
      ? `${t('permissions')}: ${(team.permissions || []).join(', ') || '—'}`
      : 'Full access (team leader).';
  }
}
function renderSettings() {
  const s = state.settings || {};
  if (document.activeElement !== $('#kernelPath')) $('#kernelPath').value = s.kernelPath || '';
  if (document.activeElement !== $('#settingsServerUrl')) $('#settingsServerUrl').value = s.serverUrl || '';
  $('#checkProxyOnOpen').checked = s.checkProxyOnOpen !== false;
  if ($('#showInfoPage')) $('#showInfoPage').checked = s.showInfoPage !== false;
  if ($('#startupCheckPages')) $('#startupCheckPages').checked = s.startupCheckPages !== false;
  if ($('#settingsTheme')) $('#settingsTheme').value = document.documentElement.dataset.theme || 'light';
  if ($('#downloadPath') && document.activeElement !== $('#downloadPath')) $('#downloadPath').value = s.downloadPath || '';
  if ($('#defaultProxy') && document.activeElement !== $('#defaultProxy')) $('#defaultProxy').value = s.defaultProxy || '';
  if ($('#portScanProtection')) $('#portScanProtection').checked = s.portScanProtection !== false;
  const tags = state.kernelTags && state.kernelTags.length ? state.kernelTags : ['150.0.7871.186'];
  const ksel = $('#kernelVersionSelect');
  if (ksel && !ksel.options.length) ksel.innerHTML = tags.map((tag) => `<option value="${tag}">Chrome ${tag.split('.')[0]} (${tag})</option>`).join('');
  // Wizard kernel list follows the chosen browser (Chrome tags / Firefox releases).
  if ($('#fKernelVersion') && !$('#fKernelVersion').options.length) syncKernelVersionOptions($('#fBrand') ? $('#fBrand').value : 'Chrome');
  const apiCfg = s.localApi || {};
  if (document.activeElement !== $('#apiPort')) $('#apiPort').value = apiCfg.port || 39217;
  if (document.activeElement !== $('#apiKey')) $('#apiKey').value = apiCfg.apiKey || '';
  $('#apiEnabled').checked = !!apiCfg.enabled;
  const apiState = state.localApi || {};
  $('#apiStatus').textContent = apiState.running ? `● Running on http://127.0.0.1:${apiState.port}` : '○ Stopped';
  $('#apiStatus').className = 'result-line' + (apiState.running ? ' ok' : '');
}
async function refresh() { state = await api('state:get'); render(); }

/* ---------- profile actions + context menu ---------- */

/* ---------- blocked-open dialog (proxy check failed before launch) ---------- */
let blockedProfileId = null;
function isProxyCheckFailed(e) {
  return !!e && (e.code === 'PROXY_CHECK_FAILED' || /^PROXY_CHECK_FAILED\b/.test(e.message || '') || /Proxy check failed.*NOT opened/i.test(e.message || ''));
}
function showBlockedDialog(profile, err) {
  blockedProfileId = profile ? profile.id : null;
  $('#blockedInfo').textContent = profile
    ? `The proxy for "${profile.name}" did not pass the pre-open check, so AntiDetect Browser stopped the launch instead of exposing your real IP.`
    : 'The proxy did not pass the pre-open check, so AntiDetect Browser stopped the launch instead of exposing your real IP.';
  $('#blockedMsg').textContent = String((err && err.message) || err || 'Proxy check failed')
    .replace(/^PROXY_CHECK_FAILED[:\s-]*/, '');
  $('#blockedBackdrop').hidden = false;
}
function hideBlockedDialog() { $('#blockedBackdrop').hidden = true; blockedProfileId = null; }
$('#btnBlockedCancel').addEventListener('click', hideBlockedDialog);
$('#blockedBackdrop').addEventListener('click', (e) => { if (e.target === e.currentTarget) hideBlockedDialog(); });
$('#btnBlockedDirect').addEventListener('click', () => guard(async () => {
  const id = blockedProfileId;
  hideBlockedDialog();
  if (!id) return;
  const profile = state.profiles.find((p) => p.id === id);
  const r = await api('profile:launch', id, { forceDirect: true });
  toast(`Opened ${profile ? profile.name : 'profile'} DIRECT (no proxy)${r && r.cdp ? ' · CDP ' + r.cdp.cdpUrl : ''}`, 'ok');
  await refresh();
}));
async function launchWithProxyGuard(id, btn) {
  const profile = state.profiles.find((p) => p.id === id);
  if (btn) { btn.disabled = true; btn.textContent = 'Opening…'; }
  try {
    const r = await api('profile:launch', id);
    toast(`Opened ${profile ? profile.name : 'profile'}${r && r.cdp ? ' · CDP ' + r.cdp.cdpUrl : ''}`, 'ok');
    return r;
  } catch (e) {
    if (isProxyCheckFailed(e)) { showBlockedDialog(profile, e); return null; }
    throw e;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = t('open'); }
  }
}

async function profileAction(act, id, btn) {
  const profile = state.profiles.find((p) => p.id === id);
  if (act === 'open') { await launchWithProxyGuard(id, btn); }
  if (act === 'stop') { await api('profile:stop', id); toast(`Stopped ${profile.name} — data synced if logged in`, 'ok'); }
  if (act === 'clone') { await api('profile:clone', id); toast('Profile cloned with a fresh fingerprint seed', 'ok'); }
  if (act === 'delete') {
    if (!(await confirmDialog(`Move "${profile.name}" to the recycle bin?`, { title: 'Move to Recycle Bin', okText: 'Move' }))) return;
    await api('profile:delete', id); selected.delete(id); toast('Moved to recycle bin', 'ok');
  }
  if (act === 'edit') openEditor(profile);
  if (act === 'cookies') { editingId = id; openCookieEditor(profile); }
  if (act === 'export') {
    const data = await api('profile:export', [id]);
    download(`antidetect-profile-${profile.name.replace(/[^\w-]+/g, '_')}.json`, JSON.stringify(data, null, 2));
    toast('Profile exported', 'ok');
  }
  if (act === 'transfer') {
    transferId = id;
    $('#transferInfo').textContent = `Generate a one-time transfer code for "${profile.name}". The receiving account redeems it in Team / Sync.`;
    $('#transferCodeOut').value = '';
    openModal('transfer');
  }
  if (act === 'regen') { await api('profile:regenSeed', id); toast('New fingerprint seed generated', 'ok'); }
  if (!demoMode) await refresh(); else render();
}
$('#profileRows').addEventListener('click', (e) => {
  const check = e.target.closest('.row-check');
  if (check) { check.checked ? selected.add(check.dataset.id) : selected.delete(check.dataset.id); return; }
  const btn = e.target.closest('[data-act]');
  if (btn && !btn.disabled) guard(() => profileAction(btn.dataset.act, btn.dataset.id, btn));
});
$('#profileRows').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('[data-row]');
  if (!row) return;
  e.preventDefault();
  const id = row.dataset.row;
  const profile = state.profiles.find((p) => p.id === id);
  const isRunning = state.running.includes(id);
  const items = [
    [isRunning ? 'stop' : 'open', isRunning ? t('stop') : t('open')],
    ['edit', t('edit')], ['clone', t('clone')], ['cookies', t('cookieEditor')],
    ['regen', 'Regenerate Fingerprint Seed'], ['export', t('export') + ' JSON'],
    ['transfer', t('transfer') + '…'], ['delete', t('delete')],
  ];
  const menu = $('#contextMenu');
  menu.innerHTML = `<div class="ctx-head">#${esc(profile.number)} ${esc(profile.name)}</div>` +
    items.map(([act, label]) => `<button data-ctx="${act}" ${canDo(act === 'regen' ? 'fingerprint' : act === 'cookies' ? 'cookieEdit' : act) ? '' : 'disabled'}>${label}</button>`).join('');
  menu.hidden = false;
  menu.style.left = Math.min(e.clientX, innerWidth - 230) + 'px';
  menu.style.top = Math.min(e.clientY, innerHeight - 320) + 'px';
  menu.querySelectorAll('[data-ctx]').forEach((b) => b.addEventListener('click', () => {
    menu.hidden = true;
    guard(() => profileAction(b.dataset.ctx, id));
  }));
});
document.addEventListener('click', (e) => { if (!e.target.closest('#contextMenu')) $('#contextMenu').hidden = true; });
$('#checkAll').addEventListener('change', (e) => {
  filteredProfiles().slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    .forEach((p) => e.target.checked ? selected.add(p.id) : selected.delete(p.id));
  render();
});
$('#btnOpenSelected').addEventListener('click', () => guard(async () => {
  if (!selected.size) { toast('Select profiles first', 'error'); return; }
  const r = await api('profile:openBatch', [...selected]);
  toast(`Opened ${r.opened}/${selected.size} profiles in batches`, r.opened ? 'ok' : 'error');
  await refresh();
}));
$('#btnDeleteSelected').addEventListener('click', () => guard(async () => {
  if (!selected.size || !(await confirmDialog(`Move ${selected.size} selected profiles to the recycle bin?`, { title: 'Move to Recycle Bin', okText: 'Move' }))) return;
  for (const id of [...selected]) await api('profile:delete', id);
  selected.clear(); await refresh(); toast('Selected profiles moved to recycle bin', 'ok');
}));
$('#btnExportSelected').addEventListener('click', () => guard(async () => {
  if (!selected.size) { toast('Select profiles to export first', 'error'); return; }
  const data = await api('profile:export', [...selected]);
  download('antidetect-profiles.json', JSON.stringify(data, null, 2));
  toast(`Exported ${data.length} profiles`, 'ok');
}));
['search', 'groupFilter', 'statusFilter', 'profileStatusFilter'].forEach((id) =>
  $('#' + id).addEventListener('input', () => { page = 1; render(); }));
$('#pagePrev').addEventListener('click', () => { page--; render(); });
$('#pageNext').addEventListener('click', () => { page++; render(); });

/* ---------- modals ---------- */
const MODALS = { profile: '#profileModal', bulk: '#bulkModal', bulkImport: '#bulkImportModal', bulkEdit: '#bulkEditModal', cookie: '#cookieModal', transfer: '#transferModal', confirm: '#confirmModal' };
function openModal(which) {
  $('#modalBackdrop').hidden = false;
  for (const [key, sel] of Object.entries(MODALS)) $(sel).hidden = key !== which;
}
function closeModal() { $('#modalBackdrop').hidden = true; for (const sel of Object.values(MODALS)) $(sel).hidden = true; }
$$('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
$('#modalBackdrop').addEventListener('click', (e) => { if (e.target === e.currentTarget && !confirmOpen) closeModal(); });
/* Styled confirm/prompt dialog (AntiDetect Browser's own design — no native OS
 * alert()/confirm()/prompt() anywhere in the app, user 2026-12-11).
 * Resolves true/false, or the entered string when { input } is given. */
let confirmOpen = false;
function confirmDialog(message, { title = 'Confirm', okText = 'Confirm', input = null } = {}) {
  return new Promise((resolve) => {
    const modal = $('#confirmModal');
    $('#confirmTitle').textContent = title;
    $('#confirmMessage').textContent = message;
    $('#confirmOk').textContent = okText;
    const wrap = $('#confirmInputWrap');
    const inp = $('#confirmInput');
    if (input != null) { wrap.hidden = false; inp.value = String(input); setTimeout(() => inp.focus(), 30); }
    else wrap.hidden = true;
    confirmOpen = true;
    openModal('confirm');
    const done = (result) => {
      confirmOpen = false;
      $('#confirmOk').onclick = null; $('#confirmCancel').onclick = null; inp.onkeydown = null;
      closeModal();
      resolve(result);
    };
    $('#confirmOk').onclick = () => done(input != null ? inp.value.trim() : true);
    $('#confirmCancel').onclick = () => done(input != null ? null : false);
    inp.onkeydown = (e) => { if (e.key === 'Enter') $('#confirmOk').click(); };
  });
}

const UA_PRESETS = {
  chrome150win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  chrome148win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
  chrome150mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  edge150win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0',
};
const SCREENS = ['1920x1080', '1366x768', '1536x864', '1440x900', '1600x900', '1280x720', '2560x1440', '1512x982', '1728x1117', '3840x2160', '1024x768', '800x600'];
const TIMEZONES = ['Asia/Dhaka', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Toronto', 'America/Sao_Paulo', 'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Europe/Moscow', 'Africa/Cairo', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland', 'UTC'];
// __TIMEZONE_HELPERS_START__
/** Fallback IANA list (used only if Intl.supportedValuesOf is unavailable —
 *  Electron/Chromium has it, so this is a safety net, not the source). */
const TZ_FALLBACK = ['Africa/Abidjan', 'Africa/Cairo', 'Africa/Casablanca', 'Africa/Johannesburg', 'Africa/Lagos', 'Africa/Nairobi', 'America/Anchorage', 'America/Argentina/Buenos_Aires', 'America/Bogota', 'America/Chicago', 'America/Denver', 'America/Edmonton', 'America/Halifax', 'America/Lima', 'America/Los_Angeles', 'America/Mexico_City', 'America/New_York', 'America/Phoenix', 'America/Santiago', 'America/Sao_Paulo', 'America/St_Johns', 'America/Toronto', 'America/Vancouver', 'America/Winnipeg', 'Asia/Almaty', 'Asia/Baghdad', 'Asia/Bangkok', 'Asia/Beirut', 'Asia/Dhaka', 'Asia/Dubai', 'Asia/Ho_Chi_Minh', 'Asia/Hong_Kong', 'Asia/Jakarta', 'Asia/Jerusalem', 'Asia/Kabul', 'Asia/Karachi', 'Asia/Kathmandu', 'Asia/Kolkata', 'Asia/Kuala_Lumpur', 'Asia/Kuwait', 'Asia/Manila', 'Asia/Qatar', 'Asia/Riyadh', 'Asia/Seoul', 'Asia/Shanghai', 'Asia/Singapore', 'Asia/Taipei', 'Asia/Tashkent', 'Asia/Tbilisi', 'Asia/Tehran', 'Asia/Tokyo', 'Atlantic/Azores', 'Atlantic/Reykjavik', 'Australia/Adelaide', 'Australia/Brisbane', 'Australia/Darwin', 'Australia/Melbourne', 'Australia/Perth', 'Australia/Sydney', 'Europe/Amsterdam', 'Europe/Athens', 'Europe/Berlin', 'Europe/Brussels', 'Europe/Bucharest', 'Europe/Budapest', 'Europe/Dublin', 'Europe/Helsinki', 'Europe/Istanbul', 'Europe/Kyiv', 'Europe/Lisbon', 'Europe/London', 'Europe/Madrid', 'Europe/Moscow', 'Europe/Paris', 'Europe/Prague', 'Europe/Rome', 'Europe/Stockholm', 'Europe/Vienna', 'Europe/Warsaw', 'Europe/Zurich', 'Indian/Maldives', 'Pacific/Auckland', 'Pacific/Chatham', 'Pacific/Fiji', 'Pacific/Honolulu', 'Pacific/Tongatapu', 'UTC'];
/** Full IANA timezone list: Intl.supportedValuesOf when available, else the embedded fallback. */
function allTimezones() {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function') {
      const list = Intl.supportedValuesOf('timeZone');
      if (Array.isArray(list) && list.length > 100) {
        // supportedValuesOf omits bare 'UTC' (it lists Etc/UTC) — keep UTC
        // as the first, most-used entry.
        if (!list.includes('UTC')) list.unshift('UTC');
        return [...list].sort();
      }
    }
  } catch { /* fall through to the embedded list */ }
  return [...TZ_FALLBACK].sort();
}
/** UTC offset of a zone in minutes, for the given date (DST-aware). */
function tzOffsetMinutes(tz, date) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(date || new Date());
    const name = (parts.find((p) => p.type === 'timeZoneName') || {}).value || '';
    const m = name.match(/GMT([+-])(\d{2}):(\d{2})/);
    if (m) return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  } catch { /* unknown zone */ }
  return null;
}
/** "Asia/Dhaka (UTC+06:00)" — offset is for today, so DST zones show their current offset. */
function tzOffsetLabel(tz, date) {
  const mins = tzOffsetMinutes(tz, date);
  if (mins == null) return tz;
  const sign = mins < 0 ? '-' : '+';
  const abs = Math.abs(mins);
  return `${tz} (UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')})`;
}
// __TIMEZONE_HELPERS_END__
/** Countries for the manual geolocation picker: [ISO code, name]. */
const GEO_COUNTRIES = [['BD', 'Bangladesh'], ['IN', 'India'], ['PK', 'Pakistan'], ['NP', 'Nepal'], ['LK', 'Sri Lanka'], ['US', 'United States'], ['CA', 'Canada'], ['MX', 'Mexico'], ['BR', 'Brazil'], ['AR', 'Argentina'], ['GB', 'United Kingdom'], ['IE', 'Ireland'], ['DE', 'Germany'], ['FR', 'France'], ['NL', 'Netherlands'], ['BE', 'Belgium'], ['CH', 'Switzerland'], ['AT', 'Austria'], ['SE', 'Sweden'], ['NO', 'Norway'], ['DK', 'Denmark'], ['FI', 'Finland'], ['PL', 'Poland'], ['CZ', 'Czechia'], ['HU', 'Hungary'], ['RO', 'Romania'], ['UA', 'Ukraine'], ['RU', 'Russia'], ['TR', 'Turkey'], ['ES', 'Spain'], ['PT', 'Portugal'], ['IT', 'Italy'], ['GR', 'Greece'], ['AE', 'United Arab Emirates'], ['SA', 'Saudi Arabia'], ['QA', 'Qatar'], ['KW', 'Kuwait'], ['EG', 'Egypt'], ['NG', 'Nigeria'], ['ZA', 'South Africa'], ['KE', 'Kenya'], ['IL', 'Israel'], ['IQ', 'Iraq'], ['IR', 'Iran'], ['AF', 'Afghanistan'], ['KZ', 'Kazakhstan'], ['UZ', 'Uzbekistan'], ['TH', 'Thailand'], ['VN', 'Vietnam'], ['ID', 'Indonesia'], ['MY', 'Malaysia'], ['SG', 'Singapore'], ['PH', 'Philippines'], ['JP', 'Japan'], ['KR', 'South Korea'], ['CN', 'China'], ['HK', 'Hong Kong'], ['TW', 'Taiwan'], ['AU', 'Australia'], ['NZ', 'New Zealand'], ['FJ', 'Fiji']];
const geoCountryName = (code) => (GEO_COUNTRIES.find(([c]) => c === code) || [])[1] || '';
const LANGUAGES = ['en-US', 'en-GB', 'en', 'bn-BD', 'hi-IN', 'ur-PK', 'ar-SA', 'de-DE', 'fr-FR', 'es-ES', 'pt-BR', 'ru-RU', 'zh-CN', 'ja-JP', 'ko-KR', 'tr-TR', 'id-ID', 'vi-VN', 'th-TH', 'nl-NL', 'it-IT', 'pl-PL'];
const PLATFORM_LABELS = { windows: 'Windows', macos: 'macOS', linux: 'Linux', iphone: 'iPhone', android: 'Android' };
const PLATFORM_VERSIONS = { windows: '10.0.0', macos: '14.5.0', linux: '6.5.0', iphone: '17.4', android: '14' };
/** System versions offered per OS (dropdown, never free text — user, 2026-12-11). [value, label] */
const OS_VERSIONS = {
  windows: [['10.0.0', 'Windows 10'], ['11.0.0', 'Windows 11']],
  macos: [['13.0.0', 'macOS Ventura 13'], ['14.5.0', 'macOS Sonoma 14'], ['15.0.0', 'macOS Sequoia 15'], ['26.0.0', 'macOS Tahoe 26']],
  linux: [['5.15.0', 'Linux 5.15 (Ubuntu 22.04)'], ['6.5.0', 'Linux 6.5 (Ubuntu 23.10)'], ['6.8.0', 'Linux 6.8 (Ubuntu 24.04)'], ['6.11.0', 'Linux 6.11 (Ubuntu 24.10)']],
  iphone: [['16.7', 'iOS 16'], ['17.4', 'iOS 17'], ['18.2', 'iOS 18'], ['26.0', 'iOS 26']],
  android: [['12', 'Android 12'], ['13', 'Android 13'], ['14', 'Android 14'], ['15', 'Android 15'], ['16', 'Android 16']],
};
/** Firefox release versions shown when Firefox is the chosen browser (UA major). */
const FIREFOX_VERSIONS = ['115.0', '128.0', '133.0', '140.0', '142.0'];
function syncSystemVersionOptions(platform, keepValue) {
  const sel = $('#fPlatformVersion');
  if (!sel) return;
  const list = OS_VERSIONS[platform] || OS_VERSIONS.windows;
  sel.innerHTML = list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  const wanted = keepValue && list.some(([v]) => v === String(keepValue)) ? String(keepValue) : (PLATFORM_VERSIONS[platform] || list[0][0]);
  sel.value = wanted;
}
function syncKernelVersionOptions(brand, keepValue) {
  const sel = $('#fKernelVersion');
  if (!sel) return;
  if (brand === 'Firefox') {
    sel.innerHTML = FIREFOX_VERSIONS.map((v) => `<option value="${v}">Firefox ${v.split('.')[0]} (${v})</option>`).join('');
    sel.value = (keepValue && FIREFOX_VERSIONS.includes(String(keepValue))) ? String(keepValue) : FIREFOX_VERSIONS[FIREFOX_VERSIONS.length - 1];
  } else {
    const tags = state.kernelTags && state.kernelTags.length ? state.kernelTags : ['150.0.7871.186'];
    sel.innerHTML = tags.map((tag) => `<option value="${tag}">Chrome ${tag.split('.')[0]} (${tag})</option>`).join('');
    sel.value = (keepValue && tags.includes(String(keepValue))) ? String(keepValue) : tags[0];
  }
}
const MOBILE_SCREENS = ['390x844', '393x852', '430x932', '375x812', '412x915', '360x800', '412x892', '384x854', '768x1024'];
const isMobilePlatform = (platform) => platform === 'iphone' || platform === 'android';
function screensFor(platform) { return isMobilePlatform(platform) ? MOBILE_SCREENS : SCREENS; }
function syncScreenOptions(platform, keepValue) {
  const sel = $('#fScreen');
  if (!sel) return;
  const list = screensFor(platform);
  const wanted = keepValue && /^\d+x\d+$/.test(keepValue) ? keepValue
    : isMobilePlatform(platform) ? (platform === 'iphone' ? '390x844' : '412x915') : '1920x1080';
  const opts = list.includes(wanted) ? list : [wanted, ...list];
  sel.innerHTML = opts.map((x) => `<option>${x}</option>`).join('');
  sel.value = wanted;
  const wh = wanted.match(/^(\d+)x(\d+)$/);
  if (wh) { $('#fScreenW').value = wh[1]; $('#fScreenH').value = wh[2]; }
}

/* ---------- device model picker (renderer/devices.js, window.ANTIDETECT_DEVICES) ----------
 * The dataset is the source of truth for real-device fingerprints: picking
 * a model sets OS version, UA, screen, DPR, touch, CPU cores, RAM
 * (deviceMemory, capped at 8 — real Chrome never reports more), GPU
 * vendor/renderer and gpuClass. Models are filtered to the OS picked
 * above; changing OS clears a model that belongs to another OS. */
const DEVICES = window.ANTIDETECT_DEVICES || [];
let wizardDevice = null;
const deviceLabel = (d) => `${d.brand} ${d.model}`;
function ensureOption(sel, value) {
  if (!sel || value == null || value === '') return;
  const v = String(value);
  if (![...sel.options].some((o) => o.value === v)) {
    const opt = document.createElement('option');
    opt.value = v; opt.textContent = v;
    sel.appendChild(opt);
  }
}
function deviceDetailText(d) {
  const mem = d.ramGB > 8 ? `${d.ramGB} GB RAM · deviceMemory 8 (Chrome cap)` : `${d.ramGB} GB RAM`;
  return `OS ${d.osVersion} · ${d.screen} · DPR ${d.dpr} · ${d.cpuCores} cores · ${mem} · ${d.gpuClass}`
    + (d.estimated ? ' · specs estimated' : '')
    + (d.approx ? ' · screen approx.' : '');
}
function renderDeviceList() {
  const list = $('#devicePickerList');
  const count = $('#devicePickerCount');
  if (!list || !count) return;
  const os = radioVal('fPlatformRadio') || 'windows';
  const q = ($('#fDeviceSearch').value || '').trim().toLowerCase();
  const matches = DEVICES.filter((d) => d.os === os
    && (!q || `${d.brand} ${d.model} ${d.gpuClass}`.toLowerCase().includes(q)));
  const brands = [...new Set(matches.map((d) => d.brand))];
  count.textContent = matches.length
    ? `${matches.length} model${matches.length === 1 ? '' : 's'} for ${PLATFORM_LABELS[os] || os}${q ? ` matching "${($('#fDeviceSearch').value || '').trim()}"` : ''}`
    : 'No models match — try another search or OS.';
  let html = `<button type="button" class="dp-item dp-clear" data-device="">— No model (use OS defaults) —</button>`;
  for (const b of brands) {
    html += `<div class="dp-group">${esc(b)}</div>`;
    for (const d of matches.filter((x) => x.brand === b)) {
      html += `<button type="button" class="dp-item${wizardDevice && wizardDevice.id === d.id ? ' selected' : ''}" data-device="${d.id}"><span>${esc(d.model)}</span><span class="dp-meta">${esc(d.osVersion)} · ${esc(d.screen)} · DPR ${d.dpr}</span></button>`;
    }
  }
  list.innerHTML = html;
}
function applyDevice(d) {
  wizardDevice = d || null;
  const label = $('#devicePickerLabel');
  const detail = $('#devicePickerDetail');
  if (!d) {
    $('#fDeviceModel').value = '';
    $('#fGpuClass').value = '';
    label.textContent = '— No model (use OS defaults) —';
    detail.textContent = 'Picking a model sets the OS version, User-Agent, screen, DPR, touch, CPU, RAM and GPU to that real device. Models are filtered to the OS above.';
    setRadio('uaMode', 'auto');
    refreshUaField();
    renderDeviceList();
    updateOverview();
    return;
  }
  $('#fDeviceModel').value = deviceLabel(d);
  $('#fGpuClass').value = d.gpuClass || '';
  label.textContent = deviceLabel(d);
  detail.textContent = deviceDetailText(d);
  const platform = radioVal('fPlatformRadio') || 'windows';
  syncSystemVersionOptions(platform, d.osVersion);
  // The model UA is a Chrome/Safari UA; any other brand would contradict
  // it (consistency rule 4), so switch back to Chrome.
  if ($('#fBrand').value !== 'Chrome') { $('#fBrand').value = 'Chrome'; syncKernelVersionOptions('Chrome'); }
  setRadio('uaMode', 'custom');
  $('#fUaCustom').value = d.ua;
  syncScreenOptions(platform, d.screen);
  const wh = d.screen.match(/^(\d+)x(\d+)$/);
  if (wh) { $('#fScreenW').value = wh[1]; $('#fScreenH').value = wh[2]; }
  ensureOption($('#fDpr'), String(d.dpr));
  $('#fDpr').value = String(d.dpr);
  $('#fTouch').value = d.touch ? '5' : '0';
  ensureOption($('#fHwc'), String(d.cpuCores));
  $('#fHwc').value = String(d.cpuCores);
  // deviceMemory is capped at 8 by real Chrome; the true RAM stays in
  // the dataset (ramGB) and in the detail line above.
  ensureOption($('#fRam'), String(Math.min(8, d.ramGB)));
  $('#fRam').value = String(Math.min(8, d.ramGB));
  $('#fWebglVendor').value = d.webglVendor || '';
  $('#fWebglRenderer').value = d.webglRenderer || '';
  setRadio('fp_webglMetadata', (d.webglVendor || d.webglRenderer) ? 'custom' : 'noise');
  renderDeviceList();
  updateOverview();
}
/** Restore picker UI from the stored deviceModel label (edit mode). */
function syncDevicePickerFromLabel() {
  const label = ($('#fDeviceModel').value || '').trim();
  wizardDevice = label ? (DEVICES.find((d) => deviceLabel(d) === label) || null) : null;
  const btn = $('#devicePickerLabel');
  const detail = $('#devicePickerDetail');
  if (wizardDevice) {
    btn.textContent = label;
    detail.textContent = deviceDetailText(wizardDevice);
  } else {
    btn.textContent = label || '— No model (use OS defaults) —';
    detail.textContent = label
      ? `Custom model label "${label}" — not in the device library, so OS / UA / screen values are used as entered.`
      : 'Picking a model sets the OS version, User-Agent, screen, DPR, touch, CPU, RAM and GPU to that real device. Models are filtered to the OS above.';
  }
  renderDeviceList();
}
/** Fingerprint patch for Bulk Create when a device model is chosen. */
function deviceFingerprint(d) {
  return {
    platform: d.os, platformVersion: d.osVersion, userAgentMode: 'custom', userAgent: d.ua,
    screen: d.screen, devicePixelRatio: d.dpr, dpr: d.dpr, touchPoints: d.touch ? 5 : 0,
    deviceModel: deviceLabel(d), hardwareConcurrency: d.cpuCores,
    deviceMemory: Math.min(8, d.ramGB),
    webglVendor: d.webglVendor, webglRenderer: d.webglRenderer, gpuClass: d.gpuClass,
  };
}
function deviceOptionsHtml(osFilter) {
  const brands = [...new Set(DEVICES.filter((d) => !osFilter || d.os === osFilter).map((d) => d.brand))];
  return brands.map((b) => `<optgroup label="${esc(b)}">`
    + DEVICES.filter((d) => d.brand === b && (!osFilter || d.os === osFilter))
      .map((d) => `<option value="${d.id}">${esc(d.model)} — ${esc(d.osVersion)} · ${esc(d.screen)}</option>`).join('')
    + '</optgroup>').join('');
}
$('#devicePickerBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  const panel = $('#devicePickerPanel');
  const open = panel.hidden;
  panel.hidden = !open;
  $('#devicePickerBtn').setAttribute('aria-expanded', String(open));
  if (open) { renderDeviceList(); $('#fDeviceSearch').focus(); }
});
$('#fDeviceSearch').addEventListener('input', renderDeviceList);
$('#fDeviceSearch').addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#devicePickerPanel').hidden = true; });
$('#devicePickerList').addEventListener('click', (e) => {
  const item = e.target.closest('[data-device]');
  if (!item) return;
  const id = item.dataset.device;
  $('#devicePickerPanel').hidden = true;
  $('#devicePickerBtn').setAttribute('aria-expanded', 'false');
  if (!id) { applyDevice(null); return; }
  const d = DEVICES.find((x) => x.id === id);
  if (d) applyDevice(d);
});
document.addEventListener('click', (e) => {
  const picker = $('#devicePicker');
  if (picker && !picker.contains(e.target)) $('#devicePickerPanel').hidden = true;
});

/* ---------- wizard state ---------- */
let lastProxyCheck = null; // {ok, ...exitInfo} | {ok:false, message}
const radioVal = (name) => { const el = document.querySelector(`input[name="${name}"]:checked`); return el ? el.value : ''; };
const setRadio = (name, value) => { $$(`input[name="${name}"]`).forEach((el) => { el.checked = el.value === String(value); }); };
const noiseVal = (v, dflt = 'noise') => (v === 'real' || v === 'disabled' || v === 'default' || v === 'block' ? v : v === 'noise' || v === 'spoof' ? 'noise' : dflt);

function switchWizardTab(tab) {
  $$('.wizard-tab').forEach((b) => b.classList.toggle('active', b.dataset.wtab === tab));
  $$('.wizard-panel').forEach((p) => { p.hidden = p.dataset.wpanel !== tab; p.classList.toggle('active', p.dataset.wpanel === tab); });
  const main = document.querySelector('.wizard-main'); if (main) main.scrollTop = 0;
}
$$('.wizard-tab').forEach((b) => b.addEventListener('click', () => switchWizardTab(b.dataset.wtab)));

/* ---------- fingerprint rows (AdsPower-style labeled radio rows) ---------- */
const FP_NOISE = [['noise', 'Noise'], ['real', 'Real']];
const FP_ROWS = [
  { key: 'timezone', name: 'Timezone', hint: 'Based on IP follows the proxy exit country', type: 'modeSelect', modeKey: 'timezoneMode',
    modes: [['ip', 'Based on IP'], ['real', 'Real'], ['custom', 'Custom']], options: TIMEZONES, id: 'fTimezone' },
  { key: 'language', name: 'Language', hint: 'Browser language / Accept-Language', type: 'modeSelect', modeKey: 'languageMode',
    modes: [['ip', 'Based on IP'], ['custom', 'Custom']], options: LANGUAGES, id: 'fLanguage' },
  { key: 'displayLanguage', name: 'Display Language', hint: 'Browser interface language (not a fingerprint)', type: 'select',
    options: ['', ...LANGUAGES], optionLabels: { '': 'Match Language' }, id: 'fDisplayLanguage' },
  { key: 'geo', name: 'Geolocation', hint: 'GPS position websites can request', type: 'geo' },
  { key: 'resolution', name: 'Resolution', hint: 'Screen size reported to websites', type: 'resolution' },
  { key: 'display', name: 'Display', hint: 'Color depth / pixel ratio / touch — GoLogin, Multilogin', type: 'display' },
  { key: 'fonts', name: 'Fonts', hint: 'Installed-font fingerprint', type: 'radioText', options: [['noise', 'Noise'], ['real', 'Real'], ['custom', 'Custom']],
    textId: 'fFontsCustom', textPlaceholder: 'Arial, Calibri, Cambria…' },
  { key: 'fontsMasking', name: 'Font List Masking', hint: 'GoLogin: present the profile’s own curated font list instead of real fonts', type: 'check', id: 'fFontsMasking' },
  { key: 'canvas', name: 'Canvas', hint: 'Canvas 2D hardware noise — GoLogin also offers Block (detectable, not recommended)', type: 'radio', options: [['noise', 'Noise'], ['real', 'Real'], ['block', 'Block']] },
  { key: 'webglImage', name: 'WebGL Image', hint: 'WebGL rendering noise', type: 'radio', options: FP_NOISE },
  { key: 'webglMetadata', name: 'WebGL Metadata', hint: 'GPU vendor / renderer strings', type: 'webglMeta' },
  { key: 'noiseLevels', name: 'Noise Intensity', hint: 'GoLogin noise amount per surface (0 = none, 1 = strongest)', type: 'noiseLevels' },
  { key: 'clientHints', name: 'Client Hints', hint: 'Dolphin / Linken: Sec-CH-UA + X-Browser-Validation handling', type: 'radio',
    options: [['default', 'Default'], ['noise', 'Noise'], ['real', 'Real']] },
  { key: 'generation', name: 'Fingerprint Generation', hint: 'Linken: Standard / Hybrid (real device + noise) / real-device database', type: 'genSelect' },
  { key: 'plugins', name: 'Browser Plugins', hint: 'GoLogin: enable PDF viewer / Widevine (disabled by default — fingerprinting vector)', type: 'check', id: 'fEnablePlugins' },
  { key: 'audio', name: 'AudioContext', hint: 'Audio hardware noise', type: 'radio', options: FP_NOISE },
  { key: 'mediaDevices', name: 'Media Devices', hint: 'Camera / microphone / speaker list', type: 'media' },
  { key: 'clientRects', name: 'ClientRects', hint: 'Layout-measurement noise', type: 'radio', options: FP_NOISE },
  { key: 'voices', name: 'Speech Voices', hint: 'SpeechSynthesis voice list', type: 'radio', options: FP_NOISE },
  { key: 'webgpu', name: 'WebGPU', hint: 'GPU adapter fingerprint', type: 'radio',
    options: [['noise', 'Based on WebGL'], ['real', 'Real'], ['disabled', 'Disabled']] },
  { key: 'webrtc', name: 'WebRTC', hint: 'Real IP leak protection — Linken Adaptive follows the connection type', type: 'webrtc', options: [
    ['replace', 'Replace'], ['forward', 'Forward'], ['proxy-only', 'Proxy Only'], ['adaptive', 'Adaptive'],
    ['disabled-udp', 'Disabled UDP'], ['disabled', 'Disabled'], ['real', 'Real']] },
  { key: 'cpu', name: 'CPU Cores', hint: 'navigator.hardwareConcurrency', type: 'cpuRam' },
  { key: 'battery', name: 'Battery', hint: 'GoLogin / MeetLogin battery emulation (level + charging)', type: 'battery' },
  { key: 'sensors', name: 'Sensors', hint: 'Accelerometer / gyroscope / motion sensors', type: 'radio', options: FP_NOISE },
  { key: 'deviceName', name: 'Device Name', hint: 'Computer name shown to sites that ask', type: 'nameMac', modeKey: 'deviceNameMode', id: 'fDeviceName', random: 'device' },
  { key: 'macAddress', name: 'MAC Address', hint: 'Network adapter address', type: 'nameMac', modeKey: 'macMode', id: 'fMacAddress', random: 'mac' },
  { key: 'doNotTrack', name: 'Do Not Track', hint: 'DNT request header', type: 'radio',
    options: [['default', 'Default'], ['on', 'Open'], ['off', 'Close']] },
  { key: 'portScan', name: 'Port Scan Protection', hint: 'Block websites probing localhost ports', type: 'portScan' },
  { key: 'hardwareAcceleration', name: 'Hardware Acceleration', hint: 'GPU acceleration on/off', type: 'radio',
    options: [['default', 'Default'], ['on', 'On'], ['off', 'Off']] },
  { key: 'tlsMode', name: 'TLS Fingerprint', hint: 'Disable TLS features (advanced)', type: 'radio',
    options: [['default', 'Default'], ['disabled', 'Disable TLS Features']] },
];
function fpRowHtml(row) {
  const radios = (name, opts) => opts.map(([v, label]) =>
    `<label><input type="radio" name="${name}" value="${v}"> ${label}</label>`).join('');
  let inner = '';
  if (row.type === 'radio') inner = radios('fp_' + row.key, row.options);
  else if (row.type === 'modeSelect') {
    inner = radios('fp_' + row.modeKey, row.modes);
    if (row.key === 'timezone') {
      // Searchable full-IANA dropdown: type to filter, list shows UTC offsets.
      inner += `<input id="${row.id}" list="tzOptions" placeholder="Search timezone — e.g. Asia/Dhaka" autocomplete="off" spellcheck="false" style="min-width:260px"> <span class="wz-hint" id="fTimezoneOffset"></span>`;
    } else {
      inner += `<select id="${row.id}">${row.options.map((o) => `<option>${o}</option>`).join('')}</select>`;
    }
  } else if (row.type === 'select') {
    inner = `<select id="${row.id}">${row.options.map((o) =>
      `<option value="${o}">${(row.optionLabels && row.optionLabels[o]) || o}</option>`).join('')}</select>`;
  } else if (row.type === 'geo') {
    inner = radios('fp_geoMode', [['ip', 'Based on IP'], ['custom', 'Custom'], ['off', 'Block']]) +
      `<span class="geo-fields">
       <input type="number" id="fGeoLat" class="mini" placeholder="Latitude" step="any" min="-90" max="90" style="width:110px">
       <input type="number" id="fGeoLng" class="mini" placeholder="Longitude" step="any" min="-180" max="180" style="width:110px">
       <input type="text" id="fGeoCity" placeholder="City" style="width:130px">
       <select id="fGeoCountry" title="Country"><option value="">Country…</option>${GEO_COUNTRIES.map(([c, n]) => `<option value="${c}">${n} (${c})</option>`).join('')}</select>
       <span class="wz-hint">Accuracy (m) <input type="number" id="fGeoAccuracy" class="mini" min="1" max="100000" value="1000"></span>
       <select id="fGeoPermission" title="Location permission"><option value="ask">Ask</option><option value="allow">Always Allow</option><option value="block">Block</option></select>
       <span class="wz-hint">Click the world grid to set coordinates (offline — no map tiles).</span>
       <canvas id="geoMap" width="340" height="170" title="Click to set latitude / longitude"></canvas>
       </span>`;
  } else if (row.type === 'display') {
    inner = `<label>Color depth <select id="fColorDepth"><option>24</option><option>30</option><option>32</option></select>-bit</label>
      <label style="margin-left:14px">Pixel ratio <select id="fDpr"><option>1</option><option>1.25</option><option>1.5</option><option>2</option><option>2.5</option><option>2.625</option><option>3</option><option>3.5</option><option>4</option></select></label>
      <label style="margin-left:14px">Touch points <select id="fTouch"><option value="0">0 (desktop)</option><option value="5">5</option><option value="10">10</option></select></label>`;
  } else if (row.type === 'battery') {
    inner = radios('fp_batteryMode', [['noise', 'Noise'], ['real', 'Real'], ['custom', 'Custom']]) +
      `<span class="wz-hint">Level <input type="number" id="fBatteryLevel" class="mini" min="0" max="100" value="87">%</span>
       <label class="check-row"><input type="checkbox" id="fBatteryCharging"> Charging</label>`;
  } else if (row.type === 'noiseLevels') {
    inner = `<label>Canvas <input type="number" id="fCanvasNoise" class="mini" min="0" max="1" step="0.1" value="0.1"></label>
      <label>Audio <input type="number" id="fAudioNoise" class="mini" min="0" max="1" step="0.1" value="0.1"></label>
      <label>WebGL <input type="number" id="fWebglNoise" class="mini" min="0" max="1" step="0.1" value="0.5"></label>
      <label>ClientRects <input type="number" id="fClientRectsNoise" class="mini" min="0" max="1" step="0.1" value="0.5"></label>`;
  } else if (row.type === 'check') {
    inner = `<label class="check-row"><input type="checkbox" id="${row.id}"> Enable</label>`;
  } else if (row.type === 'genSelect') {
    inner = `<select id="fGenerationMode"><option value="standard">Standard — generated from seed</option><option value="hybrid">Hybrid — real device + noise (Linken)</option><option value="realdb">Real-device database (GoLogin / Kameleo cloud)</option></select>`;
  } else if (row.type === 'webrtc') {
    inner = radios('fp_webrtc', row.options) +
      `<input type="text" id="fWebrtcIp" class="fp-wide" placeholder="Public IP override (optional, e.g. proxy exit IP)">`;
  } else if (row.type === 'resolution') {
    inner = radios('fp_resolutionMode', [['predefined', 'Predefined'], ['random', 'Random'], ['custom', 'Custom']]) +
      `<select id="fScreen">${SCREENS.map((s) => `<option>${s}</option>`).join('')}</select>
       <input type="number" id="fScreenW" class="mini" placeholder="Width"> ×
       <input type="number" id="fScreenH" class="mini" placeholder="Height">`;
  } else if (row.type === 'radioText') {
    inner = radios('fp_' + row.key, row.options) +
      `<input type="text" id="${row.textId}" class="fp-wide" placeholder="${row.textPlaceholder}">`;
  } else if (row.type === 'webglMeta') {
    inner = radios('fp_webglMetadata', [['noise', 'Noise'], ['real', 'Real'], ['custom', 'Custom']]) +
      `<select id="fWebglPreset" title="GPU preset — fills vendor / renderer"><option value="">GPU preset…</option>
       <option value="intel">Intel UHD Graphics 630</option><option value="nvidia">NVIDIA GeForce RTX 3060</option>
       <option value="amd">AMD Radeon RX 6800</option><option value="apple">Apple M1 / M2</option></select>
       <input type="text" id="fWebglVendor" class="fp-wide" placeholder="Vendor, e.g. Google Inc. (Intel)">
       <input type="text" id="fWebglRenderer" class="fp-wide" placeholder="Renderer, e.g. ANGLE (Intel, Intel(R) UHD Graphics 630, OpenGL 4.5)">`;
  } else if (row.type === 'media') {
    inner = radios('fp_mediaDevices', [['noise', 'Noise'], ['real', 'Real'], ['disabled', 'None']]) +
      `<span class="wz-hint">Mic <input type="number" id="fMediaMic" class="mini" min="0" max="9" value="1">
       Cam <input type="number" id="fMediaCam" class="mini" min="0" max="9" value="1">
       Speaker <input type="number" id="fMediaSpk" class="mini" min="0" max="9" value="1"></span>`;
  } else if (row.type === 'cpuRam') {
    inner = `<label>CPU <select id="fHwc">${[2, 4, 6, 8, 12, 16, 24, 32].map((n) => `<option>${n}</option>`).join('')}</select> cores</label>
      <label style="margin-left:14px">RAM <select id="fRam">${[2, 4, 6, 8, 12, 16].map((n) => `<option>${n}</option>`).join('')}</select> GB</label>`;
  } else if (row.type === 'nameMac') {
    inner = radios('fp_' + row.modeKey, [['noise', 'Noise'], ['real', 'Real'], ['custom', 'Custom']]) +
      `<input type="text" id="${row.id}" class="fp-wide" placeholder="${row.random === 'mac' ? 'E4-02-9B-3B-E9-27' : 'DESKTOP-XXXXXXX'}">
       <button type="button" class="btn small" data-random="${row.random}">↻ Random</button>`;
  } else if (row.type === 'portScan') {
    inner = `<label class="check-row"><input type="checkbox" id="fPortScan"> Enable</label>
      <input type="text" id="fAllowScanPorts" class="fp-wide" placeholder="Allowed ports, e.g. 4000, 4001">`;
  }
  return `<div class="fp-row"><div class="fp-name">${row.name}<small>${row.hint}</small></div><div class="fp-opts">${inner}</div></div>`;
}
$('#fpRows').innerHTML = FP_ROWS.map(fpRowHtml).join('');

/* ---------- full IANA timezone datalist (searchable) ---------- */
(function initTimezoneList() {
  const dl = document.getElementById('tzOptions');
  if (!dl) return;
  dl.innerHTML = allTimezones().map((tz) => `<option value="${tz}">${esc(tzOffsetLabel(tz))}</option>`).join('');
})();

/* ---------- offline world-grid picker (no map tiles, no network) ----------
 * Equirectangular graticule: click (or drag) sets latitude/longitude and
 * switches Geolocation to Custom. A tile-based map would need network
 * access and would break offline use, so the grid + marker is the picker. */
function drawGeoMap() {
  const canvas = document.getElementById('geoMap');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--hover') || '#f6f8fc';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#c9d2e4'; ctx.lineWidth = 1;
  for (let lng = -180; lng <= 180; lng += 30) {
    const x = ((lng + 180) / 360) * W;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }
  for (let lat = -60; lat <= 90; lat += 30) {
    const y = ((90 - lat) / 180) * H;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  ctx.strokeStyle = '#7a8499'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke(); // equator
  ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.stroke(); // prime meridian
  ctx.fillStyle = '#7a8499'; ctx.font = '10px sans-serif';
  ctx.fillText('90°N', 4, 12); ctx.fillText('0°', 4, H / 2 - 4); ctx.fillText('90°S', 4, H - 4);
  ctx.fillText('-180°', 2, H - 4); ctx.fillText('0°', W / 2 - 6, H - 4); ctx.fillText('180°', W - 26, H - 4);
  const lat = parseFloat(document.getElementById('fGeoLat').value);
  const lng = parseFloat(document.getElementById('fGeoLng').value);
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    const x = ((lng + 180) / 360) * W;
    const y = ((90 - lat) / 180) * H;
    ctx.fillStyle = '#e5484d';
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.stroke();
  }
}
function geoMapPick(e) {
  const canvas = document.getElementById('geoMap');
  if (!canvas || radioVal('fp_geoMode') !== 'custom') return;
  const rect = canvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  const lng = Math.max(-180, Math.min(180, x * 360 - 180));
  const lat = Math.max(-90, Math.min(90, 90 - y * 180));
  document.getElementById('fGeoLat').value = lat.toFixed(4);
  document.getElementById('fGeoLng').value = lng.toFixed(4);
  drawGeoMap();
  updateOverview();
}
(function initGeoMap() {
  const canvas = document.getElementById('geoMap');
  if (!canvas) return;
  canvas.addEventListener('click', geoMapPick);
  canvas.addEventListener('mousemove', (e) => { if (e.buttons === 1) geoMapPick(e); });
})();

const DEVICE_WORDS = ['DESKTOP', 'LAPTOP', 'PC', 'WORKSTATION', 'HOME-PC', 'OFFICE'];
function randomDeviceName() {
  const suffix = Math.random().toString(36).slice(2, 9).toUpperCase();
  return `${DEVICE_WORDS[Math.floor(Math.random() * DEVICE_WORDS.length)]}-${suffix}`;
}
function randomMac() {
  const bytes = new Uint8Array(6); crypto.getRandomValues(bytes);
  bytes[0] = (bytes[0] & 0xfc) | 0x02; // locally administered, unicast
  return [...bytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join('-');
}
const MAC_RE = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/;
const WEBGL_PRESETS = {
  intel: ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 630, OpenGL 4.5)'],
  nvidia: ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060, OpenGL 4.5)'],
  amd: ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6800, OpenGL 4.5)'],
  apple: ['Apple Inc.', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)'],
};
$('#fpRows').addEventListener('change', (e) => {
  if (e.target.id === 'fWebglPreset' && WEBGL_PRESETS[e.target.value]) {
    const [vendor, renderer] = WEBGL_PRESETS[e.target.value];
    $('#fWebglVendor').value = vendor; $('#fWebglRenderer').value = renderer;
    setRadio('fp_webglMetadata', 'custom');
    updateOverview();
  }
});
$('#fpRows').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-random]');
  if (!btn) return;
  if (btn.dataset.random === 'mac') { $('#fMacAddress').value = randomMac(); setRadio('fp_macMode', 'custom'); }
  else { $('#fDeviceName').value = randomDeviceName(); setRadio('fp_deviceNameMode', 'custom'); }
  updateOverview();
});

/* ---------- User-Agent ---------- */
function buildUa(platform, brand, kernel) {
  const major = String(kernel || '150.0.7871.186').split('.')[0];
  const version = ($('#fPlatformVersion') && $('#fPlatformVersion').value.trim()) || PLATFORM_VERSIONS[platform] || '';
  // Firefox: real Gecko UA (kernel is Chromium-based, so this is UA-level
  // spoofing — the engine stays Chromium; see launch.js).
  if (brand === 'Firefox') {
    const rv = (kernel && /^\d+\.\d+$/.test(String(kernel))) ? String(kernel) : '142.0';
    if (platform === 'iphone') {
      const ios = (version || '17.4').replace(/\./g, '_');
      return `Mozilla/5.0 (iPhone; CPU iPhone OS ${ios} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/${rv.split('.')[0]}.0 Mobile/15E148 Safari/605.1.15`;
    }
    if (platform === 'android') {
      return `Mozilla/5.0 (Android ${version || '14'}; Mobile; rv:${rv}) Gecko/${rv} Firefox/${rv}`;
    }
    const osPart = {
      windows: 'Windows NT 10.0; Win64; x64',
      macos: 'Macintosh; Intel Mac OS X 10.15',
      linux: 'X11; Linux x86_64',
    }[platform] || 'Windows NT 10.0; Win64; x64';
    return `Mozilla/5.0 (${osPart}; rv:${rv}) Gecko/20100101 Firefox/${rv}`;
  }
  if (platform === 'iphone') {
    const ios = (version || '17.4').replace(/\./g, '_');
    return `Mozilla/5.0 (iPhone; CPU iPhone OS ${ios} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/${major}.0.0.0 Mobile/15E148 Safari/604.1`;
  }
  if (platform === 'android') {
    return `Mozilla/5.0 (Linux; Android ${version || '14'}; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`;
  }
  const osPart = {
    windows: 'Windows NT 10.0; Win64; x64',
    macos: 'Macintosh; Intel Mac OS X 10_15_7',
    linux: 'X11; Linux x86_64',
  }[platform] || 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${osPart}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}
function refreshUaField() {
  if (radioVal('uaMode') === 'auto') {
    $('#fUaCustom').value = buildUa(radioVal('fPlatformRadio') || 'windows', $('#fBrand').value, $('#fKernelVersion').value);
  }
  updateOverview();
}
$('#btnUaRefresh').addEventListener('click', () => {
  // Like AdsPower's UA refresh: new random-but-consistent UA (kernel major ±0,
  // random minor build), switching to Custom so the value is kept verbatim.
  const kernels = (state.kernelTags && state.kernelTags.length ? state.kernelTags : [$('#fKernelVersion').value || '150.0.7871.186']);
  const kernel = kernels[Math.floor(Math.random() * kernels.length)];
  $('#fKernelVersion').value = kernel;
  setRadio('uaMode', 'custom');
  $('#fUaCustom').value = buildUa(radioVal('fPlatformRadio') || 'windows', $('#fBrand').value, kernel);
  updateOverview();
  toast('New User-Agent generated', 'ok');
});

/* ---------- proxy string <-> fields ---------- */
function parseProxyString(str, fallbackScheme) {
  const v = String(str || '').trim();
  if (!v) return null;
  let scheme = fallbackScheme || 'http';
  let rest = v;
  const schemeMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (schemeMatch) { scheme = schemeMatch[1].toLowerCase(); rest = rest.slice(schemeMatch[0].length); }
  rest = rest.split('/')[0];
  let user = ''; let pass = ''; let hostPort = rest;
  const at = rest.lastIndexOf('@');
  if (at >= 0) {
    const cred = rest.slice(0, at); hostPort = rest.slice(at + 1);
    const ci = cred.indexOf(':');
    user = ci >= 0 ? cred.slice(0, ci) : cred;
    pass = ci >= 0 ? cred.slice(ci + 1) : '';
  }
  let host = ''; let port = '';
  if (hostPort.startsWith('[')) { // IPv6
    const close = hostPort.indexOf(']');
    host = hostPort.slice(0, close + 1);
    const tail = hostPort.slice(close + 1).replace(/^:/, '').split(':');
    port = tail[0] || '';
    if (tail.length > 1 && !user) { user = tail[1] || ''; pass = tail.slice(2).join(':'); }
  } else {
    const parts = hostPort.split(':');
    host = parts[0] || ''; port = parts[1] || '';
    if (parts.length > 2 && !user) { user = parts[2] || ''; pass = parts.slice(3).join(':'); }
  }
  const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
  return { scheme, host, port, user: dec(user), pass: dec(pass) };
}
function composeProxyString() {
  const kind = radioVal('proxyKind');
  if (!['http', 'https', 'socks5', 'socks4'].includes(kind)) return '';
  const host = $('#fProxyHost').value.trim();
  const port = $('#fProxyPort').value.trim();
  if (!host) return '';
  const user = $('#fProxyUser').value.trim();
  const pass = $('#fProxyPass').value;
  const enc = (x) => (/^[A-Za-z0-9._~-]*$/.test(x) ? x : encodeURIComponent(x));
  const cred = user ? `${enc(user)}${pass ? ':' + enc(pass) : ''}@` : '';
  return `${kind}://${cred}${host}${port ? ':' + port : ''}`;
}
function fillProxyFields(parsed) {
  if (!parsed) return;
  if (['http', 'https', 'socks5', 'socks4'].includes(parsed.scheme)) setRadio('proxyKind', parsed.scheme);
  $('#fProxyHost').value = parsed.host || '';
  $('#fProxyPort').value = parsed.port || '';
  $('#fProxyUser').value = parsed.user || '';
  $('#fProxyPass').value = parsed.pass || '';
  syncProxyKindFields();
}
function syncProxyKindFields() {
  const kind = radioVal('proxyKind') || 'direct';
  $('#proxyCustomBox').hidden = !['http', 'https', 'socks5', 'socks4'].includes(kind);
  $('#proxySshBox').hidden = kind !== 'ssh';
  $('#proxyDynBox').hidden = kind !== 'dynamic';
  $('#proxyDirectBox').hidden = kind !== 'direct';
  $('#proxyTorBox').hidden = kind !== 'tor';
  $('#proxyLocalBox').hidden = kind !== 'localhost';
  // TOR / localhost have no core proxy check yet — saved on the profile.
  $('#btnCheckProxy').disabled = kind === 'direct' || kind === 'tor' || kind === 'localhost';
  $('#btnMatchCountry').disabled = kind === 'direct' || kind === 'tor' || kind === 'localhost';
  updateOverview();
}
$$('input[name="proxyKind"]').forEach((el) => el.addEventListener('change', syncProxyKindFields));
$('#fProxy').addEventListener('input', () => {
  const parsed = parseProxyString($('#fProxy').value, radioVal('proxyKind'));
  if (parsed && parsed.host) fillProxyFields(parsed);
  lastProxyCheck = null; renderProxyResult(); updateOverview();
});
['fProxyHost', 'fProxyPort', 'fProxyUser', 'fProxyPass'].forEach((id) =>
  $('#' + id).addEventListener('input', () => { $('#fProxy').value = composeProxyString(); updateOverview(); }));
$('#fProxyLibrary').addEventListener('change', () => {
  const px = (state.proxies || []).find((p) => p.id === $('#fProxyLibrary').value);
  if (px) { $('#fProxy').value = px.proxy; fillProxyFields(parseProxyString(px.proxy)); }
  updateOverview();
});
$('#btnProxyRandom').addEventListener('click', () => {
  const list = state.proxies || [];
  if (!list.length) { toast('Proxy library is empty — add proxies in Proxy Resources first', 'error'); return; }
  const unused = list.filter((px) => !state.profiles.some((p) => p.proxyId === px.id));
  const pool = unused.length ? unused : list;
  const px = pool[Math.floor(Math.random() * pool.length)];
  $('#fProxyLibrary').value = px.id;
  $('#fProxy').value = px.proxy;
  fillProxyFields(parseProxyString(px.proxy));
  toast(`Random proxy assigned: ${px.name}`, 'ok');
  updateOverview();
});

/* ---------- proxy check result ---------- */
function renderProxyResult() {
  const el = $('#proxyCheckResult');
  if (!lastProxyCheck) { el.className = 'proxy-result'; el.innerHTML = ''; return; }
  if (lastProxyCheck.checking) {
    el.className = 'proxy-result';
    el.innerHTML = '<span class="pr-title">Checking proxy…</span> <span class="muted">connecting through the proxy and reading the exit IP (may take a few seconds)</span>';
    return;
  }
  if (!lastProxyCheck.ok) {
    el.className = 'proxy-result err';
    el.innerHTML = `<span class="pr-title">✕ Connection test failed</span><div style="margin-top:4px">${esc(lastProxyCheck.message)}</div>`;
    return;
  }
  const r = lastProxyCheck;
  const cell = (k, v) => v ? `<div><span>${k}</span><br><strong>${esc(v)}</strong></div>` : '';
  el.className = 'proxy-result ok';
  el.innerHTML = `<span class="pr-title">✓ Connection test passed!</span>` +
    (r.detectedScheme ? ` <span class="muted">detected type: ${esc(r.detectedScheme.toUpperCase())} (updated)</span>` : '') +
    `<div class="pr-grid">${cell('Exit IP', r.ip)}${cell('Country', r.country ? `${r.country}${r.countryCode ? ' (' + r.countryCode + ')' : ''}` : '')}` +
    `${cell('State / Region', r.region)}${cell('City', r.city)}${cell('ISP', r.isp)}${cell('Latency', r.latencyMs != null ? r.latencyMs + ' ms' : '')}</div>`;
}
async function wizardProxyCheck() {
  const kind = radioVal('proxyKind');
  const proxyStr = composeProxyString() || $('#fProxy').value.trim();
  if (kind === 'direct' || !proxyStr) {
    lastProxyCheck = { ok: false, message: 'No proxy filled in — enter host and port first, or choose No Proxy.' };
    renderProxyResult(); updateOverview();
    return null;
  }
  lastProxyCheck = { checking: true }; renderProxyResult();
  $('#btnCheckProxy').disabled = true;
  try {
    const r = await api('proxy:check', proxyStr);
    lastProxyCheck = { ok: true, ...r };
    if (r.normalizedProxy) { $('#fProxy').value = r.normalizedProxy; fillProxyFields(parseProxyString(r.normalizedProxy, r.scheme)); }
    else if (r.scheme) setRadio('proxyKind', r.scheme);
    renderProxyResult(); updateOverview();
    return r;
  } catch (e) {
    lastProxyCheck = { ok: false, message: e.message || 'Proxy check failed' };
    renderProxyResult(); updateOverview();
    return null;
  } finally { $('#btnCheckProxy').disabled = radioVal('proxyKind') === 'direct'; }
}
$('#btnCheckProxy').addEventListener('click', () => wizardProxyCheck());
$('#btnMatchCountry').addEventListener('click', () => guard(async () => {
  const r = await wizardProxyCheck();
  if (!r) return;
  const fp = await api('fingerprint:applyCountry',
    { timezone: $('#fTimezone').value, language: $('#fLanguage').value }, r.countryCode);
  $('#fTimezone').value = fp.timezone;
  $('#fLanguage').value = fp.language;
  if (fp.geo && fp.geo.latitude != null) {
    $('#fGeoLat').value = fp.geo.latitude; $('#fGeoLng').value = fp.geo.longitude;
  }
  if (r.city) $('#fGeoCity').value = r.city;
  if (r.countryCode) $('#fGeoCountry').value = r.countryCode;
  toast(`Matched ${r.country || r.countryCode}: timezone ${fp.timezone}, language ${fp.language}`, 'ok');
  updateOverview();
}));

/* ---------- collect / fill ---------- */
function collectWizard() {
  const kind = radioVal('proxyKind') || 'direct';
  const platform = radioVal('fPlatformRadio') || 'windows';
  const langCode = $('#fLanguage').value.trim() || 'en-US';
  const uaMode = radioVal('uaMode') || 'auto';
  const geoMode = radioVal('fp_geoMode') || 'ip';
  const resolutionMode = radioVal('fp_resolutionMode') || 'predefined';
  let screen = $('#fScreen').value;
  if (resolutionMode === 'custom' && $('#fScreenW').value && $('#fScreenH').value) {
    screen = `${Number($('#fScreenW').value)}x${Number($('#fScreenH').value)}`;
  } else if (resolutionMode === 'random') {
    screen = SCREENS[Math.floor(Math.random() * 6)];
  }
  const startupUrls = $('#fStartupUrls').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const account = {
    platform: $('#fPlatformAccount').value,
    username: $('#fAccountUser').value.trim(),
    password: $('#fAccountPass').value,
    twoFactorKey: $('#fAccount2fa').value.trim(),
  };
  const data = {
    name: $('#fName').value.trim() || 'New Profile',
    group: $('#fGroup').value.trim(),
    tags: $('#fTags').value.split(',').map((tg) => tg.trim()).filter(Boolean),
    notes: $('#fNotes').value,
    status: $('#fStatus').value,
    colorLabel: $('#fColorLabel').value,
    profileType: $('#fProfileType').value,
    proxyNotes: $('#fProxyNotes').value.trim(),
    proxyCountry: lastProxyCheck && lastProxyCheck.ok ? (lastProxyCheck.country || '')
      : (editingId && (state.profiles.find((p) => p.id === editingId) || {}).proxyCountry) || '',
    proxyCountryCode: lastProxyCheck && lastProxyCheck.ok ? (lastProxyCheck.countryCode || '')
      : (editingId && (state.profiles.find((p) => p.id === editingId) || {}).proxyCountryCode) || '',
    startupUrl: $('#fStartup').value.trim() || startupUrls[0] || '',
    proxyType: kind === 'direct' ? 'direct' : kind === 'ssh' ? 'ssh' : kind === 'dynamic' ? 'dynamic'
      : kind === 'socks4' ? 'socks4' : kind === 'tor' ? 'tor' : kind === 'localhost' ? 'localhost' : 'proxy',
    proxyId: $('#fProxyLibrary').value,
    proxy: ['http', 'https', 'socks5', 'socks4'].includes(kind) ? composeProxyString()
      : kind === 'localhost' ? `http://127.0.0.1:${Number($('#fLocalPort').value) || 8080}` : '',
    changeIpUrl: $('#fChangeIpUrl').value.trim(),
    ssh: kind === 'ssh' ? {
      host: $('#fSshHost').value.trim(), port: Number($('#fSshPort').value) || 22,
      user: $('#fSshUser').value.trim(), password: $('#fSshPass').value, keyPath: $('#fSshKey').value.trim(),
    } : null,
    dynamicProxy: kind === 'dynamic' ? {
      url: $('#fDynUrl').value.trim(), fetchOnOpen: $('#fDynOnOpen').checked, fetchOnCheckFail: $('#fDynOnFail').checked,
    } : null,
    platformAccounts: account.platform || account.username ? [account] : [],
    extensionIds: $$('.f-ext').filter((c) => c.checked).map((c) => c.value),
    syncPrefs: {
      cookies: $('#syncCookies').checked, bookmarks: $('#syncBookmarks').checked,
      localStorage: $('#syncLocalStorage').checked, indexedDb: $('#syncIndexedDb').checked,
      extensionData: $('#syncExtData').checked, passwords: $('#syncPasswords').checked,
      history: $('#syncHistory').checked,
    },
    preferences: {
      blockImages: $('#prefBlockImages').checked, blockAudio: $('#prefBlockAudio').checked,
      blockVideo: $('#prefBlockVideo').checked, restoreLastSession: $('#prefRestore').checked,
      startupUrls, showBookmarksBar: $('#prefBookmarksBar').checked,
      blockNotifications: $('#prefBlockNotifications').checked,
      blockPasswordSave: $('#prefBlockPasswordSave').checked,
      blockRestorePrompt: $('#prefBlockRestorePrompt').checked,
      keepCookiesValid: $('#prefKeepCookies').checked,
      checkProxyOnOpen: $('#prefCheckProxyOnOpen').checked,
      onlyOpenWithProxy: $('#prefCheckProxyOnOpen').checked,
      randomFingerprintOnOpen: $('#prefRandomFp').checked,
      showProfileInfoPage: $('#prefInfoPage').checked,
      showProxyInAddressBar: $('#prefProxyInBar').checked,
      ipChecker: $('#fIpChecker').value,
      homepage: $('#fHomepage').value.trim(),
      newTabPage: $('#prefNewTab').value,
      searchEngine: $('#prefSearchEngine').value,
      downloadFolder: $('#prefDownloadFolder').value.trim(),
      askDownloadLocation: $('#prefAskDownload').checked,
      bookmarksText: $('#fBookmarksText').value,
      warmupEnabled: $('#prefWarmup').checked,
      warmupUrls: $('#fWarmupUrls').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
      mediaAutoplay: $('#prefMediaAutoplay').checked,
      blockPopups: $('#prefBlockPopups').checked,
      saveHistory: $('#prefSaveHistory').checked,
      savePasswords: $('#prefSavePasswords').checked,
      memorySaver: $('#prefMemorySaver').checked,
      autoLang: $('#prefAutoLang').checked,
      quickProfile: $('#prefQuickProfile').checked,
      cookieAutoRefresh: $('#prefCookieAutoRefresh').checked,
      rotateProxyOnOpen: $('#prefRotateProxy').checked,
      customDns: $('#fCustomDns').value.trim(),
    },
    portScanProtection: $('#fPortScan').checked,
    fingerprint: {
      seed: Number($('#fSeed').value) || 1,
      platform,
      platformVersion: $('#fPlatformVersion').value.trim() || PLATFORM_VERSIONS[platform] || '10.0.0',
      brand: $('#fBrand').value,
      brandVersion: $('#fKernelVersion').value || '150.0.7871.186',
      kernelVersion: $('#fKernelVersion').value,
      userAgentMode: uaMode,
      userAgent: uaMode === 'custom' ? $('#fUaCustom').value.trim() : '',
      hardwareConcurrency: Number($('#fHwc').value) || 8,
      deviceMemory: Number($('#fRam').value) || 8,
      screen, resolutionMode,
      webrtc: radioVal('fp_webrtc') || 'replace',
      timezone: $('#fTimezone').value.trim() || 'Asia/Dhaka',
      timezoneMode: radioVal('fp_timezoneMode') || 'ip',
      language: langCode,
      languageMode: radioVal('fp_languageMode') || 'ip',
      displayLanguage: $('#fDisplayLanguage').value,
      acceptLanguage: `${langCode},${langCode.split('-')[0]},en`,
      geo: geoMode === 'off' ? { mode: 'off', city: '', country: '', countryCode: '' }
        : { mode: geoMode === 'ip' ? 'auto' : 'manual',
            latitude: Number($('#fGeoLat').value) || undefined,
            longitude: Number($('#fGeoLng').value) || undefined,
            city: $('#fGeoCity').value.trim(),
            country: geoCountryName($('#fGeoCountry').value),
            countryCode: $('#fGeoCountry').value },
      geoPermission: $('#fGeoPermission').value,
      geoAccuracy: Number($('#fGeoAccuracy').value) || 1000,
      colorDepth: Number($('#fColorDepth').value) || 24,
      devicePixelRatio: Number($('#fDpr').value) || 1,
      dpr: Number($('#fDpr').value) || 1,
      touchPoints: Number($('#fTouch').value) || 0,
      batteryMode: radioVal('fp_batteryMode') || 'noise',
      batteryLevel: Math.max(0, Math.min(100, Number($('#fBatteryLevel').value) || 87)),
      batteryCharging: $('#fBatteryCharging').checked,
      sensorMode: radioVal('fp_sensors') || 'noise',
      canvasNoise: Math.max(0, Math.min(1, Number($('#fCanvasNoise').value) || 0)),
      audioNoise: Math.max(0, Math.min(1, Number($('#fAudioNoise').value) || 0)),
      webglNoise: Math.max(0, Math.min(1, Number($('#fWebglNoise').value) || 0)),
      clientRectsNoise: Math.max(0, Math.min(1, Number($('#fClientRectsNoise').value) || 0)),
      webglPreset: $('#fWebglPreset').value,
      clientHints: radioVal('fp_clientHints') || 'default',
      generationMode: $('#fGenerationMode').value,
      enablePlugins: $('#fEnablePlugins').checked,
      fontsMasking: $('#fFontsMasking').checked,
      webrtcPublicIp: $('#fWebrtcIp').value.trim(),
      deviceModel: $('#fDeviceModel').value.trim(),
      gpuClass: $('#fGpuClass').value.trim(),
      fonts: radioVal('fp_fonts') || 'noise',
      fontsCustom: $('#fFontsCustom').value.trim(),
      canvas: radioVal('fp_canvas') || 'noise',
      audio: radioVal('fp_audio') || 'noise',
      webglImage: radioVal('fp_webglImage') || 'noise',
      webglMetadata: radioVal('fp_webglMetadata') || 'noise',
      webglVendor: $('#fWebglVendor').value.trim(),
      webglRenderer: $('#fWebglRenderer').value.trim(),
      clientRects: radioVal('fp_clientRects') || 'noise',
      webgpu: radioVal('fp_webgpu') || 'noise',
      mediaDevices: radioVal('fp_mediaDevices') || 'noise',
      mediaDeviceCounts: {
        audioinput: Number($('#fMediaMic').value) || 0,
        videoinput: Number($('#fMediaCam').value) || 0,
        audiooutput: Number($('#fMediaSpk').value) || 0,
      },
      voices: radioVal('fp_voices') || 'noise',
      deviceName: $('#fDeviceName').value.trim(),
      deviceNameMode: radioVal('fp_deviceNameMode') || 'noise',
      macAddress: $('#fMacAddress').value.trim().toUpperCase(),
      macMode: radioVal('fp_macMode') || 'noise',
      doNotTrack: radioVal('fp_doNotTrack') || 'default',
      hardwareAcceleration: radioVal('fp_hardwareAcceleration') || 'default',
      tlsMode: radioVal('fp_tlsMode') || 'default',
      allowScanPorts: $('#fAllowScanPorts').value.trim(),
    },
  };
  return data;
}
function fillFingerprint(fp) {
  fp = fp || {};
  $('#fSeed').value = fp.seed || Math.floor(Math.random() * 2000000000) + 1;
  setRadio('fPlatformRadio', fp.platform || 'windows');
  syncSystemVersionOptions(fp.platform || 'windows', fp.platformVersion);
  $('#fBrand').value = fp.brand === 'Firefox' ? 'Firefox' : 'Chrome'; // old Edge/Brave/Opera profiles fall back to Chrome
  syncKernelVersionOptions($('#fBrand').value, fp.kernelVersion || fp.brandVersion);
  $('#fDeviceModel').value = fp.deviceModel || '';
  $('#fGpuClass').value = fp.gpuClass || '';
  syncDevicePickerFromLabel();
  setRadio('uaMode', fp.userAgentMode === 'custom' || fp.userAgentMode === 'preset' ? 'custom' : 'auto');
  $('#fUaCustom').value = fp.userAgent || '';
  refreshUaField();
  setRadio('fp_timezoneMode', fp.timezoneMode || 'ip');
  if (fp.timezone) $('#fTimezone').value = fp.timezone;
  setRadio('fp_languageMode', fp.languageMode || 'ip');
  if (fp.language) $('#fLanguage').value = fp.language;
  $('#fDisplayLanguage').value = fp.displayLanguage || '';
  const geo = fp.geo || { mode: 'off' };
  setRadio('fp_geoMode', geo.mode === 'auto' ? 'ip' : geo.mode === 'manual' ? 'custom' : geo.mode === 'off' ? 'off' : 'ip');
  $('#fGeoLat').value = geo.latitude != null ? geo.latitude : '';
  $('#fGeoLng').value = geo.longitude != null ? geo.longitude : '';
  $('#fGeoCity').value = geo.city || '';
  $('#fGeoCountry').value = geo.countryCode || '';
  $('#fGeoPermission').value = fp.geoPermission || 'ask';
  $('#fGeoAccuracy').value = fp.geoAccuracy != null ? fp.geoAccuracy : 1000;
  $('#fColorDepth').value = String(fp.colorDepth || 24);
  const dprVal = fp.dpr != null ? fp.dpr : fp.devicePixelRatio;
  ensureOption($('#fDpr'), String(dprVal || 1));
  $('#fDpr').value = String(dprVal || 1);
  $('#fTouch').value = String(fp.touchPoints != null ? fp.touchPoints : (isMobilePlatform(fp.platform) ? 5 : 0));
  setRadio('fp_batteryMode', fp.batteryMode || 'noise');
  $('#fBatteryLevel').value = fp.batteryLevel != null ? fp.batteryLevel : 87;
  $('#fBatteryCharging').checked = !!fp.batteryCharging;
  setRadio('fp_sensors', noiseVal(fp.sensorMode));
  $('#fCanvasNoise').value = fp.canvasNoise != null ? fp.canvasNoise : 0.1;
  $('#fAudioNoise').value = fp.audioNoise != null ? fp.audioNoise : 0.1;
  $('#fWebglNoise').value = fp.webglNoise != null ? fp.webglNoise : 0.5;
  $('#fClientRectsNoise').value = fp.clientRectsNoise != null ? fp.clientRectsNoise : 0.5;
  $('#fWebglPreset').value = fp.webglPreset || '';
  setRadio('fp_clientHints', fp.clientHints || 'default');
  $('#fGenerationMode').value = fp.generationMode || 'standard';
  $('#fEnablePlugins').checked = !!fp.enablePlugins;
  $('#fFontsMasking').checked = fp.fontsMasking !== false;
  setRadio('fp_resolutionMode', fp.resolutionMode || 'predefined');
  syncScreenOptions(fp.platform || 'windows', fp.screen);
  const wh = String(fp.screen || '').match(/^(\d+)x(\d+)$/);
  $('#fScreenW').value = wh ? wh[1] : ''; $('#fScreenH').value = wh ? wh[2] : '';
  setRadio('fp_fonts', fp.fonts === 'custom' ? 'custom' : noiseVal(fp.fonts));
  $('#fFontsCustom').value = fp.fontsCustom || '';
  setRadio('fp_canvas', noiseVal(fp.canvas));
  setRadio('fp_webglImage', noiseVal(fp.webglImage));
  setRadio('fp_webglMetadata', fp.webglMetadata === 'custom' ? 'custom' : noiseVal(fp.webglMetadata));
  $('#fWebglVendor').value = fp.webglVendor || '';
  $('#fWebglRenderer').value = fp.webglRenderer || '';
  setRadio('fp_audio', noiseVal(fp.audio));
  setRadio('fp_mediaDevices', noiseVal(fp.mediaDevices));
  const counts = fp.mediaDeviceCounts || {};
  $('#fMediaMic').value = counts.audioinput != null ? counts.audioinput : 1;
  $('#fMediaCam').value = counts.videoinput != null ? counts.videoinput : 1;
  $('#fMediaSpk').value = counts.audiooutput != null ? counts.audiooutput : 1;
  setRadio('fp_clientRects', noiseVal(fp.clientRects));
  setRadio('fp_voices', noiseVal(fp.voices));
  setRadio('fp_webgpu', noiseVal(fp.webgpu));
  const webrtcMap = { 'proxy-only': 'proxy-only', disabled: 'disabled', default: 'real', real: 'real',
    replace: 'replace', forward: 'forward', adaptive: 'adaptive', 'disabled-udp': 'disabled-udp' };
  setRadio('fp_webrtc', webrtcMap[fp.webrtc] || 'replace');
  $('#fWebrtcIp').value = fp.webrtcPublicIp || '';
  ensureOption($('#fHwc'), String(fp.hardwareConcurrency || 8));
  $('#fHwc').value = String(fp.hardwareConcurrency || 8);
  ensureOption($('#fRam'), String(fp.deviceMemory || 8));
  $('#fRam').value = String(fp.deviceMemory || 8);
  setRadio('fp_deviceNameMode', fp.deviceNameMode === 'custom' ? 'custom' : noiseVal(fp.deviceNameMode));
  $('#fDeviceName').value = fp.deviceName || '';
  setRadio('fp_macMode', fp.macMode === 'custom' ? 'custom' : noiseVal(fp.macMode));
  $('#fMacAddress').value = fp.macAddress || '';
  setRadio('fp_doNotTrack', fp.doNotTrack || 'default');
  setRadio('fp_hardwareAcceleration', fp.hardwareAcceleration || 'default');
  setRadio('fp_tlsMode', fp.tlsMode || 'default');
  $('#fAllowScanPorts').value = fp.allowScanPorts || '';
}
/* ---------- fingerprint consistency (USER CORE PRINCIPLE: every device
 *  as authentic as possible) ----------
 *  Warn-only: contradictions are shown in the Overview panel and NEVER
 *  block saving (like the reference products, which warn rather than refuse).
 *  The core agent ALSO exports checkFingerprintConsistency /
 *  resolveConsistency from src/core/fingerprint.js (structured warnings +
 *  a 25-model DEVICE_PRESETS table, landed while this wizard work was in
 *  progress). The renderer cannot require() core code, and adding an IPC
 *  channel for it is main.js work (core agent's area), so the wizard keeps
 *  this pure mirror (plain strings for the UI) with its model table
 *  aligned to DEVICE_PRESETS. `checkFingerprintConsistency` is pure
 *  (plain object in, warning strings out) so it can be unit-tested and
 *  later swapped for the core export without changing the UI. */
 // __CONSISTENCY_CHECK_START__
const CONSISTENCY_MODELS = {
  // model (lowercase, substring match) -> known CSS-viewport screen + DPR.
  // NOTE: the wizard's screen field is the CSS viewport (what sites see as
  // window.screen), NOT the physical panel: e.g. iPhone 15 is 393x852 CSS
  // points at DPR 3 (= 1179x2556 physical), Pixel 8 is 412x892 at DPR 2.625.
  // Screens/DPR are aligned with the core's DEVICE_PRESETS table in
  // src/core/fingerprint.js so the wizard and core never disagree.
  'pixel 8 pro': { screens: ['412x892'], dpr: 3.5 },
  'pixel 8': { screens: ['412x892'], dpr: 2.625 },
  'pixel 7 pro': { screens: ['412x892'], dpr: 3.5 },
  'pixel 7a': { screens: ['412x892'], dpr: 2.625 },
  'pixel 7': { screens: ['412x892'], dpr: 2.625 },
  'pixel 6 pro': { screens: ['412x892'], dpr: 3.5 },
  'pixel 6': { screens: ['412x892'], dpr: 2.625 },
  'pixel 9 pro': { screens: ['412x892'], dpr: 3.5 },
  'pixel 9': { screens: ['412x892'], dpr: 2.625 },
  'pixel 10 pro': { screens: ['412x892'], dpr: 3.5 },
  'pixel 10': { screens: ['412x892'], dpr: 2.625 },
  'galaxy s24 ultra': { screens: ['412x915'], dpr: 3 },
  'galaxy s24': { screens: ['360x780'], dpr: 3 },
  'galaxy s23 ultra': { screens: ['412x915'], dpr: 3.5 },
  'galaxy s23 fe': { screens: ['360x800'], dpr: 3 },
  'galaxy s23': { screens: ['360x780'], dpr: 3 },
  'galaxy s22 ultra': { screens: ['412x915'], dpr: 3.5 },
  'galaxy s21 ultra': { screens: ['412x915'], dpr: 3.5 },
  'galaxy s20 ultra': { screens: ['412x915'], dpr: 3.5 },
  'galaxy note 20 ultra': { screens: ['412x915'], dpr: 3.5 },
  'galaxy note 10+': { screens: ['412x869'], dpr: 3.5 },
  'oneplus 12': { screens: ['412x919'], dpr: 2.625 },
  'oneplus 11': { screens: ['412x919'], dpr: 2.625 },
  'xiaomi 14': { screens: ['393x851'], dpr: 2.75 },
  'iphone 16 pro': { screens: ['402x874'], dpr: 3 },
  'iphone 16': { screens: ['393x852'], dpr: 3 },
  'iphone 15': { screens: ['393x852', '430x932'], dpr: 3 },
  'iphone 14': { screens: ['390x844', '428x926'], dpr: 3 },
  'iphone 13 mini': { screens: ['360x780'], dpr: 3 },
  'iphone 13': { screens: ['390x844'], dpr: 3 },
  'iphone 12 mini': { screens: ['360x780'], dpr: 3 },
};
function checkFingerprintConsistency(fp = {}) {
  const warnings = [];
  const platform = String(fp.platform || 'windows');
  const mobile = platform === 'iphone' || platform === 'android';
  const ua = String(fp.userAgent || '');
  const version = String(fp.platformVersion || '');
  const screen = String(fp.screen || '');
  const dpr = Number(fp.devicePixelRatio) || 1;
  const touch = Number(fp.touchPoints) || 0;
  const ram = Number(fp.deviceMemory) || 8;
  const webglVendor = String(fp.webglVendor || '');
  const webglRenderer = String(fp.webglRenderer || '');
  const webglPreset = String(fp.webglPreset || '');
  const brand = String(fp.brand || 'Chrome');
  const model = String(fp.deviceModel || '').toLowerCase();

  // 1. User-Agent must name the chosen platform (catches e.g. an Android
  // UA on a Windows platform, or a desktop UA on iPhone).
  if (ua) {
    const expects = {
      windows: ['Windows NT'], macos: ['Macintosh'], linux: ['Linux', 'X11'],
      iphone: ['iPhone'], android: ['Android'],
    }[platform] || [];
    if (expects.length && !expects.some((t) => ua.includes(t))) {
      warnings.push(`User-Agent doesn't match the platform (${PLATFORM_LABELS[platform] || platform}): it says neither ${expects.join(' nor ')} — pick the platform the UA belongs to, or switch UA mode back to Auto.`);
    }
    if (platform === 'windows' && ua.includes('Android')) {
      warnings.push('User-Agent says Android but the platform is Windows — a real Windows device never reports an Android UA.');
    }
    if (mobile && /Windows NT|Macintosh|X11; Linux/.test(ua)) {
      warnings.push(`User-Agent looks like a desktop browser but the platform is ${PLATFORM_LABELS[platform] || platform} — use a mobile UA (Auto mode builds one).`);
    }
    // 2. UA version vs platform version (iPhone iOS / Android release /
    // legacy Windows NT 6.x on a Win10+ profile).
    if (platform === 'iphone') {
      const m = ua.match(/CPU iPhone OS (\d+)_(\d+)/);
      if (m && version && `${m[1]}.${m[2]}` !== version.split('.').slice(0, 2).join('.')) {
        warnings.push(`User-Agent reports iOS ${m[1]}.${m[2]} but System Version is ${version} — set them to the same iOS release.`);
      }
    }
    if (platform === 'android') {
      const m = ua.match(/Android (\d+)/);
      if (m && version && m[1] !== version.split('.')[0]) {
        warnings.push(`User-Agent reports Android ${m[1]} but System Version is ${version} — set them to the same Android release.`);
      }
    }
    if (platform === 'windows' && /Windows NT (6\.[13]|5\.)/.test(ua)) {
      warnings.push('User-Agent reports an old Windows (7/8/XP) but System Version is 10.0.0 — a real Windows 10+ device reports Windows NT 10.0.');
    }
    // 3. UA browser major vs kernel major (Auto mode keeps them equal).
    const uaMajor = (ua.match(/Chrome\/(\d+)/) || [])[1];
    const kernelMajor = String(fp.kernelVersion || '').split('.')[0];
    if (uaMajor && kernelMajor && uaMajor !== kernelMajor) {
      warnings.push(`User-Agent is Chrome ${uaMajor} but the kernel is Chrome ${kernelMajor} — the majors must match, or UA-CH contradicts the UA.`);
    }
    // 4. Edge brand without an Edg token in the UA.
    if (brand === 'Edge' && !/Edg(e|A|iOS)?\//.test(ua)) {
      warnings.push('Browser is Edge but the User-Agent has no Edg token — a real Edge reports Edg/… (Auto mode adds it).');
    }
  }
  // 5. deviceMemory: real Chrome caps it at 8.
  if (ram > 8) {
    warnings.push(`RAM is ${ram} GB but real Chrome never reports deviceMemory above 8 — set 8 or less.`);
  }
  // 6. Touch points on a desktop OS — real desktops report 0.
  if (!mobile && touch > 0) {
    warnings.push(`Touch points = ${touch} on a desktop OS (${PLATFORM_LABELS[platform] || platform}) — real desktops report 0 touch points.`);
  }
  // 7. Desktop GPU on a mobile profile / Apple GPU off Apple hardware.
  const desktopGpu = /Intel|NVIDIA|GeForce|Radeon/.test(webglVendor + ' ' + webglRenderer)
    || ['intel', 'nvidia', 'amd'].includes(webglPreset);
  if (mobile && desktopGpu) {
    warnings.push('WebGL reports a desktop GPU (Intel/NVIDIA/AMD) on a mobile profile — a real phone reports its own mobile GPU (e.g. Apple / Adreno).');
  }
  if (webglPreset === 'apple' && platform !== 'macos' && platform !== 'iphone') {
    warnings.push('WebGL preset is Apple M1/M2 but the platform is not Apple hardware — Apple GPUs only exist on macOS / iOS.');
  }
  // 8. Screen size must fit the platform family.
  if (mobile && /^(1920x1080|1366x768|2560x1440|3840x2160|1536x864)$/.test(screen)) {
    warnings.push(`Screen ${screen} is a desktop size but the platform is mobile — pick a phone-sized resolution (e.g. 390x844).`);
  }
  if (!mobile && /^(390x844|393x852|412x915|360x800|375x812)$/.test(screen)) {
    warnings.push(`Screen ${screen} is a phone size but the platform is desktop — pick a desktop resolution (e.g. 1920x1080).`);
  }
  // 9. Device pixel ratio: phones are ~2–3.5, desktops rarely above 2.
  if (mobile && dpr < 1.5) {
    warnings.push(`Pixel ratio ${dpr} is too low for a phone (real phones are ~2–3) — set DPR 2 or higher for mobile.`);
  }
  if (!mobile && dpr > 2) {
    warnings.push(`Pixel ratio ${dpr} is rare on desktop (most desktops are 1–2) — set DPR 1 or 2 unless this is a Retina/4K display.`);
  }
  // 10. Named device model vs screen/DPR (Kameleo-style model check).
  if (model) {
    const known = Object.entries(CONSISTENCY_MODELS).find(([name]) => model.includes(name));
    if (known) {
      const [, spec] = known;
      if (screen && !spec.screens.includes(screen)) {
        warnings.push(`Device model "${fp.deviceModel}" ships with ${spec.screens.join(' or ')} but the screen is ${screen} — use the model's real resolution.`);
      }
      if (Math.abs(dpr - spec.dpr) >= 0.75) {
        warnings.push(`Device model "${fp.deviceModel}" has DPR ~${spec.dpr} but DPR is ${dpr} — set it to the model's real pixel ratio.`);
      }
    }
  }
  return warnings;
}
 // __CONSISTENCY_CHECK_END__
/** Read the wizard's current values into the shape checkFingerprintConsistency expects. */
function wizardFingerprintForCheck() {
  const platform = radioVal('fPlatformRadio') || 'windows';
  const uaMode = radioVal('uaMode') || 'auto';
  let screen = $('#fScreen').value || '';
  const resMode = radioVal('fp_resolutionMode') || 'predefined';
  if (resMode === 'custom' && $('#fScreenW').value && $('#fScreenH').value) {
    screen = `${Number($('#fScreenW').value)}x${Number($('#fScreenH').value)}`;
  }
  return {
    platform,
    platformVersion: $('#fPlatformVersion').value.trim(),
    brand: $('#fBrand').value,
    kernelVersion: $('#fKernelVersion').value,
    userAgent: uaMode === 'custom' ? $('#fUaCustom').value.trim()
      : buildUa(platform, $('#fBrand').value, $('#fKernelVersion').value),
    screen, deviceMemory: Number($('#fRam').value) || 8,
    devicePixelRatio: Number($('#fDpr').value) || 1,
    touchPoints: Number($('#fTouch').value) || 0,
    webglVendor: $('#fWebglVendor').value.trim(),
    webglRenderer: $('#fWebglRenderer').value.trim(),
    webglPreset: $('#fWebglPreset').value,
    deviceModel: $('#fDeviceModel').value.trim(),
  };
}
/* ---------- mode radios drive the custom fields ----------
 * Timezone / Language / Geolocation custom inputs are editable ONLY when
 * their mode is Custom (Based on IP and Real/Block keep them disabled, so
 * a profile can never claim custom values it doesn't use). */
function syncModeFields() {
  const tz = document.getElementById('fTimezone');
  if (tz) tz.disabled = radioVal('fp_timezoneMode') !== 'custom';
  const lg = document.getElementById('fLanguage');
  if (lg) lg.disabled = radioVal('fp_languageMode') !== 'custom';
  const geoCustom = radioVal('fp_geoMode') === 'custom';
  for (const id of ['fGeoLat', 'fGeoLng', 'fGeoCity', 'fGeoCountry', 'fGeoAccuracy']) {
    const el = document.getElementById(id);
    if (el) el.disabled = !geoCustom;
  }
  const map = document.getElementById('geoMap');
  if (map) map.classList.toggle('map-disabled', !geoCustom);
  const off = document.getElementById('fTimezoneOffset');
  if (off) off.textContent = tz && tz.value ? tzOffsetLabel(tz.value) : '';
  drawGeoMap();
}
if (typeof window !== 'undefined') window.antidetectConsistency = checkFingerprintConsistency;

function updateOverview() {
  const ov = $('#ovList');
  if (!ov || $('#profileModal').hidden) return;
  const kind = radioVal('proxyKind') || 'direct';
  const platform = radioVal('fPlatformRadio') || 'windows';
  const tzMode = radioVal('fp_timezoneMode') || 'ip';
  const langMode = radioVal('fp_languageMode') || 'ip';
  const geoMode = radioVal('fp_geoMode') || 'ip';
  const resMode = radioVal('fp_resolutionMode') || 'predefined';
  const screen = resMode === 'custom' && $('#fScreenW').value
    ? `${$('#fScreenW').value}×${$('#fScreenH').value}`
    : resMode === 'random' ? 'Random' : ($('#fScreen').value || '').replace('x', '×');
  let proxyText = 'No proxy (direct)';
  if (['http', 'https', 'socks5', 'socks4'].includes(kind)) {
    proxyText = composeProxyString()
      ? `${kind.toUpperCase()} ${$('#fProxyHost').value.trim()}:${$('#fProxyPort').value.trim()}`
      : `${kind.toUpperCase()} — not filled in`;
  } else if (kind === 'ssh') proxyText = `SSH ${$('#fSshUser').value || ''}@${$('#fSshHost').value || '—'}`;
  else if (kind === 'tor') proxyText = 'TOR network (127.0.0.1:9050)';
  else if (kind === 'localhost') proxyText = `Localhost proxy :${$('#fLocalPort').value || '—'}`;
  else if (kind === 'dynamic') proxyText = 'Dynamic extraction URL';
  let exitText = '<span class="muted">Not checked yet</span>';
  if (lastProxyCheck && lastProxyCheck.checking) exitText = 'Checking…';
  else if (lastProxyCheck && lastProxyCheck.ok) {
    exitText = `<span class="ok">✓ ${esc(lastProxyCheck.ip)}</span> ${esc([lastProxyCheck.city, lastProxyCheck.region, lastProxyCheck.country].filter(Boolean).join(', '))}`;
  } else if (lastProxyCheck && !lastProxyCheck.ok) exitText = `<span class="err">✕ ${esc(lastProxyCheck.message)}</span>`;
  const modeLabel = (mode, value) => mode === 'ip' ? `Based on IP${value ? ' (' + value + ')' : ''}` : mode === 'real' ? 'Real' : value;
  const items = [
    ['Profile', $('#fName').value.trim() || 'New Profile'],
    ['Status', `${$('#fStatus').selectedOptions[0] ? $('#fStatus').selectedOptions[0].text : $('#fStatus').value}${$('#fColorLabel').value ? ' · ' + $('#fColorLabel').value + ' label' : ''}${$('#fProfileType').value !== 'general' ? ' · ' + $('#fProfileType').value : ''}`],
    ['Homepage', $('#fHomepage').value.trim() || $('#fStartup').value.trim() || '—'],
    ['OS / Platform', `${PLATFORM_LABELS[platform] || platform} ${$('#fPlatformVersion').value || ''}`],
    ['Device Model', wizardDevice ? deviceLabel(wizardDevice) : ($('#fDeviceModel').value.trim() || '—')],
    ['Browser / Kernel', `${$('#fBrand').value} ${$('#fKernelVersion').value || ''}`],
    ['User-Agent', $('#fUaCustom').value || buildUa(platform, $('#fBrand').value, $('#fKernelVersion').value), 'mono'],
    ['Proxy', proxyText],
    ['Exit IP', exitText, 'html'],
    ['Timezone', tzMode === 'custom' ? tzOffsetLabel($('#fTimezone').value.trim() || 'Asia/Dhaka') : modeLabel(tzMode, $('#fTimezone').value)],
    ['Language', modeLabel(langMode, $('#fLanguage').value)],
    ['Geolocation', geoMode === 'ip' ? 'Based on IP' : geoMode === 'off' ? 'Blocked' : (() => {
      const city = $('#fGeoCity').value.trim();
      const country = geoCountryName($('#fGeoCountry').value);
      const place = [city, country].filter(Boolean).join(', ');
      const coords = `${$('#fGeoLat').value}, ${$('#fGeoLng').value}`;
      return place ? `${place} (${coords})` : coords;
    })()],
    ['Resolution', screen],
    ...(isMobilePlatform(platform)
      ? [['Touch / Viewport', `Touch enabled (5 points) · viewport ${screen}`]]
      : []),
    ['WebRTC', (radioVal('fp_webrtc') || 'replace').replace('-', ' ') + ($('#fWebrtcIp').value.trim() ? ' → ' + $('#fWebrtcIp').value.trim() : '')],
    ['Canvas / WebGL / Audio', `${radioVal('fp_canvas') || 'noise'} / ${radioVal('fp_webglImage') || 'noise'} / ${radioVal('fp_audio') || 'noise'}`],
    ['Display', `${$('#fColorDepth').value || 24}-bit · DPR ${$('#fDpr').value || 1} · touch ${$('#fTouch').value || 0}`],
    ['Battery / Sensors', `${radioVal('fp_batteryMode') || 'noise'} ${$('#fBatteryLevel').value || 87}%${$('#fBatteryCharging').checked ? ' ⚡' : ''} · sensors ${radioVal('fp_sensors') || 'noise'}`],
    ['Search Engine / DNS', `${$('#prefSearchEngine').value || 'Google'}${$('#fCustomDns').value.trim() ? ' · DNS ' + $('#fCustomDns').value.trim() : ''}`],
    ['CPU / RAM', `${$('#fHwc').value || 8} cores / ${$('#fRam').value || 8} GB`],
    ['Device / MAC', `${$('#fDeviceName').value.trim() || radioVal('fp_deviceNameMode') || 'noise'} / ${$('#fMacAddress').value.trim() || radioVal('fp_macMode') || 'noise'}`],
  ];
  ov.innerHTML = items.map(([k, v, cls]) =>
    `<div class="ov-item"><div class="ov-k">${k}</div><div class="ov-v ${cls === 'mono' ? 'mono' : ''}">${cls === 'html' ? v : esc(v)}</div></div>`).join('');
  syncModeFields(); // mode radios enable/disable custom fields + redraw map
  // Fingerprint consistency indicator — warn-only, never blocks saving.
  const consistencyEl = $('#ovConsistency');
  if (consistencyEl) {
    let warnings = [];
    try { warnings = checkFingerprintConsistency(wizardFingerprintForCheck()); } catch { warnings = []; }
    if (!warnings.length) {
      consistencyEl.className = 'ov-consistency ok';
      consistencyEl.textContent = '✓ Consistent — this looks like a real device.';
    } else {
      consistencyEl.className = 'ov-consistency warn';
      consistencyEl.innerHTML = `<span class="ov-c-title">⚠ ${warnings.length} consistency warning${warnings.length > 1 ? 's' : ''} — this device looks made-up:</span>` +
        `<ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` +
        `<span class="ov-c-note">Warnings only — saving still works. Fix them to look like a real device.</span>`;
    }
  }
  $('#ovSeed').textContent = $('#fSeed').value || '—';
}
$('#profileModal').addEventListener('input', updateOverview);
$('#profileModal').addEventListener('change', (e) => {
  if (e.target.name === 'fPlatformRadio') {
    syncSystemVersionOptions(e.target.value);
    const current = $('#fScreen').value;
    const keep = screensFor(e.target.value).includes(current) ? current : '';
    syncScreenOptions(e.target.value, keep);
    refreshUaField();
    if (wizardDevice && wizardDevice.os !== e.target.value) applyDevice(null);
    else renderDeviceList();
  }
  if (e.target.id === 'fPlatformVersion' && radioVal('uaMode') === 'auto') refreshUaField();
  if (e.target.id === 'fBrand') { syncKernelVersionOptions(e.target.value); refreshUaField(); }
  else if (e.target.id === 'fKernelVersion' || e.target.name === 'uaMode') refreshUaField();
  updateOverview();
});

async function openEditor(profile) {
  editingId = profile ? profile.id : null;
  const fp = (profile && profile.fingerprint) || { geo: { mode: 'auto' } };
  const pref = (profile && profile.preferences) || {};
  $('#profileModalTitle').textContent = profile ? `${t('edit')} Profile — #${profile.number} ${profile.name}` : 'Create Profile';
  $('#fName').value = profile ? profile.name : '';
  $('#fGroup').value = profile ? profile.group : '';
  $('#fTags').value = profile ? (profile.tags || []).join(', ') : '';
  $('#fStartup').value = profile ? profile.startupUrl || '' : '';
  $('#fNotes').value = profile ? profile.notes || '' : '';
  $('#fStatus').value = profile ? profile.status || 'active' : 'active';
  $('#fColorLabel').value = profile ? profile.colorLabel || '' : '';
  $('#fProfileType').value = profile ? profile.profileType || 'general' : 'general';
  $('#fHomepage').value = pref.homepage || '';
  const account = (profile && profile.platformAccounts && profile.platformAccounts[0]) || {};
  $('#fPlatformAccount').value = account.platform || '';
  $('#fAccountUser').value = account.username || '';
  $('#fAccountPass').value = account.password || '';
  $('#fAccount2fa').value = account.twoFactorKey || '';
  $('#fCookieText').value = '';
  $('#fCookieMerge').checked = true;
  // proxy
  const ptype = profile ? (profile.proxyType || (profile.proxy ? 'proxy' : 'direct')) : 'http';
  const parsed = parseProxyString(profile ? profile.proxy : '');
  setRadio('proxyKind', ptype === 'proxy' ? (parsed && parsed.scheme) || 'http'
    : ptype === 'direct' && !profile ? 'http' : ptype);
  $('#fProxy').value = profile ? profile.proxy || '' : '';
  $('#fProxyHost').value = ''; $('#fProxyPort').value = ''; $('#fProxyUser').value = ''; $('#fProxyPass').value = '';
  if (parsed && (ptype === 'proxy' || ptype === 'socks4')) fillProxyFields(parsed);
  if (profile && profile.proxyType === 'localhost' && parsed) $('#fLocalPort').value = parsed.port || '';
  else if (!profile) $('#fLocalPort').value = '';
  $('#fProxyLibrary').innerHTML = '<option value="">— Custom (fill in below) —</option>' +
    (state.proxies || []).map((px) => `<option value="${px.id}" ${profile && profile.proxyId === px.id ? 'selected' : ''}>${esc(px.name)} — ${esc(px.proxy.replace(/(:\/\/[^:@/]+:)[^@/]+@/, '$1••••@'))}</option>`).join('');
  $('#fChangeIpUrl').value = profile ? profile.changeIpUrl || '' : '';
  $('#fIpChecker').value = pref.ipChecker || 'auto';
  $('#fProxyNotes').value = profile ? profile.proxyNotes || '' : '';
  $('#fCustomDns').value = pref.customDns || '';
  $('#prefRotateProxy').checked = !!pref.rotateProxyOnOpen;
  const ssh = (profile && profile.ssh) || {};
  $('#fSshHost').value = ssh.host || ''; $('#fSshPort').value = ssh.port || 22;
  $('#fSshUser').value = ssh.user || ''; $('#fSshPass').value = ssh.password || ''; $('#fSshKey').value = ssh.keyPath || '';
  const dyn = (profile && profile.dynamicProxy) || {};
  $('#fDynUrl').value = dyn.url || '';
  $('#fDynOnOpen').checked = dyn.fetchOnOpen !== false;
  $('#fDynOnFail').checked = !!dyn.fetchOnCheckFail;
  lastProxyCheck = null; renderProxyResult();
  // fingerprint + advanced
  fillFingerprint(fp);
  $('#fPortScan').checked = !!(profile && profile.portScanProtection);
  const sync = (profile && profile.syncPrefs) || {};
  $('#syncCookies').checked = sync.cookies !== false;
  $('#syncBookmarks').checked = sync.bookmarks !== false;
  $('#syncLocalStorage').checked = sync.localStorage !== false;
  $('#syncIndexedDb').checked = sync.indexedDb !== false;
  $('#syncExtData').checked = !!sync.extensionData;
  $('#syncPasswords').checked = !!sync.passwords;
  $('#syncHistory').checked = !!sync.history;
  $('#fStartupUrls').value = (pref.startupUrls || []).join('\n');
  $('#prefRestore').checked = !!pref.restoreLastSession;
  $('#prefBlockImages').checked = !!pref.blockImages;
  $('#prefBlockAudio').checked = !!pref.blockAudio;
  $('#prefBlockVideo').checked = !!pref.blockVideo;
  $('#prefBookmarksBar').checked = pref.showBookmarksBar !== false;
  $('#prefBlockNotifications').checked = !!pref.blockNotifications;
  $('#prefBlockPasswordSave').checked = !!pref.blockPasswordSave;
  $('#prefBlockRestorePrompt').checked = !!pref.blockRestorePrompt;
  $('#prefKeepCookies').checked = !!pref.keepCookiesValid;
  $('#prefInfoPage').checked = pref.showProfileInfoPage !== false;
  $('#prefProxyInBar').checked = !!pref.showProxyInAddressBar;
  $('#prefRandomFp').checked = !!pref.randomFingerprintOnOpen;
  $('#prefCheckProxyOnOpen').checked = pref.checkProxyOnOpen !== false;
  $('#prefSearchEngine').value = pref.searchEngine || 'Google';
  $('#prefNewTab').value = pref.newTabPage || 'homepage';
  $('#prefDownloadFolder').value = pref.downloadFolder || '';
  $('#prefAskDownload').checked = !!pref.askDownloadLocation;
  $('#prefMediaAutoplay').checked = pref.mediaAutoplay !== false;
  $('#prefBlockPopups').checked = !!pref.blockPopups;
  $('#prefSaveHistory').checked = pref.saveHistory !== false;
  $('#prefSavePasswords').checked = !!pref.savePasswords;
  $('#prefMemorySaver').checked = !!pref.memorySaver;
  $('#prefAutoLang').checked = pref.autoLang !== false;
  $('#prefQuickProfile').checked = !!pref.quickProfile;
  $('#prefCookieAutoRefresh').checked = !!pref.cookieAutoRefresh;
  $('#fBookmarksText').value = pref.bookmarksText || '';
  $('#prefWarmup').checked = !!pref.warmupEnabled;
  $('#fWarmupUrls').value = (pref.warmupUrls || []).join('\n');
  $('#fExtensions').innerHTML = (state.extensions || []).length
    ? state.extensions.map((e) => `<label class="check-row"><input type="checkbox" class="f-ext" value="${e.id}" ${profile && (profile.extensionIds || []).includes(e.id) ? 'checked' : ''}> 🧩 ${esc(e.name)} <span class="muted">v${esc(e.version || '')}</span></label>`).join('')
    : '<span class="muted">No extensions installed (Extensions view).</span>';
  $('#cookieCount').textContent = profile ? await api('cookies:count', profile.id).catch(() => 0) : 0;
  $('#wizardFootNote').textContent = profile ? `Editing profile #${profile.number}` : 'New profile — unlimited, no daily limits';
  switchWizardTab('basic');
  syncProxyKindFields();
  openModal('profile');
  updateOverview();
}
$('#btnNew').addEventListener('click', () => openEditor(null));
$('#btnCreateGroupInline').addEventListener('click', () => guard(async () => {
  const name = $('#fGroup').value.trim();
  if (!name) { toast('Type a group name first', 'error'); return; }
  await api('group:add', name);
  await refresh();
  $('#fGroup').value = name;
  toast(`Group "${name}" created`, 'ok');
}));
$('#btnBulk').addEventListener('click', () => openModal('bulk'));
$('#btnBulkImport').addEventListener('click', () => openModal('bulkImport'));
$('#btnBulkEdit').addEventListener('click', () => {
  if (!selected.size) { toast('Select profiles first', 'error'); return; }
  $('#bulkEditInfo').textContent = `${selected.size} selected profiles — empty fields stay unchanged.`;
  openModal('bulkEdit');
});
$('#btnRegenSeed').addEventListener('click', () => {
  $('#fSeed').value = Math.floor(Math.random() * 2000000000) + 1;
  updateOverview();
});
async function newFingerprint() {
  const fp = await api('fingerprint:random', {
    platform: radioVal('fPlatformRadio') || 'windows',
    kernelVersion: $('#fKernelVersion').value,
  });
  // Keep the user's platform/kernel choices; regenerate everything else.
  fillFingerprint({ ...fp, platform: radioVal('fPlatformRadio') || fp.platform,
    kernelVersion: $('#fKernelVersion').value || fp.kernelVersion,
    seed: Math.floor(Math.random() * 2000000000) + 1,
    deviceName: randomDeviceName(), macAddress: randomMac() });
  if (!$('#fDeviceName').value) $('#fDeviceName').value = randomDeviceName();
  if (!$('#fMacAddress').value) $('#fMacAddress').value = randomMac();
  updateOverview();
  toast('New fingerprint generated', 'ok');
}
$('#btnRandomFp').addEventListener('click', () => guard(newFingerprint));
$('#btnRandomFpTop').addEventListener('click', () => guard(newFingerprint));

async function saveWizard(openAfter) {
  const data = collectWizard();
  const mac = data.fingerprint.macAddress;
  if (mac && !MAC_RE.test(mac)) {
    switchWizardTab('fingerprint');
    toast('MAC address format is invalid — use E4-02-9B-3B-E9-27', 'error');
    return;
  }
  if (data.fingerprint.timezoneMode === 'custom' && !allTimezones().includes(data.fingerprint.timezone)) {
    switchWizardTab('fingerprint');
    toast(`"${data.fingerprint.timezone}" is not a valid IANA timezone — pick one from the list`, 'error');
    return;
  }
  const lat = data.fingerprint.geo && data.fingerprint.geo.latitude;
  const lng = data.fingerprint.geo && data.fingerprint.geo.longitude;
  if (data.fingerprint.geo && data.fingerprint.geo.mode === 'manual'
      && ((lat != null && (lat < -90 || lat > 90)) || (lng != null && (lng < -180 || lng > 180)))) {
    switchWizardTab('fingerprint');
    toast('Latitude must be -90…90 and longitude -180…180', 'error');
    return;
  }
  if ((data.proxyType === 'proxy' || data.proxyType === 'socks4') && !data.proxy) {
    switchWizardTab('proxy');
    toast('Proxy host is empty — fill in the proxy or choose No Proxy', 'error');
    return;
  }
  let saved;
  if (editingId) saved = await api('profile:update', editingId, data);
  else saved = await api('profile:create', data);
  const savedId = (saved && saved.id) || editingId;
  const cookieText = $('#fCookieText').value.trim();
  if (cookieText && savedId) {
    try {
      let toImport = cookieText;
      if ($('#fCookieMerge').checked) {
        // Merge JSON cookies with the stored ones (new wins per name+domain).
        try {
          const incoming = JSON.parse(cookieText);
          const existing = await api('cookies:list', savedId).catch(() => null);
          if (Array.isArray(incoming) && existing && Array.isArray(existing.cookies)) {
            const key = (c) => `${c.domain || ''}|${c.path || '/'}|${c.name}`;
            const merged = new Map(existing.cookies.map((c) => [key(c), c]));
            for (const c of incoming) merged.set(key(c), c);
            toImport = JSON.stringify([...merged.values()]);
          }
        } catch { /* Netscape / Name=Value: core parser handles it */ }
      }
      const res = await api('cookies:import', savedId, toImport);
      toast(`Imported ${res.count} cookies — injected on next launch`, 'ok');
    } catch (e) { toast('Cookie import failed: ' + e.message, 'error'); }
  }
  closeModal(); await refresh();
  toast('Profile saved', 'ok');
  if (openAfter && savedId) await launchWithProxyGuard(savedId);
}
$('#btnSaveProfile').addEventListener('click', () => guard(() => saveWizard(false)));
$('#btnSaveOpen').addEventListener('click', () => guard(() => saveWizard(true)));

$('#btnDoBulk').addEventListener('click', () => guard(async () => {
  const deviceId = $('#bDeviceModel').value;
  const device = deviceId ? DEVICES.find((d) => d.id === deviceId) : null;
  const res = await api('profile:bulkCreate', {
    prefix: $('#bPrefix').value.trim() || 'Profile',
    count: Number($('#bCount').value) || 1,
    startAt: Number($('#bStart').value) || 1,
    group: $('#bGroup').value.trim(),
    proxy: $('#bProxy').value.trim(),
    proxies: ($('#bProxyList') ? $('#bProxyList').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : []),
    fingerprint: device ? deviceFingerprint(device) : {},
  });
  closeModal(); await refresh();
  toast(`Created ${res.count} profiles instantly (folders created on first open)`, 'ok');
}));
$('#bulkImportFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (file) $('#bulkImportText').value = await file.text();
});
$('#btnDoBulkImport').addEventListener('click', () => guard(async () => {
  const res = await api('profile:bulkImport', $('#bulkImportText').value);
  $('#bulkImportResult').className = 'result-line ' + (res.errors && res.errors.length ? 'err' : 'ok');
  $('#bulkImportResult').textContent = `Imported ${res.count} profiles` +
    (res.errors && res.errors.length ? ` · ${res.errors.length} errors: ` + res.errors.slice(0, 3).map((e) => `line ${e.line}: ${e.error}`).join('; ') : '');
  await refresh();
  if (!res.errors || !res.errors.length) closeModal();
}));
$('#btnDoBulkEdit').addEventListener('click', () => guard(async () => {
  const clear = [];
  if ($('#beClearProxy').checked) clear.push('proxy');
  if ($('#beClearGroup').checked) clear.push('group');
  if ($('#beClearTags').checked) clear.push('tags');
  const res = await api('profile:bulkEdit', [...selected], {
    proxy: $('#beProxy').value.trim(),
    group: $('#beGroup').value.trim(),
    tags: $('#beTags').value.split(',').map((tg) => tg.trim()).filter(Boolean),
  }, { clear, tagsMode: $('#beTagsMode').value });
  closeModal(); await refresh();
  toast(`Bulk-edited ${res.count} profiles`, 'ok');
}));
function withScheme(value, scheme) {
  const v = (value || '').trim();
  if (!v || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(v)) return v;
  return `${scheme}://${v}`;
}
async function runProxyCheck(proxyStr, resultEl, inputEl, schemeEl) {
  resultEl.className = 'result-line'; resultEl.textContent = 'Checking proxy… (may take a few seconds)';
  try {
    const r = await api('proxy:check', proxyStr);
    resultEl.className = 'result-line ok';
    const place = [r.city, r.region, r.country].filter(Boolean).join(', ');
    resultEl.textContent = `✓ Exit IP ${r.ip}${place ? ' · ' + place : ''}${r.countryCode ? ' (' + r.countryCode + ')' : ''}${r.isp ? ' · ' + r.isp : ''} · ${r.latencyMs}ms` +
      (r.detectedScheme ? ` · detected type: ${r.detectedScheme.toUpperCase()} (updated)` : '');
    if (inputEl && r.normalizedProxy) inputEl.value = r.normalizedProxy;
    if (schemeEl && r.scheme) schemeEl.value = r.scheme;
    return r;
  } catch (e) {
    resultEl.className = 'result-line err';
    resultEl.textContent = '✕ ' + e.message;
    throw e;
  }
}
$('#btnProxyTest').addEventListener('click', () => runProxyCheck(withScheme($('#proxyTestInput').value, $('#proxyScheme').value), $('#proxyTestResult'), $('#proxyTestInput'), $('#proxyScheme')).catch(() => {}));
$('#cookieImport').addEventListener('change', (e) => guard(async () => {
  const file = e.target.files[0];
  if (!file) return;
  if (!editingId) { toast('Save the profile first, then import cookies', 'error'); return; }
  const res = await api('cookies:import', editingId, await file.text());
  $('#cookieCount').textContent = res.count;
  toast(`Imported ${res.count} cookies — injected on next launch`, 'ok');
}));
$('#btnCookieExport').addEventListener('click', () => guard(async () => {
  if (!editingId) { toast('Save the profile first', 'error'); return; }
  const res = await api('cookies:export', editingId);
  download(`cookies-${editingId.slice(0, 8)}.json`, JSON.stringify(res.cookies, null, 2));
  toast(`Exported ${res.cookies.length} cookies (${res.source})`, 'ok');
}));

/* ---------- cookie editor ---------- */
async function openCookieEditor(profile) {
  if (!editingId) { toast('Save the profile first', 'error'); return; }
  $('#cookieEditorInfo').textContent = `Cookies for ${profile ? profile.name : 'profile'} (injected on launch; live-edited when running).`;
  await refreshCookieRows();
  openModal('cookie');
}
async function refreshCookieRows() {
  const res = await api('cookies:list', editingId);
  $('#cookieRows').innerHTML = res.cookies.length ? res.cookies.map((c) => {
    const key = `${c.domain}|${c.path || '/'}|${c.name}`;
    return `<tr><td class="mono">${esc(c.name)}</td><td class="mono">${esc(String(c.value).slice(0, 32))}</td>
      <td>${esc(c.domain)}</td><td>${esc(c.path || '/')}</td>
      <td>${c.expires ? new Date(c.expires * 1000).toLocaleDateString() : 'session'}</td>
      <td><button class="icon-btn danger" data-cookie-delete="${esc(key)}" ${canDo('cookieEdit') ? '' : 'disabled'}>🗑</button></td></tr>`;
  }).join('') : '<tr><td colspan="6" class="muted">No cookies stored.</td></tr>';
  $('#cookieCount').textContent = res.cookies.length;
}
$('#btnCookieEditor').addEventListener('click', () => guard(async () => {
  const profile = state.profiles.find((p) => p.id === editingId);
  await openCookieEditor(profile);
}));
$('#btnAddCookie').addEventListener('click', () => guard(async () => {
  await api('cookies:upsert', editingId, {
    name: $('#ckName').value.trim(), value: $('#ckValue').value,
    domain: $('#ckDomain').value.trim(), path: $('#ckPath').value.trim() || '/',
    secure: $('#ckSecure').checked, httpOnly: $('#ckHttpOnly').checked,
  });
  await refreshCookieRows();
  toast('Cookie saved', 'ok');
}));

/* ---------- delegated list actions ---------- */
document.body.addEventListener('click', (e) => {
  const rename = e.target.closest('[data-group-rename]');
  const gdel = e.target.closest('[data-group-delete]');
  const pcheck = e.target.closest('[data-proxy-check]');
  const passign = e.target.closest('[data-proxy-assign]');
  const pdel = e.target.closest('[data-proxy-delete]');
  const restore = e.target.closest('[data-recycle-restore]');
  const purge = e.target.closest('[data-recycle-purge]');
  const extDel = e.target.closest('[data-ext-delete]');
  const cookieDel = e.target.closest('[data-cookie-delete]');
  const memberDel = e.target.closest('[data-member-delete]');
  guard(async () => {
    if (rename) {
      const name = await confirmDialog('Rename this group:', { title: 'Rename Group', okText: 'Rename', input: rename.dataset.groupRename });
      if (name) { await api('group:rename', rename.dataset.groupRename, name.trim()); await refresh(); }
    }
    if (gdel && (await confirmDialog(`Delete group "${gdel.dataset.groupDelete}"? Profiles keep their data, just ungrouped.`, { title: 'Delete Group', okText: 'Delete' }))) {
      await api('group:delete', gdel.dataset.groupDelete); await refresh();
    }
    if (pcheck) {
      const out = pcheck.parentElement.querySelector('[data-proxy-result]');
      out.className = 'proxy-result muted'; out.textContent = 'Checking…';
      pcheck.disabled = true;
      try {
        const r = await api('proxy:check', pcheck.dataset.proxyCheck);
        out.className = 'proxy-result ok';
        out.textContent = `✓ ${r.ip}${r.city ? ' · ' + r.city : ''}${r.country ? ', ' + r.country : ''} · ${r.latencyMs}ms`;
        // Update this row's country chip in place (no re-render, so the
        // result text stays visible).
        const chip = pcheck.closest('td') && pcheck.closest('td').querySelector('.proxy-country-chip');
        if (chip && r.countryCode) chip.textContent = `${r.countryCode}${r.country ? ' · ' + r.country : ''}`;
      } catch (err) {
        out.className = 'proxy-result err';
        out.textContent = '✕ ' + err.message;
      } finally { pcheck.disabled = false; }
    }
    if (passign) {
      if (!selected.size) { toast('Select profiles in Profile List first', 'error'); return; }
      const r = await api('proxies:assign', passign.dataset.proxyAssign, [...selected]);
      toast(`Proxy assigned to ${r.count} profiles`, 'ok'); await refresh();
    }
    if (pdel && (await confirmDialog('Delete this proxy from the library?', { title: 'Delete Proxy', okText: 'Delete' }))) { await api('proxies:delete', pdel.dataset.proxyDelete); await refresh(); }
    if (restore) { await api('profile:restore', restore.dataset.recycleRestore); toast('Profile restored', 'ok'); await refresh(); }
    if (purge && (await confirmDialog('Delete this profile forever? This cannot be undone.', { title: 'Delete Forever', okText: 'Delete' }))) {
      await api('profile:permanentDelete', purge.dataset.recyclePurge); toast('Profile deleted forever', 'ok'); await refresh();
    }
    if (extDel && (await confirmDialog('Remove this extension?', { title: 'Remove Extension', okText: 'Remove' }))) { await api('extensions:delete', extDel.dataset.extDelete); await refresh(); }
    if (cookieDel) { await api('cookies:delete', editingId, cookieDel.dataset.cookieDelete); await refreshCookieRows(); }
    if (memberDel && (await confirmDialog('Remove this team member?', { title: 'Remove Member', okText: 'Remove' }))) { await api('team:removeMember', memberDel.dataset.memberDelete); refreshMembers(); }
  });
});
document.body.addEventListener('change', (e) => {
  const extGroup = e.target.closest('[data-ext-group]');
  const permBox = e.target.closest('[data-member-perm]');
  guard(async () => {
    if (extGroup && extGroup.value) {
      const group = extGroup.value;
      const current = new Set((state.groupExtensions && state.groupExtensions[group]) || []);
      current.add(extGroup.dataset.extGroup);
      await api('group:setExtensions', group, [...current]);
      toast(`Extension assigned to group ${group}`, 'ok');
      await refresh();
    }
    if (permBox) {
      const memberId = permBox.dataset.memberPerm;
      const boxes = $$(`[data-member-perm="${memberId}"]`).filter((b) => b.checked).map((b) => b.value);
      await api('team:updateMember', memberId, { permissions: boxes });
      toast('Permissions updated', 'ok');
    }
  });
});
$('#btnAddGroup').addEventListener('click', () => guard(async () => {
  await api('group:add', $('#newGroupName').value.trim());
  $('#newGroupName').value = ''; await refresh();
}));

/* ---------- proxies view ---------- */
$('#btnProxyAdd').addEventListener('click', () => guard(async () => {
  await api('proxies:add', {
    name: $('#proxyName').value.trim() || $('#proxyTestInput').value.trim(),
    proxy: withScheme($('#proxyTestInput').value, $('#proxyScheme').value),
    tags: $('#proxyTags').value.split(',').map((tg) => tg.trim()).filter(Boolean),
  });
  toast('Proxy added to library', 'ok'); await refresh();
}));
$('#btnProxyBulkImport').addEventListener('click', () => guard(async () => {
  const res = await api('proxies:bulkImport', $('#proxyBulkText').value);
  $('#proxyBulkResult').className = 'result-line ' + (res.errors.length ? 'err' : 'ok');
  $('#proxyBulkResult').textContent = `Imported ${res.count} proxies` +
    (res.errors.length ? ` · ${res.errors.length} errors: ` + res.errors.slice(0, 3).map((e) => `line ${e.line}: ${e.error}`).join('; ') : '');
  await refresh();
}));
$('#btnProxySyncPull').addEventListener('click', () => guard(async () => {
  const r = await api('proxies:syncPull');
  toast(`Pulled ${r.total} proxies from server (${r.added} new)`, 'ok'); await refresh();
}));

/* ---------- extensions view ---------- */
$('#btnExtInstall').addEventListener('click', () => guard(async () => {
  $('#extResult').textContent = 'Downloading from Chrome Web Store…';
  const meta = await api('extensions:installStore', $('#extStoreInput').value.trim());
  $('#extResult').className = 'result-line ok';
  $('#extResult').textContent = `✓ Installed ${meta.name} v${meta.version}`;
  await refresh();
}));
$('#extZipInput').addEventListener('change', (e) => guard(async () => {
  const file = e.target.files[0];
  if (!file) return;
  const buf = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < buf.length; i += 32768) binary += String.fromCharCode(...buf.subarray(i, i + 32768));
  const meta = await api('extensions:installZip', btoa(binary), file.name);
  $('#extResult').className = 'result-line ok';
  $('#extResult').textContent = `✓ Installed ${meta.name} v${meta.version} from ZIP`;
  await refresh();
}));

/* ---------- synchronizer ---------- */
$('#btnSyncStart').addEventListener('click', () => guard(async () => {
  const master = $('#syncMaster').value;
  const targets = $$('.sync-target').filter((c) => c.checked && c.value !== master).map((c) => c.value);
  if (!master) { toast('Open profiles first, then pick a master', 'error'); return; }
  if (!targets.length) { toast('Select at least one target window', 'error'); return; }
  const r = await api('sync2:start', master, targets);
  $('#sync2Result').className = 'result-line ok';
  $('#sync2Result').textContent = `● Synchronizer running — mirroring to ${r.targets} window(s)`;
  await refresh();
}));
$('#btnSyncStop').addEventListener('click', () => guard(async () => {
  const r = await api('sync2:stop');
  $('#sync2Result').textContent = `Synchronizer stopped (${r.forwarded} events forwarded)`;
  await refresh();
}));
$('#btnTile').addEventListener('click', () => guard(async () => {
  const ids = state.running;
  if (!ids.length) { toast('No running profiles to tile', 'error'); return; }
  await api('sync2:tile', ids);
  toast(`Tiled ${ids.length} windows`, 'ok');
}));

/* ---------- team / sync ---------- */
function setAuthMode(mode) {
  authMode = mode;
  $('#tabLogin').classList.toggle('active', mode === 'login');
  $('#tabRegister').classList.toggle('active', mode === 'register');
  $('#emailRow').hidden = mode !== 'register';
  $('#btnLogin').textContent = mode === 'register' ? t('register') : t('login');
}
$('#tabLogin').addEventListener('click', () => setAuthMode('login'));
$('#tabRegister').addEventListener('click', () => setAuthMode('register'));
$('#btnLogin').addEventListener('click', () => guard(async () => {
  const user = authMode === 'register'
    ? await api('sync:register', $('#loginUser').value.trim(), $('#loginEmail').value.trim(), $('#loginPass').value, $('#serverUrl').value.trim())
    : await api('sync:login', $('#loginUser').value.trim(), $('#loginPass').value, $('#serverUrl').value.trim());
  $('#syncResult').className = 'result-line ok';
  $('#syncResult').textContent = `✓ ${authMode === 'register' ? 'Registered' : 'Logged in'} as ${user.username}`;
  await refresh(); refreshMembers();
}));
$('#btnLogout').addEventListener('click', () => guard(async () => { await api('sync:logout'); await refresh(); }));
$('#btnPull').addEventListener('click', () => guard(async () => {
  const r = await api('sync:pull');
  $('#syncResult').className = 'result-line ok';
  $('#syncResult').textContent = `✓ Pulled ${r.total} profiles (${r.added} new, ${r.updated} updated)`;
  await refresh();
}));
$('#btnPush').addEventListener('click', () => guard(async () => {
  const r = await api('sync:pushAll');
  $('#syncResult').className = 'result-line ok';
  $('#syncResult').textContent = `✓ Pushed ${r.pushed} profiles to server`;
}));
async function refreshMembers() {
  if (!state.settings || !state.settings.loggedIn) return;
  await guard(async () => {
    const res = await api('team:members');
    const list = Array.isArray(res) ? res : (res.members || []);
    const isLeader = teamInfo() && teamInfo().role === 'leader';
    $('#memberList').innerHTML = list.length ? list.map((m) => `
      <div class="member-card">
        <div class="list-row" style="border:0;padding-bottom:2px">
          <span class="avatar">${esc((m.username || '?').charAt(0).toUpperCase())}</span>
          <div><strong>${esc(m.username)}</strong><div class="psub">${esc(m.email || '')}</div></div>
          <span class="tag">${esc(m.role || 'member')}</span><span class="spacer"></span>
          ${isLeader ? `<button class="btn small danger-ghost" data-member-delete="${esc(m.id)}">${t('remove')}</button>` : ''}
        </div>
        <div class="perm-grid">
          ${ALL_PERMISSIONS.map((perm) => `<label class="check-row"><input type="checkbox" data-member-perm="${esc(m.id)}" value="${perm}" ${(m.permissions || []).includes(perm) ? 'checked' : ''} ${isLeader ? '' : 'disabled'}> ${perm}</label>`).join('')}
        </div>
      </div>`).join('')
      : '<span class="muted">No team members yet. Add one by username or email — they must register first.</span>';
  });
}
$('#btnAddMember').addEventListener('click', () => guard(async () => {
  const identifier = $('#newMemberId').value.trim();
  if (!identifier) { toast('Enter a username or email', 'error'); return; }
  await api('team:addMember', identifier.includes('@') ? { email: identifier, permissions: ['profile.open'] } : { username: identifier, permissions: ['profile.open'] });
  $('#newMemberId').value = '';
  $('#memberResult').className = 'result-line ok';
  $('#memberResult').textContent = '✓ Member added with profile.open — grant more permissions below.';
  refreshMembers();
}));
$('#btnTransferRedeem').addEventListener('click', () => guard(async () => {
  await api('transfer:redeem', $('#transferCode').value.trim());
  $('#transferResult').className = 'result-line ok';
  $('#transferResult').textContent = '✓ Transfer redeemed — profile added to your list.';
  await refresh();
}));
$('#btnDoTransfer').addEventListener('click', () => guard(async () => {
  const res = await api('transfer:create', transferId, $('#transferIncludeProxy') ? $('#transferIncludeProxy').checked : false);
  $('#transferCodeOut').value = res.code || res.transferCode || '';
  $('#transferModalResult').className = 'result-line ok';
  $('#transferModalResult').textContent = '✓ One-time code generated. Share it with the receiving account.';
}));
$('#btnCopyTransfer').addEventListener('click', () => {
  $('#transferCodeOut').select();
  navigator.clipboard && navigator.clipboard.writeText($('#transferCodeOut').value);
  toast('Transfer code copied', 'ok');
});
async function refreshLogs() {
  if (!state.settings || !state.settings.loggedIn) return;
  await guard(async () => {
    const res = await api('team:logs', 100);
    const list = Array.isArray(res) ? res : (res.logs || []);
    $('#logList').innerHTML = list.length ? list.map((l) =>
      `<div class="list-row"><span class="tag">${esc(l.action || '')}</span>
       <div><strong>${esc(l.username || l.user || '')}</strong> <span class="muted">${esc(l.detail || '')}</span></div>
       <span class="spacer"></span><span class="muted">${l.createdAt ? new Date(l.createdAt).toLocaleString() : ''}</span></div>`).join('')
      : '<span class="muted">No operation logs yet.</span>';
  });
}
$('#btnRefreshLogs').addEventListener('click', refreshLogs);

/* ---------- settings ---------- */
$('#btnSaveSettings').addEventListener('click', () => guard(async () => {
  await api('settings:set', { kernelPath: $('#kernelPath').value.trim(), serverUrl: $('#settingsServerUrl').value.trim(), language: $('#settingsLang').value, checkProxyOnOpen: $('#checkProxyOnOpen').checked, showInfoPage: $('#showInfoPage').checked, startupCheckPages: $('#startupCheckPages').checked, downloadPath: $('#downloadPath').value.trim(), defaultProxy: $('#defaultProxy').value.trim(), portScanProtection: $('#portScanProtection').checked });
  setLang($('#settingsLang').value);
  if ($('#settingsTheme')) { document.documentElement.dataset.theme = $('#settingsTheme').value; localStorage.setItem('antidetect-theme', $('#settingsTheme').value); }
  await refresh(); toast('Settings saved', 'ok');
}));
$('#btnKernelBrowse').addEventListener('click', () => guard(async () => { await api('kernel:browse'); await refresh(); }));
$('#btnKernelDetect').addEventListener('click', () => guard(async () => {
  const found = await api('kernel:detect');
  if (found) { $('#kernelPath').value = found; toast('Dev kernel found: ' + found, 'ok'); }
  else toast('No dev kernel found next to the app', 'error');
}));
$('#btnKernelDownload').addEventListener('click', () => guard(async () => {
  $('#kernelProgress').textContent = 'Downloading kernel (this can take a few minutes)…';
  const r = await api('kernel:download', $('#kernelVersionSelect').value);
  $('#kernelProgress').className = 'result-line ok';
  $('#kernelProgress').textContent = `✓ Kernel ${r.version} ready: ${r.kernelPath}`;
  await refresh();
}));
$('#btnKernelCheck').addEventListener('click', () => guard(async () => {
  const r = await api('kernel:checkUpdate');
  $('#kernelProgress').className = 'result-line ' + (r.updateAvailable ? '' : 'ok');
  $('#kernelProgress').textContent = r.updateAvailable
    ? `Kernel update available: ${r.latest} (current ${r.current}) — select it above and Download.`
    : `✓ Kernel is up to date (${r.current})`;
}));
$('#btnOpenData').addEventListener('click', () => guard(() => api('shell:openDataDir')));
$('#btnGenApiKey').addEventListener('click', () => {
  const bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
  $('#apiKey').value = 'mx_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
});
$('#btnSaveApi').addEventListener('click', () => guard(async () => {
  await api('settings:set', { localApi: { enabled: $('#apiEnabled').checked, port: Number($('#apiPort').value) || 39217, apiKey: $('#apiKey').value.trim() } });
  await refresh();
  toast($('#apiEnabled').checked ? `Local API running on 127.0.0.1:${$('#apiPort').value}` : 'Local API stopped', 'ok');
}));
$('#langSelect').addEventListener('change', (e) => setLang(e.target.value));
$('#settingsLang').addEventListener('change', (e) => setLang(e.target.value));

/* ---------- top-right user chip menu (Logout / Profile / Settings) ---------- */
function closeUserMenu() {
  const m = $('#userMenu');
  if (m) m.hidden = true;
  const chip = $('#userChip');
  if (chip) chip.setAttribute('aria-expanded', 'false');
}
$('#userChip').addEventListener('click', (e) => {
  e.stopPropagation();
  const m = $('#userMenu');
  const open = m.hidden;
  m.hidden = !open;
  $('#userChip').setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.user-menu')) closeUserMenu();
});
$('#userMenuProfile').addEventListener('click', () => { closeUserMenu(); switchView('team'); });
$('#userMenuSettings').addEventListener('click', () => { closeUserMenu(); switchView('settings'); });

/* ---------- auth gate (app-open Register / Log In, email-code verify) ----------
 * Shown on app start when not logged in. Register: username + email +
 * password -> server emails a 6-digit code -> verify -> logged in.
 * Existing users: username/email + password -> logged in. No server or
 * API details are shown anywhere in this UI. "Continue in local mode"
 * keeps the app usable without an account. */
let gateMode = 'login';
function showAuthGate() {
  if (state.settings && state.settings.loggedIn) return;
  $('#authGate').hidden = false;
  setGateMode('login');
}
function hideAuthGate() { $('#authGate').hidden = true; }
function setGateMode(mode) {
  gateMode = mode;
  $('#gateTabLogin').classList.toggle('active', mode === 'login');
  $('#gateTabRegister').classList.toggle('active', mode === 'register');
  $('#gateEmailRow').hidden = mode !== 'register';
  $('#gateSubmit').textContent = mode === 'register' ? 'Register' : 'Log In';
  $('#gateStepForm').hidden = false;
  $('#gateStepCode').hidden = true;
  $('#gateResult').textContent = '';
  $('#gateResult').className = 'result-line';
}
$('#gateTabLogin').addEventListener('click', () => setGateMode('login'));
$('#gateTabRegister').addEventListener('click', () => setGateMode('register'));
$('#gateSubmit').addEventListener('click', () => guard(async () => {
  const user = $('#gateUser').value.trim();
  const pass = $('#gatePass').value;
  if (gateMode === 'login') {
    const u = await api('sync:login', user, pass);
    $('#gateResult').className = 'result-line ok';
    $('#gateResult').textContent = `✓ Logged in as ${u.username}`;
    await refresh(); hideAuthGate(); refreshMembers();
  } else {
    const email = $('#gateEmail').value.trim();
    const r = await api('sync:register', user, email, pass);
    if (r && r.codeSent) {
      $('#gateCodeEmail').textContent = email;
      $('#gateStepForm').hidden = true;
      $('#gateStepCode').hidden = false;
      $('#gateResult').className = 'result-line ok';
      $('#gateResult').textContent = r.emailSent
        ? '✓ Verification code sent to your email.'
        : '✓ Code requested — email sending is not configured on the server yet, ask the admin for the code.';
    }
  }
}));
$('#gateVerify').addEventListener('click', () => guard(async () => {
  const email = $('#gateEmail').value.trim();
  const u = await api('sync:verifyCode', email, $('#gateCode').value.trim());
  $('#gateResult').className = 'result-line ok';
  $('#gateResult').textContent = `✓ Verified — logged in as ${u.username}`;
  await refresh(); hideAuthGate(); refreshMembers();
}));
$('#gateResend').addEventListener('click', () => guard(async () => {
  await api('sync:requestCode', $('#gateEmail').value.trim());
  $('#gateResult').className = 'result-line ok';
  $('#gateResult').textContent = '✓ New code sent.';
}));
$('#gateLocal').addEventListener('click', hideAuthGate);
async function doLogout() {
  closeUserMenu();
  await guard(async () => { await api('sync:logout'); await refresh(); });
  showAuthGate();
}
$('#userMenuLogout').addEventListener('click', doLogout);

/* ---------- theme + init ---------- */
(function initTheme() {
  const saved = localStorage.getItem('antidetect-theme');
  if (saved) document.documentElement.dataset.theme = saved;
  const btn = $('#btnTheme');
  const paint = () => { btn.textContent = document.documentElement.dataset.theme === 'dark' ? '☀️' : '🌙'; };
  paint();
  btn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('antidetect-theme', next);
    paint();
  });
})();
applyI18n();
refresh().then(() => {
  if (state.settings && state.settings.language && !params.get('lang')) { lang = state.settings.language; applyI18n(); render(); }
  const view = params.get('view');
  if (view && VIEWS[view]) switchView(view);
  // App-open auth gate (user, 2026-12-11): ask to register or log in
  // unless already signed in. Local mode is one click away.
  showAuthGate();
  // Kernel auto-update check on start (user, 2026-12-11): if a newer
  // kernel release exists, offer it with a styled dialog; the update
  // itself downloads in the background when accepted.
  checkKernelAutoUpdate();
}).catch((e) => toast(e.message, 'error'));
async function checkKernelAutoUpdate() {
  try {
    const r = await api('kernel:checkUpdate');
    if (!r || !r.updateAvailable) return;
    const ok = await confirmDialog(
      `A newer browser kernel is available: ${r.latest} (current ${r.current}). Download and install it now?`,
      { title: 'Kernel Update Available', okText: 'Update Now' });
    if (!ok) return;
    toast('Downloading kernel update…', '');
    const done = await api('kernel:download', r.latest);
    toast(`Kernel updated to ${done.version} — it will be used for new profiles`, 'ok');
    await refresh();
  } catch { /* offline / GitHub unreachable: stay silent, manual check in Settings */ }
}

$('#btnEmptyRecycle').addEventListener('click', () => guard(async () => {
  const list = state.deletedProfiles || [];
  if (!list.length) { toast('Recycle bin is already empty', 'ok'); return; }
  if (!(await confirmDialog(`Delete ${list.length} profiles forever? This cannot be undone.`, { title: 'Empty Recycle Bin', okText: 'Delete All' }))) return;
  for (const p of list) await api('profile:permanentDelete', p.id);
  await refresh(); toast('Recycle bin emptied', 'ok');
}));

/* Device library: fill the Bulk Create model select (grouped by brand). */
(function initDeviceLibrary() {
  const sel = document.getElementById('bDeviceModel');
  if (sel && DEVICES.length) sel.innerHTML += deviceOptionsHtml();
})();
