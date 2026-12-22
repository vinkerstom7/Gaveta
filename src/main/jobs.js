let seq = 0;
const active = new Map();
let send = () => {};

function setSender(fn) { send = fn; }

function startJob(kind, title) {
  const ac = new AbortController();
  const id = ++seq;
  const info = { id, kind, title, done: 0, total: 0, current: '', startedAt: Date.now(), state: 'running' };
  let last = 0;
  let timer = null;

  const push = () => {
    clearTimeout(timer);
    timer = null;
    last = Date.now();
    send('job', { ...info });
  };
  const touch = () => {
    if (timer || info.state !== 'running') return;
    timer = setTimeout(push, Math.max(0, 120 - (Date.now() - last)));
  };

  const job = {
    id,
    signal: ac.signal,
    get cancelled() { return ac.signal.aborted; },
    total(n) { info.total = n; touch(); },
    grow(n) { info.total += n; touch(); },
    add(n) { info.done += n; touch(); },
    at(p) { info.current = p; touch(); },
    cancel() { if (!ac.signal.aborted) { ac.abort(); info.state = 'cancelling'; push(); } },
    end() {
      if (!active.delete(id)) return;
      info.state = ac.signal.aborted ? 'cancelled' : 'done';
      push();
    }
  };
  active.set(id, job);
  touch();
  return job;
}

async function withJob(kind, title, fn) {
  const job = startJob(kind, title);
  try { return await fn(job); } finally { job.end(); }
}

function cancelJob(id) {
  const job = active.get(id);
  if (job) job.cancel();
}

function cancelAll() { for (const job of active.values()) job.cancel(); }
function busy() { return active.size > 0; }

module.exports = { withJob, cancelJob, cancelAll, busy, setSender };
