const { app, BrowserWindow, ipcMain, shell, nativeImage, nativeTheme, protocol, net, dialog, clipboard, systemPreferences, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { GROUPS, CATEGORIES } = require('./categories');
const { scanFolder, findDuplicates } = require('./scanner');
const legacy = require('./legacy');

const isWin = process.platform === 'win32';
const MICA = isWin && parseInt(require('os').release().split('.')[2] || '0', 10) >= 22000;
const DEV = !__dirname.includes('.asar');
const APP_VERSION = (() => { try { return require('../../package.json').version; } catch { return app.getVersion(); } })();
const LOG = path.join(__dirname, '..', '..', 'debug.log');
function log(...args) {
  if (!DEV) return;
  try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + args.map(a => a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a)).join(' ') + '\n'); } catch {}
}
const ICON = path.join(__dirname, '..', 'renderer', 'assets', 'icon.png');
const THEME = {
  dark: { bg: '#202020', symbol: '#ffffff' },
  light: { bg: '#f3f3f3', symbol: '#000000' }
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'gaveta', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false } }
]);

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let config = null;
let lastItems = new Map();
const watchers = new Map();
const thumbCache = new Map();
const THUMB_CACHE_MAX = 3000;

const configPath = () => path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch {}
  const sources = Array.isArray(data.sources) ? data.sources.filter(s => typeof s === 'string' && s.length) : [];
  return { sources: dedupe(sources), installToken: typeof data.installToken === 'string' ? data.installToken : null, glass: cleanGlass(data.glass), theme: ['system', 'light', 'dark'].includes(data.theme) ? data.theme : 'system' };
}

const MATERIALS = { off: 'none', mica: 'mica', tabbed: 'tabbed', acrylic: 'acrylic' };

function glassOn() {
  return MICA && config && config.glass.material !== 'off';
}

function overlayFor(c) {
  return { color: glassOn() ? '#00000000' : c.bg, symbolColor: c.symbol, height: 36 };
}

const FRESH_MARK = path.join(path.dirname(process.execPath), 'fresh-install');
let freshInstall = false;

function readFreshInstall() {
  if (DEV || !isWin) return;
  let token;
  try { token = fs.readFileSync(FRESH_MARK, 'utf8').trim() || 'x'; } catch { return; }
  try { fs.unlinkSync(FRESH_MARK); } catch {}
  if (token === config.installToken) return;
  config.installToken = token;
  saveConfig();
  freshInstall = true;
}

function applyWindowMaterial() {
  if (!win) return;
  const c = themeColors();
  try {
    if (glassOn()) {
      win.setBackgroundColor('#00000000');
      win.setBackgroundMaterial(MATERIALS[config.glass.material]);
    } else {
      if (MICA) win.setBackgroundMaterial('none');
      win.setBackgroundColor(c.bg);
    }
    win.setTitleBarOverlay(overlayFor(c));
  } catch {}
}

function cleanGlass(g) {
  const material = g && MATERIALS[g.material] ? g.material : 'off';
  const level = g && [1, 2, 3].includes(g.level) ? g.level : 2;
  return { material, level };
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    const tmp = configPath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
    fs.renameSync(tmp, configPath());
  } catch {}
}

function norm(p) {
  const r = path.resolve(p);
  return isWin ? r.toLowerCase() : r;
}

function dedupe(list) {
  const seen = new Set();
  return list.filter(p => { const k = norm(p); if (seen.has(k)) return false; seen.add(k); return true; });
}

function isAllowed(p) {
  if (typeof p !== 'string' || !p) return false;
  const target = norm(p);
  return config.sources.some(s => {
    const root = norm(s);
    return target === root || target.startsWith(root + path.sep);
  });
}

function allowedList(paths) {
  return Array.isArray(paths) ? paths.filter(isAllowed).slice(0, 5000) : [];
}

function accent() {
  try {
    if (isWin || process.platform === 'darwin') return '#' + systemPreferences.getAccentColor().slice(0, 6);
  } catch {}
  return null;
}

function themeColors() {
  return nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light;
}

function notify(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

let changeTimer = null;
function scheduleChanged() {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => notify('items:changed'), 600);
}

function rewatch() {
  for (const [root, w] of watchers) {
    if (!config.sources.some(s => norm(s) === norm(root))) { try { w.close(); } catch {} watchers.delete(root); }
  }
  for (const root of config.sources) {
    if (watchers.has(root)) continue;
    try {
      const w = fs.watch(root, { persistent: false }, scheduleChanged);
      w.on('error', () => {
        try { w.close(); } catch {}
        watchers.delete(root);
        setTimeout(() => { if (config.sources.includes(root)) rewatch(); scheduleChanged(); }, 3000);
      });
      watchers.set(root, w);
    } catch {}
  }
}

const SHELL_THUMB_CATS = new Set(['imagens', 'videos', 'documentos', 'design', 'pastas', 'outros']);
const extFailures = new Map();
const pendingThumbs = new Map();
const thumbQueue = [];
let thumbActive = 0;

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);
}

function runLimited(task) {
  return new Promise((resolve) => {
    const run = async () => {
      thumbActive++;
      try { resolve(await task()); } catch { resolve(null); }
      thumbActive--;
      if (thumbQueue.length) thumbQueue.shift()();
    };
    if (thumbActive < 4) run(); else thumbQueue.push(run);
  });
}

function wantsShellThumb(file, isDir) {
  if (!isWin && process.platform !== 'darwin') return false;
  if (isDir) return true;
  const item = lastItems.get(file);
  const ext = path.extname(file).slice(1).toLowerCase();
  if (item && (item.cat === 'imagens' || item.cat === 'videos')) return true;
  if (ext && (extFailures.get(ext) || 0) >= 3) return false;
  return !item || SHELL_THUMB_CATS.has(item.cat);
}

async function isDirectory(file) {
  const item = lastItems.get(file);
  if (item) return item.dir;
  try { return (await fs.promises.stat(file)).isDirectory(); } catch { return false; }
}

const RAW_DECODE = new Set(['png', 'jpg', 'jpeg', 'jfif', 'bmp', 'gif']);
const LOSSY_OK = new Set(['jpg', 'jpeg', 'jfif', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff', 'arw', 'dng', 'cr2', 'cr3', 'nef', 'raf', 'orf', 'rw2']);
const thumbDir = () => path.join(app.getPath('userData'), 'thumbs');

function diskKey(file, size) {
  const item = lastItems.get(file);
  const stamp = item ? `${item.size}|${Math.round(item.modified)}` : '';
  return require('crypto').createHash('sha1').update(`${file}|${stamp}|${size}`).digest('hex');
}

async function readDisk(key) {
  for (const ext of ['jpg', 'png']) {
    try {
      const data = await fs.promises.readFile(path.join(thumbDir(), key + '.' + ext));
      return { data, type: ext === 'jpg' ? 'image/jpeg' : 'image/png' };
    } catch {}
  }
  return null;
}

function writeDisk(key, thumb) {
  const ext = thumb.type === 'image/jpeg' ? 'jpg' : 'png';
  fs.promises.mkdir(thumbDir(), { recursive: true })
    .then(() => fs.promises.writeFile(path.join(thumbDir(), key + '.' + ext), thumb.data))
    .catch(() => {});
}

async function pruneDisk() {
  try {
    const dir = thumbDir();
    const names = await fs.promises.readdir(dir);
    if (names.length < 6000) return;
    const stats = await Promise.all(names.map(async (n) => {
      try { return { n, t: (await fs.promises.stat(path.join(dir, n))).mtimeMs }; } catch { return { n, t: 0 }; }
    }));
    stats.sort((x, y) => x.t - y.t);
    for (const { n } of stats.slice(0, names.length - 4000)) fs.promises.unlink(path.join(dir, n)).catch(() => {});
  } catch {}
}

async function renderThumb(file, size) {
  const key = diskKey(file, size);
  const cached = await readDisk(key);
  if (cached) return cached;

  let img = null;
  let fromShell = false;
  const dir = await isDirectory(file);
  if (wantsShellThumb(file, dir)) {
    const ext = path.extname(file).slice(1).toLowerCase();
    img = await runLimited(() => withTimeout(nativeImage.createThumbnailFromPath(file, { width: size, height: size }), dir ? 6000 : 4000));
    const media = lastItems.get(file) && ['imagens', 'videos'].includes(lastItems.get(file).cat);
    if (!img || img.isEmpty()) { if (!dir && ext && !media) extFailures.set(ext, (extFailures.get(ext) || 0) + 1); }
    else fromShell = true;
  }
  if (dir && !fromShell) return null;
  if ((!img || img.isEmpty()) && !dir && RAW_DECODE.has(path.extname(file).slice(1).toLowerCase())) {
    img = await runLimited(async () => {
      const full = nativeImage.createFromPath(file);
      if (full.isEmpty()) return null;
      const { width, height } = full.getSize();
      const scale = Math.min(1, size / Math.max(width, height));
      return scale < 1 ? full.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' }) : full;
    });
    if (img && !img.isEmpty()) fromShell = true;
  }
  if (!img || img.isEmpty()) {
    try { img = await app.getFileIcon(file, { size: 'large' }); } catch {}
  }
  if (!img || img.isEmpty()) return null;

  const item = lastItems.get(file);
  const lossy = fromShell && item && (item.cat === 'videos' || LOSSY_OK.has(item.ext));
  const thumb = lossy ? { data: img.toJPEG(82), type: 'image/jpeg' } : { data: img.toPNG(), type: 'image/png' };
  if (fromShell) writeDisk(key, thumb);
  return thumb;
}

async function thumbnail(file, size) {
  const key = file + '|' + size;
  if (thumbCache.has(key)) {
    const v = thumbCache.get(key);
    thumbCache.delete(key);
    thumbCache.set(key, v);
    return v;
  }
  if (pendingThumbs.has(key)) return pendingThumbs.get(key);
  const job = renderThumb(file, size).catch(() => null).then((thumb) => {
    pendingThumbs.delete(key);
    thumbCache.set(key, thumb);
    if (thumbCache.size > THUMB_CACHE_MAX) thumbCache.delete(thumbCache.keys().next().value);
    return thumb;
  });
  pendingThumbs.set(key, job);
  return job;
}

function registerProtocol() {
  protocol.handle('gaveta', async (req) => {
    const url = new URL(req.url);
    const file = url.searchParams.get('p');
    if (!isAllowed(file)) { log('denied', req.url, file); return new Response('', { status: 403 }); }

    if (url.hostname === 'thumb') {
      const size = Math.max(32, Math.min(512, parseInt(url.searchParams.get('s'), 10) || 256));
      const thumb = await thumbnail(file, size);
      if (!thumb) return new Response('', { status: 404 });
      return new Response(thumb.data, { headers: { 'content-type': thumb.type, 'cache-control': 'max-age=3600' } });
    }

    if (url.hostname === 'file') {
      return net.fetch(pathToFileURL(file).toString(), { headers: req.headers, bypassCustomProtocolHandlers: true });
    }
    return new Response('', { status: 404 });
  });
}

function createWindow() {
  const colors = themeColors();
  win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'Gaveta',
    icon: ICON,
    backgroundColor: glassOn() ? '#00000000' : colors.bg,
    backgroundMaterial: glassOn() ? MATERIALS[config.glass.material] : undefined,
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayFor(colors),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(1));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function state() {
  return {
    sources: config.sources,
    groups: GROUPS,
    categories: CATEGORIES,
    accent: accent(),
    platform: process.platform,
    legacy: legacy.detect(),
    mica: MICA,
    version: APP_VERSION,
    update: updateState,
    canUpdate: !DEV,
    glass: config.glass,
    theme: config.theme,
    freshInstall,
    sep: path.sep
  };
}

ipcMain.handle('state', () => state());
ipcMain.on('log', (_e, msg) => log('renderer', msg));

let lastScanSig = null;
ipcMain.handle('scan', async (_e, ifChanged) => {
  const results = await Promise.all(config.sources.map(scanFolder));
  const sig = results.map(r => r.root + ':' + r.ok + ':' + r.items.map(i => i.name + '|' + i.size + '|' + i.modified).join('/')).join('\n');
  if (ifChanged && sig === lastScanSig) return { unchanged: true };
  lastScanSig = sig;
  for (const [k, v] of lastItems) if (config.sources.some(s => norm(v.source) === norm(s))) lastItems.delete(k);
  for (const r of results) for (const it of r.items) lastItems.set(it.path, it);
  return {
    items: results.flatMap(r => r.items),
    sources: results.map(r => ({ path: r.root, ok: r.ok, error: r.error || null, count: r.items.length }))
  };
});

let folderWatcher = null;
function watchFolder(dir) {
  if (folderWatcher) { try { folderWatcher.close(); } catch {} folderWatcher = null; }
  if (!dir || config.sources.some(s => norm(s) === norm(dir))) return;
  try {
    folderWatcher = fs.watch(dir, { persistent: false }, scheduleChanged);
    folderWatcher.on('error', () => { try { folderWatcher.close(); } catch {} folderWatcher = null; });
  } catch {}
}

ipcMain.handle('scanFolder', async (_e, dir) => {
  if (!isAllowed(dir)) return { ok: false, error: 'DENIED', items: [] };
  const r = await scanFolder(dir);
  for (const it of r.items) lastItems.set(it.path, it);
  watchFolder(r.ok ? dir : null);
  return r;
});

ipcMain.handle('unwatchFolder', () => watchFolder(null));

ipcMain.handle('open', async (_e, paths) => {
  const list = allowedList(paths).slice(0, 12);
  const errors = [];
  for (const p of list) {
    const err = await shell.openPath(p);
    if (err) errors.push(p);
  }
  return { errors };
});

ipcMain.handle('reveal', (_e, p) => {
  if (isAllowed(p)) shell.showItemInFolder(p);
});

ipcMain.handle('openFolder', (_e, p) => {
  if (isAllowed(p)) return shell.openPath(p);
});

ipcMain.handle('trash', async (_e, paths) => {
  const ok = [], failed = [];
  for (const p of allowedList(paths)) {
    if (config.sources.some(s => norm(s) === norm(p))) { failed.push(p); continue; }
    try { await shell.trashItem(p); ok.push(p); } catch { failed.push(p); }
  }
  scheduleChanged();
  return { ok, failed };
});

ipcMain.handle('copyPaths', (_e, paths) => {
  const list = allowedList(paths);
  if (list.length) clipboard.writeText(list.join(isWin ? '\r\n' : '\n'));
  return list.length;
});

ipcMain.handle('sources:add', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Adicionar pasta',
    buttonLabel: 'Adicionar',
    properties: ['openDirectory', 'multiSelections']
  });
  if (res.canceled) return state();
  config.sources = dedupe([...config.sources, ...res.filePaths]);
  saveConfig();
  rewatch();
  return state();
});

ipcMain.handle('sources:downloads', () => {
  config.sources = dedupe([...config.sources, app.getPath('downloads')]);
  saveConfig();
  rewatch();
  return state();
});

ipcMain.handle('app:reset', () => {
  config = { sources: [], installToken: config.installToken, glass: cleanGlass(null), theme: 'system' };
  nativeTheme.themeSource = 'system';
  saveConfig();
  rewatch();
  lastScanSig = null;
  applyWindowMaterial();
  if (win) setImmediate(() => win.webContents.reload());
  return true;
});

ipcMain.handle('sources:remove', (_e, p) => {
  config.sources = config.sources.filter(s => norm(s) !== norm(p));
  saveConfig();
  rewatch();
  return state();
});

ipcMain.handle('duplicates', async (_e, paths) => {
  const files = allowedList(paths).map(p => lastItems.get(p)).filter(Boolean);
  let last = 0;
  return findDuplicates(files, (done, total) => {
    const now = Date.now();
    if (now - last > 120 || done === total) { last = now; notify('duplicates:progress', { done, total }); }
  });
});

let updater = null;
let updateState = { state: 'idle' };

function setUpdate(next) {
  updateState = next;
  notify('update', updateState);
}

function setupUpdater() {
  if (DEV) return;
  try { updater = require('electron-updater').autoUpdater; } catch { return; }
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => { if (updateState.state !== 'downloading') setUpdate({ state: 'checking' }); });
  updater.on('update-available', (info) => setUpdate({ state: 'available', version: info.version }));
  updater.on('update-not-available', () => setUpdate({ state: 'none' }));
  updater.on('download-progress', (p) => setUpdate({ state: 'downloading', version: updateState.version, percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (info) => setUpdate({ state: 'ready', version: info.version }));
  updater.on('error', (err) => setUpdate({ state: 'error', message: String((err && err.message) || err).slice(0, 200) }));
  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000);
  setInterval(check, 6 * 60 * 60 * 1000);
}

ipcMain.handle('update:check', async () => {
  if (!updater) return { state: 'unsupported' };
  try { await updater.checkForUpdates(); } catch {}
  return updateState;
});

ipcMain.handle('update:download', async () => {
  if (!updater || updateState.state !== 'available') return updateState;
  setUpdate({ state: 'downloading', version: updateState.version, percent: 0 });
  updater.downloadUpdate().catch((err) => setUpdate({ state: 'error', message: String((err && err.message) || err) }));
  return updateState;
});

ipcMain.handle('update:install', () => {
  if (!updater || updateState.state !== 'ready') return;
  for (const w of watchers.values()) { try { w.close(); } catch {} }
  watchers.clear();
  watchFolder(null);
  app.removeAllListeners('window-all-closed');
  setImmediate(() => updater.quitAndInstall(true, true));
});

ipcMain.handle('theme:set', (_e, t) => {
  config.theme = ['system', 'light', 'dark'].includes(t) ? t : 'system';
  nativeTheme.themeSource = config.theme;
  saveConfig();
  return config.theme;
});

ipcMain.handle('glass:set', (_e, g) => {
  config.glass = cleanGlass(g);
  saveConfig();
  applyWindowMaterial();
  return config.glass;
});

ipcMain.handle('legacy:restore', async () => {
  const result = await legacy.restoreAndRemove();
  scheduleChanged();
  return { ...result, legacy: legacy.detect() };
});

ipcMain.on('drag', async (e, paths) => {
  const list = allowedList(paths).filter(p => lastItems.has(p));
  if (!list.length) return;
  let icon = null;
  try {
    const thumb = await thumbnail(list[0], 96);
    if (thumb) icon = nativeImage.createFromBuffer(thumb.data).resize({ width: 64 });
  } catch {}
  if (!icon || icon.isEmpty()) icon = nativeImage.createFromPath(ICON).resize({ width: 48 });
  e.sender.startDrag({ file: list[0], files: list, icon });
});

function watchSource() {
  if (!DEV) return;
  const root = path.join(__dirname, '..');
  let pending = null;
  let timer = null;
  const schedule = (kind) => {
    if (pending !== 'restart') pending = kind;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const action = pending;
      pending = null;
      if (action === 'restart') { app.relaunch(); app.exit(0); }
      else if (win && !win.isDestroyed()) win.webContents.reloadIgnoringCache();
    }, 500);
  };
  try { fs.watch(path.join(root, 'renderer'), { recursive: true }, () => schedule('reload')); } catch {}
  try { fs.watch(path.join(root, 'main'), { recursive: true }, () => schedule('restart')); } catch {}
}

nativeTheme.on('updated', () => {
  if (!win) return;
  const c = themeColors();
  try { win.setTitleBarOverlay(overlayFor(c)); } catch {}
  if (!glassOn()) win.setBackgroundColor(c.bg);
  notify('theme', { accent: accent() });
});

if (isWin) {
  try {
    systemPreferences.on('accent-color-changed', () => notify('theme', { accent: accent() }));
  } catch {}
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  config = loadConfig();
  nativeTheme.themeSource = config.theme;
  readFreshInstall();
  registerProtocol();
  rewatch();
  createWindow();
  watchSource();
  setTimeout(pruneDisk, 15000);
  setupUpdater();
});

app.on('window-all-closed', () => app.quit());
