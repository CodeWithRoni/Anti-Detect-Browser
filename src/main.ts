import { app, BrowserWindow, ipcMain, safeStorage, session } from 'electron';
import { createBrowser } from './browser';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isHost, isPort, platforms, Profile, proxyTypes, parseTags, webAddress } from './profile';

type StoredProfile = Profile & { credentials?: string };
let dashboard: BrowserWindow;
let profiles: StoredProfile[] = [];
const runtime = ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' } as Record<string, string>)[process.platform] ?? process.platform;
const active = new Map<string, BrowserWindow>();
const dashboardPath = join(__dirname, '../src/index.html');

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
  const persist = (next: StoredProfile[]) => {
    writeFileSync(store + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(store + '.tmp', store);
    profiles = next;
    notify();
  };
  const trusted = (event: Electron.IpcMainInvokeEvent) => {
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
    const field = (key: string) => typeof input?.[key] === 'string' ? input[key] as string : '';
    const id = field('id');
    const previous = profiles.find(profile => profile.id === id);
    if (id && !previous) throw new Error('Profile not found.');
    if (active.has(id)) throw new Error('Stop the session before editing.');
    const name = field('name').trim();
    const platform = field('platform') as Profile['platform'];
    const proxy = field('proxy') as Profile['proxy'];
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
    const profile: StoredProfile = {
      id: previous?.id ?? randomUUID(), name, platform, proxy, group: field('group').trim(),
      tags: parseTags(field('tags')), notes: field('notes').trim().slice(0, 400),
      startUrl: webAddress(field('startUrl')), favorite: previous?.favorite, lastOpened: previous?.lastOpened,
      host: proxy === 'Direct' ? '' : host, port: proxy === 'Direct' ? '' : port, credentials,
    };
    const next = previous ? profiles.map(item => item.id === id ? profile : item) : [...profiles, profile];
    persist(next);
  });
  ipcMain.handle('profiles:manage', (event, input: { ids: string[]; action: string; value?: string }) => {
    trusted(event);
    if (!Array.isArray(input.ids) || !input.ids.length) throw new Error('Select a profile first.');
    const ids = new Set(input.ids);
    const matches = profiles.filter(profile => ids.has(profile.id));
    if (matches.length !== ids.size) throw new Error('A selected profile no longer exists.');
    const value = typeof input.value === 'string' ? input.value.trim() : '';
    const [profile] = matches;
    switch (input.action) {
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
    if (!profile) throw new Error('Profile not found.');
    if (profile.platform === 'iOS' || profile.platform === 'Android') throw new Error('This profile requires its mobile runtime.');
    if (profile.credentials && profile.proxy.startsWith('SOCKS')) throw new Error('Authenticated SOCKS requires a separate transport integration.');
    const credentials = profile.credentials
      ? JSON.parse(safeStorage.decryptString(Buffer.from(profile.credentials, 'base64')))
      : undefined;
    const isolated = session.fromPartition('persist:profile-' + profile.id);
    const { window, page, launch } = createBrowser(profile.name, runtime, isolated);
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



