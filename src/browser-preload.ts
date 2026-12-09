import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('browser', {
  action: (action: string, address?: string) => ipcRenderer.invoke('browser:action', action, address),
  onState: (callback: (state: unknown) => void) => ipcRenderer.on('browser:state', (_event, state) => callback(state)),
});
