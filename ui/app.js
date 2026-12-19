'use strict';
const { invoke, Channel } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const ed = $('ed'), hl = $('hl');

const tabs = [];            // {path, text, saved, scroll, sel}
let cur = null;             // active tab
let tree = [];              // [[path, isDir]]
let history = [];           // AI chat
let busy = false;

const extOf = (p) => p.split('.').pop().toLowerCase();
const nameOf = (p) => p.split('/').pop();
const IMG = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif'];
const AUDIO = ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'];
const VIDEO = ['mp4', 'webm', 'mov', 'mkv'];
const kindOf = (p) => { const e = extOf(p); return IMG.includes(e) ? 'image' : AUDIO.includes(e) ? 'audio' : VIDEO.includes(e) ? 'video' : 'text'; };
const isView = (t) => !!t && !!t.kind && t.kind !== 'text';

/* Material icons (24px paths) */
const ICONS = {
  menu: 'M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z',
  close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  play: 'M8 5v14l11-7z',
  search: 'M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
  terminal: 'M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H4V8h16v10zm-2-1h-6v-2h6v2zM7.5 17l-1.41-1.41L8.67 13l-2.59-2.59L7.5 9l4 4-4 4z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  delete: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
  folder: 'M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z',
  folder_open: 'M20 6h-8l-2-2H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 12H4V8h16v10z',
  send: 'M2.01 21L23 12 2.01 3 2 10l15 2-15 2z',
  copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  stop: 'M6 6h12v12H6z',
  settings: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
  extension: 'M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5C13 2.12 11.88 1 10.5 1S8 2.12 8 3.5V5H4c-1.1 0-1.99.9-1.99 2v3.8H3.5c1.49 0 2.7 1.21 2.7 2.7s-1.21 2.7-2.7 2.7H2V20c0 1.1.9 2 2 2h3.8v-1.5c0-1.49 1.21-2.7 2.7-2.7 1.49 0 2.7 1.21 2.7 2.7V22H17c1.1 0 2-.9 2-2v-4h1.5c1.38 0 2.5-1.12 2.5-2.5S21.88 11 20.5 11z',
  sparkle: 'M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z',
  build: 'M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z',
  chevron: 'M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
  expand: 'M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z',
  refresh: 'M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
  bulb: 'M9 21c0 .55.45 1 1 1h4c.55 0 1-.45 1-1v-1H9v1zm3-19C8.14 2 5 5.14 5 9c0 2.38 1.19 4.47 3 5.74V17c0 .55.45 1 1 1h6c.55 0 1-.45 1-1v-2.26c1.81-1.27 3-3.36 3-5.74 0-3.86-3.14-7-7-7z',
  image: 'M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z',
  memory: 'M15 9H9v6h6V9zm-2 4h-2v-2h2v2zm8-2V9h-2V7c0-1.1-.9-2-2-2h-2V3h-2v2h-2V3H9v2H7c-1.1 0-2 .9-2 2v2H3v2h2v2H3v2h2v2c0 1.1.9 2 2 2h2v2h2v-2h2v2h2v-2h2c1.1 0 2-.9 2-2v-2h2v-2h-2v-2h2zm-4 6H7V7h10v10z',
  note_add: 'M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 14h-3v3h-2v-3H8v-2h3v-3h2v3h3v2zm-3-7V3.5L18.5 9H13z',
  create_new_folder: 'M20 6h-8l-2-2H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm-1 8h-3v3h-2v-3h-3v-2h3V9h2v3h3v2z',
  more: 'M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
  upload: 'M9 16h6v-6h4l-7-7-7 7h4zm-4 2h14v2H5z',
  error: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z',
};
function ico(name) {
  const s = el('span', { className: 'ico' });
  s.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name] || ''}"/></svg>`;
  return s;
}
function hydrateIcons() { document.querySelectorAll('i[data-i]').forEach((n) => n.replaceChildren(ico(n.dataset.i))); }

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}
let toastTimer;
function toast(msg) {
  $('toast').textContent = String(msg);
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 3000);
}

/* ---------- editor ---------- */
let renderSeq = 0;
function render() {
  const text = ed.value, seq = ++renderSeq;
  const lines = text.split('\n').length;
  $('gutter').textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
  const plain = () => { if (seq === renderSeq) hl.textContent = text + '\n '; };
  if (!cur || isView(cur) || text.length > 200000) return plain();
  // Paint plain text only if the Rust highlighter is slow, to avoid flicker.
  const slow = setTimeout(plain, 60);
  invoke('highlight', { code: text, ext: extOf(cur.path) }).then((html) => {
    clearTimeout(slow);
    if (seq === renderSeq) hl.innerHTML = html + '\n ';
  }, () => { clearTimeout(slow); plain(); });
}

function cursorInfo() {
  const before = ed.value.slice(0, ed.selectionStart).split('\n');
  $('pos').textContent = cur && !isView(cur) ? `Ln ${before.length}, Col ${before.at(-1).length + 1}` : '';
}

let saveTimer;
// Writes run one after another so an older save can never land last.
let saveChain = Promise.resolve();
function save(tab = cur) {
  if (!tab || tab.text === tab.saved) return saveChain;
  saveChain = saveChain.then(async () => {
    const text = tab.text;
    if (!tabs.includes(tab) || text === tab.saved) return;
    await invoke('write_file', { path: tab.path, text });
    tab.saved = text;
    $('status').textContent = 'Saved ' + nameOf(tab.path);
    drawTabs();
  }).catch((e) => toast('Save failed: ' + e));
  return saveChain;
}
const saveAll = () => Promise.all(tabs.map((t) => save(t)));

function changed() {
  if (!cur) return;
  cur.text = ed.value;
  $('status').textContent = 'Editing…';
  render(); cursorInfo(); drawTabs(); suggest(); spark();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveAll, 700);
}

/** Replace the selection while keeping the native undo stack. */
function type(text, back = 0) {
  if (!cur || isView(cur)) return;
  ed.focus();
  if (!document.execCommand('insertText', false, text)) {
    ed.setRangeText(text, ed.selectionStart, ed.selectionEnd, 'end');
    changed();
  }
  if (back) ed.selectionStart = ed.selectionEnd = ed.selectionStart - back;
}

const PAIRS = { '(': ')', '[': ']', '{': '}' };
let auto = false;
ed.addEventListener('input', (e) => {
  changed();
  if (auto || e.isComposing) return;
  auto = true;
  const at = ed.selectionStart;
  if (e.inputType === 'insertLineBreak') {
    const prev = ed.value.slice(0, at - 1).split('\n').pop();
    let indent = prev.match(/^[ \t]*/)[0];
    const open = /[{[(:]\s*$/.test(prev);
    const closes = open && ')]}'.includes(ed.value[at] || '\0');
    const inner = indent + (open ? '    ' : '');
    if (closes) type(inner + '\n' + indent, indent.length + 1);
    else if (inner) type(inner);
  } else if (e.inputType === 'insertText' && PAIRS[e.data] && /^[\s)\]}]?$/.test(ed.value[at] || '')) {
    type(PAIRS[e.data], 1);
  } else if (e.inputType === 'insertText' && ')]}'.includes(e.data) && ed.value[at] === e.data) {
    // Typing over a closing bracket that is already there.
    ed.setSelectionRange(at, at + 1);
    document.execCommand('delete');
  }
  auto = false;
});
document.addEventListener('selectionchange', () => { if (document.activeElement === ed) cursorInfo(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) saveAll(); });

/* ---------- tabs ---------- */
function drawTabs(fresh) {
  const box = $('tabs');
  box.replaceChildren(...tabs.map((t) => {
    const dirty = t.text !== t.saved;
    const close = el('button', { className: 'x' }, dirty ? el('span', { className: 'unsaved' }) : ico('close'));
    close.onclick = (e) => { e.stopPropagation(); closeTab(t); };
    const dot = el('i', { className: 'dot' });
    dot.style.background = BADGES[extOf(t.path)] || '#aaa';
    const tab = el('div', { className: 'tab' + (t === cur ? ' on' : '') + (t === fresh ? ' new' : '') }, dot, el('span', { textContent: nameOf(t.path) }), close);
    tab.onclick = () => show(t);
    return tab;
  }));
  box.querySelector('.tab.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

function show(tab, fresh) {
  if (cur && !isView(cur)) { cur.scroll = $('scroller').scrollTop; }
  cur = tab;
  const view = isView(tab);
  $('empty').classList.toggle('hidden', !!tab);
  $('scroller').classList.toggle('hidden', !tab || view);
  $('viewer').classList.toggle('hidden', !view);
  $('runBtn').classList.toggle('hidden', !tab || view);
  ed.value = tab && !view ? tab.text : '';
  ed.disabled = !tab || view;
  hl.textContent = ed.value;
  $('langName').textContent = tab ? extOf(tab.path).toUpperCase() : '';
  if (view) drawViewer(tab);
  $('code').style.animation = 'none';
  void $('code').offsetWidth;
  $('code').style.animation = '';
  render(); drawTabs(fresh); cursorInfo(); drawTree(); $('suggest').replaceChildren();
  $('scroller').scrollTo(0, view ? 0 : tab?.scroll || 0);
}

const mediaUrl = (p) => window.__TAURI__.core.convertFileSrc('', 'preview') + p.split('/').map(encodeURIComponent).join('/') + '?t=' + Date.now();
function drawViewer(t) {
  const url = mediaUrl(t.path);
  const node = t.kind === 'image' ? el('img', { src: url, alt: t.path }) : el(t.kind, { src: url, controls: true });
  node.onerror = () => toast('Could not load ' + nameOf(t.path));
  $('viewer').replaceChildren(node);
}

async function openFile(path, line) {
  try {
    let tab = tabs.find((t) => t.path === path), fresh;
    if (!tab) {
      const kind = kindOf(path);
      const text = kind === 'text' ? await invoke('read_file', { path }) : '';
      tab = tabs.find((t) => t.path === path);
      if (!tab) { tabs.push(tab = fresh = { path, kind, text, saved: text }); }
    }
    show(tab, fresh);
    closePanels();
    if (line && !isView(tab)) {
      const start = ed.value.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
      ed.setSelectionRange(start, start);
      $('scroller').scrollTo({ top: Math.max(0, (line - 4) * 20), behavior: 'smooth' });
      cursorInfo();
    }
  } catch (e) { toast(e); }
}

async function closeTab(tab) {
  await save(tab);
  if (tab.text !== tab.saved) return;
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tabs.splice(i, 1);
  if (tab === cur) { cur = null; show(tabs[Math.min(i, tabs.length - 1)] || null); }
  else drawTabs();
}

/* ---------- modal ---------- */
function modal(title, fields, ok = 'OK') {
  return new Promise((resolve) => {
    const form = $('modalForm');
    const done = (value) => { $('modal').classList.add('hidden'); resolve(value); };
    const inputs = {};
    const rows = fields.map((f) => {
      const input = f.options
        ? el('select', {}, ...f.options.map(([value, text]) => el('option', { value, textContent: text })))
        : el('input', { type: f.type || 'text', placeholder: f.placeholder || '', autocapitalize: 'off' });
      input.value = f.value || (f.options ? f.options[0][0] : '');
      inputs[f.name] = input;
      return el('label', {}, el('small', { textContent: f.label || '' }), el('br'), input);
    });
    rows.forEach((r) => { r.lastChild.style.width = '100%'; });
    const cancel = el('button', { type: 'button', textContent: 'Cancel', onclick: () => done(null) });
    form.replaceChildren(el('b', { textContent: title }), ...rows,
      el('div', { className: 'btns' }, cancel, el('button', { className: 'primary', textContent: ok })));
    form.onsubmit = (e) => {
      e.preventDefault();
      done(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()])));
    };
    $('modal').classList.remove('hidden');
    Object.values(inputs)[0]?.focus();
  });
}

/* ---------- explorer ---------- */
const BADGES = { rs: '#dea584', py: '#ffd845', js: '#f7df1e', mjs: '#f7df1e', jsx: '#61dafb', tsx: '#61dafb', ts: '#4a9be8', c: '#8ab4f8', cpp: '#f48fb1', cc: '#f48fb1', h: '#b39ddb', java: '#ffab70', kt: '#b39ddb', go: '#66d9ef', html: '#ff8a65', xml: '#ff8a65', vue: '#42b883', css: '#64b5f6', scss: '#f48fb1', md: '#cfd8dc', txt: '#cfd8dc', json: '#c5e1a5', yml: '#ef9a9a', yaml: '#ef9a9a', toml: '#c9a27e', ini: '#c9a27e', sh: '#a5d6a7', php: '#9fa8da', rb: '#ff8a80', swift: '#ffac45', cs: '#ce93d8', sql: '#ffcc80', dart: '#40c4ff', zig: '#f7a41d', lua: '#7986cb', csv: '#81c784', svg: '#ffb13b', png: '#80cbc4', jpg: '#80cbc4', jpeg: '#80cbc4', gif: '#80cbc4', webp: '#80cbc4', mp3: '#f48fb1', wav: '#f48fb1', mp4: '#ba68c8', webm: '#ba68c8', gradle: '#90a4ae' };
function badge(path) {
  const ext = path.includes('.') ? extOf(path) : '?';
  const b = el('i', { className: 'badge', textContent: ext.slice(0, 4).toUpperCase() });
  b.style.background = BADGES[ext] || '#aaa';
  return b;
}
async function refresh() { tree = await invoke('list_tree'); drawTree(); }

const collapsed = new Set();
function drawTree() {
  if ($('searchIn').value) return;
  const visible = tree.filter(([p]) => {
    const parts = p.split('/');
    return !parts.slice(0, -1).some((_, i) => collapsed.has(parts.slice(0, i + 1).join('/')));
  });
  $('tree').replaceChildren(...visible.map(([path, dir]) => {
    const shut = collapsed.has(path);
    const label = el('span', { className: 'lbl' }, dir ? el('span', { className: 'chev' + (shut ? '' : ' down') }, ico('chevron')) : '', dir ? ico(shut ? 'folder' : 'folder_open') : badge(path), el('span', { className: 'name', textContent: nameOf(path) }));
    label.onclick = () => {
      if (!dir) return openFile(path);
      if (!collapsed.delete(path)) collapsed.add(path);
      drawTree();
    };
    const more = el('button', { className: 'icon', onclick: () => entryMenu(path, dir) }, ico('more'));
    const row = el('div', { className: 'row' + (cur?.path === path ? ' on' : '') }, label, more);
    row.style.paddingLeft = 8 + (path.split('/').length - 1) * 16 + 'px';
    return row;
  }));
}

async function entryMenu(path, dir) {
  const r = await modal(path, [{ name: 'action', label: 'Action', options: [['rename', 'Rename / move'], ['delete', dir ? 'Delete folder and contents' : 'Delete file']] }]);
  if (!r) return;
  const inside = (t) => t.path === path || t.path.startsWith(path + '/');
  try {
    if (r.action === 'rename') {
      const n = await modal('Rename / move', [{ name: 'to', label: 'New path', value: path }]);
      if (!n?.to || n.to === path) return;
      await saveAll();
      await invoke('rename_entry', { from: path, to: n.to });
      tabs.filter(inside).forEach((t) => { t.path = n.to + t.path.slice(path.length); });
    } else {
      if (!await modal('Delete ' + path + '? This cannot be undone.', [], 'Delete')) return;
      await saveChain;
      for (const t of tabs.filter(inside)) tabs.splice(tabs.indexOf(t), 1);
      await invoke('delete_entry', { path });
    }
    const keep = tabs.includes(cur) ? cur : tabs[0] || null;
    cur = null;
    await refresh();
    show(keep);
  } catch (e) { toast(e); }
}

async function newEntry(dir) {
  const r = await modal(dir ? 'New folder' : 'New file', [{ name: 'path', label: 'Path, e.g. src/main.rs' }], 'Create');
  if (!r?.path) return;
  try {
    await invoke('create_entry', { path: r.path, dir });
    await refresh();
    if (!dir) await openFile(r.path);
  } catch (e) { toast(e); }
}

function b64(buf) {
  let s = '';
  const u = new Uint8Array(buf);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
async function importFiles(list) {
  for (const f of list) {
    try {
      if (f.size > 8 * 1024 * 1024) throw 'larger than 8 MB';
      if (tree.some(([p]) => p === f.name)) throw 'already exists in the workspace';
      const buf = await f.arrayBuffer();
      let text = null;
      if (buf.byteLength <= 2 * 1024 * 1024) {
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); if (text.includes('\u0000')) text = null; } catch { text = null; }
      }
      if (text !== null) await invoke('write_file', { path: f.name, text });
      else await invoke('write_bytes', { path: f.name, data: b64(buf) });
    } catch (e) { toast(f.name + ': ' + (e.message || e)); }
  }
  await refresh();
}

let searchTimer;
$('searchIn').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const q = $('searchIn').value;
    if (!q) return drawTree();
    await saveAll();
    const hits = await invoke('search', { query: q });
    if (q !== $('searchIn').value) return;
    $('tree').replaceChildren(...hits.map(([path, line, text]) => el('div', { className: 'row', onclick: () => openFile(path, line) },
      el('span', { className: 'lbl' }, el('span', { className: 'name' }, el('small', { textContent: `${path}:${line} ` }), text)))));
    if (!hits.length) $('tree').textContent = 'No matches';
  }, 250);
});

/* ---------- panels ---------- */
const NAV = { side: 'filesNav', store: 'extBtn', builder: 'buildBtn', ai: 'aiBtn' };
function setNav(id) { Object.values(NAV).forEach((b) => $(b).classList.toggle('on', NAV[id] === b)); }
function openPanel(id) {
  closePanels();
  ed.blur();
  $(id).classList.add('open');
  $('scrim').classList.add('on');
  setNav(id);
}
function closePanels() {
  $('side').classList.remove('open');
  $('ai').classList.remove('open');
  $('output').classList.remove('open');
  $('store').classList.remove('open');
  $('builder').classList.remove('open');
  $('scrim').classList.remove('on');
  $('palette').classList.add('hidden');
  setNav(null);
}

/* ---------- find & replace ---------- */
function findNext() {
  const q = $('findIn').value;
  if (!q || !cur) return false;
  let i = ed.value.indexOf(q, ed.selectionEnd);
  if (i < 0) i = ed.value.indexOf(q);
  if (i < 0) { toast('Not found'); return false; }
  ed.focus();
  ed.setSelectionRange(i, i + q.length);
  const line = ed.value.slice(0, i).split('\n').length;
  $('scroller').scrollTo({ top: Math.max(0, (line - 4) * 20), behavior: 'smooth' });
  cursorInfo();
  return true;
}
function replaceOne() {
  const q = $('findIn').value;
  if (q && ed.value.slice(ed.selectionStart, ed.selectionEnd) === q) type($('replIn').value);
  findNext();
}
function replaceAll() {
  const q = $('findIn').value;
  if (!q || !cur) return;
  const parts = ed.value.split(q);
  if (parts.length < 2) return toast('Not found');
  ed.focus(); ed.select();
  auto = true; type(parts.join($('replIn').value)); auto = false;
  toast(`Replaced ${parts.length - 1}`);
}

/* ---------- command palette ---------- */
const commands = () => [
  ['New file', () => newEntry(false)],
  ['New folder', () => newEntry(true)],
  ['Save', () => save()],
  ['Find and replace', () => { $('findbar').classList.remove('hidden'); $('findIn').focus(); }],
  ['Show explorer', () => openPanel('side')],
  ['AI assistant', () => openPanel('ai')],
  ['AI settings', settings],
  ['Run file', runFile],
  ['Build APK', () => openPanel('builder')],
  ['Themes and extensions', openStore],
  ['Edit ferro.yml (run settings)', editConfig],
  ...snippetsHere().slice(0, 300).map((s) => [`Snippet: ${s.prefix} — ${s.name}`, () => insertSnippet(s)]),
  ['Copy whole file', () => cur && navigator.clipboard.writeText(ed.value).then(() => toast('Copied'), (e) => toast(e))],
  ...tree.filter(([, d]) => !d).map(([p]) => ['Open ' + p, () => openFile(p)]),
];
function drawPalette() {
  const q = $('palIn').value.toLowerCase();
  $('palList').replaceChildren(...commands().filter(([n]) => n.toLowerCase().includes(q)).map(([n, run]) =>
    el('button', { textContent: n, onclick: () => { closePanels(); run(); } })));
}

/* ---------- AI ---------- */
async function settings() {
  const s = await invoke('get_settings');
  const r = await modal('AI settings', [
    { name: 'provider', label: 'API type', value: s.provider || 'anthropic', options: [['anthropic', 'Anthropic'], ['openai', 'OpenAI-compatible']] },
    { name: 'baseUrl', label: 'Base URL (blank = official)', value: s.base_url, placeholder: 'https://…/v1' },
    { name: 'model', label: 'Model', value: s.model, placeholder: 'claude-sonnet-5-5' },
    { name: 'apiKey', label: s.has_key ? 'API key (blank = keep saved key)' : 'API key', type: 'password' },
  ], 'Save');
  if (r) await invoke('set_settings', r).then(() => toast('Saved'), toast);
}

/* ---------- chat ---------- */
const LANGEXT = { javascript: 'js', typescript: 'ts', python: 'py', rust: 'rs', kotlin: 'kt', bash: 'sh', shell: 'sh', zsh: 'sh', yaml: 'yml', markdown: 'md', csharp: 'cs', 'c++': 'cpp', golang: 'go', ruby: 'rb', text: 'txt' };
const copy = (text) => navigator.clipboard.writeText(text).then(() => toast('Copied'), toast);
const mini = (icon, label, fn) => el('button', { className: 'mini', onclick: fn }, ico(icon), label);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let aiInfo = { local: false, name: '', thinking: false };

/** Inline Markdown to nodes. Built from text nodes only, never from HTML. */
function inline(text) {
  const out = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*|\[[^\]\n]+\]\([^)\s]+\))/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t[0] === '`') out.push(el('code', { textContent: t.slice(1, -1) }));
    else if (t.startsWith('**')) out.push(el('strong', { textContent: t.slice(2, -2) }));
    else if (t[0] === '*') out.push(el('em', { textContent: t.slice(1, -1) }));
    else out.push(t.match(/^\[([^\]]+)\]/)[1]);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function mdBlocks(text) {
  const frag = document.createDocumentFragment();
  let para = [], list = null;
  const flush = () => { if (para.length) frag.append(el('p', {}, ...inline(para.join('\n')))); para = []; };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { flush(); list = null; continue; }
    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { flush(); list = null; frag.append(el('div', { className: 'h h' + m[1].length }, ...inline(m[2]))); continue; }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { flush(); list = null; frag.append(el('hr')); continue; }
    if ((m = line.match(/^>\s?(.*)$/))) { flush(); list = null; frag.append(el('blockquote', {}, ...inline(m[1]))); continue; }
    if ((m = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/))) {
      flush();
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul';
      if (!list || list.tagName.toLowerCase() !== tag) { list = el(tag); frag.append(list); }
      list.append(el('li', {}, ...inline(m[2])));
      continue;
    }
    list = null;
    para.push(line);
  }
  flush();
  return frag;
}

/** actions: true = Insert/Replace buttons and highlighting, false = plain, 'static' = no buttons. */
function codeBlock(lang, code, actions) {
  const pre = el('pre', { textContent: code });
  if (actions === true && code.length < 60000) {
    const key = lang.toLowerCase();
    invoke('highlight', { code, ext: LANGEXT[key] || key }).then((h) => { pre.innerHTML = h; }, () => {});
  }
  const head = el('div', { className: 'cb-head' }, el('span', { textContent: lang || 'code' }));
  if (actions !== 'static') {
    const bar = el('span', { className: 'acts' }, mini('copy', 'Copy', () => copy(code)));
    if (actions) bar.append(
      mini('add', 'Insert', () => { if (!cur || isView(cur)) return toast('Open a text file first'); closePanels(); auto = true; type(code); auto = false; }),
      mini('check', 'Replace file', () => { if (!cur || isView(cur)) return toast('Open a text file first'); closePanels(); ed.focus(); ed.select(); auto = true; type(code); auto = false; toast('Replaced. Undo is on the key bar'); }),
    );
    head.append(bar);
  }
  return el('div', { className: 'codeblock' }, head, pre);
}

function mdRender(text, actions) {
  const frag = document.createDocumentFragment();
  const parts = text.split('```');
  parts.forEach((part, i) => {
    if (i % 2 === 0) { frag.append(mdBlocks(part)); return; }
    const nl = part.indexOf('\n');
    const lang = (nl < 0 ? part : part.slice(0, nl)).trim();
    const code = nl < 0 ? '' : part.slice(nl + 1).replace(/\n$/, '');
    frag.append(codeBlock(lang, code, actions));
  });
  return frag;
}

function placeCaret(md) {
  const caret = el('span', { className: 'caret' });
  let host = md.lastElementChild;
  if (host && (host.tagName === 'UL' || host.tagName === 'OL')) host = host.lastElementChild;
  if (host && !host.classList.contains('codeblock') && host.tagName !== 'HR') host.append(caret); else md.append(caret);
}

const SUGGEST = ['Explain this file', 'Find bugs', 'Add comments', 'Write tests', 'Make it faster'];
function drawEmptyChat() {
  $('chat').replaceChildren(el('div', { id: 'chatEmpty' },
    el('div', { className: 'avatar big' }, ico('sparkle')),
    el('b', { textContent: 'How can I help?' }),
    el('small', { textContent: 'Ask about the open file, or anything about code.' }),
    el('div', { className: 'sugg' }, ...SUGGEST.map((s) => el('button', { className: 'chip', textContent: s, onclick: () => send(s) })))));
}

async function refreshAi() {
  try {
    const [st, se] = await Promise.all([invoke('local_status'), invoke('get_settings')]);
    const act = st.models.find((m) => m.active && m.installed);
    aiInfo = act ? { local: true, name: act.name, thinking: act.thinking } : { local: false, name: se.model || 'claude-sonnet-5-5', thinking: false };
    $('aiModel').textContent = (aiInfo.local ? 'On-phone · ' : 'Cloud · ') + aiInfo.name;
    $('thinkChip').classList.toggle('hidden', !aiInfo.thinking);
  } catch { /* the chip just keeps its last text */ }
}

function addTurn(q) {
  $('chatEmpty')?.remove();
  const chat = $('chat');
  chat.append(el('div', { className: 'turn user', textContent: q }));
  const head = el('button', { className: 'think-head', type: 'button' }, ico('bulb'), el('span', { className: 'label' }), el('span', { className: 'chev' }, ico('chevron')));
  const tbody = el('div', { className: 'think-body' });
  const think = el('div', { className: 'think live hidden' }, head, tbody);
  head.onclick = () => think.classList.toggle('closed');
  const dots = el('div', { className: 'dots' }, el('span'), el('span'), el('span'));
  const md = el('div', { className: 'md' });
  const bot = el('div', { className: 'turn bot busy' }, el('div', { className: 'avatar' }, ico('sparkle')), el('div', { className: 'content' }, think, dots, md));
  chat.append(bot);
  chat.scrollTop = chat.scrollHeight;
  return { bot, think, label: head.querySelector('.label'), tbody, dots, md };
}

/** Splits reasoning from the answer, also when a model writes <think> tags in its text. */
function splitReply(S) {
  let think = S.thinkText, ans = S.raw;
  const m = ans.match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
  if (m) { think += m[1]; ans = ans.slice(m[0].length).replace(/^\s+/, ''); }
  else if (ans.trim() && '<think>'.startsWith(ans.trim())) ans = '';
  return { think: think.trim(), ans };
}

function paint(T, S, failed = '') {
  const chat = $('chat');
  const pinned = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 90;
  const { think, ans } = splitReply(S);
  const now = performance.now();
  if (think) {
    T.think.classList.remove('hidden');
    if (T.lastThink !== think) {
      T.lastThink = think;
      T.tbody.textContent = think;
      if (!S.done) T.tbody.scrollTop = T.tbody.scrollHeight;
    }
  }
  if (ans && S.tAns == null) { S.tAns = now; if (think) T.think.classList.add('closed'); }
  const thinking = !!think && S.tAns == null && !S.done;
  T.think.classList.toggle('live', thinking);
  if (think) {
    const secs = Math.max(1, Math.round(((S.tAns ?? now) - S.t0) / 1000));
    T.label.textContent = thinking ? `Thinking… ${secs}s` : `Thought for ${secs}s`;
  }
  // Reveal text a little at a time so bursts still look like typing.
  const gap = ans.length - S.shown;
  if (gap < 0) S.shown = ans.length;
  else if (gap > 0) S.shown += S.done ? gap : Math.min(gap, Math.max(1, Math.ceil(gap / 8)));
  T.dots.classList.toggle('hidden', !!think || S.shown > 0 || S.done);
  const shown = ans.slice(0, S.shown);
  if (S.done || T.lastShown !== shown) {
    T.lastShown = shown;
    T.md.replaceChildren(mdRender(shown, S.done));
    if (!S.done && shown) placeCaret(T.md);
  }
  if (S.done) {
    if (failed) T.md.append(el('div', { className: 'errbox' }, ico('error'), el('span', { textContent: failed })));
    T.bot.classList.remove('busy');
  }
  if (pinned) chat.scrollTop = chat.scrollHeight;
}

function setSend(stop) {
  $('send').replaceChildren(ico(stop ? 'stop' : 'send'));
  $('send').classList.toggle('stop', stop);
}
function growPrompt() {
  const p = $('prompt');
  p.style.height = 'auto';
  p.style.height = Math.min(p.scrollHeight, 120) + 'px';
}

async function send(preset) {
  if (busy) return invoke('ai_stop');
  const q = (typeof preset === 'string' ? preset : $('prompt').value).trim();
  if (!q) return;
  busy = true;
  setSend(true);
  $('prompt').value = '';
  growPrompt();
  const T = addTurn(q);
  const S = { thinkText: '', raw: '', shown: 0, done: false, t0: performance.now(), tAns: null };
  const messages = [...history, { role: 'user', content: q }];
  const context = $('useFile').checked && cur && !isView(cur)
    ? `The open file is ${cur.path}:\n\`\`\`\n${cur.text.slice(0, 60000)}\n\`\`\`` : '';
  const onEvent = new Channel();
  onEvent.onmessage = (m) => {
    try { const e = JSON.parse(m); if (e.k === 'think') S.thinkText += e.t; else S.raw += e.t; } catch { /* ignore */ }
  };
  let failed = '', raf = 0;
  const loop = () => { paint(T, S); raf = requestAnimationFrame(loop); };
  raf = requestAnimationFrame(loop);
  try { await invoke('ai_chat', { messages, context, think: $('thinkChip').classList.contains('on'), onEvent }); }
  catch (e) { failed = String(e); }
  // Channel messages may trail the command result by a tick.
  await sleep(50);
  cancelAnimationFrame(raf);
  S.done = true;
  paint(T, S, failed);
  const { ans } = splitReply(S);
  if (ans && !failed) history = [...messages, { role: 'assistant', content: ans }].slice(-20);
  busy = false;
  setSend(false);
}

/* ---------- wiring ---------- */
const KEYS = [['⇥', () => type('    ')], ['↶', () => document.execCommand('undo')], ['↷', () => document.execCommand('redo')],
  ...['{', '}', '(', ')', '[', ']', ';', ':', '"', "'", '=', '<', '>', '/', '|', '&', '!', '_'].map((k) => [k, () => type(k)])];
$('keys').append(...KEYS.map(([label, run]) => {
  const b = el('button', { textContent: label, onclick: () => { if (cur) { ed.focus(); run(); } } });
  b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the keyboard open
  return b;
}));

$('menu').onclick = () => { openPanel('side'); refresh(); };
$('aiBtn').onclick = () => { openPanel('ai'); refreshAi(); };
$('aiClose').onclick = $('scrim').onclick = closePanels;
$('cmdBtn').onclick = () => {
  closePanels();
  $('scrim').classList.add('on');
  $('palette').classList.remove('hidden');
  $('palIn').value = '';
  drawPalette();
  $('palIn').focus();
};
$('palIn').oninput = drawPalette;
$('findBtn').onclick = () => { $('findbar').classList.toggle('hidden'); $('findIn').focus(); };
$('findClose').onclick = () => $('findbar').classList.add('hidden');
$('findNext').onclick = findNext;
$('replOne').onclick = replaceOne;
$('replAll').onclick = replaceAll;
$('newFile').onclick = () => newEntry(false);
$('newDir').onclick = () => newEntry(true);
$('importBtn').onclick = () => $('picker').click();
$('picker').onchange = async (e) => { await importFiles(e.target.files); e.target.value = ''; };
$('settingsBtn').onclick = settings;
$('clearChat').onclick = () => { if (!busy) { history = []; drawEmptyChat(); } };
$('prompt').oninput = growPrompt;
$('send').onclick = send;

/* ---------- preferences ---------- */
const pref = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

/* ---------- run ---------- */
let running = false;
const WEB = ['html', 'htm', 'svg'];
const previewBase = () => window.__TAURI__.core.convertFileSrc('', 'preview');
function showPreview(path) {
  $('frame').src = previewBase() + path.split('/').map(encodeURIComponent).join('/') + '?t=' + Date.now();
  $('preview').classList.remove('hidden');
}
const DOCS = ['md', 'markdown', 'csv', 'tsv'];
function csvTable(text, sep) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const table = el('table');
  rows.slice(0, 2000).forEach((r, i) => table.append(el('tr', {}, ...r.map((c) => el(i ? 'td' : 'th', { textContent: c })))));
  return table;
}
async function previewDoc() {
  const ext = extOf(cur.path), text = cur.text;
  await saveAll();
  const holder = el('div');
  if (ext === 'csv' || ext === 'tsv') holder.append(csvTable(text, ext === 'tsv' ? '\t' : ','));
  else holder.append(mdRender(text, 'static'));
  const css = getComputedStyle(document.documentElement);
  const v = (n, d) => css.getPropertyValue(n).trim() || d;
  const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>`
    + `body{margin:0;padding:18px;font:16px/1.6 system-ui,sans-serif;background:${v('--bg', '#1e1e1e')};color:${v('--fg', '#ddd')}}`
    + `.h{font-weight:600;margin:16px 0 8px}.h1{font-size:26px}.h2{font-size:21px}.h3,.h4{font-size:17px}p{white-space:pre-wrap;margin:0 0 10px}`
    + `code{background:#8883;padding:1px 6px;border-radius:6px;font:13px ui-monospace,monospace}`
    + `.codeblock{background:#8882;border-radius:14px;margin:10px 0;overflow:auto}.cb-head{padding:6px 14px;font-size:12px;opacity:.6}`
    + `pre{margin:0;padding:6px 14px 12px;font:13px/1.5 ui-monospace,monospace}.codeblock code{background:none;padding:0}`
    + `blockquote{border-left:3px solid ${v('--accent', '#07c')};margin:0 0 10px;padding:2px 12px;opacity:.8}`
    + `table{border-collapse:collapse;width:100%}td,th{border:1px solid #8886;padding:8px 10px;text-align:left}th{background:#8883}hr{border:0;border-top:1px solid #8886}`
    + `</style>` + holder.innerHTML;
  await invoke('set_output_page', { html: page });
  closePanels(); ed.blur();
  showPreview('__output');
}

async function runFile() {
  if (!cur) return toast('Open a file first');
  if (isView(cur)) return toast('Nothing to run for this file');
  if (DOCS.includes(extOf(cur.path))) return previewDoc();
  if (WEB.includes(extOf(cur.path))) {
    const path = cur.path;
    await saveAll();
    closePanels(); ed.blur();
    return showPreview(path);
  }
  if (running) return openPanel('output');
  if (!pref.get('runOk', false)) {
    if (!await modal('Running sends this file to wandbox.org, a public online compiler. Do not run code with passwords or keys in it.', [], 'I understand')) return;
    pref.set('runOk', true);
  }
  const tab = cur;
  openPanel('output');
  running = true;
  $('runBtn').classList.add('busy');
  const out = $('outText');
  out.textContent = `Running ${tab.path}…`;
  const line = (text, cls) => text && out.append(el('div', { className: cls || '', textContent: text }));
  try {
    await save(tab);
    if (tab.text !== tab.saved) throw 'Could not save the file';
    const r = await invoke('run_code', { path: tab.path, stdin: $('stdin').value });
    out.replaceChildren();
    line(`${tab.path} · ${r.compiler}`, 'ok');
    line(r.compiler_output);
    line(r.compiler_error, 'err');
    line(r.program_output);
    // Programs in any language can draw a UI by printing a page or an SVG.
    if (/^\s*(<!doctype html|<html|<svg)/i.test(r.program_output || '')) {
      await invoke('set_output_page', { html: r.program_output });
      showPreview('__output');
    }
    line(r.program_error, 'err');
    line(r.signal ? `Stopped: ${r.signal}` : `Exit code ${r.status ?? '?'}`, r.status === '0' ? 'ok' : 'err');
  } catch (e) {
    out.replaceChildren();
    line(String(e), 'err');
  }
  running = false;
  $('runBtn').classList.remove('busy');
}

async function editConfig() {
  await refresh();
  if (!tree.some(([p]) => p === 'ferro.yml')) {
    await invoke('write_file', { path: 'ferro.yml', text: '# Run settings, one block per file extension.\nrun:\n  cpp:\n    flags: ["-O2", "-Wall"]\n  py:\n    stdin: "hello"\n' });
    await refresh();
  }
  openFile('ferro.yml');
}

/* ---------- themes ---------- */
const VARS = ['--bg', '--panel', '--fg', '--dim', '--accent', '--field', '--kw', '--str', '--com', '--num', '--fun', '--typ', '--prop'];
const theme = (label, colors, light) => ({ label, light, vars: Object.fromEntries(colors.split(' ').map((c, i) => [VARS[i], '#' + c])) });
const BUILTIN = [
  theme('Dark+', '1e1e1e 252526 d4d4d4 858585 007acc 3c3c3c 569cd6 ce9178 6a9955 b5cea8 dcdcaa 4ec9b0 9cdcfe'),
  theme('Light', 'ffffff f3f3f3 1f1f1f 8a8a8a 0066b8 e6e6e6 0000ff a31515 008000 098658 795e26 267f99 001080', true),
  theme('Monokai', '272822 1e1f1c f8f8f2 90908a 75715e 414339 f92672 e6db74 88846f ae81ff a6e22e 66d9ef fd971f'),
  theme('Dracula', '282a36 21222c f8f8f2 6272a4 7b5fc4 44475a ff79c6 f1fa8c 6272a4 bd93f9 50fa7b 8be9fd ffb86c'),
  theme('Nord', '2e3440 3b4252 d8dee9 616e88 5e81ac 434c5e 81a1c1 a3be8c 616e88 b48ead 88c0d0 8fbcbb d8dee9'),
  theme('Synthwave', '262335 1f1c2e ffffff 848bbd b0368f 34294f fede5d ff8b39 848bbd f97e72 36f9f6 fe4450 ff7edb'),
];
let extensions = [];
const allThemes = () => [...BUILTIN, ...extensions.flatMap((x) => x.themes)];

function applyTheme(t) {
  const root = document.documentElement.style;
  const base = (t.light ? BUILTIN[1] : BUILTIN[0]).vars;
  VARS.forEach((v) => root.setProperty(v, t.vars[v] || base[v]));
  root.colorScheme = t.light ? 'light' : 'dark';
  pref.set('theme', t);
  drawThemes();
}
function drawThemes() {
  const now = pref.get('theme', BUILTIN[0]).label;
  $('themes').replaceChildren(...allThemes().map((t) =>
    el('button', { textContent: t.label, className: t.label === now ? 'on' : '', onclick: () => applyTheme(t) })));
}

/* ---------- extensions ---------- */
function drawInstalled() {
  $('installed').replaceChildren(...extensions.map((x) => el('div', { className: 'row' },
    el('p', {}, x.id, el('small', { textContent: `${x.themes.length} themes · ${x.snippets.length} snippets` })),
    el('button', { textContent: 'Remove', onclick: async () => {
      try { await invoke('ext_remove', { id: x.id }); await loadExtensions(); } catch (e) { toast(e); }
    } }))));
  if (!extensions.length) $('installed').append(el('div', { className: 'ctx', textContent: 'Nothing installed yet' }));
}
async function loadExtensions() {
  extensions = await invoke('ext_list');
  drawInstalled(); drawThemes();
}
function openStore() { openPanel('store'); drawThemes(); }

let category = '', offset = 0, searchId = 0;
function storeRow(x) {
  const button = el('button', { textContent: 'Install', className: 'primary' });
  button.onclick = async () => {
    button.disabled = true; button.textContent = '…';
    try {
      const added = await invoke('ext_install', { namespace: x.namespace, name: x.name, url: x.files.download });
      await loadExtensions();
      button.textContent = 'Installed';
      if (added.themes[0]) applyTheme(added.themes[0]);
      toast(`Added ${added.themes.length} themes, ${added.snippets.length} snippets`);
    } catch (e) { toast(e); button.disabled = false; button.textContent = 'Install'; }
  };
  return el('div', { className: 'row' }, el('p', {}, x.displayName || x.name, el('small', { textContent: x.description || x.namespace })), button);
}
async function searchStore(more) {
  const box = $('results'), id = ++searchId;
  offset = more === true ? offset + 30 : 0;
  if (!offset) box.textContent = 'Searching…';
  try {
    const found = await invoke('ext_search', { query: $('extQuery').value.trim(), category, offset });
    if (id !== searchId) return;
    if (!offset) box.replaceChildren();
    box.append(...(found.extensions || []).map(storeRow));
    $('more').classList.toggle('hidden', (found.extensions || []).length < 30);
  } catch (e) { if (id === searchId) box.textContent = String(e); }
}
function drawCats() {
  $('cats').replaceChildren(...['', 'Themes', 'Snippets', 'Programming Languages', 'Linters', 'Formatters', 'Debuggers', 'Other'].map((c) =>
    el('button', { textContent: c || 'All', className: c === category ? 'on' : '', onclick: () => { category = c; drawCats(); searchStore(); } })));
}

/* ---------- on-phone AI ---------- */
let downloading = false;
async function drawModels() {
  const s = await invoke('local_status'), box = $('models');
  if (downloading) return;
  box.replaceChildren(el('p', { className: 'hint', textContent: s.engine ? 'Runs on your phone and works offline after the download. Smaller models are faster; bigger ones are smarter and need more memory.' : 'This build has no AI engine, so models cannot run. Check the GitHub build log.' }));
  const after = () => { drawModels(); refreshAi(); };
  for (const m of s.models) {
    const act = (name, fn, cls = '') => el('button', { textContent: name, className: cls, onclick: () => fn().then(after, (e) => { toast(e); drawModels(); }) });
    const buttons = m.installed
      ? [act(m.active ? 'In use' : 'Use', () => invoke('model_use', { id: m.id }), m.active ? 'tonal' : 'primary'), act('Delete', () => invoke('model_remove', { id: m.id }))]
      : (s.engine ? [el('button', { textContent: 'Install', className: 'primary', onclick: () => install(m) })] : []);
    box.append(el('div', { className: 'mcard' + (m.active && m.installed ? ' active' : '') },
      el('div', { className: 'mhead' }, el('b', { textContent: m.name }), m.thinking ? el('span', { className: 'tag', textContent: 'Thinks' }) : ''),
      el('small', { textContent: m.note }),
      el('div', { className: 'macts' }, ...buttons)));
  }
  box.append(el('button', { className: 'tonal', textContent: 'Use cloud AI instead', onclick: () => invoke('model_use', { id: '' }).then(after, toast) }));
}
async function install(m) {
  if (downloading) return;
  try {
    const bytes = await invoke('model_size', { id: m.id });
    const size = (bytes / 1e9).toFixed(2) + ' GB';
    if (!await modal(`This file is ${size}. This is an AI model file. Want to install?`, [], 'Install')) return;
    downloading = true;
    const bar = el('progress', { max: 1, value: 0 }), label = el('p', { textContent: 'Starting… keep the app open.' });
    $('models').replaceChildren(label, bar, el('button', { textContent: 'Pause', onclick: () => invoke('model_cancel') }));
    const onProgress = new Channel();
    onProgress.onmessage = ([done, total]) => { bar.value = done / total; label.textContent = `${(done / 1e9).toFixed(2)} of ${size}`; };
    await invoke('model_download', { id: m.id, onProgress });
    await invoke('model_use', { id: m.id });
    toast('Model installed');
    refreshAi();
  } catch (e) { toast(e); }
  downloading = false;
  drawModels();
}

/* ---------- APK builder ---------- */
async function startBuild() {
  const out = $('bOut'), folder = $('bFolder').value.trim().replace(/\/+$/, '');
  if (!await modal(`Upload ${folder || 'the whole workspace'} to a private GitHub repo and build it? Do not include passwords or keys.`, [], 'Upload')) return;
  $('bStart').disabled = true;
  out.textContent = 'Uploading…';
  try {
    await saveAll();
    const r = await invoke('apk_build', { folder, token: $('bToken').value.trim() });
    $('bToken').value = '';
    pref.set('build', r);
    out.textContent = `Uploaded to ${r.repo}. The build takes a few minutes; tap Check status.`;
  } catch (e) { out.textContent = String(e); }
  $('bStart').disabled = false;
}
async function checkBuild() {
  const last = pref.get('build', null), out = $('bOut');
  if (!last) return toast('Start a build first');
  try {
    const r = await invoke('apk_state', last);
    out.textContent = `Status: ${r.status || 'waiting'} ${r.conclusion || ''}`;
    const link = r.conclusion === 'success' ? r.download : r.conclusion ? r.log : null;
    if (link) out.append('\n' + link + '\n', el('button', { textContent: 'Copy link', onclick: () => navigator.clipboard.writeText(link).then(() => toast('Copied'), toast) }));
  } catch (e) { out.textContent = String(e); }
}

/* ---------- snippets ---------- */
const LANG_IDS = { rs: 'rust', py: 'python', js: 'javascript', ts: 'typescript', jsx: 'javascriptreact', tsx: 'typescriptreact', c: 'c', h: 'c', cpp: 'cpp', java: 'java', kt: 'kotlin', go: 'go', html: 'html', css: 'css', json: 'json', md: 'markdown', sh: 'shellscript', lua: 'lua', rb: 'ruby', php: 'php', cs: 'csharp' };
const snippetsHere = () => cur ? extensions.flatMap((x) => x.snippets).filter((s) => s.lang === LANG_IDS[extOf(cur.path)]) : [];
const wordBefore = () => ed.value.slice(0, ed.selectionStart).match(/[\w!#.-]*$/)[0];
function insertSnippet(s) {
  if (!cur) return;
  const word = wordBefore();
  if (word && s.prefix.startsWith(word)) ed.selectionStart -= word.length;
  const indent = ed.value.slice(0, ed.selectionStart).split('\n').pop().match(/^[ \t]*/)[0];
  auto = true; type(s.body.replace(/\n/g, '\n' + indent)); auto = false;
  $('suggest').replaceChildren();
}
function suggest() {
  const word = wordBefore();
  const hits = word.length < 2 ? [] : snippetsHere().filter((s) => s.prefix.startsWith(word)).slice(0, 8);
  $('suggest').replaceChildren(...hits.map((s) => {
    const b = el('button', { textContent: s.prefix, onclick: () => insertSnippet(s) });
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    return b;
  }));
}

/* ---------- effects ---------- */
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let effects = pref.get('effects', true), sparks = [], animating = false;
const canvas = $('fx'), g = canvas.getContext('2d');
function setEffects(on) {
  effects = on; pref.set('effects', on);
  $('effects').checked = on;
  document.body.classList.toggle('glow', on);
}
function spark() {
  if (!effects || calm || document.activeElement !== ed) return;
  const before = ed.value.slice(0, ed.selectionStart).split('\n');
  const box = ed.getBoundingClientRect();
  g.font = getComputedStyle(ed).font;
  const x = box.left + 8 + g.measureText(before.at(-1).replace(/\t/g, '    ')).width;
  const y = box.top + 8 + (before.length - 1) * 20 + 10;
  const color = getComputedStyle(document.documentElement).getPropertyValue('--accent');
  for (let i = 0; i < 6 && sparks.length < 120; i++) sparks.push({ x, y, color, vx: Math.random() * 4 - 2, vy: -Math.random() * 3, life: 1 });
  if (!animating) { animating = true; requestAnimationFrame(tick); }
}
function tick() {
  if (canvas.width !== innerWidth || canvas.height !== innerHeight) { canvas.width = innerWidth; canvas.height = innerHeight; }
  g.clearRect(0, 0, canvas.width, canvas.height);
  sparks = sparks.filter((s) => s.life > 0);
  for (const s of sparks) {
    s.x += s.vx; s.y += s.vy; s.vy += 0.15; s.life -= 0.04;
    g.globalAlpha = Math.max(0, s.life);
    g.fillStyle = s.color;
    g.fillRect(s.x, s.y, 3, 3);
  }
  animating = sparks.length > 0;
  if (animating) requestAnimationFrame(tick);
}
document.addEventListener('pointerdown', (e) => {
  if (calm || !effects || !e.target.closest('button')) return;
  const r = el('div', { className: 'ripple' });
  r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px';
  r.onanimationend = () => r.remove();
  document.body.append(r);
});

$('runBtn').onclick = runFile;
$('runAgain').onclick = runFile;
$('extBtn').onclick = openStore;
$('outClose').onclick = $('storeClose').onclick = closePanels;
$('extSearch').onclick = () => searchStore();
$('more').onclick = () => searchStore(true);
$('buildBtn').onclick = () => openPanel('builder');
$('buildClose').onclick = closePanels;
$('bStart').onclick = startBuild;
$('bCheck').onclick = checkBuild;
$('localBtn').onclick = () => { if (!$('models').classList.toggle('hidden')) drawModels().catch(toast); };
$('pvClose').onclick = () => { $('preview').classList.add('hidden'); $('frame').src = 'about:blank'; };
$('pvReload').onclick = () => { $('frame').src = $('frame').src; };
$('filesNav').onclick = () => { openPanel('side'); refresh(); };
document.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => $(b.dataset.go).click(); });
drawCats();
$('extQuery').onkeydown = (e) => { if (e.key === 'Enter') searchStore(); };
$('effects').onchange = (e) => setEffects(e.target.checked);

hydrateIcons();
drawEmptyChat();
setSend(false);
$('thinkChip').classList.toggle('on', pref.get('think', true));
$('thinkChip').onclick = () => { pref.set('think', $('thinkChip').classList.toggle('on')); };
applyTheme(pref.get('theme', BUILTIN[0]));
setEffects(effects);
show(null);
const started = Date.now();
Promise.allSettled([
  loadExtensions(),
  refresh(),
]).then(() => setTimeout(() => $('splash').classList.add('done'), Math.max(0, 900 - (Date.now() - started))));
