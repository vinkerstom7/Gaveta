const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function dirs() {
  const local = process.env.LOCALAPPDATA;
  if (!local) return null;
  return {
    program: path.join(local, 'Programs', 'Organizador'),
    data: path.join(local, 'Organizador'),
    history: path.join(local, 'Organizador', 'historico.tsv')
  };
}

function readRuns(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const runs = [];
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts[0] === 'R') { current = { moves: [], created: [] }; runs.push(current); }
    else if (parts[0] === 'M' && current && parts.length >= 3) current.moves.push({ from: parts[1], to: parts[2] });
    else if (parts[0] === 'D' && current && parts[1]) current.created.push(parts[1]);
  }
  return runs.filter(r => r.moves.length);
}

function detect() {
  if (process.platform !== 'win32') return null;
  const d = dirs();
  if (!d) return null;
  const installed = fs.existsSync(path.join(d.program, 'Organizador.exe'));
  const runs = readRuns(d.history);
  const moved = runs.reduce((n, r) => n + r.moves.length, 0);
  if (!installed && moved === 0) return null;
  return { installed, moved };
}

function run(cmd, args) {
  return new Promise(resolve => execFile(cmd, args, { windowsHide: true }, () => resolve()));
}

function exists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

async function restoreAndRemove() {
  const d = dirs();
  if (!d) return { restored: 0, failed: 0 };

  await run('taskkill', ['/IM', 'Organizador.exe', '/F']);

  const runs = readRuns(d.history);
  let restored = 0, failed = 0;
  const created = [];

  for (let r = runs.length - 1; r >= 0; r--) {
    const { moves } = runs[r];
    created.push(...runs[r].created);
    for (let i = moves.length - 1; i >= 0; i--) {
      const { from, to } = moves[i];
      if (!exists(to) || exists(from)) { failed++; continue; }
      try {
        fs.mkdirSync(path.dirname(from), { recursive: true });
        fs.renameSync(to, from);
        restored++;
      } catch { failed++; }
    }
  }

  for (const dir of created.sort((a, b) => b.length - a.length)) {
    try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); } catch {}
  }

  const hkcu = 'HKCU\\Software';
  await run('reg', ['delete', `${hkcu}\\Classes\\Directory\\Background\\shell\\Organizador`, '/f']);
  await run('reg', ['delete', `${hkcu}\\Classes\\Directory\\shell\\Organizador`, '/f']);
  await run('reg', ['delete', `${hkcu}\\Microsoft\\Windows\\CurrentVersion\\Run`, '/v', 'Organizador', '/f']);

  for (const dir of [d.program, d.data]) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }

  return { restored, failed };
}

module.exports = { detect, restoreAndRemove };
