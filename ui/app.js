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
  if (!cur || text.length > 200000) return plain();
  // Paint plain text only if the Rust highlighter is slow, to avoid flicker.
  const slow = setTimeout(plain, 60);
  invoke('highlight', { code: text, ext: extOf(cur.path) }).then((html) => {
    clearTimeout(slow);
    if (seq === renderSeq) hl.innerHTML = html + '\n ';
  }, () => { clearTimeout(slow); plain(); });
}

function cursorInfo() {
  const before = ed.value.slice(0, ed.selectionStart).split('\n');
  $('pos').textContent = cur ? `Ln ${before.length}, Col ${before.at(-1).length + 1}` : '';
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
  render(); cursorInfo(); drawTabs();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveAll, 700);
}

/** Replace the selection while keeping the native undo stack. */
function type(text, back = 0) {
  if (!cur) return;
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
    const close = el('button', { textContent: t.text === t.saved ? '✕' : '●' });
    close.onclick = (e) => { e.stopPropagation(); closeTab(t); };
    const tab = el('div', { className: 'tab' + (t === cur ? ' on' : '') + (t === fresh ? ' new' : '') }, el('span', { textContent: nameOf(t.path) }), close);
    tab.onclick = () => show(t);
    return tab;
  }));
}

function show(tab, fresh) {
  if (cur) { cur.scroll = $('scroller').scrollTop; }
  cur = tab;
  $('empty').classList.toggle('hidden', !!tab);
  ed.value = tab ? tab.text : '';
  ed.disabled = !tab;
  hl.textContent = ed.value;
  $('langName').textContent = tab ? extOf(tab.path).toUpperCase() : '';
  $('code').style.animation = 'none';
  void $('code').offsetWidth;
  $('code').style.animation = '';
  render(); drawTabs(fresh); cursorInfo(); drawTree();
  $('scroller').scrollTo(0, tab?.scroll || 0);
}

async function openFile(path, line) {
  try {
    let tab = tabs.find((t) => t.path === path), fresh;
    if (!tab) {
      const text = await invoke('read_file', { path });
      tab = tabs.find((t) => t.path === path);
      if (!tab) { tabs.push(tab = fresh = { path, text, saved: text }); }
    }
    show(tab, fresh);
    closePanels();
    if (line) {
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
async function refresh() { tree = await invoke('list_tree'); drawTree(); }

const collapsed = new Set();
function drawTree() {
  if ($('searchIn').value) return;
  const visible = tree.filter(([p]) => {
    const parts = p.split('/');
    return !parts.slice(0, -1).some((_, i) => collapsed.has(parts.slice(0, i + 1).join('/')));
  });
  $('tree').replaceChildren(...visible.map(([path, dir]) => {
    const icon = dir ? (collapsed.has(path) ? '▸ ' : '▾ ') : '· ';
    const label = el('span', { textContent: icon + nameOf(path) });
    label.onclick = () => {
      if (!dir) return openFile(path);
      if (!collapsed.delete(path)) collapsed.add(path);
      drawTree();
    };
    const more = el('button', { textContent: '⋯', onclick: () => entryMenu(path, dir) });
    const row = el('div', { className: 'row' + (cur?.path === path ? ' on' : '') }, label, more);
    row.style.paddingLeft = 10 + (path.split('/').length - 1) * 14 + 'px';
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

async function importFiles(list) {
  for (const f of list) {
    try {
      if (f.size > 2 * 1024 * 1024) throw 'larger than 2 MB';
      if (tree.some(([p]) => p === f.name)) throw 'already exists in the workspace';
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer());
      await invoke('write_file', { path: f.name, text });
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
      el('span', {}, el('small', { textContent: `${path}:${line} ` }), text))));
    if (!hits.length) $('tree').textContent = 'No matches';
  }, 250);
});

/* ---------- panels ---------- */
function openPanel(id) {
  closePanels();
  ed.blur();
  $(id).classList.add('open');
  $('scrim').classList.add('on');
}
function closePanels() {
  $('side').classList.remove('open');
  $('ai').classList.remove('open');
  $('scrim').classList.remove('on');
  $('palette').classList.add('hidden');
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

/** Render a reply: plain text plus code blocks. Model output is never parsed as HTML. */
function drawReply(node, text, done) {
  node.replaceChildren(...text.split('```').map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part);
    const code = part.replace(/^[^\n]*\n/, '');
    const box = el('div', {}, el('pre', { textContent: code }));
    if (done) box.append(el('div', { className: 'acts' },
      el('button', { textContent: 'Insert', onclick: () => { if (!cur) return toast('Open a file first'); closePanels(); auto = true; type(code); auto = false; } }),
      el('button', { textContent: 'Replace file', onclick: () => { if (!cur) return toast('Open a file first'); closePanels(); ed.focus(); ed.select(); auto = true; type(code); auto = false; toast('Replaced — Undo is on the key bar'); } }),
      el('button', { textContent: 'Copy', onclick: () => navigator.clipboard.writeText(code).then(() => toast('Copied'), toast) })));
    return box;
  }));
}

async function send() {
  if (busy) return invoke('ai_stop');
  const q = $('prompt').value.trim();
  if (!q) return;
  busy = true;
  $('send').textContent = 'Stop';
  $('prompt').value = '';
  const chat = $('chat');
  const out = el('div', { className: 'msg assistant busy' });
  chat.append(el('div', { className: 'msg user', textContent: q }), out);
  chat.scrollTop = chat.scrollHeight;
  const messages = [...history, { role: 'user', content: q }];
  const context = $('useFile').checked && cur
    ? `The open file is ${cur.path}:\n\`\`\`\n${cur.text.slice(0, 60000)}\n\`\`\`` : '';
  let reply = '', failed = '';
  const onEvent = new Channel();
  onEvent.onmessage = (t) => {
    const pinned = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 60;
    reply += t;
    drawReply(out, reply, false);
    if (pinned) chat.scrollTop = chat.scrollHeight;
  };
  try { await invoke('ai_chat', { messages, context, onEvent }); }
  catch (e) { failed = String(e); }
  // Channel messages may trail the command result by a tick.
  await new Promise((r) => setTimeout(r, 50));
  out.classList.remove('busy');
  drawReply(out, failed ? reply + (reply ? '\n\n' : '') + '⚠ ' + failed : reply, true);
  if (reply && !failed) history = [...messages, { role: 'assistant', content: reply }].slice(-20);
  busy = false;
  $('send').textContent = 'Send';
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
$('aiBtn').onclick = () => openPanel('ai');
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
$('clearChat').onclick = () => { if (!busy) { history = []; $('chat').replaceChildren(); } };
$('send').onclick = send;

show(null);
refresh().then(() => { if (tree.some(([p]) => p === 'main.rs')) openFile('main.rs'); }, toast);
