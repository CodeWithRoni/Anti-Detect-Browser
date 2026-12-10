const { app, BrowserWindow, ipcMain, safeStorage, session } = require('electron');
const { createBrowser } = require('./browser');
const { randomUUID } = require('node:crypto');
const { existsSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { isHost, isPort, platforms, proxyTypes, parseTags, webAddress } = require('./profile');

let dashboard;
let profiles = [];
const runtime = ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' })[process.platform] ?? process.platform;
const active = new Map();
const dashboardPath = join(__dirname, '../dist/index.html');

app.whenReady().then(() => {
  const store = join(app.getPath('userData'), 'profiles.json');
  profiles = existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : [];
  dashboard = new BrowserWindow({
    width: 1480, height: 900, minWidth: 980, minHeight: 660, autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  dashboard.webContents.on('will-navigate', event => event.preventDefault());
  dashboard.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const notify = () => {
    if (!dashboard.isDestroyed()) dashboard.webContents.send('profiles:changed');
  };
  const persist = (next) => {
    writeFileSync(store + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(store + '.tmp', store);
    profiles = next;
    notify();
  };
  const trusted = (event) => {
    if (event.sender !== dashboard.webContents || event.senderFrame !== dashboard.webContents.mainFrame) {
      throw new Error('Invalid dashboard request.');
    }
  };
  ipcMain.handle('profiles:list', event => {
    trusted(event);
    return profiles.map(({ credentials, ...profile }) => ({
      ...profile, runtime, authenticated: Boolean(credentials), running: active.has(profile.id),
    }));
  });
  ipcMain.handle('profiles:save', (event, input) => {
    trusted(event);
    const field = (key) => typeof input?.[key] === 'string' ? input[key]           : '';
    const id = field('id');
    const previous = profiles.find(profile => profile.id === id);
    if (id && (!previous || previous.deletedAt)) throw new Error('Profile not found.');
    if (active.has(id)) throw new Error('Stop the session before editing.');
    const name = field('name').trim();
    const platform = field('platform');
    const proxy = field('proxy');
    const host = field('host').trim();
    const port = field('port').trim();
    if (!name || !platforms.includes(platform) || !proxyTypes.includes(proxy)) throw new Error('Check the profile name and platform.');
    if (proxy !== 'Direct' && (!isHost(host) || !isPort(port))) throw new Error('Enter a valid host and port.');
    const username = field('username');
    const password = field('password');
    const sameProxy = previous?.proxy === proxy && previous.host === host && previous.port === port;
    let credentials = input?.keepCredentials === true && sameProxy ? previous?.credentials : undefined;
    if (proxy === 'Direct') credentials = undefined;
    else if (username || password) {
      if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
        throw new Error('An OS credential store is required to save proxy login details.');
      }
      credentials = safeStorage.encryptString(JSON.stringify({ username, password })).toString('base64');
    }
    const profile= {
      id: previous?.id ?? randomUUID(), name, platform, proxy, group: field('group').trim(),
      tags: parseTags(field('tags')), notes: field('notes').trim().slice(0, 400),
      startUrl: webAddress(field('startUrl')), favorite: previous?.favorite, lastOpened: previous?.lastOpened,
      host: proxy === 'Direct' ? '' : host, port: proxy === 'Direct' ? '' : port, credentials,
    };
    const next = previous ? profiles.map(item => item.id === id ? profile : item) : [...profiles, profile];
    persist(next);
  });
  ipcMain.handle('profiles:manage', (event, input) => {
    trusted(event);
    if (input?.action === 'create-many') {
      const names = typeof input.value === 'string' ? input.value.split('\n').map(name => name.trim()).filter(Boolean) : [];
      if (!names.length || names.length > 500 || names.some(name => name.length > 120)) {
        throw new Error('Enter 1 to 500 names, up to 120 characters each.');
      }
      if (!platforms.includes(input.platform)) throw new Error('Select Windows or macOS.');
      persist([...profiles, ...names.map(name => ({
        id: randomUUID(), name, platform: input.platform, proxy: 'Direct', host: '', port: '', group: '',
      }))]);
      return;
    }
    if (!Array.isArray(input?.ids) || !input.ids.length) throw new Error('Select a profile first.');
    const ids = new Set(input.ids);
    const matches = profiles.filter(profile => ids.has(profile.id));
    if (matches.length !== ids.size) throw new Error('A selected profile no longer exists.');
    const value = typeof input.value === 'string' ? input.value.trim() : '';
    const [profile] = matches;
    if (matches.some(item => Boolean(item.deletedAt) !== (input.action === 'restore'))) {
      throw new Error('The selection contains profiles outside this view.');
    }
    switch (input.action) {
      case 'trash': {
        if (matches.some(item => active.has(item.id))) throw new Error('Stop running profiles before moving them to the Recycle Bin.');
        const deletedAt = new Date().toISOString();
        persist(profiles.map(item => ids.has(item.id) ? { ...item, deletedAt } : item));
        break;
      }
      case 'restore':
        persist(profiles.map(item => ids.has(item.id) ? { ...item, deletedAt: undefined } : item));
        break;
      case 'favorite':
        persist(profiles.map(item => ids.has(item.id) ? { ...item, favorite: !item.favorite } : item));
        break;
      case 'duplicate':
        if (matches.length !== 1) throw new Error('Select one profile to duplicate.');
        persist([...profiles, { ...profile, id: randomUUID(), name: profile.name.slice(0, 115) + ' copy', favorite: false, lastOpened: undefined }]);
        break;
      case 'group':
        persist(profiles.map(item => ids.has(item.id) ? { ...item, group: value.slice(0, 120) } : item));
        break;
      case 'tags': {
        const tags = parseTags(value);
        if (tags.length === 0) throw new Error('Enter at least one tag.');
        persist(profiles.map(item => ids.has(item.id)
          ? { ...item, tags: [...new Set([...(item.tags ?? []), ...tags])].slice(0, 20) } : item));
        break;
      }
      default: throw new Error('Unknown profile action.');
    }
  });
  ipcMain.handle('profiles:launch', async (event, id) => {
    trusted(event);
    const current = active.get(id);
    if (current) return current.focus();
    const profile = profiles.find(item => item.id === id);
    if (!profile || profile.deletedAt) throw new Error('Profile not found.');
    if (!platforms.includes(profile.platform)) throw new Error('Choose Windows or macOS for this profile.');
    if (profile.platform !== runtime) throw new Error('Open this profile on ' + profile.platform + '.');
    if (profile.credentials && profile.proxy.startsWith('SOCKS')) throw new Error('Authenticated SOCKS requires a separate transport integration.');
    const credentials = profile.credentials
      ? JSON.parse(safeStorage.decryptString(Buffer.from(profile.credentials, 'base64')))
      : undefined;
    const isolated = session.fromPartition('persist:profile-' + profile.id);
    const { window, page, launch } = createBrowser(profile.name, runtime, isolated, profile.proxy);
    active.set(id, window);
    window.on('closed', () => { active.delete(id); notify(); });
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    let authAttempts = 0;
    page.on('login', (login, _details, info, callback) => {
      if (!info.isProxy || !credentials || info.host !== profile.host || info.port !== Number(profile.port)) return;
      login.preventDefault();
      if (++authAttempts > 1) callback();
      else callback(credentials.username, credentials.password);
    });
    try {
      await isolated.setProxy(profile.proxy === 'Direct' ? { mode: 'direct' } : {
        mode: 'fixed_servers', proxyRules: profile.proxy.toLowerCase() + '://' + profile.host + ':' + profile.port,
      });
      await isolated.closeAllConnections();
      await launch();
      persist(profiles.map(item => item.id === id ? { ...item, lastOpened: new Date().toISOString() } : item));
      if (profile.startUrl) void page.loadURL(webAddress(profile.startUrl)).catch(() => {});
    } catch (error) {
      if (!window.isDestroyed()) window.close();
      throw error;
    }
  });
  ipcMain.handle('profiles:stop', (event, id) => {
    trusted(event);
    active.get(id)?.close();
  });
  void dashboard.loadFile(dashboardPath);
});
app.on('window-all-closed', () => app.quit());

