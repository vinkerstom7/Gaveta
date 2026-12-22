const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { mapLimit, isNoise, isSystem, readable } = require('./scanner');

const fsp = fs.promises;
const isWin = process.platform === 'win32';
const TYPE_NAMES = { 2: 'Disco removível', 3: 'Disco Local', 4: 'Unidade de rede', 5: 'Unidade de CD' };

let labels = new Map();
let labelKey = '';

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 1 << 22 }, (err, out) => resolve(err ? '' : String(out)));
  });
}

let network = { at: 0, letters: new Set() };

async function networkLetters() {
  if (Date.now() - network.at < 5 * 60 * 1000) return network.letters;
  const out = await run('reg.exe', ['query', 'HKCU\\Network'], 3000);
  network = { at: Date.now(), letters: new Set([...out.matchAll(/\\Network\\([a-z])\s*$/gim)].map((m) => m[1].toUpperCase())) };
  return network.letters;
}

async function space(root) {
  try {
    const s = await fsp.statfs(root);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch { return { total: 0, free: 0 }; }
}

async function windowsDrives() {
  const mapped = await networkLetters();
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('');
  const found = await mapLimit(letters, 4, async (l) => {
    const root = l + ':\\';
    if (mapped.has(l)) return { path: root, letter: l, type: 4, total: 0, free: 0 };
    try { await fsp.access(root); } catch { return null; }
    return { path: root, letter: l, type: 0, ...(await space(root)) };
  });
  return found.filter(Boolean).map((d) => {
    const known = labels.get(d.letter);
    const type = (known && known.type) || d.type || 3;
    return { path: d.path, name: `${(known && known.name) || TYPE_NAMES[type] || 'Disco Local'} (${d.letter}:)`, removable: type === 2, network: type === 4, total: d.total, free: d.free };
  });
}

async function loadLabels(list) {
  if (!isWin) return false;
  const key = list.map((d) => d.path).join();
  if (key === labelKey) return false;
  labelKey = key;
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,VolumeName,DriveType | ConvertTo-Json -Compress'], 15000);
  try {
    const data = JSON.parse(out);
    labels = new Map((Array.isArray(data) ? data : [data]).map((d) => [String(d.DeviceID)[0].toUpperCase(), { name: d.VolumeName || '', type: d.DriveType }]));
    return true;
  } catch { return false; }
}

async function linuxDrives() {
  const out = [{ path: '/', name: 'Sistema', removable: false, network: false, ...(await space('/')) }];
  let text = '';
  try { text = await fsp.readFile('/proc/mounts', 'utf8'); } catch {}
  const seen = new Set(['/']);
  for (const line of text.split('\n')) {
    const mount = (line.split(' ')[1] || '').replace(/\\040/g, ' ');
    if (!/^\/(media|run\/media|mnt)\//.test(mount) || seen.has(mount)) continue;
    seen.add(mount);
    out.push({ path: mount, name: path.basename(mount), removable: !mount.startsWith('/mnt/'), network: false, ...(await space(mount)) });
  }
  return out;
}

const hidden = (dir, name) => isNoise(name) || isSystem(dir, name);

async function isFolder(dir, e) {
  if (e.isDirectory()) return true;
  if (!e.isSymbolicLink()) return false;
  const full = path.join(dir, e.name);
  try { return (await fsp.stat(full)).isDirectory() && readable(full); } catch { return false; }
}

async function hasFolders(dir) {
  let handle;
  try { handle = await fsp.opendir(dir); } catch { return false; }
  let seen = 0;
  try {
    for await (const e of handle) {
      if (e.isDirectory() && !hidden(dir, e.name)) return true;
      if (++seen > 4000) return true;
    }
  } catch {}
  return false;
}

async function childFolders(dir) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
  const list = await mapLimit(entries.filter((e) => !e.isFile() && !hidden(dir, e.name)), 16, async (e) => {
    if (!(await isFolder(dir, e))) return null;
    const full = path.join(dir, e.name);
    return { path: full, name: e.name, kids: await hasFolders(full) };
  });
  const order = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
  return list.filter(Boolean).sort((a, b) => order.compare(a.name, b.name)).slice(0, 1500);
}

module.exports = { listDrives: () => (isWin ? windowsDrives() : linuxDrives()), loadLabels, childFolders };
