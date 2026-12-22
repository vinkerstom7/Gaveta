const { app, BrowserWindow, ipcMain, shell, nativeImage, nativeTheme, protocol, net, dialog, clipboard, systemPreferences, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawn, execFile } = require('child_process');
const { GROUPS, CATEGORIES } = require('./categories');
const { scanFolder, findDuplicates, statItem, isNoise, isSystem, mapLimit } = require('./scanner');
const legacy = require('./legacy');
const files = require('./files');
const jobs = require('./jobs');
const history = require('./history');
const { listDrives, loadLabels, childFolders } = require('./drives');

const isWin = process.platform === 'win32';
const MICA = isWin && parseInt(require('os').release().split('.')[2] || '0', 10) >= 22000;
const DEV = !__dirname.includes('.asar');
const APP_VERSION = (() => { try { return require('../../package.json').version; } catch { return app.getVersion(); } })();
const LOG = DEV ? path.join(__dirname, '..', '..', 'debug.log') : path.join(app.getPath('userData'), 'gaveta.log');
try { if (fs.statSync(LOG).size > 512 * 1024) fs.renameSync(LOG, LOG + '.old'); } catch {}
function log(...args) {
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

process.on('uncaughtException', (err) => log('erro', err));
process.on('unhandledRejection', (err) => log('promessa', err instanceof Error ? err : String(err)));

const PRIMARY = app.requestSingleInstanceLock();
if (!PRIMARY) app.quit();

let win = null;
let config = null;
let lastItems = new Map();
const watchers = new Map();
const thumbCache = new Map();
const THUMB_CACHE_MAX = 3000;

const configPath = () => path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  let data = {};
  for (const file of [configPath(), configPath() + '.bak']) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      data = JSON.parse(text) || {};
      if (file === configPath()) fs.writeFileSync(file + '.bak', text);
      break;
    } catch {}
  }
  const sources = Array.isArray(data.sources) ? data.sources.filter(s => typeof s === 'string' && s.length) : [];
  return { sources: dedupe(sources), topics: cleanTopics(data.topics), projects: loadProjects(data), projectColors: cleanColors(data.projectColors), installToken: typeof data.installToken === 'string' ? data.installToken : null, glass: cleanGlass(data.glass), theme: ['system', 'light', 'dark'].includes(data.theme) ? data.theme : 'system' };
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

function loadProjects(data) {
  if (Array.isArray(data.projects)) return dedupe(data.projects.filter(p => typeof p === 'string' && path.isAbsolute(p)));
  if (typeof data.projectsRoot !== 'string' || !data.projectsRoot) return [];
  try {
    return fs.readdirSync(data.projectsRoot, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => path.join(data.projectsRoot, e.name));
  } catch { return []; }
}

const FOLDER_COLORS = ['amarelo', 'azul', 'verde', 'roxo', 'rosa', 'laranja', 'vermelho', 'cinza'];

function cleanColors(map) {
  const out = {};
  if (map && typeof map === 'object') for (const [k, v] of Object.entries(map)) if (FOLDER_COLORS.includes(v)) out[k] = v;
  return out;
}

const TOPIC_COLORS = ['blue', 'purple', 'pink', 'orange', 'green', 'teal', 'yellow', 'red'];

function cleanTopics(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.filter(t => t && typeof t.id === 'string' && typeof t.name === 'string' && t.name.trim() && !seen.has(t.id) && seen.add(t.id))
    .slice(0, 200)
    .map(t => ({
      id: t.id,
      name: t.name.trim().slice(0, 80),
      color: TOPIC_COLORS.includes(t.color) ? t.color : 'blue',
      paths: Array.isArray(t.paths) ? [...new Set(t.paths.filter(p => typeof p === 'string' && path.isAbsolute(p)))].slice(0, 20000) : []
    }));
}

function cleanGlass(g) {
  const material = g && MATERIALS[g.material] ? g.material : 'off';
  const level = g && [1, 2, 3].includes(g.level) ? g.level : 2;
  return { material, level };
}

let topicPaths = null;

function saveConfig() {
  topicPaths = null;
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

const visitedRoots = new Set();

function allowedRoots() {
  return [...config.sources, ...config.projects, ...visitedRoots];
}

function allowVisit(dir) {
  if (!isAllowed(dir)) visitedRoots.add(dir);
}

function isAllowed(p) {
  if (typeof p !== 'string' || !p) return false;
  const target = norm(p);
  if (allowedRoots().some(s => within(target, norm(s)))) return true;
  if (!topicPaths) topicPaths = new Set(config.topics.flatMap(t => t.paths.map(norm)));
  return topicPaths.has(target);
}

function within(target, root) {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function inside(child, parent) {
  return within(norm(child), norm(parent));
}

function isSourceRoot(p) {
  return config.sources.some(s => norm(s) === norm(p));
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

function pauseWatchers(paths) {
  let paused = false;
  for (const p of paths) {
    for (const [root, w] of watchers) {
      if (!inside(root, p)) continue;
      try { w.close(); } catch {}
      watchers.delete(root);
      paused = true;
    }
    if (folderWatcher && watchedFolder && inside(watchedFolder, p)) { watchFolder(null); paused = true; }
  }
  return () => { if (paused) rewatch(); };
}

function moved(p, from, to) {
  const n = norm(p), f = norm(from);
  if (n === f) return to;
  return within(n, f) ? path.join(to, path.relative(from, p)) : null;
}

function retarget(from, to) {
  let changed = false;
  const swap = (list) => list.map(p => { const next = moved(p, from, to); if (next) changed = true; return next || p; });
  for (const t of config.topics) t.paths = swap(t.paths);
  config.projects = swap(config.projects);
  const before = config.sources;
  config.sources = swap(config.sources);
  for (const p of Object.keys(config.projectColors)) {
    const next = moved(p, from, to);
    if (next) { config.projectColors[next] = config.projectColors[p]; delete config.projectColors[p]; changed = true; }
  }
  for (const p of [...visitedRoots]) { const next = moved(p, from, to); if (next) { visitedRoots.delete(p); visitedRoots.add(next); } }
  if (before.some((p, i) => p !== config.sources[i])) { lastScanSig = null; rewatch(); }
  if (changed) saveConfig();
  notify('renamed', { from, to });
  if (changed) notifyConfig();
}

function notifyConfig() {
  notify('config', { sources: config.sources, projects: config.projects, projectColors: config.projectColors, topics: topicsState() });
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

function stampOf(file) {
  const item = lastItems.get(file);
  return item ? `${item.size}|${Math.round(item.modified)}` : '';
}

function diskKey(file, size) {
  const stamp = stampOf(file);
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
  const key = file + '|' + size + '|' + stampOf(file);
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
    if (!isAllowed(file)) { if (DEV) log('denied', file); return new Response('', { status: 403 }); }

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
  win.on('close', (e) => {
    if (!jobs.busy()) return;
    const pick = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Continuar', 'Cancelar e fechar'],
      defaultId: 0,
      cancelId: 0,
      title: 'Gaveta',
      message: 'Ainda tem uma tarefa em andamento',
      detail: 'Se fechar agora, ela é cancelada. O que já terminou continua no lugar.'
    });
    e.preventDefault();
    if (pick !== 1) return;
    jobs.cancelAll();
    const leave = () => { if (jobs.busy()) setTimeout(leave, 80); else if (win) win.close(); };
    leave();
  });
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
    topics: topicsState(),
    projects: config.projects,
    projectColors: config.projectColors,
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
let watchedFolder = null;
function watchFolder(dir) {
  if (folderWatcher) { try { folderWatcher.close(); } catch {} folderWatcher = null; }
  watchedFolder = null;
  if (!dir || isSourceRoot(dir)) return;
  try {
    const w = fs.watch(dir, { persistent: false }, scheduleChanged);
    folderWatcher = w;
    watchedFolder = dir;
    w.on('error', () => {
      try { w.close(); } catch {}
      if (folderWatcher === w) { folderWatcher = null; watchedFolder = null; }
      scheduleChanged();
    });
  } catch {}
}

let folderSeq = 0;
ipcMain.handle('scanFolder', async (_e, dir) => {
  if (!isAllowed(dir)) return { ok: false, error: 'DENIED', items: [] };
  const seq = ++folderSeq;
  const r = await scanFolder(dir);
  for (const it of r.items) lastItems.set(it.path, it);
  if (seq === folderSeq && !(r.ok && watchedFolder === dir)) watchFolder(r.ok ? dir : null);
  return r;
});

ipcMain.handle('unwatchFolder', () => { folderSeq++; watchFolder(null); });

ipcMain.handle('open', async (_e, paths) => {
  const list = allowedList(paths).slice(0, 12);
  const errors = [];
  for (const p of list) {
    let dir = false;
    try { dir = (await fs.promises.stat(p)).isDirectory(); } catch {}
    if (dir) { openInExplorer(p); continue; }
    const err = await shell.openPath(p);
    if (err) errors.push(p);
  }
  return { errors };
});

ipcMain.handle('reveal', (_e, p) => {
  if (isAllowed(p)) shell.showItemInFolder(p);
});

function openInExplorer(p) {
  if (!isWin) return shell.openPath(p);
  try { spawn('explorer.exe', [`"${p}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref(); } catch {}
}

ipcMain.handle('openFolder', (_e, p) => {
  if (isAllowed(p)) return openInExplorer(p);
});

ipcMain.handle('copyPaths', (_e, paths) => {
  const list = allowedList(paths);
  if (list.length) clipboard.writeText(list.join(isWin ? '\r\n' : '\n'));
  return list.length;
});

ipcMain.handle('fs:openWith', (_e, p) => {
  if (!isWin || !isAllowed(p)) return;
  try { spawn('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', p], { detached: true, stdio: 'ignore' }).unref(); } catch {}
});

ipcMain.handle('fs:props', async (_e, paths) => {
  const list = allowedList(paths).slice(0, 500);
  const out = { items: [], size: 0, files: 0, dirs: 0, partial: false };
  let budget = 20000;
  const walk = async (dir) => {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (--budget < 0) { out.partial = true; return; }
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { out.dirs++; await walk(full); }
      else if (e.isFile()) { out.files++; try { out.size += (await fs.promises.stat(full)).size; } catch {} }
    }
  };
  for (const p of list) {
    try {
      const st = await fs.promises.stat(p);
      out.items.push({ path: p, dir: st.isDirectory(), size: st.size, created: st.birthtimeMs, modified: st.mtimeMs });
      if (st.isDirectory()) await walk(p);
      else { out.files++; out.size += st.size; }
    } catch {}
  }
  return out;
});

const topicCounts = new Map();

function topicsState() {
  return config.topics.map(t => {
    const known = topicCounts.get(t.id);
    return { id: t.id, name: t.name, color: t.color, count: known && known.of === t.paths.length ? known.found : t.paths.length };
  });
}

function shiftCount(t, by) {
  const known = topicCounts.get(t.id);
  if (known) topicCounts.set(t.id, { of: t.paths.length, found: Math.max(0, known.found + by) });
}

function dropFromTopics(p) {
  const dropped = [];
  for (const t of config.topics) {
    const gone = t.paths.filter(x => inside(x, p));
    if (!gone.length) continue;
    t.paths = t.paths.filter(x => !gone.includes(x));
    shiftCount(t, -gone.length);
    dropped.push({ id: t.id, paths: gone });
  }
  if (dropped.length) { saveConfig(); notifyConfig(); }
  return dropped;
}

function addToTopics(list) {
  for (const { id, paths } of list) {
    const t = topicById(id);
    if (!t) continue;
    const have = new Set(t.paths.map(norm));
    const back = paths.filter(p => !have.has(norm(p)));
    t.paths.push(...back);
    shiftCount(t, back.length);
  }
  saveConfig();
  notifyConfig();
}

function setTopic(id, value, index) {
  const at = config.topics.findIndex(t => t.id === id);
  if (!value) config.topics = config.topics.filter(t => t.id !== id);
  else if (at >= 0) config.topics[at] = { ...value, paths: [...value.paths] };
  else config.topics.splice(Math.min(index, config.topics.length), 0, { ...value, paths: [...value.paths] });
  saveConfig();
  notifyConfig();
}

const copyTopic = (t) => ({ ...t, paths: [...t.paths] });

const topicById = (id) => config.topics.find(t => t.id === id);

ipcMain.handle('topics:create', (_e, name, paths) => {
  const clean = typeof name === 'string' ? name.trim().slice(0, 80) : '';
  if (!clean) return { error: 'name', topics: topicsState() };
  const used = new Set(config.topics.map(t => t.color));
  const color = TOPIC_COLORS.find(c => !used.has(c)) || TOPIC_COLORS[config.topics.length % TOPIC_COLORS.length];
  const t = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: clean, color, paths: allowedList(paths) };
  config.topics.push(t);
  saveConfig();
  return { id: t.id, topics: topicsState() };
});

ipcMain.handle('topics:update', (_e, id, patch) => {
  const t = topicById(id);
  if (t && patch) {
    if (typeof patch.name === 'string' && patch.name.trim()) t.name = patch.name.trim().slice(0, 80);
    if (TOPIC_COLORS.includes(patch.color)) t.color = patch.color;
    saveConfig();
  }
  return topicsState();
});

ipcMain.handle('topics:delete', (_e, id) => {
  const index = config.topics.findIndex(t => t.id === id);
  if (index < 0) return { topics: topicsState(), undo: null };
  const [gone] = config.topics.splice(index, 1);
  saveConfig();
  return { topics: topicsState(), undo: history.record(`excluir o tópico ${gone.name}`, [{ t: 'topic', id, before: gone, after: null, index }]) };
});

ipcMain.handle('topics:add', (_e, id, paths) => {
  const t = topicById(id);
  if (!t) return { added: 0, topics: topicsState() };
  const have = new Set(t.paths.map(norm));
  const add = (Array.isArray(paths) ? paths : []).filter(p => (isAllowed(p) || fileApi.isGranted(p)) && !have.has(norm(p))).slice(0, 5000);
  t.paths.push(...add);
  shiftCount(t, add.length);
  saveConfig();
  return { added: add.length, topics: topicsState() };
});

ipcMain.handle('topics:remove', (_e, id, paths) => {
  const t = topicById(id);
  if (!t) return { topics: topicsState(), undo: null };
  const before = copyTopic(t);
  const drop = new Set((Array.isArray(paths) ? paths : []).map(norm));
  t.paths = t.paths.filter(p => !drop.has(norm(p)));
  saveConfig();
  const n = before.paths.length - t.paths.length;
  shiftCount(t, -n);
  return { topics: topicsState(), undo: n ? history.record(`tirar ${n === 1 ? '1 item' : n + ' itens'} de ${t.name}`, [{ t: 'topic', id, before, after: copyTopic(t), index: config.topics.indexOf(t) }]) : null };
});

ipcMain.handle('topics:check', async () => {
  for (const t of config.topics) {
    const found = await mapLimit(t.paths, 32, (p) => fs.promises.access(p).then(() => 1, () => 0));
    topicCounts.set(t.id, { of: t.paths.length, found: found.reduce((n, x) => n + x, 0) });
  }
  return topicsState();
});

ipcMain.handle('topics:items', async (_e, id) => {
  const t = topicById(id);
  if (!t) return { ok: false, items: [] };
  const list = t.paths.filter(isAllowed);
  const items = (await mapLimit(list, 32, (p) => statItem(p, path.dirname(p)))).filter(Boolean);
  for (const it of items) lastItems.set(it.path, it);
  topicCounts.set(id, { of: t.paths.length, found: items.length });
  return { ok: true, items, topics: topicsState() };
});

async function projectInfo(full) {
  let entries;
  try { entries = await fs.promises.readdir(full, { withFileTypes: true }); }
  catch { return { path: full, name: path.basename(full), ok: false, count: 0, modified: 0 }; }
  const visible = entries.filter(e => !isNoise(e.name));
  let modified = 0;
  try { modified = (await fs.promises.stat(full)).mtimeMs; } catch {}
  await mapLimit(visible.slice(0, 200), 16, async (e) => {
    try { modified = Math.max(modified, (await fs.promises.stat(path.join(full, e.name))).mtimeMs); } catch {}
  });
  return { path: full, name: path.basename(full), ok: true, count: visible.length, modified };
}

ipcMain.handle('projects:list', async () => {
  return mapLimit(config.projects, 6, projectInfo);
});

ipcMain.handle('projects:add', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Adicionar projeto',
    buttonLabel: 'Adicionar',
    defaultPath: app.getPath('documents'),
    properties: ['openDirectory', 'multiSelections']
  });
  if (!res.canceled && res.filePaths.length) {
    config.projects = dedupe([...config.projects, ...res.filePaths]);
    saveConfig();
  }
  return state();
});

ipcMain.handle('projects:addPath', (_e, p) => {
  try {
    if (typeof p === 'string' && path.isAbsolute(p) && fs.statSync(p).isDirectory()) {
      config.projects = dedupe([...config.projects, path.normalize(p)]);
      saveConfig();
    }
  } catch {}
  return state();
});

ipcMain.handle('projects:remove', (_e, p) => {
  config.projects = config.projects.filter(x => norm(x) !== norm(p));
  delete config.projectColors[p];
  saveConfig();
  return state();
});

ipcMain.handle('projects:color', (_e, p, color) => {
  if (config.projects.some(x => norm(x) === norm(p))) {
    if (FOLDER_COLORS.includes(color) && color !== 'amarelo') config.projectColors[p] = color;
    else delete config.projectColors[p];
    saveConfig();
  }
  return state();
});

ipcMain.handle('projects:reorder', (_e, order) => {
  if (Array.isArray(order)) {
    const byKey = new Map(config.projects.map(p => [norm(p), p]));
    const next = order.map(p => byKey.get(norm(String(p)))).filter(Boolean);
    for (const p of config.projects) if (!next.includes(p)) next.push(p);
    config.projects = [...new Set(next)];
    saveConfig();
  }
  return state();
});

ipcMain.handle('openCode', (_e, p) => {
  if (!isAllowed(p)) return false;
  const url = p.replace(/\\/g, '/').split('/').map((part, i) => (i === 0 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part))).join('/');
  return shell.openExternal('vscode://file/' + url.replace(/^\//, '')).then(() => true, () => false);
});

const PLACE_ALIASES = {
  downloads: 'downloads', download: 'downloads',
  documentos: 'documents', documents: 'documents',
  'área de trabalho': 'desktop', 'area de trabalho': 'desktop', desktop: 'desktop',
  imagens: 'pictures', pictures: 'pictures', fotos: 'pictures',
  vídeos: 'videos', videos: 'videos', músicas: 'music', musicas: 'music', music: 'music'
};

function expandPath(input) {
  let s = String(input || '').trim().replace(/^"(.*)"$/, '$1');
  if (!s) return null;
  const alias = PLACE_ALIASES[s.toLowerCase()];
  if (alias) return app.getPath(alias);
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(app.getPath('home'), s.slice(1));
  s = s.replace(/%([^%]+)%/g, (m, k) => process.env[k] ?? process.env[k.toUpperCase()] ?? m);
  if (isWin && /^[a-z]:$/i.test(s)) s += '\\';
  return path.isAbsolute(s) ? path.normalize(s) : null;
}

ipcMain.handle('nav:resolve', async (_e, input) => {
  const p = expandPath(input);
  if (!p) return { error: 'invalid' };
  let st;
  try { st = await fs.promises.stat(p); } catch { return { error: 'missing' }; }
  if (st.isDirectory()) { allowVisit(p); return { dir: p }; }
  const dir = path.dirname(p);
  allowVisit(dir);
  return { dir, file: p };
});

ipcMain.handle('nav:complete', async (_e, input) => {
  const raw = String(input || '');
  const p = expandPath(raw);
  if (!p) return [];
  const endsSep = /[\\/]$/.test(raw);
  const dir = endsSep ? p : path.dirname(p);
  const prefix = endsSep ? '' : path.basename(p).toLowerCase();
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter(e => e.isDirectory() && !isSystem(dir, e.name) && e.name.toLowerCase().startsWith(prefix))
    .map(e => path.join(dir, e.name))
    .sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }))
    .slice(0, 12);
});

ipcMain.handle('nav:allow', (_e, dir) => {
  if (typeof dir === 'string' && path.isAbsolute(dir)) {
    try { if (fs.statSync(dir).isDirectory()) allowVisit(dir); } catch {}
  }
});

ipcMain.handle('nav:children', (_e, dir) => (typeof dir === 'string' && path.isAbsolute(dir) ? childFolders(dir) : null));

ipcMain.handle('nav:drives', async () => {
  const list = await listDrives();
  loadLabels(list).then(async (changed) => { if (changed) notify('drives', await listDrives()); }).catch(() => {});
  return list;
});

const SHELL_KEYS = ['HKCU\\Software\\Classes\\Directory\\shell', 'HKCU\\Software\\Classes\\Drive\\shell'];

function reg(args) {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true }, (err, stdout) => resolve({ ok: !err, out: String(stdout || '') }));
  });
}

async function isDefaultFolderApp() {
  if (!isWin) return false;
  const r = await reg(['query', SHELL_KEYS[0], '/ve']);
  return r.ok && /REG_SZ\s+gaveta\s*$/im.test(r.out);
}

async function setDefaultFolderApp(on) {
  if (!isWin || DEV) return false;
  const exe = process.execPath;
  for (const key of SHELL_KEYS) {
    if (on) {
      await reg(['add', `${key}\\gaveta`, '/ve', '/d', 'Abrir na Gaveta', '/f']);
      await reg(['add', `${key}\\gaveta`, '/v', 'Icon', '/d', exe, '/f']);
      await reg(['add', `${key}\\gaveta\\command`, '/ve', '/d', `"${exe}" "%1"`, '/f']);
      await reg(['add', key, '/ve', '/d', 'gaveta', '/f']);
    } else {
      const cur = await reg(['query', key, '/ve']);
      if (cur.ok && /REG_SZ\s+gaveta\s*$/im.test(cur.out)) await reg(['delete', key, '/ve', '/f']);
      await reg(['delete', `${key}\\gaveta`, '/f']);
    }
  }
  return isDefaultFolderApp();
}

ipcMain.handle('defaultApp:get', () => isDefaultFolderApp());
ipcMain.handle('defaultApp:set', (_e, on) => setDefaultFolderApp(!!on));

function folderArg(argv) {
  for (const raw of argv.slice(1)) {
    const a = raw && raw.replace(/"+$/, '').replace(/^([a-z]:)$/i, '$1\\');
    if (!a || a.startsWith('-') || !path.isAbsolute(a)) continue;
    try { if (fs.statSync(a).isDirectory()) return path.normalize(a); } catch {}
  }
  return null;
}

let pendingFolder = folderArg(process.argv);

function openFolderInApp(dir) {
  if (!dir) return;
  allowVisit(dir);
  if (win && !win.webContents.isLoading()) notify('open-folder', dir);
  else pendingFolder = dir;
}

ipcMain.handle('startFolder', () => {
  const dir = pendingFolder;
  pendingFolder = null;
  if (dir) allowVisit(dir);
  return dir;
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
  history.clear();
  config = { sources: [], topics: [], projects: [], projectColors: {}, installToken: config.installToken, glass: cleanGlass(null), theme: 'system' };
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
  if (jobs.busy()) return 'busy';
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

jobs.setSender((channel, payload) => notify(channel, payload));
ipcMain.on('job:cancel', (_e, id) => jobs.cancelJob(id));

const fileApi = files.register({ ipcMain, shell, clipboard, isAllowed, allowedList, isSourceRoot, norm, inside, scheduleChanged, retarget, dropFromTopics, addToTopics, setTopic, pauseWatchers });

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

app.on('second-instance', (_e, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  openFolderInApp(folderArg(argv));
});

app.whenReady().then(() => {
  if (!PRIMARY) return;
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
