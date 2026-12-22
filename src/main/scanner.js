const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { classify, previewKind } = require('./categories');

const PARTIAL = new Set(['crdownload', 'part', 'partial', 'download', 'opdownload', 'tmp', 'temp', '!ut', '!qb', 'bc!', 'aria2', 'downloading', 'filepart']);
const IGNORED = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);

function extOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

function isNoise(name) {
  const lower = name.toLowerCase();
  if (IGNORED.has(lower)) return true;
  if (lower.startsWith('~$') || lower.startsWith('.~lock') || lower.startsWith('.')) return true;
  return PARTIAL.has(extOf(lower));
}

const isWin = process.platform === 'win32';
const ROOT_SYSTEM = new Set(['system volume information', 'config.msi', 'recovery', 'documents and settings', 'msocache', 'lost+found', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log', 'dumpstack.log.tmp']);

function isSystem(dir, name) {
  const lower = name.toLowerCase();
  if (path.parse(dir).root === path.normalize(dir)) return ROOT_SYSTEM.has(lower) || lower.startsWith('$');
  return isWin && /^ntuser\.(dat|ini|pol)/.test(lower);
}

async function readable(dir) {
  try { const d = await fs.promises.opendir(dir); await d.close(); return true; } catch { return false; }
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

async function scanFolder(root) {
  let entries;
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch (err) {
    return { root, ok: false, error: err.code || 'ERRO', items: [] };
  }

  const candidates = entries.filter(e => !isNoise(e.name) && !isSystem(root, e.name) && (e.isFile() || e.isDirectory() || e.isSymbolicLink()));
  const items = await mapLimit(candidates, 32, async (e) => {
    const item = await statItem(path.join(root, e.name), root);
    if (item && item.dir && isWin && e.isSymbolicLink() && !(await readable(item.path))) return null;
    return item;
  });
  return { root, ok: true, items: items.filter(Boolean) };
}

async function statItem(full, source) {
  let st;
  try { st = await fs.promises.stat(full); } catch { return null; }
  const isDir = st.isDirectory();
  if (!isDir && !st.isFile()) return null;
  const name = path.basename(full);
  const ext = isDir ? '' : extOf(name);
  return {
    path: full,
    name,
    ext,
    dir: isDir,
    cat: classify(ext, isDir),
    preview: isDir ? null : previewKind(ext),
    size: isDir ? 0 : st.size,
    date: Math.max(st.birthtimeMs || 0, st.mtimeMs),
    modified: st.mtimeMs,
    source
  };
}

function hashFile(file) {
  return new Promise((resolve) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file, { highWaterMark: 1 << 20 });
    s.on('data', d => h.update(d));
    s.on('error', () => resolve(null));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

async function partialHash(file, size) {
  const chunk = 64 * 1024;
  if (size <= chunk * 2) return hashFile(file);
  let fd;
  try {
    fd = await fs.promises.open(file, 'r');
    const a = Buffer.alloc(chunk), b = Buffer.alloc(chunk);
    await fd.read(a, 0, chunk, 0);
    await fd.read(b, 0, chunk, size - chunk);
    return crypto.createHash('sha1').update(a).update(b).digest('hex');
  } catch {
    return null;
  } finally {
    if (fd) await fd.close().catch(() => {});
  }
}

async function findDuplicates(files, onProgress) {
  const bySize = new Map();
  for (const f of files) {
    if (f.dir || f.size < 1) continue;
    if (!bySize.has(f.size)) bySize.set(f.size, []);
    bySize.get(f.size).push(f);
  }
  const suspects = [...bySize.values()].filter(g => g.length > 1);
  const total = suspects.reduce((n, g) => n + g.length, 0);
  let done = 0;
  const groups = [];

  for (const group of suspects) {
    const byPartial = new Map();
    for (const f of group) {
      const key = await partialHash(f.path, f.size);
      done++;
      onProgress && onProgress(done, total);
      if (!key) continue;
      if (!byPartial.has(key)) byPartial.set(key, []);
      byPartial.get(key).push(f);
    }
    for (const sub of byPartial.values()) {
      if (sub.length < 2) continue;
      const byFull = new Map();
      for (const f of sub) {
        const key = sub[0].size <= 128 * 1024 ? 'same' : await hashFile(f.path);
        if (!key) continue;
        if (!byFull.has(key)) byFull.set(key, []);
        byFull.get(key).push(f);
      }
      for (const dupes of byFull.values()) {
        if (dupes.length > 1) groups.push(dupes.sort((a, b) => a.date - b.date).map(f => f.path));
      }
    }
  }
  return groups;
}

module.exports = { scanFolder, findDuplicates, statItem, isNoise, isSystem, readable, mapLimit, extOf };
