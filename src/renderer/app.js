'use strict';

const api = window.gaveta;
const IS_WIN = navigator.userAgent.includes('Windows');
const REVEAL_LABEL = IS_WIN ? 'Mostrar no Explorador' : 'Mostrar na pasta';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);
const DAY = 864e5;
const MB = 1024 * 1024;
const GB = 1024 * MB;

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem('gaveta.' + key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('gaveta.' + key, JSON.stringify(value)); } catch {}
  }
};

const SORTS = {
  'date-desc': { label: 'Mais recentes', key: 'date', dir: -1 },
  'date-asc': { label: 'Mais antigos', key: 'date', dir: 1 },
  'name-asc': { label: 'Nome (A–Z)', key: 'name', dir: 1 },
  'size-desc': { label: 'Maiores primeiro', key: 'size', dir: -1 },
  'size-asc': { label: 'Menores primeiro', key: 'size', dir: 1 },
  'type-asc': { label: 'Tipo', key: 'type', dir: 1 }
};
const SIZES = {
  all: 'Qualquer tamanho',
  '10m': 'Maior que 10 MB',
  '100m': 'Maior que 100 MB',
  '1g': 'Maior que 1 GB'
};
const SIZE_MIN = { '10m': 10 * MB, '100m': 100 * MB, '1g': GB };

const S = {
  items: [],
  byPath: new Map(),
  sources: [],
  sourceInfo: new Map(),
  cats: [],
  groups: [],
  catById: new Map(),
  mode: 'home',
  booting: true,
  folder: null,
  folderItems: [],
  tabs: [],
  activeTab: 0,
  back: [],
  fwd: [],
  cat: 'tudo',
  source: null,
  topic: null,
  recent: false,
  topics: [],
  projectPaths: [],
  projectColors: {},
  projects: null,
  collapsed: store.get('collapsed', {}) || {},
  query: '',
  month: 'all',
  size: 'all',
  sort: SORTS[store.get('sort')] ? store.get('sort') : 'date-desc',
  view: store.get('view', 'grid') === 'list' ? 'list' : 'grid',
  panel: store.get('panel', true) !== false,
  selected: new Set(),
  anchor: null,
  focus: null,
  visible: [],
  legacy: null,
  confirmTrash: store.get('confirmTrash', true) !== false,
  sep: '\\',
  loaded: false,
  clip: null,
  renaming: null,
  clean: { selected: new Set(), dupes: null, scanning: false, done: 0, total: 0 }
};

const nf = new Intl.NumberFormat('pt-BR');
const nf1 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function shortDate(ms, withYear) {
  const d = new Date(ms);
  return d.getDate() + ' ' + MONTHS[d.getMonth()] + (withYear ? ' ' + d.getFullYear() : '');
}
const fullFmt = { format: (ms) => shortDate(ms, true) + ', ' + timeFmt.format(ms) };
const monthFmt = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' });

function fmtSize(bytes) {
  if (bytes < 1024) return nf.format(bytes) + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes, i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return (v < 10 ? nf1.format(v) : nf.format(Math.round(v))) + ' ' + units[i];
}

function startOfDay(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }

function fmtWhen(ms) {
  const today = startOfDay(Date.now());
  if (ms >= today) return 'hoje, ' + timeFmt.format(ms);
  if (ms >= today - DAY) return 'ontem, ' + timeFmt.format(ms);
  return shortDate(ms, new Date(ms).getFullYear() !== new Date().getFullYear());
}

function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function monthKey(ms) { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
function monthLabel(key) { const [y, m] = key.split('-').map(Number); return cap(monthFmt.format(new Date(y, m - 1, 1))); }
function plural(n, one, many) { return nf.format(n) + ' ' + (n === 1 ? one : many); }
function normalize(s) { return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
function baseName(p) { const parts = p.split(/[\\/]/).filter(Boolean); return parts[parts.length - 1] || p; }
function dirName(p) {
  const t = p.length > 3 ? p.replace(/[\\/]+$/, '') : p;
  const i = Math.max(t.lastIndexOf('\\'), t.lastIndexOf('/'));
  if (i < 0) return p;
  const d = i === 0 ? '/' : t.slice(0, i);
  return /^[a-z]:$/i.test(d) ? d + '\\' : d;
}
function sameSource(a, b) { return a.toLowerCase() === b.toLowerCase(); }
function catLabel(id) { return S.catById.get(id)?.label || 'Outros'; }
const DPR = Math.min(2, window.devicePixelRatio || 1);
function tileThumb() { return Math.min(512, Math.ceil(((S.tile || 100) * DPR) / 32) * 32); }
function stamp(item) { return '&v=' + Math.round(item.modified || 0).toString(36) + (item.size || 0).toString(36); }
function thumbUrl(item, size = tileThumb()) { return 'gaveta://thumb/?s=' + size + '&p=' + encodeURIComponent(item.path) + stamp(item); }
function fileUrl(item) { return 'gaveta://file/?p=' + encodeURIComponent(item.path) + stamp(item); }
const DIRECT_MAX = 300 * 1024;
function isDirect(item) { return item.preview === 'image' && item.size > 0 && item.size <= DIRECT_MAX; }
function tileSrc(item, size) { return isDirect(item) ? fileUrl(item) : thumbUrl(item, size); }
function placeholder(cat) { return `<span class="ph" style="color:var(--c-${cat})">${icon(cat)}</span>`; }

function rootItems() {
  let list = S.source ? S.items.filter((i) => sameSource(i.source, S.source)) : S.items;
  if (S.recent) {
    const since = Date.now() - 7 * DAY;
    list = list.filter((i) => i.date >= since);
  }
  return list;
}

function baseItems() {
  return S.folder || S.topic ? S.folderItems : rootItems();
}

const TOPIC_HEX = { blue: '#4c8dff', purple: '#a78bfa', pink: '#f472b6', orange: '#fb923c', green: '#34d399', teal: '#2dd4bf', yellow: '#fbbf24', red: '#f87171' };
const TOPIC_COLOR_NAMES = { blue: 'Azul', purple: 'Roxo', pink: 'Rosa', orange: 'Laranja', green: 'Verde', teal: 'Turquesa', yellow: 'Amarelo', red: 'Vermelho' };
function topicById(id) { return S.topics.find((t) => t.id === id) || null; }
function topicColor(t) { return TOPIC_HEX[t && t.color] || TOPIC_HEX.blue; }
const FOLDER_PALETTE = {
  amarelo: ['#dc9a0c', '#ffd970', '#f4b91f'],
  azul: ['#2a64c8', '#8fbcff', '#4a8df0'],
  verde: ['#1c8a4c', '#86e3ad', '#2fbf6e'],
  roxo: ['#5f3fbf', '#c8b0ff', '#8b64ee'],
  rosa: ['#b83a76', '#ffadd2', '#ec5f9f'],
  laranja: ['#c75a12', '#ffb583', '#f5843a'],
  vermelho: ['#b3352a', '#ff9d93', '#e5534b'],
  cinza: ['#5d6470', '#d3d8df', '#9aa1ab']
};
const FOLDER_NAMES = { amarelo: 'Amarelo', azul: 'Azul', verde: 'Verde', roxo: 'Roxo', rosa: 'Rosa', laranja: 'Laranja', vermelho: 'Vermelho', cinza: 'Cinza' };

function projectColor(p) { return (S.projectColors && S.projectColors[p]) || 'amarelo'; }

function drawerIcon(cls, color = 'amarelo') {
  const [back, top, bottom] = FOLDER_PALETTE[color] || FOLDER_PALETTE.amarelo;
  const id = `gv-${color}`;
  return `<span class="drawer ${cls}" aria-hidden="true"><svg viewBox="0 0 32 32"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs><path d="M3 8.2C3 6.99 3.99 6 5.2 6h6.13c.58 0 1.14.23 1.55.64L14.6 8.4h12.2c1.21 0 2.2.99 2.2 2.2v13.2c0 1.21-.99 2.2-2.2 2.2H5.2C3.99 26 3 25.01 3 23.8Z" fill="${back}"/><path d="M3 12.6c0-1.21.99-2.2 2.2-2.2h21.6c1.21 0 2.2.99 2.2 2.2v11.2c0 1.21-.99 2.2-2.2 2.2H5.2C3.99 26 3 25.01 3 23.8Z" fill="url(#${id})"/><path d="M5.2 10.4h21.6c1.21 0 2.2.99 2.2 2.2v.6c0-1.21-.99-2.2-2.2-2.2H5.2C3.99 11 3 11.99 3 13.2v-.6c0-1.21.99-2.2 2.2-2.2Z" fill="#fff" opacity=".45"/></svg></span>`;
}

function isProjectsRoot(p) { return !!p && S.projectPaths.some((x) => sameSource(x, p)); }

function matchCat(item, cat) {
  if (cat === 'tudo') return true;
  if (cat === 'recentes') return item.date >= Date.now() - 7 * DAY;
  return item.cat === cat;
}

const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

function compare(a, b) {
  const s = SORTS[S.sort];
  const byName = collator.compare(a.name, b.name);
  if (a.dir !== b.dir && (s.key === 'name' || s.key === 'type')) return a.dir ? -1 : 1;
  let r;
  if (s.key === 'date') r = (a.date - b.date) * s.dir;
  else if (s.key === 'size') r = (a.size - b.size) * s.dir;
  else if (s.key === 'type') r = collator.compare(catLabel(a.cat), catLabel(b.cat)) || a.ext.localeCompare(b.ext);
  else r = byName * s.dir;
  return r || byName;
}

function catFiltered() {
  return baseItems().filter((i) => matchCat(i, S.cat));
}

function computeVisible() {
  let list = catFiltered();
  if (S.month !== 'all') list = list.filter((i) => monthKey(i.date) === S.month);
  if (S.size !== 'all') list = list.filter((i) => !i.dir && i.size >= SIZE_MIN[S.size]);
  if (S.query.trim()) {
    const terms = normalize(S.query).split(/\s+/).filter(Boolean);
    list = list.filter((i) => {
      const n = i._n || (i._n = normalize(i.name));
      return terms.every((t) => n.includes(t));
    });
  }
  S.visible = list.sort(compare);
  S.visible.forEach((item, idx) => { item._i = idx; });
}

function groupOf(item) {
  const s = SORTS[S.sort];
  if (s.key !== 'date') return null;
  if (s.dir === -1) {
    const today = startOfDay(Date.now());
    if (item.date >= today) return { key: 'hoje', label: 'Hoje' };
    if (item.date >= today - DAY) return { key: 'ontem', label: 'Ontem' };
    if (item.date >= today - 6 * DAY) return { key: 'semana', label: 'Últimos 7 dias' };
  }
  const k = monthKey(item.date);
  return { key: k, label: monthLabel(k) };
}

function selectedItems() {
  return [...S.selected].map((p) => S.byPath.get(p)).filter(Boolean);
}

let lastSig = null;
let navSeq = 0;
let navigating = false;

function takeScan(fresh) {
  if (fresh.unchanged) return;
  S.items = fresh.items;
  S.sourceInfo = new Map(fresh.sources.map((x) => [x.path.toLowerCase(), x]));
  S.loaded = true;
}

function rebuildIndex() {
  S.byPath = new Map([...S.items, ...S.folderItems].map((i) => [i.path, i]));
  for (const p of [...S.selected]) if (!S.byPath.has(p)) S.selected.delete(p);
  for (const p of [...S.clean.selected]) if (!S.byPath.has(p)) S.clean.selected.delete(p);
  if (S.focus && !S.byPath.has(S.focus)) S.focus = null;
  if (S.clean.dupes) S.clean.dupes = S.clean.dupes.map((g) => g.filter((p) => S.byPath.has(p))).filter((g) => g.length > 1);
}

async function refresh(fromWatch = false) {
  const seq = navSeq;
  const scroller = $('#scroller');
  const [fresh, folder] = await Promise.all([api.scan(fromWatch && S.loaded), S.folder ? api.scanFolder(S.folder) : S.topic ? api.topicItems(S.topic) : null]);
  if (seq !== navSeq) {
    if (fresh.unchanged) return;
    takeScan(fresh);
    lastSig = null;
    if (!navigating) { rebuildIndex(); renderAll(); }
    return;
  }
  if (fresh.unchanged && !folder) return;
  const items = fresh.unchanged ? S.items : fresh.items;
  const sources = fresh.unchanged ? [...S.sourceInfo.values()] : fresh.sources;
  if (folder && folder.topics) S.topics = folder.topics;
  const sig = [...items, ...(folder && folder.ok ? folder.items : [])]
    .map((i) => i.path + '|' + i.size + '|' + i.modified).join('\n') + '#' + (folder ? folder.ok : '') + '#' + sources.map((x) => x.ok).join();
  if (S.loaded && sig === lastSig) return;
  lastSig = sig;
  takeScan(fresh);
  if (folder && !folder.ok) {
    if (S.folder) { await leaveMissing(); return; }
    S.topic = null;
    S.folderItems = [];
  } else S.folderItems = folder ? folder.items : [];
  rebuildIndex();
  const top = scroller.scrollTop;
  renderAll();
  scroller.scrollTop = top;
}

async function leaveMissing() {
  const gone = S.folder;
  toast(`${baseName(gone)} não existe mais`, true);
  let p = dirName(gone);
  for (let i = 0; i < 6 && p && p.length > 3; i++) {
    const r = rootOf(p);
    const loc = r && sameSource(r, p) && !isProjectsRoot(p) ? { ...PLACE, source: p } : { ...PLACE, folder: p, source: r };
    if (await applyLocation(loc, { quiet: true }) !== false) return;
    const up = dirName(p);
    if (up === p) break;
    p = up;
  }
  await applyLocation({ ...PLACE, mode: 'home' });
}

let refreshTimer = null;
function queueRefresh() {
  clearTimeout(refreshTimer);
  if (S.renaming) { S.renaming.stale = true; return; }
  refreshTimer = setTimeout(() => refresh(true), 150);
}

function renderAll() {
  computeVisible();
  renderTabs();
  renderNav();
  renderStatus();
  renderSidebar();
  renderBanner();
  renderFilters();
  renderView();
  renderSelection();
  updateSearchPlaceholder();
}

function paintSelection() {
  for (const p of shownSel) if (!S.selected.has(p)) { const el = elByPath.get(p); if (el) el.classList.remove('sel'); }
  for (const p of S.selected) if (!shownSel.has(p)) { const el = elByPath.get(p); if (el) el.classList.add('sel'); }
  shownSel = new Set(S.selected);
  const focus = S.selected.size > 1 ? S.focus : null;
  if (focus !== shownFocus) {
    const prev = shownFocus && elByPath.get(shownFocus);
    if (prev) prev.classList.remove('focus');
    const next = focus && elByPath.get(focus);
    if (next) next.classList.add('focus');
    shownFocus = focus;
  }
}

function renderSelection() {
  paintSelection();
  if (S.dragging) { renderStatus(); return; }
  renderInspector();
  renderActionbar();
  renderStatus();
}

function sidebarSection(id, title, addAttr, addTitle, body) {
  const open = S.collapsed[id] !== true;
  return `
    <div class="nav-group ${open ? '' : 'closed'}">
      <div class="nav-head">
        <button class="nav-toggle" data-toggle="${id}" aria-expanded="${open}">${icon('chevron', 'tg')}<span>${esc(title)}</span></button>
        ${addAttr ? `<button class="nav-add" ${addAttr} title="${esc(addTitle)}" aria-label="${esc(addTitle)}">${icon('plus')}</button>` : ''}
      </div>
      <div class="nav-body">${body}</div>
    </div>`;
}

let sideHtml = '';
function renderSidebar() {
  const at = sideActive();
  const weekAgo = Date.now() - 7 * DAY;
  let recent = 0;
  for (const i of S.items) if (i.date >= weekAgo) recent++;
  const browseTop = S.mode === 'browse' && !S.folder && !S.topic;
  const place = (attrs, ico, label, count, active) => `
    <button class="nav-item ${active ? 'active' : ''}" ${attrs} title="${esc(label)}">
      <span class="glyph">${icon(ico)}</span><span class="label">${esc(label)}</span>
      <span class="count">${count == null ? '' : nf.format(count)}</span>
    </button>`;

  let html = '<div class="nav-section">'
    + place('data-home', 'home', 'Início', null, S.mode === 'home')
    + place('data-place="tudo"', 'tudo', 'Tudo', S.items.length, browseTop && !S.source && !S.recent)
    + place('data-place="recent"', 'recentes', 'Recentes', recent, browseTop && !S.source && S.recent)
    + place('data-mode="cleanup"', 'limpeza', 'Limpeza', null, S.mode === 'cleanup')
    + '</div>';

  const sources = S.sources.map((src) => {
    const info = S.sourceInfo.get(src.toLowerCase());
    const broken = info && !info.ok;
    const here = activeIn(at, 'source', src);
    return `
      <button class="nav-item ${here(src) ? 'active' : ''} ${broken ? 'warn' : ''}" data-source="${esc(src)}" title="${esc(broken ? src + ' (pasta não encontrada)' : src)}">
        ${broken ? '' : twist(src)}
        <span class="glyph" style="color:var(--c-pastas)">${icon(broken ? 'warning' : 'pastas')}</span>
        <span class="label">${esc(baseName(src))}</span>
        <span class="remove" data-remove="${esc(src)}" title="Tirar da Gaveta">${icon('close')}</span>
        <span class="count">${info && info.ok ? nf.format(info.count) : ''}</span>
      </button>${broken ? '' : treeRows(src, 1, here)}`;
  }).join('') || `<button class="nav-item hint" data-add><span class="glyph">${icon('plus')}</span><span class="label">Adicionar pasta</span></button>`;
  html += sidebarSection('pastas', 'Pastas', 'data-add', 'Adicionar pasta', sources);

  const projects = S.projectPaths.map((p) => {
    const here = activeIn(at, 'project', p);
    return `
      <button class="nav-item ${here(p) ? 'active' : ''}" data-project="${esc(p)}" title="${esc(p)}" draggable="true">
        ${twist(p)}
        <span class="glyph">${drawerIcon('sm', projectColor(p))}</span>
        <span class="label">${esc(baseName(p))}</span>
      </button>${treeRows(p, 1, here)}`;
  }).join('') || `<button class="nav-item hint" data-add-project><span class="glyph">${icon('plus')}</span><span class="label">Adicionar projeto</span></button>`;
  html += sidebarSection('projetos', 'Projetos', 'data-add-project', 'Adicionar projeto', projects);

  const topics = S.topics.map((t) => `
    <button class="nav-item ${S.topic === t.id ? 'active' : ''}" data-topic="${esc(t.id)}" title="${esc(t.name)}">
      <span class="glyph" style="color:${topicColor(t)}">${icon('tag')}</span>
      <span class="label">${esc(t.name)}</span>
      <span class="count">${nf.format(t.count)}</span>
    </button>`).join('') || `<button class="nav-item hint" data-new-topic><span class="glyph">${icon('plus')}</span><span class="label">Criar um tópico</span></button>`;
  html += sidebarSection('topicos', 'Tópicos', 'data-new-topic', 'Novo tópico', topics);
  if (Tree.drives.length) html += sidebarSection('pc', 'Este PC', '', '', Tree.drives.map((d) => driveRow(d, activeIn(at, 'drive', d.path))).join(''));

  if (html === sideHtml) return;
  sideHtml = html;
  keepSideFocus(() => { $('#sidebar').innerHTML = html; });
}

function renderBanner() {
  const el = $('#banner');
  const u = S.update || {};
  if (!S.updateDismissed && ['available', 'downloading', 'ready'].includes(u.state)) {
    let title, text, action;
    if (u.state === 'available') {
      title = `Gaveta ${esc(u.version)} disponível`;
      text = `Você está na ${esc(S.version)}.`;
      action = `<button class="btn accent" data-update="download">Atualizar</button><button class="btn" data-update="later">Depois</button>`;
    } else if (u.state === 'downloading') {
      title = 'Baixando atualização';
      text = `${u.percent || 0}%`;
      action = `<div class="progress inline"><span style="width:${u.percent || 0}%"></span></div>`;
    } else {
      title = `Gaveta ${esc(u.version)} pronta`;
      text = 'Ela reinicia sozinha para terminar de instalar.';
      action = `<button class="btn accent" data-update="install">Reiniciar e atualizar</button><button class="btn" data-update="later">Depois</button>`;
    }
    el.innerHTML = `<div class="banner">${icon('refresh')}<div class="text"><strong>${title}</strong><span>${text}</span></div>${action}</div>`;
    return;
  }
  if (!S.legacy || S.mode !== 'browse') { el.innerHTML = ''; return; }
  const { moved } = S.legacy;
  const text = moved > 0
    ? `Ele moveu ${plural(moved, 'arquivo', 'arquivos')} para subpastas. Dá para devolver tudo e desinstalar.`
    : 'Ele continua movendo os novos downloads para pastas.';
  el.innerHTML = `
    <div class="banner">
      ${icon('info')}
      <div class="text"><strong>O Organizador antigo ainda está instalado</strong><span>${esc(text)}</span></div>
      <button class="btn" data-legacy>${moved > 0 ? 'Desfazer e remover' : 'Remover'}</button>
    </div>`;
}

function placeTitle(t) {
  if (t.mode === 'home') return 'Início';
  if (t.mode === 'cleanup') return 'Limpeza';
  if (t.mode === 'settings') return 'Configurações';
  if (t.folder) return folderName(t.folder);
  if (t.topic) return (topicById(t.topic) || { name: 'Tópico' }).name;
  if (t.recent) return 'Recentes';
  if (t.source) return baseName(t.source);
  return 'Tudo';
}

function titleText() {
  return placeTitle(S);
}

function renderFilters() {
  const el = $('#filters');
  const where = S.mode === 'cleanup' && S.source ? ` <span class="where">em ${esc(baseName(S.source))}</span>` : '';

  if (S.mode === 'settings') {
    el.innerHTML = `<div class="heading"><h1>Configurações</h1></div>`;
    return;
  }

  if (S.mode === 'cleanup') {
    el.innerHTML = `<div class="heading"><h1>Limpeza${where}</h1>
      <div class="sub">Arquivos que você provavelmente não precisa mais. Tudo vai para a Lixeira.</div></div>`;
    return;
  }

  if (S.mode === 'home') { el.innerHTML = ''; return; }

  const base = baseItems();
  const counts = new Map();
  for (const i of base) counts.set(i.cat, (counts.get(i.cat) || 0) + 1);
  const types = [['tudo', 'Tudo', base.length], ...S.cats.filter((c) => counts.get(c.id) || S.cat === c.id).map((c) => [c.id, c.label, counts.get(c.id) || 0])];
  const topic = S.topic && topicById(S.topic);
  const head = `<div class="page-head">
      ${topic ? `<span class="ph-ico" style="color:${topicColor(topic)}">${icon('tag')}</span>` : ''}
      <h1>${esc(titleText())}</h1>${where}
    </div>`;
  const tabs = base.length ? `<div class="typetabs" role="tablist" aria-label="Tipos">${types.map(([id, label, n]) => `
      <button class="tt ${S.cat === id ? 'on' : ''}" data-cat="${id}" role="tab" aria-selected="${S.cat === id}">
        ${id === 'tudo' ? '' : `<span class="tt-dot" style="background:var(--c-${id})"></span>`}${esc(label)}<span class="tt-n">${nf.format(n)}</span>
      </button>`).join('')}</div>` : '';

  const chips = [];
  if (S.query.trim()) chips.push(`<span class="chip">Pesquisa: “${esc(S.query.trim())}”<button data-clear="query" title="Limpar pesquisa">${icon('close')}</button></span>`);
  if (S.month !== 'all') chips.push(`<span class="chip">${esc(monthLabel(S.month))}<button data-clear="month" title="Remover filtro">${icon('close')}</button></span>`);
  if (S.size !== 'all') chips.push(`<span class="chip">${esc(SIZES[S.size])}<button data-clear="size" title="Remover filtro">${icon('close')}</button></span>`);
  el.innerHTML = head + tabs + (chips.length ? `<div class="chips">${chips.join('')}</div>` : '');
}

function updateSearchPlaceholder() {
  $('#search').placeholder = S.mode !== 'browse' ? 'Pesquisar' : `Pesquisar em ${titleText()}`;
}

let observer = null;
function observeThumbs() {
  if (!observer) {
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const img = e.target;
        observer.unobserve(img);
        if (img.dataset.src) { img.src = img.dataset.src; delete img.dataset.src; }
      }
    }, { root: $('#scroller'), rootMargin: '400px 0px' });
  }
  for (const img of $$('#view img[data-src]')) observer.observe(img);
}

function tileHtml(item) {
  const photo = item.cat === 'imagens' || item.cat === 'videos';
  const tip = `${item.name}\n${item.dir ? 'Pasta' : fmtSize(item.size)} · ${fmtWhen(item.date)}`;
  return `
    <div class="tile" data-i="${item._i}" draggable="true" title="${esc(tip)}">
      <div class="thumb ${photo ? 'photo' : ''}">
        <img data-src="${tileSrc(item)}" ${isDirect(item) ? 'data-direct' : ''} alt="" draggable="false" decoding="async">
        ${placeholder(item.cat)}
      </div>
      <div class="name">${esc(item.name)}</div>
    </div>`;
}

function rowHtml(item) {
  return `
    <div class="row" data-i="${item._i}" draggable="true">
      <div class="mini"><img data-src="${tileSrc(item, 32)}" ${isDirect(item) ? 'data-direct' : ''} alt="" draggable="false" decoding="async">${placeholder(item.cat)}</div>
      <div class="nm" title="${esc(item.name)}">${esc(item.name)}</div>
      <div class="dim">${fmtWhen(item.date)}</div>
      <div class="dim">${esc(catLabel(item.cat))}${item.ext ? ' · ' + esc(item.ext.toUpperCase()) : ''}</div>
      <div class="dim num">${item.dir ? '' : fmtSize(item.size)}</div>
    </div>`;
}

function emptyState(iconName, title, text, action = '') {
  return `<div class="empty-state"><div>${icon(iconName)}<strong>${esc(title)}</strong><div>${text}</div>${action}</div></div>`;
}

let tileCache = new Map();
let elByPath = new Map();
let shownSel = new Set();
let shownFocus = null;

function makeEl(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

function setViewHtml(html) {
  const view = $('#view');
  view.innerHTML = html;
  tileCache = new Map();
  elByPath = new Map();
  shownSel = new Set();
  renderListHead();
}

function renderListHead() {
  const el = $('#listhead');
  const show = S.mode === 'browse' && S.view === 'list' && S.visible.length > 0;
  el.hidden = !show;
  if (!show) return;
  const sort = SORTS[S.sort];
  const head = (key, label, cls = '') => `<button class="${cls} ${sort.key === key ? 'on' : ''}" data-sortkey="${key}">${label}${sort.key === key ? icon('chevron', sort.dir === 1 ? 'up' : '') : ''}</button>`;
  el.innerHTML = `<span></span>${head('name', 'Nome')}${head('date', 'Data')}${head('type', 'Tipo')}${head('size', 'Tamanho', 'num')}`;
}

function renderView() {
  const view = $('#view');
  document.body.classList.toggle('home-mode', S.mode === 'home');
  if (S.booting) {
    tileCache = new Map();
    elByPath = new Map();
    view.innerHTML = '';
    return;
  }
  if (S.mode === 'cleanup') { tileCache = new Map(); elByPath = new Map(); renderListHead(); renderCleanup(); return; }
  if (S.mode === 'settings') { tileCache = new Map(); elByPath = new Map(); renderListHead(); renderSettings(); return; }
  if (S.mode === 'home') { tileCache = new Map(); elByPath = new Map(); renderListHead(); renderHome(); return; }

  if (!S.loaded) { setViewHtml(''); return; }

  if (!S.sources.length && !S.folder && !S.topic) {
    setViewHtml(emptyState('pastas', 'Escolha o que organizar', 'Diga quais pastas a Gaveta deve mostrar. Seus arquivos não saem do lugar.',
      `<div class="empty-actions"><button class="btn accent" data-add-downloads>${icon('download')}Usar Downloads</button><button class="btn" data-add>${icon('plus')}Escolher pasta</button></div>`));
    return;
  }

  if (!S.visible.length) {
    if (S.query.trim()) setViewHtml(emptyState('search', 'Nada encontrado', `Nenhum item com “${esc(S.query.trim())}” aqui.`));
    else if (S.month !== 'all' || S.size !== 'all') setViewHtml(emptyState(S.cat === 'tudo' || S.cat === 'recentes' ? 'tudo' : S.cat, 'Nada com esses filtros', 'Tente outro mês ou tamanho.'));
    else if (S.folder) setViewHtml(emptyState('pastas', 'Esta pasta está vazia', ''));
    else if (S.topic && !S.folderItems.length) setViewHtml(emptyState('tag', 'Tópico vazio', 'Clique com o botão direito em qualquer arquivo e escolha “Adicionar a um tópico”.'));
    else setViewHtml(emptyState(S.cat === 'tudo' ? 'tudo' : S.cat, 'Nada por aqui', S.recent ? 'Nada novo nos últimos 7 dias.' : 'Quando aparecer algo desse tipo, ele aparece aqui.'));
    return;
  }

  renderListHead();
  const list = S.view === 'list';
  const sections = [];
  const nextCache = new Map();
  elByPath = new Map();
  let current = null, container = null, count = 0, titleEl = null;

  const close = () => { if (titleEl) titleEl.querySelector('small').textContent = nf.format(count); };
  const open = (g) => {
    const section = document.createElement('section');
    section.className = 'section';
    titleEl = null;
    if (g) {
      titleEl = makeEl(`<h3 class="section-title">${esc(g.label)}<small></small></h3>`);
      section.appendChild(titleEl);
    }
    container = document.createElement('div');
    container.className = list ? 'list' : 'grid';
    section.appendChild(container);
    sections.push(section);
    count = 0;
  };

  const pending = [];
  for (const item of S.visible) {
    const g = groupOf(item);
    if (!container || (g && g.key) !== (current && current.key)) { close(); current = g; open(g); }
    const sig = (list ? 'l|' : 'g' + tileThumb() + '|') + item.name + '|' + item.size + '|' + item.modified;
    const cached = tileCache.get(item.path);
    let el;
    if (cached && cached.sig === sig) el = cached.el;
    else {
      el = document.createElement('i');
      pending.push({ slot: el, item, sig });
    }
    nextCache.set(item.path, { el, sig });
    container.appendChild(el);
    count++;
  }
  close();

  if (pending.length) {
    const t = document.createElement('template');
    t.innerHTML = pending.map((p) => (list ? rowHtml(p.item) : tileHtml(p.item))).join('');
    const made = [...t.content.children];
    pending.forEach((p, i) => {
      const el = made[i];
      p.slot.replaceWith(el);
      nextCache.set(p.item.path, { el, sig: p.sig });
    });
  }

  for (const item of S.visible) {
    const el = nextCache.get(item.path).el;
    el.dataset.i = item._i;
    el.classList.toggle('sel', S.selected.has(item.path));
    el.classList.remove('focus');
    elByPath.set(item.path, el);
    el.classList.toggle('cut', isCut(item.path));
  }

  view.replaceChildren(...sections);
  tileCache = nextCache;
  shownSel = new Set(S.selected);
  shownFocus = null;
  observeThumbs();
}

let inspectorKey = null;
function renderInspector() {
  const el = $('#inspector');
  if (!S.panel) { inspectorKey = null; return; }
  const sel = selectedItems();
  let key, build;

  if (S.mode === 'settings') {
    key = 'settings|' + S.version;
    build = () => `<div class="insp"><div class="about"><img src="assets/icon.png" alt=""><div><h2>Gaveta</h2><div class="kind">Versão ${esc(S.version || '')}</div></div></div><div class="hint">${icon('info')}<div>Seus downloads organizados, sem mover nada. Atalho para esta página: <kbd>Ctrl</kbd>+<kbd>,</kbd></div></div></div>`;
  } else if (S.mode === 'cleanup') {
    key = 'cleanup';
    build = () => `<div class="insp"><h3>Como funciona</h3><div class="hint">${icon('info')}<div>Marque o que quer jogar fora e use o botão no fim da página. Tudo vai para a Lixeira, então dá para recuperar.</div></div></div>`;
  } else if (sel.length === 1) {
    const it = sel[0];
    key = 'one|' + it.path + '|' + it.size + '|' + it.modified;
    build = () => inspectorSingle(it);
  } else if (sel.length > 1) {
    key = 'multi|' + sel.length + '|' + sel.slice(0, 3).map((i) => i.path).join('|') + '|' + sel.reduce((n, i) => n + i.size, 0);
    build = () => inspectorMulti(sel);
  } else {
    key = 'ov|' + titleText() + '|' + S.visible.length + '|' + S.visible.reduce((n, i) => n + i.size, 0);
    build = () => inspectorOverview();
  }
  if (key === inspectorKey) return;
  inspectorKey = key;
  el.innerHTML = build();
}

function previewHtml(item, big) {
  if (item.preview === 'image' && (big || item.size <= 1.5 * MB)) return `<img src="${fileUrl(item)}" alt="" draggable="false" decoding="async">`;
  if (item.preview === 'image') return `<img src="${thumbUrl(item, 512)}" alt="" draggable="false" decoding="async">`;
  if (item.preview === 'video') return `<video src="${fileUrl(item)}" controls ${big ? 'autoplay' : 'muted'} preload="metadata"></video>`;
  const audio = item.preview === 'audio' ? `<audio src="${fileUrl(item)}" controls preload="none" style="position:absolute;bottom:12px"></audio>` : '';
  const photo = item.cat === 'imagens';
  return `<img src="${thumbUrl(item, 384)}" class="${photo ? '' : 'icon-only'}" alt="" draggable="false" data-fallback>${big ? '' : placeholder(item.cat)}${audio}`;
}

function inspectorSingle(item) {
  const modifiedDiffers = Math.abs(item.modified - item.date) > 60000;
  const framed = item.preview === 'video' || item.preview === 'audio';
  const prop = (label, value, title = '') => `<div><dt>${label}</dt><dd ${title ? `title="${esc(title)}"` : ''}>${value}</dd></div>`;
  return `
    <div class="insp">
      <div class="insp-preview ${framed ? 'framed' : ''}" data-preview>${previewHtml(item, false)}</div>
      <div>
        <h2>${esc(item.name)}</h2>
        <div class="kind"><span style="color:var(--c-${item.cat})">${icon(item.cat)}</span>${esc(catLabel(item.cat))}${item.ext ? ' · ' + esc(item.ext.toUpperCase()) : ''}</div>
      </div>
      <div class="actions">
        <button class="btn accent" data-act="open">${item.dir ? 'Abrir pasta' : 'Abrir'}</button>
        <div class="row2">
          <button class="btn" data-act="reveal">${icon('reveal')}Mostrar</button>
          <button class="btn" data-act="copypath">${icon('copy')}Copiar caminho</button>
        </div>
      </div>
      <div class="divider"></div>
      <dl class="props">
        ${item.dir ? '' : prop('Tamanho', fmtSize(item.size) + ` <span style="color:var(--text-3)">(${nf.format(item.size)} bytes)</span>`)}
        ${prop('Chegou em', esc(fullFmt.format(item.date)))}
        ${modifiedDiffers ? prop('Modificado em', esc(fullFmt.format(item.modified))) : ''}
        ${prop('Local', esc(dirName(item.path)), item.path)}
      </dl>
      <div class="divider"></div>
      <div class="hint">${icon('info')}<div>Arraste da lista direto para o Discord, Blockbench ou qualquer app. <kbd>Espaço</kbd> abre a prévia grande.</div></div>
    </div>`;
}

function inspectorMulti(sel) {
  const total = sel.reduce((n, i) => n + i.size, 0);
  const cards = sel.slice(0, 3).map((item, idx, arr) => {
    const rot = arr.length === 1 ? 0 : (idx - (arr.length - 1) / 2) * 6;
    const shift = arr.length === 1 ? 0 : (idx - (arr.length - 1) / 2) * 24;
    return `<div class="card" style="transform:translate(calc(-50% + ${shift}px), -50%) rotate(${rot}deg);z-index:${idx}">
      <img src="${thumbUrl(item)}" alt="" draggable="false">${placeholder(item.cat)}</div>`;
  }).join('');
  return `
    <div class="insp">
      <div class="stack">${cards}</div>
      <div><h2>${plural(sel.length, 'item selecionado', 'itens selecionados')}</h2><div class="kind">${fmtSize(total)} no total</div></div>
      <div class="actions">
        <button class="btn accent" data-act="open" ${sel.length > 12 ? 'disabled title="Selecione até 12 para abrir de uma vez"' : ''}>Abrir todos</button>
        <div class="row2">
          <button class="btn" data-act="reveal">${icon('reveal')}Mostrar</button>
          <button class="btn" data-act="copypath">${icon('copy')}Copiar caminhos</button>
        </div>
      </div>
      <div class="divider"></div>
      <div class="hint">${icon('info')}<div>Dá para arrastar todos de uma vez para outro app.</div></div>
    </div>`;
}

function inspectorOverview() {
  const list = S.visible;
  const total = list.reduce((n, i) => n + i.size, 0);
  const byCat = new Map();
  for (const i of list) {
    const c = byCat.get(i.cat) || { n: 0, size: 0 };
    c.n++; c.size += i.size;
    byCat.set(i.cat, c);
  }
  const rows = [...byCat.entries()].sort((a, b) => b[1].size - a[1].size || b[1].n - a[1].n);
  const bar = total > 0
    ? rows.filter(([, v]) => v.size > 0).map(([id, v]) => `<span style="flex:${v.size};background:var(--c-${id})" title="${esc(catLabel(id))} · ${fmtSize(v.size)}"></span>`).join('')
    : '';
  const legend = rows.slice(0, 8).map(([id, v]) => `
    <button data-cat="${id}"><span style="color:var(--c-${id})">${icon(id)}</span><span>${esc(catLabel(id))}</span>
    <span class="v">${v.size ? fmtSize(v.size) : nf.format(v.n)}</span></button>`).join('');

  return `
    <div class="insp">
      <div>
        <h3>${esc(titleText())}</h3>
        <div class="big-number">${fmtSize(total)}<small>${plural(list.length, 'item', 'itens')}</small></div>
        ${bar ? `<div class="bar">${bar}</div>` : ''}
      </div>
      ${rows.length > 1 ? `<div class="legend">${legend}</div>` : ''}
      <div class="divider"></div>
      <div class="hint">${icon('info')}<div>Clique para ver detalhes e dois cliques para abrir. Arraste os arquivos direto para outros apps.<br><kbd>Espaço</kbd> prévia · <kbd>Del</kbd> Lixeira · <kbd>Ctrl</kbd>+<kbd>A</kbd> tudo</div></div>
    </div>`;
}

function renderActionbar() {
  const el = $('#commandbar');
  const sel = selectedItems();
  const none = sel.length === 0;
  const browse = S.mode === 'browse';
  const filtered = S.month !== 'all' || S.size !== 'all';
  const one = sel.length === 1;
  const cmd = (id, iconName, label, opts = {}) => `
    <button class="cmd ${opts.cls || ''} ${opts.iconOnly ? 'icon-only' : ''}" data-cmd="${id}" ${opts.disabled ? 'disabled' : ''} title="${esc(opts.title || label)}">
      ${icon(iconName)}${opts.iconOnly ? '' : `<span class="${opts.hideLabel ? 'lbl-hide' : ''}">${esc(label)}</span>`}${opts.menu ? icon('chevron', 'chev') : ''}${opts.dot ? '<span class="dot"></span>' : ''}
    </button>`;

  if (!browse) {
    el.innerHTML = `${cmd('back', 'back', 'Voltar')}<span class="spacer"></span>${cmd('panel', 'panel', 'Detalhes', { cls: S.panel ? 'on' : '', hideLabel: true })}`;
    return;
  }

  const target = pasteTarget();
  el.innerHTML = `
    ${cmd('newfolder', 'newfolder', 'Nova pasta (Ctrl+Shift+N)', { disabled: !target, iconOnly: true })}
    <span class="sep"></span>
    ${cmd('cut', 'cut', 'Recortar (Ctrl+X)', { disabled: none, iconOnly: true })}
    ${cmd('copyfile', 'copy', 'Copiar (Ctrl+C)', { disabled: none, iconOnly: true })}
    ${cmd('paste', 'paste', 'Colar (Ctrl+V)', { disabled: !target, iconOnly: true })}
    ${cmd('rename', 'rename', 'Renomear (F2)', { disabled: !one, iconOnly: true })}
    ${cmd('trash', 'trash', 'Excluir (Del)', { disabled: none, iconOnly: true })}
    <span class="sep"></span>
    ${cmd('sort', 'sort', 'Classificar', { menu: true, hideLabel: true })}
    ${cmd('view', S.view === 'list' ? 'list' : 'grid', 'Visualizar', { menu: true, hideLabel: true })}
    ${cmd('filter', 'filter', 'Filtro', { menu: true, dot: filtered, hideLabel: true })}
    <span class="spacer"></span>
    ${cmd('panel', 'panel', 'Detalhes', { cls: S.panel ? 'on' : '', hideLabel: true })}`;
}

function extractedArchives(items) {
  const dirs = new Set(items.filter((i) => i.dir).map((i) => (i.source + '|' + i.name).toLowerCase()));
  return items.filter((i) => {
    if (i.cat !== 'compactados') return false;
    let base = i.name.replace(/\.(tar\.gz|tar\.xz|tar\.bz2|[^.]+)$/i, '');
    if (dirs.has((i.source + '|' + base).toLowerCase())) return true;
    base = base.replace(/\s\(\d+\)$/, '');
    return dirs.has((i.source + '|' + base).toLowerCase());
  });
}

function cleanupData() {
  const items = rootItems();
  const files = items.filter((i) => !i.dir);
  const monthAgo = Date.now() - 30 * DAY;
  return {
    extracted: extractedArchives(items).sort((a, b) => b.size - a.size),
    installers: files.filter((i) => i.cat === 'programas' && i.date < monthAgo).sort((a, b) => b.size - a.size),
    largest: files.filter((i) => i.size >= 50 * MB).sort((a, b) => b.size - a.size).slice(0, 30)
  };
}

function cRow(item, tag = '') {
  const checked = S.clean.selected.has(item.path);
  return `
    <label class="c-row" data-path="${esc(item.path)}">
      <input type="checkbox" class="cb" data-clean="${esc(item.path)}" ${checked ? 'checked' : ''}>
      <span class="mini"><img data-src="${thumbUrl(item, 64)}" alt="" draggable="false">${placeholder(item.cat)}</span>
      <span style="min-width:0"><div class="nm" title="${esc(item.name)}">${esc(item.name)}</div>
        <div class="sm">${fmtWhen(item.date)} · ${esc(baseName(item.source))}</div></span>
      <span class="tag">${tag || fmtSize(item.size)}</span>
    </label>`;
}

function cardHtml(id, iconName, title, desc, items, body) {
  const size = items.reduce((n, i) => n + i.size, 0);
  const allOn = items.length > 0 && items.every((i) => S.clean.selected.has(i.path));
  const action = items.length
    ? `<button class="btn" data-clean-all="${id}">${allOn ? 'Desmarcar tudo' : 'Marcar tudo'}</button>`
    : '';
  return `
    <div class="card-block">
      <div class="card-head">
        ${icon(iconName)}
        <div class="t"><strong>${esc(title)}</strong><span>${desc}${items.length ? ` · ${plural(items.length, 'item', 'itens')}, ${fmtSize(size)}` : ''}</span></div>
        ${action}
      </div>
      ${body}
    </div>`;
}

let cleanupGroups = {};
function renderCleanup() {
  const view = $('#view');
  const d = cleanupData();
  const none = (t) => `<div class="card-body"><div class="none">${t}</div></div>`;
  const rows = (list) => list.length ? `<div class="card-body">${list.map((i) => cRow(i)).join('')}</div>` : null;

  let dupBody, dupItems = [];
  if (S.clean.scanning) {
    const pct = S.clean.total ? Math.round((S.clean.done / S.clean.total) * 100) : 0;
    dupBody = `<div class="card-body"><div class="none">Comparando arquivos… ${S.clean.total ? `${nf.format(S.clean.done)} de ${nf.format(S.clean.total)}` : ''}</div><div class="progress"><span style="width:${pct}%"></span></div></div>`;
  } else if (!S.clean.dupes) {
    dupBody = `<div class="card-body"><div class="none" style="display:flex;align-items:center;justify-content:space-between;gap:12px">
      <span>Compara o conteúdo dos arquivos, não só o nome. Pode levar alguns segundos.</span>
      <button class="btn accent" data-dupes>Procurar duplicados</button></div></div>`;
  } else if (!S.clean.dupes.length) {
    dupBody = none('Nenhum arquivo duplicado.');
  } else {
    const parts = [];
    for (const group of S.clean.dupes) {
      const items = group.map((p) => S.byPath.get(p)).filter(Boolean);
      if (items.length < 2) continue;
      dupItems.push(...items.slice(1));
      parts.push(`<div class="c-group">${plural(items.length, 'cópia', 'cópias')} · ${fmtSize(items[0].size)} cada</div>`);
      parts.push(items.map((it, idx) => cRow(it, idx === 0 ? 'mais antigo' : fmtSize(it.size))).join(''));
    }
    dupBody = `<div class="card-body">${parts.join('')}</div>`;
  }

  cleanupGroups = { extracted: d.extracted, installers: d.installers, largest: d.largest, dupes: dupItems };

  const selItems = [...S.clean.selected].map((p) => S.byPath.get(p)).filter(Boolean);
  const selSize = selItems.reduce((n, i) => n + i.size, 0);

  view.innerHTML = `
    <div class="cleanup">
      ${cardHtml('extracted', 'compactados', 'Compactados já extraídos', 'O .zip tem uma pasta com o mesmo nome do lado', d.extracted, rows(d.extracted) || none('Nenhum compactado já extraído.'))}
      ${cardHtml('dupes', 'copy', 'Arquivos duplicados', 'O mais antigo fica desmarcado', dupItems, dupBody)}
      ${cardHtml('installers', 'programas', 'Instaladores antigos', 'Baixados há mais de 30 dias', d.installers, rows(d.installers) || none('Nenhum instalador antigo.'))}
      ${cardHtml('largest', 'tudo', 'Maiores arquivos', 'Acima de 50 MB', d.largest, rows(d.largest) || none('Nenhum arquivo acima de 50 MB.'))}
      <div class="cleanup-foot">
        <span class="info">${selItems.length ? `${plural(selItems.length, 'marcado', 'marcados')} · ${fmtSize(selSize)}` : 'Nada marcado'}</span>
        <button class="btn danger-fill" data-clean-trash ${selItems.length ? '' : 'disabled'}>Mover para a Lixeira</button>
      </div>
    </div>`;
  observeThumbs();
}

async function scanDuplicates() {
  S.clean.scanning = true; S.clean.done = 0; S.clean.total = 0;
  renderCleanup();
  try {
    const groups = await api.duplicates(rootItems().filter((i) => !i.dir).map((i) => i.path));
    S.clean.dupes = groups;
    for (const g of groups) g.slice(1).forEach((p) => S.clean.selected.add(p));
  } catch {
    toast('Não deu para procurar duplicados', true);
  }
  S.clean.scanning = false;
  if (S.mode === 'cleanup') renderCleanup();
}

function setCategory(cat) {
  navigate({ cat, mode: 'browse' });
}

function setMode(mode) {
  navigate({ ...PLACE, mode, source: mode === 'cleanup' ? S.source : null });
}

function selectOnly(path) {
  S.selected = new Set(path ? [path] : []);
  S.anchor = path;
  S.focus = path;
}

function selectRange(toPath) {
  const from = S.byPath.get(S.anchor);
  const to = S.byPath.get(toPath);
  if (!from || !to || from._i == null || to._i == null) { selectOnly(toPath); return; }
  const [a, b] = from._i < to._i ? [from._i, to._i] : [to._i, from._i];
  S.selected = new Set(S.visible.slice(a, b + 1).map((i) => i.path));
  S.focus = toPath;
}

function itemFromEvent(e) {
  const el = e.target.closest('[data-i]');
  return el ? S.visible[+el.dataset.i] : null;
}

function ensureVisible(path) {
  const el = elByPath.get(path);
  if (el) el.scrollIntoView({ block: 'nearest' });
}

function bindMarquee() {
  const scroller = $('#scroller');
  const view = $('#view');
  let st = null;
  let frame = 0;

  const boxesFor = () => {
    const vr = view.getBoundingClientRect();
    const out = [];
    for (const [path, el] of elByPath) {
      const r = el.getBoundingClientRect();
      out.push({ path, l: r.left - vr.left, t: r.top - vr.top, r: r.right - vr.left, b: r.bottom - vr.top });
    }
    return out;
  };

  const update = () => {
    if (!st) return;
    const vr = view.getBoundingClientRect();
    const x = st.cx - vr.left;
    const y = st.cy - vr.top;
    if (!st.moved && Math.hypot(x - st.x0, y - st.y0) < 4) return;
    if (!st.moved) {
      st.moved = true;
      S.dragging = true;
      st.box = document.createElement('div');
      st.box.className = 'marquee';
      view.appendChild(st.box);
      st.boxes = boxesFor();
    }
    const l = Math.max(0, Math.min(x, st.x0));
    const t = Math.max(0, Math.min(y, st.y0));
    const r = Math.min(view.clientWidth, Math.max(x, st.x0));
    const b = Math.max(y, st.y0);
    st.box.style.cssText = `left:${l}px;top:${t}px;width:${r - l}px;height:${b - t}px`;
    const next = new Set(st.base);
    for (const it of st.boxes) {
      if (it.l < r && it.r > l && it.t < b && it.b > t) {
        if (st.toggle && st.base.has(it.path)) next.delete(it.path);
        else next.add(it.path);
      }
    }
    S.selected = next;
    paintSelection();
    renderStatus();
  };

  const tick = () => {
    frame = 0;
    if (!st) return;
    const sr = scroller.getBoundingClientRect();
    const edge = 36;
    let dy = 0;
    if (st.cy < sr.top + edge) dy = -Math.ceil((sr.top + edge - st.cy) / 3);
    else if (st.cy > sr.bottom - edge) dy = Math.ceil((st.cy - sr.bottom + edge) / 3);
    if (dy && st.moved) scroller.scrollTop += Math.max(-40, Math.min(40, dy));
    update();
    if (dy && st.moved) frame = requestAnimationFrame(tick);
  };

  scroller.addEventListener('mousedown', (e) => {
    if (S.mode !== 'browse' || e.button !== 0) return;
    if (e.target.closest('[data-i], button, a, input, .empty-state')) return;
    if (e.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth) return;
    e.preventDefault();
    scroller.focus({ preventScroll: true });
    hideMenu();
    const vr = view.getBoundingClientRect();
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    if (!additive && S.selected.size) { S.selected.clear(); renderSelection(); }
    st = {
      x0: e.clientX - vr.left, y0: e.clientY - vr.top, cx: e.clientX, cy: e.clientY,
      base: additive ? new Set(S.selected) : new Set(), toggle: e.ctrlKey || e.metaKey, moved: false, box: null, boxes: []
    };
  });

  window.addEventListener('mousemove', (e) => {
    if (!st) return;
    st.cx = e.clientX;
    st.cy = e.clientY;
    if (!frame) frame = requestAnimationFrame(tick);
  });

  scroller.addEventListener('scroll', () => { if (st && st.moved && !frame) frame = requestAnimationFrame(tick); }, { passive: true });

  window.addEventListener('mouseup', () => {
    if (!st) return;
    if (st.box) st.box.remove();
    const moved = st.moved;
    st = null;
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    if (moved) {
      S.dragging = false;
      const last = [...S.selected].pop() || null;
      S.focus = last;
      S.anchor = last;
      renderSelection();
    }
  });
}

async function openItems(items) {
  if (!items.length) return;
  if (items.length === 1 && items[0].dir) { enterFolder(items[0].path); return; }
  const files = items.slice(0, 12).filter((i) => !i.dir);
  for (const d of items.slice(0, 12).filter((i) => i.dir)) newTab({ folder: d.path });
  if (!files.length) return;
  const res = await api.open(files.map((i) => i.path));
  if (res.errors.length) toast('Não deu para abrir: nenhum programa associado a esse tipo', true);
}

async function copyPaths(items) {
  const n = await api.copyPaths(items.map((i) => i.path));
  if (n) toast(n === 1 ? 'Caminho copiado' : `${nf.format(n)} caminhos copiados`);
}

function confirmModal({ title, body, confirm, danger }) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    root.innerHTML = `
      <div class="modal-back">
        <div class="modal" role="dialog" aria-modal="true">
          <div class="body"><h2>${esc(title)}</h2><p>${esc(body)}</p></div>
          <div class="footer">
            <button class="btn ${danger ? 'danger-fill' : 'accent'}" data-m="yes">${esc(confirm)}</button>
            <button class="btn" data-m="no">Cancelar</button>
          </div>
        </div>
      </div>`;
    const prevFocus = document.activeElement;
    const close = (v) => {
      root.innerHTML = '';
      document.removeEventListener('keydown', onKey, true);
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(document.activeElement && document.activeElement.dataset.m === 'no' ? false : true); }
      else if (e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const btns = $$('.modal button', root);
        const i = btns.indexOf(document.activeElement);
        btns[(i + 1) % btns.length].focus();
      } else e.stopPropagation();
    };
    document.addEventListener('keydown', onKey, true);
    root.querySelector('[data-m="no"]').onclick = () => close(false);
    root.querySelector('[data-m="yes"]').onclick = () => close(true);
    root.querySelector('[data-m="yes"]').focus();
  });
}

function dismissToast(el) {
  if (!el || el.classList.contains('out')) return;
  el.classList.add('out');
  setTimeout(() => el.remove(), 220);
}

function toast(text, error = false, action = null) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' err' : '');
  el.setAttribute('role', error ? 'alert' : 'status');
  el.innerHTML = `<span class="badge-ico">${icon(error ? 'close' : 'check')}</span><span class="tx">${esc(text)}</span>${action ? `<button class="t-act">${esc(action.label)}</button>` : ''}`;
  const root = $('#toasts');
  root.appendChild(el);
  while (root.children.length > 4) root.firstChild.remove();
  let timer = null;
  const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => dismissToast(el), ms); };
  arm(action ? 7000 : error ? 6000 : 3000);
  if (action) {
    el.addEventListener('mouseenter', () => clearTimeout(timer));
    el.addEventListener('mouseleave', () => arm(3000));
    el.querySelector('.t-act').onclick = () => { dismissToast(el); action.run(); };
  }
  return el;
}

let flyoutItems = [];
let flyoutAnchor = null;
let flyoutSkip = null;
function openFlyout(items, { x, y, anchor, alignRight } = {}) {
  const el = $('#flyout');
  flyoutItems = items;
  flyoutAnchor = anchor || null;
  el.innerHTML = items.map((it, idx) => {
    if (it.sep) return '<div class="fl-sep"></div>';
    if (it.head) return `<div class="fl-head">${esc(it.head)}</div>`;
    const lead = it.radio != null ? (it.radio ? '<span class="radio"></span>' : '')
      : it.check != null ? (it.check ? icon('check') : '')
      : it.html || (it.icon ? icon(it.icon) : '');
    return `<button class="fl-item ${it.danger ? 'danger' : ''} ${it.now ? 'now' : ''}" data-fl="${idx}" ${it.disabled ? 'disabled' : ''}>
      <span class="lead" ${it.tint ? `style="--tint:${it.tint}"` : ''}>${lead}</span><span class="lbl">${esc(it.label)}</span>${it.key ? `<span class="key">${esc(it.key)}</span>` : ''}</button>`;
  }).join('');
  el.hidden = false;
  el.style.left = '0px'; el.style.top = '0px';
  const r = el.getBoundingClientRect();
  let left = x, top = y;
  if (anchor) {
    const a = anchor.getBoundingClientRect();
    left = alignRight ? a.right - r.width : a.left;
    top = a.bottom + 4;
  }
  el.style.left = Math.max(8, Math.min(left, window.innerWidth - r.width - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(top, window.innerHeight - r.height - 8)) + 'px';
  el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
}

function closeFlyout() {
  const el = $('#flyout');
  if (el.hidden) return;
  el.hidden = true;
  el.innerHTML = '';
  flyoutItems = [];
  flyoutAnchor = null;
}

function pasteTarget() {
  return S.folder || S.source || (S.sources.length === 1 ? S.sources[0] : null);
}

function isCut(p) {
  return !!(S.clip && S.clip.cut && S.clip.set.has(p));
}

function paintCut() {
  for (const [p, el] of elByPath) el.classList.toggle('cut', isCut(p));
}

function showMenu(x, y, items) {
  const one = items.length === 1;
  const it = items[0];
  const folder = one && it.dir;
  openFlyout([
    { label: one ? 'Abrir' : 'Abrir todos', icon: 'open', key: 'Enter', disabled: items.length > 12, run: () => runAction('open') },
    ...(folder ? [
      { label: 'Abrir em nova aba', icon: 'plus', run: () => newTab({ folder: it.path, source: rootOf(it.path) }) },
      { label: IS_WIN ? 'Abrir no Explorador' : 'Abrir no gerenciador de arquivos', icon: 'reveal', run: () => api.openFolder(it.path) }
    ] : []),
    ...(one && !folder ? [
      { label: 'Prévia rápida', icon: 'preview', key: 'Espaço', run: () => runAction('quicklook') },
      ...(IS_WIN ? [{ label: 'Abrir com…', icon: 'openwith', run: () => api.openWith(it.path) }] : [])
    ] : []),
    { sep: true },
    { label: 'Recortar', icon: 'cut', key: 'Ctrl+X', run: () => runAction('cut') },
    { label: 'Copiar', icon: 'copy', key: 'Ctrl+C', run: () => runAction('copy') },
    ...(folder ? [{ label: 'Colar aqui dentro', icon: 'paste', run: () => pasteInto(it.path) }] : []),
    { label: 'Renomear', icon: 'rename', key: 'F2', disabled: !one, run: () => runAction('rename') },
    { label: 'Duplicar', icon: 'copy', key: 'Ctrl+D', run: () => duplicateItems(items) },
    { sep: true },
    { label: 'Compactar em .zip', icon: 'compactados', run: () => compressItems(items) },
    ...(one && isArchive(it) ? [{ label: 'Extrair aqui', icon: 'open', run: () => extractItem(it) }] : []),
    { sep: true },
    { label: one ? 'Copiar caminho' : 'Copiar caminhos', icon: 'copy', key: 'Ctrl+Shift+C', run: () => runAction('copypath') },
    ...(folder ? [] : [{ label: REVEAL_LABEL, icon: 'reveal', run: () => runAction('reveal') }]),
    { label: 'Adicionar a um tópico', icon: 'tag', run: () => topicPicker(x, y, items) },
    ...(S.topic ? [{ label: 'Tirar deste tópico', icon: 'close', run: () => runAction('untopic') }] : []),
    { label: 'Propriedades', icon: 'info', key: 'Alt+Enter', run: () => runAction('props') },
    { sep: true },
    { label: 'Excluir', icon: 'trash', key: 'Del', danger: true, run: () => runAction('trash') }
  ], { x, y });
}

async function showBackgroundMenu(x, y) {
  const target = pasteTarget();
  const step = await api.historyPeek();
  openFlyout([
    { label: 'Nova pasta', icon: 'newfolder', key: 'Ctrl+Shift+N', disabled: !target, run: () => newFolder() },
    { label: 'Colar', icon: 'paste', key: 'Ctrl+V', disabled: !target, run: () => pasteInto(target) },
    ...(step.undo || step.redo ? [{ sep: true }] : []),
    ...(step.undo ? [{ label: `Desfazer ${step.undo}`, icon: 'undo', key: 'Ctrl+Z', run: () => undoLast() }] : []),
    ...(step.redo ? [{ label: `Refazer ${step.redo}`, icon: 'redo', key: 'Ctrl+Y', run: redoLast }] : []),
    { sep: true },
    { label: 'Selecionar tudo', icon: 'check', key: 'Ctrl+A', disabled: !S.visible.length, run: () => { S.selected = new Set(S.visible.map((i) => i.path)); renderSelection(); } },
    { label: 'Atualizar', icon: 'refresh', key: 'F5', run: () => refresh() },
    ...(target ? [{ sep: true }, { label: IS_WIN ? 'Abrir no Explorador' : 'Abrir no gerenciador de arquivos', icon: 'reveal', run: () => api.openFolder(target) }] : [])
  ], { x, y });
}

function hideMenu() { closeFlyout(); }

function runAction(act) {
  const sel = selectedItems();
  closeFlyout();
  switch (act) {
    case 'open': return openItems(sel);
    case 'reveal': if (sel[0]) api.reveal(sel[0].path); return;
    case 'copypath': return copyPaths(sel);
    case 'copy': case 'copyfile': return clipItems(sel, false);
    case 'paste': return pasteInto(pasteTarget());
    case 'newfolder': return newFolder();
    case 'untopic': return removeFromTopic(sel);
    case 'cut': return clipItems(sel, true);
    case 'rename': if (sel.length === 1) startRename(sel[0]); return;
    case 'props': return showProps(sel);
    case 'trash': return trashItems(sel);
    case 'clear': S.selected.clear(); renderSelection(); return;
    case 'quicklook': return openQuicklook();
  }
}

const ARCHIVE_EXTS = new Set(['zip', 'mcaddon', 'mcpack', 'mcworld', 'mctemplate', 'jar', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz']);
function isArchive(item) { return !item.dir && ARCHIVE_EXTS.has((item.ext || '').toLowerCase()); }

async function newFolder() {
  closeFlyout();
  const dir = pasteTarget();
  if (!dir) { toast('Abra uma pasta para criar outra dentro', true); return; }
  const res = await api.mkdir(dir);
  if (res.error) { toast(`Não deu para criar a pasta: ${why(res.error)}`, true); return; }
  await refresh();
  const item = S.byPath.get(res.path);
  if (item && elByPath.has(res.path)) {
    selectOnly(res.path);
    renderSelection();
    ensureVisible(res.path);
    startRename(item);
  } else toast('Pasta criada', false, undoAction(res.undo));
  syncTree();
}

function startRename(item) {
  const el = elByPath.get(item.path);
  if (!el || S.renaming) return;
  const label = el.querySelector('.name, .nm');
  if (!label) return;
  ensureVisible(item.path);
  const input = document.createElement('input');
  input.className = 'rename';
  input.value = item.name;
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Novo nome');
  label.replaceWith(input);
  el.draggable = false;
  el.classList.add('renaming');
  S.renaming = { path: item.path, stale: false };
  const dot = item.dir ? -1 : item.name.lastIndexOf('.');
  input.focus();
  input.setSelectionRange(0, dot > 0 ? dot : item.name.length);

  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    let target = item.path;
    if (commit && value && value !== item.name) {
      const res = await renameItem(item, value);
      if (res) target = res.path;
    }
    const stale = S.renaming && S.renaming.stale;
    S.renaming = null;
    input.replaceWith(label);
    el.draggable = true;
    el.classList.remove('renaming');
    if (target !== item.path) {
      S.selected = new Set([target]);
      S.focus = S.anchor = target;
      await refresh();
      syncTree();
    } else if (stale) await refresh(true);
    $('#scroller').focus();
  };
  for (const ev of ['mousedown', 'click', 'dblclick', 'contextmenu']) input.addEventListener(ev, (e) => e.stopPropagation());
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

async function showProps(items) {
  if (!items.length) return;
  const one = items.length === 1 ? items[0] : null;
  const root = $('#modal-root');
  const rowsHtml = (info) => {
    const rows = [];
    if (one) {
      rows.push(['Tipo', one.dir ? 'Pasta' : `${catLabel(one.cat)}${one.ext ? ' (.' + one.ext.toLowerCase() + ')' : ''}`]);
      rows.push(['Local', dirName(one.path)]);
    } else {
      rows.push(['Itens', nf.format(items.length)]);
      const dirs = new Set(items.map((i) => dirName(i.path)));
      rows.push(['Local', dirs.size === 1 ? [...dirs][0] : 'Vários lugares']);
    }
    if (!info) rows.push(['Tamanho', 'Calculando…']);
    else {
      rows.push(['Tamanho', `${fmtSize(info.size)} (${nf.format(info.size)} bytes)${info.partial ? '+' : ''}`]);
      if (info.dirs || (!one || one.dir)) rows.push(['Contém', `${plural(info.files, 'arquivo', 'arquivos')}, ${plural(info.dirs, 'pasta', 'pastas')}`]);
      if (one && info.items[0]) {
        const f = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeStyle: 'short' });
        rows.push(['Criado', f.format(info.items[0].created)]);
        rows.push(['Modificado', f.format(info.items[0].modified)]);
      }
    }
    return rows.map(([k, v]) => `<div class="pr-k">${esc(k)}</div><div class="pr-v">${esc(v)}</div>`).join('');
  };
  root.innerHTML = `
    <div class="modal-back">
      <div class="modal prop-dlg" role="dialog" aria-modal="true" aria-label="Propriedades">
        <div class="body">
          <div class="pr-head"><span class="pr-ico">${icon(one ? (one.dir ? 'pastas' : one.cat) : 'tudo')}</span><h2>${esc(one ? one.name : `${nf.format(items.length)} itens`)}</h2></div>
          <div class="pr-grid">${rowsHtml(null)}</div>
        </div>
        <div class="footer"><button class="btn accent" data-m="ok">Fechar</button></div>
      </div>
    </div>`;
  const prevFocus = document.activeElement;
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    root.innerHTML = '';
    if (prevFocus && prevFocus.focus) prevFocus.focus();
  };
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); close(); }
  };
  document.addEventListener('keydown', onKey, true);
  root.querySelector('[data-m="ok"]').onclick = close;
  root.querySelector('.modal-back').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) close(); });
  root.querySelector('[data-m="ok"]').focus();
  const info = await api.props(items.map((i) => i.path));
  const grid = root.querySelector('.pr-grid');
  if (grid) grid.innerHTML = rowsHtml(info);
}

function setSort(key) {
  S.sort = key;
  store.set('sort', key);
  renderAll();
}

function setView(view) {
  if (S.view === view) return;
  S.view = view;
  store.set('view', view);
  renderView();
  renderSelection();
}

function togglePanel() {
  S.panel = !S.panel;
  store.set('panel', S.panel);
  document.body.classList.toggle('no-panel', !S.panel);
  renderSelection();
}

function commandMenu(id, anchor) {
  if (id === 'sort') {
    openFlyout(Object.entries(SORTS).map(([k, v]) => ({ label: v.label, radio: S.sort === k, run: () => setSort(k) })), { anchor });
  } else if (id === 'view') {
    const lvl = iconLevel();
    openFlyout([
      ...[4, 3, 2, 1, 0].map((i) => ({ label: ICON_LEVELS[i].label, radio: lvl === i, run: () => setIconLevel(i) })),
      { sep: true },
      { label: 'Painel de detalhes', check: S.panel, run: togglePanel }
    ], { anchor, alignRight: true });
  } else if (id === 'more') {
    const g = S.glass || { material: 'off', level: 2 };
    const set = (patch) => async () => applyGlass(await api.setGlass({ ...g, ...patch }));
    const off = !S.glassSupported;
    openFlyout([
      { head: off ? 'Transparência (precisa do Windows 11)' : 'Transparência' },
      { label: 'Desligada', radio: g.material === 'off', run: set({ material: 'off' }) },
      { label: 'Mica', radio: g.material === 'mica', disabled: off, run: set({ material: 'mica' }) },
      { label: 'Mica Alt', radio: g.material === 'tabbed', disabled: off, run: set({ material: 'tabbed' }) },
      { label: 'Acrílico', radio: g.material === 'acrylic', disabled: off, run: set({ material: 'acrylic' }) },
      { sep: true },
      { head: 'Intensidade' },
      { label: 'Leve', radio: g.level === 1, disabled: off || g.material === 'off', run: set({ level: 1 }) },
      { label: 'Média', radio: g.level === 2, disabled: off || g.material === 'off', run: set({ level: 2 }) },
      { label: 'Forte', radio: g.level === 3, disabled: off || g.material === 'off', run: set({ level: 3 }) },
      { sep: true },
      { label: 'Limpeza', icon: 'limpeza', run: () => setMode('cleanup') },
      { label: 'Adicionar pasta', icon: 'plus', run: addSources },
      { sep: true },
      { label: 'Como funciona', icon: 'info', run: () => showWelcome() },
      { label: 'O que há de novo', icon: 'check', run: showWhatsNew },
      { label: S.canUpdate ? 'Procurar atualizações' : 'Atualizações (só na versão instalada)', icon: 'refresh', disabled: !S.canUpdate, run: () => { S.manualCheck = true; S.updateDismissed = false; api.checkUpdate(); } },
      { head: `Gaveta ${S.version || ''}` }
    ], { anchor });
  } else if (id === 'filter') {
    const months = [...new Set(catFiltered().map((i) => monthKey(i.date)))].sort().reverse();
    if (S.month !== 'all' && !months.includes(S.month)) months.unshift(S.month);
    const setF = (k, v) => () => { S[k] = v; renderAll(); $('#scroller').scrollTop = 0; };
    openFlyout([
      { head: 'Tamanho' },
      ...Object.entries(SIZES).map(([k, v]) => ({ label: v, radio: S.size === k, run: setF('size', k) })),
      { sep: true },
      { head: 'Mês' },
      { label: 'Todos os meses', radio: S.month === 'all', run: setF('month', 'all') },
      ...months.map((m) => ({ label: monthLabel(m), radio: S.month === m, run: setF('month', m) }))
    ], { anchor, alignRight: true });
  }
}

function openQuicklook() {
  const path = S.focus && S.selected.has(S.focus) ? S.focus : [...S.selected][0];
  const item = S.byPath.get(path);
  if (!item) return;
  const el = $('#quicklook');
  el.innerHTML = `
    <button class="icon-btn close" data-ql-close title="Fechar (Esc)">${icon('close')}</button>
    <div class="stage">${previewHtml(item, true)}</div>
    <div class="cap"><strong>${esc(item.name)}</strong><span>${esc(catLabel(item.cat))}${item.dir ? '' : ' · ' + fmtSize(item.size)} · ${esc(fmtWhen(item.date))}</span></div>`;
  el.hidden = false;
}

function closeQuicklook() {
  const el = $('#quicklook');
  if (el.hidden) return;
  el.hidden = true;
  el.innerHTML = '';
}

function moveFocus(delta, extend) {
  if (!S.visible.length) return;
  const current = S.byPath.get(S.focus);
  let idx = current && current._i != null ? current._i : -1;
  if (delta === 'up' || delta === 'down') {
    const cols = columnCount();
    idx = idx < 0 ? 0 : idx + (delta === 'down' ? cols : -cols);
  } else idx = idx < 0 ? 0 : idx + delta;
  idx = Math.max(0, Math.min(S.visible.length - 1, idx));
  const path = S.visible[idx].path;
  if (extend && S.anchor) selectRange(path);
  else selectOnly(path);
  renderSelection();
  ensureVisible(path);
  if (!$('#quicklook').hidden) openQuicklook();
}

function columnCount() {
  if (S.view === 'list') return 1;
  const grid = $('#view .grid');
  if (!grid) return 1;
  return getComputedStyle(grid).gridTemplateColumns.split(' ').length || 1;
}

function bindEvents() {
  const view = $('#view');
  const scroller = $('#scroller');
  let pendingClick = null;

  view.addEventListener('load', (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG') return;
    if (img.hasAttribute('data-direct')) { if (img.naturalWidth <= 128 && img.naturalHeight <= 128) img.classList.add('pixel'); }
    else if (img.naturalWidth <= 48) img.classList.add('icon');
    img.classList.add('ready');
  }, true);
  view.addEventListener('error', (e) => {
    if (e.target.tagName === 'IMG' && api.log) api.log('img error ' + e.target.src);
    if (e.target.tagName === 'IMG') e.target.remove();
  }, true);
  $('#inspector').addEventListener('error', (e) => {
    if (e.target.tagName === 'IMG' && e.target.hasAttribute('data-fallback')) e.target.remove();
    else if (e.target.tagName === 'IMG') e.target.style.visibility = 'hidden';
  }, true);
  $('#inspector').addEventListener('load', (e) => {
    if (e.target.tagName === 'IMG' && e.target.naturalWidth <= 128 && e.target.naturalHeight <= 128 && !e.target.hasAttribute('data-fallback')) e.target.classList.add('pixel');
    if (e.target.tagName === 'IMG' && e.target.hasAttribute('data-fallback')) {
      const ph = e.target.parentElement.querySelector('.ph');
      if (ph) ph.classList.add('gone');
    }
  }, true);

  view.addEventListener('mousedown', (e) => {
    if (S.mode !== 'browse' || e.button === 1) return;
    const item = itemFromEvent(e);
    hideMenu();
    if (!item) return;
    pendingClick = null;
    if (e.shiftKey) selectRange(item.path);
    else if (e.ctrlKey || e.metaKey) {
      if (S.selected.has(item.path)) S.selected.delete(item.path); else S.selected.add(item.path);
      S.anchor = item.path; S.focus = item.path;
    } else if (S.selected.has(item.path)) {
      if (e.button === 0) pendingClick = item.path;
      S.focus = item.path;
    } else selectOnly(item.path);
    renderSelection();
  });

  view.addEventListener('click', (e) => {
    if (S.mode !== 'browse') return;
    const item = itemFromEvent(e);
    if (item && pendingClick === item.path && !e.ctrlKey && !e.shiftKey) {
      selectOnly(item.path);
      renderSelection();
    }
    pendingClick = null;
  });

  bindMarquee();

  view.addEventListener('dblclick', (e) => {
    const item = itemFromEvent(e);
    if (item) openItems([item]);
  });

  view.addEventListener('dragstart', (e) => {
    if (S.mode === 'home') {
      const rc = e.target.closest('[data-home-recent]');
      if (rc) { e.preventDefault(); dragOut([rc.dataset.homeRecent]); }
      return;
    }
    const item = itemFromEvent(e);
    e.preventDefault();
    if (!item) return;
    if (!S.selected.has(item.path)) { selectOnly(item.path); renderSelection(); }
    pendingClick = null;
    dragOut(selectedItems().map((i) => i.path));
  });

  view.addEventListener('contextmenu', (e) => {
    if (S.mode !== 'browse') return;
    const item = itemFromEvent(e);
    e.preventDefault();
    if (!item) {
      if (S.selected.size) { S.selected.clear(); renderSelection(); }
      if (S.sources.length || S.folder) showBackgroundMenu(e.clientX, e.clientY);
      return;
    }
    if (!S.selected.has(item.path)) { selectOnly(item.path); renderSelection(); }
    showMenu(e.clientX, e.clientY, selectedItems());
  });

  $('#listhead').addEventListener('click', (e) => {
    const sortBtn = e.target.closest('[data-sortkey]');
    if (!sortBtn) return;
    const key = sortBtn.dataset.sortkey;
    const map = { name: 'name-asc', type: 'type-asc', size: S.sort === 'size-desc' ? 'size-asc' : 'size-desc', date: S.sort === 'date-desc' ? 'date-asc' : 'date-desc' };
    setSort(map[key] || map.name);
  });

  view.addEventListener('click', (e) => {
    const sortBtn = e.target.closest('[data-sortkey]');
    if (sortBtn) {
      const key = sortBtn.dataset.sortkey;
      const map = { name: 'name-asc', type: 'type-asc', size: 'size-desc', date: S.sort === 'date-desc' ? 'date-asc' : 'date-desc' };
      S.sort = map[key];
      store.set('sort', S.sort);
      renderAll();
      return;
    }
    if (e.target.closest('[data-add-downloads]')) { addDownloads(); return; }
    if (e.target.closest('[data-add]')) { addSources(); return; }
    if (e.target.closest('[data-dupes]')) { scanDuplicates(); return; }
    const all = e.target.closest('[data-clean-all]');
    if (all) {
      const list = cleanupGroups[all.dataset.cleanAll] || [];
      const on = list.every((i) => S.clean.selected.has(i.path));
      for (const i of list) on ? S.clean.selected.delete(i.path) : S.clean.selected.add(i.path);
      renderCleanup();
      return;
    }
    if (e.target.closest('[data-clean-trash]')) {
      const items = [...S.clean.selected].map((p) => S.byPath.get(p)).filter(Boolean);
      trashItems(items, () => { if (S.clean.dupes) S.clean.dupes = S.clean.dupes.map((g) => g.filter((p) => !items.some((i) => i.path === p))); });
    }
  });

  view.addEventListener('click', (e) => {
    if (S.mode !== 'settings') return;
    const b = e.target.closest('[data-set], [data-set-act]');
    if (b && !b.disabled) settingsAction(b);
  });

  view.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-clean]');
    if (!cb) return;
    if (cb.checked) S.clean.selected.add(cb.dataset.clean); else S.clean.selected.delete(cb.dataset.clean);
    const top = scroller.scrollTop;
    renderCleanup();
    scroller.scrollTop = top;
  });

  view.addEventListener('dblclick', (e) => {
    const row = e.target.closest('.c-row');
    if (row) api.reveal(row.dataset.path);
  });

  $('#sidebar').addEventListener('click', async (e) => {
    const remove = e.target.closest('[data-remove]');
    if (remove) {
      e.stopPropagation();
      removeSource(remove.dataset.remove);
      return;
    }
    const tw = e.target.closest('[data-twist]');
    if (tw) { e.stopPropagation(); toggleTree(tw.dataset.twist); return; }
    const toggle = e.target.closest('[data-toggle]');
    if (toggle) {
      const id = toggle.dataset.toggle;
      S.collapsed = { ...S.collapsed, [id]: S.collapsed[id] !== true };
      store.set('collapsed', S.collapsed);
      renderSidebar();
      return;
    }
    if (e.target.closest('[data-add-downloads]')) { addDownloads(); return; }
    if (e.target.closest('[data-add]')) { addSources(); return; }
    if (e.target.closest('[data-new-topic]')) { createTopic(); return; }
    if (e.target.closest('[data-add-project]')) { addProject(); return; }
    if (e.target.closest('[data-home]')) { navigate({ ...PLACE, mode: 'home' }); return; }
    const placeBtn = e.target.closest('[data-place]');
    if (placeBtn) { navigate({ ...PLACE, recent: placeBtn.dataset.place === 'recent' }); return; }
    if (e.target.closest('[data-mode="cleanup"]')) { setMode('cleanup'); return; }
    const topic = e.target.closest('[data-topic]');
    if (topic) { navigate({ ...PLACE, topic: topic.dataset.topic }); return; }
    const dir = e.target.closest('[data-project], [data-tree], [data-drive]');
    if (dir) { enterFolder(sidePath(dir)); return; }
    const src = e.target.closest('[data-source]');
    if (src) navigate({ ...PLACE, source: src.dataset.source });
  });

  const sidebarTarget = (el) => {
    if (el.dataset.source) return { ...PLACE, source: el.dataset.source };
    if (el.dataset.topic) return { ...PLACE, topic: el.dataset.topic };
    if (el.dataset.project || el.dataset.tree || el.dataset.drive) return { ...PLACE, folder: sidePath(el), source: rootOf(sidePath(el)) };
    if (el.dataset.place) return { ...PLACE, recent: el.dataset.place === 'recent' };
    if (el.dataset.home != null) return { mode: 'home' };
    if (el.dataset.mode) return { ...PLACE, mode: el.dataset.mode };
    return null;
  };

  $('#sidebar').addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const el = e.target.closest('.nav-item');
    const loc = el && sidebarTarget(el);
    if (!loc) return;
    e.preventDefault();
    newTab(loc);
  });

  $('#sidebar').addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.nav-item');
    const loc = el && sidebarTarget(el);
    if (!loc) return;
    e.preventDefault();
    if (el.dataset.tree || el.dataset.drive) { folderMenu(sidePath(el), e.clientX, e.clientY); return; }
    const items = [{ label: 'Abrir em nova aba', icon: 'plus', run: () => newTab(loc) }];
    if (el.dataset.topic) {
      const t = topicById(el.dataset.topic);
      if (!t) return;
      items.push(
        { label: 'Renomear', icon: 'rename', run: () => renameTopic(t) },
        { label: 'Mudar cor', icon: 'tag', run: () => openFlyout(Object.keys(TOPIC_HEX).map((c) => ({ label: TOPIC_COLOR_NAMES[c], radio: t.color === c, run: () => setTopicColor(t, c) })), { x: e.clientX, y: e.clientY }) },
        { sep: true },
        { label: 'Excluir tópico', icon: 'trash', danger: true, run: () => deleteTopic(t) }
      );
    } else if (el.dataset.source || el.dataset.project) {
      const p = el.dataset.source || el.dataset.project;
      items.push({ label: IS_WIN ? 'Abrir no Explorador' : 'Abrir no gerenciador de arquivos', icon: 'reveal', run: () => api.openFolder(p) });
      if (el.dataset.source) items.push({ sep: true }, { label: 'Tirar da Gaveta', icon: 'close', danger: true, run: () => removeSource(p) });
      else { projectMenu(p, e.clientX, e.clientY); return; }
    }
    openFlyout(items, { x: e.clientX, y: e.clientY });
  });

  $('#filters').addEventListener('click', (e) => {
    const tt = e.target.closest('[data-cat]');
    if (tt) { setCategory(tt.dataset.cat); return; }
    const clear = e.target.closest('[data-clear]');
    if (!clear) return;
    const key = clear.dataset.clear;
    if (key === 'query') { S.query = ''; $('#search').value = ''; }
    else S[key] = 'all';
    renderAll();
    saveTabs();
  });

  $('#inspector').addEventListener('click', (e) => {
    const cat = e.target.closest('[data-cat]');
    if (cat) { setCategory(cat.dataset.cat); return; }
    const act = e.target.closest('[data-act]');
    if (act) runAction(act.dataset.act);
  });

  $('#commandbar').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cmd]');
    if (!btn || btn.disabled) return;
    const id = btn.dataset.cmd;
    if (flyoutSkip === btn) return;
    if (id === 'sort' || id === 'filter' || id === 'view' || id === 'more') { commandMenu(id, btn); return; }
    if (id === 'panel') { togglePanel(); return; }
    if (id === 'back') { goBack(); return; }
    runAction(id);
  });
  $('#flyout').addEventListener('click', (e) => {
    const b = e.target.closest('[data-fl]');
    if (!b || b.disabled) return;
    const it = flyoutItems[+b.dataset.fl];
    closeFlyout();
    if (it && it.run) it.run();
  });

  $('#banner').addEventListener('click', async (e) => {
    if (e.target.closest('[data-legacy]')) { restoreLegacy(); return; }
    const u = e.target.closest('[data-update]');
    if (!u) return;
    const act = u.dataset.update;
    if (act === 'later') { S.updateDismissed = true; renderBanner(); }
    else if (act === 'download') { S.update = await api.downloadUpdate(); renderBanner(); }
    else if (act === 'install') installUpdate();
  });

  $('#quicklook').addEventListener('load', (e) => {
    const img = e.target;
    if (img.tagName === 'IMG' && !img.hasAttribute('data-fallback') && img.naturalWidth <= 128 && img.naturalHeight <= 128) img.classList.add('pixel');
  }, true);

  $('#quicklook').addEventListener('click', (e) => {
    if (e.target.closest('[data-ql-close]') || e.target === e.currentTarget) closeQuicklook();
  });

  document.addEventListener('mousedown', (e) => {
    if (e.target.closest('#flyout')) return;
    flyoutSkip = flyoutAnchor && flyoutAnchor.contains(e.target) ? flyoutAnchor : null;
    hideMenu();
  }, true);
  window.addEventListener('focus', () => { document.body.classList.add('focused'); wake(); });
  window.addEventListener('blur', () => document.body.classList.remove('focused'));
  window.addEventListener('blur', hideMenu);
  scroller.addEventListener('scroll', hideMenu, { passive: true });
  window.addEventListener('resize', hideMenu);

  const search = $('#search');
  let searchTimer = null;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      S.query = search.value;
      if (S.mode !== 'browse') { S.mode = 'browse'; S.source = null; }
      saveTabs();
      S.selected.clear();
      renderAll();
      $('#scroller').scrollTop = 0;
    }, 90);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (search.value) { search.value = ''; search.dispatchEvent(new Event('input')); }
      else search.blur();
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      scroller.focus();
      if (S.visible.length) { selectOnly(S.visible[0].path); renderSelection(); ensureVisible(S.visible[0].path); }
    }
  });

  document.addEventListener('keydown', (e) => {
    if ($('#modal-root').firstChild) return;
    if (!$('#flyout').hidden) {
      const items = $$('#flyout .fl-item:not(:disabled)');
      const cur = items.findIndex((b) => b.classList.contains('kb'));
      if (e.key === 'Escape') { e.preventDefault(); closeFlyout(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = e.key === 'ArrowDown' ? (cur + 1) % items.length : (cur - 1 + items.length) % items.length;
        focusFlyout(items, next);
        return;
      }
      if (e.key === 'Enter' && cur >= 0) { e.preventDefault(); items[cur].click(); return; }
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        const k = normalize(e.key);
        const order = [...items.slice(cur + 1), ...items.slice(0, cur + 1)];
        const hit = order.find((b) => normalize(b.querySelector('.lbl').textContent).startsWith(k));
        if (hit) focusFlyout(items, items.indexOf(hit));
        return;
      }
    }
    const inField = e.target instanceof Element && e.target.matches('input, select, textarea');
    const ctrl = e.ctrlKey || e.metaKey;

    if (ctrl && e.key.toLowerCase() === 'f') { e.preventDefault(); search.focus(); search.select(); return; }
    if ((ctrl && e.key.toLowerCase() === 'l') || (e.altKey && e.key.toLowerCase() === 'd') || e.key === 'F4') { e.preventDefault(); editAddress(); return; }
    if (inField) return;
    if (e.key === '/') { e.preventDefault(); search.focus(); return; }

    if (!$('#quicklook').hidden) {
      if (e.key === 'Escape' || e.key === ' ') { e.preventDefault(); closeQuicklook(); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); moveFocus(1); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); moveFocus(-1); }
      return;
    }

    if (e.key === 'Escape') {
      hideMenu();
      if (S.clip && S.clip.cut) { S.clip = null; api.clipClear(); paintCut(); return; }
      if (S.selected.size) { S.selected.clear(); renderSelection(); }
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redoLast(); else undoLast(); return; }
    if (ctrl && e.key.toLowerCase() === 'y') { e.preventDefault(); redoLast(); return; }
    if (S.mode !== 'browse') return;

    if (ctrl && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      S.selected = new Set(S.visible.map((i) => i.path));
      renderSelection();
    } else if (ctrl && e.key.toLowerCase() === 'd') {
      if (S.selected.size) { e.preventDefault(); duplicateItems(selectedItems()); }
    } else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'c') {
      if (S.selected.size) { e.preventDefault(); copyPaths(selectedItems()); }
    } else if (ctrl && e.key.toLowerCase() === 'c') {
      if (S.selected.size) { e.preventDefault(); clipItems(selectedItems(), false); }
    } else if (ctrl && e.key.toLowerCase() === 'x') {
      if (S.selected.size) { e.preventDefault(); clipItems(selectedItems(), true); }
    } else if (ctrl && e.key.toLowerCase() === 'v') {
      e.preventDefault(); pasteInto(pasteTarget());
    } else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault(); newFolder();
    } else if (e.key === 'F2') {
      if (S.selected.size === 1) { e.preventDefault(); startRename(selectedItems()[0]); }
    } else if (e.key === 'F5') {
      e.preventDefault(); refresh();
    } else if (e.altKey && e.key === 'Enter') {
      if (S.selected.size) { e.preventDefault(); showProps(selectedItems()); }
    } else if (e.key === 'Enter') {
      if (S.selected.size) { e.preventDefault(); openItems(selectedItems()); }
    } else if (e.key === 'Delete') {
      if (S.selected.size) { e.preventDefault(); trashItems(selectedItems()); }
    } else if (e.key === ' ') {
      if (S.selected.size) { e.preventDefault(); openQuicklook(); }
    } else if (e.key === 'ArrowRight') { e.preventDefault(); moveFocus(1, e.shiftKey); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); moveFocus(-1, e.shiftKey); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); moveFocus('down', e.shiftKey); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveFocus('up', e.shiftKey); }
    else if (e.key === 'Home' && S.visible.length) { e.preventDefault(); selectOnly(S.visible[0].path); renderSelection(); ensureVisible(S.focus); }
    else if (e.key === 'End' && S.visible.length) { e.preventDefault(); selectOnly(S.visible[S.visible.length - 1].path); renderSelection(); ensureVisible(S.focus); }
  });
}

function focusFlyout(items, at) {
  items.forEach((b, i) => b.classList.toggle('kb', i === at));
  items[at].scrollIntoView({ block: 'nearest' });
}

async function installUpdate() {
  if (await api.installUpdate() === 'busy') toast('Espere a cópia terminar para atualizar', true);
}

function copyText(text, done) {
  navigator.clipboard.writeText(text).then(() => toast(done), () => toast('Não deu para copiar', true));
}

let wokeAt = 0;
async function wake() {
  if (S.booting || Date.now() - wokeAt < 3000) return;
  wokeAt = Date.now();
  queueRefresh();
  refreshDrives();
  syncTree();
  if (S.projectPaths.length) loadProjects();
  checkTopics();
}

async function checkTopics() {
  if (!S.topics.length) return;
  const list = await api.topicsCheck();
  if (JSON.stringify(list) === JSON.stringify(S.topics)) return;
  S.topics = list;
  renderSidebar();
  if (S.mode === 'home') renderHome();
}

async function addSources() {
  const st = await api.addSources();
  S.sources = st.sources;
  await refresh();
}

async function removeSource(src) {
  const ok = await confirmModal({
    title: `Tirar “${baseName(src)}” da Gaveta?`,
    body: 'A pasta e os arquivos continuam no seu computador. Ela só deixa de aparecer aqui.',
    confirm: 'Tirar da Gaveta'
  });
  if (!ok) return;
  const st = await api.removeSource(src);
  S.sources = st.sources;
  if (S.source && sameSource(S.source, src)) S.source = null;
  await refresh();
}

function promptModal({ title, label, value = '', confirm }) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    root.innerHTML = `
      <div class="modal-back">
        <form class="modal prompt" role="dialog" aria-modal="true" aria-label="${esc(title)}">
          <div class="body"><h2>${esc(title)}</h2>
            <label class="field"><span>${esc(label)}</span><input type="text" maxlength="80" spellcheck="false" value="${esc(value)}"></label>
          </div>
          <div class="footer">
            <button class="btn accent" type="submit">${esc(confirm)}</button>
            <button class="btn" type="button" data-m="no">Cancelar</button>
          </div>
        </form>
      </div>`;
    const prevFocus = document.activeElement;
    const input = root.querySelector('input');
    const submit = root.querySelector('[type="submit"]');
    const sync = () => { submit.disabled = !input.value.trim(); };
    const close = (v) => {
      document.removeEventListener('keydown', onKey, true);
      root.innerHTML = '';
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
    };
    document.addEventListener('keydown', onKey, true);
    input.addEventListener('input', sync);
    root.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); if (input.value.trim()) close(input.value.trim()); });
    root.querySelector('[data-m="no"]').onclick = () => close(null);
    sync();
    input.focus();
    input.select();
  });
}

async function createTopic(paths = []) {
  closeFlyout();
  const name = await promptModal({ title: 'Novo tópico', label: 'Nome', confirm: 'Criar', value: '' });
  if (!name) return null;
  const res = await api.topicCreate(name, paths);
  S.topics = res.topics;
  renderSidebar();
  if (paths.length) toast(`${plural(paths.length, 'item adicionado', 'itens adicionados')} a “${name}”`);
  else navigate({ ...PLACE, topic: res.id });
  return res.id;
}

async function renameTopic(t) {
  closeFlyout();
  const name = await promptModal({ title: 'Renomear tópico', label: 'Nome', confirm: 'Salvar', value: t.name });
  if (!name || name === t.name) return;
  S.topics = await api.topicUpdate(t.id, { name });
  renderAll();
}

async function setTopicColor(t, color) {
  S.topics = await api.topicUpdate(t.id, { color });
  renderAll();
}

async function deleteTopic(t) {
  closeFlyout();
  const res = await api.topicDelete(t.id);
  S.topics = res.topics;
  if (S.topic === t.id) await navigate({ ...PLACE, mode: 'home' });
  else renderAll();
  toast(`Tópico “${t.name}” excluído. Os arquivos continuam no lugar`, false, undoAction(res.undo));
}

async function addToTopic(id, items) {
  const res = await api.topicAdd(id, items.map((i) => i.path));
  S.topics = res.topics;
  const t = topicById(id);
  renderSidebar();
  toast(res.added ? `${plural(res.added, 'item adicionado', 'itens adicionados')} a “${t ? t.name : 'tópico'}”` : 'Já estava no tópico');
}

async function removeFromTopic(items) {
  if (!S.topic || !items.length) return;
  const res = await api.topicRemove(S.topic, items.map((i) => i.path));
  S.topics = res.topics;
  for (const i of items) S.selected.delete(i.path);
  await reloadTopic();
  toast(`${plural(items.length, 'item saiu', 'itens saíram')} do tópico`, false, undoAction(res.undo));
}

function topicPicker(x, y, items) {
  openFlyout([
    { head: 'Adicionar a um tópico' },
    ...S.topics.map((t) => ({ label: t.name, icon: 'tag', run: () => { closeFlyout(); addToTopic(t.id, items); } })),
    ...(S.topics.length ? [{ sep: true }] : []),
    { label: 'Novo tópico…', icon: 'plus', run: () => createTopic(items.map((i) => i.path)) }
  ], { x, y });
}

async function addProject() {
  const st = await api.addProject();
  if (st.projects.length !== S.projectPaths.length) {
    S.projectPaths = st.projects;
    S.collapsed = { ...S.collapsed, projetos: false };
    store.set('collapsed', S.collapsed);
  }
  await loadProjects();
}

function projectMenu(p, x, y) {
  const loc = { ...PLACE, folder: p, source: rootOf(p) };
  openFlyout([
    { label: 'Abrir', icon: 'open', run: () => enterFolder(p) },
    { label: 'Abrir em nova aba', icon: 'plus', run: () => newTab(loc) },
    { label: 'Abrir no VS Code', icon: 'codigo', run: () => openInCode(p) },
    { label: IS_WIN ? 'Abrir no Explorador' : 'Abrir no gerenciador de arquivos', icon: 'reveal', run: () => api.openFolder(p) },
    { label: 'Copiar caminho', icon: 'copy', run: () => copyText(p, 'Caminho copiado') },
    { sep: true },
    { label: 'Mudar cor', icon: 'pastas', run: () => openFlyout(Object.keys(FOLDER_PALETTE).map((c) => ({ label: FOLDER_NAMES[c], radio: projectColor(p) === c, run: () => setProjectColor(p, c) })), { x, y }) },
    { sep: true },
    { label: 'Tirar dos projetos', icon: 'close', danger: true, run: () => removeProject(p) }
  ], { x, y });
}

async function openInCode(p) {
  const ok = await api.openCode(p);
  if (!ok) toast('Não achei o VS Code instalado', true);
}

async function setProjectColor(p, color) {
  closeFlyout();
  const st = await api.projectColor(p, color);
  S.projectColors = st.projectColors || {};
  renderSidebar();
  if (S.mode === 'home') renderHome();
}

async function moveProject(from, to, after) {
  if (sameSource(from, to)) return;
  const order = S.projectPaths.filter((p) => !sameSource(p, from));
  let i = order.findIndex((p) => sameSource(p, to));
  if (i < 0) i = order.length; else if (after) i++;
  order.splice(i, 0, from);
  const st = await api.reorderProjects(order);
  S.projectPaths = st.projects;
  if (S.projects) {
    const byPath = new Map(S.projects.map((x) => [x.path.toLowerCase(), x]));
    S.projects = S.projectPaths.map((p) => byPath.get(p.toLowerCase())).filter(Boolean);
  }
  renderSidebar();
  if (S.mode === 'home') renderHome();
}

async function removeProject(p) {
  const st = await api.removeProject(p);
  S.projectPaths = st.projects;
  S.projectColors = st.projectColors || {};
  if (S.folder && (sameSource(S.folder, p) || S.folder.toLowerCase().startsWith(p.toLowerCase() + S.sep))) await navigate({ mode: 'home' });
  await loadProjects();
}

let projectsAt = 0;

async function loadProjects(force = true) {
  if (!force && Date.now() - projectsAt < 5000) return;
  projectsAt = Date.now();
  S.projects = S.projectPaths.length ? await api.projects() : [];
  renderSidebar();
  if (S.mode === 'home' && !S.booting) renderHome();
}

async function addDownloads() {
  const st = await api.addDownloads();
  S.sources = st.sources;
  await refresh();
}

async function resetApp() {
  const ok = await confirmModal({
    title: 'Redefinir a Gaveta?',
    body: 'Todas as pastas saem da Gaveta, as configurações voltam ao padrão e a apresentação aparece de novo.\n\nSeus arquivos não são apagados nem movidos.',
    confirm: 'Redefinir',
    danger: true
  });
  if (!ok) return;
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('gaveta.')) localStorage.removeItem(k);
  } catch {}
  await api.resetApp();
}

async function restoreLegacy() {
  const { moved } = S.legacy;
  const ok = await confirmModal({
    title: moved > 0 ? 'Desfazer e remover o Organizador antigo?' : 'Remover o Organizador antigo?',
    body: (moved > 0 ? `Os ${nf.format(moved)} arquivos que ele moveu voltam para onde estavam, e as subpastas vazias que ele criou são apagadas.\n\n` : '') +
      'Depois ele é desinstalado: sai do clique direito, da bandeja e da inicialização do Windows. Nenhum arquivo seu é apagado.',
    confirm: moved > 0 ? 'Desfazer e remover' : 'Remover'
  });
  if (!ok) return;
  toast('Devolvendo os arquivos…');
  try {
    const res = await api.restoreLegacy();
    S.legacy = res.legacy;
    if (res.restored) toast(`${plural(res.restored, 'arquivo voltou', 'arquivos voltaram')} para o lugar`);
    else toast('Organizador antigo removido');
    if (res.failed) toast(`${plural(res.failed, 'arquivo ficou', 'arquivos ficaram')} na subpasta (já existia outro com o mesmo nome ou foi apagado)`, true);
  } catch {
    toast('Não deu para remover o Organizador antigo', true);
  }
  await refresh();
}

const ICON_LEVELS = [
  { tile: null, label: 'Detalhes' },
  { tile: 72, label: 'Ícones pequenos' },
  { tile: 100, label: 'Ícones médios' },
  { tile: 140, label: 'Ícones grandes' },
  { tile: 210, label: 'Ícones extra grandes' }
];
let levelToast = null;

function iconLevel() {
  if (S.view === 'list') return 0;
  const i = ICON_LEVELS.findIndex((l) => l.tile === S.tile);
  return i > 0 ? i : 2;
}

function applyTile() {
  document.documentElement.style.setProperty('--tile', S.tile + 'px');
}

function setIconLevel(i, announce = false) {
  i = Math.max(0, Math.min(ICON_LEVELS.length - 1, i));
  if (i === iconLevel()) return;
  if (i === 0) setView('list');
  else {
    S.tile = ICON_LEVELS[i].tile;
    store.set('tile', S.tile);
    applyTile();
    if (S.view !== 'grid') setView('grid');
    else { renderView(); paintSelection(); }
  }
  renderActionbar();
  renderStatus();
  if (S.mode === 'settings') renderSettings();
  if (announce) showLevel();
}

function showLevel() {
  const text = ICON_LEVELS[iconLevel()].label;
  if (levelToast && levelToast.isConnected) {
    levelToast.querySelector('span:last-child').textContent = text;
    clearTimeout(levelToast._t);
  } else {
    levelToast = document.createElement('div');
    levelToast.className = 'toast';
    levelToast.innerHTML = `<span class="badge-ico">${icon('grid')}</span><span>${text}</span>`;
    $('#toasts').appendChild(levelToast);
  }
  const el = levelToast;
  el._t = setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, 1000);
}

function bindZoom() {
  let acc = 0;
  let last = 0;
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    if (S.mode !== 'browse') return;
    const now = performance.now();
    if (now - last > 400) acc = 0;
    last = now;
    acc += e.deltaY;
    if (Math.abs(acc) >= 60) { setIconLevel(iconLevel() + (acc < 0 ? 1 : -1), true); acc = 0; }
  }, { passive: false });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || S.mode !== 'browse') return;
    if (e.key === '=' || e.key === '+') { e.preventDefault(); setIconLevel(iconLevel() + 1, true); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); setIconLevel(iconLevel() - 1, true); }
  }, true);
}

const WELCOME = [
  {
    hero: 'logo',
    title: 'Bem-vindo à Gaveta',
    text: 'Seus downloads organizados, sem mover nada. A Gaveta lê suas pastas e mostra tudo separado por tipo e por data — os arquivos continuam exatamente onde estão.'
  },
  {
    hero: ['imagens', 'videos', 'audios', 'documentos', 'compactados', 'pastas'],
    title: 'Tudo separado por tipo',
    text: 'Use a barra lateral para ver só imagens, vídeos, documentos e o que mais tiver. Dois cliques numa pasta entram nela, e as abas (Ctrl+T) deixam várias coisas abertas ao mesmo tempo.'
  },
  {
    hero: ['drag', 'preview', 'search', 'trash'],
    title: 'Atalhos que ajudam',
    tips: [
      ['drag', 'Arraste arquivos daqui direto para qualquer outro programa'],
      ['preview', '<kbd>Espaço</kbd> abre a prévia grande do arquivo'],
      ['search', '<kbd>Ctrl</kbd>+<kbd>F</kbd> pesquisa, <kbd>Ctrl</kbd>+roda do mouse muda o tamanho dos ícones'],
      ['trash', '<kbd>Del</kbd> manda para a Lixeira, e dá para recuperar']
    ]
  },
  {
    hero: ['limpeza', 'settings', 'refresh'],
    title: 'E tem mais',
    tips: [
      ['limpeza', 'A Limpeza encontra arquivos repetidos e coisas que você provavelmente não usa mais'],
      ['settings', 'Nas Configurações você escolhe o tema, a transparência e adiciona outras pastas'],
      ['refresh', 'Quando sair versão nova, a Gaveta avisa e atualiza com um clique']
    ]
  }
];

function showWelcome(pages = WELCOME, onDone = null) {
  const root = $('#modal-root');
  const count = pages.length;
  let step = 0;
  let closing = false;

  const heroHtml = (hero) => {
    if (hero === 'logo') return `<div class="w-logo-wrap"><img class="w-logo" src="assets/icon.png" alt=""></div>`;
    return `<div class="w-icons">${hero.map((h, i) => `<span style="--i:${i};color:${S.catById.has(h) ? `var(--c-${h})` : 'var(--accent-text)'}">${icon(h)}</span>`).join('')}</div>`;
  };
  const bodyHtml = (page) => `
    <h2>${esc(page.title)}</h2>
    ${page.text ? `<p>${esc(page.text)}</p>` : ''}
    ${page.tips ? `<ul class="w-tips">${page.tips.map(([ic, t], i) => `<li style="--i:${i}">${icon(ic)}<span>${t}</span></li>`).join('')}</ul>` : ''}`;

  root.innerHTML = `
    <div class="modal-back">
      <div class="modal welcome" role="dialog" aria-modal="true" aria-label="${esc(pages[0].title)}">
        <div class="w-hero">
          ${pages.map((p, i) => `<div class="w-layer" data-i="${i}">${heroHtml(p.hero)}${p.badge ? `<span class="w-badge">${esc(p.badge)}</span>` : ''}</div>`).join('')}
          <button class="w-close" data-w="skip" aria-label="Fechar">${icon('close')}</button>
        </div>
        <div class="w-pages">
          ${pages.map((p, i) => `<div class="w-page" data-i="${i}">${bodyHtml(p)}</div>`).join('')}
        </div>
        <div class="footer w-footer">
          <div class="w-dots">${count > 1 ? pages.map((_, i) => `<button data-dot="${i}" aria-label="Página ${i + 1}"></button>`).join('') : ''}</div>
          ${count > 1 ? '<button class="btn" data-w="prev"></button>' : ''}
          <button class="btn accent" data-w="next"></button>
        </div>
      </div>
    </div>`;

  const modal = root.querySelector('.welcome');
  const layers = [...root.querySelectorAll('.w-layer, .w-page')];
  const dots = [...root.querySelectorAll('[data-dot]')];
  const prevBtn = root.querySelector('[data-w="prev"]');
  const nextBtn = root.querySelector('[data-w="next"]');

  const go = (n) => {
    if (closing) return;
    step = Math.max(0, Math.min(count - 1, n));
    const last = step === count - 1;
    for (const el of layers) {
      const i = Number(el.dataset.i);
      el.classList.toggle('is-on', i === step);
      el.classList.toggle('is-prev', i < step);
      el.classList.toggle('is-next', i > step);
      el.inert = i !== step;
    }
    dots.forEach((d, i) => { d.classList.toggle('on', i === step); d.setAttribute('aria-current', i === step ? 'step' : 'false'); });
    if (prevBtn) prevBtn.textContent = step === 0 ? 'Pular' : 'Voltar';
    nextBtn.textContent = last ? (pages[step].done || 'Começar') : 'Próximo';
    modal.setAttribute('aria-label', pages[step].title);
  };

  const close = () => {
    if (closing) return;
    closing = true;
    store.set('welcomed', true);
    store.set('lastVersion', S.version);
    document.removeEventListener('keydown', onKey, true);
    const back = root.querySelector('.modal-back');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (root.contains(back)) root.innerHTML = '';
      $('#scroller').focus();
      if (onDone) onDone();
    };
    back.classList.add('out');
    back.addEventListener('animationend', (e) => { if (e.target === back) finish(); });
    setTimeout(finish, 260);
  };

  const next = () => (step < count - 1 ? go(step + 1) : close());
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); if (step < count - 1) go(step + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(step - 1); }
    else if (e.key === 'Enter' && !e.target.closest?.('[data-w="prev"], [data-dot], .w-close')) { e.preventDefault(); next(); }
  };
  root.onclick = (e) => {
    const dot = e.target.closest('[data-dot]');
    if (dot) { go(Number(dot.dataset.dot)); return; }
    const b = e.target.closest('[data-w]');
    if (!b) return;
    if (b.dataset.w === 'skip') close();
    else if (b.dataset.w === 'prev') step === 0 ? close() : go(step - 1);
    else next();
  };

  document.addEventListener('keydown', onKey, true);
  go(0);
  nextBtn.focus({ focusVisible: false });
}

function showWhatsNew() {
  const items = (typeof NOVIDADES !== 'undefined' && NOVIDADES[S.version]) || [];
  showWelcome([{
    hero: 'logo',
    badge: `Versão ${S.version}`,
    title: 'O que há de novo',
    text: items.length ? '' : `A Gaveta foi atualizada para a versão ${S.version}.`,
    tips: items.length ? items.map((t) => ['check', esc(t)]) : null,
    done: 'Entendi'
  }]);
}

function openSettings() {
  if (S.mode === 'settings') return;
  navigate({ mode: 'settings', folder: null });
}

function segmented(name, value, options, disabled = false) {
  return `<div class="seg ${disabled ? 'off' : ''}" role="radiogroup">${options.map(([v, l]) =>
    `<button data-set="${name}" data-value="${esc(String(v))}" class="${String(v) === String(value) ? 'on' : ''}" ${disabled ? 'disabled' : ''}>${esc(l)}</button>`).join('')}</div>`;
}

function settingsCard(iconName, title, desc, control) {
  return `<div class="set-card">${icon(iconName)}<div class="t"><strong>${esc(title)}</strong>${desc ? `<span>${desc}</span>` : ''}</div><div class="ctl">${control}</div></div>`;
}

function updateStatusText() {
  const u = S.update || {};
  if (!S.canUpdate) return 'As atualizações funcionam na versão instalada.';
  switch (u.state) {
    case 'checking': return 'Procurando…';
    case 'available': return `Versão ${esc(u.version)} disponível.`;
    case 'downloading': return `Baixando atualização… ${u.percent || 0}%`;
    case 'ready': return `Versão ${esc(u.version)} pronta para instalar.`;
    case 'error': return 'Não deu para procurar agora. Tente de novo mais tarde.';
    case 'none': return 'Você está na versão mais recente.';
    default: return 'A Gaveta procura sozinha quando abre.';
  }
}

function relTime(ms) {
  if (!ms) return '';
  const d = Date.now() - ms;
  if (d < 60 * 1000) return 'agora';
  if (d < 60 * 60 * 1000) return `há ${Math.floor(d / 60000)} min`;
  if (d < DAY) return `há ${Math.floor(d / 3600000)} h`;
  if (d < 2 * DAY) return 'ontem';
  if (d < 30 * DAY) return `há ${Math.floor(d / DAY)} dias`;
  return shortDate(ms, new Date(ms).getFullYear() !== new Date().getFullYear());
}

function renderHome() {
  const view = $('#view');
  const list = S.projects || [];
  const projects = !S.projectPaths.length ? `
      <div class="home-empty">
        ${drawerIcon('lg')}
        <div><strong>Seus projetos ficam aqui</strong><span>Adicione as pastas que você mais usa, de qualquer lugar do PC.</span></div>
        <button class="btn accent" data-add-project>Adicionar projeto</button>
      </div>`
    : `<div class="pj-grid">${(list.length ? list : S.projectPaths.map((p) => ({ path: p, name: baseName(p), ok: true }))).map((p) => `
      <div class="pj-tile ${p.ok === false ? 'missing' : ''}" data-project="${esc(p.path)}" draggable="true">
        <button class="pj-main" data-open-project="${esc(p.path)}" title="${esc(p.path)}">
          ${p.ok === false ? `<span class="pj-ico warn">${icon('warning')}</span>` : drawerIcon('xl', projectColor(p.path))}
          <span class="pj-name">${esc(p.name)}</span>
          <span class="pj-meta">${p.ok === false ? 'Pasta não encontrada' : p.count != null ? `${plural(p.count, 'item', 'itens')} · ${esc(relTime(p.modified))}` : ''}</span>
        </button>
        <div class="pj-actions">
          <button data-pj-act="code" data-path="${esc(p.path)}" title="Abrir no VS Code" aria-label="Abrir no VS Code">${icon('codigo')}</button>
          <button data-pj-act="explorer" data-path="${esc(p.path)}" title="${IS_WIN ? 'Abrir no Explorador' : 'Abrir no gerenciador de arquivos'}" aria-label="Abrir no Explorador">${icon('reveal')}</button>
          <button data-pj-act="copy" data-path="${esc(p.path)}" title="Copiar caminho" aria-label="Copiar caminho">${icon('copy')}</button>
          <button data-pj-act="more" data-path="${esc(p.path)}" title="Mais opções" aria-label="Mais opções">${icon('more')}</button>
        </div>
      </div>`).join('')}
      <button class="pj-tile add" data-add-project><span class="pj-add-ico">${icon('plus')}</span><span class="pj-name">Adicionar projeto</span></button>
    </div>`;

  const shortcuts = [
    ...S.topics.map((t) => `
      <button class="sc" data-home-topic="${esc(t.id)}" title="${esc(t.name)}">
        <span class="sc-ico" style="color:${topicColor(t)};background:color-mix(in srgb, ${topicColor(t)} 16%, transparent)">${icon('tag')}</span><span class="sc-name">${esc(t.name)}</span>
        <span class="sc-n">${plural(t.count, 'item', 'itens')}</span>
      </button>`),
    `<button class="sc add" data-new-topic><span class="sc-ico">${icon('plus')}</span><span class="sc-name">Novo tópico</span><span class="sc-n">${S.topics.length ? 'Junte arquivos' : 'Ex: Referências'}</span></button>`
  ].join('');

  const recent = S.items.filter((i) => !i.dir).sort((a, b) => b.date - a.date).slice(0, 8);
  const recentHtml = recent.length ? recent.map((it) => `
      <button class="rc" data-home-recent="${esc(it.path)}" title="${esc(it.name)}" draggable="true">
        <span class="rc-thumb"><img src="${tileSrc(it, 64)}" alt="" draggable="false" decoding="async" loading="lazy" ${isDirect(it) && it.size < 64 * 1024 ? 'class="pixel"' : ''}>${placeholder(it.cat)}</span>
        <span class="rc-text"><span class="rc-name">${esc(it.name)}</span><span class="rc-meta">${esc(catLabel(it.cat))} · ${esc(relTime(it.date))}</span></span>
      </button>`).join('') : `<div class="home-loading">Nada ainda.</div>`;

  view.innerHTML = `
    <div class="home">
      <div class="home-main">
        <section class="home-sec">
          <div class="hs-head"><h2>Projetos</h2>${S.projectPaths.length > 1 ? '<span class="hs-sub">Arraste para reorganizar</span>' : ''}</div>
          ${projects}
        </section>
        <section class="home-sec">
          <div class="hs-head"><h2>Tópicos</h2></div>
          <div class="sc-grid">${shortcuts}</div>
        </section>
      </div>
      <aside class="home-side">
        <div class="hs-head"><h2>Chegou por último</h2><span class="spacer"></span><button class="btn subtle" data-home-allrecent>Ver tudo</button></div>
        <div class="rc-list">${recentHtml}</div>
      </aside>
    </div>`;
  for (const img of view.querySelectorAll('.rc-thumb img')) {
    img.addEventListener('load', () => img.parentElement.classList.add('loaded'), { once: true });
    img.addEventListener('error', () => img.remove(), { once: true });
  }
}

const PROJECT_MIME = 'application/x-gaveta-project';
let dragProject = null;
let dropEl = null;

function clearDrop() {
  if (dropEl) dropEl.classList.remove('drop-into', 'drop-before', 'drop-after');
  dropEl = null;
}

let outgoing = null;
let hoverKey = null;
let hoverTimer = null;

function dragOut(paths) {
  outgoing = new Set(paths);
  api.startDrag(paths);
}

function dropTargetFor(el, projectDrag) {
  if (!(el instanceof Element)) return null;
  if (projectDrag) {
    const pj = el.closest('[data-project]');
    return pj && dragProject && !sameSource(pj.dataset.project, dragProject) ? { kind: 'reorder', el: pj, path: pj.dataset.project } : null;
  }
  const topic = el.closest('[data-topic], [data-home-topic]');
  if (topic) return { kind: 'topic', el: topic, id: topic.dataset.topic || topic.dataset.homeTopic };
  const pj = el.closest('[data-project]');
  if (pj) return { kind: 'folder', el: pj, path: pj.dataset.project };
  const side = el.closest('#sidebar [data-source], #sidebar [data-tree], #sidebar [data-drive]');
  if (side) return { kind: 'folder', el: side, path: sidePath(side) };
  const crumb = el.closest('#address [data-path]');
  if (crumb) return { kind: 'folder', el: crumb, path: crumb.dataset.path };
  const tab = el.closest('#tabs [data-tab]');
  if (tab) return { kind: 'tab', el: tab, index: +tab.dataset.tab };
  if (S.mode === 'browse' && el.closest('#scroller')) {
    const tile = el.closest('[data-i]');
    const item = tile ? S.visible[+tile.dataset.i] : null;
    if (item && item.dir && !(outgoing && outgoing.has(item.path))) return { kind: 'folder', el: tile, path: item.path };
    if (S.topic) return { kind: 'topic', el: $('#scroller'), id: S.topic };
    const target = pasteTarget();
    if (target) return { kind: 'folder', el: $('#scroller'), path: target };
  }
  return null;
}

function dropIsMove(e) {
  if (e.ctrlKey) return false;
  return outgoing || e.shiftKey ? true : 'auto';
}

function dropCursor(e, wanted) {
  const allowed = String(e.dataTransfer.effectAllowed || 'all').toLowerCase();
  const can = (k) => allowed === 'all' || allowed === 'uninitialized' || allowed.includes(k);
  return [wanted, 'copy', 'link', 'move'].find(can) || 'copy';
}

function dropHint(e, t) {
  const el = $('#drop-hint');
  const inPlace = t && t.kind === 'folder' && outgoing && [...outgoing].every((p) => sameSource(dirName(p), t.path));
  if (!t || t.kind === 'reorder' || t.kind === 'tab' || inPlace && !e.ctrlKey) { el.hidden = true; return; }
  const name = t.kind === 'topic' ? (topicById(t.id) || { name: 'tópico' }).name : baseName(t.path);
  const verb = t.kind === 'topic' ? 'Adicionar a' : dropIsMove(e) === true ? 'Mover para' : dropIsMove(e) === false ? 'Copiar para' : 'Colocar em';
  const text = `${verb} ${name}`;
  if (el.textContent !== text) el.textContent = text;
  el.hidden = false;
  const w = el.offsetWidth;
  const below = e.clientY + 76;
  el.style.transform = `translate(${Math.max(8, Math.min(e.clientX + 6, window.innerWidth - w - 8))}px, ${below > window.innerHeight - 34 ? e.clientY - 40 : below}px)`;
}

function hoverOpen(t) {
  const key = !t ? null : t.kind === 'tab' ? 'tab' + t.index : t.el.querySelector && t.el.querySelector('.twist:not(.on)') ? 'dir' + t.path : null;
  if (key === hoverKey) return;
  hoverKey = key;
  clearTimeout(hoverTimer);
  if (!key) return;
  hoverTimer = setTimeout(() => {
    if (t.kind === 'tab') { if (t.index !== S.activeTab) activateTab(t.index); }
    else toggleTree(t.path, true);
  }, 650);
}

function endDrop() {
  clearDrop();
  hoverOpen(null);
  $('#drop-hint').hidden = true;
}

async function dropPaths(target, paths, move) {
  if (target.kind === 'topic') {
    const res = await api.topicAdd(target.id, paths);
    S.topics = res.topics;
    const t = topicById(target.id);
    renderSidebar();
    if (S.mode === 'home') renderHome();
    toast(res.added ? `${plural(res.added, 'item adicionado', 'itens adicionados')} a “${t ? t.name : 'tópico'}”` : 'Já estava no tópico', !res.added);
    if (S.topic === target.id) await reloadTopic();
    return;
  }
  const list = paths.filter((p) => !sameSource(p, target.path) && (move === false || !sameSource(dirName(p), target.path)));
  if (!list.length) return;
  if (!rootOf(target.path)) await api.allowPath(target.path);
  const res = await putFiles(list, target.path, move);
  if (res) await showPaths(res.done.map((d) => d.to));
}

function bindDragDrop() {
  document.addEventListener('dragstart', (e) => {
    const pj = e.target instanceof Element && e.target.closest('[data-project][draggable="true"]');
    if (!pj) return;
    dragProject = pj.dataset.project;
    e.dataTransfer.setData(PROJECT_MIME, dragProject);
    e.dataTransfer.effectAllowed = 'move';
    pj.classList.add('dragging');
  });
  document.addEventListener('dragend', () => {
    for (const el of document.querySelectorAll('[data-project].dragging')) el.classList.remove('dragging');
    dragProject = null;
    clearDrop();
  });
  document.addEventListener('dragover', (e) => {
    const types = [...e.dataTransfer.types];
    const projectDrag = types.includes(PROJECT_MIME);
    if (!projectDrag && !types.includes('Files')) return;
    const t = dropTargetFor(e.target, projectDrag);
    dropHint(e, t);
    hoverOpen(t);
    if (!t || t.kind === 'tab') { clearDrop(); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = projectDrag ? 'move' : t.kind === 'topic' ? dropCursor(e, 'link') : outgoing && !e.ctrlKey ? dropCursor(e, 'move') : dropCursor(e, 'copy');
    let cls = 'drop-into';
    if (t.kind === 'reorder') {
      const r = t.el.getBoundingClientRect();
      const after = t.el.classList.contains('pj-tile') ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
      cls = after ? 'drop-after' : 'drop-before';
    }
    if (dropEl !== t.el || !t.el.classList.contains(cls)) {
      clearDrop();
      dropEl = t.el;
      t.el.classList.add(cls);
    }
  });
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget || !document.documentElement.contains(e.relatedTarget)) endDrop();
  });
  document.addEventListener('drop', async (e) => {
    const projectDrag = [...e.dataTransfer.types].includes(PROJECT_MIME);
    const t = dropTargetFor(e.target, projectDrag);
    const after = !!dropEl && dropEl.classList.contains('drop-after');
    const move = dropIsMove(e);
    endDrop();
    e.preventDefault();
    if (!t || t.kind === 'tab') return;
    if (t.kind === 'reorder') { await moveProject(dragProject, t.path, after); return; }
    const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
    outgoing = null;
    if (paths.length) await dropPaths(t, paths, move);
  });
  window.addEventListener('mousemove', (e) => { if (outgoing && !e.buttons) { outgoing = null; endDrop(); } }, { passive: true });
}

function bindHome() {
  const view = $('#view');
  view.addEventListener('click', (e) => {
    if (S.mode !== 'home') return;
    const act = e.target.closest('[data-pj-act]');
    if (act) {
      const p = act.dataset.path;
      if (act.dataset.pjAct === 'code') openInCode(p);
      else if (act.dataset.pjAct === 'explorer') api.openFolder(p);
      else if (act.dataset.pjAct === 'copy') copyText(p, 'Caminho copiado');
      else { const r = act.getBoundingClientRect(); projectMenu(p, r.left, r.bottom + 4); }
      return;
    }
    const t = e.target.closest('[data-open-project], [data-home-source], [data-home-topic], [data-home-recent], [data-home-allrecent], [data-add-project], [data-new-topic]');
    if (!t) return;
    if (t.dataset.openProject) enterFolder(t.dataset.openProject);
    else if (t.dataset.homeSource) navigate({ ...PLACE, source: t.dataset.homeSource });
    else if (t.dataset.homeTopic) navigate({ ...PLACE, topic: t.dataset.homeTopic });
    else if (t.dataset.homeRecent) {
      const it = S.byPath.get(t.dataset.homeRecent);
      if (it) openItems([it]);
    } else if (t.dataset.homeAllrecent != null) navigate({ ...PLACE, recent: true });
    else if (t.dataset.addProject != null) addProject();
    else if (t.dataset.newTopic != null) createTopic();
  });
  view.addEventListener('contextmenu', (e) => {
    if (S.mode !== 'home') return;
    const tile = e.target.closest('.pj-tile[data-project]');
    if (tile) { e.preventDefault(); projectMenu(tile.dataset.project, e.clientX, e.clientY); return; }
    const t = e.target.closest('[data-open-project], [data-home-recent], [data-home-topic]');
    if (!t) return;
    e.preventDefault();
    if (t.dataset.homeTopic) {
      const sideEl = document.querySelector(`#sidebar [data-topic="${CSS.escape(t.dataset.homeTopic)}"]`);
      if (sideEl) sideEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: e.clientX, clientY: e.clientY }));
      return;
    }
    const p = t.dataset.openProject || t.dataset.homeRecent;
    const loc = { ...PLACE, folder: p, source: rootOf(p) };
    openFlyout(t.dataset.homeRecent ? [
      { label: REVEAL_LABEL, icon: 'reveal', run: () => api.reveal(p) }
    ] : [
      { label: 'Abrir em nova aba', icon: 'plus', run: () => newTab(loc) },
      { label: IS_WIN ? 'Abrir no Explorador' : 'Abrir no gerenciador de arquivos', icon: 'reveal', run: () => api.openFolder(p) },
      { sep: true },
      { label: 'Tirar dos projetos', icon: 'close', danger: true, run: () => removeProject(p) }
    ], { x: e.clientX, y: e.clientY });
  });
}

function renderSettings() {
  const view = $('#view');
  const g = S.glass || { material: 'off', level: 2 };
  const glassOff = !S.glassSupported;
  const u = S.update || {};
  const updateBtn = u.state === 'available'
    ? `<button class="btn accent" data-set-act="download">Atualizar</button>`
    : u.state === 'ready'
      ? `<button class="btn accent" data-set-act="install">Reiniciar e atualizar</button>`
      : `<button class="btn" data-set-act="check" ${!S.canUpdate || u.state === 'checking' || u.state === 'downloading' ? 'disabled' : ''}>Procurar atualizações</button>`;

  const sources = S.sources.map((src) => `
    <div class="set-row">
      <span style="color:var(--c-pastas)">${icon('pastas')}</span>
      <div class="t"><strong>${esc(baseName(src))}</strong><span>${esc(src)}</span></div>
      <button class="btn" data-set-act="remove" data-path="${esc(src)}">Remover</button>
    </div>`).join('');

  view.innerHTML = `
    <div class="settings">
      <h3 class="set-title">Aparência</h3>
      ${settingsCard('preview', 'Tema', 'Claro deixa o app branco, Escuro deixa preto. Sistema segue o Windows.',
        segmented('theme', S.theme || 'system', [['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Escuro']]))}
      ${settingsCard('view', 'Transparência', glassOff ? (IS_WIN ? 'Precisa do Windows 11.' : 'Disponível só no Windows 11.') : 'Deixa o fundo da janela translúcido, como vidro.',
        segmented('material', g.material, [['off', 'Desligada'], ['mica', 'Mica'], ['tabbed', 'Mica Alt'], ['acrylic', 'Acrílico']], glassOff))}
      ${settingsCard('panel', 'Intensidade', 'Quanto do fundo aparece através da janela.',
        segmented('level', g.level, [[1, 'Leve'], [2, 'Média'], [3, 'Forte']], glassOff || g.material === 'off'))}
      ${settingsCard('grid', 'Tamanho dos ícones', 'Também dá para usar <kbd>Ctrl</kbd> + roda do mouse na lista de arquivos.',
        segmented('icons', iconLevel(), [[0, 'Detalhes'], [1, 'Pequenos'], [2, 'Médios'], [3, 'Grandes'], [4, 'Extra grandes']]))}

      <h3 class="set-title">Pastas</h3>
      <div class="set-card col">
        <div class="set-head">${icon('pastas')}<div class="t"><strong>Pastas na Gaveta</strong><span>A Gaveta mostra o que está dentro delas. Nada é movido.</span></div><button class="btn" data-set-act="add">${icon('plus')}Adicionar pasta</button></div>
        ${sources ? `<div class="set-list">${sources}</div>` : ''}
      </div>
      ${IS_WIN && S.canUpdate ? settingsCard('reveal', 'Abrir pastas com a Gaveta', 'Quando um programa ou o Explorador mandar abrir uma pasta, ela abre aqui numa aba nova. A janela “Salvar como” dos programas continua sendo a do Windows.',
        segmented('defaultapp', S.defaultApp ? 'on' : 'off', [['off', 'Desligado'], ['on', 'Ligado']])) : ''}

      <h3 class="set-title">Arquivos</h3>
      ${settingsCard('trash', 'Confirmar antes de excluir', 'Desligado, o Del manda direto para a Lixeira. Nos dois casos dá para desfazer com <kbd>Ctrl</kbd>+<kbd>Z</kbd>.',
        segmented('confirmtrash', S.confirmTrash ? 'on' : 'off', [['on', 'Ligado'], ['off', 'Desligado']]))}

      <h3 class="set-title">Atualizações</h3>
      ${settingsCard('refresh', `Gaveta ${esc(S.version || '')}`, updateStatusText(), updateBtn)}

      <h3 class="set-title">Ajuda</h3>
      ${settingsCard('info', 'Como funciona', 'Rever a apresentação da Gaveta.', '<button class="btn" data-set-act="welcome">Abrir</button>')}
      ${settingsCard('check', 'O que há de novo', `O que mudou na versão ${esc(S.version || '')}.`, '<button class="btn" data-set-act="whatsnew">Abrir</button>')}
      ${settingsCard('refresh', 'Redefinir a Gaveta', 'Tira todas as pastas, volta as configurações ao padrão e mostra a apresentação de novo. Nenhum arquivo é apagado.', '<button class="btn" data-set-act="reset">Redefinir</button>')}
    </div>`;
}

async function settingsAction(btn) {
  if (btn.dataset.set) {
    const g = { ...(S.glass || { material: 'off', level: 2 }) };
    if (btn.dataset.set === 'icons') { setIconLevel(Number(btn.dataset.value)); return; }
    if (btn.dataset.set === 'confirmtrash') { S.confirmTrash = btn.dataset.value === 'on'; store.set('confirmTrash', S.confirmTrash); renderSettings(); return; }
    if (btn.dataset.set === 'theme') { S.theme = await api.setTheme(btn.dataset.value); renderSettings(); return; }
    if (btn.dataset.set === 'defaultapp') {
      S.defaultApp = await api.setDefaultApp(btn.dataset.value === 'on');
      renderSettings();
      toast(S.defaultApp ? 'Pastas vão abrir na Gaveta' : 'Pastas voltam a abrir no Explorador');
      return;
    }
    if (btn.dataset.set === 'material') g.material = btn.dataset.value;
    else g.level = Number(btn.dataset.value);
    applyGlass(await api.setGlass(g));
    renderSettings();
    return;
  }
  switch (btn.dataset.setAct) {
    case 'add': await addSources(); break;
    case 'remove': {
      const src = btn.dataset.path;
      const ok = await confirmModal({
        title: `Tirar “${baseName(src)}” da Gaveta?`,
        body: 'A pasta e os arquivos continuam no seu computador. Ela só deixa de aparecer aqui.',
        confirm: 'Tirar da Gaveta'
      });
      if (!ok) return;
      const st = await api.removeSource(src);
      S.sources = st.sources;
      if (S.source && sameSource(S.source, src)) S.source = null;
      await refresh();
      break;
    }
    case 'check': S.manualCheck = true; S.updateDismissed = false; S.update = { state: 'checking' }; renderSettings(); api.checkUpdate(); return;
    case 'download': S.update = await api.downloadUpdate(); renderBanner(); break;
    case 'install': installUpdate(); return;
    case 'welcome': showWelcome(); return;
    case 'whatsnew': showWhatsNew(); return;
    case 'reset': resetApp(); return;
  }
  if (S.mode === 'settings') renderSettings();
}

function applyGlass(g) {
  S.glass = g || { material: 'off', level: 2 };
  const root = document.documentElement;
  root.dataset.glass = S.glassSupported ? S.glass.material : 'off';
  root.classList.toggle('mica', root.dataset.glass !== 'off');
  root.dataset.glassLevel = String(S.glass.level);
}

function applyAccent(hex) {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return;
  document.documentElement.style.setProperty('--accent-base', hex);
}

function renderChrome() {
  $('#search-btn').innerHTML = icon('search');
  document.body.classList.toggle('no-panel', !S.panel);
  if (document.hasFocus()) document.body.classList.add('focused');
}

async function init() {
  const st = await api.state();
  S.sources = st.sources;
  S.cats = st.categories;
  S.groups = st.groups;
  S.catById = new Map(st.categories.map((c) => [c.id, c]));
  S.legacy = st.legacy;
  S.sep = st.sep;
  applyAccent(st.accent);
  S.glassSupported = !!st.mica;
  S.theme = st.theme || 'system';
  S.topics = st.topics || [];
  S.projectPaths = st.projects || [];
  S.projectColors = st.projectColors || {};
  S.tile = ICON_LEVELS.some((l) => l.tile === store.get('tile', 100)) ? store.get('tile', 100) : 100;
  applyTile();
  S.version = st.version;
  S.canUpdate = st.canUpdate;
  S.update = st.update;
  api.onUpdate((u) => {
    const wasManual = S.manualCheck;
    if (u.state === 'available' && S.update && S.update.version !== u.version) S.updateDismissed = false;
    S.update = u;
    if (wasManual && (u.state === 'none' || u.state === 'error')) {
      S.manualCheck = false;
      toast(u.state === 'none' ? `Você já está na versão mais recente (${S.version})` : 'Não deu para procurar atualizações agora', u.state === 'error');
    }
    if (wasManual && u.state === 'available') { S.manualCheck = false; S.updateDismissed = false; }
    renderBanner();
    if (S.mode === 'settings') renderSettings();
  });
  applyGlass(st.glass);
  if (st.freshInstall) { store.set('welcomed', false); store.set('lastVersion', null); }
  renderChrome();
  restoreTabs();
  const startDir = await api.startFolder();
  if (startDir) S.tabs[S.activeTab] = blankTab({ mode: 'browse', folder: startDir, source: rootOf(startDir) });
  const first = S.tabs[S.activeTab];
  S.mode = first.mode;
  S.folder = first.folder;
  S.source = first.source;
  bindChrome();
  bindZoom();
  bindEvents();
  bindHome();
  bindDragDrop();
  bindSideKeys();
  bindSideResize();
  renderAll();
  api.onChanged(() => { queueRefresh(); syncTree(1500); });
  api.onJob(onJob);
  api.onRenamed(onRenamed);
  api.onConfig(onConfig);
  api.onDrives((list) => { Tree.drives = list; renderSidebar(); renderTabs(); renderNav(); });
  api.onTheme((t) => applyAccent(t.accent));
  api.onDuplicatesProgress(({ done, total }) => {
    S.clean.done = done; S.clean.total = total;
    if (S.mode === 'cleanup' && S.clean.scanning) {
      const bar = $('.progress span');
      if (bar) bar.style.width = Math.round((done / total) * 100) + '%';
      const label = bar && bar.parentElement.previousElementSibling;
      if (label) label.textContent = `Comparando arquivos… ${nf.format(done)} de ${nf.format(total)}`;
    }
  });
  await Promise.all([refresh(), loadProjects()]);
  S.booting = false;
  await applyLocation(S.tabs[S.activeTab], { restore: true });
  api.onOpenFolder((dir) => newTab({ folder: dir, source: rootOf(dir) }));
  if (IS_WIN && S.canUpdate) api.getDefaultApp().then((on) => { S.defaultApp = on; if (S.mode === 'settings') renderSettings(); });
  refreshDrives();
  checkTopics();
  $('#scroller').focus();
  if (!store.get('welcomed', false)) setTimeout(() => showWelcome(), 300);
  else if (S.canUpdate && store.get('lastVersion', null) !== S.version) setTimeout(showWhatsNew, 300);
}

const VIEW_KEYS = ['cat', 'source', 'mode', 'folder', 'topic', 'recent', 'query', 'month', 'size'];

function snapshot() {
  return { cat: S.cat, source: S.source, mode: S.mode, folder: S.folder, topic: S.topic, recent: S.recent };
}

function sameLoc(a, b) {
  return a.cat === b.cat && a.mode === b.mode && (a.folder || '') === (b.folder || '') && (a.source || '') === (b.source || '')
    && (a.topic || '') === (b.topic || '') && !!a.recent === !!b.recent;
}

const PLACE = { cat: 'tudo', mode: 'browse', source: null, folder: null, topic: null, recent: false };

function rootOf(p) {
  const lower = p.toLowerCase();
  return [...S.sources, ...S.projectPaths].filter((s) => lower === s.toLowerCase() || lower.startsWith(s.toLowerCase().replace(/[\\/]$/, '') + '\\') || lower.startsWith(s.toLowerCase() + '/'))
    .sort((a, b) => b.length - a.length)[0] || null;
}

function onRenamed({ from, to }) {
  const swap = (p) => (p && under(p, from) ? to + p.slice(from.length) : p);
  const fix = (loc) => { if (loc.folder) loc.folder = swap(loc.folder); if (loc.source) loc.source = swap(loc.source); };
  fix(S);
  for (const list of [S.tabs, S.back, S.fwd, ...S.tabs.flatMap((t) => [t.back || [], t.fwd || []])]) list.forEach(fix);
  const open = treeOpen();
  for (const key of [...open]) {
    if (!under(key, from)) continue;
    open.delete(key);
    open.add(treeKey(to + key.slice(from.length)));
    Tree.kids.delete(key);
  }
  syncTree();
}

function onConfig(c) {
  S.sources = c.sources;
  S.projectPaths = c.projects;
  S.projectColors = c.projectColors || {};
  S.topics = c.topics;
  if (S.topic && !topicById(S.topic)) { navigate({ ...PLACE, mode: 'home' }); return; }
  renderSidebar();
  if (S.mode === 'home' && !S.booting) renderHome();
}

function resolveLoc(loc) {
  const mode = loc.mode || 'browse';
  const placeless = mode === 'home' || mode === 'settings';
  const folder = placeless ? null : loc.folder || null;
  const topic = !folder && !placeless && loc.topic && topicById(loc.topic) ? loc.topic : null;
  return {
    mode,
    folder,
    topic,
    cat: placeless ? 'tudo' : loc.cat || 'tudo',
    source: placeless ? null : loc.source || null,
    recent: !folder && !topic && !placeless && !!loc.recent
  };
}

async function applyLocation(loc, { restore = false, quiet = false } = {}) {
  const seq = ++navSeq;
  navigating = true;
  let to = resolveLoc(loc);
  let res = null;
  const slow = setTimeout(() => $('#address').classList.add('loading'), 180);
  try {
    if (to.folder) {
      if (!rootOf(to.folder)) await api.allowPath(to.folder);
      if (seq === navSeq) res = await api.scanFolder(to.folder);
    } else if (to.topic) res = await api.topicItems(to.topic);
  } finally {
    clearTimeout(slow);
    if (seq === navSeq) { navigating = false; $('#address').classList.remove('loading'); }
  }
  if (seq !== navSeq) return null;
  if (to.folder && !(res && res.ok)) {
    if (!quiet) toast(res && res.error === 'ENOENT' ? `${baseName(to.folder)} não existe mais` : `Não deu para abrir ${baseName(to.folder)}`, true);
    if (!restore && !switching) { if (S.folder) api.scanFolder(S.folder); return false; }
    to = resolveLoc({ ...PLACE, mode: 'home' });
    res = null;
  }

  const prev = { folder: S.folder, source: S.source, mode: S.mode };
  Object.assign(S, to);
  switching = false;
  heading = null;
  S.folderItems = res && res.ok ? res.items : [];
  if (res && res.topics) S.topics = res.topics;
  S.month = restore ? loc.month || 'all' : 'all';
  S.size = restore ? loc.size || 'all' : 'all';
  if (restore) {
    S.query = loc.query || '';
    $('#search').value = S.query;
  }
  if (S.mode === 'home') loadProjects(false);
  if (S.folder) pushHistory(S.folder);
  else if (prev.folder) api.unwatchFolder();
  closeQuicklook();

  S.selected = new Set(restore && loc.selected ? loc.selected : []);
  S.focus = restore ? loc.focus || null : null;
  S.anchor = restore ? loc.anchor || null : null;
  rebuildIndex();
  const came = !restore && prev.mode === 'browse' ? childToward(S.folder || S.source, prev.folder) : null;
  const mark = came && S.byPath.has(came) ? came : loc.focus && !restore && S.byPath.has(loc.focus) ? loc.focus : null;
  if (mark) selectOnly(mark);

  renderAll();
  $('#scroller').scrollTop = loc.scroll || 0;
  if (mark && elByPath.has(mark)) ensureVisible(mark);
  const view = $('#view');
  view.classList.remove('enter');
  void view.offsetWidth;
  view.classList.add('enter');
  saveTabs();
  return true;
}

function childToward(dir, inner) {
  if (!dir || !inner || sameSource(dir, inner) || !under(inner, dir)) return null;
  const base = dir.replace(/[\\/]+$/, '');
  return base + S.sep + inner.slice(base.length + 1).split(/[\\/]/)[0];
}

let heading = null;
let switching = false;

function here() {
  return heading ? { ...snapshot(), ...resolveLoc(heading), scroll: 0, focus: null } : { ...snapshot(), scroll: $('#scroller').scrollTop, focus: S.focus };
}

async function navigate(patch) {
  const from = here();
  const to = { ...from, ...patch, scroll: 0, focus: null };
  if (to.folder && !to.source) to.source = rootOf(to.folder);
  if (sameLoc(from, to) && !S.query) { if (!heading) renderAll(); return true; }
  if (S.query) { S.query = ''; $('#search').value = ''; }
  const fwd = S.fwd;
  S.back.push(from);
  if (S.back.length > 100) S.back.shift();
  S.fwd = [];
  heading = to;
  const ok = await applyLocation(to);
  if (ok === false) {
    if (S.back[S.back.length - 1] === from) S.back.pop();
    S.fwd = fwd;
    heading = null;
    renderNav();
  }
  return ok;
}

async function step(take, give) {
  if (!take.length) return;
  const mark = here();
  const to = take.pop();
  give.push(mark);
  heading = to;
  const ok = await applyLocation(to);
  if (ok === false) {
    if (give[give.length - 1] === mark) give.pop();
    heading = null;
    renderNav();
  }
}

const goBack = () => step(S.back, S.fwd);
const goForward = () => step(S.fwd, S.back);

function parentLocation() {
  if (S.mode === 'home') return null;
  if (S.folder) {
    const root = rootOf(S.folder);
    if (isProjectsRoot(S.folder)) return { mode: 'home' };
    const parent = dirName(S.folder);
    if (root && isProjectsRoot(root) && (sameSource(parent, root) || parent.length <= root.length)) return { ...PLACE, folder: root, source: root };
    if (!root) return parent && parent !== S.folder && parent.length < S.folder.length ? { ...PLACE, folder: parent } : { mode: 'home' };
    if (sameSource(parent, root) || parent.length < root.length) return { ...PLACE, source: root };
    return { ...PLACE, folder: parent, source: root };
  }
  if (S.mode === 'browse' && S.cat !== 'tudo') return { ...snapshot(), cat: 'tudo' };
  return { mode: 'home' };
}

function goUp() {
  const to = parentLocation();
  if (to) navigate(to);
}

function enterFolder(path) {
  navigate({ ...PLACE, folder: path, source: rootOf(path) });
}

function currentPath() {
  if (S.mode !== 'browse') return '';
  return S.folder || (S.topic || S.recent ? '' : S.source || '');
}

function pushHistory(dir) {
  const list = (store.get('history', []) || []).filter((p) => p.toLowerCase() !== dir.toLowerCase());
  list.unshift(dir);
  store.set('history', list.slice(0, 20));
}

function editAddress() {
  const el = $('#address');
  if (el.querySelector('.addr-input')) { el.querySelector('.addr-input').select(); return; }
  closeFlyout();
  const start = currentPath() || placeTitle(S);
  el.classList.add('editing');
  el.innerHTML = `<input class="addr-input" spellcheck="false" aria-label="Endereço" aria-autocomplete="list" value="${esc(start)}">`;
  const input = el.querySelector('input');
  const box = document.createElement('div');
  box.className = 'addr-suggest';
  box.setAttribute('role', 'listbox');
  document.body.appendChild(box);
  const place = () => {
    const r = el.getBoundingClientRect();
    box.style.left = `${r.left}px`;
    box.style.top = `${r.bottom + 4}px`;
    box.style.width = `${r.width}px`;
  };
  place();

  let options = [];
  let active = -1;
  let seq = 0;
  let closed = false;
  const paint = () => {
    box.hidden = !options.length;
    box.innerHTML = options.map((p, i) => `<div class="as-item ${i === active ? 'on' : ''}" role="option" data-i="${i}">${icon('pastas')}<span>${esc(p)}</span></div>`).join('');
  };
  const update = async () => {
    const v = input.value.trim();
    const mine = ++seq;
    const history = store.get('history', []) || [];
    let list;
    if (!v || v === start) list = history.slice(0, 10);
    else {
      const lower = v.toLowerCase();
      const fromHistory = history.filter((p) => p.toLowerCase().includes(lower));
      const looksPath = /^([a-z]:|[\\/~%])/i.test(v);
      const completions = looksPath ? await api.completePath(v) : [];
      if (mine !== seq || closed) return;
      list = [...new Set([...completions, ...fromHistory])].slice(0, 10);
    }
    options = list;
    active = -1;
    paint();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    box.remove();
    el.classList.remove('editing');
    renderNav();
  };
  const go = async (value) => {
    const v = value.trim();
    if (!v || v === start) { close(); $('#scroller').focus(); return; }
    const res = await api.resolvePath(v);
    if (res.error) { toast('Não encontrei esse endereço', true); input.focus(); input.select(); return; }
    close();
    if (!await navigate({ ...PLACE, folder: res.dir, source: rootOf(res.dir) })) return;
    if (res.file) {
      const it = S.byPath.get(res.file);
      if (it) { selectOnly(it.path); renderSelection(); ensureVisible(it.path); }
    }
    $('#scroller').focus();
  };

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); $('#scroller').focus(); }
    else if (e.key === 'Enter') { e.preventDefault(); go(active >= 0 ? options[active] : input.value); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!options.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length + 1) % (options.length + 1) - 0;
      if (active === options.length) active = -1;
      paint();
      if (active >= 0) input.value = options[active];
    } else if (e.key === 'Tab' && options.length) {
      e.preventDefault();
      input.value = options[Math.max(0, active)] + S.sep;
      update();
    }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) close(); }, 120));
  box.addEventListener('mousedown', (e) => {
    const it = e.target.closest('[data-i]');
    if (!it) return;
    e.preventDefault();
    go(options[+it.dataset.i]);
  });
  input.focus();
  input.select();
  update();
}

function renderNav() {
  if ($('#address').classList.contains('editing')) return;
  $('#nav-back').disabled = !S.back.length;
  $('#nav-fwd').disabled = !S.fwd.length;
  $('#nav-up').disabled = !parentLocation();

  const parts = [];
  const add = (label, loc, dir = '') => parts.push({ label, loc, dir });
  const root = S.folder ? rootOf(S.folder) : S.source;
  if (S.mode === 'home') add('Início', { mode: 'home' });
  else if (S.mode === 'cleanup') add('Limpeza', { ...PLACE, mode: 'cleanup', source: S.source });
  else if (S.mode === 'settings') add('Configurações', { ...PLACE, mode: 'settings' });
  else if (S.topic) add(titleText(), { ...PLACE, topic: S.topic });
  else if (S.recent) add('Recentes', { ...PLACE, recent: true });
  else if (root) {
    const proj = isProjectsRoot(root);
    add(baseName(root), proj ? { ...PLACE, folder: root, source: root } : { ...PLACE, source: root }, root);
    if (S.folder) {
      const rel = S.folder.slice(root.replace(/[\\/]$/, '').length).split(/[\\/]/).filter(Boolean);
      let acc = root.replace(/[\\/]$/, '');
      for (const part of rel) {
        acc += S.sep + part;
        add(part, { ...PLACE, source: root, folder: acc }, acc);
      }
    }
  } else if (S.folder) {
    const chain = [];
    for (let p = S.folder; ; ) {
      chain.unshift(p);
      const up = dirName(p);
      if (up === p || up.length >= p.length) break;
      p = up;
    }
    for (const p of chain) add(folderName(p), { ...PLACE, folder: p }, p);
  } else add('Tudo', { ...PLACE });
  if (S.mode === 'browse' && S.cat !== 'tudo') add(catLabel(S.cat), snapshot());
  const chev = (dir, next) => `<button class="chev" data-chev="${esc(dir)}" data-next="${esc(next || '')}" title="${dir ? `Pastas em ${esc(baseName(dir))}` : 'Ir para'}" tabindex="-1">${icon('chevronRight')}</button>`;
  const html = [`<button class="crumb home" data-crumb='${esc(JSON.stringify({ mode: 'home' }))}' title="Início">${icon('home')}</button>`];
  parts.forEach((c, i) => {
    const up = i ? parts[i - 1].dir : '';
    html.push(i && !up ? `<span class="chev">${icon('chevronRight')}</span>` : chev(up, c.dir));
    html.push(`<button class="crumb" data-crumb='${esc(JSON.stringify(c.loc))}' ${c.dir ? `data-path="${esc(c.dir)}"` : ''}>${esc(c.label)}</button>`);
  });
  const here = currentPath();
  if (here && S.cat === 'tudo' && baseItems().some((i) => i.dir)) html.push(chev(here, ''));
  const el = $('#address');
  el.innerHTML = html.join('');
  el.scrollLeft = el.scrollWidth;
}

function renderStatus() {
  const el = $('#statusbar');
  if (!el) return;
  const sel = selectedItems();
  const size = sel.reduce((n, i) => n + i.size, 0);
  const left = S.mode !== 'browse' ? '' : `<span>${plural(S.visible.length, 'item', 'itens')}</span>`;
  const mid = sel.length ? `<span class="sbar-sep"></span><span>${plural(sel.length, 'item selecionado', 'itens selecionados')}${size ? '  ' + fmtSize(size) : ''}</span>` : '';
  el.innerHTML = `${left}${mid}<span class="spacer"></span>
    <button class="sb-btn ${S.view === 'list' ? 'on' : ''}" data-setview="list" title="Detalhes">${icon('list')}</button>
    <button class="sb-btn ${S.view === 'grid' ? 'on' : ''}" data-setview="grid" title="Ícones grandes">${icon('grid')}</button>`;
}

function tabTitle(t) {
  if (t.query && t.mode === 'browse') return `Pesquisa: ${t.query}`;
  if (t.mode === 'browse' && t.cat !== 'tudo' && !t.folder && !t.topic && !t.source && !t.recent) return catLabel(t.cat);
  return placeTitle(t);
}

function tabIcon(t) {
  if (t.mode === 'home') return { name: 'home', color: 'inherit' };
  if (t.mode === 'cleanup') return { name: 'limpeza', color: 'inherit' };
  if (t.mode === 'settings') return { name: 'settings', color: 'inherit' };
  if (t.folder && driveAt(t.folder)) return { name: driveAt(t.folder).removable ? 'usb' : 'drive', color: 'inherit' };
  if (t.folder || t.source) return { name: 'pastas', color: 'var(--c-pastas)' };
  if (t.topic) return { name: 'tag', color: topicColor(topicById(t.topic)) };
  if (t.recent) return { name: 'recentes', color: 'inherit' };
  if (t.cat !== 'tudo') return { name: t.cat, color: `var(--c-${t.cat})` };
  return { name: 'tudo', color: 'inherit' };
}

function captureTab() {
  const t = S.tabs[S.activeTab];
  if (!t || switching) return;
  for (const k of VIEW_KEYS) t[k] = S[k];
  t.selected = new Set(S.selected);
  t.focus = S.focus;
  t.anchor = S.anchor;
  t.back = S.back;
  t.fwd = S.fwd;
  t.scroll = $('#scroller').scrollTop;
}

function blankTab(patch = {}) {
  return { cat: 'tudo', source: null, mode: 'home', folder: null, topic: null, recent: false, query: '', month: 'all', size: 'all', selected: new Set(), back: [], fwd: [], scroll: 0, ...patch };
}

async function activateTab(index, capture = true) {
  if (index < 0 || index >= S.tabs.length) return;
  if (capture) captureTab();
  S.activeTab = index;
  const t = S.tabs[index];
  S.back = t.back || (t.back = []);
  S.fwd = t.fwd || (t.fwd = []);
  switching = true;
  heading = t;
  renderTabs();
  await applyLocation(t, { restore: true });
}

function newTab(patch = {}) {
  captureTab();
  const placeKeys = ['folder', 'source', 'topic', 'recent', 'cat'];
  const t = blankTab(!patch.mode && placeKeys.some((k) => patch[k]) ? { mode: 'browse', ...patch } : patch);
  if (t.folder && !t.source) t.source = rootOf(t.folder);
  S.tabs.splice(S.activeTab + 1, 0, t);
  activateTab(S.activeTab + 1, false);
}

function closeTab(index) {
  if (S.tabs.length === 1) { window.close(); return; }
  captureTab();
  S.tabs.splice(index, 1);
  let next = S.activeTab;
  if (index < S.activeTab) next--;
  else if (index === S.activeTab) next = Math.min(index, S.tabs.length - 1);
  activateTab(next, false);
}

function renderTabs() {
  const live = {};
  for (const k of VIEW_KEYS) live[k] = S[k];
  const t = S.tabs[S.activeTab] ? (switching ? S.tabs[S.activeTab] : { ...S.tabs[S.activeTab], ...live }) : null;
  const narrow = S.tabs.length > 6;
  const parts = [];
  S.tabs.forEach((raw, i) => {
    const tab = i === S.activeTab ? t : raw;
    const ic = tabIcon(tab);
    if (i > 0) parts.push('<span class="tsep"></span>');
    parts.push(`
      <div class="tab ${i === S.activeTab ? 'active' : ''} ${narrow ? 'narrow' : ''}" data-tab="${i}" title="${esc(tabTitle(tab))}" draggable="true">
        ${i === S.activeTab ? '<span class="foot l"></span><span class="foot r"></span>' : ''}
        <span class="t-ico" style="color:${ic.color}">${icon(ic.name)}</span>
        <span class="t-title">${esc(tabTitle(tab))}</span>
        <span class="t-close" data-close="${i}" title="Fechar aba (Ctrl+W)">${icon('close')}</span>
      </div>`);
  });
  parts.push(`<button class="newtab" data-newtab title="Nova aba (Ctrl+T)">${icon('plus')}</button>`);
  $('#tabs').innerHTML = parts.join('');
  document.title = (t ? tabTitle(t) + ' - ' : '') + 'Gaveta';
}

let saveTimer = null;
function saveTabs() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(captureTab, 300);
}

function restoreTabs() {
  store.set('tabs', null);
  S.tabs = [blankTab()];
  S.activeTab = 0;
}

function bindChrome() {
  $('#nav-back').innerHTML = icon('back');
  $('#nav-fwd').innerHTML = icon('forward');
  $('#nav-up').innerHTML = icon('up');
  $('#nav-refresh').innerHTML = icon('refresh');
  $('#nav-back').onclick = goBack;
  $('#nav-fwd').onclick = goForward;
  $('#nav-up').onclick = goUp;
  $('#nav-refresh').onclick = () => refresh();
  $('#nav-settings').innerHTML = icon('settings');
  $('#nav-settings').onclick = openSettings;

  $('#address').addEventListener('click', (e) => {
    if (e.target.closest('.addr-input')) return;
    const ch = e.target.closest('[data-chev]');
    if (ch) { if (flyoutSkip !== ch) crumbMenu(ch); return; }
    const c = e.target.closest('[data-crumb]');
    if (c) navigate(JSON.parse(c.dataset.crumb));
    else editAddress();
  });
  $('#address').addEventListener('contextmenu', (e) => {
    if (e.target.closest('.addr-input')) return;
    e.preventDefault();
    const p = currentPath();
    openFlyout([
      { label: 'Copiar endereço', icon: 'copy', disabled: !p, run: () => copyText(p, 'Endereço copiado') },
      { label: 'Editar endereço', icon: 'rename', key: 'Ctrl+L', run: () => editAddress() }
    ], { x: e.clientX, y: e.clientY });
  });

  const tabs = $('#tabs');
  tabs.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('[data-close]') || e.target.closest('[data-newtab]')) return;
    const tab = e.target.closest('[data-tab]');
    if (tab && +tab.dataset.tab !== S.activeTab) activateTab(+tab.dataset.tab);
  });
  tabs.addEventListener('click', (e) => {
    const close = e.target.closest('[data-close]');
    if (close) { closeTab(+close.dataset.close); return; }
    if (e.target.closest('[data-newtab]')) newTab();
  });
  tabs.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const tab = e.target.closest('[data-tab]');
    if (tab) { e.preventDefault(); closeTab(+tab.dataset.tab); }
  });
  tabs.addEventListener('dblclick', (e) => {
    if (!e.target.closest('[data-tab]') && !e.target.closest('[data-newtab]')) newTab();
  });

  let dragFrom = null;
  tabs.addEventListener('dragstart', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (!tab) return;
    dragFrom = +tab.dataset.tab;
    tab.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  tabs.addEventListener('dragover', (e) => {
    if (dragFrom == null) return;
    e.preventDefault();
    const tab = e.target.closest('[data-tab]');
    if (!tab) return;
    const to = +tab.dataset.tab;
    if (to === dragFrom) return;
    captureTab();
    const activePath = S.tabs[S.activeTab];
    const [moved] = S.tabs.splice(dragFrom, 1);
    S.tabs.splice(to, 0, moved);
    S.activeTab = S.tabs.indexOf(activePath);
    dragFrom = to;
    renderTabs();
    $(`[data-tab="${to}"]`).classList.add('dragging');
  });
  tabs.addEventListener('dragend', () => { dragFrom = null; renderTabs(); saveTabs(); });

  $('#statusbar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-setview]');
    if (b) { setView(b.dataset.setview); renderStatus(); }
  });

  document.addEventListener('keydown', (e) => {
    if ($('#modal-root').firstChild) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const inField = e.target instanceof Element && e.target.matches('input, select, textarea');
    if (ctrl && e.key === ',') { e.preventDefault(); openSettings(); }
    else if (ctrl && e.key.toLowerCase() === 't') { e.preventDefault(); newTab(); }
    else if (ctrl && e.key.toLowerCase() === 'w') { e.preventDefault(); closeTab(S.activeTab); }
    else if (ctrl && e.key === 'Tab') { e.preventDefault(); activateTab((S.activeTab + (e.shiftKey ? -1 : 1) + S.tabs.length) % S.tabs.length); }
    else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(); }
    else if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); goUp(); }
    else if (e.key === 'F5') { e.preventDefault(); refresh(); }
    else if (e.key === 'Backspace' && !inField) { e.preventDefault(); goBack(); }
    else return;
    e.stopImmediatePropagation();
  }, true);

  window.addEventListener('mouseup', (e) => {
    if (e.button === 3) { e.preventDefault(); goBack(); }
    if (e.button === 4) { e.preventDefault(); goForward(); }
  });
}

window.addEventListener('error', (e) => api.log && api.log('js ' + e.message + ' @' + e.lineno));
init();
