const { BrowserWindow, ipcMain, WebContentsView } = require('electron');
const { join } = require('node:path');

const pages = new Map();
const toolbarHeight = 88;

ipcMain.handle('browser:action', async (event, action, address) => {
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

function createBrowser(name, runtime, isolated, proxyMode) {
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
      name, runtime, chromium: process.versions.chrome, proxyMode, url: page.getURL(), loading: page.isLoading(),
      back: page.navigationHistory.canGoBack(), forward: page.navigationHistory.canGoForward(),
    });
  };
  window.on('resize', resize);
  window.on('closed', () => { pages.delete(chromeId); if (!page.isDestroyed()) page.close(); });
  chrome.setWindowOpenHandler(() => ({ action: 'deny' }));
  chrome.on('will-navigate', event => event.preventDefault());
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  const restrictNavigation = (navigation) => {
    if (!/^https?:\/\//i.test(navigation.url)) navigation.preventDefault();
  };
  page.on('will-navigate', restrictNavigation);
  page.on('will-redirect', restrictNavigation);
  page.on('did-navigate', report);
  page.on('did-navigate-in-page', report);
  page.on('did-start-loading', report);
  page.on('did-stop-loading', report);
  chrome.on('did-finish-load', report);
  page.on('did-start-navigation', ({ url, isMainFrame }) => {
    if (!isMainFrame || !/^https?:\/\//i.test(url) || window.contentView.children.includes(view)) return;
    window.contentView.addChildView(view);
    resize();
  });
  return { window, page, launch: () => window.loadFile(join(__dirname, '../src/browser.html')) };
}

module.exports = { createBrowser };
