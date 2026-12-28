const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (name, ...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('native', {
  call,
  pathOf: (file) => webUtils.getPathForFile(file),
  onProgress: (fn) => ipcRenderer.on('export-progress', (_e, p) => fn(p)),
  onCloseRequested: (fn) => ipcRenderer.on('close-requested', () => fn()),
});
ipcRenderer.on('player-port', (e) => window.postMessage('player-port', '*', e.ports));
