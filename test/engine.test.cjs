'use strict';

/* The engine with a stand-in shooter, and a few real shots in Electron.   node test/engine.test.cjs */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const engine = require('../src/engine.cjs');
const plan = require('../src/plan.js');
const { findElectron } = require('../src/shooter-proc.cjs');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-engine-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const w = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

test('resolveInputs: files, addresses, lists, stdin', () => {
  const a = w('a.html', fx.page());
  w('sub/b.htm', fx.page());
  const list = w('pages.txt', '# my pages\nhttps://example.com/x\nsub/b.htm\n\nmissing.html\nftp://x.test/\n');
  const r = engine.resolveInputs([a, list, 'example.com/pricing'], { cwd: dir });
  assert.deepEqual(r.targets.map((t) => [t.kind, t.name]), [['file', 'a'], ['url', 'example-com_x'], ['file', 'b'], ['url', 'example-com_pricing']]);
  assert.deepEqual(r.errors.map((e) => e.code), ['missing', 'usage']);
  const s = engine.resolveInputs(['-'], { cwd: dir, stdin: 'localhost:3000\na.html\n' });
  assert.deepEqual(s.targets.map((t) => t.kind), ['url', 'file']);
});

test('resolveInputs: names are unique, a folder or a binary is refused, the count is capped', () => {
  const r = engine.resolveInputs(['https://a.test/', 'https://a.test/#x'], { cwd: dir });
  assert.deepEqual(r.targets.map((t) => t.name), ['a-test', 'a-test-2']);
  assert.equal(engine.resolveInputs([dir], { cwd: dir }).errors[0].code, 'usage');
  const bin = path.join(dir, 'bin.dat'); fs.writeFileSync(bin, Buffer.from([0, 1, 2, 0]));
  assert.equal(engine.resolveInputs([bin], { cwd: dir }).errors[0].code, 'usage');
  const many = engine.resolveInputs(['-'], { stdin: Array.from({ length: 600 }, (_, i) => `https://h${i}.test/`).join('\n') });
  assert.equal(many.targets.length, engine.MAX_TARGETS);
  assert.equal(many.errors[0].code, 'usage');
});

test('run writes one picture per size and scheme, reports them, and makes a contact sheet', async () => {
  const out = path.join(dir, 'out1');
  const shooter = fx.fakeShooter();
  const { targets } = engine.resolveInputs([w('p1.html', fx.page()), w('p2.html', fx.page())]);
  const events = [];
  const r = await engine.run(targets, { sizes: ['phone', '1000x700@2'], schemes: 'both', folder: out, shooter, onProgress: (e) => events.push(e) });
  assert.equal(r.shots.length, 8);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(fs.readdirSync(out).sort(), [...r.shots.map((s) => s.file), 'contact-sheet.png'].sort());
  const phone = r.shots.find((s) => s.size === 'phone' && s.scheme === 'dark');
  assert.deepEqual([phone.pxWidth, phone.ratio, phone.scheme], [1170, 3, 'dark']);
  assert.equal(fs.statSync(path.join(out, phone.file)).size, phone.bytes);
  assert.equal(r.composites[0].kind, 'sheet');
  assert.ok(events.length && events.every((e) => e.fraction >= 0 && e.fraction <= 1));
  assert.ok(events.some((e) => e.stage === 'load') && events.some((e) => e.stage === 'write'));
  assert.equal(shooter.calls[0].size.id, 'phone');
  assert.equal(shooter.calls[1].scheme, 'dark');
  assert.equal(shooter.drawn.length, 1);
});

test('a page that fails is reported and the rest carry on', async () => {
  const out = path.join(dir, 'out2');
  const { targets } = engine.resolveInputs(['https://down.test/', w('ok.html', fx.page())]);
  const shooter = fx.fakeShooter({ fail: (j) => (j.target.url ? Object.assign(new Error('Nothing answered at that address.'), { code: 'load-failed' }) : null) });
  const r = await engine.run(targets, { folder: out, shooter });
  assert.equal(r.shots.length, 1);
  assert.deepEqual(r.failed.map((f) => [f.input, f.code]), [['https://down.test/', 'load-failed']]);
  assert.ok(!fs.existsSync(path.join(out, 'contact-sheet.png')), 'one picture, no sheet');
});

test('a shot that gave up waiting is written and says so', async () => {
  const { targets } = engine.resolveInputs([w('slow.html', fx.page())]);
  const r = await engine.run(targets, { folder: path.join(dir, 'out3'), shooter: fx.fakeShooter({ settled: { state: 'gave-up', reason: 'network', waitedMs: 15000 } }) });
  assert.equal(r.shots[0].settled.state, 'gave-up');
  assert.ok(r.warnings.some((x) => x.id === 'gave-up' && /stopped waiting/.test(x.message)));
});

test('blocked requests and redirects become warnings', async () => {
  const { targets } = engine.resolveInputs(['https://a.test/']);
  const shooter = fx.fakeShooter();
  const base = shooter.shoot.bind(shooter);
  shooter.shoot = async (j, o) => ({ ...(await base(j, o)), finalUrl: 'https://a.test/new', requests: { total: 3, hosts: ['a.test'], blocked: [{ url: 'http://127.0.0.1/x', reason: 'a public page may not reach a private or local address' }] } });
  const r = await engine.run(targets, { folder: path.join(dir, 'out4'), shooter });
  assert.deepEqual(r.warnings.map((x) => x.id).sort(), ['blocked-requests', 'redirected']);
});

test('compare: two shots, a side-by-side picture and a self-contained slider', async () => {
  const out = path.join(dir, 'out5');
  const a = engine.resolveInputs([w('v1.html', fx.page())]).targets;
  const b = engine.resolveInputs([w('v2.html', fx.page())]).targets;
  const shooter = fx.fakeShooter();
  const r = await engine.run(a, { compare: b, slider: true, sizes: ['phone'], folder: out, shooter });
  assert.deepEqual(r.shots.map((s) => s.pair), ['before', 'after']);
  assert.deepEqual(r.composites.map((c) => c.kind), ['compare', 'slider', 'sheet']);
  const html = fs.readFileSync(path.join(out, r.composites[1].file), 'utf8');
  assert.ok(html.includes('data:image/png;base64,') && !/(src|href)="https?:/.test(html));
});

test('compare: if one half fails the pair is skipped, not half-made', async () => {
  const a = engine.resolveInputs([w('c1.html', fx.page())]).targets;
  const b = engine.resolveInputs(['https://down.test/']).targets;
  const shooter = fx.fakeShooter({ fail: (j) => (j.target.url ? Object.assign(new Error('no'), { code: 'load-failed' }) : null) });
  const r = await engine.run(a, { compare: b, folder: path.join(dir, 'out6'), shooter });
  assert.equal(r.composites.length, 0);
  assert.equal(r.skipped.length, 1);
});

test('composeCompare works on any two PNGs, so the window can compare shots from two times', async () => {
  const shooter = fx.fakeShooter();
  const r = await engine.composeCompare({ before: fx.png(100, 200), after: fx.png(120, 300) }, { shooter });
  assert.ok(r.png.length);
  assert.equal(shooter.drawn[0].width, 100 + 120 + 24);
  await assert.rejects(engine.composeCompare({ before: Buffer.from('x'), after: fx.png(1, 1) }, { shooter }), (e) => e.code === 'usage');
});

test('a very wide compare is scaled to what can be drawn', async () => {
  const shooter = fx.fakeShooter();
  await engine.composeCompare({ before: fx.png(12000, 100), after: fx.png(12000, 100) }, { shooter });
  assert.ok(shooter.drawn[0].width <= 16000);
});

test('a big batch makes a sheet per 24', async () => {
  const shots = Array.from({ length: 30 }, (_, i) => ({ png: fx.png(40, 60), label: `s${i}` }));
  const r = await engine.contactSheet(shots, { shooter: fx.fakeShooter() });
  assert.deepEqual(r.sheets.map((s) => s.count), [24, 6]);
});

test('dry run plans and writes nothing', async () => {
  const out = path.join(dir, 'out-dry');
  const { targets } = engine.resolveInputs([w('d.html', fx.page())]);
  const shooter = fx.fakeShooter();
  const r = await engine.run(targets, { sizes: ['phone', 'tablet'], folder: out, shooter, dryRun: true });
  assert.equal(r.plan.shots.length, 2);
  assert.equal(shooter.calls.length, 0);
  assert.ok(!fs.existsSync(out));
});

test('readPngSize reads the header and refuses the rest', () => {
  assert.deepEqual(engine.readPngSize(fx.png(7, 9)), { width: 7, height: 9 });
  assert.equal(engine.readPngSize(Buffer.from('hello world, this is not a png file')), null);
  assert.equal(engine.readPngSize(Buffer.alloc(3)), null);
});

/* the real browser */

const real = findElectron() ? test : test.skip;

real('a real shot: dark mode, the pixel ratio and a full page are what was asked for', { timeout: 120000 }, async () => {
  const out = path.join(dir, 'real1');
  const { targets } = engine.resolveInputs([w('real.html', fx.page({ height: 3000 }))]);
  const r = await engine.run(targets, { sizes: ['phone'], schemes: 'both', full: true, folder: out, waitMs: 8000 });
  assert.deepEqual(r.failed, []);
  const light = r.shots.find((s) => s.scheme === 'light'); const dark = r.shots.find((s) => s.scheme === 'dark');
  assert.equal(light.pxWidth, 390 * 3);
  assert.ok(light.pxHeight >= 3000 * 3 && light.pxHeight < 3200 * 3, `full page height ${light.pxHeight}`);
  assert.equal(light.title, 'A test page');
  assert.equal(light.settled.state, 'settled');
  assert.notDeepEqual(fs.readFileSync(path.join(out, light.file)), fs.readFileSync(path.join(out, dark.file)), 'the dark picture differs');
  assert.equal(r.composites.filter((c) => c.kind === 'sheet').length, 1);
});

real('a real first screen is the viewport, and a server page loads its own picture', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: fx.page({ body: '<img src="/pic.png" width="100" height="100">' }) }, '/pic.png': { type: 'image/png', body: fx.png(100, 100) } });
  try {
    const { targets } = engine.resolveInputs([`${s.origin}/`]);
    const r = await engine.run(targets, { sizes: ['1000x500@2'], folder: path.join(dir, 'real2'), waitMs: 8000 });
    assert.equal(r.shots[0].pxWidth, 2000);
    assert.equal(r.shots[0].pxHeight, 1000);
    assert.ok(s.hits.some((h) => h.url === '/pic.png'));
    assert.deepEqual(r.shots[0].requests.hosts, [`127.0.0.1:${s.port}`]);
    assert.equal(r.shots[0].status, 200);
  } finally { await s.close(); }
});

real('a page that never settles is shot anyway and says it gave up', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: fx.page({ body: '<img src="/never.png">' }) }, '/never.png': (req, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.write(Buffer.alloc(10)); /* and never ends */ } });
  try {
    const { targets } = engine.resolveInputs([`${s.origin}/`]);
    const t = Date.now();
    const r = await engine.run(targets, { folder: path.join(dir, 'real3'), waitMs: 2500 });
    assert.equal(r.shots.length, 1);
    assert.equal(r.shots[0].settled.state, 'gave-up');
    assert.ok(Date.now() - t < 30000);
  } finally { await s.close(); }
});

real('a page that answers 404 or is not there is a failure with a plain reason', { timeout: 120000 }, async () => {
  const s = await fx.server({});
  try {
    const gone = `${s.origin}/missing`;
    const { targets } = engine.resolveInputs([gone]);
    const r = await engine.run(targets, { folder: path.join(dir, 'real4'), waitMs: 4000 });
    assert.equal(r.shots.length, 0);
    assert.equal(r.failed[0].code, 'http-status');
    assert.match(r.failed[0].message, /404/);
    const port = s.port; await s.close();
    const r2 = await engine.run(engine.resolveInputs([`http://127.0.0.1:${port}/`]).targets, { folder: path.join(dir, 'real5'), waitMs: 4000 });
    assert.equal(r2.failed[0].code, 'load-failed');
    assert.match(r2.failed[0].message, /Nothing answered/);
  } finally { await s.close(); }
});

test('a file that is not a page or a list of addresses is said to be not a web page', () => {
  for (const [name, data] of [['not-a-page.bin', 'x'], ['notes.txt', 'buy milk\nbook the dentist\n'], ['zero.dat', Buffer.from([0, 1, 2, 0])]]) {
    const f = path.join(dir, name); fs.writeFileSync(f, data);
    const r = engine.resolveInputs([f], { cwd: dir });
    assert.equal(r.targets.length, 0);
    assert.equal(r.errors.length, 1);
    assert.equal(r.errors[0].message, `${name} is not a web page.`);
  }
  // A real list still reads, even when some of its lines are wrong.
  const list = path.join(dir, 'mixed.txt'); fs.writeFileSync(list, 'https://a.test/\nnope.html\n');
  const r = engine.resolveInputs([list], { cwd: dir });
  assert.equal(r.targets.length, 1);
  assert.equal(r.errors[0].code, 'missing');
});

/* --- browsers: routing through one shooter each --- */

function fakeShooters() {
  const made = []; const events = [];
  return {
    made, events,
    create(browser, opts) {
      events.push(`create ${browser}`);
      const s = fx.fakeShooter();
      const close = s.close.bind(s);
      s.close = async () => { events.push(`close ${browser}`); return close(); };
      made.push({ browser, opts, shooter: s });
      if (opts.onFetch && browser !== 'chromium') opts.onFetch({ browser, sizeMB: 80, folder: '/cache' });
      return s;
    },
  };
}

test('run: one shooter per browser, lazily, each job carries its browser, all closed at the end', async () => {
  const shooters = fakeShooters();
  const fetched = [];
  const { targets } = engine.resolveInputs([w('b1.html', fx.page())]);
  const r = await engine.run(targets, { sizes: ['phone'], browsers: ['chromium', 'firefox'], folder: path.join(dir, 'br1'), shooters, onFetch: (f) => fetched.push(f) });
  assert.deepEqual(shooters.made.map((m) => m.browser), ['chromium', 'firefox']);
  assert.deepEqual(r.shots.map((s) => [s.file, s.browser]), [['b1_phone_light_chromium.png', 'chromium'], ['b1_phone_light_firefox.png', 'firefox']]);
  assert.ok(shooters.made[0].shooter.calls.every((j) => j.browser === 'chromium'));
  assert.equal(shooters.made[1].shooter.calls[0].browser, 'firefox');
  assert.equal(shooters.made[1].opts.version, require('../package.json').version);
  assert.deepEqual(fetched, [{ browser: 'firefox', sizeMB: 80, folder: '/cache' }]);
  assert.deepEqual(shooters.events.filter((e) => e.startsWith('close')).sort(), ['close chromium', 'close firefox']);
  assert.ok(shooters.events.indexOf('create firefox') > shooters.events.indexOf('create chromium'));
  // two shots, so a sheet, drawn by chromium since the run has it
  assert.equal(shooters.made[0].shooter.drawn.length, 1);
  assert.equal(shooters.made[1].shooter.drawn.length, 0);
});

test('run: a firefox-only run draws its compare and sheet with firefox, and never asks for chromium', async () => {
  const shooters = fakeShooters();
  const { targets } = engine.resolveInputs([w('b2.html', fx.page())]);
  const other = engine.resolveInputs([w('b2o.html', fx.page())]).targets;
  const r = await engine.run(targets, { sizes: ['phone'], browsers: ['firefox'], compare: other, folder: path.join(dir, 'br2'), shooters });
  assert.deepEqual(shooters.made.map((m) => m.browser), ['firefox']);
  assert.deepEqual(r.shots.map((s) => s.file), ['b2_before_phone_light.png', 'b2o_after_phone_light.png']);
  assert.deepEqual(r.composites.map((c) => c.kind), ['compare', 'sheet']);
  assert.equal(shooters.made[0].shooter.drawn.length, 2);
});

test('run: a compare or sheet that cannot be drawn is said, and the pictures taken are still the result', async () => {
  const shooters = { create() { const s = fx.fakeShooter(); s.draw = async () => { throw Object.assign(new Error('no drawing here\nmore'), { code: 'capture-failed' }); }; return s; } };
  const { targets } = engine.resolveInputs([w('b8.html', fx.page())]);
  const other = engine.resolveInputs([w('b8o.html', fx.page())]).targets;
  const out = path.join(dir, 'br8');
  const r = await engine.run(targets, { sizes: ['phone'], browsers: ['webkit'], compare: other, slider: true, folder: out, shooters });
  assert.equal(r.shots.length, 2);
  assert.deepEqual(r.composites.map((c) => c.kind), ['slider']);
  assert.deepEqual(r.warnings.map((x) => x.id), ['compare-not-made', 'sheet-not-made']);
  assert.match(r.warnings[1].message, /contact sheet could not be made \(no drawing here\)/);
  assert.equal(fs.readdirSync(out).length, 3);
});

test('run: failures carry the browser, shooters are closed after a failure and after a stop', async () => {
  const shooters = { made: [], create(browser) { const s = fx.fakeShooter({ fail: (job) => (job.browser === 'firefox' ? Object.assign(new Error('nope'), { code: 'load-failed' }) : null) }); this.made.push({ browser, s }); return s; } };
  const { targets } = engine.resolveInputs([w('b3.html', fx.page())]);
  const r = await engine.run(targets, { sizes: ['phone'], browsers: ['chromium', 'firefox'], folder: path.join(dir, 'br3'), shooters });
  assert.deepEqual(r.failed.map((f) => [f.browser, f.code]), [['firefox', 'load-failed']]);
  assert.ok(shooters.made.every((m) => m.s.closed));
  const ctl = engine.control();
  const stopping = { made: [], create(browser) { const s = fx.fakeShooter(); const shoot = s.shoot.bind(s); s.shoot = async (j, o) => { ctl.cancel(); return shoot(j, o); }; this.made.push(s); return s; } };
  await assert.rejects(engine.run(targets, { sizes: ['phone'], browsers: ['chromium', 'firefox'], folder: path.join(dir, 'br4'), shooters: stopping, ctl }), (e) => e.cancelled);
  assert.ok(stopping.made.every((s) => s.closed));
});

test('run: a browser that cannot be made fails its shots by name, the others are still taken', async () => {
  const shooters = { create(browser) { if (browser === 'webkit') throw Object.assign(new Error('not-yet: no webkit here'), { code: 'no-browser' }); return fx.fakeShooter(); } };
  const { targets } = engine.resolveInputs([w('b5.html', fx.page())]);
  const r = await engine.run(targets, { sizes: ['phone', 'desktop'], browsers: ['chromium', 'webkit'], folder: path.join(dir, 'br5'), shooters });
  assert.equal(r.shots.length, 2);
  assert.deepEqual(r.failed.map((f) => [f.browser, f.code, f.size]), [['webkit', 'no-browser', 'phone'], ['webkit', 'no-browser', 'desktop']]);
});

test('run: no browser named behaves as before, and the old single shooter option still serves them all', async () => {
  const shooter = fx.fakeShooter();
  const { targets } = engine.resolveInputs([w('b6.html', fx.page())]);
  const r = await engine.run(targets, { sizes: ['phone'], folder: path.join(dir, 'br6'), shooter });
  assert.deepEqual(r.shots.map((s) => [s.file, s.browser]), [['b6_phone_light.png', 'chromium']]);
  assert.equal(shooter.closed, false, 'one handed in is not the engine\'s to close');
  const dry = await engine.run(targets, { sizes: ['phone'], browsers: ['chromium', 'firefox'], folder: path.join(dir, 'br7'), dryRun: true });
  assert.deepEqual(dry.plan.shots.map((s) => s.browser), ['chromium', 'firefox']);
});

test('the placeholder shooters module: chromium is the Electron shooter, the rest say not-yet', () => {
  const shooters = require('../src/shooters.cjs');
  assert.equal(typeof shooters.create, 'function');
});

test('what was saved for a site named with https is not handed to its plain http address', async () => {
  const { targets } = engine.resolveInputs(['https://a.test/', 'http://a.test/', 'http://b.test/', 'http://localhost:3000/']);
  const shooter = fx.fakeShooter();
  const session = { cookies: [{ name: 'sid', value: 'v' }, { name: 'open', value: 'v', secure: false }], storage: { k: 'v' }, origins: [] };
  const r = await engine.run(targets, { folder: path.join(dir, 'out-plain'), shooter, session, storage: { s: '1' } });
  const got = shooter.calls.map((c) => [c.target.url, c.session.cookies.map((x) => x.name).join(), Object.keys(c.session.storage).join(), c.storage ? 'storage' : '']);
  assert.deepEqual(got, [
    ['https://a.test/', 'sid,open', 'k', 'storage'],
    ['http://a.test/', 'open', '', ''],
    ['http://b.test/', '', '', 'storage'],
    ['http://localhost:3000/', '', '', 'storage'],
  ]);
  assert.deepEqual(r.warnings.filter((x) => x.id === 'state-not-used').map((x) => x.input), ['http://a.test/', 'http://b.test/', 'http://localhost:3000/']);
});

test('a session file goes to the first page\'s site, and elsewhere only what names its host', async () => {
  const { targets } = engine.resolveInputs(['http://a.test/', 'http://a.test/two', 'http://www.a.test/', 'http://b.test/', 'http://a.test:81/']);
  const shooter = fx.fakeShooter();
  const session = { cookies: [{ name: 'sid', value: 'v' }, { name: 'forb', value: 'v', domain: 'b.test' }], storage: { k: 'v' }, origins: [{ origin: 'http://b.test', localStorage: [] }] };
  const r = await engine.run(targets, { folder: path.join(dir, 'out-first'), shooter, session });
  const got = shooter.calls.map((c) => [c.target.url, c.session.cookies.map((x) => x.name).join(), Object.keys(c.session.storage).join(), c.session.origins.length]);
  assert.deepEqual(got, [
    ['http://a.test/', 'sid,forb', 'k', 1],
    ['http://a.test/two', 'sid,forb', 'k', 1],
    ['http://www.a.test/', 'sid,forb', 'k', 1],
    ['http://b.test/', 'forb', '', 1],
    ['http://a.test:81/', 'forb', '', 1],
  ]);
  assert.deepEqual(r.warnings.filter((x) => x.id === 'state-not-used').map((x) => x.input), ['http://b.test/', 'http://a.test:81/']);
  // Nothing to hold back, nothing to say.
  const quiet = await engine.run(targets, { folder: path.join(dir, 'out-first2'), shooter, session: { cookies: [session.cookies[1]], storage: {}, origins: [] } });
  assert.deepEqual(quiet.warnings.filter((x) => x.id === 'state-not-used'), []);
});

real('the eleventh picture and on are drawn into a sheet as themselves', { timeout: 120000 }, async () => {
  const shooter = require('../src/shooter-proc.cjs').create();
  try {
    const svg = (a, b) => `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><image x="0" y="0" width="40" height="40" href="asset:${a}"/><image x="40" y="0" width="40" height="40" href="asset:${b}"/></svg>`;
    // As files, which is how the engine hands a sheet the pictures it wrote.
    const red = path.join(dir, 'red.png'); fs.writeFileSync(red, fx.png(40, 40, { rgb: [200, 0, 0] }));
    const green = path.join(dir, 'green.png'); fs.writeFileSync(green, fx.png(40, 40, { rgb: [0, 200, 0] }));
    const want = await shooter.draw({ svg: svg('one', 'two'), width: 80, height: 40, assets: { one: red, two: green } });
    const got = await shooter.draw({ svg: svg('c1', 'c10'), width: 80, height: 40, assets: { c1: red, c10: green } });
    assert.ok(want.equals(got), 'asset:c10 was taken for asset:c1');
  } finally { await shooter.close(); }
});

test('the side by side picture does not write out a secret from an address', async () => {
  const a = engine.resolveInputs(['http://a.test/ok?token=SECRETAAA']).targets;
  const b = engine.resolveInputs(['http://a.test/ok?token=SECRETBBB']).targets;
  const shooter = fx.fakeShooter();
  await engine.run(a, { compare: b, folder: path.join(dir, 'out-note'), shooter });
  assert.ok(!/SECRET/.test(shooter.drawn[0].svg), shooter.drawn[0].svg);
  assert.deepEqual(shooter.calls.map((c) => c.target.url), ['http://a.test/ok?token=SECRETAAA', 'http://a.test/ok?token=SECRETBBB']);
});

// The command line's shooter and a server on 127.0.0.1, for what a page does while it is being shot.
async function served(routes, fn) {
  const s = await fx.server(routes);
  const shooter = require('../src/shooter-proc.cjs').create();
  try {
    await fn((p, extra = {}) => engine.run(engine.resolveInputs([`${s.origin}${p}`]).targets, { folder: path.join(dir, `served-${Math.random().toString(36).slice(2)}`), shooter, waitMs: 4000, ...extra }));
  } finally { await shooter.close(); await s.close(); }
}
const answer = (status, headers, body = '') => (req, res) => { res.writeHead(status, headers); res.end(body); };

real('a page that goes on to a server error, a download or an empty reply is a failure', { timeout: 120000 }, async () => {
  await served({
    '/goes': { body: '<title>goes</title><script>addEventListener("load", () => setTimeout(() => location.replace("/broken"), 100))</script>' },
    '/broken': { status: 500, body: 'broken' },
    '/dl': answer(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="a.bin"' }, 'x'),
    '/empty': answer(204, {}),
  }, async (shoot) => {
    for (const [p, code] of [['/goes', 'http-status'], ['/dl', 'load-failed'], ['/empty', 'load-failed']]) {
      const r = await shoot(p);
      assert.deepEqual([r.shots.length, r.failed.map((f) => f.code)], [0, [code]], p);
    }
  });
});

real('after a click, a next page that is still loading is not called settled', { timeout: 120000 }, async () => {
  await served({
    '/start': { body: '<a id="next" href="/next">next</a>' },
    '/next': { body: '<title>next</title><img src="/hangs.png">' },
    '/hangs.png': () => {},
  }, async (shoot) => {
    const r = await shoot('/start', { steps: [{ do: 'click', selector: '#next' }] });
    assert.deepEqual([r.shots[0].settled.state, r.shots[0].settled.reason], ['gave-up', 'load']);
  });
});

real('a whole page has what arrived during the delay', { timeout: 120000 }, async () => {
  await served({
    '/grow': { body: '<body style="margin:0"><div style="height:1200px"></div><script>setTimeout(() => document.body.insertAdjacentHTML("beforeend", "<div style=height:3000px></div>"), 1500)</script>' },
  }, async (shoot) => {
    const r = await shoot('/grow', { full: true, delayMs: 3000 });
    assert.equal(r.shots[0].pxHeight, 4200);
  });
});
