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
  rename: (p, name) => ipcRenderer.invoke('fs:rename', p, name),
  mkdir: (dir) => ipcRenderer.invoke('fs:mkdir', dir),
  paste: (paths, dir, move) => ipcRenderer.invoke('fs:paste', paths, dir, !!move),
  clipSet: (paths) => ipcRenderer.invoke('fs:clipSet', paths),
  clipGet: () => ipcRenderer.invoke('fs:clipGet'),
  openWith: (p) => ipcRenderer.invoke('fs:openWith', p),
  props: (paths) => ipcRenderer.invoke('fs:props', paths),
  topicCreate: (name, paths) => ipcRenderer.invoke('topics:create', name, paths),
  topicUpdate: (id, patch) => ipcRenderer.invoke('topics:update', id, patch),
  topicDelete: (id) => ipcRenderer.invoke('topics:delete', id),
  topicAdd: (id, paths) => ipcRenderer.invoke('topics:add', id, paths),
  topicRemove: (id, paths) => ipcRenderer.invoke('topics:remove', id, paths),
  topicItems: (id) => ipcRenderer.invoke('topics:items', id),
  projects: () => ipcRenderer.invoke('projects:list'),
  addProject: () => ipcRenderer.invoke('projects:add'),
  removeProject: (p) => ipcRenderer.invoke('projects:remove', p),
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
