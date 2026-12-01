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
  mode: 'browse',
  folder: null,
  folderItems: [],
  tabs: [],
  activeTab: 0,
  back: [],
  fwd: [],
  cat: 'tudo',
  source: null,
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
  sep: '\\',
  loaded: false,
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
function dirName(p) { const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')); return i > 0 ? p.slice(0, i) : p; }
function sameSource(a, b) { return a.toLowerCase() === b.toLowerCase(); }
function catLabel(id) { return S.catById.get(id)?.label || 'Outros'; }
const DPR = Math.min(2, window.devicePixelRatio || 1);
function tileThumb() { return Math.min(512, Math.ceil(((S.tile || 100) * DPR) / 32) * 32); }
function thumbUrl(p, size = tileThumb()) { return 'gaveta://thumb/?s=' + size + '&p=' + encodeURIComponent(p); }
function fileUrl(p) { return 'gaveta://file/?p=' + encodeURIComponent(p); }
const DIRECT_MAX = 300 * 1024;
function isDirect(item) { return item.preview === 'image' && item.size > 0 && item.size <= DIRECT_MAX; }
function tileSrc(item, size) { return isDirect(item) ? fileUrl(item.path) : thumbUrl(item.path, size); }
function placeholder(cat) { return `<span class="ph" style="color:var(--c-${cat})">${icon(cat)}</span>`; }

function rootItems() {
  return S.source ? S.items.filter((i) => sameSource(i.source, S.source)) : S.items;
}

function baseItems() {
  return S.folder ? S.folderItems : rootItems();
}

function matchCat(item, cat) {
  if (cat === 'tudo') return true;
  if (cat === 'recentes') return item.date >= Date.now() - 7 * DAY;
  return item.cat === cat;
}

const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

function compare(a, b) {
  const s = SORTS[S.sort];
  const byName = collator.compare(a.name, b.name);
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
async function refresh(fromWatch = false) {
  const scroller = $('#scroller');
  const top = scroller.scrollTop;
  const [fresh, folder] = await Promise.all([api.scan(fromWatch && S.loaded), S.folder ? api.scanFolder(S.folder) : null]);
  if (fresh.unchanged && !folder) return;
  const result = fresh.unchanged ? { items: S.items, sources: [...S.sourceInfo.values()] } : fresh;
  const sig = [...result.items, ...(folder && folder.ok ? folder.items : [])]
    .map((i) => i.path + '|' + i.size + '|' + i.modified).join('\n') + '#' + (folder ? folder.ok : '') + '#' + result.sources.map((x) => x.ok).join();
  S.sourceInfo = new Map(result.sources.map((s) => [s.path.toLowerCase(), s]));
  if (S.loaded && sig === lastSig) return;
  lastSig = sig;
  S.items = result.items;
  if (folder && !folder.ok) {
    toast('A pasta não existe mais', true);
    S.folder = null;
    S.folderItems = [];
    api.unwatchFolder();
  } else {
    S.folderItems = folder ? folder.items : [];
  }
  S.byPath = new Map([...S.items, ...S.folderItems].map((i) => [i.path, i]));
  for (const p of [...S.selected]) if (!S.byPath.has(p)) S.selected.delete(p);
  for (const p of [...S.clean.selected]) if (!S.byPath.has(p)) S.clean.selected.delete(p);
  if (S.focus && !S.byPath.has(S.focus)) S.focus = null;
  if (S.clean.dupes) {
    S.clean.dupes = S.clean.dupes.map((g) => g.filter((p) => S.byPath.has(p))).filter((g) => g.length > 1);
  }
  S.loaded = true;
  renderAll();
  scroller.scrollTop = top;
}

let refreshTimer = null;
function queueRefresh() {
  clearTimeout(refreshTimer);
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

function renderSidebar() {
  const base = rootItems();
  const counts = new Map();
  let recent = 0;
  const weekAgo = Date.now() - 7 * DAY;
  for (const i of base) {
    counts.set(i.cat, (counts.get(i.cat) || 0) + 1);
    if (i.date >= weekAgo) recent++;
  }

  const navItem = (id, label, count, colored = true) => `
    <button class="nav-item ${S.cat === id && S.mode === 'browse' && !S.folder ? 'active' : ''}" data-cat="${id}" title="${esc(label)}">
      <span class="glyph" ${colored ? `style="color:var(--c-${id})"` : ''}>${icon(id)}</span>
      <span class="label">${esc(label)}</span>
      <span class="count">${count == null ? '' : nf.format(count)}</span>
    </button>`;

  let html = '<div class="nav-section">' + navItem('tudo', 'Tudo', base.length, false) + navItem('recentes', 'Recentes', recent, false) + '</div>';

  for (const g of S.groups) {
    const cats = S.cats.filter((c) => c.group === g.id && ((counts.get(c.id) || 0) > 0 || S.cat === c.id));
    if (!cats.length) continue;
    html += `<div class="nav-group"><div class="nav-title">${esc(g.label)}</div>`;
    html += cats.map((c) => navItem(c.id, c.label, counts.get(c.id) || 0)).join('');
    html += '</div>';
  }

  html += `<div class="nav-sep"></div>
    <button class="nav-item ${S.mode === 'cleanup' ? 'active' : ''}" data-mode="cleanup" title="Limpeza">
      <span class="glyph">${icon('limpeza')}</span><span class="label">Limpeza</span><span class="count"></span>
    </button>
    <div class="nav-sep"></div>`;

  for (const src of S.sources) {
    const info = S.sourceInfo.get(src.toLowerCase());
    const broken = info && !info.ok;
    const active = S.source && sameSource(S.source, src) && (S.folder || (S.cat === 'tudo' && S.mode === 'browse'));
    html += `
      <button class="nav-item ${active ? 'active' : ''} ${broken ? 'warn' : ''}" data-source="${esc(src)}"
        title="${esc(broken ? src + ' (pasta não encontrada)' : src)}">
        <span class="glyph" style="color:var(--c-pastas)">${icon(broken ? 'warning' : 'pastas')}</span>
        <span class="label">${esc(baseName(src))}</span>
        <span class="remove" data-remove="${esc(src)}" title="Remover da Gaveta">${icon('close')}</span>
        <span class="count">${info && info.ok ? nf.format(info.count) : ''}</span>
      </button>`;
  }
  html += `<button class="nav-item add" data-add title="Adicionar pasta"><span class="glyph">${icon('plus')}</span><span class="label">Adicionar pasta</span></button>`;

  $('#sidebar').innerHTML = html;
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

function titleText() {
  if (S.folder) return baseName(S.folder);
  if (S.mode === 'cleanup') return 'Limpeza';
  if (S.mode === 'settings') return 'Configurações';
  if (S.cat === 'tudo') return S.source ? baseName(S.source) : 'Tudo';
  if (S.cat === 'recentes') return 'Recentes';
  return catLabel(S.cat);
}

function renderFilters() {
  const el = $('#filters');
  const where = S.source && !S.folder ? ` <span class="where">em ${esc(baseName(S.source))}</span>` : '';

  if (S.mode === 'settings') {
    el.innerHTML = `<div class="heading"><h1>Configurações</h1></div>`;
    return;
  }

  if (S.mode === 'cleanup') {
    el.innerHTML = `<div class="heading"><h1>Limpeza${where}</h1>
      <div class="sub">Arquivos que você provavelmente não precisa mais. Tudo vai para a Lixeira.</div></div>`;
    return;
  }

  const chips = [];
  if (S.query.trim()) chips.push(`<span class="chip">Pesquisa: “${esc(S.query.trim())}”<button data-clear="query" title="Limpar pesquisa">${icon('close')}</button></span>`);
  if (S.month !== 'all') chips.push(`<span class="chip">${esc(monthLabel(S.month))}<button data-clear="month" title="Remover filtro">${icon('close')}</button></span>`);
  if (S.size !== 'all') chips.push(`<span class="chip">${esc(SIZES[S.size])}<button data-clear="size" title="Remover filtro">${icon('close')}</button></span>`);
  el.innerHTML = chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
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
  if (S.mode === 'cleanup') { tileCache = new Map(); elByPath = new Map(); renderListHead(); renderCleanup(); return; }
  if (S.mode === 'settings') { tileCache = new Map(); elByPath = new Map(); renderListHead(); renderSettings(); return; }

  if (!S.loaded) { setViewHtml(''); return; }

  if (!S.sources.length) {
    setViewHtml(emptyState('pastas', 'Escolha o que organizar', 'Diga quais pastas a Gaveta deve mostrar. Seus arquivos não saem do lugar.',
      `<div class="empty-actions"><button class="btn accent" data-add-downloads>${icon('download')}Usar Downloads</button><button class="btn" data-add>${icon('plus')}Escolher pasta</button></div>`));
    return;
  }

  if (!S.visible.length) {
    if (S.query.trim()) setViewHtml(emptyState('search', 'Nada encontrado', `Nenhum item com “${esc(S.query.trim())}” aqui.`));
    else if (S.month !== 'all' || S.size !== 'all') setViewHtml(emptyState(S.cat === 'tudo' || S.cat === 'recentes' ? 'tudo' : S.cat, 'Nada com esses filtros', 'Tente outro mês ou tamanho.'));
    else if (S.folder) setViewHtml(emptyState('pastas', 'Esta pasta está vazia', ''));
    else setViewHtml(emptyState(S.cat === 'tudo' ? 'tudo' : S.cat, 'Nada por aqui', S.cat === 'recentes' ? 'Nenhum download nos últimos 7 dias.' : 'Quando aparecer algo desse tipo, ele aparece aqui.'));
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
  if (item.preview === 'image' && (big || item.size <= 1.5 * MB)) return `<img src="${fileUrl(item.path)}" alt="" draggable="false" decoding="async">`;
  if (item.preview === 'image') return `<img src="${thumbUrl(item.path, 512)}" alt="" draggable="false" decoding="async">`;
  if (item.preview === 'video') return `<video src="${fileUrl(item.path)}" controls ${big ? 'autoplay' : 'muted'} preload="metadata"></video>`;
  const audio = item.preview === 'audio' ? `<audio src="${fileUrl(item.path)}" controls preload="none" style="position:absolute;bottom:12px"></audio>` : '';
  const photo = item.cat === 'imagens';
  return `<img src="${thumbUrl(item.path, 384)}" class="${photo ? '' : 'icon-only'}" alt="" draggable="false" data-fallback>${big ? '' : placeholder(item.cat)}${audio}`;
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
          <button class="btn" data-act="copy">${icon('copy')}Copiar caminho</button>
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
      <img src="${thumbUrl(item.path)}" alt="" draggable="false">${placeholder(item.cat)}</div>`;
  }).join('');
  return `
    <div class="insp">
      <div class="stack">${cards}</div>
      <div><h2>${plural(sel.length, 'item selecionado', 'itens selecionados')}</h2><div class="kind">${fmtSize(total)} no total</div></div>
      <div class="actions">
        <button class="btn accent" data-act="open" ${sel.length > 12 ? 'disabled title="Selecione até 12 para abrir de uma vez"' : ''}>Abrir todos</button>
        <div class="row2">
          <button class="btn" data-act="reveal">${icon('reveal')}Mostrar</button>
          <button class="btn" data-act="copy">${icon('copy')}Copiar caminhos</button>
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

  el.innerHTML = `
    ${cmd('open', 'open', one && sel[0].dir ? 'Abrir pasta (Enter)' : 'Abrir (Enter)', { disabled: none || sel.length > 12, iconOnly: true })}
    ${cmd('reveal', 'reveal', REVEAL_LABEL, { disabled: none, iconOnly: true })}
    ${cmd('copy', 'copy', one || none ? 'Copiar caminho (Ctrl+C)' : 'Copiar caminhos (Ctrl+C)', { disabled: none, iconOnly: true })}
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
      <span class="mini"><img data-src="${thumbUrl(item.path, 64)}" alt="" draggable="false">${placeholder(item.cat)}</span>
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
  navigate({ cat, mode: 'browse', folder: null });
}

function setMode(mode) {
  navigate({ mode, folder: null });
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
  const res = await api.open(items.slice(0, 12).filter((i) => !i.dir).map((i) => i.path));
  if (res.errors.length) toast('Não deu para abrir: nenhum programa associado a esse tipo', true);
}

async function copyPaths(items) {
  const n = await api.copyPaths(items.map((i) => i.path));
  if (n) toast(n === 1 ? 'Caminho copiado' : `${nf.format(n)} caminhos copiados`);
}

async function trashItems(items, after) {
  if (!items.length) return;
  const names = items.slice(0, 3).map((i) => '• ' + i.name).join('\n') + (items.length > 3 ? `\n• e mais ${nf.format(items.length - 3)}` : '');
  const size = items.reduce((n, i) => n + i.size, 0);
  const ok = await confirmModal({
    title: items.length === 1 ? 'Mover para a Lixeira?' : `Mover ${nf.format(items.length)} itens para a Lixeira?`,
    body: `${names}\n\n${size ? fmtSize(size) + ' · ' : ''}Dá para recuperar pela Lixeira.`,
    confirm: 'Mover para a Lixeira',
    danger: true
  });
  if (!ok) return;
  const res = await api.trash(items.map((i) => i.path));
  for (const p of res.ok) { S.selected.delete(p); S.clean.selected.delete(p); }
  if (res.ok.length) toast(res.ok.length === 1 ? 'Movido para a Lixeira' : `${nf.format(res.ok.length)} itens movidos para a Lixeira`);
  if (res.failed.length) toast(`${plural(res.failed.length, 'item não pôde', 'itens não puderam')} ser movido${res.failed.length === 1 ? '' : 's'} (em uso?)`, true);
  if (after) after();
  await refresh();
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

function toast(text, error = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' err' : '');
  el.innerHTML = `<span class="badge-ico">${icon(error ? 'close' : 'check')}</span><span>${esc(text)}</span>`;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, error ? 5000 : 3000);
}

let flyoutItems = [];
function openFlyout(items, { x, y, anchor, alignRight } = {}) {
  const el = $('#flyout');
  flyoutItems = items;
  el.innerHTML = items.map((it, idx) => {
    if (it.sep) return '<div class="fl-sep"></div>';
    if (it.head) return `<div class="fl-head">${esc(it.head)}</div>`;
    const lead = it.radio != null ? (it.radio ? '<span class="radio"></span>' : '')
      : it.check != null ? (it.check ? icon('check') : '')
      : it.icon ? icon(it.icon) : '';
    return `<button class="fl-item ${it.danger ? 'danger' : ''}" data-fl="${idx}" ${it.disabled ? 'disabled' : ''}>
      <span class="lead">${lead}</span><span class="lbl">${esc(it.label)}</span>${it.key ? `<span class="key">${esc(it.key)}</span>` : ''}</button>`;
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
}

function showMenu(x, y, items) {
  const one = items.length === 1;
  const it = items[0];
  const folder = one && it.dir;
  openFlyout([
    { label: folder ? 'Abrir' : one ? 'Abrir' : 'Abrir todos', icon: 'open', key: 'Enter', disabled: items.length > 12, run: () => runAction('open') },
    ...(folder ? [
      { label: 'Abrir em nova aba', icon: 'plus', run: () => newTab({ folder: it.path, source: rootOf(it.path) }) },
      { label: IS_WIN ? 'Abrir no Explorador' : 'Abrir no gerenciador de arquivos', icon: 'reveal', run: () => api.openFolder(it.path) }
    ] : []),
    ...(one && !folder ? [{ label: 'Prévia rápida', icon: 'preview', key: 'Espaço', run: () => runAction('quicklook') }] : []),
    { label: REVEAL_LABEL, icon: 'reveal', run: () => runAction('reveal') },
    { label: one ? 'Copiar caminho' : 'Copiar caminhos', icon: 'copy', key: 'Ctrl+C', run: () => runAction('copy') },
    { sep: true },
    { label: 'Excluir', icon: 'trash', key: 'Del', danger: true, run: () => runAction('trash') }
  ], { x, y });
}

function hideMenu() { closeFlyout(); }

function runAction(act) {
  const sel = selectedItems();
  closeFlyout();
  switch (act) {
    case 'open': return openItems(sel);
    case 'reveal': if (sel[0]) api.reveal(sel[0].path); return;
    case 'copy': return copyPaths(sel);
    case 'trash': return trashItems(sel);
    case 'clear': S.selected.clear(); renderSelection(); return;
    case 'quicklook': return openQuicklook();
  }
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
    const item = itemFromEvent(e);
    e.preventDefault();
    if (!item) return;
    if (!S.selected.has(item.path)) { selectOnly(item.path); renderSelection(); }
    pendingClick = null;
    api.startDrag(selectedItems().map((i) => i.path));
  });

  view.addEventListener('contextmenu', (e) => {
    const item = itemFromEvent(e);
    if (!item || S.mode !== 'browse') return;
    e.preventDefault();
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
      const src = remove.dataset.remove;
      const ok = await confirmModal({
        title: `Tirar “${baseName(src)}” da Gaveta?`,
        body: 'A pasta e os arquivos continuam no seu computador — ela só deixa de aparecer aqui.',
        confirm: 'Tirar da Gaveta'
      });
      if (!ok) return;
      const st = await api.removeSource(src);
      S.sources = st.sources;
      if (S.source && sameSource(S.source, src)) S.source = null;
      await refresh();
      return;
    }
    if (e.target.closest('[data-add-downloads]')) { addDownloads(); return; }
    if (e.target.closest('[data-add]')) { addSources(); return; }
    const cat = e.target.closest('[data-cat]');
    if (cat) { setCategory(cat.dataset.cat); return; }
    if (e.target.closest('[data-mode="cleanup"]')) { setMode('cleanup'); return; }
    const src = e.target.closest('[data-source]');
    if (src) navigate({ source: src.dataset.source, cat: 'tudo', mode: 'browse', folder: null });
  });

  $('#sidebar').addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const el = e.target.closest('[data-cat], [data-source], [data-mode]');
    if (!el) return;
    e.preventDefault();
    if (el.dataset.cat) newTab({ cat: el.dataset.cat });
    else if (el.dataset.source) newTab({ source: el.dataset.source });
    else newTab({ mode: 'cleanup' });
  });

  $('#filters').addEventListener('click', (e) => {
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
    if (id === 'sort' || id === 'filter' || id === 'view' || id === 'more') { commandMenu(id, btn); return; }
    if (id === 'panel') { togglePanel(); return; }
    if (id === 'back') { goBack(); return; }
    runAction(id);
  });
  $('#commandbar').addEventListener('mousedown', (e) => {
    const btn = e.target.closest('[data-cmd]');
    if (btn && !$('#flyout').hidden && ['sort', 'filter', 'view', 'more'].includes(btn.dataset.cmd)) e.stopPropagation();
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
    else if (act === 'install') api.installUpdate();
  });

  $('#quicklook').addEventListener('load', (e) => {
    const img = e.target;
    if (img.tagName === 'IMG' && !img.hasAttribute('data-fallback') && img.naturalWidth <= 128 && img.naturalHeight <= 128) img.classList.add('pixel');
  }, true);

  $('#quicklook').addEventListener('click', (e) => {
    if (e.target.closest('[data-ql-close]') || e.target === e.currentTarget) closeQuicklook();
  });

  document.addEventListener('mousedown', (e) => { if (!e.target.closest('#flyout')) hideMenu(); });
  window.addEventListener('focus', () => document.body.classList.add('focused'));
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
      if (S.mode !== 'browse') S.mode = 'browse';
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
        items.forEach((b, i) => b.classList.toggle('kb', i === next));
        return;
      }
      if (e.key === 'Enter' && cur >= 0) { e.preventDefault(); items[cur].click(); return; }
    }
    const inField = e.target instanceof Element && e.target.matches('input, select, textarea');
    const ctrl = e.ctrlKey || e.metaKey;

    if (ctrl && e.key.toLowerCase() === 'f') { e.preventDefault(); search.focus(); search.select(); return; }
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
      if (S.selected.size) { S.selected.clear(); renderSelection(); }
      return;
    }
    if (S.mode !== 'browse') return;

    if (ctrl && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      S.selected = new Set(S.visible.map((i) => i.path));
      renderSelection();
    } else if (ctrl && e.key.toLowerCase() === 'c') {
      if (S.selected.size) { e.preventDefault(); copyPaths(selectedItems()); }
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

async function addSources() {
  const st = await api.addSources();
  S.sources = st.sources;
  await refresh();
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
    if (btn.dataset.set === 'theme') { S.theme = await api.setTheme(btn.dataset.value); renderSettings(); return; }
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
    case 'install': api.installUpdate(); return;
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
  bindChrome();
  bindZoom();
  bindEvents();
  renderAll();
  api.onChanged(queueRefresh);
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
  await refresh();
  await applyLocation(S.tabs[S.activeTab], true);
  $('#scroller').focus();
  if (!store.get('welcomed', false)) setTimeout(() => showWelcome(), 300);
  else if (S.canUpdate && store.get('lastVersion', null) !== S.version) setTimeout(showWhatsNew, 300);
}

const VIEW_KEYS = ['cat', 'source', 'mode', 'folder', 'query', 'month', 'size'];

function snapshot() {
  return { cat: S.cat, source: S.source, mode: S.mode, folder: S.folder };
}

function sameLoc(a, b) {
  return a.cat === b.cat && a.mode === b.mode && (a.folder || '') === (b.folder || '') && (a.source || '') === (b.source || '');
}

function rootOf(p) {
  const lower = p.toLowerCase();
  return S.sources.filter((s) => lower === s.toLowerCase() || lower.startsWith(s.toLowerCase().replace(/[\\/]$/, '') + '\\') || lower.startsWith(s.toLowerCase() + '/'))
    .sort((a, b) => b.length - a.length)[0] || null;
}

async function applyLocation(loc, restore = false) {
  const prevFolder = S.folder;
  S.cat = loc.cat || 'tudo';
  S.mode = loc.mode || 'browse';
  S.source = loc.source || null;
  S.folder = loc.folder || null;
  S.month = restore ? loc.month || 'all' : 'all';
  S.size = restore ? loc.size || 'all' : 'all';
  if (restore) {
    S.query = loc.query || '';
    $('#search').value = S.query;
  }
  S.selected = new Set();
  S.focus = restore ? loc.focus || null : null;
  S.anchor = restore ? loc.anchor || null : null;
  closeQuicklook();
  if (S.folder) {
    const res = await api.scanFolder(S.folder);
    if (!res.ok) {
      toast('Não deu para abrir essa pasta', true);
      S.folder = restore ? null : prevFolder;
      if (!S.folder) S.folderItems = [];
      if (!restore) return false;
    } else {
      S.folderItems = res.items;
    }
  } else {
    S.folderItems = [];
    if (prevFolder) api.unwatchFolder();
  }
  S.byPath = new Map([...S.items, ...S.folderItems].map((i) => [i.path, i]));
  if (restore && loc.selected) S.selected = new Set([...loc.selected].filter((p) => S.byPath.has(p)));
  renderAll();
  $('#scroller').scrollTop = restore ? loc.scroll || 0 : 0;
  const view = $('#view');
  view.classList.remove('enter');
  void view.offsetWidth;
  view.classList.add('enter');
  saveTabs();
  return true;
}

async function navigate(patch) {
  const from = snapshot();
  const to = { ...from, ...patch };
  if (to.folder && !to.source) to.source = rootOf(to.folder);
  if (sameLoc(from, to) && !S.query) { renderAll(); return; }
  if (S.query) { S.query = ''; $('#search').value = ''; }
  const ok = await applyLocation(to);
  if (ok) { S.back.push(from); S.fwd = []; renderNav(); }
}

async function goBack() {
  if (!S.back.length) return;
  const to = S.back.pop();
  S.fwd.push(snapshot());
  await applyLocation(to);
}

async function goForward() {
  if (!S.fwd.length) return;
  const to = S.fwd.pop();
  S.back.push(snapshot());
  await applyLocation(to);
}

function parentLocation() {
  if (S.folder) {
    const root = rootOf(S.folder);
    const parent = dirName(S.folder);
    if (!root || sameSource(parent, root) || parent.length < root.length) return { folder: null, cat: 'tudo', mode: 'browse', source: root };
    return { folder: parent, cat: 'tudo', mode: 'browse', source: root };
  }
  if (S.mode !== 'browse' || S.cat !== 'tudo') return { folder: null, cat: 'tudo', mode: 'browse', source: S.source };
  if (S.source) return { folder: null, cat: 'tudo', mode: 'browse', source: null };
  return null;
}

function goUp() {
  const to = parentLocation();
  if (to) navigate(to);
}

function enterFolder(path) {
  navigate({ folder: path, source: rootOf(path), cat: 'tudo', mode: 'browse' });
}

function renderNav() {
  $('#nav-back').disabled = !S.back.length;
  $('#nav-fwd').disabled = !S.fwd.length;
  $('#nav-up').disabled = !parentLocation();

  const crumbs = [`<button class="crumb home" data-crumb='${esc(JSON.stringify({ cat: 'tudo', mode: 'browse', source: null, folder: null }))}' title="Tudo">${icon('tudo')}</button>`];
  const add = (label, loc) => {
    crumbs.push(`<span class="chev">${icon('chevronRight')}</span>`);
    crumbs.push(`<button class="crumb" data-crumb='${esc(JSON.stringify(loc))}'>${esc(label)}</button>`);
  };
  const root = S.folder ? rootOf(S.folder) : S.source;
  if (root) add(baseName(root), { cat: 'tudo', mode: 'browse', source: root, folder: null });
  if (S.folder && root) {
    const rel = S.folder.slice(root.replace(/[\\/]$/, '').length).split(/[\\/]/).filter(Boolean);
    let acc = root.replace(/[\\/]$/, '');
    for (const part of rel) {
      acc += S.sep + part;
      add(part, { cat: 'tudo', mode: 'browse', source: root, folder: acc });
    }
  } else if (S.mode === 'cleanup') add('Limpeza', { cat: S.cat, mode: 'cleanup', source: S.source, folder: null });
  else if (S.mode === 'settings') add('Configurações', { cat: S.cat, mode: 'settings', source: S.source, folder: null });
  else if (S.cat !== 'tudo') add(titleText(), { cat: S.cat, mode: 'browse', source: S.source, folder: null });
  if (!root && S.cat === 'tudo' && S.mode === 'browse') add('Tudo', { cat: 'tudo', mode: 'browse', source: null, folder: null });
  crumbs.push(`<span class="chev">${icon('chevronRight')}</span>`);
  const el = $('#address');
  el.innerHTML = crumbs.join('');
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
  if (t.folder) return baseName(t.folder);
  if (t.query) return `Pesquisa: ${t.query}`;
  if (t.mode === 'cleanup') return 'Limpeza';
  if (t.mode === 'settings') return 'Configurações';
  if (t.cat === 'tudo') return t.source ? baseName(t.source) : 'Tudo';
  if (t.cat === 'recentes') return 'Recentes';
  return catLabel(t.cat);
}

function tabIcon(t) {
  if (t.folder || (t.cat === 'tudo' && t.source)) return { name: 'pastas', color: 'var(--c-pastas)' };
  if (t.mode === 'cleanup') return { name: 'limpeza', color: 'inherit' };
  if (t.mode === 'settings') return { name: 'settings', color: 'inherit' };
  if (t.cat === 'tudo' || t.cat === 'recentes') return { name: t.cat, color: 'inherit' };
  return { name: t.cat, color: `var(--c-${t.cat})` };
}

function captureTab() {
  const t = S.tabs[S.activeTab];
  if (!t) return;
  for (const k of VIEW_KEYS) t[k] = S[k];
  t.selected = new Set(S.selected);
  t.focus = S.focus;
  t.anchor = S.anchor;
  t.back = S.back;
  t.fwd = S.fwd;
  t.scroll = $('#scroller').scrollTop;
}

function blankTab(patch = {}) {
  return { cat: 'tudo', source: null, mode: 'browse', folder: null, query: '', month: 'all', size: 'all', selected: new Set(), back: [], fwd: [], scroll: 0, ...patch };
}

async function activateTab(index, capture = true) {
  if (index < 0 || index >= S.tabs.length) return;
  if (capture) captureTab();
  S.activeTab = index;
  const t = S.tabs[index];
  S.back = t.back || [];
  S.fwd = t.fwd || [];
  await applyLocation(t, true);
}

function newTab(patch = {}) {
  captureTab();
  const t = blankTab(patch);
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
  const t = S.tabs[S.activeTab] ? { ...S.tabs[S.activeTab], ...live } : null;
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
  saveTimer = setTimeout(() => {
    captureTab();
    store.set('tabs', {
      active: S.activeTab,
      list: S.tabs.map((t) => ({ cat: t.cat, source: t.source, mode: t.mode, folder: t.folder }))
    });
  }, 300);
}

function restoreTabs() {
  const saved = store.get('tabs', null);
  const list = saved && Array.isArray(saved.list) && saved.list.length ? saved.list : [{}];
  S.tabs = list.slice(0, 20).map((t) => blankTab({
    cat: S.catById.has(t.cat) || t.cat === 'tudo' || t.cat === 'recentes' ? t.cat : 'tudo',
    mode: t.mode === 'cleanup' || t.mode === 'settings' ? t.mode : 'browse',
    source: typeof t.source === 'string' && S.sources.some((s) => sameSource(s, t.source)) ? t.source : null,
    folder: typeof t.folder === 'string' ? t.folder : null
  }));
  S.activeTab = Math.max(0, Math.min(S.tabs.length - 1, saved && saved.active || 0));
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
    const c = e.target.closest('[data-crumb]');
    if (c) navigate(JSON.parse(c.dataset.crumb));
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
