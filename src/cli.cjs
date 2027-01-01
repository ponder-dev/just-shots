#!/usr/bin/env node
'use strict';

/*
 * Just Shots on the command line (CONTRACT.md section 7). A wrapper: the
 * decisions are in plan.js, the work in engine.cjs, the browser in
 * shoot-electron.cjs. With --json stdout is JSON lines and nothing else.
 */

const fs = require('node:fs');
const path = require('node:path');

const plan = require('./plan.js');
const switches = require('./switches.js');
const engine = require('./engine.cjs');

const VERSION = require('../package.json').version;

const OPTIONS = [
  { flags: ['--sizes'], name: 'sizes', metavar: 'a,b', type: 'string', default: 'desktop',
    help: 'comma separated: phone (390x844 at 3x), tablet (820x1180 at 2x), desktop (1440x900 at 1x), wide (1920x1080), or your own like 1440x900 or 1440x900@2. Default desktop.' },
  { flags: ['--browser', '--browsers'], name: 'browser', metavar: 'chromium,firefox,webkit', type: 'string', default: 'chromium',
    help: 'which browsers take the pictures, comma separated: chromium, firefox, webkit. Default chromium. With more than one, every picture is taken in each and its file name ends with the browser, like home_phone_dark_firefox.png. Firefox and WebKit are fetched once, the first time they are asked for.' },
  { flags: ['--dark'], name: 'dark', type: 'boolean', help: 'dark mode only (prefers-color-scheme: dark).' },
  { flags: ['--both'], name: 'both', type: 'boolean', help: 'light and dark. Neither flag: light only.' },
  { flags: ['--full'], name: 'full', type: 'boolean', help: 'the whole page, not just the first screen (cut at 16000 pixels).' },
  { flags: ['-o', '--out'], name: 'out', metavar: 'folder', type: 'path', default: './shots',
    help: 'where the pictures go (made if missing). A file already there is never overwritten: the new one is named "name 2".' },
  { flags: ['--compare'], name: 'compare', metavar: 'page', type: 'string', default: null,
    help: 'a second address, file or list, matched one to one with the inputs. Each pair gives two shots and a side-by-side picture: the page you gave is Before (on the left), this one is After (on the right), and the picture says which address is which. Use --labels to call them something else.' },
  { flags: ['--labels'], name: 'labels', metavar: 'a,b', type: 'string', default: null,
    help: 'with --compare: the two labels, replacing Before and After, like "7 out,14 out" (40 characters each, no comma inside). They are written over each side of the picture and in the file names. The page you gave is always the first (left), the --compare page the second (right).' },
  { flags: ['--slider'], name: 'slider', type: 'boolean', help: 'with --compare: also a one-file page with a slider between the two.' },
  { flags: ['--no-sheet'], name: 'no-sheet', type: 'boolean', help: 'no contact sheet (one is made when there is more than one shot).' },
  { flags: ['--wait'], name: 'wait', metavar: 'seconds', type: 'number', default: 15, help: 'how long to wait for a page to settle, 1 to 120, and it also bounds an address that never answers (given up on at the wait, as a failed shot). Settled means loaded, quiet on the network and fonts ready: a change a script makes on a timer is not waited for, so add --delay for that. After the wait it shoots what is there and says so.' },
  { flags: ['--delay'], name: 'delay', metavar: 'ms', type: 'number', default: 0, help: 'extra milliseconds to wait before each shot, 0 to 30000.' },
  { flags: ['--selector'], name: 'selector', metavar: 'css', type: 'string', default: null, help: 'shoot one element: the picture is the box of the first thing on the page that matches this CSS selector. If nothing matches, that shot fails and says so.' },
  { flags: ['--scroll'], name: 'scroll', metavar: 'percent', type: 'number', default: null, help: 'shoot the screen part way down the page: 0 is the top, where it opens (the same as not asking), 50 half way, 100 as far down as the page scrolls. A number from 0 to 100, measured against how far the page can scroll. Not with --full (the whole page has no part way down) or --selector (one part is that part, wherever it is). A page that does not scroll is shot at its top and says so (no-scroll).' },
  { flags: ['--wait-for'], name: 'wait-for', metavar: 'js', type: 'string', default: null, help: 'shoot once this JavaScript expression is true in the page (for example "window.appReady" or "document.querySelector(\'.chart canvas\')"), checked every 100 ms and bounded by --wait; if it is never true the shot is taken anyway and says it stopped waiting.' },
  { flags: ['--storage'], name: 'storage', metavar: 'file.json', type: 'path', default: null, help: 'a JSON file of localStorage keys, {"key": "value"}, set before the page\'s own scripts run (a saved game, a chosen theme). The file is read here and its contents are never printed or written to the results. Set for every shot; see --storage-light and --storage-dark for a page that keeps its theme here.' },
  { flags: ['--storage-light'], name: 'storage-light', metavar: 'file.json', type: 'path', default: null, help: 'like --storage, but only for the light shots, set after --storage so it wins. For a site that keeps its own theme in localStorage: {"theme": "light"} here and {"theme": "dark"} in --storage-dark, with --both, gives one of each.' },
  { flags: ['--storage-dark'], name: 'storage-dark', metavar: 'file.json', type: 'path', default: null, help: 'like --storage, but only for the dark shots (--dark or --both). A file is named by the theme the page actually showed, not the one asked for: when --storage, --storage-light, --storage-dark or --session is given, the picture is judged light or dark by its background and named so, with a note when that is not what was asked.' },
  { flags: ['--session'], name: 'session', metavar: 'file.json', type: 'path', default: null, help: 'sign in from a saved session in a file, never on the command line: {"cookies": [{"name", "value", "domain", "path", "secure", "httpOnly", "sameSite", "expires"}], "storage": {"key": "value"}}. Playwright\'s storageState file works as it is. Cookies go only to the hosts they name (or the first page\'s site when they name none). The page given with --compare gets no session, and storage is set only on the first page\'s site, not after a redirect elsewhere. The file is secret: its contents are never printed, logged or written to the results. Keep it readable by you alone.' },
  { flags: ['--mark'], name: 'mark', metavar: 'text', type: 'string', default: null, help: 'put a short label (80 characters) in the top left corner of each picture, drawn on the page so it is in the picture.' },
  { flags: ['--mark-at'], name: 'mark-at', metavar: 'css', type: 'string', default: null, help: 'with --mark: put the label at the first match of this CSS selector instead, and outline that element. If nothing matches, the label goes in the corner and a note says so.' },
  { flags: ['--hide'], name: 'hide', metavar: 'css', type: 'string', default: null, help: 'hide everything that matches this CSS selector before the shot (a dev badge, a feedback button, a cookie bar), also what appears later. Repeat the flag for more.' },
  { flags: ['--click'], name: 'click', metavar: 'css', type: 'string', default: null, help: 'before the shot, click the first thing to see that matches this CSS selector. --click, --fill, --press and --steps may be repeated and happen in the order written, after the page has loaded. A selector that never appears within --wait fails that shot. Afterwards focus is cleared and the page is back at its top.' },
  { flags: ['--fill'], name: 'fill', metavar: 'css=text', type: 'string', default: null, help: 'before the shot, type text into a field (replacing what is there), like --fill "#search=socks". For a password use --login: the command line is no place for a secret.' },
  { flags: ['--press'], name: 'press', metavar: 'key', type: 'string', default: null, help: 'before the shot, press a key where the cursor is: Enter, Escape, Tab, ArrowDown, a letter, Shift+Tab.' },
  { flags: ['--steps'], name: 'steps', metavar: 'file.json', type: 'path', default: null, help: 'the same steps from a file: [{"click": css}, {"tap": css}, {"fill": css, "text": "..."}, {"press": key}].' },
  { flags: ['--login'], name: 'login', metavar: 'file.json', type: 'path', default: null, help: 'sign in first, then shoot: {"url": "https://example.com/login", "fields": {"email": "...", "password": "..."}, "submit": "button[type=submit]", "waitFor": "#account"}. A field is named by its name or id, or by a CSS selector; "waitFor" (optional) is something that shows the sign-in worked. The values are read from the file only and are never printed, logged or written to the results. Each shot signs in on its own. Keep the file readable by you alone.' },
  { flags: ['--touch'], name: 'touch', type: 'boolean', help: 'a touch screen at any size (phone and tablet sizes already are): the page sees touch input and a coarse pointer.' },
  { flags: ['--reduced-motion'], name: 'reduced-motion', type: 'boolean', help: 'ask the page for reduced motion (prefers-reduced-motion: reduce). Every shot already does; the flag lets a script say so.' },
  { flags: ['--phone-frame'], name: 'phone-frame', type: 'boolean', help: 'at phone sizes (500 wide or less), a plain status bar above the page, which is shot that much shorter (47 pixels), so the picture has the size of the whole screen. Not with --selector.' },
  { flags: ['--strict'], name: 'strict', type: 'boolean', help: 'exit 4 when any shot has page errors (uncaught errors, console.error) or failed requests (answered 400 or more, or never loaded), so a script can rely on the exit code. The pictures are still written.' },
  { flags: ['--offline'], name: 'offline', type: 'boolean', help: 'only local files and local servers load; any public address is refused.' },
  { flags: ['--allow'], name: 'allow', metavar: 'hosts', type: 'string', default: null,
    help: 'the narrowest network: only the page\'s own host and these (comma separated, repeat the flag for more, a host also takes its subdomains) are loaded from; every other public host is refused and listed. A local file has no host of its own, so it loads only the hosts named here.' },
  { flags: ['--folder-name'], name: 'folder-name', metavar: 'shots|family', type: 'string', default: switches.FOLDER_NAMING,
    help: 'what the folder is called when -o is not given: "shots" (the default), or "family": "<page name> (shots)" beside a local page or list file, " 2" if taken; an address still goes to shots.' },
  { flags: ['--allow-local'], name: 'allow-local', type: 'boolean', help: 'let a local file\'s page reach localhost and the network around it.' },
  { flags: ['--root'], name: 'root', metavar: 'folder', type: 'path', default: null, help: 'the folder a local page may read files from (default: its own folder).' },
  { flags: ['--dry-run'], name: 'dry-run', type: 'boolean', help: 'list the files it would make, and load and write nothing.' },
  { flags: ['--json'], name: 'json', type: 'boolean', help: 'results as JSON lines on stdout, and nothing else there.' },
  { flags: ['--progress'], name: 'progress', type: 'boolean', help: 'with --json, progress as JSON lines on stderr.' },
  { flags: ['--quiet'], name: 'quiet', type: 'boolean', help: 'nothing on stderr but errors.' },
  { flags: ['-h', '--help'], name: 'help', type: 'boolean', help: 'this, and nothing else.' },
  { flags: ['-V', '--version'], name: 'version', type: 'boolean', help: 'the version number.' },
  { flags: ['--describe'], name: 'describe', type: 'boolean', help: 'what this command line accepts and promises, as JSON.' },
];

const EXIT = [
  { code: 0, meaning: 'Done. A shot that gave up waiting for its page is still done, and says so.' },
  { code: 1, meaning: 'Nothing could be shot, or there is no browser to shoot with.' },
  { code: 2, meaning: 'Usage: a bad option or size, no input, -o that is a file, unequal --compare. Nothing was started.' },
  { code: 3, meaning: 'Partly done: some shots failed, the rest are written. Each failure is named.' },
  { code: 4, meaning: 'With --strict only: every shot was taken, but at least one has page errors or failed requests. Each is named in its result.' },
  { code: 129, meaning: 'Stopped by a hang-up.' },
  { code: 130, meaning: 'Stopped with Ctrl-C.' },
  { code: 143, meaning: 'Stopped by a terminate signal.' },
];

class UsageError extends Error {
  constructor(message, code = 'usage') { super(message); this.code = code; }
}

function parseArgs(argv) {
  const p = { inputs: [], sizes: 'desktop', dark: false, both: false, full: false, out: './shots', hide: [], steps: [], loginFile: null, touch: false, reducedMotion: false, phoneFrame: false, sizesGiven: false, compare: null, slider: false, noSheet: false, browsersText: null, wait: 15, delay: 0, offline: switches.OFFLINE, allowLocal: false, allow: [], folderName: switches.FOLDER_NAMING, selector: null, scroll: null, waitFor: null, storageFile: null, storageLightFile: null, storageDarkFile: null, labelsText: null, sessionFile: null, mark: null, markAt: null, strict: false, outGiven: false, root: null, dryRun: false, json: false, progress: false, quiet: false };
  let optionsDone = false;
  for (let i = 0; i < argv.length; i++) {
    let flag = argv[i];
    let inline = null;
    if (optionsDone) { p.inputs.push(flag); continue; }
    if (flag === '--') { optionsDone = true; continue; }
    if (flag.startsWith('--')) {
      const eq = flag.indexOf('=');
      if (eq > 0) { inline = flag.slice(eq + 1); flag = flag.slice(0, eq); }
    }
    const value = () => {
      const next = inline !== null ? inline : argv[++i];
      if (next === undefined || next === '' || (inline === null && next.startsWith('-') && next !== '-')) throw new UsageError(`${flag} needs a value.`);
      return next;
    };
    const number = (min, max) => {
      const raw = value();
      const n = Number(raw);
      if (!Number.isFinite(n) || n < min || n > max) throw new UsageError(`${flag} needs a number from ${min} to ${max}.`);
      return n;
    };
    switch (flag) {
      case '--sizes': p.sizes = value(); p.sizesGiven = true; break;
      case '--hide': p.hide.push(value()); break;
      case '--click': p.steps.push(...plan.parseSteps([{ click: value() }])); break;
      case '--fill': p.steps.push(plan.parseFill(value())); break;
      case '--press': p.steps.push(...plan.parseSteps([{ press: value() }])); break;
      case '--steps': p.steps.push(...plan.parseSteps(readStateFile(value(), '--steps'))); break;
      case '--login': p.loginFile = value(); break;
      case '--touch': p.touch = true; break;
      case '--reduced-motion': p.reducedMotion = true; break;
      case '--phone-frame': p.phoneFrame = true; break;
      case '--browser': case '--browsers': p.browsersText = value(); break;
      case '--dark': p.dark = true; break;
      case '--both': p.both = true; break;
      case '--full': p.full = true; break;
      case '-o': case '--out': p.out = value(); p.outGiven = true; break;
      case '--compare': p.compare = value(); break;
      case '--slider': p.slider = true; break;
      case '--no-sheet': p.noSheet = true; break;
      case '--wait': p.wait = number(1, 120); break;
      case '--delay': p.delay = number(0, 30000); break;
      case '--selector': p.selector = value(); break;
      case '--scroll': p.scroll = plan.parseScroll(value()); break;
      case '--wait-for': p.waitFor = value(); break;
      case '--storage': p.storageFile = value(); break;
      case '--storage-light': p.storageLightFile = value(); break;
      case '--storage-dark': p.storageDarkFile = value(); break;
      case '--labels': p.labelsText = value(); break;
      case '--session': p.sessionFile = value(); break;
      case '--mark': p.mark = value(); break;
      case '--mark-at': p.markAt = value(); break;
      case '--strict': p.strict = true; break;
      case '--offline': p.offline = true; break;
      case '--allow-local': p.allowLocal = true; break;
      case '--allow': p.allow.push(value()); break;
      case '--folder-name': p.folderName = value(); break;
      case '--root': p.root = value(); break;
      case '--dry-run': p.dryRun = true; break;
      case '--json': p.json = true; break;
      case '--progress': p.progress = true; break;
      case '--quiet': p.quiet = true; break;
      default:
        if (flag.startsWith('-') && flag !== '-') throw new UsageError(`I do not know the option ${flag}.`);
        p.inputs.push(flag);
    }
  }
  if (!p.inputs.length) throw new UsageError('Give me a web address, an HTML file, or a list of pages to shoot.');
  if (p.slider && !p.compare) throw new UsageError('--slider goes with --compare.');
  if (p.labelsText !== null && !p.compare) throw new UsageError('--labels goes with --compare.');
  p.labels = null;
  if (p.labelsText !== null) {
    try { p.labels = plan.parseLabels(p.labelsText); } catch (e) { throw new UsageError(e.message); }
  }
  if (p.storageLightFile && !(p.both || !p.dark)) throw new UsageError('--storage-light is for light shots, and --dark takes only dark ones.');
  if (p.storageDarkFile && !(p.both || p.dark)) throw new UsageError('--storage-dark is for dark shots: add --dark or --both.');
  if (p.dark && p.both) throw new UsageError('Pick --dark or --both, not both.');
  if (p.markAt && !p.mark) throw new UsageError('--mark-at goes with --mark.');
  if (p.mark !== null) {
    p.mark = p.mark.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (!p.mark) throw new UsageError('--mark needs some text.');
    if (p.mark.length > 80) throw new UsageError('--mark takes at most 80 characters.');
  }
  plan.checkWhere({ full: p.full, selector: p.selector, scroll: p.scroll });
  if (p.waitFor !== null) {
    // Syntax only: nothing is run here.
    try { new Function(`return !!(${p.waitFor});`); } catch (e) { throw new UsageError('--wait-for needs one JavaScript expression, and that one does not parse.'); }
  }
  p.hide = plan.parseHide(p.hide);
  plan.parseSteps(p.steps.map((s) => (s.do === 'fill' ? { fill: s.selector, text: s.text } : { [s.do]: s.do === 'press' ? s.key : s.selector }))); // how many in all
  if (p.phoneFrame && p.selector) throw new UsageError('--phone-frame and --selector do not go together: the picture of one part has no screen round it.');
  p.login = p.loginFile === null ? null : plan.parseLogin(readStateFile(p.loginFile, '--login'));
  p.sizeList = plan.parseSizes(p.sizes);
  try { p.browsers = p.browsersText === null ? ['chromium'] : plan.parseBrowsers(p.browsersText); } catch (e) { throw new UsageError(e.message); }
  p.allow = plan.parseAllow(p.allow);
  if (!switches.FOLDER_NAMINGS.includes(p.folderName)) throw new UsageError('--folder-name is shots or family.');
  if (p.allow.length && p.offline) throw new UsageError('--allow and --offline do not go together: offline loads no public host at all.');
  // The folder when -o is not given: "shots" here, or the family's name beside a local page.
  if (!p.outGiven) {
    // A folder named as "." is still called by its own name.
    const name = plan.outputFolderName(p.folderName, fs.existsSync(p.inputs[0]) ? path.resolve(p.inputs[0]) : p.inputs[0], switches.FOLDER_WORD);
    if (name !== switches.FOLDER_WORD) {
      const first = path.resolve(p.inputs[0].replace(/^file:\/\//i, ''));
      const beside = path.dirname(first);
      p.out = path.join(beside, plan.freeName(name, (n) => fs.existsSync(path.join(beside, n))));
    }
  }
  if (p.out === '-') throw new UsageError('Pictures cannot go to stdout. Name a folder with -o.');
  if (fs.existsSync(p.out) && !fs.statSync(p.out).isDirectory()) throw new UsageError(`${p.out} is a file, not a folder. Choose a folder with -o.`);
  return p;
}

/* --- state the person supplies (secret: never echoed) ------------------- */

const MAX_STATE_BYTES = 1024 * 1024;

// Reads a JSON file the person named. Whatever is wrong is said without quoting the file: a parse
// error from node can carry a piece of the text, and these files hold secrets.
function readStateFile(file, flag) {
  const full = path.resolve(file);
  let text;
  try {
    const st = fs.statSync(full);
    if (!st.isFile()) throw new UsageError(`${flag}: ${plan.shownText(file)} is not a file.`);
    if (st.size > MAX_STATE_BYTES) throw new UsageError(`${flag}: that file is too big (1 MB at most).`);
    text = fs.readFileSync(full, 'utf8');
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError(`${flag}: ${e && e.code === 'ENOENT' ? `there is nothing at ${plan.shownText(file)}` : `${plan.shownText(file)} could not be read`}.`);
  }
  try { return JSON.parse(text); } catch (e) { throw new UsageError(`${flag}: ${plan.shownText(file)} is not valid JSON.`); }
}

function plainObject(x) { return x && typeof x === 'object' && !Array.isArray(x); }

// { "key": "value" } -> the same with every value a string (anything else is written as JSON).
function storageMap(obj, flag, where) {
  if (!plainObject(obj)) throw new UsageError(`${flag}: ${where} must be an object of keys and values.`);
  const keys = Object.keys(obj);
  if (keys.length > 500) throw new UsageError(`${flag}: ${where} has too many keys (500 at most).`);
  const out = {};
  for (const k of keys) out[k] = typeof obj[k] === 'string' ? obj[k] : JSON.stringify(obj[k]);
  return out;
}

function loadStorage(file, flag = '--storage') {
  return storageMap(readStateFile(file, flag), flag, 'the file');
}

function loadSession(file) {
  const raw = readStateFile(file, '--session');
  const doc = Array.isArray(raw) ? { cookies: raw } : raw;
  if (!plainObject(doc)) throw new UsageError('--session: the file must be an object with "cookies" and/or "storage".');
  const session = { cookies: [], storage: {}, origins: [] };
  if (doc.cookies !== undefined) {
    if (!Array.isArray(doc.cookies) || doc.cookies.length > 500) throw new UsageError('--session: "cookies" must be a list (500 at most).');
    doc.cookies.forEach((c, i) => {
      const n = i + 1;
      if (!plainObject(c) || typeof c.name !== 'string' || !c.name || typeof c.value !== 'string') throw new UsageError(`--session: cookie ${n} needs a "name" and a "value", both text.`);
      if (c.name.length > 4096 || c.value.length > 8192) throw new UsageError(`--session: cookie ${n} is too long.`);
      const out = { name: c.name, value: c.value };
      for (const k of ['domain', 'path']) if (c[k] !== undefined) { if (typeof c[k] !== 'string') throw new UsageError(`--session: cookie ${n} has a "${k}" that is not text.`); out[k] = c[k]; }
      for (const k of ['secure', 'httpOnly']) if (c[k] !== undefined) out[k] = !!c[k];
      if (c.sameSite !== undefined) {
        const ss = { strict: 'Strict', lax: 'Lax', none: 'None' }[String(c.sameSite).toLowerCase()];
        if (!ss) throw new UsageError(`--session: cookie ${n} has a "sameSite" that is not Strict, Lax or None.`);
        out.sameSite = ss;
      }
      if (c.expires !== undefined && c.expires !== null) { if (typeof c.expires !== 'number') throw new UsageError(`--session: cookie ${n} has an "expires" that is not a number (seconds since 1970).`); out.expires = c.expires; }
      session.cookies.push(out);
    });
  }
  const own = doc.storage !== undefined ? doc.storage : doc.localStorage;
  if (own !== undefined) session.storage = storageMap(own, '--session', '"storage"');
  // Playwright's storageState: per origin, a list of { name, value }.
  if (doc.origins !== undefined) {
    if (!Array.isArray(doc.origins)) throw new UsageError('--session: "origins" must be a list.');
    for (const o of doc.origins) {
      if (!plainObject(o) || typeof o.origin !== 'string') throw new UsageError('--session: each of "origins" needs an "origin".');
      const items = {};
      for (const kv of Array.isArray(o.localStorage) ? o.localStorage : []) if (plainObject(kv) && typeof kv.name === 'string') items[kv.name] = typeof kv.value === 'string' ? kv.value : JSON.stringify(kv.value);
      session.origins.push({ origin: o.origin, storage: items });
    }
  }
  if (!session.cookies.length && !Object.keys(session.storage).length && !session.origins.length) throw new UsageError('--session: the file holds no cookies and no storage.');
  return session;
}

/* --- reporting --------------------------------------------------------- */

const { shown } = engine;

const report = {
  on: false,
  counts: { results: 0, skipped: 0, failed: 0 },
  line(object) { if (this.on) process.stdout.write(`${JSON.stringify(shown(object))}\n`); },
  result(object) { this.counts.results++; this.line({ type: 'result', ok: true, ...object }); },
  error(code, message, extra = {}) { this.counts.failed++; this.line({ type: 'error', ok: false, code, message, ...extra }); },
  // The last line carries the keys every tool of the family shares (tool, version, input,
  // fetched, outputs, warnings, ok) beside this tool's own counts.
  summary: { input: null, fetched: [], outputs: [], warnings: [] },
  done(exit, extra = {}) {
    this.line({ type: 'done', ok: exit === 0, ...this.counts, exit, ...extra, tool: 'justshots', version: VERSION, ...this.summary });
  },
};

const running = { ctl: null, signal: null };

function many(n, one, plural = `${one}s`) { return `${n} ${n === 1 ? one : plural}`; }
function stoppedLine(saved, folder) { return saved ? `Stopped. ${many(saved, 'file was', 'files were')} saved in ${plan.shownText(folder)}.` : 'Stopped. Nothing was written.'; }
function say(p, text) { if (!p.quiet && !p.json) process.stderr.write(`${text}\n`); }

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch (e) { return ''; }
}

/** The lines and the shared keys for what a run made. */
function tell(result) {
  for (const s of result.shots) {
    const warnings = result.warnings.filter((w) => w.file === s.file).map(({ id, message }) => ({ id, message }));
    report.result({ action: 'shot', file: s.file, path: path.join(result.folder, s.file), input: s.input, finalUrl: s.finalUrl, title: s.title, status: s.status, size: { id: s.size, width: s.width, height: s.height, ratio: s.ratio }, scheme: s.scheme, asked: s.asked, browser: s.browser, full: s.full, pxWidth: s.pxWidth, pxHeight: s.pxHeight, bytes: s.bytes, settled: s.settled, truncated: s.truncated, requests: s.requests, pageErrors: s.pageErrors, crop: s.crop, scroll: s.scroll, pair: s.pair, hide: s.hide, steps: s.steps, signedIn: s.signedIn, touch: s.touch, reducedMotion: s.reducedMotion, phoneFrame: s.phoneFrame, warnings });
  }
  for (const c of result.composites) report.result({ action: c.kind, file: c.file, path: path.join(result.folder, c.file), bytes: c.bytes, of: c.of });
  // The shared keys: every picture and composite as an output, every page that was loaded from
  // the network as fetched (a local page fetches nothing), every note as a warning with a stable code.
  for (const s of result.shots) report.summary.outputs.push({ path: path.join(result.folder, s.file), kind: 'shot', bytes: s.bytes, size: s.size, scheme: s.scheme, browser: s.browser, full: s.full, pxWidth: s.pxWidth, pxHeight: s.pxHeight });
  for (const c of result.composites) report.summary.outputs.push({ path: path.join(result.folder, c.file), kind: c.kind, bytes: c.bytes });
  const seen = new Set();
  for (const s of result.shots) {
    if (!/^https?:/i.test(s.input) && !(s.requests && s.requests.hosts && s.requests.hosts.length)) continue;
    if (seen.has(s.input)) continue;
    seen.add(s.input);
    report.summary.fetched.push({ url: s.finalUrl || s.input, bytes: null, status: s.status, requests: s.requests ? s.requests.total : 0, hosts: s.requests ? s.requests.hosts : [] });
  }
  const noted = new Set();
  for (const w of result.warnings) { const key = `${w.id}|${w.input}`; if (noted.has(key)) continue; noted.add(key); report.summary.warnings.push({ code: w.id, message: w.message }); }
  for (const f of result.failed) report.error(f.code, f.message, { input: f.input, size: f.size, scheme: f.scheme, browser: f.browser });
  report.counts.skipped = result.skipped.length;
}

async function main_(p) {
  const stdin = p.inputs.includes('-') || p.compare === '-' ? readStdin() : '';
  const first = engine.resolveInputs(p.inputs, { cwd: process.cwd(), stdin });
  let cmp = null;
  const errors = [...first.errors];
  if (p.compare) {
    cmp = engine.resolveInputs([p.compare], { cwd: process.cwd(), stdin });
    errors.push(...cmp.errors);
  }
  report.summary.input = p.inputs.length === 1 ? p.inputs[0] : p.inputs.slice();
  for (const e of errors) {
    report.error(e.code, e.message, e.input ? { input: e.input } : {});
    process.stderr.write(`${e.code}: ${plan.shownText(engine.hidden(e.message))}\n`);
  }
  if (!first.targets.length) {
    if (errors.length && errors.every((e) => e.code === 'usage')) throw Object.assign(new UsageError(errors[0].message), { reported: true });
    throw Object.assign(new Error(errors.length ? errors[0].message : 'There is nothing to shoot.'), { code: errors.length ? errors[0].code : 'usage', reported: !!errors.length });
  }
  if (cmp && cmp.targets.length !== first.targets.length) {
    throw new UsageError(`--compare needs as many pages as there are inputs: ${first.targets.length} given, ${cmp.targets.length} to compare with.`);
  }
  const options = {
    sizes: p.sizeList, schemes: p.both ? 'both' : p.dark ? 'dark' : 'light', full: p.full, folder: path.resolve(p.out),
    compare: cmp ? cmp.targets : null, slider: p.slider, sheet: p.noSheet ? false : undefined,
    waitMs: p.wait * 1000, delayMs: p.delay, offline: p.offline, allowLocal: p.allowLocal, allow: p.allow, root: p.root ? path.resolve(p.root) : null,
    browsers: p.browsers, dryRun: p.dryRun, version: VERSION,
    selector: p.selector, scroll: p.scroll, waitFor: p.waitFor, mark: p.mark ? { text: p.mark, at: p.markAt } : null, labels: p.labels,
    hide: p.hide, steps: p.steps, login: p.login, touch: p.touch, phoneFrame: p.phoneFrame, ownSize: !p.sizesGiven,
  };
  // Read here, handed to the browser in memory, and never printed, logged or written into a result.
  if (p.storageFile) options.storage = loadStorage(p.storageFile);
  if (p.storageLightFile || p.storageDarkFile) {
    options.storageBy = {};
    if (p.storageLightFile) options.storageBy.light = loadStorage(p.storageLightFile, '--storage-light');
    if (p.storageDarkFile) options.storageBy.dark = loadStorage(p.storageDarkFile, '--storage-dark');
  }
  if (p.sessionFile) options.session = loadSession(p.sessionFile);

  if (p.dryRun) {
    const { shots, compares, sheet } = engine.planShots(first.targets, options);
    const into = path.resolve(p.out);
    for (const s of shots) { report.result({ action: 'plan', file: s.file, input: s.input, size: s.size.id, scheme: s.scheme, browser: s.browser, full: s.full }); report.summary.outputs.push({ path: path.join(into, s.file), kind: 'shot', browser: s.browser, planned: true }); }
    for (const c of compares) { report.result({ action: 'plan', file: c.compare, input: c.before.input, size: c.before.size.id, scheme: c.before.scheme, browser: c.before.browser, full: c.before.full }); report.summary.outputs.push({ path: path.join(into, c.compare), kind: 'compare', planned: true }); }
    if (sheet) { report.result({ action: 'plan', file: 'contact-sheet.png' }); report.summary.outputs.push({ path: path.join(into, 'contact-sheet.png'), kind: 'sheet', planned: true }); }
    if (!p.json) {
      process.stdout.write(`${many(shots.length, 'picture')} would go into ${plan.shownText(path.resolve(p.out))}:\n`);
      for (const s of shots) process.stdout.write(`  ${s.file}  (${plan.shownText(engine.hidden(s.input))})\n`);
      for (const c of compares) process.stdout.write(`  ${c.compare}\n`);
      if (sheet) process.stdout.write('  contact-sheet.png\n');
    }
    return { exit: 0, folder: path.resolve(p.out) };
  }

  running.ctl = engine.control();
  if (running.signal) running.ctl.cancel();
  let last = '';
  const onProgress = ({ stage, fraction, name }) => {
    const percent = Math.round(Math.min(1, fraction || 0) * 100);
    if (p.json) {
      if (!p.progress) return;
      const key = `${stage}:${percent}:${name}`;
      if (key === last) return;
      last = key;
      process.stderr.write(`${JSON.stringify(shown({ type: 'progress', stage, percent, name }))}\n`);
    } else if (stage === 'load' && !p.quiet) {
      process.stderr.write(`Shooting ${plan.shownText(engine.hidden(name))}\n`);
    }
  };
  // One plain line before a browser is fetched for the first time. On stderr only (stdout is the report),
  // and not at all under --quiet.
  const onFetch = ({ browser, sizeMB, folder }) => {
    if (p.quiet) return;
    const label = (plan.BROWSERS.find((b) => b.id === browser) || { label: browser }).label;
    process.stderr.write(`Just Shots needs ${label} to take these pictures. Getting it once (about ${Math.max(1, Math.round(Number(sizeMB) || 0))} MB) into ${plan.shownText(folder)}.\n`);
  };
  let result;
  try {
    result = await engine.run(first.targets, { ...options, ctl: running.ctl, onProgress, onFetch });
  } catch (err) {
    if (err.cancelled && err.result) { tell(err.result); err.folder = err.result.folder; err.saved = err.result.shots.length + err.result.composites.length; }
    throw err;
  }
  tell(result);

  if (!p.json) {
    const out = [];
    for (const s of result.shots) out.push(`  ${s.file}  ${s.pxWidth} by ${s.pxHeight}${s.settled.state === 'gave-up' ? `  (stopped waiting: ${s.settled.reason})` : ''}`);
    for (const c of result.composites) out.push(`  ${c.file}`);
    process.stdout.write(`${many(result.shots.length + result.composites.filter((c) => c.kind !== 'slider').length, 'picture')} written to ${plan.shownText(result.folder)}\n${out.join('\n')}\n`);
    // A note that is the same for each size of a page is said once, as in the window.
    for (const m of new Set(result.warnings.map((w) => engine.hidden(w.message)))) process.stdout.write(`note: ${m}\n`);
    for (const s of result.skipped) process.stdout.write(`note: ${plan.shownText(engine.hidden(s.input))} at ${s.size} ${s.scheme}: ${s.reason}\n`);
    for (const f of result.failed) process.stderr.write(`${f.code}: ${plan.shownText(engine.hidden(f.input))} at ${f.size} ${f.scheme}: ${engine.hidden(f.message)}\n`);
  }
  const flagged = result.shots.filter((s) => (s.pageErrors && s.pageErrors.length) || (s.requests.failed && s.requests.failed.length)).length;
  if (p.strict && flagged && !p.json) process.stderr.write(`strict: ${many(flagged, 'picture')} with page errors or failed requests.\n`);
  // A side by side or a sheet that could not be drawn leaves the run partly done.
  const undrawn = result.warnings.some((w) => w.id === 'compare-not-made' || w.id === 'sheet-not-made');
  const exit = !result.shots.length ? 1 : (result.failed.length || errors.length || undrawn) ? 3 : (p.strict && flagged) ? 4 : 0;
  return { exit, folder: result.folder, ...(p.strict ? { strict: { flagged } } : {}) };
}

/* --- help, describe ---------------------------------------------------- */

function helpText() {
  const left = (o) => o.flags.join(', ') + (o.metavar ? ` <${o.metavar}>` : '');
  return `justshots ${VERSION}: pictures of a web page, or a list of pages, at the sizes that matter.

Usage
  justshots <address|file|list>... [options]

Give it a web address, a local HTML or SVG file, or a text file with one address or
file per line (use - to read the lines from standard input). It opens each page
in a browser (Chromium, or Firefox or WebKit with --browser) at each size you ask for, light or dark, waits for the page to
settle, and saves a PNG named like home_phone_dark.png. With more than one
picture it also makes a contact sheet. With --compare it puts two versions
side by side: the page you gave is Before (left), the --compare page is After
(right), and --labels renames them.

Options
${OPTIONS.map((o) => `  ${left(o).padEnd(26)} ${o.help}`).join('\n')}

The network. It loads the address you give and whatever that page itself loads
(its pictures, styles and scripts). A browser it does not have yet (its own,
and Firefox or WebKit if asked for) is downloaded once, the first time.
Nothing else is loaded: no cookies kept, no accounts, no telemetry, no update
check (cookies from a --session file are set for that one shot only, then
dropped). A public page cannot send it to a private or local address. A local
file loads offline and may read only its own folder. Pages run sandboxed, with
every permission refused.

Exit status: 0 done, 1 nothing could be shot, 2 usage, 3 partly done, 4 with
--strict: a shot has page errors or failed requests. With
--json every outcome, a bad option included, is JSON lines on stdout ending in
a "done" line.

Next step: Just Peek shows how a link will look when it is shared.`;
}

function describe() {
  const pkg = require('../package.json');
  return {
    schema: 'ponderdev.cli-describe/1',
    name: 'justshots',
    product: 'Just Shots',
    version: VERSION,
    licence: pkg.license,
    kit: require('./kit/scan.cjs').VERSION,
    command: 'justshots',
    browsers: plan.BROWSERS.map((b) => ({ id: b.id, label: b.label, default: b.id === 'chromium' })),
    job: 'Take pictures of a web page or a list of pages at phone, tablet and desktop sizes, light and dark, first screen or full page, and compare two versions.',
    network: {
      fetches: true,
      scope: 'the address you give, and what that page itself loads; and a browser it does not have yet, downloaded once: its own (an npm install), and Firefox or WebKit the first time --browser asks for one; nothing else',
      local: 'a local file loads offline; --offline refuses any public address',
      file: 'src/shoot-electron.cjs',
    },
    accepts: { mediaTypes: ['text/html', 'image/svg+xml', 'text/plain'], extensions: ['.html', '.htm', '.xhtml', '.svg', '.txt', '.list', '.urls'], urls: ['http', 'https'] },
    emits: { mediaTypes: ['image/png', 'text/html'], extensions: ['.png', '.html'] },
    arguments: [{ name: 'input', type: 'url-or-path', required: true, repeatable: true, help: 'a web address, an HTML or SVG file, or a list file; - reads lines from stdin. An SVG is shot at its own size unless --sizes asks for others.' }],
    options: OPTIONS,
    output: { files: 'one PNG per page, size, scheme and browser in the folder, named page-name_size_scheme[_full].png (with more than one browser, page-name_size_scheme_browser[_full].png); with --compare the two sides are name_before_... and name_after_... (the label, and the second page\'s own name when it differs) and the picture name_size_scheme_compare.png; the scheme in a name is the theme the page showed when a storage or session file was given; contact-sheet.png; a name that is taken becomes "name 2"' },
    presets: plan.SIZES.map((s) => ({ id: s.id, width: s.width, height: s.height, ratio: s.ratio, mobile: s.mobile })),
    result: {
      done: 'the last line, always: type, ok, results, skipped, failed, exit, folder, and the keys the family shares: tool, version, input (a string, or an array for several), fetched ([{url, bytes, status, requests, hosts}], empty for a local page), outputs ([{path, kind, ...}]), warnings ([{code, message}])',
      fields: { action: 'shot | compare | slider | sheet | plan', file: 'string', input: 'string', size: '{id, width, height, ratio}', scheme: 'light | dark (what the page showed when a storage or session file was given, else what was asked)', asked: 'light | dark: what was asked for', settled: '{state, reason, waitedMs}', requests: '{total, hosts, blocked, failed: [{url, status | reason}]}', pageErrors: '[{message}]: uncaught errors and console.error lines', crop: '{x, y, width, height} of the element shot with --selector, else null', scroll: 'the percent given with --scroll, else null', hide: 'the --hide selectors', steps: '[{do: click | tap | fill | press, selector | key}]: what was done, never the text typed', signedIn: 'true when --login signed in first', touch: 'true when the page was shown a touch screen', reducedMotion: 'always true', phoneFrame: 'true when the picture has the status bar', warnings: 'array of {id, message}' },
      errors: {
        usage: 'the command line was wrong',
        missing: 'there is nothing at that path',
        unreadable: 'a file or list could not be read',
        'no-electron': 'there is no browser to shoot with',
        'no-browser': 'a browser asked for with --browser could not be made ready (not fetched, or not available here)',
        'load-failed': 'the page could not be loaded (not found, refused, too slow, a bad certificate)',
        'http-status': 'the page answered 400 or more',
        'no-match': 'nothing on the page matches --selector, or what does has no size',
        'bad-selector': 'a selector (--selector, --hide, a step, the login file) is not valid CSS',
        'step-failed': 'a step could not be done: covered, disabled, or not something to type into (no-match: nothing matched it in time)',
        'login-failed': 'signing in with --login did not work',
        'session-failed': 'a cookie in the --session file could not be set for that page',
        blocked: 'the address is not one this tool will load',
        'capture-failed': 'the picture could not be taken',
        cancelled: 'stopped by a signal',
        'export-failed': 'the folder could not be written',
        failed: 'anything else',
      },
    },
    needs: [],
    related: [{ name: 'justpeek', why: 'how the link looks when it is shared' }],
    io: {
      stdin: 'read only when an input is -',
      stdout: 'a short report; with --json, JSON lines and nothing else',
      stderr: 'messages for people; with --json and --progress, progress as JSON lines',
    },
    exitCodes: EXIT,
    guarantees: [
      'loads only the address given and what that page itself loads (and, once, a browser it does not have yet), and reports every host and every refused request',
      'never lets a public page reach a private or local address',
      'a local file loads offline and reads only its own folder',
      'pages run sandboxed with no node access, no kept cookies, and every permission refused',
      'writes only into the output folder, and never over a file that exists',
      'no telemetry, no update check, never prompts',
      'tells you when it stopped waiting for a page to settle',
      'reports each page error and each failed request per shot, and with --strict exits 4 when there is one',
      'the values in a --login file are typed only into the page at its url, and are never printed, logged, or written into a result',
      'reads --storage, --storage-light, --storage-dark and --session files in memory only: their contents are never printed, logged, or written into a result',
    ],
  };
}

/* --- main -------------------------------------------------------------- */

function flagsPart(argv) {
  const at = argv.indexOf('--');
  return at < 0 ? argv : argv.slice(0, at);
}

function sentence(err) { return String(err && err.message ? err.message : err).split('\n')[0]; }

async function main(argv) {
  const early = flagsPart(argv);
  if (early.includes('--help') || early.includes('-h')) { process.stdout.write(`${helpText()}\n`); return 0; }
  if (early.includes('--version') || early.includes('-V')) { process.stdout.write(`${VERSION}\n`); return 0; }
  if (early.includes('--describe')) { process.stdout.write(`${JSON.stringify(describe(), null, 2)}\n`); return 0; }

  report.on = early.includes('--json');
  for (const [signal, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(signal, () => {
      running.signal = code;
      if (running.ctl) running.ctl.cancel();
      else { process.stderr.write(`${stoppedLine(0)}\n`); report.error('cancelled', stoppedLine(0)); report.done(code); process.exit(code); }
    });
  }

  let exit;
  let extra = {};
  try {
    const parsed = parseArgs(argv);
    report.on = parsed.json;
    const r = await main_(parsed);
    exit = r.exit;
    extra = { folder: r.folder, ...(r.strict ? { strict: r.strict } : {}) };
  } catch (err) {
    if (err.cancelled || running.signal) {
      exit = running.signal || 130;
      const line = stoppedLine(err.saved, err.folder);
      process.stderr.write(`${line}\n`);
      report.error('cancelled', line);
      if (err.folder) extra = { folder: err.folder };
    } else if (err instanceof UsageError || err.code === 'usage') {
      exit = 2;
      if (!err.reported) {
        report.error('usage', err.message);
        process.stderr.write(`usage: ${engine.hidden(err.message)}\n`);
      }
    } else {
      exit = 1;
      const code = ['missing', 'unreadable', 'no-electron', 'no-browser', 'blocked', 'export-failed', 'load-failed', 'capture-failed'].includes(err.code) ? err.code : 'failed';
      if (!err.reported) {
        report.error(code, sentence(err));
        process.stderr.write(`${code}: ${engine.hidden(sentence(err))}\n`);
      }
    }
  }
  report.done(exit, extra);
  return exit;
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write(`failed: ${sentence(err)}\n`);
  process.exitCode = 1;
});
