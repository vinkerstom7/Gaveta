const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ops = require('../src/main/fileops');
const trash = require('../src/main/trash');
const history = require('../src/main/history');
const jobs = require('../src/main/jobs');
const { childFolders, listDrives } = require('../src/main/drives');
const { scanFolder } = require('../src/main/scanner');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gaveta-test-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
const room = () => { const d = path.join(base, 'r' + ++n); fs.mkdirSync(d); return d; };
const put = (dir, rel, data = rel) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
const tree = (dir) => fs.readdirSync(dir, { recursive: true }).map((x) => x.split(path.sep).join('/')).sort();

test('copia pastas inteiras, com datas e pastas vazias', async () => {
  const d = room();
  put(d, 'a/x.txt'); put(d, 'a/b/y.txt'); fs.mkdirSync(path.join(d, 'a/vazia'));
  const old = new Date('2024-03-01T10:00:00Z');
  fs.utimesSync(path.join(d, 'a/x.txt'), old, old);
  await ops.copyPath(path.join(d, 'a'), path.join(d, 'c'), null);
  assert.deepEqual(tree(path.join(d, 'c')), ['b', 'b/y.txt', 'vazia', 'x.txt']);
  assert.equal(fs.statSync(path.join(d, 'c/x.txt')).mtimeMs, old.getTime());
});

test('arquivo grande copia certo e informa o progresso', async () => {
  const d = room();
  const buf = require('crypto').randomBytes(30 * 1024 * 1024);
  put(d, 'grande.bin', buf);
  let last = 0;
  const events = [];
  jobs.setSender((c, p) => events.push(p));
  await jobs.withJob('copy', 'teste', async (job) => { job.total(buf.length); await ops.copyPath(path.join(d, 'grande.bin'), path.join(d, 'copia.bin'), job); });
  last = events[events.length - 1];
  assert.equal(last.done, buf.length);
  assert.equal(last.state, 'done');
  assert.ok(fs.readFileSync(path.join(d, 'copia.bin')).equals(buf));
});

test('cancelar apaga o que ficou pela metade e mantem o original', async () => {
  const d = room();
  for (let i = 0; i < 40; i++) put(d, `a/f${i}.bin`, Buffer.alloc(2 * 1024 * 1024, i));
  await assert.rejects(jobs.withJob('copy', 'teste', async (job) => {
    setTimeout(() => job.cancel(), 5);
    await ops.copyPath(path.join(d, 'a'), path.join(d, 'c'), job);
  }), (e) => ops.errorKind(e) === 'cancelled');
  assert.equal(fs.existsSync(path.join(d, 'c')), false);
  assert.equal(fs.readdirSync(path.join(d, 'a')).length, 40);
});

test('caminhos com mais de 260 letras', async () => {
  const d = room();
  const deep = Array.from({ length: 9 }, (_, i) => String(i).repeat(35)).join('/');
  put(d, `a/${deep}/fim.txt`, 'ok');
  await ops.copyPath(path.join(d, 'a'), path.join(d, 'b'), null);
  assert.equal(fs.readFileSync(path.join(d, 'b', deep, 'fim.txt'), 'utf8'), 'ok');
});

test('compacta e extrai de volta igual, sem pasta dentro de pasta', async () => {
  const d = room();
  put(d, 'RP/manifest.json', '{"a":1}'); put(d, 'RP/textures/ação.png', Buffer.alloc(5000, 7)); fs.mkdirSync(path.join(d, 'RP/vazia'));
  await ops.compress([path.join(d, 'RP')], path.join(d, 'pack.mcaddon'), null);
  const out = await ops.extract(path.join(d, 'pack.mcaddon'), d, null);
  assert.equal(path.basename(out), 'RP (2)');
  assert.deepEqual(tree(out), tree(path.join(d, 'RP')));
  assert.equal(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'), '{"a":1}');
});

test('zip com varios itens na raiz vira uma pasta com o nome do zip', async () => {
  const d = room();
  put(d, 'BP/m.json'); put(d, 'RP/m.json');
  await ops.compress([path.join(d, 'BP'), path.join(d, 'RP')], path.join(d, 'Meu Addon.zip'), null);
  const out = await ops.extract(path.join(d, 'Meu Addon.zip'), d, null);
  assert.equal(path.basename(out), 'Meu Addon');
  assert.deepEqual(tree(out), ['BP', 'BP/m.json', 'RP', 'RP/m.json']);
});

test('zip quebrado e zip falso dao erro claro e nao deixam lixo', async () => {
  const d = room();
  put(d, 'ruim.zip', 'isto nao e um zip');
  await assert.rejects(ops.extract(path.join(d, 'ruim.zip'), d, null), (e) => ops.errorKind(e) === 'format');
  assert.deepEqual(tree(d), ['ruim.zip']);
});

test('compactar algo que sumiu nao derruba o app', async () => {
  const d = room();
  await assert.rejects(ops.compress([path.join(d, 'nada')], path.join(d, 'x.zip'), null), (e) => ops.errorKind(e) === 'missing');
  assert.equal(fs.existsSync(path.join(d, 'x.zip')), false);
});

test('nome repetido ganha numero', () => {
  const d = room();
  put(d, 'a.tar.gz'); put(d, 'a (2).tar.gz'); fs.mkdirSync(path.join(d, 'v1.5'));
  assert.equal(path.basename(ops.uniquePath(d, 'v1.5', true)), 'v1.5 (2)');
  put(d, 'b.png');
  assert.equal(path.basename(ops.uniquePath(d, 'b.png', false)), 'b (2).png');
});

test('desfazer e refazer mover e renomear', async () => {
  const d = room();
  const a = put(d, 'a.txt'); fs.mkdirSync(path.join(d, 'p'));
  const b = path.join(d, 'p', 'a.txt');
  history.clear();
  await ops.movePath(a, b, null);
  history.record('mover a.txt', [{ t: 'move', from: a, to: b }]);
  const u = await history.undo();
  assert.equal(u.count, 1); assert.ok(fs.existsSync(a)); assert.ok(!fs.existsSync(b));
  assert.deepEqual(history.peek(), { undo: null, redo: 'mover a.txt' });
  await history.redo();
  assert.ok(fs.existsSync(b));
  put(d, 'a.txt', 'outro');
  const c = await history.undo();
  assert.equal(c.failed[0].error, 'exists');
  assert.equal(fs.readFileSync(a, 'utf8'), 'outro');
});

test('le o indice da Lixeira do Windows', () => {
  const name = 'C:\\Users\\linsd\\Downloads\\Ação & Co.png';
  const v2 = Buffer.alloc(28 + (name.length + 1) * 2);
  v2.writeBigInt64LE(2n, 0); v2.writeBigInt64LE(1234n, 8);
  const when = Date.UTC(2026, 11, 22, 20, 0, 0);
  v2.writeBigInt64LE(BigInt(when + 11644473600000) * 10000n, 16);
  v2.writeInt32LE(name.length + 1, 24); v2.write(name + '\0', 28, 'utf16le');
  assert.deepEqual(trash.parseIndex(v2), { original: name, size: 1234, deleted: when });
  const v1 = Buffer.alloc(544);
  v1.writeBigInt64LE(1n, 0); v1.writeBigInt64LE(9n, 8); v1.writeBigInt64LE(BigInt(when + 11644473600000) * 10000n, 16);
  v1.write(name, 24, 'utf16le');
  assert.equal(trash.parseIndex(v1).original, name);
});

test('restaura da Lixeira, sempre a versao mais nova', async (t) => {
  const d = room();
  const p = put(d, 'foto.txt', 'velha');
  const discard = process.platform === 'win32'
    ? (f) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${f}', 'OnlyErrorDialogs', 'SendToRecycleBin')`])
    : (f) => execFileSync('gio', ['trash', f]);
  try { discard(p); } catch (e) { t.skip('sem lixeira aqui'); return; }
  await new Promise((r) => setTimeout(r, 1100));
  put(d, 'foto.txt', 'nova'); discard(p);
  assert.equal(fs.existsSync(p), false);
  const r = await trash.restoreAll([p]);
  assert.deepEqual(r.failed, []);
  assert.equal(fs.readFileSync(p, 'utf8'), 'nova');
  assert.equal((await trash.restoreAll([p])).failed[0].error, 'exists');
});

test('pastas filhas e unidades', async () => {
  const d = room();
  put(d, 'b10/x/1.txt'); put(d, 'b2/1.txt'); fs.mkdirSync(path.join(d, '.git')); put(d, 'arquivo.txt');
  assert.deepEqual((await childFolders(d)).map((x) => [x.name, x.kids]), [['b2', false], ['b10', true]]);
  assert.equal(await childFolders(path.join(d, 'nao-existe')), null);
  const drives = await listDrives();
  assert.ok(drives.length >= 1 && drives[0].total > 0);
  assert.ok((await scanFolder(path.parse(d).root)).ok);
});
