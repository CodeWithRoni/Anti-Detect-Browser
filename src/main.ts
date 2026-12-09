import { app, BrowserWindow, ipcMain, safeStorage, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isHost, isPort, platforms, Profile, proxyTypes } from './profile';

type StoredProfile = Profile & { credentials?: string };
let dashboard: BrowserWindow;
let profiles: StoredProfile[] = [];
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
  const trusted = (event: Electron.IpcMainInvokeEvent) => {
    if (event.sender !== dashboard.webContents || event.senderFrame !== dashboard.webContents.mainFrame) {
      throw new Error('Invalid dashboard request.');
    }
  };
  ipcMain.handle('profiles:list', event => {
    trusted(event);
    return profiles.map(({ credentials, ...profile }) => ({
      ...profile, authenticated: Boolean(credentials), running: active.has(profile.id),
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
      host: proxy === 'Direct' ? '' : host, port: proxy === 'Direct' ? '' : port, credentials,
    };
    const next = previous ? profiles.map(item => item.id === id ? profile : item) : [...profiles, profile];
    writeFileSync(store + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(store + '.tmp', store);
    profiles = next;
    notify();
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
    const window = new BrowserWindow({
      title: profile.name, width: 1100, height: 760, autoHideMenuBar: true,
      webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    active.set(id, window);
    window.on('closed', () => { active.delete(id); notify(); });
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (navigation, url) => {
      if (!/^https?:\/\//i.test(url)) navigation.preventDefault();
    });
    let authAttempts = 0;
    window.webContents.on('login', (login, _details, info, callback) => {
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
      const startPage = `<!doctype html><meta charset="utf-8"><title>Open website</title>
        <style>body{font:16px system-ui;margin:10vh auto;max-width:600px}input{padding:12px;width:75%}button{padding:12px}</style>
        <h1>Open website</h1><form><input aria-label="Website URL" placeholder="https://example.com" required><button>Open</button></form>
        <script>document.querySelector('form').onsubmit=e=>{e.preventDefault();try{let value=document.querySelector('input').value.trim();let url=new URL(value.includes('://')?value:'https://'+value);if(['https:','http:'].includes(url.protocol))location.href=url.href}catch{}}</script>`;
      await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(startPage));
      notify();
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

