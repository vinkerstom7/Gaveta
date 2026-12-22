const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const yazl = require('yazl');
const yauzl = require('yauzl');
const { mapLimit, extOf } = require('./scanner');

const fsp = fs.promises;
const isWin = process.platform === 'win32';
const BIG_FILE = 24 * 1024 * 1024;
const CHUNK = 4 * 1024 * 1024;

const ZIP_EXTS = new Set(['zip', 'mcaddon', 'mcpack', 'mcworld', 'mctemplate', 'jar']);
const TAR_EXTS = new Set(['rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz']);
const STORED_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mkv', 'mp3', 'ogg', 'm4a', 'aac', 'zip', 'rar', '7z', 'gz', 'xz', 'mcaddon', 'mcpack', 'mcworld', 'jar', 'exe', 'msi']);

function fail(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function checkCancel(job) {
  if (job && job.signal.aborted) throw fail('CANCELLED');
}

function errorKind(err) {
  switch (err && err.code) {
    case 'CANCELLED': case 'ABORT_ERR': return 'cancelled';
    case 'ENOSPC': return 'space';
    case 'EBUSY': case 'EPERM': case 'EACCES': case 'ETXTBSY': return 'busy';
    case 'ENOENT': return 'missing';
    case 'EEXIST': case 'ENOTEMPTY': return 'exists';
    case 'ENAMETOOLONG': return 'long';
    case 'EROFS': return 'readonly';
    case 'PASSWORD': return 'password';
    case 'FORMAT': return 'format';
    default: return 'fail';
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function retryBusy(fn) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); }
    catch (err) {
      if (!isWin || attempt >= 4 || !['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err;
      await wait(60 * (attempt + 1));
    }
  }
}

function uniquePath(dir, name, isDir, taken) {
  const free = (p) => !fs.existsSync(p) && !(taken && taken.has(p.toLowerCase()));
  let dest = path.join(dir, name);
  if (free(dest)) return dest;
  const ext = isDir ? '' : path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let i = 2; i < 10000; i++) {
    dest = path.join(dir, `${base} (${i})${ext}`);
    if (free(dest)) return dest;
  }
  return null;
}

async function measure(paths, job) {
  const out = { bytes: 0, files: 0, dirs: 0 };
  const walk = async (p) => {
    checkCancel(job);
    let st;
    try { st = await fsp.lstat(p); } catch { return; }
    if (st.isSymbolicLink()) return;
    if (!st.isDirectory()) { out.files++; out.bytes += st.size; return; }
    out.dirs++;
    let names;
    try { names = await fsp.readdir(p); } catch { return; }
    await mapLimit(names, 12, (n) => walk(path.join(p, n)));
  };
  for (const p of paths) await walk(p);
  return out;
}

async function freeSpace(dir) {
  try {
    const s = await fsp.statfs(dir);
    return s.bavail * s.bsize;
  } catch { return Infinity; }
}

async function copyDownloadMark(src, dest) {
  if (!isWin) return;
  try { await fsp.writeFile(dest + ':Zone.Identifier', await fsp.readFile(src + ':Zone.Identifier')); } catch {}
}

async function copyFile(src, dest, st, job) {
  checkCancel(job);
  if (job) job.at(src);
  if (st.size < BIG_FILE) {
    await retryBusy(() => fsp.copyFile(src, dest, fs.constants.COPYFILE_EXCL));
    if (!isWin) await fsp.utimes(dest, st.atime, st.mtime).catch(() => {});
    if (job) job.add(st.size);
    return;
  }
  const input = await fsp.open(src, 'r');
  let output = null;
  let finished = false;
  try {
    output = await fsp.open(dest, 'wx', isWin ? undefined : st.mode);
    const buf = Buffer.allocUnsafe(CHUNK);
    for (;;) {
      checkCancel(job);
      const { bytesRead } = await input.read(buf, 0, CHUNK, null);
      if (!bytesRead) break;
      let off = 0;
      while (off < bytesRead) off += (await output.write(buf, off, bytesRead - off, null)).bytesWritten;
      if (job) job.add(bytesRead);
    }
    finished = true;
  } finally {
    await input.close().catch(() => {});
    if (output) await output.close().catch(() => {});
    if (output && !finished) await fsp.rm(dest, { force: true }).catch(() => {});
  }
  await copyDownloadMark(src, dest);
  await fsp.utimes(dest, st.atime, st.mtime).catch(() => {});
}

async function copyTree(src, dest, job) {
  checkCancel(job);
  const st = await fsp.lstat(src);
  if (st.isSymbolicLink()) {
    const target = await fsp.readlink(src);
    let type;
    if (isWin) type = await fsp.stat(src).then((s) => (s.isDirectory() ? 'junction' : 'file'), () => 'file');
    await fsp.symlink(target, dest, type);
    return;
  }
  if (!st.isDirectory()) { await copyFile(src, dest, st, job); return; }
  await fsp.mkdir(dest);
  const entries = await fsp.readdir(src, { withFileTypes: true });
  const files = entries.filter((e) => !e.isDirectory());
  const dirs = entries.filter((e) => e.isDirectory());
  let error = null;
  await mapLimit(files, 6, async (e) => {
    if (error) return;
    try { await copyTree(path.join(src, e.name), path.join(dest, e.name), job); } catch (err) { error = error || err; }
  });
  if (error) throw error;
  for (const e of dirs) await copyTree(path.join(src, e.name), path.join(dest, e.name), job);
  await fsp.utimes(dest, st.atime, st.mtime).catch(() => {});
}

async function copyPath(src, dest, job) {
  if (fs.existsSync(dest)) throw fail('EEXIST');
  try { await copyTree(src, dest, job); }
  catch (err) {
    await fsp.rm(dest, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw err;
  }
}

async function movePath(src, dest, job, beforeCopy) {
  checkCancel(job);
  if (job) job.at(src);
  try {
    await retryBusy(() => fsp.rename(src, dest));
    return;
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
  }
  if (beforeCopy) await beforeCopy();
  await copyPath(src, dest, job);
  await fsp.rm(src, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }).catch(() => {});
}

async function listForZip(full, rel, out, job) {
  checkCancel(job);
  const st = await fsp.lstat(full);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    const names = await fsp.readdir(full);
    if (!names.length) out.push({ rel, dir: true });
    for (const n of names) await listForZip(path.join(full, n), rel + '/' + n, out, job);
  } else if (st.isFile()) out.push({ rel, full, size: st.size, mtime: st.mtime, mode: st.mode });
}

async function compress(paths, dest, job) {
  const entries = [];
  for (const p of paths) await listForZip(p, path.basename(p), entries, job);
  if (job) job.total(entries.reduce((n, e) => n + (e.size || 0), 0));

  const zip = new yazl.ZipFile();
  const out = fs.createWriteStream(dest, { flags: 'wx' });
  let source = null;
  try {
    await new Promise((resolve, reject) => {
      const stop = (err) => { if (source) source.destroy(); out.destroy(); reject(err); };
      if (job) job.signal.addEventListener('abort', () => stop(fail('CANCELLED')), { once: true });
      out.on('error', stop);
      out.on('close', resolve);
      zip.on('error', stop);
      zip.outputStream.on('error', stop);
      zip.outputStream.pipe(out);
      for (const e of entries) {
        if (e.dir) { zip.addEmptyDirectory(e.rel); continue; }
        zip.addReadStreamLazy(e.rel, { mtime: e.mtime, mode: e.mode, compress: !STORED_EXTS.has(extOf(path.basename(e.full))) }, (cb) => {
          if (job) job.at(e.full);
          const stream = fs.createReadStream(e.full, { highWaterMark: 1 << 18 });
          source = stream;
          stream.on('error', stop);
          if (job) stream.on('data', (d) => job.add(d.length));
          stream.pause();
          cb(null, stream);
        });
      }
      zip.end();
    });
    checkCancel(job);
  } catch (err) {
    await wait(30);
    await fsp.rm(dest, { force: true, maxRetries: 3 }).catch(() => {});
    throw err;
  }
}

function openZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err) return reject(/end of central directory|not a zip|signature|multi-disk/i.test(err.message) ? fail('FORMAT') : err);
      const entries = [];
      zip.on('error', reject);
      zip.on('entry', (e) => { entries.push(e); zip.readEntry(); });
      zip.on('end', () => resolve({ zip, entries }));
      zip.readEntry();
    });
  });
}

function safeSegment(s) {
  if (!isWin) return s;
  let out = s.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(out)) out = '_' + out;
  return out || '_';
}

function planZip(entries) {
  const list = entries.map((entry) => {
    const name = entry.fileName.replace(/\\/g, '/');
    const parts = name.split('/').filter((s) => s && s !== '.');
    return { entry, dir: name.endsWith('/'), parts };
  }).filter((e) => e.parts.length && !e.parts.includes('..') && !/^(__MACOSX|\.DS_Store)$/i.test(e.parts[0]));
  const tops = new Set(list.map((e) => e.parts[0]));
  const wrapped = tops.size === 1 && list.some((e) => e.dir || e.parts.length > 1) && list.every((e) => e.dir || e.parts.length > 1);
  return { list, root: wrapped ? safeSegment([...tops][0]) : null };
}

function writeEntry(zip, entry, target, job) {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err) return reject(err);
      const out = fs.createWriteStream(target);
      const stop = (e) => { stream.destroy(); out.destroy(); reject(e); };
      const onAbort = () => stop(fail('CANCELLED'));
      if (job) job.signal.addEventListener('abort', onAbort, { once: true });
      out.on('error', stop);
      stream.on('error', stop);
      if (job) stream.on('data', (d) => job.add(d.length));
      out.on('close', () => { if (job) job.signal.removeEventListener('abort', onAbort); resolve(); });
      stream.pipe(out);
    });
  });
}

async function extractZip(file, dir, fallbackName, job) {
  const { zip, entries } = await openZip(file);
  let dest = null;
  try {
    if (entries.some((e) => e.generalPurposeBitFlag & 1)) throw fail('PASSWORD');
    const { list, root } = planZip(entries);
    const total = list.reduce((n, e) => n + (e.dir ? 0 : e.entry.uncompressedSize), 0);
    if (await freeSpace(dir) < total) throw fail('ENOSPC');
    if (job) job.total(total);
    dest = uniquePath(dir, root || fallbackName, true);
    if (!dest) throw fail('EEXIST');
    await fsp.mkdir(dest);
    const made = new Set([dest]);
    const base = path.resolve(dest);
    for (const e of list) {
      checkCancel(job);
      const rel = (root ? e.parts.slice(1) : e.parts).map(safeSegment);
      if (!rel.length) continue;
      const target = path.join(base, ...rel);
      const folder = e.dir ? target : path.dirname(target);
      if (!made.has(folder)) { await fsp.mkdir(folder, { recursive: true }); made.add(folder); }
      if (e.dir) continue;
      if (job) job.at(target);
      await writeEntry(zip, e.entry, target, job);
      const when = e.entry.getLastModDate();
      if (when && !Number.isNaN(when.getTime())) await fsp.utimes(target, when, when).catch(() => {});
    }
    return dest;
  } catch (err) {
    if (dest) await fsp.rm(dest, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw err;
  } finally {
    zip.close();
  }
}

async function extractTar(file, dir, name, job) {
  const dest = uniquePath(dir, name, true);
  if (!dest) throw fail('EEXIST');
  const tmp = dest + '.gaveta-tmp';
  await fsp.mkdir(dest);
  try {
    await new Promise((resolve, reject) => {
      const child = execFile(isWin ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', file, '-C', dest],
        { windowsHide: true, maxBuffer: 1 << 24 }, (err, _out, stderr) => {
          if (!err) return resolve();
          if (job && job.signal.aborted) return reject(fail('CANCELLED'));
          reject(/passphrase|encrypt/i.test(stderr || '') ? fail('PASSWORD') : fail('FORMAT'));
        });
      if (job) job.signal.addEventListener('abort', () => child.kill(), { once: true });
    });
    const inner = await fsp.readdir(dest, { withFileTypes: true });
    if (inner.length === 1 && inner[0].isDirectory()) {
      await fsp.rename(dest, tmp);
      const final = uniquePath(dir, inner[0].name, true);
      await fsp.rename(path.join(tmp, inner[0].name), final);
      await fsp.rmdir(tmp).catch(() => {});
      return final;
    }
    return dest;
  } catch (err) {
    await wait(30);
    for (const p of [dest, tmp]) await fsp.rm(p, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw err;
  }
}

async function extract(file, dir, job) {
  const base = path.basename(file);
  const ext = extOf(base);
  const name = base.slice(0, base.length - path.extname(base).length).replace(/\.tar$/i, '') || 'Extraído';
  if (ZIP_EXTS.has(ext)) return extractZip(file, dir, name, job);
  if (TAR_EXTS.has(ext)) return extractTar(file, dir, name, job);
  throw fail('FORMAT');
}

module.exports = { copyPath, movePath, measure, freeSpace, uniquePath, compress, extract, errorKind, ZIP_EXTS, TAR_EXTS };
