'use strict';

/*
 * Just Shots, the engine (CONTRACT.md sections 3 to 6). It plans, asks a
 * shooter for each picture, and writes the files. It never loads a page
 * itself and never touches the network: the shooter does that, in
 * shoot-electron.cjs. The window and the command line call the same functions;
 * only the shooter they hand in differs.
 */

const fs = require('node:fs');
const path = require('node:path');

const plan = require('./plan.js');
const { readPngSize } = require('./png.cjs');
const { hideSecrets } = require('./kit/secrets.cjs');

const MAX_TARGETS = 500;
const SHEET_SIZE = 24;
const MAX_DRAW = 16000;

// What this file says to a person goes through plan's words (plan.useWords):
// English for the command line, the window's language once main hands its
// words over.
const say = () => plan.words();

function fail(code, message, extra = {}) {
  return Object.assign(new Error(message), { code }, extra);
}

const ADDRESS = /\b(?:https?|wss?):\/\/[^\s"'<>]+/gi;

// What is about to be shown: an address, or a sentence with addresses in it. A file's name stays as it is.
function hidden(value) {
  const text = String(value);
  // An address whose only spaces are in its password is still one address.
  if (/^[a-z][a-z0-9+.-]*:\/\/[^\s/?#:@]+:[^/?#]*\s[^/?#]*@[^\s@]+$/i.test(text)) return hideSecrets(text);
  return /\s/.test(text) || fs.existsSync(text) ? text.replace(ADDRESS, (a) => hideSecrets(a)) : hideSecrets(text);
}

// The keys that hold a file's name or the person's own selectors; every other text is shown with secrets in addresses as ***.
const AS_WRITTEN = new Set(['path', 'folder', 'file', 'of', 'hide', 'steps']);
// The same for a whole report: what the command line prints and what the window is handed.
function shown(value) {
  if (typeof value === 'string') return hidden(value);
  if (Array.isArray(value)) return value.map(shown);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, AS_WRITTEN.has(k) ? v : shown(v)]));
  return value;
}

function control() {
  const hooks = new Set();
  const ctl = {
    cancelled: false,
    cancel() { if (ctl.cancelled) return; ctl.cancelled = true; for (const h of [...hooks]) h(); },
    on(fn) { hooks.add(fn); },
    off(fn) { hooks.delete(fn); },
  };
  return ctl;
}

function stopped() { return fail('cancelled', say().t('Stopped.'), { cancelled: true }); }

/* --- inputs ------------------------------------------------------------ */

const HTML = /\.(x?html?)$/i;
const SVG = /\.svg$/i;

// An SVG file with its own size, read from the top of the file.
function svgTarget(text, file) {
  let head = '';
  try {
    const fd = fs.openSync(file, 'r');
    try { const b = Buffer.alloc(64 * 1024); head = b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); }
  } catch (e) { /* the shot says what is wrong with it */ }
  return { kind: 'file', input: text, url: null, file, svg: true, svgSize: plan.svgSize(head) };
}

function resolveOne(text, base, errors, source) {
  let kind = plan.classifyInput(text);
  // A name with a dot in it (notes.bin) looks like a web address; if it is a file that is here, it is a file.
  if (kind === 'bare' && source === 'argument') { try { if (fs.existsSync(path.resolve(base, text))) kind = 'path'; } catch (e) { /* not a file */ } }
  if (kind === 'other-scheme') { errors.push({ input: text, code: 'usage', message: say().t('Only http and https addresses and local HTML files can be shot, not {scheme}.', { scheme: plan.shownText(text.split(':')[0]) }) }); return null; }
  if (kind === 'url' || kind === 'bare') {
    const url = plan.normaliseUrl(text);
    if (!url) { errors.push({ input: text, code: 'usage', message: say().t('{input} is not an address I can read.', { input: plan.shownText(text) }) }); return null; }
    if (/^https?:\/\/[^/]*@/i.test(url) || new URL(url).username) { errors.push({ input: text, code: 'blocked', message: say().t('An address with a name and password in it is not loaded.') }); return null; }
    return { kind: 'url', input: text, url, file: null };
  }
  let p = text;
  if (/^file:\/\//i.test(p)) p = plan.fileUrlToPath(p) || p;
  const file = path.resolve(base, p);
  let st;
  try { st = fs.statSync(file); } catch (e) { errors.push({ input: text, code: 'missing', message: say().t('There is nothing at {file}.', { file: plan.shownText(hidden(text) !== text ? hidden(text) : file) }) }); return null; }
  // A site folder is its index page, as it is when dropped on the window.
  const index = st.isDirectory() && ['index.html', 'index.htm'].map((n) => path.join(file, n)).find((f) => fs.existsSync(f));
  if (index) return { kind: 'file', input: text, url: null, file: index };
  if (st.isDirectory()) { errors.push({ input: text, code: 'usage', message: say().t('{input} is a folder. Name a page in it, or a list of pages.', { input: plan.shownText(text) }) }); return null; }
  if (HTML.test(file)) return { kind: 'file', input: text, url: null, file };
  if (SVG.test(file)) return svgTarget(text, file);
  if (source === 'list') { errors.push({ input: text, code: 'usage', message: say().t('{input} is not a web page or an HTML file.', { input: plan.shownText(text) }) }); return null; }
  return { kind: 'list', input: text, file };
}

function readList(file, errors) {
  let text;
  try {
    const st = fs.statSync(file);
    if (st.size > 1024 * 1024) { errors.push({ input: file, code: 'unreadable', message: say().t('That list is too big to be a list of pages.') }); return []; }
    text = fs.readFileSync(file, 'utf8');
  } catch (e) { errors.push({ input: file, code: 'unreadable', message: say().t('That list could not be read.') }); return []; }
  if (text.includes('\u0000')) { errors.push({ input: file, code: 'usage', message: say().t('{name} is not a web page.', { name: plan.shownText(path.basename(file)) }) }); return []; }
  // A list has addresses or HTML files in it. Text with neither is some other file, not a list.
  const lines = plan.parseListLines(text);
  if (lines.length && !lines.some((l) => { const k = plan.classifyInput(l.text); return k === 'url' || k === 'bare' || k === 'other-scheme' || HTML.test(l.text.split(/[?#]/)[0]) || SVG.test(l.text) || (k === 'path' && /^file:/i.test(l.text)); })) {
    errors.push({ input: file, code: 'usage', message: say().t('{name} is not a web page.', { name: plan.shownText(path.basename(file)) }) }); return [];
  }
  return parseList(text, { base: path.dirname(file), errors });
}

function parseList(text, { base = process.cwd(), errors = [] } = {}) {
  const out = [];
  for (const { text: line } of plan.parseListLines(text)) {
    const t = resolveOne(line, base, errors, 'list');
    if (t) out.push({ ...t, from: 'list' });
  }
  return out;
}

function nameTargets(targets) {
  const used = new Map();
  return targets.map((t) => {
    const name = plan.nameFor(t);
    const n = (used.get(name) || 0) + 1;
    used.set(name, n);
    return { ...t, name: n === 1 ? name : `${name}-${n}` };
  });
}

function resolveInputs(inputs, { cwd = process.cwd(), stdin = '' } = {}) {
  const errors = [];
  let targets = [];
  for (const input of inputs) {
    if (input === '-') { targets.push(...parseList(stdin, { base: cwd, errors })); continue; }
    const t = resolveOne(String(input), cwd, errors, 'argument');
    if (!t) continue;
    if (t.kind === 'list') targets.push(...readList(t.file, errors).map((x) => ({ ...x, from: path.basename(t.file) })));
    else targets.push({ ...t, from: 'argument' });
  }
  if (targets.length > MAX_TARGETS) {
    errors.push({ input: null, code: 'usage', message: say().t('That is {n} pages; the most in one run is {max}.', { n: targets.length, max: MAX_TARGETS }) });
    targets = targets.slice(0, MAX_TARGETS);
  }
  return { targets: nameTargets(targets), errors };
}

/* --- files ------------------------------------------------------------- */

/**
 * Write bytes into the folder without ever replacing a file: the name is
 * taken, so the new one becomes "name 2.png". Written as a part file and
 * linked into place, so a stop never leaves half a picture under a real name.
 */
function writeNew(folder, file, data) {
  const ext = path.extname(file);
  const stem = file.slice(0, file.length - ext.length);
  const part = path.join(folder, `.${stem}.${process.pid}.${Date.now()}.part`);
  fs.writeFileSync(part, data);
  try {
    for (let n = 1; n < 10000; n++) {
      const name = n === 1 ? file : `${stem} ${n}${ext}`;
      const final = path.join(folder, name);
      try {
        fs.linkSync(part, final);
        return name;
      } catch (e) {
        if (e.code === 'EEXIST') continue;
        try { fs.copyFileSync(part, final, fs.constants.COPYFILE_EXCL); return name; } catch (e2) {
          if (e2.code === 'EEXIST') continue;
          throw e2;
        }
      }
    }
    throw fail('export-failed', say().t('Too many files with that name.'));
  } finally {
    fs.rmSync(part, { force: true });
  }
}

// Makes the folder. `made` is the outermost folder that was not there before, or null when all were.
function ensureFolder(folder) {
  let made = null;
  try {
    if (fs.existsSync(folder) && !fs.statSync(folder).isDirectory()) throw fail('usage', say().t('{folder} is a file, not a folder. Choose a folder to put the pictures in.', { folder: plan.shownText(folder) }));
    made = fs.mkdirSync(folder, { recursive: true }) || null;
  } catch (e) {
    if (e.code === 'usage') throw e;
    throw fail('export-failed', say().t('The folder {folder} could not be made ({why}).', { folder: plan.shownText(folder), why: e.code || e.message }));
  }
  return { abs: fs.realpathSync(folder), made };
}

// Takes away the folders this run made that nothing was put in, from the innermost out.
function removeEmpty(folder, made) {
  if (!made) return;
  const outer = path.resolve(made);
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    try { fs.rmdirSync(at); } catch (e) { return; } // something is in it
    if (at === outer || at === path.dirname(at)) return;
  }
}

/* --- composites -------------------------------------------------------- */

const uri = (png) => `data:image/png;base64,${Buffer.from(png).toString('base64')}`;

async function composeCompare({ before, after, labels = ['Before', 'After'], notes = [], scheme = 'light', mode = 'side', title }, { shooter } = {}) {
  const b = readPngSize(before); const a = readPngSize(after);
  if (!b || !a) throw fail('usage', say().t('Both pictures must be PNG files.'));
  if (mode === 'slider') {
    return { html: plan.sliderHtml({ before: { uri: uri(before), width: b.width, height: b.height }, after: { uri: uri(after), width: a.width, height: a.height }, labels, scheme, title: title || `${labels[0]} and ${labels[1]}` }) };
  }
  if (!shooter) throw fail('no-electron', say().t('There is nothing to draw with.'));
  // Drawn at picture size, scaled down only when the two together would pass what can be drawn.
  const total = b.width + a.width + 24;
  const tallest = Math.max(b.height, a.height) + 36;
  const k = Math.min(1, MAX_DRAW / total, MAX_DRAW / tallest);
  const dims = (s) => ({ width: Math.max(1, Math.round(s.width * k)), height: Math.max(1, Math.round(s.height * k)) });
  const { svg, width, height } = plan.compareSvg({ before: { uri: 'asset:before', ...dims(b) }, after: { uri: 'asset:after', ...dims(a) }, labels, notes, scheme, gap: Math.round(24 * k) || 1 });
  const png = await shooter.draw({ svg, width, height, assets: { before, after } });
  return { png, width, height };
}

async function contactSheet(shots, { shooter, columns = 4, title = '', scheme = 'light' } = {}) {
  if (!shooter) throw fail('no-electron', say().t('There is nothing to draw with.'));
  const sheets = [];
  for (let i = 0; i < shots.length; i += SHEET_SIZE) {
    const chunk = shots.slice(i, i + SHEET_SIZE);
    const assets = {};
    const cells = chunk.map((s, j) => {
      const size = readPngSize(Buffer.isBuffer(s.png) ? s.png : fs.readFileSync(s.file)) || { width: 320, height: 400 };
      assets[`c${j}`] = Buffer.isBuffer(s.png) ? s.png : s.file;
      return { uri: `asset:c${j}`, width: size.width, height: size.height, label: s.label };
    });
    const sheetTitle = title ? (shots.length > SHEET_SIZE ? `${title} (${Math.floor(i / SHEET_SIZE) + 1} of ${Math.ceil(shots.length / SHEET_SIZE)})` : title) : '';
    const { svg, width, height } = plan.contactSheetSvg(cells, { columns: Math.min(columns, chunk.length), title: sheetTitle, scheme });
    const png = await shooter.draw({ svg, width, height, assets });
    sheets.push({ png, width, height, count: chunk.length });
  }
  return { sheets };
}

/* --- the run ----------------------------------------------------------- */

// Where the shooters come from: a module with create(browser, opts). The command line may name another
// through options.shooters (a stand-in for tests); the real one is shooters.cjs.
function shooterModule(options) {
  return options.shooters || require('./shooters.cjs');
}

function findShooter() {
  const proc = require('./shooter-proc.cjs');
  return proc.findElectron() ? { create: (opts) => proc.create(opts) } : null;
}

// The localStorage keys for one theme: the keys for every shot, then the ones for that theme on top.
// null when there are none, so a run with no state set is a run as before.
function storageFor(options, scheme) {
  const all = options.storage || null;
  const own = (options.storageBy && options.storageBy[scheme]) || null;
  if (!all && !own) return null;
  return { ...(all || {}), ...(own || {}) };
}

// The theme a page shows is only worth asking when something the person supplied can set it:
// a storage or session file. Otherwise the theme asked for is the theme.
function canSetOwnTheme(options) {
  return !!(options.storage || options.session || (options.storageBy && (options.storageBy.light || options.storageBy.dark)));
}

// The origin a page was named at, for keeping saved state to it. A local file is "file:".
function originOf(target) {
  try { if (target.url) return new URL(target.url).origin; } catch (e) { /* fall through */ }
  return 'file:';
}

// Which page a side of a compare is: an address without its scheme, or the file's own name.
function pageNote(target) {
  if (!target) return '';
  if (target.kind === 'file') return path.basename(target.file || target.input || '');
  return hidden(target.url || target.input || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

function sameAddress(a, b) {
  const norm = (x) => String(x || '').replace(/#.*$/, '').replace(/\/+$/, '');
  return norm(a) === norm(b);
}

async function run(targets, options = {}) {
  const t0 = Date.now();
  const { ctl = null, onProgress = null } = options;
  const sizes = plan.parseSizes(options.sizes && options.sizes.length ? options.sizes : ['desktop']);
  const folder = path.resolve(options.folder || path.join(process.cwd(), 'shots'));
  const compare = options.compare || null;
  // Where on the page is one choice (plan.checkWhere); a scroll is checked before anything is loaded.
  const scroll = options.scroll === undefined || options.scroll === null ? null : plan.parseScroll(options.scroll);
  plan.checkWhere({ full: options.full, selector: options.selector, scroll });
  const hide = plan.parseHide(options.hide);
  const beforeSteps = options.steps || [];
  const login = options.login || null;
  if (options.phoneFrame && options.selector) throw fail('usage', say().t('--phone-frame and --selector do not go together: the picture of one part has no screen round it.'));
  const secrets = login ? login.fields.map((f) => f.value) : [];
  const planned = plan.planShots(targets, { ...options, sizes, compare });
  const result = {
    schema: 'justshots.run/1', folder, shots: [], composites: [], failed: [], skipped: [], warnings: [], startedAt: new Date(t0).toISOString(), tookMs: 0,
  };
  if (options.dryRun) {
    result.plan = planned;
    return result;
  }
  if (ctl && ctl.cancelled) throw stopped();
  if (!planned.shots.length) throw fail('usage', say().t('There is nothing to shoot.'));

  // One shooter per browser, made when its first picture is due and all closed at the end. A shooter
  // handed in whole (options.shooter, the app's own) is Chromium's only, and is not the engine's to close:
  // a Firefox or WebKit picture must come from that browser, never from Chromium under its name.
  const made = new Map(); // browser -> shooter, or the error that made it fail
  const version = options.version || require('../package.json').version;
  const getShooter = (browser) => {
    if (options.shooter && browser === 'chromium') return options.shooter;
    if (!made.has(browser)) {
      try {
        made.set(browser, { shooter: shooterModule(options).create(browser, { version, say, onFetch: options.onFetch || null }) });
      } catch (err) { made.set(browser, { err }); }
    }
    const got = made.get(browser);
    if (got.err) throw got.err;
    return got.shooter;
  };
  const closeAll = async () => {
    for (const got of made.values()) {
      try { if (got.shooter) await got.shooter.close(); } catch (e) { /* closing is the last thing; nothing more to say */ }
    }
  };
  try {
    // The first browser is needed before anything is made: no browser at all makes no folder.
    getShooter(planned.shots[0].browser);
  } catch (err) {
    await closeAll();
    throw err;
  }
  let abs; let madeFrom;
  try { ({ abs, made: madeFrom } = ensureFolder(folder)); } catch (err) { await closeAll(); throw err; }
  result.folder = abs;

  const total = planned.shots.length + planned.compares.length * (options.slider ? 2 : 1) + (planned.sheet ? Math.ceil(planned.shots.length / SHEET_SIZE) : 0);
  let done = 0;
  const progress = (stage, name, index) => { if (onProgress) onProgress({ stage, fraction: Math.min(1, done / total), name, index, total: planned.shots.length }); };
  const check = () => { if (ctl && ctl.cancelled) throw stopped(); };

  const taken = new Map(); // planned file -> { shot, png }
  // The sheet and the side by side are drawn by a browser the run took pictures in (a handed-in Chromium
  // costs nothing, so it draws when there is one). A Firefox or WebKit run must not need Chromium.
  const drawer = () => getShooter(options.shooter ? 'chromium' : (result.shots.find((s) => s.browser === 'chromium') || result.shots[0]).browser);
  // A picture made from the others that cannot be drawn or written is said, and the run goes on:
  // the pictures already taken are the result.
  const notMade = (err, id, said, input) => {
    if (err.cancelled || (ctl && ctl.cancelled)) throw stopped();
    result.warnings.push({ id, message: said(plan.shownText(String(err.message).split('\n')[0])), ...(input ? { input } : {}) });
  };
  // The sites the run names with https: what was saved for one is not handed to its plain http address.
  const secureSites = new Set(planned.shots.map((p) => originOf(p.target)).filter((o) => o.startsWith('https:')));
  const { sameStateSite } = require('./shoot-electron.cjs');
  // In a session file, a cookie that names no host, and the plain storage, are the first page's.
  const firstSite = originOf((planned.shots.find((p) => p.target.url) || planned.shots[0] || { target: {} }).target);
  try {
    let index = 0;
    for (const p of planned.shots) {
      check();
      index++;
      progress('load', p.target.url || p.target.file, index);
      // Sign-in and saved state belong to the page the person named. The After side of a compare gets no
      // session, and gets the storage only when it is the same origin as the Before page.
      const stateOrigin = originOf(p.target);
      const beforeOf = p.pair === 'after' ? planned.compares.find((c) => c.after === p) : null;
      const stateHere = !beforeOf || originOf(beforeOf.before.target) === stateOrigin;
      const plain = secureSites.has(stateOrigin.replace(/^http:/, 'https:')) && stateOrigin.startsWith('http:');
      // A cookie the file marks as not secure is one a browser sends there anyway.
      let session = plain && options.session ? { ...options.session, cookies: (options.session.cookies || []).filter((c) => c.secure === false), storage: {} } : options.session || null;
      if (plain && (options.session || options.storage || options.storageBy)) result.warnings.push({ id: 'state-not-used', message: `What was saved for the https address was not handed to ${plan.shownText(p.input)}, its plain http address.`, input: p.input });
      if (session && !beforeOf && !sameStateSite(stateOrigin, firstSite) && !sameStateSite(firstSite, stateOrigin)) {
        const cookies = session.cookies || [];
        const named = cookies.filter((c) => c.domain);
        if (named.length < cookies.length || Object.keys(session.storage || {}).length) result.warnings.push({ id: 'state-not-used', message: `${plan.shownText(p.input)} is on another site than the first page, so it got only what the session file names a host for.`, input: p.input });
        session = { ...session, cookies: named, storage: {} };
      }
      if (beforeOf && ((login && !stateHere) || options.session || ((options.storage || options.storageBy) && !stateHere))) {
        result.warnings.push({ id: 'state-not-used', message: say().t('The session or saved state was not used for {input}, the page to compare with.', { input: plan.shownText(p.input) }), input: p.input });
      }
      const phoneFrame = !!options.phoneFrame && !p.target.svg && plan.framed(p.size);
      // Under a status bar the page has that much less of the screen, as on a real phone.
      const viewport = p.target.svg ? { ...p.size, mobile: false } : phoneFrame ? { ...p.size, height: p.size.height - plan.STATUS_BAR } : p.size;
      const signIn = login && stateHere ? login : null;
      const job = {
        hide, steps: beforeSteps, login: signIn, touch: !!options.touch, phoneFrame, svg: !!p.target.svg,
        id: `${index}`, target: { kind: p.target.kind, url: p.target.url, file: p.target.file }, size: viewport, scheme: p.scheme, full: p.full,
        waitMs: Math.round((options.waitMs || 15000)), delayMs: options.delayMs || 0, offline: !!options.offline, allowLocal: !!options.allowLocal, allow: options.allow || [], root: options.root || null,
        browser: p.browser, selector: options.selector || null, scroll: scroll || 0, waitFor: options.waitFor || null, storage: stateHere && !plain ? storageFor(options, p.scheme) : null, session: p.pair === 'after' ? null : session, stateOrigin, mark: p.target.svg ? null : (options.mark || null),
      };
      let shot;
      let redirected = false;
      try {
        shot = await getShooter(p.browser).shoot(job, { ctl });
        redirected = !!(p.target.url && shot.finalUrl && !sameAddress(shot.finalUrl, p.target.url));
        if (secrets.length) { const { png, ...said } = shot; shot = { ...plan.scrubSecrets(signIn ? plan.withoutQueries(said) : said, secrets), png }; }
        if (phoneFrame) {
          const frame = plan.phoneFrameSvg({ width: shot.pxWidth, height: shot.pxHeight, ratio: p.size.ratio, color: shot.topColor || undefined });
          // A whole page already at the height limit loses its last strip to the bar.
          const height = Math.min(MAX_DRAW, frame.height);
          const png = await getShooter(p.browser).draw({ svg: frame.svg, width: frame.width, height, assets: { page: shot.png } });
          shot = { ...shot, png, pxHeight: height, truncated: shot.truncated || height < frame.height };
        }
      } catch (err) {
        if (err.cancelled || (ctl && ctl.cancelled)) throw stopped();
        result.failed.push({ input: p.input, size: p.size.id, scheme: p.scheme, browser: p.browser, code: err.code || 'capture-failed', message: plan.scrubSecrets((signIn ? plan.pathsOnly : String)(plan.shownText(String(err.message).split('\n')[0])), secrets), ...(err.status ? { status: err.status } : {}) });
        done++;
        progress('capture', p.file, index);
        continue;
      }
      check();
      // A page that keeps its theme in storage may show another one than was asked for: the file is
      // named by what the page showed.
      const shownScheme = canSetOwnTheme(options) && shot.shown ? shot.shown : p.scheme;
      const fileName = shownScheme === p.scheme ? p.file : plan.shotName({ name: p.nameBase, size: p.size, scheme: shownScheme, full: p.full, browser: planned.browsers.length > 1 ? p.browser : undefined });
      progress('write', fileName, index);
      const written = writeNew(abs, fileName, shot.png);
      const entry = {
        file: written, name: p.target.name, input: p.input, finalUrl: shot.finalUrl, title: shot.title, status: shot.status,
        size: p.size.id, width: p.size.width, height: p.size.height, ratio: p.size.ratio, scheme: shownScheme, asked: p.scheme, full: p.full, browser: p.browser,
        pxWidth: shot.pxWidth, pxHeight: shot.pxHeight, bytes: shot.png.length,
        settled: shot.settled, truncated: !!shot.truncated, requests: { ...shot.requests, failed: (shot.requests && shot.requests.failed) || [] },
        pageErrors: shot.pageErrors || [], crop: shot.crop || null, scroll: scroll === null ? null : scroll, pair: p.pair,
        hide, steps: plan.describeSteps(beforeSteps), signedIn: !!signIn && !shot.unconfirmed, touch: !!(viewport.mobile || options.touch), reducedMotion: true, phoneFrame,
      };
      result.shots.push(entry);
      taken.set(p.file, { entry, png: shot.png });
      const warn = (id, message) => result.warnings.push({ id, message, input: p.input, file: written });
      if (shot.unconfirmed) warn('login-unconfirmed', `The sign-in form was still showing after signing in for ${plan.shownText(p.input)}, so it is not called signed in. The picture may be of the signed-out page.`);
      if (shot.settled.state === 'gave-up') warn('gave-up', say().t('It stopped waiting for {input} ({reason}) and took the shot anyway.', { input: plan.shownText(p.input), reason: shot.settled.reason }));
      if (shot.truncated) warn('truncated', say().t('The whole page of {input} is taller than can be shot, so it was cut at {height} pixels.', { input: plan.shownText(p.input), height: plan.LIMITS.fullHeight }));
      if (shot.requests.blocked.length) warn('blocked-requests', say().tn(shot.requests.blocked.length, '{n} request was not loaded for {input}: {reason}.', '{n} requests were not loaded for {input}: {reason}.', { input: plan.shownText(p.input), reason: shot.requests.blocked[0].reason }));
      if (entry.pageErrors.length) warn('page-errors', say().tn(entry.pageErrors.length, '{n} error came from the page {input}. The first: {message}', '{n} errors came from the page {input}. The first: {message}', { input: plan.shownText(p.input), message: entry.pageErrors[0].message }));
      if (entry.requests.failed.length) {
        const f0 = entry.requests.failed[0];
        warn('failed-requests', say().tn(entry.requests.failed.length, '{n} request made by {input} failed or answered an error. The first: {url} ({why}).', '{n} requests made by {input} failed or answered an error. The first: {url} ({why}).', { input: plan.shownText(p.input), url: f0.url, why: f0.status || f0.reason }));
      }
      if (shownScheme !== p.scheme) warn('theme-differs', say().t('{input} showed its {shown} theme although {asked} was asked for (the page keeps its own theme), so the file is named {shown}.', { input: plan.shownText(p.input), shown: shownScheme === 'dark' ? say().t('dark') : say().t('light'), asked: p.scheme === 'dark' ? say().t('dark') : say().t('light') }));
      if (scroll > 0 && shot.scrolledTo && !(shot.scrolledTo.max > 0)) warn('no-scroll', say().t('{input} does not scroll, so the picture is the first screen.', { input: plan.shownText(p.input) }));
      if (options.mark && p.target.svg) warn('mark-not-drawn', say().t('A label cannot be drawn on an SVG file, so the picture of {input} has none.', { input: plan.shownText(p.input) }));
      if (shot.markMissed) warn('mark-missed', say().t('Nothing visible on {input} matches the place for the label, so it was put in the corner.', { input: plan.shownText(p.input) }));
      if (shot.stateSkipped) warn('state-not-set', say().t('{input} went to another address, so the saved state and the session storage were not set there.', { input: plan.shownText(p.input) }));
      if (redirected) warn('redirected', say().t('{input} went on to {url}.', { input: plan.shownText(p.input), url: shot.finalUrl }));
      done++;
      progress('capture', p.file, index);
    }

    for (const pair of planned.compares) {
      check();
      const b = taken.get(pair.before.file); const a = taken.get(pair.after.file);
      if (!b || !a) {
        result.skipped.push({ input: pair.before.input, size: pair.before.size.id, scheme: pair.before.scheme, browser: pair.before.browser, reason: say().t('The other half of the pair could not be shot.') });
        done += options.slider ? 2 : 1;
        continue;
      }
      progress('compose', pair.compare, done);
      // The labels are the person's own, or Before and After (in the window's language). The note under
      // each says which page it is, so the left and the right cannot be taken the wrong way round.
      const custom = plan.pairLabels(options.labels);
      const labels = custom.custom ? custom.labels : [say().t('Before'), say().t('After')];
      const notes = [pageNote(pair.before.target), pageNote(pair.after.target)];
      const scheme = plan.setScheme([b.entry.scheme, a.entry.scheme]);
      try {
        const side = await composeCompare({ before: b.png, after: a.png, labels, notes, scheme }, { shooter: drawer() });
        check();
        const file = writeNew(abs, pair.compare, side.png);
        result.composites.push({ kind: 'compare', file, bytes: side.png.length, of: [b.entry.file, a.entry.file] });
      } catch (err) {
        notMade(err, 'compare-not-made', (why) => say().t('The side by side picture of {input} could not be made ({why}).', { input: plan.shownText(pair.before.input), why }), pair.before.input);
      }
      done++;
      if (pair.slider) {
        // The slider is a page written here: no browser draws it.
        try {
          const sl = await composeCompare({ before: b.png, after: a.png, labels, scheme, mode: 'slider', title: `${b.entry.name} ${b.entry.size} ${b.entry.scheme}` });
          const f2 = writeNew(abs, pair.slider, Buffer.from(sl.html));
          result.composites.push({ kind: 'slider', file: f2, bytes: Buffer.byteLength(sl.html), of: [b.entry.file, a.entry.file] });
        } catch (err) {
          notMade(err, 'compare-not-made', (why) => say().t('The slider of {input} could not be made ({why}).', { input: plan.shownText(pair.before.input), why }), pair.before.input);
        }
        done++;
      }
    }

    if (planned.sheet && result.shots.length > 1) {
      check();
      progress('compose', 'contact-sheet', done);
      const cells = result.shots.map((s) => ({ file: path.join(abs, s.file), label: `${s.name} ${s.size} ${s.scheme}${s.full ? ' full' : ''}${planned.browsers.length > 1 ? ` ${(plan.BROWSERS.find((b) => b.id === s.browser) || { label: s.browser }).label}` : ''}` }));
      try {
        const { sheets } = await contactSheet(cells, { shooter: drawer(), columns: options.columns || 4, title: 'Just Shots', scheme: plan.setScheme(result.shots.map((s) => s.scheme)) });
        for (let i = 0; i < sheets.length; i++) {
          check();
          const want = sheets.length === 1 ? 'contact-sheet.png' : `contact-sheet-${i + 1}.png`;
          const file = writeNew(abs, want, sheets[i].png);
          result.composites.push({ kind: 'sheet', file, bytes: sheets[i].png.length, of: cells.slice(i * SHEET_SIZE, (i + 1) * SHEET_SIZE).map((c) => path.basename(c.file)) });
          done++;
        }
      } catch (err) {
        notMade(err, 'sheet-not-made', (why) => say().t('The contact sheet could not be made ({why}).', { why }));
      }
    }
  } catch (err) {
    if (err.cancelled) err.result = result; // what was saved before the stop is still to be told
    throw err;
  } finally {
    await closeAll();
    // A run that failed leaves no empty folder behind; one that was stopped keeps what it had made.
    if (!(ctl && ctl.cancelled)) removeEmpty(folder, madeFrom);
  }
  progress('write', '', planned.shots.length);
  result.tookMs = Date.now() - t0;
  return result;
}

function planShots(targets, options = {}) {
  const sizes = plan.parseSizes(options.sizes && options.sizes.length ? options.sizes : ['desktop']);
  return plan.planShots(targets, { ...options, sizes });
}

module.exports = {
  control, resolveInputs, parseList, planShots, run, composeCompare, contactSheet, readPngSize,
  presets: () => plan.SIZES.map((s) => ({ ...s })), findShooter, writeNew, hidden, shown,
  MAX_TARGETS, SHEET_SIZE,
};
