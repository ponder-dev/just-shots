'use strict';

/*
 * What Just Shots says about a broken page, and the things it can do before a shot: page errors,
 * failed requests, --strict, one element, waiting for the page, state and a session from a file,
 * and a label on the picture. Generated pages on a server on 127.0.0.1; real shots.
 *   node test/pagecheck.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const engine = require('../src/engine.cjs');
const { findElectron } = require('../src/shooter-proc.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-pagecheck-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const real = findElectron() ? test : test.skip;
const w = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };
const one = (f) => engine.resolveInputs([f]).targets;
const read = (folder, r) => fs.readFileSync(path.join(folder, r.file));

const routes = {
  // Every kind of trouble at once: a stylesheet and a script that answer 404, a missing picture, a
  // console.error line and an uncaught error.
  '/broken': { body: fx.page({ extra: '<link rel="stylesheet" href="/missing.css"><script src="/gone.js"></script>', body: '<img src="/missing.png" width="10" height="10"><script>console.error("logged problem"); setTimeout(function () { throw new Error("thrown problem"); }, 20);</script>' }) },
  '/good': { body: fx.page({ body: '<h1>All well</h1>' }) },
  '/card': { body: fx.page({ body: '<div id="card" style="margin:600px 40px 0;width:300px;height:120px;background:#2a7"></div><div id="hidden" style="display:none">x</div>' }) },
  '/late': { body: '<!doctype html><html><head><meta charset="utf-8"><title>early</title></head><body><h1>Late</h1><script>setTimeout(function () { document.title = "ready"; window.drawn = true; }, 900);</script></body></html>' },
  '/state': { body: fx.page({ body: '<script>document.title = "theme=" + localStorage.getItem("theme") + ";extra=" + localStorage.getItem("extra");</script>' }) },
  '/who': (req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><title>${/(^|; )sid=/.test(String(req.headers.cookie || '')) ? 'signed in' : 'signed out'}</title><body>x</body>`); },
};

// Asynchronous, so the server in this process can answer while the command line runs.
function cliAsync(args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: dir, env });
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
// For the ones that need no server.
function cli(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 120000 });
  const lines = args.includes('--json') ? (r.stdout || '').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...r, lines };
}

/* --- the engine's words, with a stand-in shooter ------------------------------------------ */

test('page errors and failed requests become warnings, and a clean shot has neither', async () => {
  const shooter = fx.fakeShooter({ extra: (job) => (job.target.url ? { pageErrors: [{ message: 'Error: boom' }, { message: 'logged' }], requests: { total: 3, hosts: [], blocked: [], failed: [{ url: 'https://a.test/x.js', status: 404 }, { url: 'https://a.test/y.png', reason: 'ERR_CONNECTION_REFUSED' }] } } : {}) });
  const { targets } = engine.resolveInputs(['https://a.test/', w('clean.html', fx.page())]);
  const r = await engine.run(targets, { folder: path.join(dir, 'fake1'), shooter });
  const bad = r.shots.find((s) => s.input === 'https://a.test/'); const clean = r.shots.find((s) => s.input !== 'https://a.test/');
  assert.deepEqual(bad.pageErrors, [{ message: 'Error: boom' }, { message: 'logged' }]);
  assert.equal(bad.requests.failed.length, 2);
  assert.deepEqual(clean.pageErrors, []);
  assert.deepEqual(clean.requests.failed, []);
  const ids = (file) => r.warnings.filter((x) => x.file === file).map((x) => x.id);
  assert.deepEqual(ids(bad.file), ['page-errors', 'failed-requests']);
  assert.deepEqual(ids(clean.file), []);
  assert.match(r.warnings[0].message, /2 errors came from the page/);
  assert.match(r.warnings[1].message, /404/);
});

test('the job carries what the person asked for, and the label that found nothing is a warning', async () => {
  const shooter = fx.fakeShooter({ extra: () => ({ markMissed: true, crop: { x: 1, y: 2, width: 30, height: 40 } }) });
  const { targets } = engine.resolveInputs([w('job.html', fx.page())]);
  const r = await engine.run(targets, { folder: path.join(dir, 'fake2'), shooter, selector: '#a', waitFor: 'window.x', storage: { k: 'v' }, session: { cookies: [], storage: {}, origins: [] }, mark: { text: 'T', at: '#b' } });
  const job = shooter.calls[0];
  assert.deepEqual([job.selector, job.waitFor, job.storage, job.mark], ['#a', 'window.x', { k: 'v' }, { text: 'T', at: '#b' }]);
  assert.deepEqual(r.shots[0].crop, { x: 1, y: 2, width: 30, height: 40 });
  assert.ok(r.warnings.some((x) => x.id === 'mark-missed'));
  // Nothing the person supplied is in the result.
  assert.ok(!JSON.stringify(r).includes('"k":"v"'));
});

test('a session never goes to the page to compare with, and storage only to its own origin', async () => {
  const a = one('http://one.test/a'); const b = one('http://two.test/b'); const c = one('http://one.test/c');
  const session = { cookies: [{ name: 'sid', value: 'x' }], storage: { k: 'v' }, origins: [] };
  const shooter = fx.fakeShooter();
  const r = await engine.run(a, { compare: b, folder: path.join(dir, 'out-state'), shooter, session, storage: { t: 'dark' } });
  const [before, after] = shooter.calls;
  assert.equal(before.stateOrigin, 'http://one.test');
  assert.deepEqual(before.session, session);
  assert.equal(after.session, null, 'no session for the page to compare with');
  assert.equal(after.storage, null, 'no storage for another origin');
  assert.equal(after.stateOrigin, 'http://two.test');
  assert.ok(r.warnings.some((x) => x.id === 'state-not-used'));
  // The same origin on both sides still gets its storage, and still no session.
  const shooter2 = fx.fakeShooter();
  await engine.run(a, { compare: c, folder: path.join(dir, 'out-state2'), shooter: shooter2, session, storage: { t: 'dark' } });
  assert.deepEqual(shooter2.calls[1].storage, { t: 'dark' });
  assert.equal(shooter2.calls[1].session, null);
});

/* --- real shots --------------------------------------------------------------------------- */

real('a broken page is reported: its errors, its failed requests, and a note for each', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const out = path.join(dir, 'real-broken');
    const r = await engine.run(one(`${s.origin}/broken`), { folder: out, waitMs: 8000 });
    assert.deepEqual(r.failed, []);
    const shot = r.shots[0];
    const said = shot.pageErrors.map((e) => e.message);
    assert.ok(said.some((m) => m === 'logged problem'), said.join(' | '));
    assert.ok(said.some((m) => /thrown problem/.test(m)), said.join(' | '));
    const failed = shot.requests.failed;
    for (const name of ['/missing.css', '/gone.js', '/missing.png']) assert.ok(failed.some((f) => f.url === `${s.origin}${name}` && f.status === 404), `${name} is listed with its 404: ${JSON.stringify(failed)}`);
    assert.equal(failed.length, 3, 'nothing else counted (no favicon, no page itself)');
    assert.deepEqual(r.warnings.filter((x) => /errors|requests/.test(x.message)).map((x) => x.id).sort(), ['failed-requests', 'page-errors']);
    assert.equal(shot.status, 200);
  } finally { await s.close(); }
});

real('a request that fails to load is listed with a reason, and a request this tool refuses is not', { timeout: 120000 }, async () => {
  const f = w('gone.html', fx.page({ body: '<img src="nothing-here.png"><img src="http://203.0.113.9/x.png">' }));
  const r = await engine.run(one(f), { folder: path.join(dir, 'real-gone'), waitMs: 5000 });
  const shot = r.shots[0];
  assert.equal(shot.requests.failed.length, 1);
  assert.match(shot.requests.failed[0].url, /nothing-here\.png$/);
  assert.equal(shot.requests.failed[0].reason, 'ERR_FILE_NOT_FOUND');
  assert.equal(shot.requests.failed[0].status, undefined);
  assert.equal(shot.requests.blocked.length, 1, 'the refusal stays in blocked');
});

real('a good page has no page errors, no failed requests and no such warning', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const r = await engine.run(one(`${s.origin}/good`), { folder: path.join(dir, 'real-good'), waitMs: 8000 });
    assert.deepEqual(r.shots[0].pageErrors, []);
    assert.deepEqual(r.shots[0].requests.failed, []);
    assert.deepEqual(r.warnings, []);
  } finally { await s.close(); }
});

real('--selector: the picture is the first match\'s box, and nothing matching is said in words', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const out = path.join(dir, 'real-card');
    const r = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, selector: '#card' });
    assert.deepEqual(r.failed, []);
    assert.deepEqual([r.shots[0].pxWidth, r.shots[0].pxHeight], [300, 120]);
    assert.deepEqual(r.shots[0].crop, { x: 40, y: 600, width: 300, height: 120 });
    const r2 = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, selector: '#card', sizes: ['1000x700@2'] });
    assert.deepEqual([r2.shots[0].pxWidth, r2.shots[0].pxHeight], [600, 240], 'at the pixel ratio asked for');
    const none = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, selector: '.nothing-like-this' });
    assert.equal(none.shots.length, 0);
    assert.equal(none.failed[0].code, 'no-match');
    assert.match(none.failed[0].message, /Nothing on this page matches \.nothing-like-this\./);
    const hidden = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, selector: '#hidden' });
    assert.equal(hidden.failed[0].code, 'no-match');
    assert.match(hidden.failed[0].message, /no size/);
    const bad = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, selector: 'div[' });
    assert.equal(bad.failed[0].code, 'bad-selector');
  } finally { await s.close(); }
});

real('--wait-for: shot once the expression is true, and past the wait it shoots anyway and says so', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const out = path.join(dir, 'real-late');
    const without = await engine.run(one(`${s.origin}/late`), { folder: out, waitMs: 8000 });
    assert.equal(without.shots[0].title, 'early', 'the page is quiet on the network before it has drawn');
    const r = await engine.run(one(`${s.origin}/late`), { folder: out, waitMs: 8000, waitFor: 'window.drawn === true' });
    assert.equal(r.shots[0].title, 'ready');
    assert.equal(r.shots[0].settled.state, 'settled');
    const never = await engine.run(one(`${s.origin}/late`), { folder: out, waitMs: 2000, waitFor: 'window.neverSet' });
    assert.equal(never.shots.length, 1);
    assert.equal(never.shots[0].settled.state, 'gave-up');
    assert.equal(never.shots[0].settled.reason, 'wait-for');
    assert.ok(never.warnings.some((x) => x.id === 'gave-up'));
    const throws = await engine.run(one(`${s.origin}/late`), { folder: out, waitMs: 4000, waitFor: 'window.drawn && nothing.defined.here === 1 || window.drawn' });
    assert.equal(throws.shots[0].title, 'ready', 'an expression that throws until the page is ready is not true yet, not a failure');
  } finally { await s.close(); }
});

real('--storage: keys are there before the page\'s own scripts run', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const out = path.join(dir, 'real-state');
    const plain = await engine.run(one(`${s.origin}/state`), { folder: out, waitMs: 8000 });
    assert.equal(plain.shots[0].title, 'theme=null;extra=null');
    const r = await engine.run(one(`${s.origin}/state`), { folder: out, waitMs: 8000, storage: { theme: 'dark', extra: '{"a":1}' } });
    assert.equal(r.shots[0].title, 'theme=dark;extra={"a":1}');
    // Nothing is kept for the next shot.
    const after = await engine.run(one(`${s.origin}/state`), { folder: out, waitMs: 8000 });
    assert.equal(after.shots[0].title, 'theme=null;extra=null');
  } finally { await s.close(); }
});

real('a label is drawn in the picture, at an element, and a label with no place says so', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const out = path.join(dir, 'real-mark');
    const plain = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, selector: '#card' });
    const marked = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, selector: '#card', mark: { text: 'Before' } });
    assert.deepEqual([marked.shots[0].pxWidth, marked.shots[0].pxHeight], [300, 120], 'the label does not change the size');
    assert.notDeepEqual(read(out, marked.shots[0]), read(out, plain.shots[0]), 'the label is in the picture');
    assert.ok(!marked.warnings.some((x) => x.id === 'mark-missed'));
    const at = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, mark: { text: 'Here', at: '#card' } });
    assert.ok(!at.warnings.some((x) => x.id === 'mark-missed'));
    const lost = await engine.run(one(`${s.origin}/card`), { folder: out, waitMs: 8000, mark: { text: 'Here', at: '#nowhere' } });
    assert.equal(lost.shots.length, 1);
    assert.ok(lost.warnings.some((x) => x.id === 'mark-missed'));
  } finally { await s.close(); }
});

/* --- the command line --------------------------------------------------------------------- */

real('--strict exits 4 for a broken page, 0 for a good one, and without it a broken page exits 0', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const out = path.join(dir, 'cli-strict');
    const loose = await cliAsync([`${s.origin}/broken`, '--json', '-o', out, '--wait', '8']);
    assert.equal(loose.status, 0);
    const shot = loose.lines.find((l) => l.action === 'shot');
    assert.ok(shot.pageErrors.length >= 2);
    assert.equal(shot.requests.failed.length, 3, JSON.stringify(shot.requests.failed));
    assert.deepEqual(shot.warnings.map((x) => x.id).sort(), ['failed-requests', 'page-errors']);
    const strict = await cliAsync([`${s.origin}/broken`, '--json', '--strict', '-o', out, '--wait', '8']);
    assert.equal(strict.status, 4);
    assert.equal(strict.lines.at(-1).exit, 4);
    assert.equal(strict.lines.at(-1).ok, false);
    assert.equal(strict.lines.at(-1).strict.flagged, 1);
    assert.ok(strict.lines.some((l) => l.action === 'shot'), 'the picture is still written');
    const good = await cliAsync([`${s.origin}/good`, '--json', '--strict', '-o', out, '--wait', '8']);
    assert.equal(good.status, 0);
    const words = await cliAsync([`${s.origin}/broken`, '--strict', '-o', out, '--wait', '8']);
    assert.equal(words.status, 4);
    assert.match(words.stdout, /note: 2 errors came from the page/);
    assert.match(words.stderr, /strict: 1 picture with page errors or failed requests/);
  } finally { await s.close(); }
});

real('the command line: --selector, --wait-for, --mark together', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  try {
    const r = await cliAsync([`${s.origin}/card`, '--json', '--selector', '#card', '--mark', 'Hello', '--wait-for', 'true', '-o', path.join(dir, 'cli-card')]);
    assert.equal(r.status, 0, r.stderr);
    const shot = r.lines.find((l) => l.action === 'shot');
    assert.deepEqual([shot.pxWidth, shot.pxHeight], [300, 120]);
    const missing = await cliAsync([`${s.origin}/card`, '--json', '--selector', '.nope', '-o', path.join(dir, 'cli-card')]);
    assert.equal(missing.status, 1);
    const err = missing.lines.find((l) => l.type === 'error');
    assert.equal(err.code, 'no-match');
    assert.match(err.message, /Nothing on this page matches \.nope\./);
  } finally { await s.close(); }
});

real('--storage and --session from files set the state, and the secret never appears in any output', { timeout: 120000 }, async () => {
  const s = await fx.server(routes);
  const SECRET = 'tok-8f3a91c07b2d-secret';
  try {
    const st = w('state.json', JSON.stringify({ theme: 'dark', extra: 7 }));
    const a = await cliAsync([`${s.origin}/state`, '--json', '--storage', st, '-o', path.join(dir, 'cli-state')]);
    assert.equal(a.status, 0, a.stderr);
    assert.equal(a.lines.find((l) => l.action === 'shot').title, 'theme=dark;extra=7');

    const sess = w('session.json', JSON.stringify({ cookies: [{ name: 'sid', value: SECRET }], storage: { theme: 'light' } }));
    const b = await cliAsync([`${s.origin}/who`, '--json', '--session', sess, '-o', path.join(dir, 'cli-sess')]);
    assert.equal(b.status, 0, b.stderr);
    assert.equal(b.lines.find((l) => l.action === 'shot').title, 'signed in');
    assert.ok(s.hits.some((h) => h.url === '/who' && h.headers.cookie === `sid=${SECRET}`), 'the page was asked for with the cookie');
    const c = await cliAsync([`${s.origin}/state`, '--json', '--session', sess, '-o', path.join(dir, 'cli-sess')]);
    assert.equal(c.lines.find((l) => l.action === 'shot').title, 'theme=light;extra=null');
    // Without --json too, and with the trace on.
    const d = await cliAsync([`${s.origin}/who`, '--session', sess, '-o', path.join(dir, 'cli-sess')], { ...process.env, JUSTSHOTS_TRACE: '1' });
    for (const out of [a.stdout + a.stderr, b.stdout + b.stderr, c.stdout + c.stderr, d.stdout + d.stderr]) assert.ok(!out.includes(SECRET), 'the secret is in no output');
    // Nothing written to the folder holds it either, and the folder has pictures only.
    for (const f of fs.readdirSync(path.join(dir, 'cli-sess'))) assert.ok(/\.png$/.test(f), f);
  } finally { await s.close(); }
});

test('a state file that is wrong is a usage error that does not quote the file', () => {
  const SECRET = 'tok-should-never-print';
  const page = w('p.html', fx.page());
  const cases = [
    [['--session', w('bad1.json', `{"cookies": [{"name": "a", "value": "${SECRET}"`)], /is not valid JSON/],
    [['--session', w('bad2.json', JSON.stringify({ cookies: [{ name: 'a', value: 5, secret: SECRET }] }))], /cookie 1 needs a "name" and a "value"/],
    [['--session', w('bad3.json', JSON.stringify({ cookies: [{ name: 'a', value: SECRET, sameSite: 'sideways' }] }))], /sameSite/],
    [['--session', w('bad4.json', JSON.stringify({ other: SECRET }))], /holds no cookies and no storage/],
    [['--storage', w('bad5.json', JSON.stringify([SECRET]))], /must be an object/],
    [['--storage', path.join(dir, 'not-there.json')], /there is nothing at/],
    [['--mark-at', '#a'], /goes with --mark/],
    [['--mark', 'x'.repeat(81)], /at most 80/],
    [['--wait-for', 'if ('], /does not parse/],
    [['--selector'], /needs a value/],
    [['--scroll'], /needs a value/],
    [['--scroll', 'half'], /--scroll needs a number from 0 to 100/],
    [['--scroll', '101'], /--scroll needs a number from 0 to 100/],
    [['--scroll=-5'], /--scroll needs a number from 0 to 100/],
    [['--scroll', '40', '--full'], /--scroll and --full do not go together/],
    [['--scroll', '40', '--selector', '.card'], /--scroll and --selector do not go together/],
    [['--scroll', '0', '--full'], /--scroll and --full do not go together/],
  ];
  for (const [args, re] of cases) {
    const r = cli([page, '--json', ...args]);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}`);
    assert.equal(r.lines[0].code, 'usage');
    assert.match(r.lines[0].message, re);
    assert.ok(!(r.stdout + r.stderr).includes(SECRET), 'the file was not quoted');
  }
});

test('--scroll is accepted with its own kind of choice, and is described for scripts', () => {
  const page = w('p3.html', fx.page());
  for (const v of ['0', '25', '50%', '100', '12.5']) {
    const r = cli([page, '--json', '--dry-run', '--scroll', v, '--wait-for', 'true']);
    assert.equal(r.status, 0, `${v}: ${r.stdout}${r.stderr}`);
  }
  const d = JSON.parse(spawnSync(process.execPath, [CLI, '--describe'], { encoding: 'utf8' }).stdout);
  const o = d.options.find((x) => x.flags.includes('--scroll'));
  assert.deepEqual([o.name, o.type, o.metavar, o.default], ['scroll', 'number', 'percent', null]);
  assert.match(o.help, /Not with --full/);
  assert.match(o.help, /--selector/);
  assert.ok('scroll' in d.result.fields);
});

test('the engine sends the scroll on, says when a page did not scroll, and refuses it with the whole page or one part', async () => {
  const shooter = fx.fakeShooter({ extra: (job) => ({ scrolledTo: { y: job.scroll ? 0 : 0, max: 0 } }) });
  const { targets } = engine.resolveInputs([w('scroll.html', fx.page())]);
  const r = await engine.run(targets, { folder: path.join(dir, 'fake-scroll'), shooter, scroll: 50 });
  assert.equal(shooter.calls[0].scroll, 50);
  assert.equal(r.shots[0].scroll, 50);
  assert.ok(r.warnings.some((x) => x.id === 'no-scroll' && /does not scroll/.test(x.message)));
  // A page that scrolled is not warned about; no scroll is the job as it always was.
  const moved = fx.fakeShooter({ extra: () => ({ scrolledTo: { y: 400, max: 800 } }) });
  const r2 = await engine.run(targets, { folder: path.join(dir, 'fake-scroll'), shooter: moved, scroll: 100 });
  assert.ok(!r2.warnings.some((x) => x.id === 'no-scroll'));
  const plain = fx.fakeShooter();
  const r3 = await engine.run(targets, { folder: path.join(dir, 'fake-scroll'), shooter: plain });
  assert.equal(plain.calls[0].scroll, 0);
  assert.equal(r3.shots[0].scroll, null);
  assert.equal(r3.warnings.length, 0);
  for (const [options, re] of [[{ scroll: 10, full: true }, /--scroll and --full/], [{ scroll: 10, selector: '.a' }, /--scroll and --selector/], [{ scroll: 101 }, /from 0 to 100/], [{ scroll: 'half' }, /from 0 to 100/]]) {
    const none = fx.fakeShooter();
    await assert.rejects(() => engine.run(targets, { folder: path.join(dir, 'fake-scroll'), shooter: none, ...options }), (e) => e.code === 'usage' && re.test(e.message));
    assert.equal(none.calls.length, 0, 'nothing was loaded');
  }
});

test('a session in a Playwright storageState file is read, and a mark can start with a dash', () => {
  const page = w('p2.html', fx.page());
  const state = w('pw.json', JSON.stringify({ cookies: [{ name: 'a', value: 'b', domain: 'x.test', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }], origins: [{ origin: 'https://x.test', localStorage: [{ name: 'k', value: 'v' }] }] }));
  const r = cli([page, '--session', state, '--mark=-1 (old)', '--dry-run', '--json']);
  assert.equal(r.status, 0, r.stderr);
});

test('--strict, --selector and the rest are in --help, --describe and the contract', () => {
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' }).stdout;
  const d = JSON.parse(spawnSync(process.execPath, [CLI, '--describe'], { encoding: 'utf8' }).stdout);
  const contract = fs.readFileSync(path.join(__dirname, '..', 'CONTRACT.md'), 'utf8');
  for (const f of ['--strict', '--selector', '--scroll', '--wait-for', '--storage', '--session', '--mark', '--mark-at']) {
    assert.ok(help.includes(f), `${f} in --help`);
    assert.ok(d.options.some((o) => o.flags.includes(f)), `${f} in --describe`);
    assert.ok(contract.includes(f), `${f} in CONTRACT.md`);
  }
  assert.match(help, /4 with\s+--strict/);
  assert.ok(d.exitCodes.some((e) => e.code === 4 && /--strict/.test(e.meaning)));
  assert.ok(/pageErrors/.test(d.result.fields.pageErrors) || d.result.fields.pageErrors);
  for (const id of ['page-errors', 'failed-requests']) assert.ok(contract.includes(id), `${id} in CONTRACT.md`);
  for (const code of ['no-match', 'bad-selector']) assert.ok(code in d.result.errors && contract.includes(code));
});

real('the session is not sent to the page to compare with, and storage is not set after a redirect to another origin', { timeout: 180000 }, async () => {
  const other = await fx.server({ '/who': routes['/who'], '/state': routes['/state'] });
  const s = await fx.server({
    ...routes,
    '/away': (req, res) => { res.writeHead(302, { location: `http://localhost:${other.port}/state` }); res.end(); },
  });
  try {
    const sess = w('cmp-session.json', JSON.stringify({ cookies: [{ name: 'sid', value: 'tok-cmp-secret' }] }));
    const r = await cliAsync([`${s.origin}/who`, '--compare', `${other.origin}/who`, '--json', '--session', sess, '-o', path.join(dir, 'cmp-sess')]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(s.hits.some((h) => h.url === '/who' && h.headers.cookie === 'sid=tok-cmp-secret'), 'the first page got the session');
    assert.ok(other.hits.some((h) => h.url === '/who') && !other.hits.some((h) => h.headers.cookie), 'the page to compare with got no cookie');
    assert.ok(r.lines.some((l) => l.warnings && l.warnings.some((x) => x.id === 'state-not-used')) || r.stdout.includes('state-not-used'));

    const st = w('away-state.json', JSON.stringify({ theme: 'dark' }));
    const m = await cliAsync([`${s.origin}/away`, '--json', '--storage', st, '-o', path.join(dir, 'away')]);
    assert.equal(m.status, 0, m.stderr);
    const shot = m.lines.find((l) => l.action === 'shot');
    assert.equal(shot.title, 'theme=null;extra=null', 'nothing set on the other origin');
    assert.ok(m.stdout.includes('state-not-set'), 'the result says so');
  } finally { await s.close(); await other.close(); }
});

test('saved state reaches the same site after a redirect, and never another one', () => {
  const { sameStateSite } = require('../src/shoot-electron.cjs');
  const yes = [
    ['http://example.com', 'https://example.com'],
    ['http://example.com', 'https://www.example.com'],
    ['https://example.com', 'https://www.example.com'],
    ['https://www.example.com', 'https://example.com'],
    ['https://example.com', 'https://example.com'],
    ['http://localhost:4000', 'http://localhost:4000'],
    ['file:', 'file:'],
  ];
  const no = [
    ['https://example.com', 'https://evil.example'],
    ['https://example.com', 'http://example.com'],
    ['https://www.example.com', 'http://example.com'],
    ['https://example.com', 'https://notexample.com'],
    ['https://example.com', 'https://www.example.com.evil.net'],
    ['https://example.com', 'https://evil.net/example.com'],
    ['http://localhost:4000', 'http://localhost:4001'],
    ['https://localhost:4000', 'http://localhost:4000'],
    ['http://example.com', 'https://example.com:8443'],
    ['file:', 'https://example.com'],
    ['https://example.com', 'file:'],
    ['', 'https://example.com'],
  ];
  for (const [named, here] of yes) assert.equal(sameStateSite(here, named), true, `${named} -> ${here}`);
  for (const [named, here] of no) assert.equal(sameStateSite(here, named), false, `${named} -> ${here}`);
});

test('a file that answered 404 is counted even when the browser then aborts it', () => {
  const { failureLog } = require('../src/shoot-electron.cjs');
  const log = failureLog(100, new Set());
  // What a 404 stylesheet does in Chromium, some of the time: the answer starts, then the load is aborted.
  const css = { id: 5, url: 'http://x.test/missing.css', resourceType: 'stylesheet', statusCode: 404 };
  log.responseStarted(css);
  log.errorOccurred({ ...css, error: 'net::ERR_ABORTED' });
  // The other order of events, and an ordinary 404 that completes.
  const png = { id: 6, url: 'http://x.test/missing.png', resourceType: 'image', statusCode: 404 };
  log.responseStarted(png);
  log.completed(png);
  assert.deepEqual(log.list.map((f) => [f.url.split('/').pop(), f.status]), [['missing.css', 404], ['missing.png', 404]]);
  // An abort with no answer, a good answer, and the page's own address are not failures.
  log.errorOccurred({ id: 7, url: 'http://x.test/a.js', resourceType: 'script', error: 'net::ERR_ABORTED' });
  log.responseStarted({ id: 8, url: 'http://x.test/ok.js', resourceType: 'script', statusCode: 200 });
  log.responseStarted({ id: 9, url: 'http://x.test/', resourceType: 'mainFrame', statusCode: 404 });
  assert.equal(log.list.length, 2);
});
