'use strict';

/*
 * The interface, and nothing that decides anything.
 *
 * What is shot, at which size, and what each file is called is decided by
 * src/plan.js (loaded here as a plain script, the same file the command line
 * uses), and the pictures are taken by the engine. This page asks, shows what
 * came back and says what went wrong in plain words.
 *
 * The left column (input, choices, the one button) stays put; the right pane
 * shows one of three things at a time (data-view on #app):
 *   setup    what will be made, dimmed
 *   running  the same, quieter, while the run part works under the button
 *   results  the pictures, what to know about them
 *
 * The bridge is window.justshots, exposed by src/preload.cjs. There is no node
 * here and no way to reach the network: addresses go to main, which gives them
 * to the engine, and the pictures come back as files this window may show.
 */

const api = window.justshots;
const P = window.justshotsPlan;
const SW = window.justshotsSwitches;
const { t, tn } = Kit;
// plan says its sentences (a size that is wrong, the pages that cannot be
// planned) through the same words as this page.
P.useWords(Kit);

const el = (id) => document.getElementById(id);
const app = el('app');

const settings = Kit.store('justshots', {
  sizes: ['phone', 'desktop'],
  mySizes: [],
  browsers: ['chromium'],
  scheme: 'light',
  reach: 'screen',   // full | screen | part (an older build kept 'top', which is the screen at 0)
  scroll: 0,
  waitOn: false,
  touch: false,
  hide: '',
  wait: '15',
  offline: SW.OFFLINE,
  folderNaming: SW.FOLDER_NAMING,
  carry: {},   // across a language switch, once
});

// The language first, before anything shows a word: main is told it (so its
// pickers follow), a wrong translation opens this tool's issue page, and
// picking another language reloads the window through main. keep is told
// just before, so the pages, the other versions and a finished run are put back.
Kit.languages({ tell: api.language, mistake: api.translationMistake, busy: () => busy, reload: api.reloadWindow, keep: () => keepForSwitch() });

let targets = [];          // what main kept from the pages that were typed, picked or dropped
let compareTargets = [];   // the other versions, when comparing
let compareFiles = [];     // paths picked for the other versions
let pickedFiles = [];      // paths picked or dropped for the pages
let busy = false;
let view = null;           // the last run, as main gave it

function make(tag, cls, content) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (content !== undefined) n.textContent = content;
  return n;
}

// ipcRenderer.invoke wraps a handler's error as "Error invoking remote
// method 'x': Error: <message>"; only the message is ours to show.
function plainError(err) {
  const raw = String((err && err.message) || err || '');
  return raw.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
}

const hostOf = (u) => { try { return new URL(u).host; } catch (e) { return String(u || ''); } };
const sizeText = (n) => (n >= 1048576 ? t('{size} MB', { size: Kit.num(Math.round(n / 104857.6) / 10) }) : t('{size} KB', { size: Kit.num(Math.max(1, Math.round(n / 1024))) }));
const clip = (text, max) => { const x = String(text || ''); return x.length > max ? `${x.slice(0, max - 1)}\u2026` : x; };
const leaf = (p) => String(p || '').split(/[\\/]/).pop();

function setView(name) {
  app.dataset.view = name;
  el('work').dataset.view = name;
  el('results').hidden = name !== 'results';
  // The choices are put away while a run works and once it is done; "Change the choices" brings them back.
  el('setup').hidden = name !== 'setup';
  // More than one page: the list of them is one folded line under the input row.
  el('pages-fold').hidden = targets.length < 2;
}

/* --- the start: addresses typed, or pages chosen or dropped ------------------- */

const start = Kit.start(el('start'), {
  name: 'Just Shots',
  version: api.version,
  line: t('Pictures of a web page, or a list of them, at the sizes that matter, light and dark.'),
  icon: 'photos',
  say: t('Type or paste web addresses, or drop pages or a folder here'),
  choose: t('Choose pages or a list'),
  takes: t('Addresses, .html files, a site folder with an index.html, or a text file with one address on each line. Only the pages you name, and what they load themselves, are fetched. Firefox and WebKit are fetched once.'),
  // On the landed row the same button is "Change": back to typing, not straight to a picker.
  onChoose: () => {
    if (busy) return;
    if (el('start').classList.contains('landed')) { start.reset(); setView('setup'); lines.focus(); } else choosePages();
  },
  onDrop: (files) => { if (!busy) dropped(files); },
  changeLabel: t('Change'),
});
// The kit's start part owns its markup; these classes are this tool's hooks onto it, so its layout
// rules never name the kit's own classes.
start.buttons.choose.id = 'choose-pages';
el('start').querySelector('.k-start-head').classList.add('sh-start-head');
el('start').querySelector('.k-file').classList.add('sh-file');
el('start').querySelector('.k-file-facts').classList.add('sh-facts');
// Chosen or not decides the whole layout: the start screen alone, or the two panes.
const syncIn = () => el('work').classList.toggle('sh-in', el('start').classList.contains('landed'));
for (const name of ['landed', 'reset']) {
  const was = start[name];
  start[name] = (...args) => { const r = was.apply(start, args); syncIn(); return r; };
}
start.buttons.choose.className = 'btn btn-ghost';
start.buttons.change.id = 'change-pages';

// The address box sits in the zone above the choose button, because pasting
// addresses is the main way in. One per line, so a list is the same box.
const lines = make('textarea', 'k-input sh-lines');
lines.id = 'lines';
lines.rows = 3;
lines.placeholder = 'example.com\nexample.com/pricing';
lines.spellcheck = false;
lines.autocomplete = 'off';
lines.setAttribute('aria-label', t('Web addresses, one on each line'));
const linesGo = make('button', 'btn btn-primary sh-go', t('Continue'));
linesGo.type = 'button';
linesGo.id = 'lines-go';
const linesRow = make('div', 'sh-address');
linesRow.append(lines, linesGo);
const zoneActions = start.buttons.choose.closest('.k-zone-actions');
zoneActions.before(linesRow);
zoneActions.before(make('p', 'sh-or', t('or')));

linesGo.addEventListener('click', () => {
  if (busy) return;
  if (!lines.value.trim()) { start.error(t('Type or paste at least one address first.')); lines.focus(); return; }
  resolveInto('main', { text: lines.value, files: [] });
});
lines.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) linesGo.click();
});

const run = Kit.run(el('run'), {
  onCancel: () => { api.cancel(); },
  onRetry: () => { go(); },
  onAgain: () => backToSetup(),
  onReveal: () => { revealFolder(); },
});
run.buttons.cancel.id = 'cancel';
run.buttons.retry.id = 'retry';
run.buttons.reveal.id = 'reveal-folder';
run.buttons.again.id = 'start-again';

const veil = Kit.veil({
  say: t('Drop web pages, a folder or a list'),
  icon: 'file',
  when: () => !busy,
  onDrop: (files) => dropped(files),
  onOver: (on) => start.over(on),
});
void veil;

// Without a handler of its own, a drop outside the page's own targets would
// have the window navigate to the file. Main refuses the navigation as well.
for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (e) => e.preventDefault());
}


Kit.footer(document.querySelector('footer'), {
  onSite: () => api.openSite(),
  onLicences: () => api.openLicences(),
});

/* --- getting pages in ---------------------------------------------------------- */

async function choosePages() {
  try {
    const picked = await api.pickPages();
    if (picked && picked.length) resolveInto('main', { text: '', files: picked.map((f) => f.path) });
  } catch (err) {
    start.error(plainError(err) || t('Those could not be opened.'));
  }
}

async function dropped(files) {
  try {
    const paths = await api.admitDropped([...files]);
    if (!paths.length) { start.error(t('That could not be read as a page or a list.')); return; }
    resolveInto('main', { text: '', files: paths });
  } catch (err) {
    start.error(plainError(err) || t('That could not be read as a page or a list.'));
  }
}

const errorLine = (e) => (e.input ? `${e.input}: ${e.message}` : e.message);

async function resolveInto(slot, request) {
  let out;
  try {
    out = await api.resolve({ ...request, slot });
  } catch (err) {
    out = { ok: false, message: plainError(err) };
  }
  if (!out.ok) { (slot === 'main' ? start.error : (m) => { el('compare-state').textContent = m; })(out.message || t('That could not be read.')); return false; }
  if (slot === 'compare') {
    compareTargets = out.targets;
    drawCompareState(out);
    drawCount();
    return true;
  }
  if (!out.targets.length) {
    start.error(out.errors.length ? out.errors.slice(0, 20).map(errorLine).join(' ') : t('There was nothing there to take a picture of.'));
    return false;
  }
  start.error('');
  pickedFiles = request.files || [];
  targets = out.targets;
  landed(out);
  return true;
}

// An address without its scheme; a page on this computer by its file name.
const shortName = (page) => (page.kind === 'url' ? String(page.input).replace(/^https?:\/\//i, '').replace(/\/$/, '') : page.name);

function landed(out) {
  // One line of facts: the first page, and how many more. The whole list is the fold under it.
  const first = shortName(targets[0]);
  start.landed({
    name: tn(targets.length, '{n} page', '{n} pages'),
    facts: targets.length > 1 ? t('{first}, and {n} more', { first, n: targets.length - 1 }) : first,
    icon: targets.every((page) => page.kind === 'file') ? 'file' : 'photos',
  });
  el('pages-title').textContent = tn(targets.length, '{n} page', '{n} pages');
  el('pages-fold').open = false;
  const list = el('targets');
  list.replaceChildren();
  for (const page of targets.slice(0, 200)) {
    const li = make('li', 'k-row');
    li.append(make('span', 'k-row-name', shortName(page)));
    li.append(make('span', 'k-row-note', page.kind === 'url' ? '' : t('on this computer')));
    list.append(li);
  }
  const notes = el('resolve-notes');
  notes.replaceChildren();
  for (const e of out.errors || []) {
    const li = make('li', 'warn');
    li.append(Kit.icon('warning'), document.createTextNode(errorLine(e)));
    notes.append(li);
  }
  // A new set of pages makes the old other versions wrong.
  if (el('compare-on').checked) { compareTargets = []; el('compare-state').textContent = ''; recompare(); }
  el('again-note').textContent = '';
  picker.file = '';
  closePicker();
  for (const which of ['part', 'wait']) drawSaid(which, '');
  view = null;
  setView('setup');
  run.reset();
  drawFetched();
  drawCount();
}

function backToSetup() {
  run.reset();
  setView('setup');
  drawCount();
}

/* --- the choices ----------------------------------------------------------------- */

const SIZE_NOTE = {
  phone: t('390 by 844, 3x'), tablet: t('820 by 1180, 2x'), desktop: t('1440 by 900'), wide: t('1920 by 1080'),
};
// The presets' own names, said in the page's words (plan.js keeps the English for the command line).
const SIZE_WORDS = { phone: t('Phone'), tablet: t('Tablet'), desktop: t('Desktop'), wide: t('Wide desktop') };
const choices = [
  ...P.SIZES.map((s) => ({ id: s.id, label: SIZE_WORDS[s.id] || s.label, note: SIZE_NOTE[s.id] || '' })),
  ...settings.get('mySizes').map((id) => ({ id, label: id, note: '', mine: true })),
];
const chosen = new Set(settings.get('sizes').filter((id) => choices.some((c) => c.id === id)));
if (!chosen.size) chosen.add('desktop');

function drawSizes() {
  const box = el('sizes');
  box.replaceChildren();
  for (const c of choices) {
    const b = make('button', '', c.note ? `${c.label} (${c.note})` : c.label);
    b.type = 'button';
    b.dataset.value = c.id;
    b.setAttribute('aria-pressed', String(chosen.has(c.id)));
    b.addEventListener('click', () => {
      if (chosen.has(c.id)) chosen.delete(c.id); else chosen.add(c.id);
      b.setAttribute('aria-pressed', String(chosen.has(c.id)));
      settings.set('sizes', [...chosen]);
      drawCount();
    });
    box.append(b);
  }
}
drawSizes();

el('add-size').addEventListener('click', addSize);
el('custom-size').addEventListener('keydown', (e) => { if (e.key === 'Enter') addSize(); });
function addSize() {
  const input = el('custom-size');
  const said = el('size-error');
  said.textContent = '';
  if (!input.value.trim()) { said.textContent = t('Type a size first, like 1280x720 or 1280x720@2.'); return; }
  let size;
  try {
    size = P.parseSize(input.value);
  } catch (err) {
    said.textContent = err.message;
    return;
  }
  if (!choices.some((c) => c.id === size.id)) {
    choices.push({ id: size.id, label: size.id, note: '', mine: true });
    settings.set('mySizes', choices.filter((c) => c.mine).map((c) => c.id));
  }
  chosen.add(size.id);
  settings.set('sizes', [...chosen]);
  input.value = '';
  drawSizes();
  drawCount();
}

// The browsers: the same chips as the sizes, as many at once as wanted, never none (Chromium comes back).
const BROWSER_CHIPS = [['chromium', 'Chromium'], ['firefox', 'Firefox'], ['webkit', 'WebKit']];
const BROWSER_NAME = Object.fromEntries(BROWSER_CHIPS);
const browserName = (id) => BROWSER_NAME[id] || id;
const pickedBrowsers = new Set(settings.get('browsers').filter((id) => BROWSER_NAME[id]));
if (!pickedBrowsers.size) pickedBrowsers.add('chromium');

function drawBrowsers() {
  const box = el('browsers');
  box.replaceChildren();
  for (const [id, name] of BROWSER_CHIPS) {
    const b = make('button', '', name);
    b.type = 'button';
    b.dataset.value = id;
    b.setAttribute('aria-pressed', String(pickedBrowsers.has(id)));
    b.addEventListener('click', () => {
      if (pickedBrowsers.has(id)) {
        if (pickedBrowsers.size === 1) return;   // the last one stays on, as the last size does
        pickedBrowsers.delete(id);
      } else pickedBrowsers.add(id);
      b.setAttribute('aria-pressed', String(pickedBrowsers.has(id)));
      settings.set('browsers', browsersWanted());
      drawCount();
    });
    box.append(b);
  }
}
// In their own order, whichever was clicked first.
function browsersWanted() { return BROWSER_CHIPS.map(([id]) => id).filter((id) => pickedBrowsers.has(id)); }
drawBrowsers();

const scheme = Kit.segmented(el('scheme'), [['light', t('Light')], ['dark', t('Dark')], ['both', t('Both')]], {
  value: settings.get('scheme'),
  onChange: (v) => { settings.set('scheme', v); drawCount(); },
});
/* --- where on the page: the whole page, a screen part way down, or one part ---------- */

const REACHES = ['full', 'screen', 'part'];
let reachNow = settings.get('reach');
if (!REACHES.includes(reachNow)) reachNow = 'screen';
const reach = { get: () => reachNow };
const scrollBox = el('scroll');
scrollBox.value = String(Math.max(0, Math.min(100, Math.round(Number(settings.get('scroll')) / 25) * 25 || 0)));
const partCss = el('part-css');
const waitOn = el('wait-on');
const waitCss = el('wait-css');
waitOn.checked = !!settings.get('waitOn');

const SCROLL_WORDS = () => ({
  0: t('At the top, where the page opens'), 25: t('A quarter of the way down'), 50: t('Half way down'), 75: t('Three quarters of the way down'), 100: t('At the bottom'),
});

for (const radio of document.querySelectorAll('input[name="where"]')) {
  radio.checked = radio.value === reachNow;
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    reachNow = radio.value;
    settings.set('reach', reachNow);
    drawWhere();
    drawCount();
  });
}
scrollBox.addEventListener('input', () => { settings.set('scroll', Number(scrollBox.value)); drawWhere(); });
for (const box of [partCss, waitCss]) {
  box.addEventListener('input', () => { drawSaid(box === partCss ? 'part' : 'wait', ''); drawCount(); });
}
waitOn.addEventListener('change', () => { settings.set('waitOn', waitOn.checked); drawWhere(); drawCount(); if (waitOn.checked) waitCss.focus(); });

function drawWhere() {
  el('where-screen').hidden = reachNow !== 'screen';
  el('where-part').hidden = reachNow !== 'part';
  el('wait-box').hidden = !waitOn.checked;
  el('scroll-say').textContent = SCROLL_WORDS()[Number(scrollBox.value)] || '';
  el('reach-hint').textContent = reachNow === 'full'
    ? t('The page is measured and everything is taken in one tall picture, up to 16,000 pixels high; past that it is cut and you are told.')
    : reachNow === 'screen'
      ? t('A page opens at its top. This takes the screen that far down, at each size you chose, once what is there has loaded. A page that does not scroll is taken at its top.')
      : t('Pick one part, and the picture is just that part. The same part is taken on every page and every size, so it suits pages built the same way.');
  if (reachNow !== 'part' && picker.target === 'part') closePicker();
  asideTitles();
}

/* --- picking a part by clicking it ----------------------------------------------------------- */

/*
 * No live page is shown. The page is shot whole at the first size chosen, that picture is shown here, and
 * a click on it is scaled back to page pixels and sent to main, which asks the hidden page what is there.
 * What comes back is a short selector (built in src/pick.js) and the element's box, outlined on the picture.
 * What is in the text boxes is data: it is only ever sent as a value.
 */
const picker = { target: null, file: '', size: '', cssWidth: 0, cssHeight: 0, asking: false };

function drawSaid(which, text) {
  el(which === 'part' ? 'part-say' : 'wait-say').textContent = text;
}

function askBase() {
  return { size: picker.size || wanted()[0] || 'desktop', offline: offline.checked, waitSeconds: Number(wait.value) || 15, touch: touchBox.checked, hide: hideAsked() };
}

function waitAsked() {
  return waitOn.checked && waitCss.value.trim() ? waitCss.value.trim() : null;
}

function closePicker() {
  picker.target = null;
  el('picker').hidden = true;
  el('plan').hidden = false;
  el('picker-box').hidden = true;
}

function outline(rect) {
  const box = el('picker-box');
  if (!rect || !picker.cssWidth || !picker.cssHeight) { box.hidden = true; return; }
  const pct = (n, of) => `${Math.max(0, Math.min(100, (n / of) * 100)).toFixed(3)}%`;
  box.style.setProperty('--bx', pct(rect.x, picker.cssWidth));
  box.style.setProperty('--by', pct(rect.y, picker.cssHeight));
  box.style.setProperty('--bw', pct(rect.width, picker.cssWidth));
  box.style.setProperty('--bh', pct(rect.height, picker.cssHeight));
  box.hidden = false;
}

// What was found, in words, under the box that asked.
function foundSaying(which, got) {
  if (got.bad) return t('That is not a CSS selector this page can use.');
  if (got.none) return t('There is nothing there to pick. Click on the page itself.');
  if (got.count === 0) return which === 'wait' ? t('Nothing on the page matches that yet. That is right if it only appears later.') : t('Nothing on the page matches that.');
  if (got.count === 1) return which === 'wait' ? t('Found it: one thing on the page.') : t('Found it: one thing on the page. The picture will be just that.');
  return which === 'wait' ? tn(got.count, '{n} thing matches. It waits for the first.', '{n} things match. It waits for the first.') : tn(got.count, '{n} thing matches. The picture will be of the first.', '{n} things match. The picture will be of the first.');
}

async function asking(fn) {
  if (picker.asking || busy) return null;
  picker.asking = true;
  el('picker').classList.add('sh-looking');
  try { return await fn(); } finally { picker.asking = false; el('picker').classList.remove('sh-looking'); }
}

async function openPicker(which) {
  if (!targets.length || picker.asking || busy) return;
  picker.target = which;
  el('picker-title').textContent = which === 'part' ? t('Click the part of the page you want') : t('Click what you are waiting for');
  el('picker').hidden = false;
  el('plan').hidden = true;
  if (picker.file && picker.size === (wanted()[0] || 'desktop')) { el('picker-say').textContent = t('Click on the picture. It asks the page what is there.'); el('picker').scrollIntoView({ block: 'start' }); return; }
  el('picker-say').textContent = t('Loading the page to show it here. This takes a few seconds.');
  el('picker-img').removeAttribute('src');
  el('picker-box').hidden = true;
  const got = await asking(async () => {
    try { return await api.inspectPage({ kind: 'preview', ...askBase(), size: wanted()[0] || 'desktop', waitSelector: which === 'part' ? waitAsked() : null }); } catch (err) { return { ok: false, message: plainError(err) }; }
  });
  if (!got || picker.target !== which) return;
  if (!got.ok) { el('picker-say').textContent = got.message || t('The page could not be shown.'); return; }
  Object.assign(picker, { file: got.file, size: got.size, cssWidth: got.cssWidth, cssHeight: got.cssHeight });
  el('picker-img').src = api.fileUrl(got.file);
  el('picker-img').alt = t('A picture of the page. Click the part you want.');
  el('picker-say').textContent = got.truncated
    ? t('Click on the picture. It asks the page what is there. The page is taller than can be shown, so only its top is here.')
    : t('Click on the picture. It asks the page what is there.');
}

el('part-show').addEventListener('click', () => openPicker('part'));
el('wait-pick').addEventListener('click', () => openPicker('wait'));
el('picker-close').addEventListener('click', () => closePicker());

el('picker-stage').addEventListener('click', async (e) => {
  const which = picker.target;
  const img = el('picker-img');
  if (!which || !picker.file || !img.naturalWidth) return;
  const r = img.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const x = ((e.clientX - r.left) / r.width) * picker.cssWidth;
  const y = ((e.clientY - r.top) / r.height) * picker.cssHeight;
  el('picker-say').textContent = t('Asking the page what is there...');
  const got = await asking(async () => {
    try { return await api.inspectPage({ kind: 'point', ...askBase(), size: picker.size, x: Math.max(0, x), y: Math.max(0, y), waitSelector: which === 'part' ? waitAsked() : null }); } catch (err) { return { ok: false, message: plainError(err) }; }
  });
  if (!got || picker.target !== which) return;
  if (!got.ok) { el('picker-say').textContent = got.message || t('The page could not be asked.'); return; }
  if (got.none || !got.selector) { el('picker-say').textContent = foundSaying(which, { none: true }); return; }
  (which === 'part' ? partCss : waitCss).value = got.selector;
  outline(got.rect);
  drawSaid(which, foundSaying(which, got));
  el('picker-say').textContent = t('Picked. Click again to pick something else, or close this.');
  drawCount();
});

// A selector typed in, checked against the page: says plainly when it matches nothing.
async function checkTyped(which) {
  const box = which === 'part' ? partCss : waitCss;
  const css = box.value.trim();
  if (!css) { drawSaid(which, t('Type a selector first, or pick one on the page.')); return; }
  if (!targets.length) return;
  drawSaid(which, t('Asking the page...'));
  const got = await asking(async () => {
    try { return await api.inspectPage({ kind: 'selector', ...askBase(), css, waitSelector: which === 'part' ? waitAsked() : null }); } catch (err) { return { ok: false, message: plainError(err) }; }
  });
  if (!got) return;
  if (!got.ok) { drawSaid(which, got.message || t('The page could not be asked.')); return; }
  drawSaid(which, foundSaying(which, got));
  if (picker.target === which && picker.file && got.size === picker.size) outline(got.rect);
}
el('part-check').addEventListener('click', () => checkTyped('part'));
el('wait-check').addEventListener('click', () => checkTyped('wait'));
for (const [box, which] of [[partCss, 'part'], [waitCss, 'wait']]) {
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); checkTyped(which); } });
}
drawWhere();

const touchBox = el('touch');
touchBox.checked = !!settings.get('touch');
touchBox.addEventListener('change', () => { settings.set('touch', touchBox.checked); });
const hideBox = el('hide');
hideBox.value = String(settings.get('hide') || '');
hideBox.addEventListener('input', () => { settings.set('hide', hideBox.value); });
const hideAsked = () => hideBox.value.split('\n').map((line) => line.trim()).filter(Boolean);

const offline = el('offline');
offline.checked = !!settings.get('offline');
offline.addEventListener('change', () => { settings.set('offline', offline.checked); drawFetched(); drawCount(); });
const familyName = el('family-name');
familyName.checked = settings.get('folderNaming') === 'family';
familyName.addEventListener('change', () => { settings.set('folderNaming', familyName.checked ? 'family' : 'shots'); drawCount(); });

const wait = el('wait');
for (const [v, label] of [['8', t('8 seconds')], ['15', t('15 seconds')], ['30', t('30 seconds')], ['60', t('A minute')]]) {
  const o = make('option', '', label);
  o.value = v;
  wait.append(o);
}
wait.value = settings.get('wait');
wait.addEventListener('change', () => { settings.set('wait', wait.value); drawCount(); });

/* --- comparing ------------------------------------------------------------------- */

const compareOn = el('compare-on');
compareOn.addEventListener('change', () => {
  el('compare-box').hidden = !compareOn.checked;
  if (compareOn.checked) el('compare-text').focus(); else { api.forget('compare'); compareTargets = []; compareFiles = []; el('compare-state').textContent = ''; }
  drawCount();
});

let compareTimer = null;
function recompare() {
  clearTimeout(compareTimer);
  compareTimer = setTimeout(async () => {
    const text = el('compare-text').value;
    if (!text.trim() && !compareFiles.length) { api.forget('compare'); compareTargets = []; drawCompareState(null); drawCount(); return; }
    await resolveInto('compare', { text, files: compareFiles });
  }, 350);
}
el('compare-text').addEventListener('input', recompare);
el('compare-choose').addEventListener('click', async () => {
  try {
    const picked = await api.pickPages();
    if (picked && picked.length) { compareFiles = picked.map((f) => f.path); await resolveInto('compare', { text: el('compare-text').value, files: compareFiles }); }
  } catch (err) {
    el('compare-state').textContent = plainError(err);
  }
});

function drawCompareState(out) {
  const say = el('compare-state');
  if (!out) { say.textContent = ''; return; }
  const n = compareTargets.length;
  const bad = (out.errors || []).length;
  say.dataset.match = n === targets.length ? 'yes' : 'no';   // for anything checking it in any language
  const sentences = n === targets.length
    ? [tn(n, '{n} page to compare with, one for each.', '{n} pages to compare with, one for each.')]
    : [
      tn(n, '{n} page to compare with.', '{n} pages to compare with.'),
      tn(targets.length, 'There is {n} page above.', 'There are {n} pages above.'),
      t('They need to match.'),
      ...(bad ? [tn(bad, '{n} line could not be read.', '{n} lines could not be read.')] : []),
    ];
  say.textContent = [...sentences, ...(out.errors || []).slice(0, 20).map(errorLine)].join(' ');
}

/* --- the left column's words: the choices that say a sentence of their own ---------- */


function folderWord() {
  const first = targets[0];
  return P.outputFolderName(familyName.checked ? 'family' : 'shots', first ? (first.kind === 'file' ? first.input : first.input) : '', SW.FOLDER_WORD);
}

function drawSummaries() {
  el('where-hint').textContent = familyName.checked
    ? t('A new folder called {name} for a page on this computer, in the folder you choose. An address goes to shots. If the name is taken it becomes {name} 2.', { name: `"${folderWord() === SW.FOLDER_WORD ? 'home (shots)' : folderWord()}"` })
    : t('A new folder called shots, in the folder you choose when you take them. If the name is taken it becomes shots 2.');
  asideTitles();
}

// On a short window the sentences under the choices (.sh-aside) give way to the room, and each
// is said instead as the tooltip of the choice it explains.
function asideTitles() {
  for (const n of document.querySelectorAll('#setup .sh-aside')) n.parentElement.title = n.textContent;
}

/* --- the input row's quiet line: what was fetched, and from where ------------------------- */

const clock = (ms) => new Date(ms || Date.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const bare = (u) => String(u || '').replace(/^https?:\/\//i, '');

function drawFetched() {
  const line = el('fetched');
  line.textContent = '';
  if (!targets.length) return;
  const onlyLocal = targets.every((x) => x.kind === 'file');
  if (onlyLocal && !(view && view.shots && view.shots.some((s) => s.requests && s.requests.hosts && s.requests.hosts.length))) {
    line.textContent = t('Read from this computer. Nothing was fetched.');
    return;
  }
  if (!view || !(view.shots || []).length) {
    line.textContent = offline.checked ? t('Nothing is fetched. Only pages on this computer load.') : t('Nothing has been fetched yet. Taking the pictures loads each page.');
    return;
  }
  // Each page once: its address, what it loaded from the network, and when.
  const seen = new Map();
  for (const s of view.shots) if (!seen.has(s.page) && s.requests && (s.requests.total || s.requests.hosts.length)) seen.set(s.page, s);
  const pages = [...seen.values()];
  if (!pages.length) { line.textContent = t('Read from this computer. Nothing was fetched.'); return; }
  const loaded = pages.reduce((n, s) => n + Math.max(0, (s.requests.total || 0) - 1), 0);
  const hosts = new Set();
  pages.forEach((s) => s.requests.hosts.forEach((h) => hosts.add(h)));
  const first = bare(pages[0].finalUrl || pages[0].input);
  const what = pages.length > 1 ? tn(pages.length, '{n} page', '{n} pages') : first;
  line.textContent = loaded > 0
    ? t('Fetched {what} and {things}, from {hosts}, {time}.', { what, things: tn(loaded, '{n} thing it loads', '{n} things it loads'), hosts: tn(hosts.size, '{n} host', '{n} hosts'), time: clock(view.at) })
    : t('Fetched {what}, {time}.', { what, time: clock(view.at) });
}

/* --- the right pane before a run: what will be made, dimmed ------------------------------ */

function planFrame(size) {
  const f = make('span', 'sh-plan-frame');
  const h = size.full ? Math.round(size.height * (size.mobile ? 3 : 2.4)) : size.height;
  f.style.setProperty('--ar', String(Math.max(0.3, Math.min(2.4, size.width / h)).toFixed(3)));
  return f;
}

function planItem(label, size, cls, dark) {
  const fig = make('figure', `sh-plan-item${cls ? ` ${cls}` : ''}`);
  fig.dataset.dark = String(!!dark);
  fig.append(planFrame(size), make('figcaption', '', label));
  return fig;
}

function drawPlan(p) {
  const empty = el('plan-empty');
  const pages = el('plan-pages');
  pages.replaceChildren();
  el('plan-count').textContent = '';
  empty.textContent = '';
  if (!targets.length) return;
  if (!wanted().length) { empty.textContent = t('Choose at least one size on the left to see what will be made.'); return; }
  if (!p || p.mismatch) { empty.textContent = p && p.mismatch ? t('Give the other versions to compare with on the left, one for each page, or turn comparing off.') : ''; return; }
  if (p.error) { empty.textContent = p.error; return; }
  const total = p.shots.length + p.compares.length + (p.sheet ? 1 : 0);
  el('plan-count').textContent = tn(total, '{n} file', '{n} files');
  const byPage = new Map();
  for (const s of p.shots) {
    const key = s.target.page;
    if (!byPage.has(key)) byPage.set(key, []);
    byPage.get(key).push(s);
  }
  for (const list of byPage.values()) {
    const input = list[0].input;
    const sec = make('section', 'sh-plan-page');
    sec.append(make('h3', '', /^https?:/i.test(input) ? bare(input) : leaf(input)));
    const grid = make('div', 'sh-plan-grid');
    for (const s of list) grid.append(planItem(s.file, { ...s.size, full: s.full }, '', s.scheme === 'dark'));
    sec.append(grid);
    pages.append(sec);
  }
  if (p.compares.length || p.sheet) {
    const sec = make('section', 'sh-plan-page');
    sec.append(make('h3', '', t('Made from them')));
    const grid = make('div', 'sh-plan-grid');
    for (const c of p.compares) grid.append(planItem(c.compare, { width: c.before.size.width * 2, height: c.before.size.height, mobile: c.before.size.mobile, full: c.before.full }, 'sh-plan-extra', false));
    if (p.sheet) grid.append(planItem('contact-sheet.png', { width: 4, height: 3 }, 'sh-plan-extra', false));
    sec.append(grid);
    pages.append(sec);
  }
}

/* --- what will be taken ------------------------------------------------------------ */

function wanted() {
  return choices.filter((c) => chosen.has(c.id)).map((c) => c.id);
}

function plan() {
  const sizes = wanted();
  if (!sizes.length || !targets.length) return null;
  const comparing = compareOn.checked;
  if (comparing && compareTargets.length !== targets.length) return { mismatch: true };
  try {
    return P.planShots(targets, {
      sizes, schemes: scheme.get(), full: reach.get() === 'full', browsers: browsersWanted(),
      compare: comparing ? compareTargets : null, sheet: true,
    });
  } catch (err) {
    return { error: err.message };
  }
}

function drawCount() {
  const note = el('note');
  const goBtn = el('go');
  const p = plan();
  goBtn.disabled = true;
  drawSummaries();
  drawPlan(p);
  if (!targets.length) { note.textContent = ''; return; }
  if (!wanted().length) { note.textContent = t('Choose at least one size.'); return; }
  if (!p) { note.textContent = ''; return; }
  if (p.mismatch) {
    note.textContent = compareTargets.length ? t('The pages to compare with need to match the pages above, one for one.') : t('Give the other versions to compare with, or turn comparing off.');
    return;
  }
  if (p.error) { note.textContent = p.error; return; }
  if (reach.get() === 'part' && !partCss.value.trim()) { note.textContent = t('Pick the part of the page first, on the left, or choose another place.'); return; }
  if (waitOn.checked && !waitCss.value.trim()) { note.textContent = t('Say what to wait for, on the left, or untick it.'); return; }
  const said = [tn(p.shots.length, '{n} picture will be taken.', '{n} pictures will be taken.')];
  if (p.compares.length) said.push(tn(p.compares.length, '{n} side by side picture will be made.', '{n} side by side pictures will be made.'));
  if (p.sheet) said.push(t('A contact sheet will be made.'));
  said.push(t('You choose where they are saved.'));
  note.textContent = said.join(' ');
  goBtn.disabled = false;
}
drawCount();

/* --- taking the pictures -------------------------------------------------------------- */

const STAGES = {
  load: t('Loading the page'), settle: t('Waiting for the page to settle'), capture: t('Taking the picture'),
  compose: t('Putting them together'), write: t('Saving'),
};

api.onProgress((p) => {
  if (!busy) return;
  const known = typeof p.fraction === 'number' && p.fraction > 0;
  run.working({
    what: STAGES[p.stage] || t('Working'),
    count: p.total > 1 ? t('{index} of {total}', { index: Kit.num(p.index || 1), total: Kit.num(p.total) }) : '',
    fraction: known ? p.fraction : null,
    unknown: !known,
    file: p.name || '',
  });
});

// A browser is fetched the first time it is needed: one plain line, with how far on it is if the engine says.
api.onFetch((f) => {
  if (!busy) return;
  const known = typeof f.fraction === 'number' && f.fraction > 0;
  const name = browserName(f.browser);
  run.working({
    what: f.sizeMB
      ? t('Getting {browser}, once (about {size} MB). It is kept for next time.', { browser: name, size: Kit.num(f.sizeMB) })
      : t('Getting {browser}, once. It is kept for next time.', { browser: name }),
    count: '',
    fraction: known ? f.fraction : null,
    unknown: !known,
    file: '',
  });
});

function request() {
  return {
    sizes: wanted(),
    browsers: browsersWanted(),
    schemes: scheme.get(),
    full: reach.get() === 'full',
    scroll: reach.get() === 'screen' ? Number(scrollBox.value) : null,
    selector: reach.get() === 'part' ? partCss.value.trim() : null,
    waitSelector: waitAsked(),
    compare: compareOn.checked,
    labels: compareOn.checked ? [el('label-a').value, el('label-b').value] : null,
    waitSeconds: Number(wait.value) || 15,
    offline: offline.checked,
    touch: touchBox.checked,
    hide: hideAsked(),
    folderNaming: familyName.checked ? 'family' : 'shots',
  };
}

el('go').addEventListener('click', () => go());

async function go() {
  if (busy) return;
  closePicker();
  busy = true;
  setView('running');
  run.working({ what: t('Getting ready'), unknown: true });
  let out;
  try {
    out = await api.shoot(request());
  } catch (err) {
    out = { ok: false, code: 'failed', message: plainError(err) };
  }
  busy = false;
  finish(out);
}

el('again-compare').addEventListener('click', async () => {
  if (busy || !view) return;
  busy = true;
  setView('running');
  run.working({ what: t('Getting ready'), unknown: true });
  let out;
  try {
    out = await api.shootAgain();
  } catch (err) {
    out = { ok: false, code: 'failed', message: plainError(err) };
  }
  busy = false;
  finish(out);
});

el('change-settings').addEventListener('click', () => backToSetup());

function finish(out) {
  if (out.ok && out.canceled) { backToSetup(); return; }
  if (!out.ok) {
    if (out.code === 'cancelled') { run.reset(); backToSetup(); el('note').textContent = out.saved ? tn(out.saved, 'Stopped. {n} file was saved in {folder}.', 'Stopped. {n} files were saved in {folder}.', { folder: out.folder }) : t('Stopped. Nothing was written.'); return; }
    setView('running');
    run.failed(out.message || t('The pictures could not be taken.'));
    el('results').hidden = true;
    return;
  }
  view = out.view;
  showResults();
}

/* --- the results ------------------------------------------------------------------------- */

const SIZE_LABEL = Object.fromEntries(P.SIZES.map((s) => [s.id, s.label]));
const sizeName = (id) => SIZE_LABEL[id] || id;

function revealFolder() {
  if (!view) return;
  const first = (view.composites[0] || view.shots[0] || {}).file;
  if (first) api.revealFile(first);
}

function showResults() {
  const shots = view.shots || [];
  const composites = view.composites || [];
  const failed = view.failed || [];
  // Taken again, the earlier pictures were there already; otherwise everything here was just written.
  const total = view.again ? P.savedCount(view) : shots.length + composites.length;

  setView('results');
  if (shots.length) belt.made(view.folder);   // in a flow, the folder of pictures in the flow's folder wakes Done up
  const folderName = leaf(view.folder);
  if (!shots.length) {
    run.failed(failed.length ? failed[0].message : t('No picture could be taken.'));
  } else {
    run.done({
      title: tn(total, 'Done. {n} picture saved.', 'Done. {n} pictures saved.'),
      detail: failed.length ? tn(failed.length, '{n} picture could not be taken.', '{n} pictures could not be taken.') : '',
      where: t('In {folder}', { folder: folderName }),
      reveal: true, revealLabel: t('Show me the folder'),
      tone: failed.length ? 'over' : '',
    });
  }
  el('results').hidden = false;
  // Stacked (a narrow window), the pictures are under the choices: bring them into view.
  if (window.innerWidth <= 900) el('pane').scrollIntoView({ block: 'start' });
  drawFetched();
  drawNotes();
  drawShots();
  const hint = el('hint-preview');
  hint.replaceChildren(Kit.icon('info'), document.createTextNode(t('Share cards with Just Peek: how a link looks when it is shared.')));
}

// One failed picture, said whole: which page, then the size and light when
// they are known, then what went wrong.
function failedLine(f) {
  const size = f.size ? sizeName(f.size) : '';
  const light = f.scheme === 'dark' ? t('dark') : t('light');
  if (f.input && size && f.scheme) return t('{input}, {size}, {light}: {message}', { input: f.input, size, light, message: f.message });
  if (f.input && size) return t('{input}, {size}: {message}', { input: f.input, size, message: f.message });
  if (f.input) return t('{input}, {message}', { input: f.input, message: f.message });
  if (size && f.scheme) return t('{size}, {light}: {message}', { size, light, message: f.message });
  if (size) return t('{size}: {message}', { size, message: f.message });
  return f.message;
}

function drawNotes() {
  const ul = el('result-notes');
  ul.replaceChildren();
  const add = (cls, icon, text) => { const li = make('li', cls); li.append(Kit.icon(icon), document.createTextNode(text)); ul.append(li); };
  // One page that failed is already said in the red box above; not twice.
  if (!(view.shots || []).length && (view.failed || []).length === 1) return;
  for (const f of view.failed || []) {
    add('bad', 'warning', failedLine(f));
  }
  for (const s of view.skipped || []) add('warn', 'warning', t('{input}, {size}: {reason}', { input: s.input, size: sizeName(s.size), reason: s.reason || t('skipped, because the other picture of its pair could not be taken') }));
  const said = new Set();
  for (const w of view.warnings || []) {
    const key = `${w.id}|${w.page}`;
    if (said.has(key)) continue;
    said.add(key);
    add('warn', 'warning', w.message);
  }
  if (!ul.children.length) add('', 'check', t('Every page loaded and settled. Nothing to look into.'));
}

// A size in plain words: "Phone, 390 by 844", or for a size the person gave, "600 by 400, 2x".
function sizeWords(s) {
  const dims = { width: String(s.width), height: String(s.height) };
  if (SIZE_WORDS[s.size]) return t('{name}, {width} by {height}', { name: SIZE_WORDS[s.size], ...dims });
  return s.ratio && s.ratio !== 1 ? t('{width} by {height}, {ratio}x', { ...dims, ratio: s.ratio }) : t('{width} by {height}', dims);
}

// The browsers a run used, in the usual order.
function browsersIn(shots) {
  const seen = new Set((shots || []).map((s) => s.browser || 'chromium'));
  return BROWSER_CHIPS.map(([id]) => id).filter((id) => seen.has(id));
}

function shotLabel(s) {
  const light = s.scheme === 'dark' ? t('dark') : t('light');
  const bits = [sizeWords(s), light];
  if (s.full) bits.push(t('whole page'));
  if (s.browser && (s.browser !== 'chromium' || (view && browsersIn(view.shots).length > 1))) bits.push(browserName(s.browser));
  if (s.pair === 'before') bits.push(t('before'));
  if (s.pair === 'after') bits.push(t('after'));
  return bits.join(', ');
}

function tile(kind, file, title, sub, notes, onOpen) {
  const fig = make('figure', 'sh-shot');
  fig.dataset.kind = kind;
  fig.dataset.file = leaf(file);
  const pic = make('button', 'sh-pic');
  pic.type = 'button';
  pic.title = t('Show it large');
  const img = make('img');
  img.src = api.fileUrl(file);
  img.alt = t('{title}, {sub}', { title, sub });
  img.draggable = false;
  pic.append(img);
  pic.addEventListener('click', onOpen);
  const cap = make('figcaption');
  cap.append(make('span', 'sh-title', title), make('span', 'sh-sub', sub));
  // The pictures are already in the folder; on hover the one thing to do with a picture is to find it.
  const save = make('button', 'btn btn-ghost btn-tight sh-save', t('Show me the file'));
  save.type = 'button';
  save.addEventListener('click', (e) => { e.stopPropagation(); api.revealFile(file); });
  fig.append(pic, cap, save);
  for (const n of notes || []) {
    const p = make('p', 'sh-flag');
    p.append(Kit.icon('warning', { cls: 'sh-flag-icon' }), document.createTextNode(n));
    fig.append(p);
  }
  return fig;
}

function shotNotes(s) {
  const notes = [];
  if (s.settled && s.settled.state === 'gave-up') {
    const secs = Math.round((s.settled.waitedMs || 0) / 1000);
    const why = {
      network: tn(secs, 'Stopped waiting after {n} second, it was still loading. The picture is the page as it was then.', 'Stopped waiting after {n} seconds, it was still loading. The picture is the page as it was then.'),
      load: tn(secs, 'Stopped waiting after {n} second, it had not finished loading. The picture is the page as it was then.', 'Stopped waiting after {n} seconds, it had not finished loading. The picture is the page as it was then.'),
      'wait-for': tn(secs, 'Stopped waiting after {n} second, the page had not said it was ready. The picture is the page as it was then.', 'Stopped waiting after {n} seconds, the page had not said it was ready. The picture is the page as it was then.'),
      fonts: tn(secs, 'Stopped waiting after {n} second, its fonts had not arrived. The picture is the page as it was then.', 'Stopped waiting after {n} seconds, its fonts had not arrived. The picture is the page as it was then.'),
    }[s.settled.reason] || tn(secs, 'Stopped waiting after {n} second, it did not settle. The picture is the page as it was then.', 'Stopped waiting after {n} seconds, it did not settle. The picture is the page as it was then.');
    notes.push(why);
  }
  if (s.truncated) notes.push(t('Cut at 16,000 pixels high. The page goes on past the bottom of this picture.'));
  const blocked = s.requests && s.requests.blocked ? s.requests.blocked.length : 0;
  if (blocked) notes.push(tn(blocked, '{n} thing the page asked for was refused, so it is missing.', '{n} things the page asked for were refused, so they are missing.'));
  // What the page itself got wrong while it was shot: a script that broke, or something it asked for that did not arrive.
  const broke = s.pageErrors || [];
  if (broke.length) notes.push(tn(broke.length, 'The page raised {n} error. The first: {message}', 'The page raised {n} errors. The first: {message}', { message: clip(broke[0].message, 140) }));
  const missed = s.requests && s.requests.failed ? s.requests.failed : [];
  if (missed.length) {
    const first = missed[0];
    notes.push(tn(missed.length, '{n} thing the page asked for did not load (the first: {name}, {why}), so the picture may look broken.', '{n} things the page asked for did not load (the first: {name}, {why}), so the picture may look broken.',
      { name: clip(leaf(String(first.url).split(/[?#]/)[0]) || hostOf(first.url), 60), why: first.status ? t('answered {status}', { status: first.status }) : t('it never arrived') }));
  }
  if (s.status && s.status >= 400) notes.push(t('The page answered with an error ({status}).', { status: s.status }));
  return notes;
}

function drawShots() {
  const box = el('shots');
  box.replaceChildren();
  const shots = view.shots || [];
  const composites = view.composites || [];

  const sheets = composites.filter((c) => c.kind === 'sheet');
  const compares = composites.filter((c) => c.kind === 'compare');
  const sliders = composites.filter((c) => c.kind === 'slider');

  const section = (heading, grid) => {
    const s = make('section', 'sh-section');
    s.append(make('h3', '', heading), grid);
    box.append(s);
  };
  const grid = () => make('div', 'sh-grid');

  if (compares.length) {
    const g = grid();
    for (const c of compares) {
      g.append(tile('compare', c.file, leaf(c.file).replace(/\.png$/, '').replace(/_/g, ' '), t('before and after, side by side'), [], () => selectItem(c.file, c)));
    }
    section(t('Before and after'), g);
  }
  if (sliders.length) {
    const p = make('p', 'sh-note', tn(sliders.length, '{n} slider page saved too. Open it in a browser from the folder.', '{n} slider pages saved too. Open them in a browser from the folder.'));
    box.append(p);
  }
  // The pictures, by page.
  const byPage = new Map();
  for (const s of shots) {
    const key = s.page;
    if (!byPage.has(key)) byPage.set(key, []);
    byPage.get(key).push(s);
  }
  const g2 = make('div', 'sh-pages');
  for (const list of byPage.values()) {
    const first = list[0];
    const input = first.input;
    const sec = make('section', 'sh-page');
    const name = first.title || (/^https?:/i.test(input) ? hostOf(first.finalUrl || input) : leaf(input));
    sec.append(make('h3', '', name));
    const addr = first.finalUrl || input;
    sec.append(make('p', 'sh-addr mono', /^https?:/i.test(addr) ? addr : t('on this computer')));
    const shotTile = (s) => tile('shot', s.file, shotLabel(s), t('{width} by {height} pixels, {size}', { width: Kit.num(s.pxWidth), height: Kit.num(s.pxHeight), size: sizeText(s.bytes) }), shotNotes(s), () => selectItem(s.file, s));
    if (browsersIn(shots).length > 1) {
      // Several browsers: under each page, one group for each size, and in it the browsers one after another.
      const bySize = new Map();
      for (const s of list) {
        const k = `${s.size}|${s.full ? 'full' : 'top'}`;
        if (!bySize.has(k)) bySize.set(k, []);
        bySize.get(k).push(s);
      }
      const order = BROWSER_CHIPS.map(([id]) => id);
      for (const group of bySize.values()) {
        const part = make('div', 'sh-size-group');
        part.dataset.size = group[0].size;
        part.append(make('h4', '', group[0].full ? t('{size}, whole page', { size: sizeWords(group[0]) }) : sizeWords(group[0])));
        const gg = grid();
        const sorted = group.map((s, i) => [s, i]).sort((a, b) => order.indexOf(a[0].browser || 'chromium') - order.indexOf(b[0].browser || 'chromium') || a[1] - b[1]);
        for (const [s] of sorted) gg.append(shotTile(s));
        part.append(gg);
        sec.append(part);
      }
    } else {
      const g = grid();
      for (const s of list) g.append(shotTile(s));
      sec.append(g);
    }
    g2.append(sec);
  }
  if (shots.length) {
    const wrap = make('section', 'sh-section');
    wrap.append(make('h3', '', t('The pictures')), g2);
    box.append(wrap);
  }
  if (sheets.length) {
    const g = grid();
    sheets.forEach((c, i) => g.append(tile('sheet', c.file, sheets.length > 1 ? t('Contact sheet {n}', { n: i + 1 }) : t('Contact sheet'), tn(c.of ? c.of.length : 0, '{n} picture on one', '{n} pictures on one'), [], () => selectItem(c.file, c))));
    section(t('Contact sheet'), g);
  }

  // Taking them again to compare with makes no sense on a run that already compares two lists.
  el('again-compare').hidden = !shots.length || (shots.some((s) => s.pair) && !view.again);
  // The first picture is the one shown large: the side by side of a pair, else the first shot.
  const first = compares[0] || shots[0] || sheets[0];
  el('stage').hidden = !first;
  if (first) selectItem(first.file, first);
}

/* --- the one big picture on the right, the rest as thumbnails -------------------------------- */

let stageFile = null;
let stageItem = null;
let stageSliding = false;

function selectItem(file, item) {
  stageFile = file;
  stageItem = item;
  stageSliding = false;
  for (const f of el('shots').querySelectorAll('.sh-shot')) f.setAttribute('aria-current', String(f.dataset.file === leaf(file)));
  el('stage').hidden = false;
  el('stage-name').textContent = leaf(file);
  el('stage-size').textContent = item && item.size ? shotLabel(item) : '';
  drawStage();
}

/*
 * The picture sits in a box that scrolls. Its shown width is the picture's own width times stageZoom
 * (1 is its real pixels). Until a person zooms, stageFit is true and the zoom is "fit width": as wide
 * as the box, but never bigger than the picture is, so a narrow phone picture is not blown up.
 */
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 8;
const ZOOM_STEP = 1.25;
let stageZoom = 1;
let stageFit = true;

function stageImg() { return el('stage-pic').querySelector('img.sh-big-img'); }

// A phone or tablet picture sits in a drawn device; the frame takes some of the box's width.
function frameExtra(img) {
  const f = img.parentElement;
  if (!f || !f.classList.contains('sh-device')) return 0;
  const c = getComputedStyle(f);
  return parseFloat(c.paddingLeft) + parseFloat(c.paddingRight) + parseFloat(c.borderLeftWidth) + parseFloat(c.borderRightWidth) + 16;
}

/*
 * Fit width is as wide as the box allows but never above the picture's own pixels. A phone or tablet
 * picture in its frame is also never above the size the device shows the page at (its width in CSS
 * pixels), so it looks like the device and not like a blown-up strip.
 */
function fitZoom(img, box) {
  if (!img || !img.naturalWidth) return 1;
  let cap = 1;
  if (img.parentElement.classList.contains('sh-device') && Number(img.dataset.cssWidth) > 0) cap = Math.min(1, Number(img.dataset.cssWidth) / img.naturalWidth);
  return Math.min(cap, (box.clientWidth - frameExtra(img)) / img.naturalWidth);
}

// Zoom keeping the spot under the anchor (a point in the box, default its middle) where it is.
function applyZoom(zoom, anchor) {
  const box = el('stage-pic');
  const img = stageImg();
  if (!img || !img.naturalWidth) return;
  const br = box.getBoundingClientRect();
  const px = br.left + (anchor ? anchor.x : box.clientWidth / 2);
  const py = br.top + (anchor ? anchor.y : box.clientHeight / 2);
  const o = img.getBoundingClientRect();
  const fx = o.width ? (px - o.left) / o.width : 0;
  const fy = o.height ? (py - o.top) / o.height : 0;
  stageZoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom));
  img.style.width = `${img.naturalWidth * stageZoom}px`;
  const n = img.getBoundingClientRect();
  box.scrollLeft += n.left + fx * n.width - px;
  box.scrollTop += n.top + fy * n.height - py;
  showZoom();
}

function showZoom() {
  const box = el('stage-pic');
  el('stage-zoom-pct').textContent = `${Math.round(stageZoom * 100)}%`;
  el('stage-zoom-out').disabled = stageZoom <= ZOOM_MIN + 1e-9;
  el('stage-zoom-in').disabled = stageZoom >= ZOOM_MAX - 1e-9;
  const img = stageImg();
  const more = !!img && (box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1);
  box.classList.toggle('sh-can-drag', more);
}

function fitWidth() {
  stageFit = true;
  const box = el('stage-pic');
  const img = stageImg();
  if (!img || !img.naturalWidth) return;
  box.scrollLeft = 0;
  applyZoom(fitZoom(img, box));
  stageFit = true;
}

function zoomBy(factor, anchor) {
  stageFit = false;
  applyZoom(stageZoom * factor, anchor);
}

function drawStage() {
  const body = el('stage-pic');
  body.replaceChildren();
  body.scrollTop = 0;
  body.scrollLeft = 0;
  body.classList.remove('sh-can-drag', 'sh-grabbing');
  const pair = pairFor(stageItem);
  const slider = el('stage-slider');
  slider.hidden = !pair;
  slider.textContent = stageSliding ? t('Side by side') : t('Slide between');
  el('stage-zoom').hidden = stageSliding && !!pair;
  if (stageSliding && pair) { body.append(sliderView(pair)); return; }
  const img = make('img', 'sh-big-img');
  img.alt = leaf(stageFile);
  img.title = t('Look at it full size');
  img.draggable = false;
  // A phone or tablet picture is shown in a simple device outline, drawn in CSS; desktop and wide are not.
  const device = stageItem && !stageItem.kind && (stageItem.size === 'phone' || stageItem.size === 'tablet') ? stageItem.size : '';
  if (device) img.dataset.cssWidth = String(stageItem.width);
  img.addEventListener('dblclick', () => openBig(stageFile, stageItem));
  stageFit = true;
  img.addEventListener('load', () => { if (img === stageImg()) fitWidth(); });
  img.src = api.fileUrl(stageFile);
  if (device) {
    const frame = make('div', `sh-device sh-device-${device}`);
    frame.dataset.device = device;
    frame.append(img);
    body.append(frame);
  } else body.append(img);
  el('stage-zoom-pct').textContent = '';
}

el('stage-zoom-in').addEventListener('click', () => zoomBy(ZOOM_STEP));
el('stage-zoom-out').addEventListener('click', () => zoomBy(1 / ZOOM_STEP));
el('stage-fit').addEventListener('click', fitWidth);

// Ctrl or Cmd with the wheel, and a trackpad pinch (which arrives as the same with Ctrl held), zoom about the pointer.
el('stage-pic').addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey) || !stageImg()) return;
  e.preventDefault();
  const r = el('stage-pic').getBoundingClientRect();
  const scale = e.deltaMode === 1 ? 16 : 1;
  zoomBy(Math.exp(-Math.max(-300, Math.min(300, e.deltaY * scale)) * 0.0035), { x: e.clientX - r.left, y: e.clientY - r.top });
}, { passive: false });

// Press and drag moves a picture that is bigger than the box.
let dragging = null;
el('stage-pic').addEventListener('pointerdown', (e) => {
  const box = el('stage-pic');
  if (e.button !== 0 || !box.classList.contains('sh-can-drag')) return;
  // Not on the scroll bars themselves.
  if (e.target === box && (e.offsetX >= box.clientWidth || e.offsetY >= box.clientHeight)) return;
  dragging = { id: e.pointerId, x: e.clientX, y: e.clientY, l: box.scrollLeft, t: box.scrollTop };
  box.classList.add('sh-grabbing');
  try { box.setPointerCapture(e.pointerId); } catch { /* a pointer the browser has no hold of */ }
  e.preventDefault();
  box.focus({ preventScroll: true });
});
el('stage-pic').addEventListener('pointermove', (e) => {
  if (!dragging || e.pointerId !== dragging.id) return;
  const box = el('stage-pic');
  box.scrollLeft = dragging.l - (e.clientX - dragging.x);
  box.scrollTop = dragging.t - (e.clientY - dragging.y);
});
function endDrag(e) {
  if (!dragging || e.pointerId !== dragging.id) return;
  dragging = null;
  el('stage-pic').classList.remove('sh-grabbing');
}
el('stage-pic').addEventListener('pointerup', endDrag);
el('stage-pic').addEventListener('pointercancel', endDrag);

// Keys, with the box focused: the arrows scroll (the browser does that for a focused box), + and - zoom, 0 fits.
el('stage-pic').addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !stageImg()) return;
  if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(ZOOM_STEP); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(1 / ZOOM_STEP); }
  else if (e.key === '0') { e.preventDefault(); fitWidth(); }
});

// A wider or narrower window changes what "fit width" is.
if (typeof ResizeObserver === 'function') {
  let lastBoxWidth = 0;
  new ResizeObserver(() => {
    const w = el('stage-pic').clientWidth;
    if (w === lastBoxWidth) return;
    lastBoxWidth = w;
    requestAnimationFrame(() => { if (stageFit && stageImg()) fitWidth(); else if (stageImg()) showZoom(); });
  }).observe(el('stage-pic'));
}

el('stage-open').addEventListener('click', () => { if (stageFile) openBig(stageFile, stageItem); });
el('stage-show').addEventListener('click', () => { if (stageFile) api.revealFile(stageFile); });
el('stage-slider').addEventListener('click', () => { stageSliding = !stageSliding; drawStage(); });

/* --- a picture at full size, and sliding between a pair ---------------------------------------- */

const big = el('big');
let bigFile = null;
el('big-close').addEventListener('click', () => big.close());
el('big-show').addEventListener('click', () => { if (bigFile) api.revealFile(bigFile); });
big.addEventListener('click', (e) => { if (e.target === big) big.close(); });

function pairFor(composite) {
  if (!composite || composite.kind !== 'compare' || !composite.of || composite.of.length !== 2) return null;
  return composite.of;
}

function openBig(file, item) {
  bigFile = file;
  el('big-name').textContent = leaf(file);
  const body = el('big-body');
  body.replaceChildren();
  const img = make('img', 'sh-big-img');
  img.src = api.fileUrl(file);
  img.alt = leaf(file);
  body.append(img);
  const slider = el('big-slider');
  const pair = pairFor(item);
  slider.hidden = !pair;
  slider.textContent = t('Slide between');
  let sliding = false;
  slider.onclick = () => {
    sliding = !sliding;
    body.replaceChildren(sliding ? sliderView(pair) : img);
    slider.textContent = sliding ? t('Side by side') : t('Slide between');
  };
  if (!big.open) big.showModal();
}

function sliderView(pair) {
  const wrap = make('div', 'sh-slider');
  const stage = make('div', 'sh-slider-stage');
  const under = make('img', 'sh-slider-under');
  under.src = api.fileUrl(pair[1]);
  under.alt = t('After');
  const over = make('img', 'sh-slider-over');
  over.src = api.fileUrl(pair[0]);
  over.alt = t('Before');
  stage.append(under, over);
  const range = make('input', 'sh-slider-range');
  range.type = 'range';
  range.min = '0'; range.max = '100'; range.value = '50';
  range.setAttribute('aria-label', t('Slide between before and after'));
  const set = () => over.style.setProperty('--cut', `${100 - Number(range.value)}%`);
  range.addEventListener('input', set);
  set();
  const ends = make('div', 'sh-slider-ends');
  ends.append(make('span', '', t('Before')), make('span', '', t('After')));
  // The control first, so it stays in reach above a tall picture.
  wrap.append(ends, range, stage);
  return wrap;
}

setView('setup');

/* --- across a language switch -------------------------------------------- */

/*
 * The choices in tabs: a panel that scrolls hides whatever is under the fold, and a tab at
 * least shows there is more. One panel shows at a time and the main button stays in view under
 * them whichever is open. The open tab is carried across a language switch (keepForSwitch).
 */
const SIDE_TABS = [['sizes', t('Sizes')], ['look', t('Look')], ['part', t('Part')], ['compare', t('Compare')], ['page', t('Page')], ['save', t('Save')]];
let sideTab = 'sizes';
const sideTabs = Kit.tabs(el('side-tabs'), SIDE_TABS, {
  value: sideTab,
  onChange: (v) => { sideTab = v; },
  panels: { sizes: el('panel-sizes'), look: el('panel-look'), part: el('panel-part'), compare: el('panel-compare'), page: el('panel-page'), save: el('panel-save') },
});
function showTab(name) {
  sideTab = SIDE_TABS.some(([v]) => v === name) ? name : 'sizes';
  sideTabs.set(sideTab);
}

/*
 * Picking another language reloads the window, which would drop what is on
 * screen. Told just before, this keeps what was typed, the files picked or
 * dropped, the other versions to compare with and a finished run, once, for
 * the page that loads next to put back. The pages come back through the same
 * resolve a pick or a drop uses, so main still checks every file was one the
 * person chose; the finished run is only drawn, and main still holds what
 * "Take them again" needs.
 */
function keepForSwitch() {
  api.keepTyped({ text: lines.value, compare: el('compare-text').value });
  settings.set('carry', {
    tab: sideTab,
    pages: targets.length > 0,
    part: partCss.value,
    waitFor: waitCss.value,
    files: pickedFiles,
    compare: compareOn.checked ? { files: compareFiles } : null,
    view: app.dataset.view === 'results' ? view : null,
  });
}

async function restore() {
  const carry = settings.get('carry');
  settings.set('carry', {});
  if (carry && typeof carry.tab === 'string') showTab(carry.tab);
  const typed = await api.takeTyped();
  if (!carry || !typed) return;
  const strings = (list) => (Array.isArray(list) ? list.filter((f) => typeof f === 'string') : []);
  lines.value = typed.text;
  if (typeof carry.part === 'string') partCss.value = carry.part.slice(0, 1000);
  if (typeof carry.waitFor === 'string') waitCss.value = carry.waitFor.slice(0, 1000);
  drawCount();
  if (!carry.pages) return;
  try {
    if (!await resolveInto('main', { text: typed.text, files: strings(carry.files) })) return;
    if (carry.compare) {
      compareOn.checked = true;
      el('compare-box').hidden = false;
      el('compare-text').value = typed.compare;
      compareFiles = strings(carry.compare.files);
      await resolveInto('compare', { text: typed.compare, files: compareFiles });
    }
    if (carry.view && Array.isArray(carry.view.shots)) {
      view = carry.view;
      showResults();
    }
  } catch (err) { /* nothing to put back; the start screen is there */ }
}
restore();

// Last, so everything it uses is defined before a flow's page arrives.
// Opened by a flow for one step: pages handed in take the dropped-file path, and a flow that
// carries a web address loads it as a typed one. A bar says where this is, and Done and Skip
// answer (the kit's turn part). Outside a flow it does nothing.
let turnAddress = '';
const takeTurn = (info) => {
  turnAddress = info && info.address ? info.address : '';
  // The kit hands over files only; an address with none is loaded here.
  if (turnAddress && !(info.files && info.files.length)) resolveInto('main', { text: turnAddress, files: [] });
  return info;
};
const belt = Kit.turn({
  bridge: {
    current: () => Promise.resolve((api.turn ? api.turn.current() : null)).then(takeTurn),
    answer: (a) => (api.turn ? api.turn.answer(a) : { ok: false }),
    onTurn: (cb) => (api.turn ? api.turn.onTurn((info) => cb(takeTurn(info))) : () => {}),
  },
  onFiles: (paths) => resolveInto('main', { text: turnAddress, files: paths }),
});
