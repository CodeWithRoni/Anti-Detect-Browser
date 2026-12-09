import { BrowserWindow, ipcMain, Session, WebContentsView } from 'electron';
import { join } from 'node:path';

const pages = new Map<number, WebContentsView>();
const toolbarHeight = 88;

ipcMain.handle('browser:action', async (event, action: string, address?: string) => {
  const page = pages.get(event.sender.id)?.webContents;
  if (!page || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid browser request.');
  switch (action) {
    case 'back': page.navigationHistory.goBack(); break;
    case 'forward': page.navigationHistory.goForward(); break;
    case 'reload': page.reload(); break;
    case 'open': {
      const value = address?.trim() ?? '';
      if (!value) return;
      const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : 'https://' + value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('Enter an HTTP or HTTPS address.');
      }
      await page.loadURL(url.href);
      break;
    }
  }
});

export function createBrowser(name: string, runtime: string, isolated: Session) {
  const window = new BrowserWindow({
    title: name + ' | Anti-Detect Browser', width: 1240, height: 820,
    minWidth: 660, minHeight: 480, autoHideMenuBar: true, backgroundColor: '#f6f8fc',
    webPreferences: { preload: join(__dirname, 'browser-preload.js'), sandbox: true, contextIsolation: true },
  });
  const view = new WebContentsView({
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const chrome = window.webContents;
  const page = view.webContents;
  const chromeId = chrome.id;
  pages.set(chromeId, view);
  const resize = () => {
    const [width, height] = window.getContentSize();
    view.setBounds({ x: 0, y: toolbarHeight, width, height: Math.max(0, height - toolbarHeight) });
  };
  const report = () => {
    if (chrome.isDestroyed() || page.isDestroyed()) return;
    chrome.send('browser:state', {
      name, runtime, url: page.getURL(), loading: page.isLoading(),
      back: page.navigationHistory.canGoBack(), forward: page.navigationHistory.canGoForward(),
    });
  };
  window.on('resize', resize);
  window.on('closed', () => { pages.delete(chromeId); if (!page.isDestroyed()) page.close(); });
  chrome.setWindowOpenHandler(() => ({ action: 'deny' }));
  chrome.on('will-navigate', event => event.preventDefault());
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-redirect'] as const) {
    page.on(event, navigation => {
      if (!/^https?:\/\//i.test(navigation.url)) navigation.preventDefault();
    });
  }
  for (const event of ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading'] as const) {
    page.on(event, report);
  }
  chrome.on('did-finish-load', report);
  page.on('did-start-navigation', ({ url, isMainFrame }) => {
    if (!isMainFrame || !/^https?:\/\//i.test(url) || window.contentView.children.includes(view)) return;
    window.contentView.addChildView(view);
    resize();
  });
  return { window, page, launch: () => window.loadFile(join(__dirname, '../src/browser.html')) };
}

