const { contextBridge, ipcRenderer } = require('electron');
const { parseProxyPaste } = require('./profile');

contextBridge.exposeInMainWorld('profiles', {
  manage: (input) => ipcRenderer.invoke('profiles:manage', input),
  list: () => ipcRenderer.invoke('profiles:list'),
  save: (input) => ipcRenderer.invoke('profiles:save', input),
  launch: (id) => ipcRenderer.invoke('profiles:launch', id),
  stop: (id) => ipcRenderer.invoke('profiles:stop', id),
  parseProxyPaste,
  onChange: (callback) => ipcRenderer.on('profiles:changed', () => callback()),
});

