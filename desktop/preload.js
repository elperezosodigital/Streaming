'use strict';
// Lo único que la página de TicoVibes puede pedirle a la app: abrir un video en mpv y enterarse por dónde va.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ticoDesktop', {
  platform: process.platform,
  play: (info) => ipcRenderer.send('play', info),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, p) => cb(p)),
  connect: (address) => ipcRenderer.invoke('connect', address),
  server: () => ipcRenderer.invoke('server'),
});
