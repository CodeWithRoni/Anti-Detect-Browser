import { contextBridge, ipcRenderer } from 'electron';
import { parseProxyPaste } from './profile';

contextBridge.exposeInMainWorld('profiles', {
  manage: (input: unknown) => ipcRenderer.invoke('profiles:manage', input),
  list: () => ipcRenderer.invoke('profiles:list'),
  save: (input: unknown) => ipcRenderer.invoke('profiles:save', input),
  launch: (id: string) => ipcRenderer.invoke('profiles:launch', id),
  stop: (id: string) => ipcRenderer.invoke('profiles:stop', id),
  parseProxyPaste,
  onChange: (callback: () => void) => ipcRenderer.on('profiles:changed', () => callback()),
});

