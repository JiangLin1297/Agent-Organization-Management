import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi } from '../shared/domain.js';

const api: DesktopApi = {
  run: command => ipcRenderer.invoke('aom:command', command),
  subscribe: listener => {
    const handler = () => listener();
    ipcRenderer.on('aom:changed', handler);
    return () => ipcRenderer.removeListener('aom:changed', handler);
  },
};
contextBridge.exposeInMainWorld('aom', api);

contextBridge.exposeInMainWorld('aomDesktop', true);
