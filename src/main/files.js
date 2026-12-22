const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { copyPath, movePath, measure, freeSpace, uniquePath, compress, extract, errorKind } = require('./fileops');
const { withJob } = require('./jobs');
const history = require('./history');

const fsp = fs.promises;
const isWin = process.platform === 'win32';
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

function countLabel(list, one, many) {
  return list.length === 1 ? `${one} ${path.basename(list[0])}` : `${many} ${list.length} itens`;
}

function runPowershell(script, env = {}) {
  return new Promise((resolve) => {
    let out = '';
    let ps;
    try {
      ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { env: { ...process.env, ...env }, windowsHide: true });
    } catch { resolve({ ok: false, out }); return; }
    const timer = setTimeout(() => { try { ps.kill(); } catch {} }, 10000);
    ps.stdout.on('data', (d) => { out += d; });
    ps.on('error', () => { clearTimeout(timer); resolve({ ok: false, out }); });
    ps.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out }); });
  });
}

const CLIP_SET = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$paths = [IO.File]::ReadAllText($env:GAVETA_LIST, [Text.Encoding]::UTF8) | ConvertFrom-Json
$files = New-Object System.Collections.Specialized.StringCollection
foreach ($p in $paths) { [void]$files.Add([string]$p) }
$data = New-Object System.Windows.Forms.DataObject
$data.SetFileDropList($files)
$effect = New-Object System.IO.MemoryStream
$effect.Write([byte[]]([byte]$env:GAVETA_EFFECT, 0, 0, 0), 0, 4)
$effect.Position = 0
$data.SetData('Preferred DropEffect', $effect)
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
`;
const CLIP_GET = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }';

function register(ctx) {
  const { ipcMain, shell, clipboard, isAllowed, allowedList, isSourceRoot, norm, inside, scheduleChanged, retarget, dropFromTopics, addToTopics, setTopic, pauseWatchers } = ctx;
  const granted = new Set();
  const grant = (p) => { if (typeof p === 'string' && path.isAbsolute(p)) { granted.add(norm(p)); if (granted.size > 20000) granted.delete(granted.values().next().value); } };
  const canMove = (p) => (isAllowed(p) || granted.has(norm(p))) && !isSourceRoot(p) && path.parse(p).root !== path.normalize(p);

  const trashItem = async (p) => {
    const resume = pauseWatchers([p]);
    try { await shell.trashItem(p); } finally { resume(); }
  };

  history.setup({ trash: trashItem, retarget, setTopic, addToTopics, dropFromTopics });

  async function sameVolume(a, b) {
    if (isWin) return path.parse(a).root.toLowerCase() === path.parse(b).root.toLowerCase();
    try { return (await fsp.lstat(a)).dev === (await fsp.stat(b)).dev; } catch { return false; }
  }

  function describe(result, ops) {
    const n = ops.filter((o) => o.t !== 'trash').length;
    return `${result.moved ? 'mover' : 'copiar'} ${n === 1 && result.done.length ? path.basename(result.done[result.done.length - 1].to) : n + ' itens'}`;
  }

  function finish(result, label, ops) {
    result.undo = history.record(label, ops);
    if (ops.length) scheduleChanged();
    return result;
  }

  async function transfer(paths, dir, { move = false, conflict = 'both' } = {}) {
    const result = { done: [], failed: [], skipped: 0, moved: 0, copied: 0, cancelled: false, undo: null };
    const seen = new Set();
    const list = paths.filter((p) => typeof p === 'string' && path.isAbsolute(p) && !seen.has(norm(p)) && seen.add(norm(p))).slice(0, 20000);
    const plan = [];
    for (const src of list) {
      let st;
      try { st = await fsp.lstat(src); } catch { result.failed.push({ path: src, error: 'missing' }); continue; }
      if (st.isDirectory() && inside(dir, src)) { result.failed.push({ path: src, error: 'inside' }); continue; }
      const doMove = !!move && canMove(src) && (move !== 'auto' || await sameVolume(src, dir));
      const here = norm(path.dirname(src)) === norm(dir);
      if (doMove && here) { result.done.push({ from: src, to: src }); continue; }
      plan.push({ src, isDir: st.isDirectory(), doMove, here });
    }
    if (!plan.length) return { result, ops: [] };

    const copying = plan.filter((x) => !x.doMove).map((x) => x.src);
    const moving = plan.filter((x) => x.doMove).map((x) => x.src);
    const title = moving.length ? countLabel(plan.map((x) => x.src), 'Movendo', 'Movendo') : countLabel(copying, 'Copiando', 'Copiando');
    const ops = [];
    const resume = pauseWatchers(moving);

    await withJob(moving.length ? 'move' : 'copy', title, async (job) => {
      try {
        if (copying.length) {
          const size = await measure(copying, job);
          if (await freeSpace(dir) < size.bytes) {
            for (const p of copying) result.failed.push({ path: p, error: 'space' });
            for (const x of plan) if (!x.doMove) x.skip = true;
          } else job.grow(size.bytes);
        }
      } catch (err) { if (errorKind(err) === 'cancelled') { result.cancelled = true; return; } }

      for (const x of plan) {
        if (x.skip) continue;
        if (job.cancelled) { result.cancelled = true; break; }
        const name = path.basename(x.src);
        const target = path.join(dir, name);
        let dest;
        let replaced = null;
        try {
          if (x.here) {
            const ext = x.isDir ? '' : path.extname(name);
            dest = uniquePath(dir, `${ext ? name.slice(0, -ext.length) : name} - Cópia${ext}`, x.isDir);
          } else if (!fs.existsSync(target)) dest = target;
          else if (conflict === 'skip') { result.skipped++; continue; }
          else if (conflict === 'replace' && !inside(x.src, target)) {
            await trashItem(target);
            replaced = { t: 'trash', path: target, topics: [] };
            dest = target;
          } else dest = uniquePath(dir, name, x.isDir);
          if (!dest) { result.failed.push({ path: x.src, error: 'exists' }); continue; }

          if (replaced) ops.push(replaced);
          if (x.doMove) {
            await movePath(x.src, dest, job, async () => {
              const size = await measure([x.src], job);
              if (await freeSpace(dir) < size.bytes) { const err = new Error('ENOSPC'); err.code = 'ENOSPC'; throw err; }
              job.grow(size.bytes);
            });
            retarget(x.src, dest);
            ops.push({ t: 'move', from: x.src, to: dest });
            result.moved++;
          } else {
            await copyPath(x.src, dest, job);
            ops.push({ t: 'create', path: dest });
            result.copied++;
          }
          result.done.push({ from: x.src, to: dest });
        } catch (err) {
          const kind = errorKind(err);
          if (replaced && ops[ops.length - 1] === replaced) {
            const back = await history.restore(target);
            if (!back) ops.pop();
          }
          if (kind === 'cancelled') { result.cancelled = true; break; }
          result.failed.push({ path: x.src, error: kind });
        }
      }
    });
    resume();
    return { result, ops };
  }

  ipcMain.handle('fs:paste', async (_e, paths, dir, opts) => {
    if (!isAllowed(dir)) return { error: 'denied' };
    const { result, ops } = await transfer(Array.isArray(paths) ? paths : [], dir, opts || {});
    return finish(result, describe(result, ops), ops);
  });

  ipcMain.handle('fs:conflicts', async (_e, paths, dir) => {
    if (!isAllowed(dir) || !Array.isArray(paths)) return [];
    return paths.filter((p) => typeof p === 'string' && path.isAbsolute(p) && norm(path.dirname(p)) !== norm(dir) && fs.existsSync(path.join(dir, path.basename(p))))
      .map((p) => path.basename(p));
  });

  ipcMain.handle('fs:duplicate', async (_e, paths) => {
    const groups = new Map();
    for (const p of allowedList(paths)) {
      const dir = path.dirname(p);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(p);
    }
    const all = { done: [], failed: [], skipped: 0, moved: 0, copied: 0, cancelled: false, undo: null };
    const ops = [];
    for (const [dir, list] of groups) {
      const { result: r, ops: made } = await transfer(list, dir, { move: false });
      ops.push(...made);
      all.done.push(...r.done);
      all.failed.push(...r.failed);
      all.copied += r.copied;
      if (r.cancelled) { all.cancelled = true; break; }
    }
    return finish(all, `duplicar ${ops.length === 1 ? path.basename(all.done[0].from) : ops.length + ' itens'}`, ops);
  });

  ipcMain.handle('fs:rename', async (_e, p, newName) => {
    if (!isAllowed(p) || isSourceRoot(p)) return { error: 'denied' };
    const name = cleanName(newName);
    if (!name) return { error: 'name' };
    const dest = path.join(path.dirname(p), name);
    if (dest === p) return { path: p };
    if (norm(dest) !== norm(p) && fs.existsSync(dest)) return { error: 'exists' };
    const resume = pauseWatchers([p]);
    try { await movePath(p, dest, null); }
    catch (err) { return { error: errorKind(err) }; }
    finally { resume(); }
    retarget(p, dest);
    return finish({ path: dest }, `renomear ${path.basename(p)}`, [{ t: 'move', from: p, to: dest }]);
  });

  ipcMain.handle('fs:mkdir', async (_e, dir) => {
    if (!isAllowed(dir)) return { error: 'denied' };
    const dest = uniquePath(dir, 'Nova pasta', true);
    if (!dest) return { error: 'fail' };
    try { await fsp.mkdir(dest); } catch (err) { return { error: errorKind(err) }; }
    return finish({ path: dest }, 'criar pasta', [{ t: 'create', path: dest }]);
  });

  ipcMain.handle('trash', async (_e, paths) => {
    const result = { ok: [], failed: [], cancelled: false, undo: null };
    const list = allowedList(paths);
    const ops = [];
    await withJob('trash', countLabel(list, 'Excluindo', 'Excluindo'), async (job) => {
      job.total(list.length);
      for (const p of list) {
        if (job.cancelled) { result.cancelled = true; break; }
        if (isSourceRoot(p)) { result.failed.push({ path: p, error: 'denied' }); continue; }
        job.at(p);
        try {
          await trashItem(p);
          ops.push({ t: 'trash', path: p, topics: dropFromTopics(p) });
          result.ok.push(p);
        } catch { result.failed.push({ path: p, error: fs.existsSync(p) ? 'busy' : 'missing' }); }
        job.add(1);
      }
    });
    return finish(result, `excluir ${ops.length === 1 ? path.basename(ops[0].path) : ops.length + ' itens'}`, ops);
  });

  ipcMain.handle('fs:compress', async (_e, paths) => {
    const list = allowedList(paths);
    if (!list.length) return { error: 'denied' };
    const dir = path.dirname(list[0]);
    if (!isAllowed(dir)) return { error: 'denied' };
    const first = path.basename(list[0]);
    let single = first;
    if (list.length === 1) {
      const isDir = await fsp.stat(list[0]).then((s) => s.isDirectory(), () => false);
      const ext = isDir ? '' : path.extname(first);
      if (ext) single = first.slice(0, -ext.length) || first;
    }
    const base = list.length === 1 ? single : path.basename(dir) || 'Arquivos';
    const dest = uniquePath(dir, `${base}.zip`, false);
    if (!dest) return { error: 'fail' };
    try { await withJob('zip', countLabel(list, 'Compactando', 'Compactando'), (job) => compress(list, dest, job)); }
    catch (err) { return { error: errorKind(err) }; }
    return finish({ path: dest }, `compactar ${path.basename(dest)}`, [{ t: 'create', path: dest }]);
  });

  ipcMain.handle('fs:extract', async (_e, file) => {
    if (!isAllowed(file)) return { error: 'denied' };
    const dir = path.dirname(file);
    let dest;
    try { dest = await withJob('unzip', `Extraindo ${path.basename(file)}`, (job) => extract(file, dir, job)); }
    catch (err) { return { error: errorKind(err) }; }
    return finish({ path: dest }, `extrair ${path.basename(file)}`, [{ t: 'create', path: dest }]);
  });

  let clipJob = Promise.resolve();
  let clipOk = false;

  ipcMain.handle('fs:clipSet', (_e, paths, cut) => {
    const list = allowedList(paths);
    if (!isWin || !list.length) return;
    clipOk = false;
    clipJob = (async () => {
      const file = path.join(os.tmpdir(), `gaveta-${process.pid}-${Date.now()}.json`);
      try {
        await fsp.writeFile(file, JSON.stringify(list), 'utf8');
        clipOk = (await runPowershell(CLIP_SET, { GAVETA_LIST: file, GAVETA_EFFECT: cut ? '2' : '5' })).ok;
      } catch {} finally { fsp.rm(file, { force: true }).catch(() => {}); }
    })();
  });

  ipcMain.handle('fs:clipGet', async () => {
    const out = { paths: [], move: false, image: false, trusted: false };
    try { out.image = clipboard.availableFormats().some((f) => f.startsWith('image/')); } catch {}
    if (!isWin) return out;
    await clipJob;
    out.trusted = clipOk;
    try { if (!clipboard.readBuffer('FileNameW').length) return out; } catch { return out; }
    try { out.move = (clipboard.readBuffer('Preferred DropEffect')[0] & 2) === 2; } catch {}
    out.paths = (await runPowershell(CLIP_GET)).out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    out.paths.forEach(grant);
    out.image = false;
    return out;
  });

  ipcMain.handle('fs:clipClear', () => { if (isWin) { clipOk = false; clipboard.clear(); } });

  ipcMain.handle('fs:pasteImage', async (_e, dir) => {
    if (!isAllowed(dir)) return { error: 'denied' };
    const img = clipboard.readImage();
    if (img.isEmpty()) return { error: 'empty' };
    const d = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const dest = uniquePath(dir, `Imagem ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.png`, false);
    try { await fsp.writeFile(dest, img.toPNG(), { flag: 'wx' }); } catch (err) { return { error: errorKind(err) }; }
    return finish({ path: dest }, 'colar imagem', [{ t: 'create', path: dest }]);
  });

  ipcMain.on('nav:grant', (_e, p) => grant(p));

  const afterStep = (res) => { scheduleChanged(); return { ...res, next: history.peek() }; };
  ipcMain.handle('history:undo', async (_e, id) => afterStep(await history.undo(typeof id === 'string' ? id : undefined)));
  ipcMain.handle('history:redo', async () => afterStep(await history.redo()));
  ipcMain.handle('history:peek', () => history.peek());

  return { grant, isGranted: (p) => typeof p === 'string' && path.isAbsolute(p) && granted.has(norm(p)), trashItem };
}

module.exports = { register };
