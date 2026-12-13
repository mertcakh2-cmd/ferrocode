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
  render(); cursorInfo(); drawTabs(); suggest(); spark();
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
  render(); drawTabs(fresh); cursorInfo(); drawTree(); $('suggest').replaceChildren();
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
const BADGES = { rs: '#dea584', py: '#ffd845', js: '#f7df1e', ts: '#4a9be8', c: '#8ab4f8', cpp: '#f48fb1', h: '#b39ddb', java: '#ffab70', go: '#66d9ef', html: '#ff8a65', css: '#64b5f6', md: '#cfd8dc', json: '#c5e1a5', yml: '#ef9a9a', sh: '#a5d6a7' };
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
    const label = el('span', {}, dir ? (collapsed.has(path) ? '▸ 📁 ' : '▾ 📂 ') : badge(path), nameOf(path));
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
  $('output').classList.remove('open');
  $('store').classList.remove('open');
  $('builder').classList.remove('open');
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
async function runFile() {
  if (!cur) return toast('Open a file first');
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
  box.replaceChildren(el('p', { textContent: s.engine ? 'Runs on your phone, no internet needed after download. Smaller and less capable than cloud AI.' : 'This build has no AI engine, so models cannot run. Check the GitHub build log.' }));
  for (const m of s.models) {
    const act = (name, fn) => el('button', { textContent: name, onclick: () => fn().then(drawModels, (e) => { toast(e); drawModels(); }) });
    const buttons = m.installed
      ? [act(m.active ? '✓ In use' : 'Use', () => invoke('model_use', { id: m.id })), act('Delete', () => invoke('model_remove', { id: m.id }))]
      : (s.engine ? [el('button', { textContent: 'Install', className: 'primary', onclick: () => install(m) })] : []);
    box.append(el('div', { className: 'row' }, el('p', {}, m.name), ...buttons));
  }
  box.append(el('button', { textContent: 'Use cloud AI instead', onclick: () => invoke('model_use', { id: '' }).then(drawModels, toast) }));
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

applyTheme(pref.get('theme', BUILTIN[0]));
setEffects(effects);
show(null);
const started = Date.now();
Promise.allSettled([
  loadExtensions(),
  refresh(),
]).then(() => setTimeout(() => $('splash').classList.add('done'), Math.max(0, 900 - (Date.now() - started))));
