const fs = require('fs');
const path = require('path');
const os = require('os');
const { mapLimit } = require('./scanner');

const fsp = fs.promises;
const isWin = process.platform === 'win32';
const FILETIME_EPOCH = 11644473600000;

function parseIndex(buf) {
  if (buf.length < 28) return null;
  const version = Number(buf.readBigInt64LE(0));
  const size = Number(buf.readBigInt64LE(8));
  const deleted = Number(buf.readBigInt64LE(16) / 10000n) - FILETIME_EPOCH;
  let raw;
  if (version === 2) raw = buf.toString('utf16le', 28, 28 + buf.readInt32LE(24) * 2);
  else if (version === 1) raw = buf.toString('utf16le', 24, Math.min(buf.length, 544));
  else return null;
  const end = raw.indexOf('\0');
  const original = (end >= 0 ? raw.slice(0, end) : raw).replace(/^\\\\\?\\/, '');
  return original ? { original, size, deleted } : null;
}

async function listWindowsBin(root) {
  const bin = path.join(root, '$Recycle.Bin');
  const out = [];
  let owners = [];
  try { owners = await fsp.readdir(bin); } catch { return out; }
  for (const sid of owners) {
    const dir = path.join(bin, sid);
    let names;
    try { names = await fsp.readdir(dir); } catch { continue; }
    const found = await mapLimit(names.filter((n) => /^\$I/i.test(n)), 32, async (n) => {
      try {
        const info = parseIndex(await fsp.readFile(path.join(dir, n)));
        return info && { ...info, index: path.join(dir, n), data: path.join(dir, '$R' + n.slice(2)) };
      } catch { return null; }
    });
    out.push(...found.filter(Boolean));
  }
  return out;
}

async function listLinuxTrash() {
  const base = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'Trash');
  let names;
  try { names = await fsp.readdir(path.join(base, 'info')); } catch { return []; }
  const found = await mapLimit(names.filter((n) => n.endsWith('.trashinfo')), 32, async (n) => {
    try {
      const index = path.join(base, 'info', n);
      const text = await fsp.readFile(index, 'utf8');
      const raw = /^Path=(.+)$/m.exec(text);
      const when = /^DeletionDate=(.+)$/m.exec(text);
      if (!raw) return null;
      const st = await fsp.stat(index);
      return { original: decodeURIComponent(raw[1].trim()), deleted: Math.max(when ? Date.parse(when[1]) || 0 : 0, st.mtimeMs), size: 0, index, data: path.join(base, 'files', n.slice(0, -10)) };
    } catch { return null; }
  });
  return found.filter(Boolean);
}

function sameFile(a, b) {
  return isWin ? path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase() : path.normalize(a) === path.normalize(b);
}

async function restoreAll(originals, lists = new Map()) {
  const out = { ok: [], failed: [] };
  for (const original of originals) {
    const root = isWin ? path.parse(original).root : '/';
    if (!lists.has(root)) lists.set(root, await (isWin ? listWindowsBin(root) : listLinuxTrash()));
    const entry = lists.get(root).filter((e) => sameFile(e.original, original)).sort((a, b) => b.deleted - a.deleted)[0];
    if (!entry) { out.failed.push({ path: original, error: 'gone' }); continue; }
    if (fs.existsSync(original)) { out.failed.push({ path: original, error: 'exists' }); continue; }
    try {
      await fsp.mkdir(path.dirname(original), { recursive: true });
      await fsp.rename(entry.data, original);
      await fsp.unlink(entry.index).catch(() => {});
      out.ok.push(original);
    } catch { out.failed.push({ path: original, error: 'fail' }); }
  }
  return out;
}

module.exports = { restoreAll, parseIndex, listWindowsBin, listLinuxTrash };
