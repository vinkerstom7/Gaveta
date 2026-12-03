const { app, BrowserWindow, ipcMain, shell, nativeImage, nativeTheme, protocol, net, dialog, clipboard, systemPreferences, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const { GROUPS, CATEGORIES } = require('./categories');
const { scanFolder, findDuplicates, statItem, isNoise, mapLimit, extOf } = require('./scanner');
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
  return { sources: dedupe(sources), topics: cleanTopics(data.topics), projectsRoot: typeof data.projectsRoot === 'string' && data.projectsRoot ? data.projectsRoot : null, installToken: typeof data.installToken === 'string' ? data.installToken : null, glass: cleanGlass(data.glass), theme: ['system', 'light', 'dark'].includes(data.theme) ? data.theme : 'system' };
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

function allowedRoots() {
  return config.projectsRoot ? [...config.sources, config.projectsRoot] : config.sources;
}

function isAllowed(p) {
  if (typeof p !== 'string' || !p) return false;
  const target = norm(p);
  return allowedRoots().some(s => {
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
    topics: topicsState(),
    projectsRoot: config.projectsRoot,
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

const BAD_CHARS = isWin ? /[<>:"/\\|?*\u0000-\u001f]/ : /[/\u0000]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function cleanName(n) {
  if (typeof n !== 'string') return null;
  let name = n.trim();
  if (isWin) name = name.replace(/[. ]+$/, '');
  if (!name || name === '.' || name === '..' || name.length > 255 || BAD_CHARS.test(name)) return null;
  if (isWin && RESERVED.test(name)) return null;
  return name;
}

function isSourceRoot(p) {
  return config.sources.some(s => norm(s) === norm(p));
}

function uniquePath(dir, name, isDir) {
  let dest = path.join(dir, name);
  if (!fs.existsSync(dest)) return dest;
  const ext = isDir ? '' : path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let i = 2; i < 10000; i++) {
    dest = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(dest)) return dest;
  }
  return null;
}

function inside(child, parent) {
  const c = norm(child), p = norm(parent);
  return c === p || c.startsWith(p + path.sep);
}

function powershell(script, env = {}) {
  return new Promise((resolve) => {
    let out = '';
    let ps;
    try {
      ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { env: { ...process.env, ...env }, windowsHide: true });
    } catch { resolve(''); return; }
    const timer = setTimeout(() => { try { ps.kill(); } catch {} }, 8000);
    ps.stdout.on('data', (d) => { out += d; });
    ps.on('error', () => { clearTimeout(timer); resolve(''); });
    ps.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}

ipcMain.handle('fs:rename', async (_e, p, newName) => {
  if (!isAllowed(p) || isSourceRoot(p)) return { error: 'denied' };
  const name = cleanName(newName);
  if (!name) return { error: 'name' };
  const dest = path.join(path.dirname(p), name);
  if (dest === p) return { path: p };
  if (norm(dest) !== norm(p) && fs.existsSync(dest)) return { error: 'exists' };
  try { await fs.promises.rename(p, dest); }
  catch (err) { return { error: ['EBUSY', 'EPERM', 'EACCES'].includes(err.code) ? 'busy' : 'fail' }; }
  retargetTopics(p, dest);
  scheduleChanged();
  return { path: dest };
});

ipcMain.handle('fs:mkdir', async (_e, dir) => {
  if (!isAllowed(dir)) return { error: 'denied' };
  const dest = uniquePath(dir, 'Nova pasta', true);
  if (!dest) return { error: 'fail' };
  try { await fs.promises.mkdir(dest); } catch { return { error: 'fail' }; }
  scheduleChanged();
  return { path: dest };
});

ipcMain.handle('fs:paste', async (_e, paths, dir, move) => {
  if (!isAllowed(dir)) return { error: 'denied', done: [], failed: 0 };
  const list = (Array.isArray(paths) ? paths : []).filter(p => typeof p === 'string' && path.isAbsolute(p)).slice(0, 5000);
  const done = [];
  let failed = 0;
  for (const src of list) {
    try {
      const st = await fs.promises.stat(src);
      if (st.isDirectory() && inside(dir, src)) { failed++; continue; }
      const doMove = move && isAllowed(src) && !isSourceRoot(src);
      if (doMove && norm(path.dirname(src)) === norm(dir)) { done.push(src); continue; }
      const dest = uniquePath(dir, path.basename(src), st.isDirectory());
      if (!dest) { failed++; continue; }
      if (doMove) {
        try { await fs.promises.rename(src, dest); }
        catch (err) {
          if (err.code !== 'EXDEV') throw err;
          await fs.promises.cp(src, dest, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
          await fs.promises.rm(src, { recursive: true, force: true });
        }
        retargetTopics(src, dest);
      } else {
        await fs.promises.cp(src, dest, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
      }
      done.push(dest);
    } catch { failed++; }
  }
  scheduleChanged();
  return { done, failed };
});

ipcMain.handle('fs:clipSet', (_e, paths) => {
  const list = allowedList(paths);
  if (!isWin || !list.length) return;
  powershell('$p = $env:GAVETA_PATHS | ConvertFrom-Json; Set-Clipboard -LiteralPath $p', { GAVETA_PATHS: JSON.stringify(list) });
});

ipcMain.handle('fs:clipGet', async () => {
  if (!isWin) return [];
  try { if (!clipboard.readBuffer('FileNameW').length) return []; } catch { return []; }
  const out = await powershell('[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }');
  return out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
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

function topicsState() {
  return config.topics.map(t => ({ id: t.id, name: t.name, color: t.color, count: t.paths.length }));
}

function retargetTopics(from, to) {
  const f = norm(from);
  let changed = false;
  for (const t of config.topics) {
    t.paths = t.paths.map(p => {
      const n = norm(p);
      if (n === f) { changed = true; return to; }
      if (n.startsWith(f + path.sep)) { changed = true; return to + p.slice(from.length); }
      return p;
    });
  }
  if (changed) saveConfig();
}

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
  config.topics = config.topics.filter(t => t.id !== id);
  saveConfig();
  return topicsState();
});

ipcMain.handle('topics:add', (_e, id, paths) => {
  const t = topicById(id);
  if (!t) return { added: 0, topics: topicsState() };
  const have = new Set(t.paths.map(norm));
  const add = allowedList(paths).filter(p => !have.has(norm(p)));
  t.paths.push(...add);
  saveConfig();
  return { added: add.length, topics: topicsState() };
});

ipcMain.handle('topics:remove', (_e, id, paths) => {
  const t = topicById(id);
  if (t) {
    const drop = new Set((Array.isArray(paths) ? paths : []).map(norm));
    t.paths = t.paths.filter(p => !drop.has(norm(p)));
    saveConfig();
  }
  return topicsState();
});

ipcMain.handle('topics:items', async (_e, id) => {
  const t = topicById(id);
  if (!t) return { ok: false, items: [] };
  const list = t.paths.filter(isAllowed);
  const items = (await mapLimit(list, 32, (p) => statItem(p, path.dirname(p)))).filter(Boolean);
  for (const it of items) lastItems.set(it.path, it);
  return { ok: true, items };
});

const ICON_NAMES = ['pack_icon.png', 'icon.png', 'logo.png', 'icon.jpg', 'logo.jpg', 'app.png', 'favicon.png'];
const IMG_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

async function readDirSafe(dir) {
  try { return await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return []; }
}

async function projectInfo(full) {
  const inner = await readDirSafe(full);
  const visible = inner.filter(e => !isNoise(e.name));
  let modified = 0;
  try { modified = (await fs.promises.stat(full)).mtimeMs; } catch {}
  await mapLimit(visible.slice(0, 200), 16, async (e) => {
    try { modified = Math.max(modified, (await fs.promises.stat(path.join(full, e.name))).mtimeMs); } catch {}
  });

  let iconPath = null;
  const findIn = (entries, dir) => {
    for (const n of ICON_NAMES) {
      const hit = entries.find(e => e.isFile() && e.name.toLowerCase() === n);
      if (hit) return path.join(dir, hit.name);
    }
    return null;
  };
  iconPath = findIn(inner, full);
  if (!iconPath) {
    for (const d of visible.filter(e => e.isDirectory()).slice(0, 24)) {
      const sub = path.join(full, d.name);
      iconPath = findIn(await readDirSafe(sub), sub);
      if (iconPath) break;
    }
  }
  if (!iconPath) {
    const img = visible.find(e => e.isFile() && IMG_EXT.has(extOf(e.name)));
    if (img) iconPath = path.join(full, img.name);
  }

  let desc = '';
  const readme = inner.find(e => e.isFile() && /^readme(\.md|\.txt)?$/i.test(e.name));
  if (readme) {
    try {
      const fh = await fs.promises.open(path.join(full, readme.name), 'r');
      const buf = Buffer.alloc(8192);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      await fh.close();
      const line = buf.toString('utf8', 0, bytesRead).split(/\r?\n/).map(l => l.trim())
        .find(l => l && !/^(#|!\[|\[!|<|---|===|```|\|)/.test(l));
      if (line) desc = line.replace(/\*\*|__|`|\[([^\]]*)\]\([^)]*\)/g, '$1').slice(0, 160);
    } catch {}
  }

  return {
    path: full,
    name: path.basename(full),
    count: visible.length,
    modified,
    git: inner.some(e => e.name === '.git'),
    icon: iconPath,
    desc
  };
}

ipcMain.handle('projects:list', async () => {
  const root = config.projectsRoot;
  if (!root) return { root: null, ok: true, items: [] };
  let entries;
  try { entries = await fs.promises.readdir(root, { withFileTypes: true }); }
  catch { return { root, ok: false, items: [] }; }
  const dirs = entries.filter(e => e.isDirectory() && !isNoise(e.name)).slice(0, 120);
  const items = await mapLimit(dirs, 6, (e) => projectInfo(path.join(root, e.name)));
  items.sort((a, b) => b.modified - a.modified);
  return { root, ok: true, items };
});

ipcMain.handle('projects:setRoot', async (_e, clear) => {
  if (clear) { config.projectsRoot = null; saveConfig(); return state(); }
  const res = await dialog.showOpenDialog(win, {
    title: 'Pasta dos seus projetos',
    buttonLabel: 'Usar esta pasta',
    defaultPath: config.projectsRoot || app.getPath('documents'),
    properties: ['openDirectory']
  });
  if (!res.canceled && res.filePaths[0]) { config.projectsRoot = res.filePaths[0]; saveConfig(); }
  return state();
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
  config = { sources: [], topics: [], projectsRoot: null, installToken: config.installToken, glass: cleanGlass(null), theme: 'system' };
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
