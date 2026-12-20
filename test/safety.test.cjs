'use strict';

/*
 * Every safety promise of CONTRACT.md section 6 and the network rule, each
 * with a test. The ones about what a page may load run in the real browser,
 * against generated pages and a server on 127.0.0.1.   node test/safety.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const engine = require('../src/engine.cjs');
const { findElectron } = require('../src/shooter-proc.cjs');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-safety-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const w = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const one = (f) => engine.resolveInputs([f]).targets;
// An address nobody owns (documentation range), built so no address is written in the file.
const TEST_NET = [203, 0, 113, 9].join('.');
const real = findElectron() ? test : test.skip;

test('a file that exists is never overwritten', async () => {
  const out = path.join(dir, 'keep');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'mine_desktop_light.png'), 'precious');
  const r = await engine.run(one(w('mine.html', fx.page())), { folder: out, shooter: fx.fakeShooter() });
  assert.equal(fs.readFileSync(path.join(out, 'mine_desktop_light.png'), 'utf8'), 'precious');
  assert.equal(r.shots[0].file, 'mine_desktop_light 2.png');
  const r2 = await engine.run(one(path.join(dir, 'mine.html')), { folder: out, shooter: fx.fakeShooter() });
  assert.equal(r2.shots[0].file, 'mine_desktop_light 3.png');
});

test('nothing is written outside the folder, and no part file stays', async () => {
  const before = fs.readdirSync(dir).sort();
  const out = path.join(dir, 'only-here');
  await engine.run(one(w('inside.html', fx.page())), { folder: out, shooter: fx.fakeShooter() });
  assert.deepEqual(fs.readdirSync(dir).filter((n) => !before.includes(n) && n !== 'inside.html').sort(), ['only-here']);
  assert.ok(fs.readdirSync(out).every((n) => !n.endsWith('.part') && !n.startsWith('.')));
});

test('a folder that is a file is a usage error and nothing is shot', async () => {
  const f = w('afile', 'x');
  const shooter = fx.fakeShooter();
  await assert.rejects(engine.run(one(w('z.html', fx.page())), { folder: f, shooter }), (e) => e.code === 'usage');
  assert.equal(shooter.calls.length, 0);
});

test('stopping leaves finished pictures and no part file', async () => {
  const out = path.join(dir, 'stopped');
  const ctl = engine.control();
  const targets = engine.resolveInputs([w('s1.html', fx.page()), w('s2.html', fx.page()), w('s3.html', fx.page())]).targets;
  const shooter = fx.fakeShooter({ delayMs: 20 });
  const base = shooter.shoot.bind(shooter);
  let n = 0;
  shooter.shoot = async (j, o) => { const r = await base(j, o); if (++n === 1) ctl.cancel(); return r; };
  await assert.rejects(engine.run(targets, { folder: out, shooter, ctl }), (e) => e.cancelled === true && e.code === 'cancelled');
  assert.ok(fs.readdirSync(out).every((f) => !f.includes('.part') && f.endsWith('.png')));
  assert.ok(fs.readdirSync(out).length <= 1);
});

test('a shooter the caller handed in is the caller\'s to close', async () => {
  const shooter = fx.fakeShooter();
  await engine.run(one(w('h.html', fx.page())), { folder: path.join(dir, 'h'), shooter });
  assert.equal(shooter.closed, false);
});

test('with no browser the run says so plainly and makes nothing', async () => {
  const keep = process.env.JUSTSHOTS_ELECTRON;
  process.env.JUSTSHOTS_ELECTRON = path.join(dir, 'no-such-electron');
  try {
    await assert.rejects(engine.run(one(w('nb.html', fx.page())), { folder: path.join(dir, 'nb') }), (e) => e.code === 'no-electron' && /no browser/i.test(e.message));
    assert.ok(!fs.existsSync(path.join(dir, 'nb')), 'nothing made');
  } finally { if (keep === undefined) delete process.env.JUSTSHOTS_ELECTRON; else process.env.JUSTSHOTS_ELECTRON = keep; }
});

test('a page\'s own text never reaches a result as control characters', async () => {
  const shooter = fx.fakeShooter({ fail: () => Object.assign(new Error('bad \u001b[31mred\nline'), { code: 'load-failed' }) });
  const r = await engine.run(one(w('ctl.html', fx.page())), { folder: path.join(dir, 'ctl'), shooter });
  assert.ok(!/[\u0000-\u001f]/.test(r.failed[0].message));
});

/* in the real browser */

async function shootOne(target, extra = {}) {
  return engine.run(target, { folder: path.join(dir, `r-${Math.random().toString(36).slice(2)}`), waitMs: 5000, ...extra });
}

real('a local file reads its own folder and nothing outside it, not even through a link', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/secret.png': { type: 'image/png', body: fx.png(5, 5) } });
  try {
    const secretDir = path.join(dir, 'secret'); fs.mkdirSync(secretDir, { recursive: true });
    fs.writeFileSync(path.join(secretDir, 'out.png'), fx.png(5, 5));
    const site = path.join(dir, 'site'); fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, 'own.png'), fx.png(5, 5));
    let linked = true;
    try { fs.symlinkSync(secretDir, path.join(site, 'link')); } catch (e) { linked = false; }
    const body = `<img src="own.png"><img src="../secret/out.png"><img src="link/out.png"><img src="${s.origin}/secret.png">`;
    const r = await shootOne(one(w('site/index.html', fx.page({ body }))));
    const blocked = r.shots[0].requests.blocked.map((b) => b.reason);
    assert.equal(s.hits.length, 0, 'the local server was not touched by a local file');
    assert.ok(blocked.some((x) => /outside the page's folder/.test(x)));
    assert.ok(blocked.some((x) => /may not reach the network around it/.test(x)));
    assert.ok(blocked.length >= (linked ? 3 : 2), JSON.stringify(blocked));
    assert.ok(r.warnings.some((x) => x.id === 'blocked-requests'));
  } finally { await s.close(); }
});

real('--allow-local lets a local file reach its own local server', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/api.png': { type: 'image/png', body: fx.png(5, 5) } });
  try {
    const r = await shootOne(one(w('allow/index.html', fx.page({ body: `<img src="${s.origin}/api.png">` }))), { allowLocal: true });
    assert.ok(s.hits.some((h) => h.url === '/api.png'));
    assert.deepEqual(r.shots[0].requests.blocked, []);
  } finally { await s.close(); }
});

real('a web page may not read a file on the machine', { timeout: 120000 }, async () => {
  const secret = w('web/secret.png', fx.png(5, 5));
  const s = await fx.server({ '/': { body: fx.page({ body: `<img src="${require('node:url').pathToFileURL(secret).href}" onload="document.title='loaded'" onerror="document.title='refused'">` }) } });
  try {
    // Chromium itself refuses this before our rule sees it; either way the file is not read.
    const r = await shootOne(one(`${s.origin}/`));
    assert.equal(r.shots[0].title, 'refused');
  } finally { await s.close(); }
});

real('--offline refuses a public address and still loads a local server', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: fx.page({ body: `<img src="http://${TEST_NET}/x.png"><img src="/own.png">` }) }, '/own.png': { type: 'image/png', body: fx.png(5, 5) } });
  try {
    const r = await shootOne(one(`${s.origin}/`), { offline: true });
    assert.ok(r.shots[0].requests.blocked.some((b) => /offline/.test(b.reason) && b.url.includes(TEST_NET)));
    assert.ok(s.hits.some((h) => h.url === '/own.png'));
  } finally { await s.close(); }
});

real('a page cannot get a permission or open a window', { timeout: 120000 }, async () => {
  const s = await fx.server({
    '/': { body: fx.page({ body: '<script>Promise.resolve().then(()=>navigator.permissions.query({name:"geolocation"})).then(p=>{document.title="geo:"+p.state}).catch(()=>{document.title="geo:error"});window.open("/popup");</script>' }) },
    '/popup': { body: '<p>popup</p>' },
  });
  try {
    const r = await shootOne(one(`${s.origin}/`));
    assert.ok(/geo:(denied|error)/.test(r.shots[0].title), r.shots[0].title);
    assert.ok(!s.hits.some((h) => h.url === '/popup'), 'the pop-up never loaded');
  } finally { await s.close(); }
});

real('the page has no node, sends no cookies, and says what it is', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: fx.page({ body: '<script>document.title = [typeof require, typeof process, typeof module].join(",")</script>' }) } });
  try {
    const r = await shootOne(one(`${s.origin}/`));
    assert.equal(r.shots[0].title, 'undefined,undefined,undefined');
    const h = s.hits[0].headers;
    assert.ok(!h.cookie && !h.referer && !h.authorization);
    assert.match(h['user-agent'], /JustShots\//);
    assert.ok(!/Electron/.test(h['user-agent']));
  } finally { await s.close(); }
});

real('nothing is kept between shots: a cookie set by one page is not sent on the next', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': (req, res) => { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'a=1; Max-Age=999' }); res.end(fx.page()); } });
  try {
    await shootOne(one(`${s.origin}/`));
    await shootOne(one(`${s.origin}/`));
    assert.ok(s.hits.every((h) => !h.headers.cookie));
  } finally { await s.close(); }
});

real('a server that never answers ends in an answer, not a hang', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': () => { /* never answers */ } });
  try {
    const t = Date.now();
    const r = await shootOne(one(`${s.origin}/`), { waitMs: 3000 });
    assert.ok(Date.now() - t < 12000, `bounded by --wait, took ${Date.now() - t} ms`);
    assert.equal(r.shots.length + r.failed.length, 1);
  } finally { await s.close(); }
});

real('a full page taller than the limit is cut and says so', { timeout: 180000 }, async () => {
  const r = await shootOne(one(w('tall.html', fx.page({ height: 20000 }))), { full: true, sizes: ['1000x500'] });
  assert.equal(r.shots[0].truncated, true);
  assert.equal(r.shots[0].pxHeight, 16000);
  assert.ok(r.warnings.some((x) => x.id === 'truncated'));
});

real('stopping a real run kills the browser and leaves no file behind', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': () => { /* never answers */ } });
  try {
    const ctl = engine.control();
    const out = path.join(dir, 'real-stop');
    const run = engine.run(one(`${s.origin}/`), { folder: out, waitMs: 20000, ctl });
    await new Promise((resolve) => { const t = setInterval(() => { if (s.hits.length) { clearInterval(t); resolve(); } }, 20); });
    ctl.cancel();
    await assert.rejects(run, (e) => e.cancelled === true);
    assert.deepEqual(fs.readdirSync(out), []);
  } finally { await s.close(); }
});
