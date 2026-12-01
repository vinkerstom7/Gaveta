const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (fn) => {
  const handler = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('gaveta', {
  state: () => ipcRenderer.invoke('state'),
  scan: (ifChanged) => ipcRenderer.invoke('scan', !!ifChanged),
  scanFolder: (dir) => ipcRenderer.invoke('scanFolder', dir),
  unwatchFolder: () => ipcRenderer.invoke('unwatchFolder'),
  open: (paths) => ipcRenderer.invoke('open', paths),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
  openFolder: (p) => ipcRenderer.invoke('openFolder', p),
  trash: (paths) => ipcRenderer.invoke('trash', paths),
  copyPaths: (paths) => ipcRenderer.invoke('copyPaths', paths),
  addSources: () => ipcRenderer.invoke('sources:add'),
  addDownloads: () => ipcRenderer.invoke('sources:downloads'),
  resetApp: () => ipcRenderer.invoke('app:reset'),
  removeSource: (p) => ipcRenderer.invoke('sources:remove', p),
  duplicates: (paths) => ipcRenderer.invoke('duplicates', paths),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: listen('update'),
  setTheme: (t) => ipcRenderer.invoke('theme:set', t),
  setGlass: (g) => ipcRenderer.invoke('glass:set', g),
  restoreLegacy: () => ipcRenderer.invoke('legacy:restore'),
  log: (msg) => ipcRenderer.send('log', String(msg)),
  startDrag: (paths) => ipcRenderer.send('drag', paths),
  onChanged: listen('items:changed'),
  onTheme: listen('theme'),
  onDuplicatesProgress: listen('duplicates:progress')
});
