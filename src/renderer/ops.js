'use strict';

const ERROR_WHY = {
  busy: 'está aberto em outro programa ou sem permissão',
  space: 'não cabe no disco',
  missing: 'não existe mais',
  exists: 'já existe no destino',
  long: 'tem um caminho longo demais',
  readonly: 'o disco é só para leitura',
  inside: 'não dá para colocar uma pasta dentro dela mesma',
  password: 'tem senha',
  format: 'está danificado ou não é um formato que dá para extrair',
  gone: 'não está mais na Lixeira',
  denied: 'não pode ser alterado por aqui',
  fail: 'deu um erro inesperado'
};
const why = (kind) => ERROR_WHY[kind] || ERROR_WHY.fail;

function failToast(failed, verb) {
  if (!failed.length) return;
  const kinds = new Set(failed.map((f) => f.error));
  if (failed.length === 1) toast(`${baseName(failed[0].path)}: ${why(failed[0].error)}`, true);
  else if (kinds.size === 1) toast(`${nf.format(failed.length)} itens não puderam ser ${verb}: ${why(failed[0].error)}`, true);
  else toast(`${nf.format(failed.length)} itens não puderam ser ${verb}. O primeiro, ${baseName(failed[0].path)}, ${why(failed[0].error)}`, true);
}

const undoAction = (id) => (id ? { label: 'Desfazer', run: () => undoLast(id) } : null);

async function showPaths(paths) {
  const here = paths.filter(Boolean);
  if (here.length) { S.selected = new Set(here); S.focus = S.anchor = here[here.length - 1]; }
  await refresh();
  if (S.focus && elByPath.has(S.focus)) ensureVisible(S.focus);
  syncTree();
  if (S.projectPaths.length) loadProjects();
}

let stepping = false;
async function stepHistory(kind, id) {
  if (stepping) return;
  stepping = true;
  try {
    const res = kind === 'undo' ? await api.undo(id) : await api.redo();
    if (res.empty) { if (!id) toast(kind === 'undo' ? 'Nada para desfazer' : 'Nada para refazer', true); return; }
    if (res.count) toast(`${kind === 'undo' ? 'Desfeito' : 'Refeito'}: ${res.label}`);
    failToast(res.failed, kind === 'undo' ? 'desfeitos' : 'refeitos');
    await showPaths(res.paths);
    if (S.topic) await reloadTopic();
  } finally { stepping = false; }
}
const undoLast = (id) => stepHistory('undo', id);
const redoLast = () => stepHistory('redo');

async function reloadTopic() {
  const id = S.topic;
  const res = await api.topicItems(id);
  if (S.topic !== id) return;
  if (res.topics) S.topics = res.topics;
  S.folderItems = res.ok ? res.items : [];
  S.byPath = new Map([...S.items, ...S.folderItems].map((i) => [i.path, i]));
  renderAll();
}

function chooseModal({ title, body, list = [], choices, cancel = 'Cancelar' }) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    const shown = list.slice(0, 5);
    root.innerHTML = `
      <div class="modal-back">
        <div class="modal choose" role="dialog" aria-modal="true" aria-label="${esc(title)}">
          <div class="body"><h2>${esc(title)}</h2>
            ${shown.length ? `<ul class="ch-list">${shown.map((n) => `<li>${esc(n)}</li>`).join('')}${list.length > shown.length ? `<li class="more">e mais ${nf.format(list.length - shown.length)}</li>` : ''}</ul>` : ''}
            <div class="ch-opts">${choices.map((c, i) => `<button class="ch-opt" data-pick="${i}"><strong>${esc(c.label)}</strong><span>${esc(c.text)}</span></button>`).join('')}</div>
            ${body ? `<p class="ch-note">${esc(body)}</p>` : ''}
          </div>
          <div class="footer one"><button class="btn" data-pick="-1">${esc(cancel)}</button></div>
        </div>
      </div>`;
    const prevFocus = document.activeElement;
    const buttons = $$('[data-pick]', root);
    const close = (v) => {
      document.removeEventListener('keydown', onKey, true);
      root.innerHTML = '';
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(v);
    };
    const onKey = (e) => {
      e.stopPropagation();
      const at = buttons.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); close(null); }
      else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); buttons[(at + 1) % buttons.length].focus(); }
      else if (e.key === 'ArrowUp' || e.key === 'Tab') { e.preventDefault(); buttons[(at - 1 + buttons.length) % buttons.length].focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    for (const b of buttons) b.onclick = () => close(+b.dataset.pick < 0 ? null : choices[+b.dataset.pick].value);
    buttons[0].focus();
  });
}

async function putFiles(paths, dir, move) {
  const clash = await api.conflicts(paths, dir);
  let conflict = 'both';
  if (clash.length) {
    conflict = await chooseModal({
      title: clash.length === 1 ? `Já existe um item com esse nome em ${baseName(dir)}` : `${nf.format(clash.length)} itens já existem em ${baseName(dir)}`,
      list: clash,
      choices: [
        { value: 'replace', label: 'Substituir', text: 'O que está no destino vai para a Lixeira. Dá para desfazer.' },
        { value: 'both', label: 'Manter os dois', text: 'O novo ganha um número no nome.' },
        { value: 'skip', label: 'Pular', text: clash.length === 1 && paths.length === 1 ? 'Não faz nada.' : 'Leva só o que não está repetido.' }
      ]
    });
    if (!conflict) return null;
  }
  const res = await api.paste(paths, dir, { move, conflict });
  if (res.error) { toast(`Não dá para colocar arquivos em ${baseName(dir)}`, true); return null; }
  const n = res.moved + res.copied;
  if (n) {
    const verb = res.moved && res.copied ? 'colocado' : res.moved ? 'movido' : 'copiado';
    const what = n === 1 ? `${baseName(res.done[res.done.length - 1].to)} ${verb}` : `${nf.format(n)} itens ${verb}s`;
    toast(`${what} para ${baseName(dir)}`, false, undoAction(res.undo));
  } else if (res.skipped && !res.failed.length) toast('Nada mudou');
  if (res.cancelled) toast(n ? 'Cancelado. O que já tinha ido continua no destino' : 'Cancelado');
  failToast(res.failed, res.moved || move === true ? 'movidos' : 'copiados');
  return res;
}

async function pasteInto(dir) {
  if (!dir) { toast('Abra uma pasta para colar', true); return; }
  const clip = await api.clipGet();
  const mine = S.clip && clip.paths.length === S.clip.paths.length && clip.paths.every((p) => S.clip.set.has(p));
  let paths = null;
  let cut = false;
  if (clip.paths.length) { paths = clip.paths; cut = mine ? S.clip.cut : clip.move; }
  else if (clip.image) {
    const res = await api.pasteImage(dir);
    if (res.error) { toast('Não deu para colar a imagem', true); return; }
    toast(`Imagem salva como ${baseName(res.path)}`, false, undoAction(res.undo));
    await showPaths([res.path]);
    return;
  } else if (S.clip && !clip.trusted) { paths = S.clip.paths; cut = S.clip.cut; }
  if (!paths || !paths.length) { S.clip = null; paintCut(); toast('Nada para colar', true); return; }
  const res = await putFiles(paths, dir, cut);
  if (!res) return;
  if (cut && res.moved) { S.clip = null; api.clipClear(); paintCut(); }
  await showPaths(res.done.map((d) => d.to));
}

function clipItems(items, cut) {
  if (!items.length) return;
  const paths = items.map((i) => i.path);
  S.clip = { paths, set: new Set(paths), cut };
  api.clipSet(paths, cut);
  paintCut();
  const n = items.length;
  toast(cut ? (n === 1 ? 'Recortado. Cole com Ctrl+V' : `${nf.format(n)} itens recortados`) : (n === 1 ? 'Copiado' : `${nf.format(n)} itens copiados`));
}

async function compressItems(items) {
  closeFlyout();
  if (!items.length) return;
  const res = await api.compress(items.map((i) => i.path));
  if (res.error === 'cancelled') { toast('Compactação cancelada'); return; }
  if (res.error) { toast(`Não deu para compactar: algum arquivo ${why(res.error)}`, true); return; }
  toast(`Criado ${baseName(res.path)}`, false, undoAction(res.undo));
  await showPaths([res.path]);
}

async function extractItem(item) {
  closeFlyout();
  const res = await api.extract(item.path);
  if (res.error === 'cancelled') { toast('Extração cancelada'); return; }
  if (res.error) { toast(`${item.name} ${why(res.error)}`, true); return; }
  toast(`Extraído em ${baseName(res.path)}`, false, undoAction(res.undo));
  await showPaths([res.path]);
}

async function duplicateItems(items) {
  closeFlyout();
  if (!items.length) return;
  const res = await api.duplicate(items.map((i) => i.path));
  if (res.cancelled) toast('Cópia cancelada');
  failToast(res.failed, 'duplicados');
  if (!res.done.length) return;
  toast(res.done.length === 1 ? `Criado ${baseName(res.done[0].to)}` : `${nf.format(res.done.length)} cópias criadas`, false, undoAction(res.undo));
  await showPaths(res.done.map((d) => d.to));
}

async function trashItems(items, after) {
  if (!items.length) return;
  if (S.confirmTrash) {
    const names = items.slice(0, 3).map((i) => '• ' + i.name).join('\n') + (items.length > 3 ? `\n• e mais ${nf.format(items.length - 3)}` : '');
    const size = items.reduce((n, i) => n + i.size, 0);
    const ok = await confirmModal({
      title: items.length === 1 ? 'Mover para a Lixeira?' : `Mover ${nf.format(items.length)} itens para a Lixeira?`,
      body: `${names}\n\n${size ? fmtSize(size) + ' · ' : ''}Dá para desfazer com Ctrl+Z.`,
      confirm: 'Mover para a Lixeira',
      danger: true
    });
    if (!ok) return;
  }
  const res = await api.trash(items.map((i) => i.path));
  for (const p of res.ok) { S.selected.delete(p); S.clean.selected.delete(p); }
  if (res.ok.length) toast(res.ok.length === 1 ? `${baseName(res.ok[0])} foi para a Lixeira` : `${nf.format(res.ok.length)} itens foram para a Lixeira`, false, undoAction(res.undo));
  failToast(res.failed, 'excluídos');
  if (after) after();
  await showPaths([]);
}

async function renameItem(item, name) {
  const res = await api.rename(item.path, name);
  if (res.error) {
    toast(res.error === 'name' ? 'Esse nome não pode ser usado' : res.error === 'exists' ? 'Já existe um item com esse nome' : `${item.name} ${why(res.error)}`, true);
    return null;
  }
  return res;
}

const jobCards = new Map();

function jobText(j) {
  if (j.state === 'cancelling') return 'Cancelando…';
  if (j.kind === 'trash') return `${nf.format(j.done)} de ${nf.format(j.total)}`;
  if (!j.total) return 'Preparando…';
  const parts = [`${fmtSize(j.done)} de ${fmtSize(j.total)}`];
  const card = jobCards.get(j.id);
  const secs = (Date.now() - j.startedAt) / 1000;
  const speed = secs > 1 ? j.done / secs : 0;
  if (speed > 0 && card && secs > 2 && j.done < j.total) {
    const left = (j.total - j.done) / speed;
    parts.push(`${fmtSize(speed)}/s`, left < 60 ? `${Math.max(1, Math.round(left))} s` : `${Math.round(left / 60)} min`);
  }
  return parts.join(' · ');
}

function paintJob(j) {
  const card = jobCards.get(j.id);
  if (!card || !card.el) return;
  const known = j.total > 0;
  card.el.classList.toggle('unknown', !known);
  card.el.querySelector('.jb-fill').style.width = known ? Math.min(100, (j.done / j.total) * 100) + '%' : '';
  card.el.querySelector('.jb-file').textContent = j.current ? baseName(j.current) : '';
  card.el.querySelector('.jb-info').textContent = jobText(j);
  card.el.querySelector('.jb-stop').disabled = j.state === 'cancelling';
}

function showJob(id) {
  const card = jobCards.get(id);
  if (!card || card.el) return;
  const el = document.createElement('div');
  el.className = 'job';
  el.innerHTML = `
    <div class="jb-top"><strong>${esc(card.last.title)}</strong><button class="jb-stop" title="Cancelar" aria-label="Cancelar">${icon('close')}</button></div>
    <div class="jb-file"></div>
    <div class="jb-bar"><span class="jb-fill"></span></div>
    <div class="jb-info"></div>`;
  el.querySelector('.jb-stop').onclick = () => api.cancelJob(id);
  card.el = el;
  $('#jobs').appendChild(el);
  paintJob(card.last);
}

function onJob(j) {
  let card = jobCards.get(j.id);
  if (j.state === 'done' || j.state === 'cancelled') {
    if (!card) return;
    clearTimeout(card.timer);
    jobCards.delete(j.id);
    if (card.el) { card.el.classList.add('out'); setTimeout(() => card.el.remove(), 200); }
    return;
  }
  if (!card) {
    card = { el: null, last: j, timer: setTimeout(() => showJob(j.id), 500) };
    jobCards.set(j.id, card);
  }
  card.last = j;
  paintJob(j);
}
