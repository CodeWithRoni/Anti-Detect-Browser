const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  action: (action, address) => ipcRenderer.invoke('browser:action', action, address),
  onState: (callback) => ipcRenderer.on('browser:state', (_event, state) => callback(state)),
});
