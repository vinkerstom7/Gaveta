const { contextBridge, ipcRenderer, webUtils } = require('electron');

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
  paste: (paths, dir, opts) => ipcRenderer.invoke('fs:paste', paths, dir, opts),
  conflicts: (paths, dir) => ipcRenderer.invoke('fs:conflicts', paths, dir),
  pasteImage: (dir) => ipcRenderer.invoke('fs:pasteImage', dir),
  clipSet: (paths, cut) => ipcRenderer.invoke('fs:clipSet', paths, !!cut),
  clipGet: () => ipcRenderer.invoke('fs:clipGet'),
  clipClear: () => ipcRenderer.invoke('fs:clipClear'),
  undo: (id) => ipcRenderer.invoke('history:undo', id),
  redo: () => ipcRenderer.invoke('history:redo'),
  historyPeek: () => ipcRenderer.invoke('history:peek'),
  cancelJob: (id) => ipcRenderer.send('job:cancel', id),
  onJob: listen('job'),
  onRenamed: listen('renamed'),
  onConfig: listen('config'),
  drives: () => ipcRenderer.invoke('nav:drives'),
  onDrives: listen('drives'),
  children: (dir) => ipcRenderer.invoke('nav:children', dir),
  openWith: (p) => ipcRenderer.invoke('fs:openWith', p),
  props: (paths) => ipcRenderer.invoke('fs:props', paths),
  resolvePath: (input) => ipcRenderer.invoke('nav:resolve', input),
  completePath: (input) => ipcRenderer.invoke('nav:complete', input),
  allowPath: (dir) => ipcRenderer.invoke('nav:allow', dir),
  compress: (paths) => ipcRenderer.invoke('fs:compress', paths),
  extract: (p) => ipcRenderer.invoke('fs:extract', p),
  duplicate: (paths) => ipcRenderer.invoke('fs:duplicate', paths),
  getDefaultApp: () => ipcRenderer.invoke('defaultApp:get'),
  setDefaultApp: (on) => ipcRenderer.invoke('defaultApp:set', on),
  startFolder: () => ipcRenderer.invoke('startFolder'),
  onOpenFolder: (cb) => ipcRenderer.on('open-folder', (_e, dir) => cb(dir)),
  pathForFile: (file) => {
    try {
      const p = webUtils.getPathForFile(file);
      if (p) ipcRenderer.send('nav:grant', p);
      return p;
    } catch { return ''; }
  },
  topicCreate: (name, paths) => ipcRenderer.invoke('topics:create', name, paths),
  topicUpdate: (id, patch) => ipcRenderer.invoke('topics:update', id, patch),
  topicDelete: (id) => ipcRenderer.invoke('topics:delete', id),
  topicAdd: (id, paths) => ipcRenderer.invoke('topics:add', id, paths),
  topicRemove: (id, paths) => ipcRenderer.invoke('topics:remove', id, paths),
  topicsCheck: () => ipcRenderer.invoke('topics:check'),
  topicItems: (id) => ipcRenderer.invoke('topics:items', id),
  projects: () => ipcRenderer.invoke('projects:list'),
  addProject: () => ipcRenderer.invoke('projects:add'),
  addProjectPath: (p) => ipcRenderer.invoke('projects:addPath', p),
  removeProject: (p) => ipcRenderer.invoke('projects:remove', p),
  projectColor: (p, color) => ipcRenderer.invoke('projects:color', p, color),
  reorderProjects: (order) => ipcRenderer.invoke('projects:reorder', order),
  openCode: (p) => ipcRenderer.invoke('openCode', p),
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
