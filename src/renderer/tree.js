'use strict';

const Tree = { open: null, kids: new Map(), loading: new Set(), drives: [], timer: null };
const treeKey = (p) => (p.length > 3 ? p.replace(/[\\/]+$/, '') : p).toLowerCase();
const under = (p, root) => treeKey(p) === treeKey(root) || treeKey(p).startsWith(treeKey(root).replace(/[\\/]$/, '') + S.sep);

const driveAt = (p) => Tree.drives.find((d) => treeKey(d.path) === treeKey(p)) || null;
const folderName = (p) => (driveAt(p) || { name: baseName(p) }).name;

function treeOpen() {
  if (!Tree.open) Tree.open = new Set(store.get('tree', []) || []);
  return Tree.open;
}

function saveTree() { store.set('tree', [...treeOpen()].slice(-400)); }

function twist(p, hasKids = true) {
  const known = Tree.kids.get(treeKey(p));
  if (!hasKids || (known && !known.length)) return '';
  const on = treeOpen().has(treeKey(p));
  return `<span class="twist ${on ? 'on' : ''}" data-twist="${esc(p)}" title="${on ? 'Fechar' : 'Mostrar as pastas'}">${icon('chevronRight')}</span>`;
}

function treeRows(p, depth, isActive) {
  if (!treeOpen().has(treeKey(p))) return '';
  const kids = Tree.kids.get(treeKey(p));
  if (!kids) { loadKids(p); return ''; }
  return kids.map((k) => `
    <button class="nav-item leaf ${isActive(k.path) ? 'active' : ''}" data-tree="${esc(k.path)}" title="${esc(k.path)}" style="--d:${depth}">
      ${twist(k.path, k.kids)}
      <span class="glyph" style="color:var(--c-pastas)">${icon('pastas')}</span>
      <span class="label">${esc(k.name)}</span>
    </button>${treeRows(k.path, depth + 1, isActive)}`).join('');
}

async function fetchKids(p) {
  const key = treeKey(p);
  const list = await api.children(p);
  if (!list) { treeOpen().delete(key); Tree.kids.delete(key); return; }
  Tree.kids.set(key, list);
  await Promise.all(list.filter((k) => treeOpen().has(treeKey(k.path)) && !Tree.kids.has(treeKey(k.path))).map((k) => fetchKids(k.path)));
}

async function loadKids(p) {
  const key = treeKey(p);
  if (Tree.loading.has(key)) return;
  Tree.loading.add(key);
  try { await fetchKids(p); } finally { Tree.loading.delete(key); }
  renderSidebar();
}

async function toggleTree(p, on = !treeOpen().has(treeKey(p))) {
  const key = treeKey(p);
  if (on) {
    treeOpen().add(key);
    saveTree();
    await loadKids(p);
    const kids = Tree.kids.get(key);
    if (!kids) toast('Não dá para abrir essa pasta', true);
  } else {
    treeOpen().delete(key);
    saveTree();
    renderSidebar();
  }
}

function syncTree(delay = 350) {
  clearTimeout(Tree.timer);
  Tree.timer = setTimeout(async () => {
    const shown = new Set($$('#sidebar [data-twist]').filter((t) => t.classList.contains('on')).map((t) => t.dataset.twist));
    const before = JSON.stringify([...Tree.kids]);
    for (const key of [...Tree.kids.keys()]) if (![...shown].some((p) => treeKey(p) === key)) Tree.kids.delete(key);
    await Promise.all([...shown].slice(0, 80).map(async (p) => {
      const list = await api.children(p);
      if (list) Tree.kids.set(treeKey(p), list); else { Tree.kids.delete(treeKey(p)); treeOpen().delete(treeKey(p)); }
    }));
    if (JSON.stringify([...Tree.kids]) !== before) renderSidebar();
  }, delay);
}

async function refreshDrives() {
  const list = await api.drives();
  if (JSON.stringify(list) === JSON.stringify(Tree.drives)) return;
  Tree.drives = list;
  renderSidebar();
}

function sideActive() {
  if (S.mode !== 'browse' || S.topic || S.recent) return null;
  const at = S.folder || S.source;
  if (!at) return null;
  const root = S.folder ? rootOf(S.folder) : S.source;
  const drive = !root && Tree.drives.filter((d) => under(at, d.path)).sort((a, b) => b.path.length - a.path.length)[0];
  const top = root || (drive && drive.path);
  if (!top) return null;
  let shown = top;
  while (!sameSource(shown, at) && treeOpen().has(treeKey(shown))) {
    const next = (Tree.kids.get(treeKey(shown)) || []).find((k) => under(at, k.path));
    if (!next) break;
    shown = next.path;
  }
  return { kind: root ? (isProjectsRoot(root) ? 'project' : 'source') : 'drive', root: top, path: shown };
}

function activeIn(at, kind, root) {
  const on = at && at.kind === kind && treeKey(at.root) === treeKey(root);
  return (p) => !!on && treeKey(at.path) === treeKey(p);
}

function driveRow(d, isActive) {
  const used = d.total ? Math.round(((d.total - d.free) / d.total) * 100) : 0;
  const tip = d.total ? `${d.name}\n${fmtSize(d.free)} livres de ${fmtSize(d.total)}` : d.name;
  return `
    <button class="nav-item drive ${isActive(d.path) ? 'active' : ''}" data-drive="${esc(d.path)}" title="${esc(tip)}">
      ${twist(d.path)}
      <span class="glyph">${icon(d.removable ? 'usb' : 'drive')}</span>
      <span class="dv">
        <span class="dv-top"><span class="label">${esc(d.name)}</span>${d.total ? `<span class="count">${fmtSize(d.free)} livres</span>` : ''}</span>
        ${d.total ? `<span class="dv-bar ${used >= 90 ? 'full' : ''}"><span style="width:${used}%"></span></span>` : ''}
      </span>
    </button>${treeRows(d.path, 1, isActive)}`;
}

function sideKey(el) {
  const d = el.dataset;
  return d.tree ? ['tree', d.tree] : d.drive ? ['drive', d.drive] : d.source ? ['source', d.source] : d.project ? ['project', d.project]
    : d.topic ? ['topic', d.topic] : d.place ? ['place', d.place] : d.mode ? ['mode', d.mode] : d.home != null ? ['home', ''] : null;
}

function keepSideFocus(render) {
  const now = document.activeElement && document.activeElement.closest && document.activeElement.closest('#sidebar .nav-item');
  const key = now && sideKey(now);
  render();
  if (!key) return;
  const next = $$('#sidebar .nav-item').find((el) => { const k = sideKey(el); return k && k[0] === key[0] && k[1] === key[1]; });
  if (next) next.focus({ preventScroll: true });
}

function sidePath(el) { return el.dataset.tree || el.dataset.drive || el.dataset.source || el.dataset.project || ''; }

function bindSideKeys() {
  $('#sidebar').addEventListener('keydown', (e) => {
    const el = e.target.closest('.nav-item');
    if (!el || e.ctrlKey || e.metaKey || e.altKey) return;
    const all = $$('#sidebar .nav-item').filter((x) => x.offsetParent);
    const at = all.indexOf(el);
    const p = sidePath(el);
    const open = p && treeOpen().has(treeKey(p));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') (all[at + (e.key === 'ArrowDown' ? 1 : -1)] || el).focus();
    else if (e.key === 'ArrowRight' && p) { if (!open && el.querySelector('.twist')) toggleTree(p, true); else if (open) (all[at + 1] || el).focus(); }
    else if (e.key === 'ArrowLeft' && p) {
      if (open) toggleTree(p, false);
      else { const up = all.slice(0, at).reverse().find((x) => sidePath(x) && treeKey(sidePath(x)) === treeKey(dirName(p))); if (up) up.focus(); }
    } else if (['Delete', 'F2', ' ', 'Enter'].includes(e.key)) { e.stopPropagation(); return; }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
}

function bindSideResize() {
  const grip = $('#side-grip');
  const root = document.documentElement;
  const apply = (w) => root.style.setProperty('--side-w', w + 'px');
  const saved = store.get('sidebar', 0);
  if (saved >= 180 && saved <= 460) apply(saved);
  let from = null;
  grip.addEventListener('pointerdown', (e) => {
    from = { x: e.clientX, w: $('#sidebar').offsetWidth };
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
  });
  grip.addEventListener('pointermove', (e) => {
    if (!from) return;
    from.now = Math.max(180, Math.min(460, Math.min(window.innerWidth * 0.5, from.w + e.clientX - from.x)));
    apply(from.now);
  });
  const end = () => {
    if (!from) return;
    if (from.now) store.set('sidebar', Math.round(from.now));
    from = null;
    document.body.classList.remove('resizing');
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('dblclick', () => { root.style.removeProperty('--side-w'); store.set('sidebar', 0); });
}

function folderMenu(p, x, y) {
  if (!rootOf(p)) api.allowPath(p);
  const loc = { ...PLACE, folder: p, source: rootOf(p) };
  openFlyout([
    { label: 'Abrir em nova aba', icon: 'plus', run: () => newTab(loc) },
    { label: 'Abrir no VS Code', icon: 'codigo', run: () => openInCode(p) },
    { label: IS_WIN ? 'Abrir no Explorador' : 'Abrir no gerenciador de arquivos', icon: 'reveal', run: () => api.openFolder(p) },
    { label: 'Copiar caminho', icon: 'copy', run: () => copyText(p, 'Caminho copiado') },
    { sep: true },
    ...(isProjectsRoot(p) ? [] : [{ label: 'Adicionar aos projetos', icon: 'project', run: () => addProjectPath(p) }]),
    { label: 'Propriedades', icon: 'info', run: () => showProps([{ path: p, name: baseName(p), dir: true, cat: 'pastas', ext: '', size: 0 }]) }
  ], { x, y });
}

async function addProjectPath(p) {
  const st = await api.addProjectPath(p);
  S.projectPaths = st.projects;
  S.projectColors = st.projectColors || {};
  S.collapsed = { ...S.collapsed, projetos: false };
  store.set('collapsed', S.collapsed);
  await loadProjects();
  toast(`${baseName(p)} agora está nos projetos`);
}

async function crumbMenu(btn) {
  const anchor = btn;
  const p = btn.dataset.chev;
  const next = btn.dataset.next || '';
  if (!p) {
    const go = (loc) => () => navigate(loc);
    openFlyout([
      { label: 'Início', icon: 'home', now: S.mode === 'home', run: go({ ...PLACE, mode: 'home' }) },
      { label: 'Tudo', icon: 'tudo', run: go({ ...PLACE }) },
      { label: 'Recentes', icon: 'recentes', now: S.recent, run: go({ ...PLACE, recent: true }) },
      ...(S.sources.length ? [{ sep: true }] : []),
      ...S.sources.map((s) => ({ label: baseName(s), icon: 'pastas', tint: 'var(--c-pastas)', now: treeKey(s) === treeKey(next || ' '), run: go({ ...PLACE, source: s }) })),
      ...(S.projectPaths.length ? [{ sep: true }] : []),
      ...S.projectPaths.map((s) => ({ label: baseName(s), html: drawerIcon('sm', projectColor(s)), now: treeKey(s) === treeKey(next || ' '), run: () => enterFolder(s) })),
      ...(Tree.drives.length ? [{ sep: true }] : []),
      ...Tree.drives.map((d) => ({ label: d.name, icon: d.removable ? 'usb' : 'drive', now: treeKey(d.path) === treeKey(next || ' '), run: () => enterFolder(d.path) }))
    ], { anchor });
    return;
  }
  const list = await api.children(p);
  if (!anchor.isConnected) return;
  if (!list || !list.length) { toast(list ? 'Não tem outras pastas aqui' : 'Não dá para abrir essa pasta', !list); return; }
  openFlyout(list.map((k) => ({ label: k.name, icon: 'pastas', tint: 'var(--c-pastas)', now: next && treeKey(k.path) === treeKey(next), run: () => enterFolder(k.path) })), { anchor });
  const now = $('#flyout .now');
  if (now) now.scrollIntoView({ block: 'center' });
}
