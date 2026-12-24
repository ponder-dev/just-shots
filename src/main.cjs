'use strict';

/*
 * Just Shots: take pictures of a web page or a list of pages, at phone, tablet
 * and desktop sizes, light and dark, and set two versions side by side.
 *
 * The one place this family's rule "never touches the network" bends, and only
 * through the engine. The pages are loaded by src/shoot-electron.cjs, in hidden
 * windows with no node, no preload and a private session, and only the address
 * the person gave and what that page itself loads. This file never makes a
 * request of its own: it hands what was typed or picked to the engine, asks
 * where to save, and shows what came back. No updater, no telemetry, no
 * version check. The one thing that can leave this machine through here is a
 * browser being told to open ponderdev.com, from one hardcoded handler that
 * takes no arguments.
 *
 * This file is only wiring. What decides what is shot, and where each picture
 * goes, is src/plan.js, which the command line shares.
 */

// The command line may name this very app as its browser (JUSTSHOTS_ELECTRON pointing at the installed Just Shots).
// It then starts the app with the shooter's own entry file as an argument: run that, not the window.
// The argument is only the asking: what runs is always the shooter shipped in this app, never a file from argv.
const asked = !!process.env.JUSTSHOTS_TRANSPORT && process.argv.slice(1).some((a) => /[\\/]shoot-main\.cjs$/.test(a));
if (asked) { require('./shoot-main.cjs'); return; }

const { app, BrowserWindow, screen, ipcMain, dialog, shell, protocol, session } = require('electron');
// Chromium's shared memory is a 64 MB disk in a container, too small for a tall picture: use the ordinary disk.
if (process.platform === 'linux') app.commandLine.appendSwitch('disable-dev-shm-usage');
// The frame: a dark title bar of the app's own on Windows and Linux, the traffic lights on a Mac.
const { frame, dress } = require('./kit/window.cjs');
// The window's language on the main side too (kit/lang.cjs): the window tells
// it as it starts, and it reloads the window when a language is picked, since
// a page cannot reload itself where every navigation is refused.
const { language } = require('./kit/lang.cjs');
const { offerMenuEntry } = require('./kit/desktop.cjs');
// Your turn in a flow (CONTRACT.md section 13): the belt opens this window with pages handed in.
const { create: createTurn } = require('./kit/turn.cjs');
const words = language({
  ipcMain, shell,
  strings: require('./renderer/strings.js'),
  issues: 'https://github.com/ponder-dev/just-shots/issues',
  tool: 'Just Shots',
});
const path = require('node:path');
const planLib = require('./plan.js');
const switches = require('./switches.js');
// plan and the engine say things through the same words, so their notes,
// reasons and errors arrive in the window's language (the command line never
// hands words over, and stays English).
planLib.useWords(words);

// The tool's own version, from its package.json. Not app.getVersion(): run by
// a test or a harness, Electron reports its own version instead.
const APP_VERSION = (() => {
  try { return require(path.join(__dirname, '..', 'package.json')).version; } catch (e) { return app.getVersion(); }
})();
const fs = require('node:fs');
const os = require('node:os');
const fsp = require('node:fs/promises');
const { Readable } = require('node:stream');

let win = null;
let licenceWindow = null;
// The flow the window was opened for, if any (set in registerHandlers, before the first window).
let beltTurn = null;

/* --- serving the files to the page ------------------------------------- */

/*
 * The page is loaded from disk and has to show what the person using the app
 * picked, so something has to bridge the two. The tempting shortcut is
 * webSecurity: false, which lets any page read any file and is not a shortcut,
 * it is turning the wall off. Instead there is one scheme, and it serves
 * exactly the files that were chosen in the file dialog or dropped on the
 * window.
 *
 * The allowlist is the whole point. A protocol handler that will stream any
 * absolute path is a file read primitive dressed up as a convenience, so this
 * one resolves symlinks at both ends and refuses anything it was not handed.
 */
const MEDIA_SCHEME = 'justshots-media';
const allowed = new Set();

// Registered before the app is ready, which is the only time this can happen.
// standard so relative URLs and origins behave, secure so the page is not
// downgraded to mixed content, supportFetchAPI and stream so a <video> or an
// <audio> can ask for byte ranges and seek.
protocol.registerSchemesAsPrivileged([{
  scheme: MEDIA_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

// What the page is shown through the scheme: the pictures just taken. Anything
// not on the allowlist is refused outright, which is the security boundary.
const MEDIA_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
};

/** Add picked files to the set the media scheme will serve. */
function allowMedia(paths) {
  for (const p of paths) {
    try {
      allowed.add(fs.realpathSync(path.resolve(p)));
    } catch (err) {
      // A file that cannot be resolved cannot be served either, so there is
      // nothing to record and nothing to report here.
    }
  }
  return paths;
}

/** Throws unless every path came out of the file dialog or a drop. */
function requireAllowed(paths) {
  for (const p of paths) {
    let real;
    try {
      real = fs.realpathSync(path.resolve(p));
    } catch (err) {
      throw new Error(words.t('Cannot read {name}', { name: path.basename(String(p)) }));
    }
    if (!allowed.has(real)) throw new Error(words.t('That file was not one you chose, so it will not be opened'));
  }
}

function mediaUrl(file) {
  // Kept in the query rather than the path because a standard scheme
  // normalises its path, and a Windows path or one containing ".." must
  // survive the round trip byte for byte.
  return `${MEDIA_SCHEME}://file/?p=${encodeURIComponent(file)}`;
}

/**
 * Answers the media scheme, with byte ranges, so a long file can be scrubbed.
 * Called once the app is ready. Exported so the window test registers the
 * same handler the app uses rather than a stand-in written to pass.
 */
function serveMedia() {
  // Nothing in this app wants a camera, a microphone, a notification or a
  // location, so no request for one can be genuine.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, done) => done(false));

  protocol.handle(MEDIA_SCHEME, async (request) => {
    const asked = new URL(request.url).searchParams.get('p');
    if (!asked) return new Response('No file asked for', { status: 400 });

    let file;
    try {
      file = fs.realpathSync(path.resolve(asked));
    } catch (err) {
      return new Response('Not found', { status: 404 });
    }
    if (!allowed.has(file)) return new Response('Not yours to read', { status: 403 });

    const stat = await fsp.stat(file);
    const type = MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

    // Chromium asks for ranges as soon as anyone drags a playhead, and a
    // handler that answers 200 with the whole file every time makes scrubbing
    // a long file feel broken.
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.get('range') || '').trim());
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, stat.size - Number(range[2]));
      }
      if (start > end || start >= stat.size) {
        return new Response('Range not satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        });
      }
      status = 206;
    }

    const headers = {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      // Local files only, so there is nowhere for this to be cached to.
      'Cache-Control': 'no-store',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;

    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
  });
}

/* --- wiring ------------------------------------------------------------ */

// The window options live out here so the window test can build its window
// from the same object the app does. A test that writes its own options is
// testing its own options.
const WINDOW_OPTIONS = {
  // Wide enough for the two panes (the window test also sizes it to 860 and 1600). Below 900
  // the page stacks, so the least is narrow, for a small screen or a tiled window.
  width: 1280,
  height: 800,
  minWidth: 640,
  minHeight: 560,
  // The kit's frame: the title bar, and backgroundColor (the kit's --bg, so
  // nothing flashes while the page loads). The window test compares them.
  ...frame(),
  webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    // The version, for the start screen and the footer. A sandboxed preload
    // cannot read package.json, so it comes on argv.
    additionalArguments: ['--app-version=' + APP_VERSION],
  },
};

/* --- the engine and the shots ------------------------------------------- */

// Loaded when first needed, so a missing engine says so in plain words
// instead of stopping the app before it has a window. The window test swaps
// both for stand-ins through setEngine.
let engineModule = null;
let shooterModule = null;
function engine() {
  if (!engineModule) engineModule = require('./engine.cjs');
  return engineModule;
}
function makeShooter() {
  if (!shooterModule) shooterModule = require('./shoot-electron.cjs');
  return shooterModule.create({ version: APP_VERSION });
}

// What was resolved and is waiting to be shot: kept here, never taken from the
// page, so the page can only ever shoot what the engine accepted. Two slots:
// the pages, and (to compare) the pages to set beside them.
const pending = { main: null, compare: null };
let lastRun = null;       // { options, folder, result }: for "take them again and compare"
let ctl = null;           // the running shoot, so Stop can stop it
let lastOpenDir = null;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function plainMessage(err) {
  return String((err && err.message) || err || words.t('Something went wrong.'));
}

const TARGET_CAP = 500;

/**
 * What the page is told about the pages it will shoot. The targets themselves
 * stay in `pending`; the page gets names and where each came from.
 */
function describeTargets(targets) {
  return targets.map((t) => ({
    name: t.name, kind: t.kind, input: t.kind === 'url' ? t.url : (t.file || t.input), from: t.from || null,
  }));
}

/**
 * A typed line is only ever a web address. The engine reads a name that exists
 * on disk as a file, so typed text is turned into an absolute http or https
 * address here, or refused, before the engine sees it. A page on this computer
 * comes in through the picker or a drop, which main checks.
 */
function typedAddresses(text) {
  const urls = [];
  const errors = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.length > 2048) { errors.push({ input: line.slice(0, 60) + '…', code: 'usage', message: words.t('That address is too long.') }); continue; }
    const kind = planLib.classifyInput(line);
    const typed = planLib.normaliseUrl(line);
    if (!typed) {
      errors.push({
        input: line,
        code: 'usage',
        message: kind === 'other-scheme'
          ? words.t('Only http and https addresses can be shot. To shoot a page on this computer, drop it on the window or choose it.')
          : words.t('That does not look like a web address. To shoot a page on this computer, drop it on the window or choose it.'),
      });
      continue;
    }
    urls.push(typed);
  }
  return { urls, errors };
}

/** Pages and lists that were picked or dropped, checked, and a site folder read through its index.html. */
function pickedInputs(paths) {
  const files = [];
  const errors = [];
  for (const p of paths) {
    try {
      requireAllowed([p]);
    } catch (err) {
      errors.push({ input: path.basename(String(p)), code: 'unreadable', message: plainMessage(err) });
      continue;
    }
    try {
      if (fs.statSync(p).isDirectory()) {
        const index = ['index.html', 'index.htm'].map((n) => path.join(p, n)).find((f) => fs.existsSync(f));
        if (!index) { errors.push({ input: path.basename(p), code: 'missing', message: words.t('There is no index.html in that folder. Choose the page itself.') }); continue; }
        files.push(index);
        continue;
      }
    } catch (err) {
      errors.push({ input: path.basename(String(p)), code: 'unreadable', message: words.t('That could not be read.') });
      continue;
    }
    files.push(p);
  }
  return { files, errors };
}

function resolveRequest(request) {
  const slot = request && request.slot === 'compare' ? 'compare' : 'main';
  const typed = typedAddresses(request && request.text);
  const picked = pickedInputs(Array.isArray(request && request.files) ? request.files.filter((f) => typeof f === 'string') : []);
  const errors = [...typed.errors, ...picked.errors];
  // One call, so every name in the set is unique across the typed lines and the
  // files. The typed lines go in as standard input: they are plain web
  // addresses by now, so the engine has no file to mistake them for.
  const r = engine().resolveInputs([...(typed.urls.length ? ['-'] : []), ...picked.files], {
    cwd: picked.files.length ? path.dirname(picked.files[0]) : os.tmpdir(),
    stdin: typed.urls.join('\n'),
  });
  const targets = r.targets;
  errors.push(...(r.errors || []));
  if (picked.files.length) lastOpenDir = path.dirname(picked.files[0]);
  if (targets.length > TARGET_CAP) {
    errors.push({ input: '', code: 'usage', message: words.t('That is more than {max} pages, so only the first {max} are kept.', { max: TARGET_CAP }) });
    targets.length = TARGET_CAP;
  }
  pending[slot] = targets.length ? { targets } : null;
  return {
    ok: true, slot, targets: describeTargets(targets),
    errors: errors.map((e) => ({ input: String(e.input || ''), code: e.code || 'usage', message: plainMessage(e) })),
  };
}

/**
 * What the page is given after a run: the files by absolute path (the page
 * turns them into media addresses; every one is allowed here first), and the
 * run's own words about what happened.
 */
function viewOf(result) {
  // The engine names files relative to the folder it wrote them in; the page
  // is given whole paths, and every one is allowed here before it is shown.
  const whole = (f) => (path.isAbsolute(f) ? f : path.join(result.folder, f));
  const shots = result.shots.map((s) => ({ ...s, file: whole(s.file) }));
  const composites = result.composites.map((c) => ({ ...c, file: whole(c.file), of: (c.of || []).map(whole) }));
  allowMedia([...shots.map((s) => s.file), ...composites.map((c) => c.file)]);
  return {
    folder: result.folder,
    shots,
    composites,
    failed: result.failed || [],
    skipped: result.skipped || [],
    warnings: result.warnings || [],
    tookMs: result.tookMs || 0,
    at: Date.now(),
    local: !!(pending.main && pending.main.targets.every((t) => t.kind === 'file')),
  };
}

const CSS_MAX = 1000;

/** A CSS selector the person typed or picked, as plain text: null when empty, a plain sentence when too long. */
function cssText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!text) return null;
  if (text.length > CSS_MAX) { const e = new Error(words.t('That selector is too long.')); e.code = 'usage'; throw e; }
  return text;
}

// The parts the person wants left out of the picture, one CSS selector each.
function hideOf(list) {
  return planLib.parseHide((Array.isArray(list) ? list : []).map(cssText).filter(Boolean));
}

// The browsers the window asked for: plan.js checks them and puts them in order; none means Chromium alone.
const BROWSER_IDS = ['chromium', 'firefox', 'webkit'];
function browsersOf(list) {
  const named = (Array.isArray(list) ? list : []).map(String).filter((b) => BROWSER_IDS.includes(b));
  const picked = named.length ? named : ['chromium'];
  return typeof planLib.parseBrowsers === 'function' ? planLib.parseBrowsers(picked) : BROWSER_IDS.filter((b) => picked.includes(b));
}

// What the page is told while a browser is fetched: the engine's own word, and only plain values.
function fetchNote(info) {
  const f = info || {};
  const out = { browser: BROWSER_IDS.includes(f.browser) ? f.browser : 'chromium', sizeMB: Number(f.sizeMB) > 0 ? Math.round(Number(f.sizeMB)) : null };
  const frac = typeof f.fraction === 'number' ? f.fraction : (f.total > 0 && f.done >= 0 ? f.done / f.total : null);
  if (frac !== null && Number.isFinite(frac)) out.fraction = Math.max(0, Math.min(1, frac));
  return out;
}

function parseOptions(request) {
  const r = request || {};
  const sizes = Array.isArray(r.sizes) && r.sizes.length ? r.sizes.map(String) : ['desktop'];
  planLib.parseSizes(sizes); // throws a plain sentence for a size that is wrong
  const schemes = ['light', 'dark', 'both'].includes(r.schemes) ? r.schemes : 'light';
  const wait = Math.max(1, Math.min(120, Number(r.waitSeconds) || 15));
  // Where on the page: the whole page, a screen part way down, or one part, never two of them (plan.checkWhere).
  // What the person typed or picked is data: it is kept as a value and goes to the page only through JSON.
  const scroll = r.scroll === null || r.scroll === undefined ? null : planLib.parseScroll(r.scroll);
  const selector = cssText(r.selector);
  const waitSelector = cssText(r.waitSelector);
  planLib.checkWhere({ full: !!r.full, selector, scroll });
  return {
    sizes, schemes, full: !!r.full, slider: !!r.slider, sheet: r.sheet !== false,
    browsers: browsersOf(r.browsers),
    selector, scroll, waitFor: waitSelector ? planLib.waitForSelector(waitSelector) : null,
    hide: hideOf(r.hide), touch: !!r.touch,
    labels: Array.isArray(r.labels) ? planLib.pairLabels(r.labels.map(String)).labels : null,
    waitMs: wait * 1000, offline: r.offline === undefined ? switches.OFFLINE : !!r.offline,
    folderNaming: switches.FOLDER_NAMINGS.includes(r.folderNaming) ? r.folderNaming : switches.FOLDER_NAMING,
  };
}

async function shoot(request) {
  if (ctl) return { ok: false, code: 'usage', message: words.t('Something is already being shot.') };
  if (!pending.main) return { ok: false, code: 'usage', message: words.t('Choose a page or type an address first.') };
  let options;
  try {
    options = parseOptions(request);
  } catch (err) {
    return { ok: false, code: err.code || 'usage', message: plainMessage(err) };
  }
  const comparing = !!(request && request.compare && pending.compare);
  if (comparing && pending.compare.targets.length !== pending.main.targets.length) {
    return { ok: false, code: 'usage', message: words.t('To compare, the two lists must be the same length: {here} here and {other} to set beside them.', { here: pending.main.targets.length, other: pending.compare.targets.length }) };
  }

  const first = pending.main.targets[0];
  // In a flow the pictures go into the flow's folder, with no question asked.
  const inTheFlow = beltTurn && beltTurn.workDir;
  const r = inTheFlow ? { canceled: false, filePaths: [inTheFlow] } : await dialog.showOpenDialog(...(win ? [win] : []), {
    title: words.t('Save the pictures in'),
    buttonLabel: words.t('Save here'),
    defaultPath: lastOpenDir || (first && first.file ? path.dirname(first.file) : undefined),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return { ok: true, canceled: true };
  if (!inTheFlow) lastOpenDir = r.filePaths[0];
  // One folder for the run, so a pile of pictures never lands loose among the
  // person's own files.
  // A new folder each run: the switch says its name (switches.js), and a name that is taken gets " 2".
  const word = planLib.outputFolderName(options.folderNaming, first && (first.kind === 'file' ? first.file : first.input), switches.FOLDER_WORD);
  const parent = r.filePaths[0];
  const folder = path.join(parent, planLib.freeName(word, (n) => fs.existsSync(path.join(parent, n))));

  ctl = engine().control();
  const mine = ctl;
  let shooter = null;
  try {
    shooter = makeShooter();
    const result = await engine().run(pending.main.targets, {
      ...options, folder, shooter, ctl: mine,
      compare: comparing ? pending.compare.targets : null,
      onProgress: (p) => send('progress', p),
      onFetch: (info) => send('fetching', fetchNote(info)),
    });
    lastRun = { options, folder: result.folder, comparing, result };
    return { ok: true, view: viewOf(result) };
  } catch (err) {
    return { ok: false, code: err.cancelled ? 'cancelled' : (err.code || 'failed'), message: plainMessage(err) };
  } finally {
    if (shooter) { try { await shooter.close(); } catch (e) { /* closing twice is safe, and a failure to close says nothing new */ } }
    if (ctl === mine) ctl = null;
  }
}

/**
 * The same pages and sizes again, then each picture set beside its earlier
 * one: the same address at two times. The new shots land in the same folder
 * (the engine never overwrites, so they come out as "name 2.png"), and a side
 * by side picture is written for each pair. The earlier pictures are not
 * touched.
 */
async function shootAgain() {
  if (ctl) return { ok: false, code: 'usage', message: words.t('Something is already being shot.') };
  if (!lastRun || !pending.main) return { ok: false, code: 'usage', message: words.t('Take some pictures first.') };
  const earlier = lastRun.result;
  const whole = (f) => (path.isAbsolute(f) ? f : path.join(lastRun.folder, f));
  ctl = engine().control();
  const mine = ctl;
  let shooter = null;
  try {
    shooter = makeShooter();
    const result = await engine().run(pending.main.targets, {
      ...lastRun.options, folder: lastRun.folder, shooter, ctl: mine, compare: null, sheet: false, slider: false,
      onProgress: (p) => send('progress', { ...p, fraction: (p.fraction || 0) * 0.9 }),
      onFetch: (info) => send('fetching', fetchNote(info)),
    });
    const key = (s) => [s.input, s.size, s.scheme, s.browser || 'chromium', s.full ? 'full' : 'top'].join('|');
    const was = new Map(earlier.shots.map((s) => [key(s), s]));
    const composites = [];
    const shots = [];
    for (const now of result.shots) {
      const before = was.get(key(now));
      if (!before) { shots.push(now); continue; }
      shots.push({ ...before, pair: 'before' }, { ...now, pair: 'after' });
      const made = await engine().composeCompare({
        before: fs.readFileSync(whole(before.file)), after: fs.readFileSync(whole(now.file)),
        labels: [words.t('Before'), words.t('Now')], scheme: planLib.setScheme([before.scheme, now.scheme]), mode: 'side',
      }, { shooter });
      const stem = path.basename(before.file, path.extname(before.file));
      const written = engine().writeNew(lastRun.folder, `${stem}_compare.png`, made.png);
      composites.push({ kind: 'compare', file: written, bytes: made.png.length, of: [before.file, now.file] });
      send('progress', { stage: 'compose', fraction: 0.9 + 0.1 * (composites.length / result.shots.length), name: written, index: composites.length, total: result.shots.length });
    }
    // The next "take them again" sets its pictures beside these, the latest, not the first run's.
    lastRun = { ...lastRun, result };
    return { ok: true, view: { ...viewOf({ ...result, shots, composites }), again: true } };
  } catch (err) {
    return { ok: false, code: err.cancelled ? 'cancelled' : (err.code || 'failed'), message: plainMessage(err) };
  } finally {
    if (shooter) { try { await shooter.close(); } catch (e) { /* closing twice is safe */ } }
    if (ctl === mine) ctl = null;
  }
}

/*
 * Asking the page about itself, for the window's picking of a part of the page: a picture of the page, and
 * what is at a point or what a selector finds. It loads the page the person chose, the first one, in the
 * same hidden window a shot uses, with the same rules; the page here is never sent a page or an address,
 * only a kind of question, a size and a point or a piece of CSS, all checked below. Nothing is saved
 * except the preview picture, in a folder of its own that goes when the app does.
 */
let previewDir = null;
let previewCount = 0;
let asking = null;   // the question being asked, so Stop can end it

function dropPreviews() {
  if (previewDir) { try { fs.rmSync(previewDir, { recursive: true, force: true }); } catch (e) { /* in use */ } }
  previewDir = null;
}

const finite = (v, max) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;

async function inspectPage(request) {
  const r = request || {};
  if (ctl || asking) return { ok: false, code: 'usage', message: words.t('Something is already being shot.') };
  if (!pending.main) return { ok: false, code: 'usage', message: words.t('Choose a page or type an address first.') };
  const kind = r.kind;
  if (!['preview', 'point', 'selector'].includes(kind)) return { ok: false, code: 'usage', message: words.t('That is not something the page can be asked.') };
  let size; let css = null; let waitSelector = null; let hide = [];
  try {
    hide = hideOf(r.hide);
    size = planLib.parseSize(String(r.size || 'desktop'));
    waitSelector = cssText(r.waitSelector);
    if (kind === 'selector') { css = cssText(r.css); if (!css) throw Object.assign(new Error(words.t('Type a selector first.')), { code: 'usage' }); }
  } catch (err) {
    return { ok: false, code: err.code || 'usage', message: plainMessage(err) };
  }
  if (kind === 'point' && !(finite(r.x, 100000) && finite(r.y, 100000))) return { ok: false, code: 'usage', message: words.t('That is not a place on the page.') };
  const first = pending.main.targets[0];
  const wait = Math.max(1, Math.min(120, Number(r.waitSeconds) || 15));
  const job = {
    id: 'ask', target: { kind: first.kind, url: first.url, file: first.file }, size, scheme: 'light', full: kind === 'preview',
    waitMs: wait * 1000, delayMs: 0, offline: r.offline === undefined ? switches.OFFLINE : !!r.offline, allowLocal: false, allow: [], root: null,
    selector: null, scroll: 0, waitFor: waitSelector ? planLib.waitForSelector(waitSelector) : null, storage: null, session: null, stateOrigin: '', mark: null,
    hide, touch: !!r.touch,
    inspect: kind === 'point' ? { kind, x: r.x, y: r.y } : kind === 'selector' ? { kind, css } : { kind },
  };
  asking = engine().control();
  const mine = asking;
  let shooter = null;
  try {
    shooter = makeShooter();
    const got = await shooter.shoot(job, { ctl: mine });
    if (kind === 'preview') {
      if (!previewDir) previewDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-preview-'));
      const file = path.join(previewDir, `preview-${++previewCount}.png`);
      fs.writeFileSync(file, got.png);
      allowMedia([file]);
      return { ok: true, kind, file, size: size.id, cssWidth: got.cssWidth, cssHeight: got.cssHeight, pxWidth: got.pxWidth, pxHeight: got.pxHeight, truncated: !!got.truncated };
    }
    const seen = got.inspect || {};
    const rect = seen.rect && [seen.rect.x, seen.rect.y, seen.rect.width, seen.rect.height].every((n) => typeof n === 'number' && Number.isFinite(n))
      ? { x: seen.rect.x, y: seen.rect.y, width: seen.rect.width, height: seen.rect.height } : null;
    return {
      ok: true, kind, size: size.id, cssWidth: got.cssWidth,
      none: !!seen.none, bad: !!seen.bad, count: Number.isFinite(seen.count) ? seen.count : 0, rect,
      selector: typeof seen.selector === 'string' ? seen.selector.slice(0, CSS_MAX) : null,
    };
  } catch (err) {
    return { ok: false, code: err.cancelled ? 'cancelled' : (err.code || 'failed'), message: plainMessage(err) };
  } finally {
    if (shooter) { try { await shooter.close(); } catch (e) { /* closing twice is safe */ } }
    if (asking === mine) asking = null;
  }
}

/** Dropped or handed-in paths: the ones that resolve on disk are allowed to be read, and given back. */
function admitPaths(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter((p) => typeof p === 'string');
  allowMedia(list);
  const admitted = list.filter((p) => {
    try { return allowed.has(fs.realpathSync(path.resolve(p))); } catch (err) { return false; }
  });
  if (admitted.length) lastOpenDir = path.dirname(admitted[0]);
  return admitted;
}

/*
 * Exported so test/window.test.cjs can register the same handlers against its
 * own window. Without that the test would be checking a renderer that has
 * nothing to talk to, and would miss a handler going missing here.
 */
function registerHandlers({ argv = process.argv } = {}) {
  // Read before the first window is made. Pages handed in go through the same
  // door a dropped page does, and once the person says Done or Skip the window
  // closes itself (a test keeps it open).
  beltTurn = createTurn({
    app, ipcMain, tool: 'justshots', argv,
    admit: (paths) => admitPaths(paths),
    getWindow: () => win,
    afterAnswer: () => { if (process.env.JUST_TEST_NO_WINDOW !== '1') setTimeout(() => app.quit(), 1500); },
  });

  // Nothing in this app's own windows navigates or opens a second window, so
  // both are refused rather than filtered. The pages being shot are not these:
  // they live in the engine's own private session, which has its own rules, so
  // this guard applies to the default session only and a page that redirects
  // itself is shot where it lands.
  app.on('web-contents-created', (_e, contents) => {
    if (contents.session !== session.defaultSession) return;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e) => e.preventDefault());
  });

  // Dropping a file is the same act of choosing as picking one, so it grants
  // the same permission. The paths can only have come from webUtils in the
  // preload, and allowMedia drops anything that does not resolve on disk.
  ipcMain.handle('admit-dropped', async (_e, paths) => admitPaths(paths));

  ipcMain.handle('reveal', (_e, file) => shell.showItemInFolder(path.resolve(String(file))));

  // Takes no argument on purpose. A handler that accepts a URL and passes it
  // to the operating system hands the page whatever the OS will open, which
  // is a great deal more than a web address. There is one destination and it
  // is written here.
  ipcMain.handle('open-site', () => shell.openExternal('https://ponderdev.com'));

  // The GPL wants its notices readable by whoever has the app, not just by
  // whoever finds the repo, so they open in a local window of their own. Also
  // a local file, also no network.
  ipcMain.handle('open-licences', () => {
    if (licenceWindow && !licenceWindow.isDestroyed()) return licenceWindow.focus();
    licenceWindow = new BrowserWindow({
      width: 720,
      height: 680,
      title: words.t('Licences and credits'),
      ...frame(),
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    dress(licenceWindow);
    licenceWindow.setMenuBarVisibility(false);
    licenceWindow.loadFile(path.join(__dirname, 'renderer', 'licenses.html'));
  });

  /* --- Just Shots's own handlers --------------------------------------- */

  // Choosing pages on this computer, or a list of addresses in a text file.
  // The picker is the one thing that lets the page name a file, so it ends in
  // allowMedia like every other.
  ipcMain.handle('pick-pages', async () => {
    const r = await dialog.showOpenDialog(...(win ? [win] : []), {
      defaultPath: lastOpenDir || undefined,
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: words.t('Web pages and lists'), extensions: ['html', 'htm', 'svg', 'txt', 'list', 'urls'] },
        { name: words.t('Every file'), extensions: ['*'] },
      ],
    });
    if (r.canceled || !r.filePaths.length) return [];
    allowMedia(r.filePaths);
    lastOpenDir = path.dirname(r.filePaths[0]);
    return r.filePaths.map((p) => ({ path: p, name: path.basename(p) }));
  });

  // The page gives lines it typed (web addresses only) and paths it was given
  // by the picker or a drop. Main checks both and keeps what the engine
  // accepted; the page is told only names. Ends as { ok, targets, errors }.
  ipcMain.handle('resolve', (_e, request) => {
    try {
      return resolveRequest(request);
    } catch (err) {
      return { ok: false, code: err.code || 'failed', message: plainMessage(err) };
    }
  });
  ipcMain.handle('forget', (_e, slot) => { pending[slot === 'compare' ? 'compare' : 'main'] = null; return true; });

  // Asks where to save, then takes the pictures. Nothing is written outside
  // the folder chosen, and nothing is overwritten (the engine renames).
  ipcMain.handle('shoot', (_e, request) => shoot(request));
  ipcMain.handle('shoot-again', () => shootAgain());
  ipcMain.handle('cancel', () => { if (ctl) ctl.cancel(); if (asking) asking.cancel(); return true; });
  // The page asks about the first page it chose: a picture of it, what is at a point, what a selector finds.
  ipcMain.handle('inspect-page', (_e, request) => inspectPage(request));
  app.on('will-quit', dropPreviews);
}

// A laptop at 1366x768 has about 728 pixels of height left once the taskbar
// (or the menu bar and Dock) is taken off, so the window, and its minimum, are
// fitted to the work area of the screen it opens on.
function fitToScreen(opts) {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const fit = { ...opts };
  for (const [key, side] of [['width', 'width'], ['height', 'height'], ['minWidth', 'width'], ['minHeight', 'height']]) {
    if (typeof fit[key] === 'number') fit[key] = Math.min(fit[key], area[side]);
  }
  return fit;
}

function createWindow() {
  win = new BrowserWindow({ ...fitToScreen(WINDOW_OPTIONS) });
  dress(win);
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // A Linux AppImage asks once to be in the applications menu, after the
  // page has told main its language so the question is in it.
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => { offerMenuEntry({ app, dialog, win, words }).catch(() => {}); }, 1500);
  });
}

// A test sets JUST_TEST_NO_WINDOW so requiring this file registers the
// handlers without also opening a window. require.main is not this file when
// Electron 43 runs from source (npm start), so it cannot be the guard.
if (process.env.JUST_TEST_NO_WINDOW !== '1') {
  registerHandlers();
  app.whenReady().then(() => {
    serveMedia();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

// The window test builds its own window from WINDOW_OPTIONS and tells main
// about it here, so progress and dialogs go to that window.
function setWindow(w) { win = w; }

// The window test stands in for the engine's browser, or gives it a real one,
// without reaching into this file.
function setEngine(mod, shooterMod) {
  engineModule = mod || null;
  if (shooterMod !== undefined) shooterModule = shooterMod || null;
}

module.exports = {
  turn: () => beltTurn, setWindow, setEngine, registerHandlers, serveMedia, allowMedia, requireAllowed, mediaUrl,
  WINDOW_OPTIONS, MEDIA_SCHEME,
};
