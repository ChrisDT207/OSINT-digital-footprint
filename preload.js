'use strict';
// The only bridge between the UI and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  detectSeed: (input) => ipcRenderer.invoke('seed:detect', input),
  validateSeed: (type, value) => ipcRenderer.invoke('seed:validate', type, value),
  startScan: (req) => ipcRenderer.invoke('scan:start', req),
  stopScan: (id) => ipcRenderer.invoke('scan:stop', id),
  onUpdate: (fn) => ipcRenderer.on('scan:update', (_e, snap) => fn(snap)),
  onDone: (fn) => ipcRenderer.on('scan:done', (_e, snap) => fn(snap)),
  listHistory: () => ipcRenderer.invoke('history:list'),
  getHistory: (id) => ipcRenderer.invoke('history:get', id),
  deleteHistory: (id) => ipcRenderer.invoke('history:delete', id),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  getChecks: () => ipcRenderer.invoke('checks:get'),
  setCheck: (id, done) => ipcRenderer.invoke('checks:set', id, done),
  clearChecks: () => ipcRenderer.invoke('checks:clear'),
  exportReport: (id, format) => ipcRenderer.invoke('export', { id, format }),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
  appInfo: () => ipcRenderer.invoke('app:info'),
});
