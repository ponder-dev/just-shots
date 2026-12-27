'use strict';
process.env.KIT_NO_EXTERNAL = '1';   // never the person's real browser: the kit's guard records every external open instead

/*
 * BRIDGE, below, is the only per-tool part of this file. Everything else is
 * the shared conformance test and stays identical across the family, so a fix
 * found in one tool is a fix in all of them.
 *
 * Boots the real window offscreen and checks it renders.
 *
 *   env -u ELECTRON_RUN_AS_NODE electron test/window.test.cjs [screenshot.png]
 *
 * This layer exists for what nothing else catches, and every check below is
 * here because something got through without it: a policy that blocked its own
 * stylesheet, a preload that died silently because a sandboxed preload cannot
 * require a local file, a footer that quietly lost its credit, a window
 * background that drifted away from --bg and flashed the wrong color. It also
 * exercises the media scheme, because a protocol handler that will stream any
 * absolute path is a file read primitive dressed up as a convenience, and the
 * only proof it is not one is watching it refuse.
 */

const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const fs = require('node:fs');
// A Linux runner draws with no graphics card, and a run of pictures there takes several times as long.
const SLOW = process.platform === 'linux' ? 4 : 1;

// The real handlers and the real window options, so this checks the window
// main actually builds rather than one written here to make the test pass.
// Set before main is required, so main registers its handlers but leaves the
// window to this test.
process.env.JUST_TEST_NO_WINDOW = '1';
const { fitCheck } = require('../scripts/kit/window-test.cjs');
const main = require('../src/main.cjs');
if (!require('electron').shell.openExternal.kitGuard) throw new Error('shell.openExternal is not guarded, so a click in this test could open the real browser (KIT_NO_EXTERNAL and the kit guard in scripts/kit/window-test.cjs)');
const { dress } = require('../src/kit/window.cjs');
main.registerHandlers();

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
// The screenshot path is the first plain argument after this script. Not
// argv[2]: on a Linux runner a switch such as --no-sandbox goes before the
// script, which would make argv[2] this file and the screenshot land on it.
const self = process.argv.findIndex((a) => a.endsWith('window.test.cjs'));
const shot = process.argv.slice(self + 1).find((a) => !a.startsWith('-'));
const problems = [];
// The family's words. They hold here too: nothing is uploaded (the only requests are plain
// reads of the pages named and what they load) and the person's files are never touched.
const PROMISE = 'Nothing is uploaded, and your originals are never touched.';

/* === THE ONE PER-TOOL PART ===============================================
 * Every key the renderer is allowed to expect, and nothing else is promised.
 * The first five are the standard set and are in every tool. Just Shots's own
 * follow.
 *
 * This is checked in both directions on purpose. A key here and not on the
 * bridge is a renderer calling something that does not exist. A key on the
 * bridge and not here is surface nobody decided to expose.
 * ====================================================================== */
const BRIDGE = [
  'openSite', 'openLicences', 'revealFile', 'admitDropped', 'fileUrl',
  'pickPages', 'resolve', 'forget', 'keepTyped', 'takeTyped', 'shoot', 'shootAgain', 'cancel', 'inspectPage', 'onProgress', 'onFetch',
  // The window's language (the kit's, kit/lang.cjs): main follows it, a wrong translation
  // opens the tool's own issue page, and main reloads the window for a switch.
  'language', 'translationMistake', 'reloadWindow',
  // Your turn in a flow (the kit's, kit/turn.cjs): one object of three functions, not a function itself.
  'turn',
];
const BRIDGE_VALUES = ['version'];

// Its own profile folder, so a window run at the same moment as another
// Electron program (the other tools' tests, a running app) never shares one
// with it: two processes on one profile make the browser crash.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-window-profile-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
// Windows keeps a folder busy for a moment after a file in it closes: try again, and never let tidying end the test.
function tidy(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { /* still in use: the system clears its temp folder */ } }
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* in use */ } });

/* --- checks that do not need a window ---------------------------------- */

function checkWindowOptions() {
  const opts = main.WINDOW_OPTIONS;
  const web = opts.webPreferences || {};
  // The page background is #12131a, and a window that does not match it
  // flashes the old color on launch and shows it around the content while
  // the window is being resized.
  if (String(opts.backgroundColor).toLowerCase() !== '#12131a') {
    problems.push(`window backgroundColor is ${opts.backgroundColor}, should be #12131a`);
  }
  if (web.contextIsolation !== true) problems.push('contextIsolation must be on');
  if (web.nodeIntegration) problems.push('nodeIntegration must be off');
  // The reason the media scheme exists at all. Turning this off to let a
  // local page read local files is not a shortcut, it is removing the wall.
  if (web.webSecurity === false) problems.push('webSecurity is disabled, which the media scheme exists to avoid');
  if (!web.preload) problems.push('no preload, so the page would have no bridge at all');
}

// The two halves of the same color, in two files, which is exactly how they
// came apart last time. Compared rather than assumed.
function checkBackgroundMatchesPalette() {
  // The palette is the kit's (kit/kit.css), not the tool's own stylesheet.
  const file = path.join(RENDERER, 'kit', 'kit.css');
  if (!fs.existsSync(file)) return problems.push('src/renderer/kit/kit.css is missing');
  const declared = (/--bg:\s*(#[0-9a-f]{3,8})/i.exec(fs.readFileSync(file, 'utf8')) || [])[1];
  if (!declared) return problems.push('kit.css does not declare --bg, so the house palette is not there');
  if (declared.toLowerCase() !== String(main.WINDOW_OPTIONS.backgroundColor).toLowerCase()) {
    problems.push(`--bg is ${declared} but the window opens ${main.WINDOW_OPTIONS.backgroundColor}, `
      + 'so the wrong color is painted before the page renders');
  }
}

function checkPolicy() {
  const file = path.join(RENDERER, 'index.html');
  if (!fs.existsSync(file)) return problems.push('src/renderer/index.html is missing');
  const html = fs.readFileSync(file, 'utf8');

  const meta = /<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i.exec(html);
  if (!meta) return problems.push('index.html has no Content-Security-Policy');
  // Matched on the quote it opened with, because a policy is full of the
  // other kind: "default-src 'none'" would otherwise be read as "default-src".
  const policy = (/content=(["'])([\s\S]*?)\1/i.exec(meta[0]) || [])[2] || '';

  if (/script-src[^;]*unsafe-(inline|eval)/i.test(policy)) {
    problems.push('the policy allows inline or eval scripts, which defeats it');
  }
  // No unsafe-inline for styles either. Every visual state has to be a class
  // or a custom property, which is what keeps style attributes out.
  if (/style-src[^;]*unsafe-inline/i.test(policy)) {
    problems.push("the policy allows unsafe-inline styles, so a style attribute would work and the rule would rot");
  }
  // If the page shows local files through the scheme, the policy has to say
  // so or they silently never load.
  const media = /media-src([^;]*)/i.exec(policy) || /default-src([^;]*)/i.exec(policy);
  if (!media || !media[1].includes(`${main.MEDIA_SCHEME}:`)) {
    problems.push(`the policy does not allow ${main.MEDIA_SCHEME}:, so local files will not play. `
      + `Add "media-src 'self' ${main.MEDIA_SCHEME}:;" to the meta in index.html`);
  }

  if (!fs.existsSync(path.join(RENDERER, 'licenses.html'))) {
    problems.push('licenses.html is missing, so the licences window would open on nothing');
  }
}

/* --- the media scheme --------------------------------------------------- */

async function checkMediaScheme() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-test-'));
  const picked = path.join(dir, 'picked.mp4');
  fs.writeFileSync(picked, Buffer.from('0123456789'));
  const stranger = path.join(dir, 'not-picked.mp4');
  fs.writeFileSync(stranger, Buffer.from('secret'));

  try {
    // Only what was chosen is servable, and this is the one place that grants
    // it. Nothing else in the app may add to that set.
    main.allowMedia([picked]);

    const served = await session.defaultSession.fetch(main.mediaUrl(picked));
    if (served.status !== 200) problems.push(`a picked file was not served, got ${served.status}`);
    else if ((await served.text()) !== '0123456789') problems.push('the picked file came back wrong');

    const ranged = await session.defaultSession.fetch(main.mediaUrl(picked), {
      headers: { Range: 'bytes=2-5' },
    });
    if (ranged.status !== 206) problems.push(`byte ranges are not answered, got ${ranged.status}, so scrubbing would crawl`);
    else if ((await ranged.text()) !== '2345') problems.push('a byte range came back with the wrong bytes');

    // The refusals matter more than the successes. A path that was never
    // chosen, a file outside the working directory entirely, and the same
    // forbidden file reached through a traversal that normalises back to it.
    const forbidden = [
      stranger,
      '/etc/hosts',
      path.join(dir, '..', path.basename(dir), 'not-picked.mp4'),
    ];
    for (const file of forbidden) {
      const refused = await session.defaultSession.fetch(main.mediaUrl(file));
      if (refused.status !== 403 && refused.status !== 404) {
        problems.push(`the media scheme served ${file} with ${refused.status}, which makes it a file read primitive`);
      }
    }
  } catch (err) {
    problems.push('media scheme: ' + err.message);
  } finally {
    tidy(dir);
  }
}

/* --- the interface, driven the way a person drives it ------------------- */

/*
 * The whole job against the real engine and pages made here: two pages on
 * this computer dropped on the window, phone and desktop, light and dark, the
 * pictures on disk and shown, one picture opened full size; the same address
 * at two sizes of whole page; two lists compared; the same pages taken again
 * and set beside the first; a page that never settles (it says so); a page
 * that is not there; a shot that is stopped; and the refusals in main. The
 * file pickers cannot be driven offscreen, so dialog.showOpenDialog answers
 * with what this test chose. Every page is made here and served from a local
 * server this test starts and stops. No test here touches the internet.
 */
const { dialog } = require('electron');
const http = require('node:http');

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngWidth = (file) => fs.readFileSync(file).readUInt32BE(16);
const pngHeight = (file) => fs.readFileSync(file).readUInt32BE(20);

const PAGE = (title, body = '', extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{margin:0;font:28px/1.4 sans-serif;background:#fff;color:#111}
@media (prefers-color-scheme: dark){body{background:#101018;color:#eee}}
.tall{height:2600px;background:linear-gradient(#ffffff00,#0088ff)}
@media (max-width: 500px){h1{color:#d00}}</style>${extra}</head>
<body><h1>${title}</h1>${body}<div class="tall"></div></body></html>`;

async function checkTheWindow(win) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-window-')));
  const cdp = win.webContents.debugger;
  cdp.attach('1.3');

  // Pages on this computer: two, and a list that names one of them and an address.
  const site = path.join(base, 'site');
  fs.mkdirSync(site);
  fs.writeFileSync(path.join(site, 'home.html'), PAGE('Home'));
  fs.writeFileSync(path.join(site, 'about.html'), PAGE('About us'));
  const notes = path.join(base, 'notes.bin');
  fs.writeFileSync(notes, Buffer.from([0, 1, 2, 3]));

  // A tiny local server standing in for the internet: records every request.
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    const html = (b) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(b); };
    if (req.url === '/v1') html(PAGE('Pricing, version one', '<p>Three plans.</p>'));
    else if (req.url === '/v2') html(PAGE('Pricing, version two', '<p>Four plans, and a new look.</p>'));
    else if (req.url === '/hang') html(PAGE('Never settles', '<p>Waiting on something.</p>', '<script>fetch("/forever").catch(()=>{})</script>'));
    else if (req.url === '/broken') html(PAGE('Broken page', '<p>Looks fine.</p><img src="/missing.png" width="10" height="10">', '<link rel="stylesheet" href="/missing.css"><script>console.error("the page logged a problem"); setTimeout(function () { throw new Error("the page threw"); }, 20);</script>'));
    else if (req.url === '/forever') { /* never answers */ }
    else if (req.url === '/slow') { /* never answers: a shot that can be stopped */ }
    else { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('no'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  let out = path.join(base, 'saved');
  fs.mkdirSync(out);
  const newOut = (name) => { out = path.join(base, name); fs.mkdirSync(out); return out; };
  let pickFiles = [];
  dialog.showOpenDialog = async (...args) => {
    const opts = args[args.length - 1] || {};
    if ((opts.properties || []).includes('openDirectory')) return { canceled: false, filePaths: [out] };
    return { canceled: !pickFiles.length, filePaths: pickFiles };
  };

  const drop = async (paths) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test, tries = 300) => js(`(async () => { for (let i = 0; i < ${tries * SLOW}; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const click = (sel) => js(`${q(sel)}.click()`);
  const viewIs = (name, tries) => until(`document.getElementById('app').dataset.view === ${JSON.stringify(name)}`, tries);
  const setValue = (sel, value) => js(`(() => { const n = ${q(sel)}; n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const snap = async (name) => {
    if (process.env.JUSTSHOTS_TRACE) console.log('step', name);
    if (!process.env.JUSTSHOTS_SHOTS) return;
    fs.mkdirSync(process.env.JUSTSHOTS_SHOTS, { recursive: true });
    await new Promise((r) => setTimeout(r, 350));
    fs.writeFileSync(path.join(process.env.JUSTSHOTS_SHOTS, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
  const runFolder = () => { const d = files(out).filter((n) => /^shots( \d+)?$/.test(n)); return d.length ? path.join(out, d[d.length - 1]) : null; };
  const pressed = (sel) => js(`[...document.querySelectorAll(${JSON.stringify(sel)} + ' button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.value)`);
  const choose = async (sizes) => {
    for (const id of ['phone', 'tablet', 'desktop', 'wide']) {
      const on = (await pressed('#sizes')).includes(id);
      if (on !== sizes.includes(id)) await click(`#sizes [data-value="${id}"]`);
    }
  };
  // Back to typing from the row of pages that are in, then a new set typed in.
  const typeIn = async (text) => {
    if (await js(`${q('#start')}.classList.contains('landed')`)) {
      await click('#change-pages');
      await until(`!${q('#start')}.classList.contains('landed')`, 30);
    }
    await setValue('#lines', text);
    await click('#lines-go');
    await until(`${q('#start')}.classList.contains('landed')`, 50);
  };
  const results = async () => {
    await until(`[...document.querySelectorAll('.sh-shot img')].every((i) => i.complete)`, 100);
    return resultsNow();
  };
  const resultsNow = () => js(`({ view: document.getElementById('app').dataset.view, tiles: [...document.querySelectorAll('.sh-shot')].map((t) => ({ kind: t.dataset.kind, file: t.dataset.file, loaded: t.querySelector('img').complete && t.querySelector('img').naturalWidth > 0, flags: [...t.querySelectorAll('.sh-flag')].map((f) => f.textContent) })), notes: [...document.querySelectorAll('#result-notes li')].map((n) => n.textContent), title: document.querySelector('#run .k-run-done-title') && document.querySelector('#run .k-run-done-title').textContent })`);

  try {
    // Before anything is in: the start screen and nothing else.
    const pkgVersion = require('../package.json').version;
    const versionLabel = /-/.test(pkgVersion) ? `${pkgVersion.split('-')[0]} (pre-release)` : pkgVersion;
    const first = await js(`(() => ({
      name: ${q('#start h1')}.firstChild.textContent,
      version: ${q('#start .k-version')}.textContent,
      choose: ${q('#choose-pages')}.textContent,
      lines: !!${q('#lines')},
      go: ${q('#lines-go')}.textContent,
      setupVisible: !!${q('#setup')}.offsetParent,
      results: !document.getElementById('results').hidden,
    }))()`);
    if (first.name !== 'Just Shots' || first.version !== versionLabel) problems.push(`the start screen's name and version are wrong: ${first.name} / ${first.version}`);
    if (!first.lines || first.setupVisible || first.results) problems.push('before anything is in, only the start screen should show: ' + JSON.stringify(first));
    if (first.choose !== 'Choose pages or a list' || first.go !== 'Continue') problems.push('the start words are wrong: ' + JSON.stringify(first));
    await snap('01-start');

    // Nothing typed: it says so and goes nowhere.
    await click('#lines-go');
    const empty = await js(`${q('#start .k-error')}.textContent`);
    if (!/address/i.test(empty)) problems.push('an empty box should say so: ' + empty);

    // Lines that are not web addresses are refused in words, and nothing comes in.
    await setValue('#lines', '/etc/hosts\nftp://example.com/\njavascript:alert(1)');
    await click('#lines-go');
    await until(`${q('#start .k-error')}.textContent !== ''`, 30);
    const notWeb = await js(`${q('#start .k-error')}.textContent`);
    if (!/web address|http/i.test(notWeb) || await js(`${q('#start')}.classList.contains('landed')`)) problems.push('lines that are not web addresses should be refused: ' + notWeb);

    // A file that is not a page or a list.
    await drop([notes]);
    await until(`${q('#start .k-error')}.textContent !== '' || ${q('#start')}.classList.contains('landed')`, 30);
    const binary = await js(`${q('#start .k-error')}.textContent || 'landed'`);
    if (binary === 'landed') {
      // A list of nothing readable is still a list: it must come in empty-handed.
      problems.push('a binary file should not give pages');
      await click('#change-pages');
    }

    // Two pages dropped on the window.
    await drop([path.join(site, 'home.html'), path.join(site, 'about.html')]);
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    const landed = await js(`({ name: ${q('#start .k-file-name')}.textContent, setup: !${q('#setup')}.hidden, list: [...document.querySelectorAll('#targets .k-row-name')].map((n) => n.textContent), note: ${q('#note')}.textContent, go: ${q('#go')}.disabled })`);
    if (landed.name !== '2 pages' || !landed.setup || landed.list.join(',') !== 'home,about') problems.push('two dropped pages should land as two: ' + JSON.stringify(landed));
    if (landed.go || !/pictures/.test(landed.note)) problems.push('with pages in, the button should be ready and say how many pictures: ' + JSON.stringify(landed));
    await snap('02-pages-in');

    // The choices change the count, and a custom size is checked.
    await choose(['phone', 'desktop']);
    await click('#scheme [data-value="both"]');
    const count = await js(`${q('#note')}.textContent`);
    if (!/^8 pictures will be taken\. A contact sheet will be made\./.test(count)) problems.push('2 pages, 2 sizes, light and dark should say 8 pictures and a contact sheet: ' + count);
    await setValue('#custom-size', '50x50');
    await click('#add-size');
    const tooSmall = await js(`${q('#size-error')}.textContent`);
    if (!/between 200 and 4000/.test(tooSmall)) problems.push('a size that is too small should be refused in words: ' + tooSmall);
    await setValue('#custom-size', '600x400@2');
    await click('#add-size');
    const added = await pressed('#sizes');
    if (!added.includes('600x400@2')) problems.push('a size of your own should be added and chosen: ' + added);
    await click('#sizes [data-value="600x400@2"]');
    await choose(['phone', 'desktop']);
    await snap('03-choices');

    // Take them. The folder dialog answers with the folder this test made.
    await click('#go');
    await until(`document.getElementById('run').dataset.state === 'working' || document.getElementById('app').dataset.view === 'results'`, 100);
    await snap('04-working');
    await viewIs('results', 400);
    const done1 = await results();
    const folder1 = runFolder();
    if (!folder1) { problems.push('no folder was made for the run'); return; }
    const made1 = files(folder1).filter((n) => !n.startsWith('.'));
    const expect1 = ['about_desktop_dark.png', 'about_desktop_light.png', 'about_phone_dark.png', 'about_phone_light.png', 'contact-sheet.png', 'home_desktop_dark.png', 'home_desktop_light.png', 'home_phone_dark.png', 'home_phone_light.png'];
    if (made1.join(',') !== expect1.join(',')) problems.push('the files in the run folder are wrong: ' + made1.join(', '));
    if (files(folder1).some((n) => n.startsWith('.'))) problems.push('a part file was left behind: ' + files(folder1));
    for (const n of made1) if (!fs.readFileSync(path.join(folder1, n)).subarray(0, 8).equals(PNG_SIGNATURE)) problems.push(n + ' is not a PNG');
    if (made1.includes('home_phone_light.png') && pngWidth(path.join(folder1, 'home_phone_light.png')) !== 1170) problems.push('the phone picture should be 390 wide at 3x, 1170 pixels: ' + pngWidth(path.join(folder1, 'home_phone_light.png')));
    if (made1.includes('home_desktop_light.png') && pngWidth(path.join(folder1, 'home_desktop_light.png')) !== 1440) problems.push('the desktop picture should be 1440 pixels wide');
    if (made1.includes('home_desktop_light.png') && made1.includes('home_desktop_dark.png')
      && fs.readFileSync(path.join(folder1, 'home_desktop_light.png')).equals(fs.readFileSync(path.join(folder1, 'home_desktop_dark.png')))) problems.push('dark and light came out the same, so the colour scheme was not applied');
    if (done1.tiles.filter((t) => t.kind === 'shot').length !== 8 || done1.tiles.filter((t) => t.kind === 'sheet').length !== 1) problems.push('the results should show 8 pictures and a contact sheet: ' + JSON.stringify(done1.tiles.map((t) => t.kind)));
    if (done1.tiles.some((t) => !t.loaded)) problems.push('a picture in the results did not load: ' + JSON.stringify(done1.tiles.filter((t) => !t.loaded)));
    if (!/9 pictures saved/.test(done1.title || '')) problems.push('the done line is wrong: ' + done1.title);
    if (!/Every page loaded/.test(done1.notes.join('|'))) problems.push('a clean run should say there is nothing to look into: ' + done1.notes);
    const nothingElse = files(site).join(',') === 'about.html,home.html';
    if (!nothingElse) problems.push('the pages folder should be as it was: ' + files(site));
    await snap('05-results');

    // One picture full size, then closed.
    if (process.env.JUSTSHOTS_TRACE) console.log('step opening big');
    await click('.sh-shot[data-kind="shot"] .sh-pic');
    const picked = await js(`({ name: ${q('#stage-name')}.textContent, loaded: ${q('#stage-pic img')}.naturalWidth > 0, current: document.querySelectorAll('.sh-shot[aria-current="true"]').length })`);
    if (!/\.png$/.test(picked.name) || !picked.loaded || picked.current !== 1) problems.push('a thumbnail should show that picture large on the right: ' + JSON.stringify(picked));
    // The picture is looked at in a box that fills its width, zooms, and is dragged about.
    const view = () => js(`(() => { const box = ${q('#stage-pic')}; const img = box.querySelector('img'); const r = img.getBoundingClientRect(); return { boxW: box.clientWidth, boxH: box.clientHeight, imgW: r.width, imgH: r.height, nat: img.naturalWidth, left: img.offsetLeft, sl: box.scrollLeft, st: box.scrollTop, sw: box.scrollWidth, sh: box.scrollHeight, pct: ${q('#stage-zoom-pct')}.textContent, grab: getComputedStyle(box).cursor, device: img.parentElement.dataset.device || '', frameW: img.parentElement.getBoundingClientRect().width, frameLeft: img.parentElement.getBoundingClientRect().left - box.getBoundingClientRect().left, size: ${q('#stage-size')}.textContent }; })()`);
    const near = (a, b, d = 1.5) => Math.abs(a - b) <= d;
    const v0 = await view();
    // The first picture is a phone: labelled with its size, and shown framed as a phone at the size a phone shows a page.
    if (v0.size !== 'Phone, 390 by 844, light' || v0.device !== 'phone') problems.push('a phone picture should be labelled with its size and framed as a phone: ' + JSON.stringify(v0));
    if (!near(v0.imgW, Math.min(v0.nat / 3, v0.boxW - 40), 1.5) || v0.pct !== Math.round(v0.imgW / v0.nat * 100) + '%' || v0.frameW <= v0.imgW || !near(v0.frameLeft, (v0.boxW - v0.frameW) / 2, 3) || v0.sh <= v0.boxH + 1) problems.push('a phone picture should sit centred in its frame at 390 wide, with the box scrolling down: ' + JSON.stringify(v0));
    const tileLabels = await js(`[...document.querySelectorAll('.sh-shot[data-kind="shot"] .sh-title')].map((n) => n.textContent)`);
    if (!tileLabels.includes('Phone, 390 by 844, light') || !tileLabels.includes('Desktop, 1440 by 900, dark')) problems.push('each picture should be labelled with its size in words: ' + JSON.stringify(tileLabels));
    await snap('05b-fit-width');
    await click('#stage-zoom-in');
    const v1 = await view();
    if (!(v1.imgW > v0.imgW * 1.1) || v1.pct !== Math.round(v1.imgW / v1.nat * 100) + '%' || v1.pct === v0.pct) problems.push('zoom in should make the picture larger and say the new percent: ' + JSON.stringify([v0, v1]));
    await click('#stage-zoom-out');
    const v1b = await view();
    if (!near(v1b.imgW, v0.imgW, 3)) problems.push('zoom out should undo zoom in: ' + JSON.stringify([v0, v1b]));
    // Ctrl and the wheel zoom about the pointer: the spot under it stays under it.
    const spot = await js(`(() => { const box = ${q('#stage-pic')}; const r = box.getBoundingClientRect(); const img = box.querySelector('img'); const ir = img.getBoundingClientRect(); const x = r.left + r.width * 0.5, y = r.top + r.height * 0.6; const before = { fx: (x - ir.left) / ir.width, fy: (y - ir.top) / ir.height }; box.dispatchEvent(new WheelEvent('wheel', { deltaY: -240, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true })); const nr = img.getBoundingClientRect(); return { before, after: { fx: (x - nr.left) / nr.width, fy: (y - nr.top) / nr.height }, grew: nr.width / ir.width }; })()`);
    if (!(spot.grew > 1.1) || !near(spot.before.fx, spot.after.fx, 0.02) || !near(spot.before.fy, spot.after.fy, 0.02)) problems.push('Ctrl and the wheel should zoom about the pointer: ' + JSON.stringify(spot));
    const noCtrl = await js(`(() => { const box = ${q('#stage-pic')}; const w = box.querySelector('img').getBoundingClientRect().width; const ev = new WheelEvent('wheel', { deltaY: -240, bubbles: true, cancelable: true }); box.dispatchEvent(ev); return { same: box.querySelector('img').getBoundingClientRect().width === w, prevented: ev.defaultPrevented }; })()`);
    if (!noCtrl.same || noCtrl.prevented) problems.push('the wheel alone should scroll, not zoom: ' + JSON.stringify(noCtrl));
    // Dragging pans a picture bigger than the box.
    const v2 = await view();
    if (v2.sw <= v2.boxW + 1) problems.push('zoomed in, the picture should be wider than the box: ' + JSON.stringify(v2));
    const drag = await js(`(() => { const box = ${q('#stage-pic')}; box.scrollLeft = 60; box.scrollTop = 200; const a = { l: box.scrollLeft, t: box.scrollTop }; const r = box.getBoundingClientRect(); const x = r.left + 100, y = r.top + 100; const fire = (type, dx, dy) => box.dispatchEvent(new PointerEvent(type, { pointerId: 7, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerType: 'mouse', clientX: x + dx, clientY: y + dy, bubbles: true, cancelable: true })); fire('pointerdown', 0, 0); fire('pointermove', -50, -40); const mid = { cls: box.classList.contains('sh-grabbing'), l: box.scrollLeft, t: box.scrollTop }; fire('pointerup', -50, -40); return { a, mid, end: box.classList.contains('sh-grabbing') }; })()`);
    if (drag.mid.l !== drag.a.l + 50 || drag.mid.t !== drag.a.t + 40 || !drag.mid.cls || drag.end) problems.push('dragging should move the scroll position the other way: ' + JSON.stringify(drag));
    await snap('05c-zoomed');
    // Keys: + and - zoom, 0 fits the width, the arrows scroll.
    const keys = await js(`(() => { const box = ${q('#stage-pic')}; const w = () => box.querySelector('img').getBoundingClientRect().width; const key = (k) => box.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); const a = w(); key('+'); const b = w(); key('-'); key('-'); const c = w(); key('0'); const d = w(); return { a, b, c, d, tab: box.tabIndex }; })()`);
    if (!(keys.b > keys.a) || !(keys.c < keys.a) || !near(keys.d, v0.imgW, 3) || keys.tab !== 0) problems.push('+ and - should zoom and 0 should fit the width: ' + JSON.stringify(keys));
    await click('#stage-zoom-in'); await click('#stage-zoom-in');
    await click('#stage-fit');
    const v3 = await view();
    if (!near(v3.imgW, v0.imgW, 3) || v3.pct !== v0.pct) problems.push('Fit width should bring back the first view: ' + JSON.stringify([v0, v3]));
    // A desktop picture fills the width of the box, and in a box wider than itself is not made bigger than it is, and sits in the middle, with no device frame.
    await click('.sh-shot[data-file="home_desktop_light.png"] .sh-pic');
    await new Promise((r) => setTimeout(r, 300));
    const dk = await view();
    if (dk.device || dk.size !== 'Desktop, 1440 by 900, light' || !near(dk.imgW, Math.min(dk.nat, dk.boxW)) || dk.pct !== Math.round(dk.imgW / dk.nat * 100) + '%') problems.push('a desktop picture should open filling the box width with no frame: ' + JSON.stringify(dk));
    await snap('05e-desktop');
    await js(`${q('#stage')}.style.width = '2200px'`);
    await new Promise((r) => setTimeout(r, 600));
    const wide = await view();
    if (!near(wide.imgW, wide.nat, 1) || wide.pct !== '100%' || !near(wide.left, (wide.boxW - wide.imgW) / 2, 2)) problems.push('fit width should not make a picture bigger than it is, and should centre it: ' + JSON.stringify(wide));
    await snap('05d-wide-box');
    await js(`${q('#stage')}.style.width = ''`);
    await click('.sh-shot[data-file="home_phone_light.png"] .sh-pic');
    await new Promise((r) => setTimeout(r, 400));
    await click('#stage-open');
    await until(`${q('#big')}.open`, 30);
    const big = await js(`({ open: ${q('#big')}.open, name: ${q('#big-name')}.textContent, loaded: ${q('#big img')}.naturalWidth > 0, slider: !${q('#big-slider')}.hidden })`);
    if (!big.open || !big.loaded || big.slider || !/\.png$/.test(big.name)) problems.push('a picture should open full size: ' + JSON.stringify(big));
    await snap('06-big');
    await click('#big-close');

    // The same pages taken again and set beside the first: the same address at two times.
    await click('#again-compare');
    await viewIs('results', 400);
    const again = await results();
    const made2 = files(folder1).filter((n) => !n.startsWith('.'));
    for (const n of ['home_phone_light 2.png', 'home_phone_light_compare.png']) if (!made2.includes(n)) problems.push(`taking them again should add ${n}: ${made2.join(', ')}`);
    for (const n of made1) if (!fs.readFileSync(path.join(folder1, n)).subarray(0, 8).equals(PNG_SIGNATURE)) problems.push('an earlier picture was damaged: ' + n);
    if (again.tiles.filter((t) => t.kind === 'compare').length !== 8) problems.push('each of the 8 pairs should be set side by side: ' + again.tiles.filter((t) => t.kind === 'compare').length);
    if (!/^Done\. 16 pictures saved\.$/.test(again.title || '')) problems.push('taking them again wrote 8 new pictures and 8 side-by-side ones, and the done line should say 16, not count the earlier ones: ' + again.title);
    await snap('07-again');
    // A second "take them again" sets its pictures beside the latest ones, not the first run's.
    await click('#again-compare');
    await viewIs('results', 400);
    await results();
    const made2b = files(folder1).filter((n) => !n.startsWith('.'));
    for (const n of ['home_phone_light 3.png', 'home_phone_light 2_compare.png']) if (!made2b.includes(n)) problems.push(`a second take-again should pair with the latest pictures and add ${n}: ${made2b.join(', ')}`);
    await click('.sh-shot[data-kind="compare"] .sh-pic');
    await js(`${q('#stage-slider')}.click()`);
    const sliding = await js(`({ range: !!${q('#stage .sh-slider-range')}, cut: getComputedStyle(${q('#stage .sh-slider-over')}).clipPath, label: ${q('#stage-slider')}.textContent })`);
    if (!sliding.range || sliding.label !== 'Side by side') problems.push('the pair should slide: ' + JSON.stringify(sliding));
    await snap('08-slider');
    await click('#stage-open');
    await until(`${q('#big')}.open`, 30);
    const bigPair = await js(`!${q('#big-slider')}.hidden`);
    if (!bigPair) problems.push('a pair opened full size should offer the slider');
    await click('#big-close');

    // Back to the choices, and two lists compared (addresses on the local server).
    await click('#change-settings');
    await viewIs('setup', 30);
    await typeIn(`${origin}/v1`);
    const typedIn = await js(`${q('#start .k-file-name')}.textContent + '|' + [...document.querySelectorAll('#targets .k-row-name')].length`);
    if (!/^1 page\|/.test(typedIn)) problems.push('a typed address should land as one page: ' + typedIn);
    await choose(['tablet']);
    await click('#scheme [data-value="light"]');
    await click('#compare-on');
    await setValue('#compare-text', `${origin}/v2\n${origin}/v1`);
    await until(`/to compare with/.test(${q('#compare-state')}.textContent)`, 40);
    const mismatch = await js(`({ say: ${q('#compare-state')}.textContent, note: ${q('#note')}.textContent, go: ${q('#go')}.disabled })`);
    if (!/They need to match/.test(mismatch.say) || !mismatch.go) problems.push('two other versions for one page should not match: ' + JSON.stringify(mismatch));
    await setValue('#compare-text', `${origin}/v2`);
    await until(`/one for each/.test(${q('#compare-state')}.textContent)`, 40);
    const ready = await js(`({ say: ${q('#compare-state')}.textContent, note: ${q('#note')}.textContent, go: ${q('#go')}.disabled })`);
    if (ready.go || !/2 pictures will be taken\. 1 side by side picture will be made\./.test(ready.note)) problems.push('a matching pair should be ready, and counted: ' + JSON.stringify(ready));
    await setValue('#label-a', '7 out');
    await setValue('#label-b', '14 out');
    await snap('09-compare-setup');
    newOut('saved-compare');
    await click('#go');
    await viewIs('results', 400);
    const cmp = await results();
    const folder2 = runFolder();
    const made3 = files(folder2).filter((n) => !n.startsWith('.'));
    if (!made3.some((n) => /_compare\.png$/.test(n)) || made3.filter((n) => /_7-out_|_14-out_/.test(n)).length < 2) problems.push('a compared pair should give two pictures named by the labels given, and one side by side: ' + made3.join(', '));
    if (cmp.tiles.filter((t) => t.kind === 'compare').length !== 1) problems.push('the results should show the side by side picture: ' + JSON.stringify(cmp.tiles.map((t) => t.kind)));
    await snap('10-compare-results');
    const hidden = await js(`${q('#again-compare')}.hidden`);
    if (!hidden) problems.push('taking a compared run again to compare makes no sense, so the button should be hidden');

    // A page that never settles: it stops waiting, takes the picture, and says so.
    await click('#change-settings');
    await click('#compare-on');
    await typeIn(`${origin}/hang`);
    await choose(['desktop']);
    newOut('saved-hang');
    await js(`(() => { const w = ${q('#wait')}; w.value = '8'; w.dispatchEvent(new Event('change')); })()`);
    await click('#go');
    await viewIs('results', 600);
    const hang = await results();
    if (!hang.tiles.some((t) => t.flags.some((f) => /Stopped waiting after \d+ seconds/.test(f)))) problems.push('a page that never settles should say it stopped waiting: ' + JSON.stringify(hang.tiles));
    if (!hang.notes.some((n) => /stopped waiting/i.test(n))) problems.push('the notes should say it stopped waiting: ' + hang.notes);
    await snap('11-gave-up');

    // A page that is broken but drew: the picture says what the page got wrong, in words.
    await click('#change-settings');
    await typeIn(`${origin}/broken`);
    newOut('saved-broken');
    await click('#go');
    await viewIs('results', 600);
    const broken = await results();
    if (!broken.tiles.some((t) => t.flags.some((f) => /The page raised 2 errors\. The first: /.test(f)))) problems.push('a page that raised errors should say so under its picture: ' + JSON.stringify(broken.tiles));
    if (!broken.tiles.some((t) => t.flags.some((f) => /2 things the page asked for did not load \(the first: missing\.\w+, answered 404\)/.test(f)))) problems.push('a page whose files did not load should say so under its picture: ' + JSON.stringify(broken.tiles));
    if (!broken.notes.some((n) => /errors came from the page/.test(n)) || !broken.notes.some((n) => /requests made by .* failed or answered an error/.test(n))) problems.push('the notes should say the page raised errors and had failed requests: ' + broken.notes);
    await snap('11b-broken-page');

    // A page that is not there fails in words.
    const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
    const deadPort = dead.address().port; await new Promise((r) => dead.close(r));
    await click('#change-settings');
    await typeIn(`http://127.0.0.1:${deadPort}/`);
    newOut('saved-dead');
    await click('#go');
    await until(`document.getElementById('run').dataset.state === 'failed' || document.getElementById('app').dataset.view === 'results'`, 400);
    await new Promise((r) => setTimeout(r, 300));
    const failedState = await js(`({ state: document.getElementById('run').dataset.state, say: ${q('#run .k-error')}.textContent, notes: [...document.querySelectorAll('#result-notes li')].map((n) => n.textContent) })`);
    if (failedState.state !== 'failed' || failedState.say.length < 10) problems.push('a page that is not there should fail in words: ' + JSON.stringify(failedState));
    await snap('12-failed');
    await click('#retry');
    await until(`document.getElementById('run').dataset.state !== 'working'`, 400);

    // A shot that never gets an answer can be stopped, and nothing half-written is left.
    await js(`document.getElementById('app').dataset.view = 'setup'`);
    await typeIn(`${origin}/slow`);
    newOut('saved-slow');
    await js(`(() => { const w = ${q('#wait')}; w.value = '60'; w.dispatchEvent(new Event('change')); })()`);
    await click('#go');
    await until(`document.getElementById('run').dataset.state === 'working'`, 100);
    await new Promise((r) => setTimeout(r, 1200));
    await click('#cancel');
    await viewIs('setup', 100);
    const stopped = await js(`${q('#note')}.textContent`);
    if (!/Stopped/.test(stopped)) problems.push('stopping should say so: ' + stopped);
    for (const d of files(out)) if (files(path.join(out, d)).some((n) => n.startsWith('.'))) problems.push('a part file was left in ' + d);

    // What main refuses, whatever the page asks.
    const ask = (call, arg) => js(`window.justshots.${call}(${JSON.stringify(arg)}).then((r) => JSON.stringify(r), (e) => 'threw: ' + e.message)`);
    const notChosen = JSON.parse(await ask('resolve', { files: ['/etc/hosts'] }));
    if (notChosen.targets && notChosen.targets.length) problems.push('main read a file the page never chose: ' + JSON.stringify(notChosen));
    for (const bad of ['file:///etc/hosts', '/etc/hosts', './home.html', 'ftp://example.com/', 'javascript:alert(1)', 'http://user:pass@127.0.0.1/', 'data:text/html,hi']) {
      const r = JSON.parse(await ask('resolve', { text: bad }));
      if (r.targets && r.targets.length) problems.push('a line that is not a plain web address was taken: ' + bad + ' -> ' + JSON.stringify(r.targets));
    }
    await ask('resolve', { text: '' });
    const noPages = JSON.parse(await ask('shoot', { sizes: ['desktop'] }));
    if (noPages.ok) problems.push('shooting with nothing chosen should not work');
    await ask('resolve', { text: `${origin}/v1` });
    const badSize = JSON.parse(await ask('shoot', { sizes: ['10x10'] }));
    if (badSize.ok || !/between 200 and 4000/.test(badSize.message || '')) problems.push('a size that is wrong should be refused in words: ' + JSON.stringify(badSize));
    const nothingAgain = JSON.parse(await ask('shootAgain'));
    void nothingAgain;

    // Only the pages named were asked for.
    const unique = [...new Set(asked)].sort();
    const allowedPaths = ['/broken', '/forever', '/hang', '/missing.css', '/missing.png', '/slow', '/v1', '/v2'];
    const stray = unique.filter((u) => !allowedPaths.includes(u));
    if (stray.length) problems.push('something else was asked for from the server: ' + stray.join(', '));
    if (files(site).join(',') !== 'about.html,home.html') problems.push('the pages folder should be as it was: ' + files(site));
  } catch (err) {
    problems.push('driving the window: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* already detached */ }
    server.closeAllConnections && server.closeAllConnections();
    await new Promise((r) => server.close(r));
    tidy(base);
  }
}



/* --- the layout: two panes, the one button always in reach, the folder names, the offline box -- */

async function checkLayout(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test, tries = 300) => js(`(async () => { for (let i = 0; i < ${tries * SLOW}; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const click = (sel) => js(`${q(sel)}.click()`);
  const cdp = win.webContents.debugger;
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-layout-')));
  const site = path.join(base, 'site');
  fs.mkdirSync(site);
  fs.writeFileSync(path.join(site, 'home.html'), PAGE('Home'));
  fs.writeFileSync(path.join(site, 'about.html'), PAGE('About us'));
  const saved = path.join(base, 'saved');
  fs.mkdirSync(saved);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saved] });
  const drop = async (paths) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  };
  const setValue = (sel, value) => js(`(() => { const n = ${q(sel)}; n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const rect = (sel) => js(`(() => { const r = ${q(sel)}.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; })()`);
  const resize = async (w, h) => { win.setContentSize(w, h); await new Promise((r) => setTimeout(r, 400)); };
  const only = async (list) => { for (const id of ['phone', 'tablet', 'desktop', 'wide']) { const on = await js(`${q(`#sizes [data-value="${id}"]`)}.getAttribute('aria-pressed') === 'true'`); if (on !== list.includes(id)) await click(`#sizes [data-value="${id}"]`); } };
  try {
    cdp.attach('1.3');
    await js(`window.localStorage.clear()`);
    win.webContents.reload();
    await until(`!!${q('#lines')}`, 50);
    await resize(1280, 800);

    // Nothing chosen: the start screen alone, centred, no second pane.
    const start = await js(`({ pane: !!${q('#pane')}.offsetParent, foot: !!${q('#foot')}.offsetParent, zone: !!${q('.k-zone')}.offsetParent })`);
    if (start.pane || start.foot || !start.zone) problems.push('before anything is in, only the start screen should show: ' + JSON.stringify(start));

    await drop([path.join(site, 'home.html'), path.join(site, 'about.html')]);
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    await only(['phone', 'desktop']);

    for (const [w, h] of [[1280, 800], [1600, 1000]]) {
      await resize(w, h);
      const side = await rect('.sh-side');
      const pane = await rect('#pane');
      const go = await rect('#go');
      const inner = await js(`({ w: innerWidth, h: innerHeight, appScrolls: document.getElementById('app').scrollHeight > document.getElementById('app').clientHeight + 1, input: ${q('#start .k-file')}.getBoundingClientRect().top < ${q('#sizes')}.getBoundingClientRect().top })`);
      if (!(pane.left >= side.right && Math.abs(side.width - 360) < 2)) problems.push(`${w}x${h}: the left column should be 360 wide with the pictures beside it: ` + JSON.stringify({ side, pane }));
      if (go.top < 0 || go.bottom > inner.h) problems.push(`${w}x${h}: the main button is off the screen: ` + JSON.stringify(go));
      if (inner.appScrolls) problems.push(`${w}x${h}: the page itself scrolls; each pane should scroll on its own`);
      if (!inner.input) problems.push(`${w}x${h}: the input row should come before the choices`);
    }
    // Below 900 wide it stacks: the pictures under the choices, the button still in reach.
    await resize(860, 800);
    const stackedSide = await rect('.sh-side-scroll');
    const stackedPane = await rect('#pane');
    const stackedGo = await rect('#go');
    if (!(stackedPane.top >= stackedSide.bottom - 1 && Math.abs(stackedPane.left - stackedSide.left) < 40)) problems.push('at 860 wide the pictures should stack under the choices: ' + JSON.stringify({ stackedSide, stackedPane }));
    if (stackedGo.bottom > 800 || stackedGo.top < 0) problems.push('at 860 wide the main button should stick to the window\'s foot: ' + JSON.stringify(stackedGo));
    await resize(1280, 800);

    // The plan before a run: what will be made, and the choices in tabs.
    const plan = await js(`({ files: [...document.querySelectorAll('#plan-pages .sh-plan-item figcaption')].map((n) => n.textContent), count: ${q('#plan-count')}.textContent, sizes: [...document.querySelectorAll('#sizes [aria-pressed="true"]')].map((b) => b.textContent.trim()).join(', '), look: ${q('#scheme [aria-pressed="true"]')}.textContent.trim() + ', ' + ${q('input[name="where"]:checked')}.value, fetched: ${q('#fetched')}.textContent, shown: !!${q('#plan')}.offsetParent })`);
    if (!plan.shown || plan.files.join(',') !== 'home_phone_light.png,home_desktop_light.png,about_phone_light.png,about_desktop_light.png,contact-sheet.png' || plan.count !== '5 files') problems.push('before a run the right pane should show what will be made: ' + JSON.stringify(plan));
    if (!/^Phone.*, Desktop/.test(plan.sizes) || plan.look !== 'Light, screen') problems.push('the chosen sizes and look should be pressed: ' + JSON.stringify(plan));
    if (plan.fetched !== 'Read from this computer. Nothing was fetched.') problems.push('a local page should say nothing was fetched: ' + plan.fetched);

    // Take them: the folder is "shots"; again, "shots 2" (a new folder each run).
    await click('#go');
    await until(`document.getElementById('app').dataset.view === 'results'`, 400);
    await until(`[...document.querySelectorAll('.sh-shot img')].every((i) => i.complete)`, 100);
    const first = fs.readdirSync(saved).sort();
    if (first.join(',') !== 'shots') problems.push('the default folder name is "shots": ' + first);
    const res = await js(`({ stage: !${q('#stage')}.hidden, thumbs: document.querySelectorAll('.sh-shot').length, planHidden: !${q('#plan')}.offsetParent, saveButtons: document.querySelectorAll('.sh-shot .sh-save').length })`);
    if (!res.stage || res.thumbs < 5 || !res.planHidden || res.saveButtons !== res.thumbs) problems.push('the results should show one big picture, the thumbnails, and a button on each: ' + JSON.stringify(res));
    const go2 = await rect('#go');
    if (go2.bottom > 800) problems.push('with the results in, the main button is off the screen');
    await click('#change-settings');
    await click('#go');
    await until(`document.getElementById('app').dataset.view === 'results'`, 400);
    if (fs.readdirSync(saved).sort().join(',') !== 'shots,shots 2') problems.push('a second run should make "shots 2": ' + fs.readdirSync(saved));

    // The other side of the folder switch: the family's name beside a local page.
    await click('#change-settings');
    await js(`document.getElementById('side-tabs').querySelector('[role=tab]:last-child').click()`);
    await click('#family-name');
    const hint = await js(`${q('#where-hint')}.textContent`);
    if (!/"home \(shots\)"/.test(hint)) problems.push('with the family name on, the hint should say home (shots): ' + hint);
    await click('#go');
    await until(`document.getElementById('app').dataset.view === 'results'`, 400);
    await click('#change-settings');
    await click('#go');
    await until(`document.getElementById('app').dataset.view === 'results'`, 400);
    const names = fs.readdirSync(saved).sort();
    if (!names.includes('home (shots)') || !names.includes('home (shots) 2')) problems.push('the family name should give "home (shots)" then "home (shots) 2": ' + names);
    await click('#family-name');

    // The offline box: an address on the internet is refused (a literal address, so nothing is looked up),
    // and the box says so on the input row.
    await click('#change-pages');
    await until(`!${q('#start')}.classList.contains('landed')`, 30);
    await setValue('#lines', 'http://8.8.8.8/');
    await click('#lines-go');
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    await js(`document.getElementById('side-tabs').querySelector('[role=tab]:last-child').click()`);
    await click('#offline');
    const off = await js(`({ sum: ${q('#offline')}.checked ? 'this computer only' : '', fetched: ${q('#fetched')}.textContent })`);
    if (!/this computer only/.test(off.sum) || !/Nothing is fetched/.test(off.fetched)) problems.push('with only this computer chosen, the window should say nothing is fetched: ' + JSON.stringify(off));
    await click('#go');
    await until(`document.getElementById('run').dataset.state === 'failed' || document.getElementById('app').dataset.view === 'results'`, 300);
    const refused = await js(`${q('#run .k-error')} ? ${q('#run .k-error')}.textContent : ''`);
    if (!/offline|not loaded/i.test(refused)) problems.push('an address on the internet should be refused when only this computer is chosen: ' + refused);
    await click('#offline');
    const back = await js(`${q('#offline')}.checked`);
    if (back) problems.push('the offline box should switch off again');
  } catch (err) {
    problems.push('layout: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* detached */ }
    win.setContentSize(1280, 800);
    tidy(base);
  }
}

/* --- where on the page: the whole page, a screen part way down, one part picked by clicking ---- */

/*
 * The Part tab. Three places on the page, one choice: the slider has stops at 0, 25, 50, 75 and 100 and
 * says them in words; the part box asks for a pick before the main button works; the page's picture is
 * shown, a click on it fills the box with a short selector that matches exactly one thing and outlines
 * it; a typed selector that matches nothing is said so in plain words; waiting for something to appear
 * is a box that opens with its checkbox. Then the real shots: a screen part way down is not the top, a
 * picked part is only that part, and the two never mix. Real page, real engine, as the rest of this file.
 */
async function checkWhere(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test, tries = 300) => js(`(async () => { for (let i = 0; i < ${tries * SLOW}; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const click = (sel) => js(`${q(sel)}.click()`);
  const cdp = win.webContents.debugger;
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-where-')));
  fs.writeFileSync(path.join(base, 'cards.html'), PAGE('Cards', '<div id="card" style="margin:20px;padding:30px;background:#ddd;width:400px">The card</div><p class="plain">Some words.</p>'));
  const saved = path.join(base, 'saved');
  fs.mkdirSync(saved);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saved] });
  const setValue = (sel, value) => js(`(() => { const n = ${q(sel)}; n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const say = (sel) => js(`${q(sel)}.textContent`);
  const ask = (request) => js(`window.justshots.inspectPage(${JSON.stringify(request)})`);
  const pngSize = (file) => { const b = fs.readFileSync(file); return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }; };
  const taken = async () => {
    await click('#go');
    await until(`document.getElementById('app').dataset.view === 'results' || document.getElementById('run').dataset.state === 'failed'`, 300);
    return fs.readdirSync(saved).filter((n) => /\.png$/.test(n)).length;
  };
  try {
    cdp.attach('1.3');
    await js(`window.localStorage.clear()`);
    win.webContents.reload();
    await until(`!!${q('#lines')}`, 50);
    win.setContentSize(1280, 800);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [path.join(base, 'cards.html')], dragOperationsMask: 1 } });
    }
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    await js(`for (const id of ['phone', 'tablet', 'wide']) { const b = document.querySelector('#sizes [data-value="' + id + '"]'); if (b.getAttribute('aria-pressed') === 'true') b.click(); } const d = document.querySelector('#sizes [data-value="desktop"]'); if (d.getAttribute('aria-pressed') !== 'true') d.click();`);

    // The tab, and its first state: the screen at the top, the slider's five stops said in words.
    await click('#side-tabs [role=tab]:nth-child(3)');
    const first = await js(`({ tab: ${q('#panel-part')}.hidden, radios: [...document.querySelectorAll('input[name=where]')].map((r) => r.value + ':' + r.checked).join(), slider: !${q('#where-screen')}.hidden, part: !${q('#where-part')}.hidden, wait: !${q('#wait-box')}.hidden, min: ${q('#scroll')}.min, max: ${q('#scroll')}.max, step: ${q('#scroll')}.step, stops: [...document.querySelectorAll('#scroll-stops option')].map((o) => o.value).join(), say: ${q('#scroll-say')}.textContent, go: ${q('#go')}.disabled })`);
    if (first.tab || first.radios !== 'full:false,screen:true,part:false' || !first.slider || first.part || first.wait || first.go) problems.push('the Part tab should open on the screen at the top: ' + JSON.stringify(first));
    if (first.min !== '0' || first.max !== '100' || first.step !== '25' || first.stops !== '0,25,50,75,100' || !/top/i.test(first.say)) problems.push('the slider should run from the top to the bottom in stops of a quarter: ' + JSON.stringify(first));
    const words = [];
    for (const v of ['25', '50', '75', '100']) { await setValue('#scroll', v); words.push(await say('#scroll-say')); }
    if (new Set(words).size !== 4 || !/bottom/i.test(words[3])) problems.push('each stop of the slider should say where it is: ' + JSON.stringify(words));

    // Waiting: the box opens with its checkbox, and the button waits for what to wait for.
    await click('#wait-on');
    const waiting = await js(`({ box: !${q('#wait-box')}.hidden, go: ${q('#go')}.disabled, note: ${q('#note')}.textContent })`);
    if (!waiting.box || !waiting.go) problems.push('ticking Wait for something to appear should open its box and ask what to wait for first: ' + JSON.stringify(waiting));
    await setValue('#wait-css', '#card');
    if (await js(`${q('#go')}.disabled`)) problems.push('with something to wait for named, the button should work again');

    // One part of the page: nothing is taken until a part is named.
    await click('input[name=where][value=part]');
    const part = await js(`({ slider: !${q('#where-screen')}.hidden, part: !${q('#where-part')}.hidden, go: ${q('#go')}.disabled, note: ${q('#note')}.textContent })`);
    if (part.slider || !part.part || !part.go || !/part of the page/i.test(part.note)) problems.push('choosing one part should open its box and ask for a pick: ' + JSON.stringify(part));

    // A typed selector that matches nothing says so, and one that is not CSS says so.
    await setValue('#part-css', '.nothing-like-this');
    await click('#part-check');
    await until(`/matches/i.test(${q('#part-say')}.textContent) && !/Asking/.test(${q('#part-say')}.textContent)`, 200);
    const none = await say('#part-say');
    if (!/Nothing on the page matches that/.test(none)) problems.push('a selector that matches nothing should say so: ' + none);
    await setValue('#part-css', 'div[');
    await click('#part-check');
    await until(`/not a CSS selector/.test(${q('#part-say')}.textContent)`, 200);
    if (!/not a CSS selector/.test(await say('#part-say'))) problems.push('a selector that is not CSS should say so: ' + await say('#part-say'));

    // The page's picture, and a click on it.
    await setValue('#part-css', '');
    await click('#part-show');
    const shown = await until(`!${q('#picker')}.hidden && ${q('#picker-img')}.complete && ${q('#picker-img')}.naturalWidth > 0`, 400);
    if (!shown) problems.push('the page should be shown to click on: ' + await say('#picker-say'));
    const planGone = await js(`${q('#plan')}.hidden`);
    if (!planGone) problems.push('while the page is shown, what will be made should step aside');
    const found = await ask({ kind: 'selector', css: '#card', size: 'desktop' });
    if (!found.ok || found.count !== 1 || !found.rect) { problems.push('the page should find #card once: ' + JSON.stringify(found)); } else {
      await js(`(() => { const img = ${q('#picker-img')}; const r = img.getBoundingClientRect(); const f = ${JSON.stringify(found)}; const x = r.left + ((f.rect.x + f.rect.width / 2) / f.cssWidth) * r.width; const y = r.top + ((f.rect.y + f.rect.height / 2) / (img.naturalHeight / img.naturalWidth * f.cssWidth)) * r.height; ${q('#picker-stage')}.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y })); })()`);
      await until(`${q('#part-css')}.value !== ''`, 300);
      const picked = await js(`({ css: ${q('#part-css')}.value, box: !${q('#picker-box')}.hidden, say: ${q('#part-say')}.textContent, go: ${q('#go')}.disabled })`);
      if (picked.css !== '#card' || !picked.box || !/one thing/.test(picked.say) || picked.go) problems.push('clicking the card should fill in #card, outline it and say it is one thing: ' + JSON.stringify(picked));
    }
    await click('#picker-close');
    if (await js(`${q('#plan')}.hidden`)) problems.push('closing the picture should bring back what will be made');

    // The shots: waiting for #card, then only the card.
    let n = await taken();
    const part1 = fs.readdirSync(saved).filter((d) => fs.statSync(path.join(saved, d)).isDirectory());
    const pics = part1.flatMap((d) => fs.readdirSync(path.join(saved, d)).filter((f) => /\.png$/.test(f) && !/contact|compare/.test(f)).map((f) => path.join(saved, d, f)));
    if (n < 0 || pics.length !== 1) problems.push('one part should make one picture: ' + JSON.stringify(pics));
    else {
      const size = pngSize(pics[0]);
      if (!(size.width < 800 && size.height < 300)) problems.push('a picked part should be just that part, not the screen: ' + JSON.stringify(size));
    }

    // A screen part way down: the bottom of a long page is not its top, and it is the screen's own size.
    await click('#change-settings');
    await click('#side-tabs [role=tab]:nth-child(3)');
    await click('input[name=where][value=screen]');
    await setValue('#scroll', '100');
    await click('#wait-on');
    n = await taken();
    const dirs = fs.readdirSync(saved).filter((d) => fs.statSync(path.join(saved, d)).isDirectory()).sort();
    const down = fs.readdirSync(path.join(saved, dirs[dirs.length - 1])).filter((f) => /\.png$/.test(f) && !/contact/.test(f));
    if (down.length !== 1) problems.push('a screen part way down should make one picture: ' + JSON.stringify(down));
    else {
      const size = pngSize(path.join(saved, dirs[dirs.length - 1], down[0]));
      if (size.width !== 1440 || size.height !== 900) problems.push('a screen part way down is a screen, not a whole page: ' + JSON.stringify(size));
    }

    // The answer the window sends is checked in main: two places at once is refused.
    const both = await js(`window.justshots.shoot({ sizes: ['desktop'], full: true, scroll: 50 })`);
    if (both.ok || !/--scroll and --full/.test(both.message)) problems.push('a scroll with the whole page should be refused: ' + JSON.stringify(both));
    // Parts to hide and the touch box travel from their fields to the run.
    await setValue('#hide', '.not-there');
    await click('#touch');
    n = await taken();
    const hid = await js(`window.justshots.shoot({ sizes: ['desktop'], hide: ['h1'], touch: true })`);
    if (!(hid.ok && hid.view.shots[0].touch === true && hid.view.shots[0].hide.join() === 'h1')) problems.push('hide and touch should reach the run: ' + JSON.stringify(hid).slice(0, 400));
    const stored = await js(`JSON.stringify([document.getElementById('hide').value, document.getElementById('touch').checked])`);
    if (stored !== '[".not-there",true]') problems.push('the hide and touch fields should keep what was set: ' + stored);
    await setValue('#hide', '');
    await click('#touch');

    const badAsk = await ask({ kind: 'run', code: 'alert(1)' });
    if (badAsk.ok) problems.push('main should refuse a question it does not know');
    const badPoint = await ask({ kind: 'point', x: 'a', y: -4 });
    if (badPoint.ok) problems.push('main should refuse a place that is not a place');
  } catch (err) {
    problems.push('where: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* detached */ }
    win.setContentSize(1280, 800);
    tidy(base);
  }
}


/* --- the browsers ------------------------------------------------------------------------- */

/*
 * The Browsers setting beside Sizes: chips, Chromium on, never none, kept across a reload; what main
 * hands the engine (options.browsers, and an onFetch that reaches the window as one plain line);
 * each picture's label with its browser; the done screen grouped by page, then size, then browser;
 * and "take them again and compare" keeping the choice. The engine is faked here (the real one
 * learns browsers on another branch): it writes the pictures a run with those browsers would make.
 * With JUSTSHOTS_SHOTS set, the setting and the done screen are pictured.
 */
// A small grey picture, made by hand: the fake engine needs real PNG bytes to write and show.
function tinyPng(w = 40, h = 30) {
  const zlib = require('node:zlib');
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x70)]);
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

async function checkBrowsers(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test, tries = 300) => js(`(async () => { for (let i = 0; i < ${tries * SLOW}; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const click = (sel) => js(`${q(sel)}.click()`);
  const cdp = win.webContents.debugger;
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-browsers-')));
  const saved = path.join(base, 'saved');
  fs.mkdirSync(saved);
  fs.writeFileSync(path.join(base, 'home.html'), PAGE('Home'));
  fs.writeFileSync(path.join(base, 'about.html'), PAGE('About us'));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saved] });
  const pressedNow = () => js(`[...document.querySelectorAll('#browsers button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.value)`);
  const pic = async (name) => {
    if (!process.env.JUSTSHOTS_SHOTS) return;
    fs.mkdirSync(process.env.JUSTSHOTS_SHOTS, { recursive: true });
    await new Promise((r) => setTimeout(r, 350));
    fs.writeFileSync(path.join(process.env.JUSTSHOTS_SHOTS, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  const engine = require('../src/engine.cjs');
  const realRun = engine.run;
  const calls = [];
  let gate = null;
  let png = null;
  // The fake run: says it is fetching, waits for the test, then writes one picture for each
  // page, size, scheme and browser, in the order the real one will (page, size, scheme, browser).
  engine.run = async (targets, options) => {
    calls.push({ browsers: options.browsers, sizes: options.sizes, folder: options.folder });
    if (gate && options.onFetch && options.browsers.includes('firefox')) {
      options.onFetch({ browser: 'firefox', sizeMB: 80, folder: '/somewhere' });
      await gate.promise;
      options.onFetch({ browser: 'firefox', sizeMB: 80, fraction: 0.5 });
      await gate.promise2;
    }
    fs.mkdirSync(options.folder, { recursive: true });
    const shots = [];
    const many = options.browsers.length > 1;
    for (const t of targets) {
      const stem = path.basename(t.file, '.html');
      for (const size of options.sizes) {
        const dims = size === 'phone' ? { width: 390, height: 844, ratio: 3 } : { width: 1440, height: 900, ratio: 1 };
        for (const scheme of ['light']) {
          for (const browser of options.browsers) {
            let name = `${stem}_${size}_${scheme}${many ? '_' + browser : ''}.png`;
            name = engine.writeNew(options.folder, name, png);
            shots.push({ input: t.file, file: name, size, scheme, browser, full: false, ...dims, pxWidth: 40, pxHeight: 30, bytes: png.length, title: stem });
          }
        }
      }
    }
    return { folder: options.folder, shots, composites: [], failed: [], skipped: [], warnings: [], tookMs: 5 };
  };
  try {
    png = tinyPng();
    cdp.attach('1.3');
    await js(`window.localStorage.clear()`);
    win.webContents.reload();
    await until(`!!${q('#lines')}`, 50);
    win.setContentSize(1280, 800);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [path.join(base, 'home.html'), path.join(base, 'about.html')], dragOperationsMask: 1 } });
    }
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    // The chips: Chromium alone to begin with, and the last one cannot be turned off.
    const chips = await js(`[...document.querySelectorAll('#browsers button')].map((b) => b.textContent)`);
    if (chips.join(',') !== 'Chromium,Firefox,WebKit') problems.push('the browser chips should be Chromium, Firefox and WebKit: ' + chips);
    if ((await pressedNow()).join(',') !== 'chromium') problems.push('Chromium alone should be on to begin with: ' + await pressedNow());
    await click('#browsers [data-value="chromium"]');
    if ((await pressedNow()).join(',') !== 'chromium') problems.push('turning every browser off should not be allowed: ' + await pressedNow());
    await click('#browsers [data-value="firefox"]');
    await click('#browsers [data-value="webkit"]');
    await click('#browsers [data-value="chromium"]');
    if ((await pressedNow()).join(',') !== 'firefox,webkit') problems.push('more than one browser at once, Chromium off again: ' + await pressedNow());
    await click('#browsers [data-value="chromium"]');
    await click('#browsers [data-value="webkit"]');
    // Kept: a reload brings the choice back.
    win.webContents.reload();
    await until(`!!${q('#lines')}`, 50);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [path.join(base, 'home.html'), path.join(base, 'about.html')], dragOperationsMask: 1 } });
    }
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    if ((await pressedNow()).join(',') !== 'chromium,firefox') problems.push('the browsers chosen should be kept across a reload: ' + await pressedNow());
    // Two sizes, two browsers, two pages: 8 pictures.
    for (const id of ['phone', 'tablet', 'desktop', 'wide']) {
      const on = await js(`${q(`#sizes [data-value="${id}"]`)}.getAttribute('aria-pressed') === 'true'`);
      if (on !== ['phone', 'desktop'].includes(id)) await click(`#sizes [data-value="${id}"]`);
    }
    await click('#side-tabs [role=tab]:nth-child(2)');
    await pic('browsers-1-setting');
    // The setting must still fit at the smallest window.
    const { width, height, minHeight } = main.WINDOW_OPTIONS;
    problems.push(...(await fitCheck(win, [[width, height], [width, minHeight]])).map((p) => 'with the browsers, ' + p));
    win.setContentSize(1280, 800);

    gate = {};
    gate.promise = new Promise((r) => { gate.go = r; });
    gate.promise2 = new Promise((r) => { gate.go2 = r; });
    await click('#go');
    await until(`/Firefox/.test(${q('#run')}.textContent)`, 100);
    const line = await js(`${q('#run')}.textContent`);
    if (!/Getting Firefox, once \(about 80 MB\)/.test(line)) problems.push('while a browser is fetched the window should say so in one plain line: ' + line);
    await pic('browsers-2-fetching');
    gate.go();
    await until(`${q('#run .k-run-bar')}.classList.contains('unknown') === false`, 30);
    const half = await js(`({ line: ${q('#run')}.textContent, fill: ${q('#run .k-run-fill')}.style.width })`);
    if (!/Firefox/.test(half.line) || !/^5\d(\.\d+)?%$/.test(half.fill)) problems.push('progress given by the engine should show on the bar: ' + JSON.stringify(half));
    gate.go2();
    await until(`document.getElementById('app').dataset.view === 'results'`, 200);
    await until(`[...document.querySelectorAll('.sh-shot img')].every((i) => i.complete)`, 100);
    gate = null;
    if (!calls.length || calls[0].browsers.join(',') !== 'chromium,firefox') problems.push('the engine should be given options.browsers in order: ' + JSON.stringify(calls[0]));
    const done = await js(`({
      titles: [...document.querySelectorAll('.sh-shot[data-kind="shot"] .sh-title')].map((n) => n.textContent),
      groups: [...document.querySelectorAll('.sh-page')].map((p) => ({ page: p.querySelector('h3').textContent, groups: [...p.querySelectorAll('.sh-size-group')].map((g) => ({ head: g.querySelector('h4').textContent, tiles: [...g.querySelectorAll('.sh-title')].map((n) => n.textContent) })) })),
    })`);
    const want = (size, dims) => [`${size}, ${dims}, light, Chromium`, `${size}, ${dims}, light, Firefox`];
    if (!done.titles.includes('Phone, 390 by 844, light, Firefox') || !done.titles.includes('Desktop, 1440 by 900, light, Chromium')) problems.push('each picture should say its browser: ' + JSON.stringify(done.titles));
    const expectGroups = [
      { head: 'Phone, 390 by 844', tiles: want('Phone', '390 by 844') },
      { head: 'Desktop, 1440 by 900', tiles: want('Desktop', '1440 by 900') },
    ];
    if (done.groups.length !== 2 || done.groups.some((g) => JSON.stringify(g.groups) !== JSON.stringify(expectGroups))) problems.push('the done screen should group by page, then size, then browser: ' + JSON.stringify(done.groups));
    await pic('browsers-3-done');
    // Take them again and compare: the same browsers, and each pair within its browser.
    const before = calls.length;
    await click('#again-compare');
    await until(`document.getElementById('app').dataset.view === 'results'`, 200);
    await until(`[...document.querySelectorAll('.sh-shot img')].every((i) => i.complete)`, 100);
    if (calls.length !== before + 1 || calls[before].browsers.join(',') !== 'chromium,firefox') problems.push('taking them again should keep the browsers: ' + JSON.stringify(calls[before]));
    const again = await js(`[...document.querySelectorAll('.sh-shot[data-kind="shot"] .sh-title')].map((n) => n.textContent)`);
    if (again.filter((t) => /Firefox, before$/.test(t)).length !== 4 || again.filter((t) => /Firefox, after$/.test(t)).length !== 4) problems.push('each browser should be paired with itself, before and after: ' + JSON.stringify(again));
    // One browser, not Chromium: its name is still said. Only Chromium alone leaves it out.
    await click('#change-settings');
    await until(`document.getElementById('app').dataset.view === 'setup'`, 50);
    await click('#browsers [data-value="chromium"]');
    const only = await pressedNow();
    if (only.join(',') !== 'firefox') problems.push('Chromium turned off again leaves Firefox: ' + only);
    await click('#go');
    await until(`document.getElementById('app').dataset.view === 'results'`, 200);
    const one = await js(`[...document.querySelectorAll('.sh-shot[data-kind="shot"] .sh-title')].map((n) => n.textContent)`);
    if (!one.length || one.some((t) => !/, Firefox$/.test(t))) problems.push('a run in Firefox alone should say Firefox: ' + JSON.stringify(one));
    if (await js(`document.querySelectorAll('.sh-size-group').length`)) problems.push('one browser needs no groups by size');
  } catch (err) {
    problems.push('browsers: ' + (err && err.stack || err));
  } finally {
    engine.run = realRun;
    try { cdp.detach(); } catch (e) { /* detached */ }
    await js(`window.localStorage.clear()`).catch(() => {});
    win.setContentSize(1280, 800);
    tidy(base);
  }
}

/* --- the settings never scroll out of sight ---------------------------------------------- */

/*
 * With pages in and the choices showing, at the opening size and the smallest height: no box with
 * controls scrolls on any tab, and the main button is in view (the kit's fitCheck). Checked again
 * once a run has finished, because the run's card shares the left column. When
 * JUSTSHOTS_FIT_SHOTS is a folder, every tab at both sizes is pictured into it.
 */
async function checkFit(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test, tries = 300) => js(`(async () => { for (let i = 0; i < ${tries * SLOW}; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const click = (sel) => js(`${q(sel)}.click()`);
  const cdp = win.webContents.debugger;
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-fit-')));
  const saved = path.join(base, 'saved');
  fs.mkdirSync(saved);
  fs.writeFileSync(path.join(base, 'home.html'), PAGE('Home'));
  fs.writeFileSync(path.join(base, 'about.html'), PAGE('About us'));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saved] });
  const dir = process.env.JUSTSHOTS_FIT_SHOTS;
  const { width, height, minHeight } = main.WINDOW_OPTIONS;
  const sizes = [[width, height], [width, minHeight]];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const pictures = async (state) => {
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    for (const [w, h] of sizes) {
      win.setContentSize(w, h);
      await wait(350);
      const tabs = await js(`[...document.querySelectorAll('.k-settings-tabs [role=tab]')].map((b) => b.id)`);
      for (const id of tabs) {
        await js(`document.getElementById(${JSON.stringify(id)}).click()`);
        await wait(120);
        fs.writeFileSync(path.join(dir, `${state}-${id.replace(/^.*tab-?/, '')}-${w}x${h}.png`), (await win.webContents.capturePage()).toPNG());
      }
      await js(`document.querySelector('.k-settings-tabs [role=tab]').click()`);
    }
  };
  // After a run: no tab for it, and its card sits under the main button, wholly in view.
  const runShape = async (label) => {
    for (const [w, h] of sizes) {
      win.setContentSize(w, h);
      await wait(350);
      const got = await js(`(() => {
        const card = document.getElementById('run'); const go = document.getElementById('go');
        const r = card && card.getBoundingClientRect(); const g = go.getBoundingClientRect();
        return { runTab: document.querySelectorAll('[data-value="k-run"], [id$="-k-run"]').length, card: !!r && r.height > 0, under: !!r && r.top >= g.bottom - 1, inView: !!r && r.top >= 0 && r.bottom <= innerHeight + 1 };
      })()`);
      if (got.runTab) problems.push(`${label} ${w}x${h}: there is still a tab for the run`);
      if (!got.card) problems.push(`${label} ${w}x${h}: no run card shows`);
      else if (!got.under) problems.push(`${label} ${w}x${h}: the run card is not under the main button`);
      else if (!got.inView) problems.push(`${label} ${w}x${h}: the run card is not wholly in view`);
    }
  };
  try {
    cdp.attach('1.3');
    await js(`window.localStorage.clear()`);
    win.webContents.reload();
    await until(`!!${q('#lines')}`, 50);
    win.setContentSize(width, height);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [path.join(base, 'home.html'), path.join(base, 'about.html')], dragOperationsMask: 1 } });
    }
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    const tabCount = await js(`document.querySelectorAll('.k-settings-tabs [role=tab]').length`);
    if (tabCount < 2) problems.push('the choices should be in tabs: ' + tabCount);
    problems.push(...await fitCheck(win, sizes));
    await pictures('1-ready');
    // The Compare tab at its tallest: switched on, with its box open.
    await click('#side-tabs [role=tab]:nth-child(4)');
    await click('#compare-on');
    problems.push(...(await fitCheck(win, sizes)).map((p) => 'with Compare on, ' + p));
    await pictures('1b-compare-on');
    await click('#compare-on');
    await click('#go');
    await until(`document.getElementById('app').dataset.view === 'results'`, 400);
    await until(`[...document.querySelectorAll('.sh-shot img')].every((i) => i.complete)`, 100);
    problems.push(...(await fitCheck(win, sizes)).map((p) => 'after a run, ' + p));
    await runShape('after a run,');
    await pictures('2-done');
    // A run that fails (an address on the internet with only this computer chosen) leaves its
    // card under the choices, which must still all be in view.
    await click('#change-pages');
    await until(`!${q('#start')}.classList.contains('landed')`, 30);
    await js(`(() => { const n = ${q('#lines')}; n.value = 'http://8.8.8.8/'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click('#lines-go');
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    await click('#side-tabs [role=tab]:last-child');
    await click('#offline');
    await click('#go');
    await until(`document.getElementById('run').dataset.state === 'failed'`, 300);
    problems.push(...(await fitCheck(win, sizes)).map((p) => 'after a failed run, ' + p));
    await runShape('after a failed run,');
    await pictures('3-failed');
  } catch (err) {
    problems.push('fit: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* detached */ }
    win.setContentSize(1280, 800);
    tidy(base);
  }
}

/* --- your turn in a flow ------------------------------------------------- */

/*
 * The tool belt opens the window with --belt-turn <handoff.json>. A handoff that is not understood
 * leaves the start screen; a good one loads the pages as if dropped (or loads the address as a typed
 * one), shows the bar, saves the pictures into the flow's folder with no question, and Done and Skip
 * write the done file. Nothing is written beside the originals.
 */
async function checkYourTurn(win) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-turn-')));
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (code, ms = 8000) => { for (let n = 0; n < ms / 100; n++) { try { if (await js(code)) return true; } catch (e) { /* between loads */ } await wait(100); } return false; };
  const realOpen = dialog.showOpenDialog;
  let asked = 0;
  dialog.showOpenDialog = async () => { asked++; return { canceled: true, filePaths: [] }; };
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE('Address page')); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const address = `http://127.0.0.1:${server.address().port}/`;
  const belt = main.turn();
  const run = path.join(root, 'run');
  const page = path.join(root, 'in', 'home.html');
  const handoff = (n, extra = {}) => {
    const work = path.join(run, `turn-${n}`);
    fs.mkdirSync(work, { recursive: true });
    const h = { schema: 'ponderdev.turn/1', flow: 'Site pictures', step: n, of: 4, tool: 'justshots', files: [page], address: null, args: [],
      workDir: work, done: path.join(run, `turn-${n}.done.json`), rest: [{ tool: 'justpeek', mode: 'auto' }], ...extra };
    const file = path.join(run, `turn-${n}.json`);
    fs.writeFileSync(file, JSON.stringify(h));
    return { h, file };
  };
  const bar = () => js(`(() => { const b = document.querySelector('.k-turn'); if (!b || b.hidden) return null;
    return { where: b.querySelector('.k-turn-where').textContent, next: b.querySelector('.k-turn-next').textContent,
      done: b.querySelector('.k-turn-done').disabled, actions: !b.querySelector('.k-turn-actions').hidden,
      high: Math.round(b.getBoundingClientRect().height) }; })()`);
  const open = async () => { await win.loadFile(path.join(RENDERER, 'index.html')); await wait(700); };
  const landed = `document.getElementById('start').classList.contains('landed')`;
  const results = `document.getElementById('app').dataset.view === 'results'`;
  try {
    fs.mkdirSync(path.dirname(page), { recursive: true });
    fs.writeFileSync(page, PAGE('Home'));

    // 1. A handoff that is not understood: the app starts as it always did.
    const bad = handoff(1, { schema: 'ponderdev.turn/9' });
    if (belt.take(['app', '--belt-turn', bad.file])) problems.push('turn: a handoff with another schema was taken');
    if (belt.take(['app', '--belt-turn', path.join(run, 'nothing.json')])) problems.push('turn: a handoff that is not there was taken');
    if (belt.take(['app', '--belt-turn'])) problems.push('turn: a flag with no file was taken');
    await open();
    if (await bar()) problems.push('turn: a handoff that was not understood still showed the bar');
    if (await js(landed)) problems.push('turn: a handoff that was not understood did not leave the start screen');
    if (belt.workDir) problems.push('turn: a handoff that was not understood still offered a folder');

    // 2. A good one with a page: loaded as if dropped, the bar says where this is.
    const one = handoff(2);
    if (!belt.take(['app', '--belt-turn', one.file])) problems.push('turn: a good handoff was refused');
    await open();
    if (!(await until(landed))) problems.push('turn: the handed page did not land');
    let b = await bar();
    if (!b || b.where !== 'Step 2 of 4 in Site pictures' || b.next !== 'Next: Just Peek') problems.push('turn: the bar says ' + JSON.stringify(b));
    if (b && (!b.done || !b.actions)) problems.push('turn: Done was awake before there was a result: ' + JSON.stringify(b));
    if (b && b.high > 40) problems.push('turn: the bar is ' + b.high + ' pixels tall, it should be one slim strip');
    const names = await js(`[...document.querySelectorAll('#targets .k-row-name')].map((n) => n.textContent).join()`);
    if (names !== 'home') problems.push('turn: the handed page landed as ' + names);
    // the bar costs the window nothing, at both sizes and at the smallest window
    {
      const { width, height, minHeight } = main.WINDOW_OPTIONS;
      problems.push(...(await fitCheck(win, [[width, height], [width, minHeight]])).map((p) => `turn: fit in a flow: ${p}`));
      const least = win.getMinimumSize();
      win.setMinimumSize(320, 320);
      try { problems.push(...(await fitCheck(win, [[least[0], least[1]]])).filter((p) => /flow bar/.test(p)).map((p) => `fit in a flow (smallest): ${p}`)); } finally { win.setMinimumSize(...least); }
    }
    await js(`document.getElementById('go').click()`);
    if (!(await until(results, 60000))) problems.push('turn: the pictures did not finish');
    if (asked) problems.push('turn: it asked where to save, in a flow it should use the flow\'s folder');
    const made = fs.readdirSync(one.h.workDir);
    if (made.length !== 1 || !fs.statSync(path.join(one.h.workDir, made[0])).isDirectory()) problems.push('turn: the flow\'s folder holds ' + JSON.stringify(made));
    else if (!fs.readdirSync(path.join(one.h.workDir, made[0])).some((f) => /\.png$/.test(f))) problems.push('turn: no picture in the flow\'s folder');
    if (fs.readdirSync(path.dirname(page)).join() !== 'home.html') problems.push('turn: something was written beside the original: ' + fs.readdirSync(path.dirname(page)).join());
    b = await bar();
    if (!b || b.done) problems.push('turn: Done did not wake up after the pictures: ' + JSON.stringify(b));
    if (fs.existsSync(one.h.done)) problems.push('turn: the done file was written before Done was pressed');
    await js(`document.querySelector('.k-turn-done').click()`);
    if (!(await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`))) problems.push('turn: the bar did not say the flow carries on');
    if (!fs.existsSync(one.h.done)) problems.push('turn: Done wrote no done file');
    else {
      const o = JSON.parse(fs.readFileSync(one.h.done, 'utf8'));
      if (o.schema !== 'ponderdev.turn-done/1' || o.status !== 'done' || o.outputs.length !== 1 || o.outputs[0] !== path.join(one.h.workDir, made[0])) problems.push('turn: the done file says ' + JSON.stringify(o));
    }
    if (fs.readdirSync(run).some((f) => f.endsWith('.tmp'))) problems.push('turn: a .tmp file was left by the done file');
    if (belt.active) problems.push('turn: the turn is still open after Done');

    // 3. A flow that takes an address: loaded as a typed one. Skip: nothing carried.
    const two = handoff(3, { files: [], address });
    if (!belt.take(['app', '--belt-turn', two.file])) problems.push('turn: the address handoff was refused');
    await open();
    if (!(await until(landed))) problems.push('turn: the handed address did not land');
    const shown = await js(`[...document.querySelectorAll('#targets .k-row-name')].map((n) => n.textContent).join()`);
    if (shown !== address.replace(/^https?:\/\//, '').replace(/\/$/, '')) problems.push('turn: the handed address landed as ' + shown);
    b = await bar();
    if (!b || b.where !== 'Step 3 of 4 in Site pictures') problems.push('turn: the second bar says ' + JSON.stringify(b));
    await js(`document.querySelector('.k-turn-skip').click()`);
    if (!(await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`))) problems.push('turn: Skip did not say the flow carries on');
    const sk = fs.existsSync(two.h.done) ? JSON.parse(fs.readFileSync(two.h.done, 'utf8')) : null;
    if (!sk || sk.status !== 'skipped' || sk.outputs.length) problems.push('turn: Skip wrote ' + JSON.stringify(sk));
    if (fs.readdirSync(two.h.workDir).length) problems.push('turn: a skipped step left files in the flow\'s folder');
  } catch (err) {
    problems.push('turn: ' + err.message);
  } finally {
    dialog.showOpenDialog = realOpen;
    server.close();
    if (!win.isDestroyed()) { await win.loadFile(path.join(RENDERER, 'index.html')); await wait(500); }
    tidy(root);
  }
}

/* --- the walk: every main state of the layout, at three window sizes ----------------------- */

/*
 * Only when JUSTSHOTS_WALK is a folder holding a small site (the example site the three site
 * tools share): its list of pages is dropped on the window, then the states are taken one by one
 * and each is pictured at 1280x800, 1600x1000 and 860x800 (the stacked layout), into the folder
 * named by JUSTSHOTS_SHOTS_DIR. It checks a few measures of the layout as it goes, which the
 * normal run also does on its own pages (checkLayout below).
 */
async function checkTheWalk(win) {
  const site = process.env.JUSTSHOTS_WALK;
  const dir = process.env.JUSTSHOTS_SHOTS_DIR;
  if (!site || !dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test, tries = 300) => js(`(async () => { for (let i = 0; i < ${tries * SLOW}; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const click = (sel) => js(`${q(sel)}.click()`);
  const SIZES = [[1280, 800], [1600, 1000], [860, 800]];
  const snapAll = async (name) => {
    for (const [w, h] of SIZES) {
      win.setContentSize(w, h);
      await new Promise((r) => setTimeout(r, 450));
      fs.writeFileSync(path.join(dir, `${name}-${w}x${h}.png`), (await win.webContents.capturePage()).toPNG());
      // Stacked, the pictures are under the choices: a second picture scrolled to them.
      if (w < 900 && !/^01/.test(name)) {
        await js(`document.getElementById('pane').scrollIntoView({ block: 'start' })`);
        await new Promise((r) => setTimeout(r, 250));
        fs.writeFileSync(path.join(dir, `${name}-${w}x${h}-pane.png`), (await win.webContents.capturePage()).toPNG());
        await js(`document.getElementById('app').scrollTo(0, 0)`);
      }
    }
    win.setContentSize(1280, 800);
    await new Promise((r) => setTimeout(r, 250));
  };
  const cdp = win.webContents.debugger;
  try { cdp.attach('1.3'); } catch (e) { /* attached */ }
  const drop = async (paths) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  };
  const setValue = (sel, value) => js(`(() => { const n = ${q(sel)}; n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const set = async (sel, on) => { if (await js(`${q(sel)}.checked`) !== on) await click(sel); };
  const sizes = async (list) => { for (const id of ['phone', 'tablet', 'desktop', 'wide']) { const on = await js(`${q(`#sizes [data-value="${id}"]`)}.getAttribute('aria-pressed') === 'true'`); if (on !== list.includes(id)) await click(`#sizes [data-value="${id}"]`); } };
  const backToTyping = async () => {
    if (await js(`${q('#start')}.classList.contains('landed')`)) { await click('#change-pages'); await until(`!${q('#start')}.classList.contains('landed')`, 30); }
  };
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-walk-'));
  dialog.showOpenDialog = async (...args) => {
    const opts = args[args.length - 1] || {};
    if ((opts.properties || []).includes('openDirectory')) return { canceled: false, filePaths: [out] };
    return { canceled: false, filePaths: [] };
  };
  // The site over a local server too, slowed a little, so an address has something to fetch and a run takes a while.
  const types = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
  const server = http.createServer((req, res) => {
    let rel = decodeURIComponent(req.url.split('?')[0]);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(site, rel);
    setTimeout(() => {
      if (!file.startsWith(site) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('no'); return; }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file));
    }, /\.html$/.test(rel) ? 350 : 60);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await js(`window.localStorage.clear()`);
    win.webContents.reload();
    await until(`!!${q('#lines')}`, 50);
    await new Promise((r) => setTimeout(r, 400));
    await snapAll('01-start');

    // The example site's list of pages, dropped: three pages on this computer.
    await drop([path.join(site, 'pages.txt')]);
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    await sizes(['phone', 'desktop']);
    await click('#scheme [data-value="both"]');
    await snapAll('02-plan-local');
    await js(`${q('#pages-fold')}.open = true`);
    await js(`document.getElementById('side-tabs').querySelector('[role=tab]:nth-child(4)').click()`);
    await snapAll('03-folds-open');
    await js(`document.getElementById('side-tabs').querySelector('[role=tab]').click(); document.getElementById('pages-fold').open = false`);

    // The same site by address: what will be fetched, then working, then done.
    await backToTyping();
    await setValue('#lines', `${origin}/index.html\n${origin}/about/index.html\n${origin}/blog/index.html`);
    await click('#lines-go');
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    await sizes(['phone', 'desktop']);
    await click('#scheme [data-value="both"]');
    await snapAll('04-plan-address');
    await click('#go');
    await until(`document.getElementById('run').dataset.state === 'working'`, 100);
    await new Promise((r) => setTimeout(r, 2500));
    await snapAll('05-working');
    await until(`document.getElementById('app').dataset.view === 'results'`, 600);
    await until(`[...document.querySelectorAll('.sh-shot img')].every((i) => i.complete)`, 100);
    await snapAll('06-results');
    await click('.sh-shot[data-kind="shot"]:nth-of-type(3) .sh-pic');
    await snapAll('07-results-picked');
    await click('#stage-open');
    await until(`${q('#big')}.open`, 30);
    await snapAll('08-full-size');
    await click('#big-close');

    // Two versions side by side: the blog page against the about page, as a stand-in for a staging copy.
    await click('#change-settings');
    await backToTyping();
    await setValue('#lines', `${origin}/index.html`);
    await click('#lines-go');
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    await sizes(['desktop']);
    await click('#scheme [data-value="light"]');
    await set('#compare-on', true);
    await js(`document.getElementById('side-tabs').querySelector('[role=tab]:nth-child(4)').click()`);
    await setValue('#compare-text', `${origin}/about/index.html`);
    await until(`/one for each/.test(${q('#compare-state')}.textContent)`, 40);
    await snapAll('09-compare-setup');
    await click('#go');
    await until(`document.getElementById('app').dataset.view === 'results'`, 600);
    await until(`[...document.querySelectorAll('.sh-shot img')].every((i) => i.complete)`, 100);
    await click('.sh-shot[data-kind="compare"] .sh-pic');
    await click('#stage-slider');
    await snapAll('10-compare-slider');

    // A page that is not there.
    await click('#change-settings');
    await set('#compare-on', false);
    await backToTyping();
    await setValue('#lines', `${origin}/missing/page.html`);
    await click('#lines-go');
    await until(`${q('#start')}.classList.contains('landed')`, 50);
    await click('#go');
    await until(`document.getElementById('run').dataset.state === 'failed'`, 300);
    await snapAll('11-failed');
  } finally {
    await new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(r); });
    tidy(out);
    try { cdp.detach(); } catch (e) { /* detached */ }
  }
}

/* --- a password or token in an address is not shown back ------------------ */

async function checkHidden(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = async (test, tries = 300) => {
    for (let i = 0; i < tries * SLOW; i++) {
      try { if (await js(test)) return true; } catch (e) { /* page between loads */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const SECRETS = ['hunter2', 'tok-first-123', 'tok-second-456'];
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-hidden-')));
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    const bad = req.url.startsWith('/gone');
    res.writeHead(bad ? 500 : 200, { 'content-type': 'text/html; charset=utf-8' });
    // No title, so the address stands in for one; the missing picture is named with a token too.
    res.end('<!doctype html><p>A page.</p><img src="/missing.png?token=tok-first-123">');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  // Everything the page shows or says in a tooltip, and what it keeps; the boxes being typed in are not part of it.
  const seen = () => js(`[document.body.textContent, ...[...document.querySelectorAll('*')].flatMap((n) => [n.getAttribute('title'), n.getAttribute('alt'), n.getAttribute('aria-label')]), JSON.stringify(window.localStorage)].join(' ')`);
  const check = async (where) => {
    const text = await seen();
    const out = SECRETS.filter((s) => text.includes(s));
    if (out.length) problems.push(`${where}: the window shows ${out.join(', ')}: ${text.slice(Math.max(0, text.indexOf(out[0]) - 80), text.indexOf(out[0]) + 40)}`);
  };
  const type = (text) => js(`(() => { if (document.getElementById('start').classList.contains('landed')) document.getElementById('change-pages').click(); const n = document.getElementById('lines'); n.value = ${JSON.stringify(text)}; n.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('lines-go').click(); })()`);
  try {
    const { dialog } = require('electron');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [base] });
    await win.loadFile(path.join(RENDERER, 'index.html'));
    await new Promise((r) => setTimeout(r, 800));
    await type('ftp://someone:hunter2@example.com/a');
    await wait(`document.querySelector('#start .k-error').textContent !== ''`);
    await check('a refused line');
    const login = origin.replace('//', '//someone:hunter2@');
    await type(`${origin}/p?token=tok-first-123\n${origin}/p?token=tok-second-456\n${origin}/gone?token=tok-first-123\n${login}/x`);
    await wait(`document.getElementById('start').classList.contains('landed')`);
    await check('the pages that are in');
    await js(`document.querySelector('#sizes [data-value="desktop"]').getAttribute('aria-pressed') !== 'true' && document.querySelector('#sizes [data-value="desktop"]').click()`);
    const planned = await js(`document.querySelectorAll('.sh-plan-page').length`);
    if (planned < 3) problems.push('two addresses that differ only in a token should still be two pages before the run: ' + planned);
    await js(`document.getElementById('go').click()`);
    if (!await wait(`document.getElementById('app').dataset.view === 'results'`)) return problems.push('the run with tokens did not finish');
    await check('the results');
    const pages = await js(`document.querySelectorAll('.sh-page').length`);
    if (pages !== 2) problems.push('two addresses that differ only in a token should still be two pages in the results: ' + pages);
    for (const t of ['tok-first-123', 'tok-second-456']) if (!asked.includes(`/p?token=${t}`)) problems.push('the page was not asked for with its real address: ' + asked.join(' '));
    // Across a language switch: the box comes back as typed, and storage never holds it.
    await js(`window.Kit.chooseLanguage('es')`);
    if (!await wait(`document.documentElement.lang === 'es' && document.getElementById('app').dataset.view === 'results'`)) problems.push('the run with tokens was lost in a language switch');
    const box = await js(`document.getElementById('lines').value`);
    if (!box.includes('tok-second-456')) problems.push('the box should come back as typed: ' + box);
    await check('after a language switch');
  } catch (err) {
    problems.push('hidden addresses: ' + (err && err.stack || err));
  } finally {
    try { await js(`window.localStorage.clear()`); } catch (e) { /* nothing to clear */ }
    await win.loadFile(path.join(RENDERER, 'index.html'));
    server.closeAllConnections();
    server.close();
    tidy(base);
  }
}

/* --- the window says what the command line says --------------------------- */

async function checkAgrees(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = async (test, tries = 300) => {
    for (let i = 0; i < tries * SLOW; i++) {
      try { if (await js(test)) return true; } catch (e) { /* page between loads */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-agrees-')));
  const server = http.createServer((req, res) => {
    if (req.url === '/never') return;
    res.writeHead(req.url === '/bad' ? 500 : 200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE('A page'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { dialog } = require('electron');
  let asked = null;
  const fresh = async () => {
    dialog.showOpenDialog = async (...args) => {
      const opts = args[args.length - 1] || {};
      if ((opts.properties || []).includes('openDirectory')) return { canceled: false, filePaths: [base] };
      asked = opts;
      return { canceled: true, filePaths: [] };
    };
    await win.loadFile(path.join(RENDERER, 'index.html'));
    await new Promise((r) => setTimeout(r, 800));
  };
  const set = (id, value) => js(`(() => { const n = document.getElementById(${JSON.stringify(id)}); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const type = async (text) => { await set('lines', text); await js(`document.getElementById('lines-go').click()`); };
  const landed = () => wait(`document.getElementById('start').classList.contains('landed')`, 50);
  try {
    // The picker offers every ending the command line says it takes.
    await fresh();
    await js(`document.getElementById('choose-pages').click()`);
    await new Promise((r) => setTimeout(r, 300));
    const offered = asked && asked.filters[0].extensions;
    if (!offered || !['html', 'htm', 'xhtml', 'svg', 'txt', 'list', 'urls'].every((e) => offered.includes(e))) problems.push('the picker leaves out an ending the command line takes: ' + offered);
    // A line in quotes, as copied from somewhere, is read as a list file's is.
    await fresh();
    await type(`"${origin}/quoted"`);
    if (!await landed()) problems.push('a quoted address was refused: ' + await js(`document.querySelector('#start .k-error').textContent`));
    // Every line that was refused is named, not only the first.
    await fresh();
    await type('ftp://one.example/\nftp://two.example/');
    await wait(`document.querySelector('#start .k-error').textContent !== ''`, 30);
    const refused = await js(`document.querySelector('#start .k-error').textContent`);
    if (!refused.includes('one.example') || !refused.includes('two.example')) problems.push('both refused lines should be named: ' + refused);
    // A refused line among the pages to compare with is said, also when the rest match.
    await fresh();
    await type(`${origin}/a`);
    await landed();
    await js(`document.getElementById('compare-on').click()`);
    await set('compare-text', `${origin}/b\nftp://three.example/`);
    await wait(`document.getElementById('compare-state').textContent !== ''`, 50);
    const compared = await js(`document.getElementById('compare-state').textContent`);
    if (!compared.includes('three.example') || !compared.includes('one for each')) problems.push('a refused line to compare with should be named: ' + compared);
    // Two pages compared: before, after and the two side by side are three pictures.
    await js(`(() => { document.querySelector('#scheme [data-value="light"]').click(); const d = document.querySelector('#sizes [data-value="desktop"]'); if (d.getAttribute('aria-pressed') !== 'true') d.click(); const p = document.querySelector('#sizes [data-value="phone"]'); if (p.getAttribute('aria-pressed') === 'true') p.click(); })()`);
    await set('compare-text', `${origin}/b`);
    await wait(`!document.getElementById('go').disabled`, 50);
    await js(`document.getElementById('go').click()`);
    await wait(`document.getElementById('app').dataset.view === 'results'`);
    const counted = await js(`({ title: document.querySelector('#run .k-run-done-title').textContent, files: document.querySelectorAll('.sh-shot').length })`);
    if (!counted.title.includes(` ${counted.files} pictures`)) problems.push('the done line should count every picture of a comparison: ' + JSON.stringify(counted));
    // Stopped: what was saved is said, in the words the command line uses.
    for (const [lines, expected] of [[`${origin}/never`, /^Stopped\. Nothing was written\.$/], [`${origin}/a\n${origin}/never`, /^Stopped\. 1 file was saved in shots( \d+)?\.$/]]) {
      await fresh();
      await type(lines);
      await landed();
      const had = fs.readdirSync(base, { recursive: true }).filter((n) => /\.png$/.test(n)).length;
      await js(`document.getElementById('go').click()`);
      await wait(`document.getElementById('run').dataset.state === 'working'`, 50);
      // Stopped once the picture there is to save is there, and well before the page that never answers is given up on (15 seconds).
      const saved = () => fs.readdirSync(base, { recursive: true }).filter((n) => /\.png$/.test(n)).length;
      for (let i = 0; i < 100 && saved() < had + (lines.includes('/a') ? 1 : 0); i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 1000));
      await js(`document.getElementById('cancel').click()`);
      await wait(`/Stopped/.test(document.getElementById('note').textContent)`, 100);
      const said = await js(`document.getElementById('note').textContent`);
      if (!expected.test(said)) problems.push(`stopping should say what was saved (${expected}): ${said}`);
    }
    // A plain key is shown and a token is not, as on the command line.
    await fresh();
    await type(`${origin}/k?key=pricing&token=x`);
    await landed();
    const keyed = await js(`document.body.textContent`);
    if (!keyed.includes('key=pricing&token=***') || keyed.includes('token=x')) problems.push('a plain key should be shown and a token hidden: ' + keyed.slice(keyed.indexOf('key=') - 60, keyed.indexOf('key=') + 40));
  } catch (err) {
    problems.push('window and command line: ' + (err && err.stack || err));
  } finally {
    try { await js(`window.localStorage.clear()`); } catch (e) { /* nothing to clear */ }
    await win.loadFile(path.join(RENDERER, 'index.html'));
    server.closeAllConnections();
    server.close();
    tidy(base);
  }
}

/* --- the language, picked through the footer ----------------------------- */

/*
 * Picking a language reloads the window in it. Main refuses every navigation
 * the page starts, so a reload the page asks for itself would be refused too:
 * the kit has main reload the window (the bridge's reloadWindow). What the
 * person was in the middle of must come back. There are no translations yet,
 * so no language is offered and there is no footer button to press; the switch
 * is made through the kit's own call, from a window put in Spanish by the
 * choice the footer would have stored.
 */
async function checkLanguageSwitch(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = async (test, tries = 150) => {
    for (let i = 0; i < tries; i++) {
      try { if (await js(test)) return true; } catch (e) { /* page between loads */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const reloaded = (lang) => wait(`!window.__beforeSwitch && document.documentElement.lang === ${JSON.stringify(lang)} && !!document.querySelector('footer .k-footer-promise')`);
  const cdp = win.webContents.debugger;
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-lang-')));
  const drop = async (paths) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  };
  // Switch the way the footer's menu does, once the page has a mark to prove it was reloaded.
  const switchTo = async (code) => {
    await js(`window.__beforeSwitch = true; window.Kit.chooseLanguage(${JSON.stringify(code)})`);
    return reloaded(code);
  };
  try {
    cdp.attach('1.3');
    await js(`window.localStorage.clear()`);
    await js(`window.Kit.chooseLanguage; window.localStorage.setItem('kit.settings', JSON.stringify({ language: 'es' }))`);
    win.webContents.reload();
    if (!await reloaded('es')) return problems.push('the window did not come up in the language the footer stored');
    // Pages in, a choice made and a run finished: the pages, the choice and the results stay.
    const site = path.join(base, 'site');
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, 'home.html'), PAGE('Home'));
    fs.writeFileSync(path.join(site, 'about.html'), PAGE('About us'));
    const saveTo = path.join(base, 'saved');
    fs.mkdirSync(saveTo);
    const { dialog } = require('electron');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [saveTo] });
    await drop([path.join(site, 'home.html'), path.join(site, 'about.html')]);
    if (!await wait(`document.getElementById('start').classList.contains('landed')`, 100)) return problems.push('the language check could not put pages in');
    await js(`document.querySelector('#sizes [data-value="phone"]').getAttribute('aria-pressed') === 'true' && document.querySelector('#sizes [data-value="phone"]').click()`);
    await js(`document.querySelector('#sizes [data-value="desktop"]').getAttribute('aria-pressed') !== 'true' && document.querySelector('#sizes [data-value="desktop"]').click()`);
    await js(`document.querySelector('#scheme [data-value="light"]').click()`);
    // Setup first: the pages and the choice come back through the same resolve a drop uses.
    if (!await switchTo('en')) return problems.push('picking English did not reload the window');
    await wait(`document.getElementById('start').classList.contains('landed')`, 50);
    const setup = await js(`(() => ({ name: (document.querySelector('#start .k-file-name') || {}).textContent, list: [...document.querySelectorAll('#targets .k-row-name')].map((n) => n.textContent).join(), view: document.getElementById('app').dataset.view, go: !document.getElementById('go').disabled, note: document.getElementById('note').textContent }))()`);
    if (setup.name !== '2 pages' || setup.list !== 'home,about' || setup.view !== 'setup' || !setup.go) problems.push('switching language dropped the pages: ' + JSON.stringify(setup));
    if (!/^2 pictures will be taken\. A contact sheet will be made\./.test(setup.note)) problems.push('switching language changed the choices (2 pages, desktop, light is 2 pictures and a sheet): ' + setup.note);
    // Now a finished run.
    await js(`document.getElementById('go').click()`);
    if (!await wait(`document.getElementById('app').dataset.view === 'results'`, 400)) return problems.push('the language check could not take pictures to switch language on');
    await wait(`[...document.querySelectorAll('.sh-shot img')].every((i) => i.complete)`, 100);
    const read = () => js(`(() => ({ view: document.getElementById('app').dataset.view, title: (document.querySelector('#run .k-run-done-title') || {}).textContent, where: (document.querySelector('#run .k-run-done-where') || {}).textContent, tiles: [...document.querySelectorAll('.sh-shot')].map((t) => t.dataset.file).join() }))()`);
    const before = await read();
    if (!await switchTo('es')) return problems.push('picking Spanish did not reload the window');
    await wait(`document.getElementById('app').dataset.view === 'results'`, 50);
    const after = await read();
    // The title is in the new language now; the folder and the pictures are what must stay.
    if (after.view !== 'results' || !after.title || !before.where || after.where.split(' ').pop() !== before.where.split(' ').pop() || after.tiles !== before.tiles || !before.tiles) problems.push('switching language dropped the finished run: ' + JSON.stringify(before) + ' / ' + JSON.stringify(after));
  } catch (err) {
    problems.push('language switch: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* already detached */ }
    try { await js(`window.localStorage.clear()`); } catch (e) { /* nothing to clear */ }
    tidy(base);
  }
}

/* --- the window --------------------------------------------------------- */

app.whenReady().then(async () => {
  main.serveMedia();

  checkWindowOptions();
  checkBackgroundMatchesPalette();
  checkPolicy();
  await checkMediaScheme();

  const win = new BrowserWindow({
    ...main.WINDOW_OPTIONS,
    show: false,
    webPreferences: { ...main.WINDOW_OPTIONS.webPreferences, offscreen: true },
  });
  // The kit's frame, as main gives every window (the kit check makes sure it does).
  dress(win);
  main.setWindow(win);

  if (win.getBackgroundColor().toLowerCase() !== '#12131a') {
    problems.push(`the window came up ${win.getBackgroundColor()}, not #12131a`);
  }

  // Electron 35 moved the details onto the event. Read either shape, so this
  // keeps working across an upgrade rather than silently catching nothing.
  win.webContents.on('console-message', (...received) => {
    const first = received[0];
    const detail = first && typeof first === 'object' && 'level' in first
      ? first
      : { level: received[1], message: received[2] };
    const level = String(detail.level);
    // A blocked resource is reported here and nowhere else, so a policy that
    // refuses its own stylesheet looks like a page that simply came up wrong.
    if (/Content Security Policy/i.test(String(detail.message))) {
      problems.push('the policy blocked something the page needs: ' + detail.message);
    } else if (level === 'error' || level === 'warning' || Number(level) >= 2) {
      problems.push('console: ' + detail.message);
    }
  });
  win.webContents.on('preload-error', (_e, file, err) => {
    problems.push(`preload ${file}: ${err.message}`);
  });
  win.webContents.on('did-fail-load', (_e, code, why) => {
    problems.push(`the page did not load: ${why} (${code})`);
  });

  await win.loadFile(path.join(RENDERER, 'index.html'));
  await new Promise((r) => setTimeout(r, 1200));

  const checks = await win.webContents.executeJavaScript(`(() => {
    const bridge = window[${JSON.stringify('justshots')}] || {};
    const site = document.getElementById('site');
    const licences = document.getElementById('licences');
    return {
      bridgeIsThere: typeof window[${JSON.stringify('justshots')}] === 'object' && window[${JSON.stringify('justshots')}] !== null,
      missing: ${JSON.stringify(BRIDGE)}.filter((k) => (k === 'turn' ? !(bridge[k] && typeof bridge[k].current === 'function' && typeof bridge[k].answer === 'function' && typeof bridge[k].onTurn === 'function') : typeof bridge[k] !== 'function')),
      extra: Object.keys(bridge).filter((k) => !${JSON.stringify(BRIDGE)}.includes(k) && !${JSON.stringify(BRIDGE_VALUES)}.includes(k)),
      valuesOk: typeof bridge.version === 'string',
      version: bridge.version,
      mediaUrl: typeof bridge.fileUrl === 'function' ? bridge.fileUrl('/tmp/a b.mp4') : null,
      node: typeof window.require + '/' + typeof window.process,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      radius: getComputedStyle(document.documentElement).getPropertyValue('--radius').trim(),
      titlebar: (() => {
        const t = document.querySelector('.titlebar');
        const n = t && t.querySelector('.k-titlebar-name');
        return t ? { h: t.offsetHeight, name: n ? n.textContent : null, title: document.title } : { h: null, name: null, title: document.title };
      })(),
      inlineStyles: document.querySelectorAll('[style]').length,
      hasFooter: !!document.querySelector('footer'),
      siteText: site ? site.innerText.replace(/\\s+/g, ' ').trim() : null,
      licencesText: licences ? licences.innerText.replace(/\\s+/g, ' ').trim() : null,
      licencesFirst: (() => {
        // The licences lead the left place, which the language shares.
        const kids = [...document.querySelectorAll('footer > *')].map((n) => n.id || n.className);
        const left = document.querySelector('footer > .k-footer-start');
        return kids.join(',') === 'k-footer-start,k-footer-promise,site' && !!left && !!left.firstElementChild && left.firstElementChild.id === 'licences';
      })(),
      // The language button is there only when there is a choice to make: with
      // English alone it is absent.
      offered: window.Kit.offered().map(([code]) => code),
      languageButton: !!document.getElementById('language'),
      promise: (document.querySelector('footer .k-footer-promise') || {}).textContent,
      inFooter: !!(site && site.closest('footer')) && !!(licences && licences.closest('footer')),
      title: document.title,
    };
  })()`);

  if (!checks.bridgeIsThere) problems.push('the preload did not expose window.justshots at all');
  if (checks.missing.length) problems.push('the bridge is missing: ' + checks.missing.join(', '));
  if (checks.extra.length) problems.push('the bridge exposes more than it promised: ' + checks.extra.join(', '));
  if (checks.node !== 'undefined/undefined') problems.push('node leaked into the page: ' + checks.node);
  if (!/^justshots-media:\/\//.test(String(checks.mediaUrl))) {
    problems.push('fileUrl does not return a media scheme URL: ' + checks.mediaUrl);
  }
  if (String(checks.mediaUrl).includes(' ')) problems.push('fileUrl left a space unencoded, so paths with spaces will not open');

  // A stylesheet that did not apply is the usual sign of a policy blocking
  // its own assets, so this reads a computed value rather than looking for
  // the tag, which would be there either way.
  if (checks.bodyBackground === 'rgba(0, 0, 0, 0)') {
    problems.push('the stylesheet did not apply, check the Content Security Policy');
  }
  if (!checks.accent) problems.push('--accent is not set, so the house palette is not loaded');
  if (!checks.radius) problems.push('--radius is not set, so the house palette is not loaded');
  // The title strip: under the traffic lights on a Mac; on Windows and Linux
  // the app's own dark title bar, the system buttons' height, with the
  // window's name in it (the kit's frame, decided 2026-11-20).
  if (checks.titlebar.h !== (process.platform === 'darwin' ? 28 : 32)) {
    problems.push(`the title strip on ${process.platform} is ${checks.titlebar.h}px high`);
  }
  if (process.platform === 'darwin' ? checks.titlebar.name !== null : (!checks.titlebar.title || checks.titlebar.name !== checks.titlebar.title)) {
    problems.push(`the title bar's name on ${process.platform}: ${JSON.stringify(checks.titlebar)}`);
  }
  if (checks.inlineStyles) {
    problems.push(`${checks.inlineStyles} style attributes in the page, which the policy blocks. Put them in the stylesheet`);
  }

  if (!checks.hasFooter) problems.push('there is no footer, and the footer is not optional');
  if (!checks.inFooter) problems.push('the two footer controls are not in the footer');
  if (!/^Powered by PonderDev$/.test(String(checks.siteText))) {
    problems.push('the PonderDev credit is wrong or missing: ' + checks.siteText);
  }
  if (!/^Licences and credits$/.test(String(checks.licencesText))) {
    problems.push('the licences control is wrong or missing: ' + checks.licencesText);
  }
  // The kit's footer (decided 2026-11-20): the licences on the left, the
  // promise in the middle and the credit on the right.
  if (!checks.licencesFirst) problems.push('the footer is the licences, then the promise, then the credit: the order is wrong');
  if (checks.promise !== PROMISE) problems.push('the footer promise is wrong: ' + checks.promise);
  if (!checks.valuesOk) problems.push(`the bridge's version should be a string: ${checks.version}`);
  if (checks.languageButton !== (checks.offered.length > 1)) problems.push(`the language button should show only when more than one language is offered: ${checks.offered.join(', ')} / ${checks.languageButton}`);
  // The main side answers the language it is told (kit/lang.cjs through the bridge).
  const told = await win.webContents.executeJavaScript(`window.justshots.language('en')`);
  if (told !== 'en') problems.push('main did not take the window\'s language: ' + told);

  await checkTheWindow(win);
  await checkLayout(win);
  await checkWhere(win);
  await checkFit(win);
  await checkBrowsers(win);
  await checkYourTurn(win);
  await checkHidden(win);
  await checkAgrees(win);
  await checkLanguageSwitch(win);
  await checkTheWalk(win);

  if (shot) fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());

  console.log(problems.length
    ? 'PROBLEMS:\n  ' + problems.join('\n  ')
    : 'window ok: ' + JSON.stringify(checks));
  app.exit(problems.length ? 1 : 0);
});

setTimeout(() => { console.error('timed out'); app.exit(2); }, 240000 * SLOW);
