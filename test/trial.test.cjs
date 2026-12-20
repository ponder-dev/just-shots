'use strict';

/*
 * What a trial on a real site asked for: a lazy picture in an element shot, a site that keeps its
 * own theme in storage, a compare with named sides, and padding that follows the theme.
 * Generated pages on a server on 127.0.0.1; real shots where a browser is needed.
 *   node test/trial.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const plan = require('../src/plan.js');
const engine = require('../src/engine.cjs');
const { findElectron } = require('../src/shooter-proc.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-trial-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const real = findElectron() ? test : test.skip;
const w = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };
const one = (f) => engine.resolveInputs([f]).targets;
const T = (name) => ({ kind: 'url', input: `https://${name}.example/`, url: `https://${name}.example/`, name });

function cliAsync(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: dir, env: process.env });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('close', (status) => {
      clearTimeout(timer);
      const lines = args.includes('--json') ? stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      resolve({ status, stdout, stderr, lines });
    });
  });
}

const routes = {
  // An element a long way down the page whose picture loads only when it is seen.
  '/lazy': { body: fx.page({ body: '<div style="height:3000px"></div><div id="gallery" style="width:200px;height:120px"><img loading="lazy" src="/lazy.png" width="200" height="120" alt=""></div>' }) },
  '/lazy.png': { type: 'image/png', body: fx.png(200, 120) },
  // A site with its own theme switch, kept in localStorage: it ignores the system setting.
  '/themed': { body: '<!doctype html><html><head><meta charset="utf-8"><title>themed</title><style>body{margin:0;min-height:100vh;background:#fff;color:#000}body.dark{background:#101820;color:#fff}</style></head><body><h1>Site</h1><script>var t = localStorage.getItem("theme") || "light"; document.body.className = t; document.title = "theme=" + t;</script></body></html>' },
};

/* --- the plan: names, labels --------------------------------------------------------------- */

test('compare: each side is named after its own page and its label, and --labels is read', () => {
  const p = plan.planShots([T('a')], { compare: [T('b')] });
  assert.deepEqual(p.shots.map((s) => s.file), ['a_before_desktop_light.png', 'b_after_desktop_light.png']);
  assert.equal(p.compares[0].compare, 'a_desktop_light_compare.png');
  const q = plan.planShots([T('a')], { compare: [T('a')], labels: ['7 out', '14 out'], slider: true });
  assert.deepEqual(q.shots.map((s) => s.file), ['a_7-out_desktop_light.png', 'a_14-out_desktop_light.png']);
  assert.equal(q.compares[0].compare, 'a_7-out-vs-14-out_desktop_light_compare.png');
  assert.equal(q.compares[0].slider, 'a_7-out-vs-14-out_desktop_light_slider.html');
  assert.deepEqual(plan.parseLabels(' 7 out , 14 out '), ['7 out', '14 out']);
  for (const bad of ['one', 'a,b,c', 'a,', ',b', '']) assert.throws(() => plan.parseLabels(bad), (e) => e.code === 'usage', bad);
  assert.throws(() => plan.parseLabels(`${'x'.repeat(41)},b`), (e) => e.code === 'usage');
  // Two labels that read the same still make two files.
  assert.notEqual(plan.planShots([T('a')], { compare: [T('a')], labels: ['v1', 'v1'] }).shots[1].file, plan.planShots([T('a')], { compare: [T('a')], labels: ['v1', 'v1'] }).shots[0].file);
});

test('the side by side says which side is which, with the labels and the addresses', () => {
  const { svg } = plan.compareSvg({ before: { uri: 'asset:before', width: 400, height: 300 }, after: { uri: 'asset:after', width: 400, height: 200 }, labels: ['7 out', '14 out'], notes: ['staging.example.com/pricing', 'example.com/pricing'] });
  assert.match(svg, />7 out</);
  assert.match(svg, />14 out</);
  assert.match(svg, /staging\.example\.com\/pricing/);
  assert.match(svg, /example\.com\/pricing/);
  assert.ok(svg.indexOf('staging.example.com') < svg.indexOf('>14 out<'), 'the first label and its address come before the second');
});

/* --- the padding and the page round the pictures follow the theme -------------------------- */

test('padding, page and text follow the theme in the side by side, the contact sheet and the slider', () => {
  const side = (scheme) => plan.compareSvg({ before: { uri: 'x', width: 100, height: 100 }, after: { uri: 'y', width: 100, height: 50 }, scheme }).svg;
  assert.match(side('light'), /#e9e9ee/);
  const dark = side('dark');
  assert.ok(!/#e9e9ee|#ffffff|#1d1d1f/i.test(dark), 'no light grey, white page or dark ink left in a dark picture');
  assert.match(dark, /#23242c/);
  const cell = { uri: 'z', width: 100, height: 100, label: 'a' };
  assert.ok(!/#ececf1|#ffffff/i.test(plan.contactSheetSvg([cell], { scheme: 'dark' }).svg));
  assert.match(plan.contactSheetSvg([cell]).svg, /#ececf1/);
  const slider = plan.sliderHtml({ before: { uri: 'data:a', width: 10, height: 10 }, after: { uri: 'data:b', width: 10, height: 10 }, scheme: 'dark' });
  assert.ok(!/#e9e9ee|#f4f4f7/i.test(slider));
  assert.equal(plan.setScheme(['dark', 'dark']), 'dark');
  assert.equal(plan.setScheme(['dark', 'light']), 'light');
  assert.equal(plan.setScheme([]), 'light');
});

test('the run draws a dark pair on dark padding, with the labels and the address of each side', async () => {
  const shooter = fx.fakeShooter();
  const out = path.join(dir, 'fake-pair');
  const r = await engine.run([T('a')], { folder: out, shooter, schemes: 'dark', compare: [T('b')], labels: ['Left', 'Right'], sheet: false });
  assert.equal(r.composites.length, 1);
  const svg = shooter.drawn[0].svg;
  assert.match(svg, />Left/);
  assert.match(svg, />Right/);
  assert.match(svg, /a\.example/);
  assert.match(svg, /b\.example/);
  assert.match(svg, /#23242c/);
  assert.ok(!/#e9e9ee/.test(svg));
  assert.deepEqual(r.shots.map((s) => s.file), ['a_left_desktop_dark.png', 'b_right_desktop_dark.png']);
  const plain = fx.fakeShooter();
  await engine.run([T('a')], { folder: path.join(dir, 'fake-plain'), shooter: plain, compare: [T('b')], sheet: false });
  assert.match(plain.drawn[0].svg, />Before/);
  assert.match(plain.drawn[0].svg, />After/);
  assert.match(plain.drawn[0].svg, /#e9e9ee/, 'a light pair keeps the light padding');
});

test('a theme the page showed names the file, and a storage file for each theme is handed to its shots', async () => {
  const shooter = fx.fakeShooter({ extra: (job) => ({ shown: job.storage && job.storage.theme === 'dark' ? 'dark' : 'light' }) });
  const out = path.join(dir, 'fake-theme');
  const r = await engine.run([T('a')], { folder: out, shooter, schemes: 'both', storageBy: { dark: { theme: 'dark' } }, storage: { keep: '1' }, sheet: false });
  assert.deepEqual(shooter.calls.map((j) => [j.scheme, j.storage]), [['light', { keep: '1' }], ['dark', { keep: '1', theme: 'dark' }]]);
  assert.deepEqual(r.shots.map((s) => s.file), ['a_desktop_light.png', 'a_desktop_dark.png']);
  // Storage that makes a light-asked shot dark: the file says dark, and so does the note.
  const odd = fx.fakeShooter({ extra: () => ({ shown: 'dark' }) });
  const r2 = await engine.run([T('a')], { folder: path.join(dir, 'fake-odd'), shooter: odd, storage: { theme: 'dark' }, sheet: false });
  assert.equal(r2.shots[0].file, 'a_desktop_dark.png');
  assert.equal(r2.shots[0].scheme, 'dark');
  assert.equal(r2.shots[0].asked, 'light');
  assert.ok(r2.warnings.some((x) => x.id === 'theme-differs'));
  // With nothing of the person's set, the name is what was asked, whatever the page looks like.
  const plain = await engine.run([T('a')], { folder: path.join(dir, 'fake-asked'), shooter: odd, sheet: false });
  assert.equal(plain.shots[0].file, 'a_desktop_light.png');
  assert.ok(!plain.warnings.some((x) => x.id === 'theme-differs'));
});

/* --- the real browser ----------------------------------------------------------------------- */

real('--selector: a lazy picture in the element is loaded before the shot', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const r = await engine.run(one(`${s.origin}/lazy`), { folder: path.join(dir, 'real-lazy'), waitMs: 8000, selector: '#gallery' });
    assert.deepEqual(r.failed, []);
    assert.deepEqual([r.shots[0].pxWidth, r.shots[0].pxHeight], [200, 120]);
    assert.ok(s.hits.some((h) => h.url === '/lazy.png'), 'the picture under the fold was fetched');
    // The page's first screen alone never asks for it.
    const before = s.hits.length;
    await engine.run(one(`${s.origin}/lazy`), { folder: path.join(dir, 'real-lazy-top'), waitMs: 8000 });
    assert.ok(!s.hits.slice(before).some((h) => h.url === '/lazy.png'), 'a plain shot does not scroll');
  } finally { await s.close(); }
});

real('a site with its own theme: a file for each theme, named by what the page showed', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const lightFile = w('theme-light.json', '{"theme":"light"}');
    const darkFile = w('theme-dark.json', '{"theme":"dark"}');
    const out = path.join(dir, 'cli-themed');
    const r = await cliAsync([`${s.origin}/themed`, '--json', '--both', '--storage-light', lightFile, '--storage-dark', darkFile, '--no-sheet', '-o', out, '--wait', '8']);
    assert.equal(r.status, 0, r.stderr);
    const shots = r.lines.filter((l) => l.action === 'shot');
    assert.deepEqual(shots.map((l) => [l.scheme, l.title, l.warnings.map((x) => x.id)]), [['light', 'theme=light', []], ['dark', 'theme=dark', []]]);
    assert.deepEqual(shots.map((l) => l.file), [`127-0-0-1-${s.port}_themed_desktop_light.png`, `127-0-0-1-${s.port}_themed_desktop_dark.png`]);
    // One storage file for the one theme the site is in, asked for as light: the file says dark.
    const out2 = path.join(dir, 'cli-themed-odd');
    const d = await cliAsync([`${s.origin}/themed`, '--json', '--storage', darkFile, '-o', out2, '--wait', '8']);
    const one1 = d.lines.find((l) => l.action === 'shot');
    assert.equal(one1.scheme, 'dark');
    assert.equal(one1.asked, 'light');
    assert.match(one1.file, /_desktop_dark\.png$/);
    assert.deepEqual(one1.warnings.map((x) => x.id), ['theme-differs']);
    // The same site with nothing set follows nothing, and a light page asked for light is light.
    const e = await cliAsync([`${s.origin}/themed`, '--json', '-o', path.join(dir, 'cli-themed-plain'), '--wait', '8']);
    assert.match(e.lines.find((l) => l.action === 'shot').file, /_desktop_light\.png$/);
  } finally { await s.close(); }
});

real('--compare with --labels: the files and the picture say which is which', { timeout: 120000 }, async () => {
  const a = w('v1.html', '<!doctype html><title>v1</title><h1>One</h1>');
  const b = w('v2.html', '<!doctype html><title>v2</title><h1>Two</h1><p>more</p>');
  const r = await cliAsync([a, '--compare', b, '--labels', '7 out,14 out', '--dark', '--no-sheet', '--json', '-o', path.join(dir, 'cli-labels'), '--wait', '8']);
  assert.equal(r.status, 0, r.stderr);
  const files = r.lines.filter((l) => l.type === 'result').map((l) => l.file);
  assert.deepEqual(files, ['v1_7-out_desktop_dark.png', 'v2_14-out_desktop_dark.png', 'v1_7-out-vs-14-out_desktop_dark_compare.png']);
  for (const f of files) assert.ok(fs.existsSync(path.join(dir, 'cli-labels', f)), f);
  const bad = await cliAsync([a, '--labels', 'x,y', '--json']);
  assert.equal(bad.status, 2);
  assert.match(bad.lines[0].message, /--labels goes with --compare/);
  const bad2 = await cliAsync([a, '--compare', b, '--labels', 'only', '--json']);
  assert.equal(bad2.status, 2);
  assert.match(bad2.lines[0].message, /two labels/);
});

test('--help and --describe carry the new options, and the README tells which side is which', () => {
  const { spawnSync } = require('node:child_process');
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' }).stdout;
  for (const f of ['--labels', '--storage-light', '--storage-dark']) assert.ok(help.includes(f), f);
  const described = JSON.parse(spawnSync(process.execPath, [CLI, '--describe'], { encoding: 'utf8' }).stdout);
  for (const f of ['--labels', '--storage-light', '--storage-dark']) assert.ok(described.options.some((o) => o.flags.includes(f)), f);
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.match(readme, /Before.*left|left.*Before/i);
  assert.match(readme, /--labels/);
  assert.match(readme, /--storage-dark/);
});
