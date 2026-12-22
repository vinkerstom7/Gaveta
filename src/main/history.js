const fs = require('fs');
const path = require('path');
const { movePath, errorKind } = require('./fileops');
const { restoreAll } = require('./trash');

const LIMIT = 60;
const undoStack = [];
const redoStack = [];
let deps = { trash: async () => {}, retarget: () => {}, setTopic: () => {}, addToTopics: () => {}, dropFromTopics: () => [] };

function setup(next) { deps = { ...deps, ...next }; }

function record(label, ops) {
  if (!ops.length) return null;
  const entry = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), label, ops };
  undoStack.push(entry);
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
  return entry.id;
}

async function putBack(from, to) {
  const caseOnly = from.toLowerCase() === to.toLowerCase();
  if (!caseOnly && fs.existsSync(to)) return 'exists';
  if (!fs.existsSync(from)) return 'missing';
  try {
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    await movePath(from, to, null);
    deps.retarget(from, to);
    return null;
  } catch (err) { return errorKind(err); }
}

async function toTrash(p) {
  if (!fs.existsSync(p)) return 'missing';
  try { await deps.trash(p); return null; } catch { return 'busy'; }
}

async function fromTrash(p, bin) {
  const res = await restoreAll([p], bin);
  return res.failed.length ? res.failed[0].error : null;
}

const RUN = {
  undo: {
    move: (op) => putBack(op.to, op.from),
    create: (op) => toTrash(op.path),
    trash: async (op, bin) => {
      const error = await fromTrash(op.path, bin);
      if (!error && op.topics && op.topics.length) deps.addToTopics(op.topics);
      return error;
    },
    topic: (op) => deps.setTopic(op.id, op.before, op.index)
  },
  redo: {
    move: (op) => putBack(op.from, op.to),
    create: (op, bin) => fromTrash(op.path, bin),
    trash: async (op) => {
      const error = await toTrash(op.path);
      if (!error) op.topics = deps.dropFromTopics(op.path);
      return error;
    },
    topic: (op) => deps.setTopic(op.id, op.after, op.index)
  }
};

function touched(op, dir) {
  if (op.t === 'move') return dir === 'undo' ? op.from : op.to;
  if (op.t === 'topic') return null;
  const appears = op.t === 'trash' ? dir === 'undo' : dir === 'redo';
  return appears ? op.path : null;
}

async function step(dir, id) {
  const from = dir === 'undo' ? undoStack : redoStack;
  const to = dir === 'undo' ? redoStack : undoStack;
  const at = id ? from.findIndex((e) => e.id === id) : from.length - 1;
  if (at < 0) return { empty: true };
  const [entry] = from.splice(at, 1);
  const ops = dir === 'undo' ? [...entry.ops].reverse() : entry.ops;
  const done = [];
  const failed = [];
  const bin = new Map();
  for (const op of ops) {
    const error = (await RUN[dir][op.t](op, bin)) || null;
    if (error) failed.push({ path: op.path || op.from, error });
    else done.push(op);
  }
  if (done.length) to.push({ ...entry, ops: dir === 'undo' ? done.reverse() : done });
  return { label: entry.label, paths: done.map((op) => touched(op, dir)).filter(Boolean), count: done.length, failed };
}

function peek() {
  const u = undoStack[undoStack.length - 1];
  const r = redoStack[redoStack.length - 1];
  return { undo: u ? u.label : null, redo: r ? r.label : null };
}

function clear() { undoStack.length = 0; redoStack.length = 0; }

module.exports = { setup, record, undo: (id) => step('undo', id), redo: () => step('redo'), restore: (p) => fromTrash(p), peek, clear };
