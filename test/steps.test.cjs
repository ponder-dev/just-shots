'use strict';

/*
 * What is done to a page before its picture: parts hidden, clicking and typing, signing in, touch and
 * reduced motion, a status bar on a phone, and SVG files. Pages on a server on 127.0.0.1; the real
 * shots need a browser.   node test/steps.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const plan = require('../src/plan.js');
const engine = require('../src/engine.cjs');
const steps = require('../src/steps.cjs');
const { findElectron } = require('../src/shooter-proc.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-steps-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
// JUSTSHOTS_STEPS_BROWSER=firefox (or webkit) takes the real shots in that browser, fetching it once: only when asked,
// and only inside a Linux container.
const BROWSER = process.env.JUSTSHOTS_STEPS_BROWSER || null;
const real = BROWSER || findElectron() ? test : test.skip;
const w = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };
const json = (name, value) => w(name, JSON.stringify(value));
const usage = (e) => e.code === 'usage';

function run(args) { return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 60000 }); }
function cli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args, '--json', ...(BROWSER ? ['--browser', BROWSER] : [])], { cwd: dir, env: process.env });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('close', (status) => {
      clearTimeout(timer);
      const lines = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      resolve({ status, stdout, stderr, lines, shots: lines.filter((l) => l.action === 'shot'), errors: lines.filter((l) => l.type === 'error') });
    });
  });
}

/* --- reading what was asked ------------------------------------------------ */

test('--fill splits at the equals sign outside brackets and quotes', () => {
  assert.deepEqual(plan.parseFill('input[name=q]=a=b'), { do: 'fill', selector: 'input[name=q]', text: 'a=b' });
  assert.deepEqual(plan.parseFill('[data-x="]="]='), { do: 'fill', selector: '[data-x="]="]', text: '' });
  assert.throws(() => plan.parseFill('input[name=q]'), usage);
  assert.throws(() => plan.parseFill('=x'), usage);
});

test('keys and steps are checked before anything is loaded', () => {
  assert.equal(plan.parseKey('Enter').keyCode, 13);
  assert.equal(plan.parseKey('Shift+Tab').modifiers, 8);
  assert.equal(plan.parseKey('a').code, 'KeyA');
  assert.equal(plan.parseKey('+').key, '+');
  assert.throws(() => plan.parseKey('Entre'), usage);
  assert.throws(() => plan.parseKey('Hyper+a'), usage);
  assert.deepEqual(plan.parseSteps([{ click: '#a' }, { fill: '#b', text: 'x' }, { press: 'Enter' }, { tap: '#c' }]).map((s) => s.do), ['click', 'fill', 'press', 'tap']);
  for (const bad of [{}, [{}], [{ click: '#a', tap: '#b' }], [{ fill: '#b' }], [{ press: 'Nope' }], Array(51).fill({ click: 'a' })]) assert.throws(() => plan.parseSteps(bad), usage);
});

test('a login file is checked without its values ever being quoted', () => {
  const ok = plan.parseLogin({ url: 'https://example.test/login', fields: { email: 'a@example.test', '#pw': 'hunter2-secret' }, submit: 'button' });
  assert.deepEqual(ok.fields.map((f) => f.selector), ['[name="email"], [id="email"]', '#pw']);
  for (const bad of [null, { url: 'file:///x', fields: { a: 'b' }, submit: 's' }, { url: 'https://u:p@example.test/', fields: { a: 'b' }, submit: 's' }, { url: 'https://example.test/', fields: {}, submit: 's' }, { url: 'https://example.test/', fields: { a: 'hunter2-secret' } }, { url: 'https://example.test/', fields: { a: 7 }, submit: 's' }]) {
    assert.throws(() => plan.parseLogin(bad), (e) => usage(e) && !/hunter2/.test(e.message));
  }
  assert.deepEqual(plan.scrubSecrets({ url: 'https://example.test/?p=hunter2+a%26b', list: ['hunter2 a&b'] }, ['hunter2 a&b']), { url: 'https://example.test/?p=[hidden]', list: ['[hidden]'] });
});

// A value with characters that each way of writing an address treats differently.
const AWKWARD = "Pa!ss(1) ~'x";
const everyByte = (s) => [...Buffer.from(s)].map((b) => `%${b.toString(16).padStart(2, '0')}`).join('');
const formEncoded = (s) => new URLSearchParams({ v: s }).toString().slice(2);
const encodings = (s) => [s, encodeURIComponent(s), encodeURI(s), formEncoded(s), everyByte(s), everyByte(s).toUpperCase(), encodeURIComponent(formEncoded(s)), formEncoded(s).replace(/%../g, (x) => x.toLowerCase())];
// The text with every escape undone, so a value is found however it was written.
function unescaped(text) {
  let out = String(text).replace(/\\(["\\])/g, '$1');
  for (let i = 0; i < 3; i++) out = out.replace(/(?:%[0-9a-f]{2})+/gi, (m) => Buffer.from(m.replace(/%/g, ''), 'hex').toString());
  return out.replace(/\+/g, ' ');
}

test('a login value is taken out however it is written', () => {
  for (const form of encodings(AWKWARD)) assert.equal(plan.scrubSecrets(`/a/${form}/b`, [AWKWARD]), '/a/[hidden]/b', form);
  assert.equal(plan.scrubSecrets('one%0D%0Atwo and one\ntwo', ['one\ntwo']), '[hidden] and [hidden]');
  assert.equal(plan.scrubSecrets('pa%C3%9F%E2%82%AC', ['paß€']), '[hidden]');
});

test('a shot that signed in reports every address up to its path', async () => {
  const login = plan.parseLogin({ url: 'https://example.test/login', fields: { pass: 'hunter2-secret' }, submit: 'button' });
  const shooter = fx.fakeShooter({ extra: () => ({
    finalUrl: 'https://example.test/home?t=abc#def', title: 'example.test/home?t=abc',
    requests: { total: 3, hosts: [], blocked: [{ url: 'https://other.test/x?t=abc', reason: 'r' }], failed: [{ url: 'https://example.test/y#abc', status: 404 }] },
    pageErrors: [{ message: 'no https://example.test/z?t=abc here' }],
  }) });
  const { targets } = engine.resolveInputs(['https://example.test/home']);
  const r = await engine.run(targets, { shooter, folder: path.join(dir, 'paths'), login });
  const [shot] = r.shots;
  assert.deepEqual([shot.finalUrl, shot.title, shot.requests.blocked[0].url, shot.requests.failed[0].url, shot.pageErrors[0].message],
    ['https://example.test/home', 'example.test/home', 'https://other.test/x', 'https://example.test/y', 'no https://example.test/z here']);
  assert.ok(!JSON.stringify(r).includes('abc'));
  const plain = await engine.run(targets, { shooter, folder: path.join(dir, 'paths-plain') });
  assert.equal(plain.shots[0].finalUrl, 'https://example.test/home?t=abc#def');
});

test('a run that writes no picture leaves no folder of its own behind', async () => {
  const failing = () => fx.fakeShooter({ fail: () => Object.assign(new Error('no'), { code: 'load-failed' }) });
  const { targets } = engine.resolveInputs(['https://example.test/']);
  const outer = path.join(dir, 'nothing');
  await engine.run(targets, { shooter: failing(), folder: path.join(outer, 'deeper') });
  assert.equal(fs.existsSync(outer), false);
  const there = path.join(dir, 'already-there');
  fs.mkdirSync(there);
  await engine.run(targets, { shooter: failing(), folder: there });
  assert.equal(fs.existsSync(there), true);
});

test('the command line refuses a bad step, a bad login file and a frame on one part', () => {
  w('p.html', fx.page());
  for (const args of [['--fill', 'novalue'], ['--press', 'Nope'], ['--hide', ' '], ['--phone-frame', '--selector', 'h1'], ['--steps', json('bad-steps.json', [{ wave: 'x' }])], ['--login', json('bad-login.json', { url: 'https://example.test/' })], ['--login', 'not-there.json']]) {
    const r = run(['p.html', ...args, '--dry-run']);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
  }
});

test('the engine hands the steps on in order, reports them without the text, and hides login values', async () => {
  const login = plan.parseLogin({ url: 'https://example.test/login', fields: { user: 'someone', pass: 'hunter2-secret' }, submit: 'button' });
  const shooter = fx.fakeShooter({ extra: () => ({ title: 'Hello someone', pageErrors: [{ message: 'bad hunter2-secret' }] }) });
  const { targets } = engine.resolveInputs(['https://example.test/']);
  const r = await engine.run(targets, { shooter, folder: path.join(dir, 'fake'), hide: ['.badge'], steps: [plan.parseFill('#q=typed-text')], login, touch: true });
  assert.deepEqual(shooter.calls[0].hide, ['.badge']);
  assert.equal(shooter.calls[0].steps[0].text, 'typed-text');
  assert.deepEqual(r.shots[0].steps, [{ do: 'fill', selector: '#q' }]);
  assert.equal(r.shots[0].signedIn, true);
  assert.equal(r.shots[0].touch, true);
  assert.equal(r.shots[0].reducedMotion, true);
  assert.ok(!/hunter2|someone|typed-text/.test(JSON.stringify(r)));
});

test('a phone frame shoots the page shorter and puts the bar back to the full screen', async () => {
  const shooter = fx.fakeShooter();
  const { targets } = engine.resolveInputs(['https://example.test/']);
  const r = await engine.run(targets, { shooter, folder: path.join(dir, 'frame-fake'), sizes: ['phone', 'desktop'], phoneFrame: true, sheet: false });
  assert.equal(shooter.calls[0].size.height, 844 - plan.STATUS_BAR);
  assert.equal(shooter.calls[1].size.height, 900);
  assert.deepEqual(r.shots.map((s) => [s.phoneFrame, s.height]), [[true, 844], [false, 900]]);
  assert.equal(shooter.drawn[0].height, 844 * 3);
  assert.match(plan.phoneFrameSvg({ width: 100, height: 100, ratio: 1, color: 'rgb(0, 0, 0)' }).svg, /fill="#ffffff"/);
});

test('an SVG file gets no label, and says so', async () => {
  const shooter = fx.fakeShooter();
  const { targets } = engine.resolveInputs([w('plain.svg', '<svg width="300" height="300"/>')]);
  const r = await engine.run(targets, { shooter, folder: path.join(dir, 'svg-mark'), mark: { text: 'Before', at: null } });
  assert.equal(shooter.calls[0].mark, null);
  assert.deepEqual(r.warnings.map((x) => x.id), ['mark-not-drawn']);
});

test('an SVG file is shot at its own size unless sizes are asked for', () => {
  assert.deepEqual(plan.svgSize('<svg width="320" height="200">'), { width: 320, height: 200 });
  assert.deepEqual(plan.svgSize('<?xml?><!-- <svg width="1"> --><svg viewBox="0 0 48 24">'), { width: 48, height: 24 });
  assert.deepEqual(plan.svgSize("<svg width='100' viewBox='0 0 10 20'>"), { width: 100, height: 200 });
  assert.equal(plan.svgSize('<svg width="100%" height="100%">'), null);
  assert.equal(plan.classifyInput('logo.svg'), 'path');
  w('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"></svg>');
  const own = run(['logo.svg', '--dry-run', '--json']);
  assert.equal(JSON.parse(own.stdout.split('\n')[0]).size, '320x200');
  const asked = run(['logo.svg', '--dry-run', '--json', '--sizes', 'phone']);
  assert.equal(JSON.parse(asked.stdout.split('\n')[0]).file, 'logo_phone_light.png');
});

/* --- real shots ------------------------------------------------------------ */

// The page says in its title what it saw, so a shot's result tells what happened.
const app = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>start</title>
<style>body{margin:0;background:#fff;font:16px sans-serif}#badge{position:fixed;inset:0;background:#f0f}#panel{display:none;height:200px;background:#0a0}#go:hover{background:#000}</style></head><body>
<input id="q" name="q"><button id="go">Go</button><button id="later-badge-maker">x</button><div id="panel">panel</div>
<div style="height:2000px"></div><button id="far">Far</button>
<script>
const seen = [];
const say = (s) => { seen.push(s); document.title = seen.join(','); };
document.getElementById('go').addEventListener('click', (e) => { say('click:' + e.isTrusted); setTimeout(() => { const p = document.createElement('p'); p.id = 'late'; p.textContent = 'late'; document.body.prepend(p); document.getElementById('panel').style.display = 'block'; }, 300); });
document.getElementById('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') say('enter:' + e.target.value); });
document.getElementById('far').addEventListener('click', () => say('far'));
const touch = () => say('pointer:' + (matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine') + ',motion:' + (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'any'));
addEventListener('pageshow', () => { if (location.search === '?touch') touch(); if (location.search === '?focus') setTimeout(() => say('focus:' + document.activeElement.tagName), 1500); });
</script></body></html>`;

real('a real shot: clicks, typing and keys happen in order, something that comes late is waited for, and focus is cleared', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: app } });
  try {
    const steps = json('steps.json', [{ click: '#go' }, { click: '#late' }, { fill: '#q', text: 'socks' }, { press: 'Enter' }, { click: '#far' }]);
    const r = await cli([`${s.origin}/`, '--steps', steps, '-o', 'steps-out', '--sizes', 'phone,desktop', '--no-sheet', '--wait', '8']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const shot of r.shots) assert.equal(shot.title, 'click:true,enter:socks,far');
    // The same page with the steps' focus gone.
    const f = await cli([`${s.origin}/?focus`, '--click', '#q', '-o', 'focus-out', '--delay', '2000', '--wait', '8']);
    assert.equal(f.shots[0].title, 'focus:BODY', f.stdout);
  } finally { await s.close(); }
});

real('a real shot: a step whose part never appears fails that shot with a plain message', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: app } });
  try {
    const r = await cli([`${s.origin}/`, '--click', '#nothing', '-o', 'missing-out', '--wait', '2']);
    assert.equal(r.status, 1, r.stdout);
    assert.equal(r.errors[0].code, 'no-match');
    assert.match(r.errors[0].message, /Step 1 \(click\): Nothing to see on this page matched #nothing/);
    const bad = await cli([`${s.origin}/`, '--hide', 'a[[', '-o', 'bad-out', '--wait', '2']);
    assert.equal(bad.errors[0].code, 'bad-selector', bad.stdout);
  } finally { await s.close(); }
});

real('a real shot: --hide takes a cover off, out of the picture and out of the way of a click', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: app.replace('<input', '<div id="badge"></div><input') } });
  try {
    const covered = await cli([`${s.origin}/`, '--click', '#go', '-o', 'cover-1', '--wait', '2']);
    assert.equal(covered.status, 1, covered.stdout);
    const plain = await cli([`${s.origin}/`, '-o', 'cover-2', '--wait', '8']);
    const hidden = await cli([`${s.origin}/`, '--hide', '#badge', '--hide', '.not-there', '--click', '#go', '-o', 'cover-3', '--wait', '8']);
    assert.equal(hidden.status, 0, hidden.stdout);
    assert.equal(hidden.shots[0].title, 'click:true');
    assert.deepEqual(hidden.shots[0].hide, ['#badge', '.not-there']);
    assert.notDeepEqual(fs.readFileSync(plain.shots[0].path), fs.readFileSync(hidden.shots[0].path));
  } finally { await s.close(); }
});

real('a real shot: --touch gives a desktop size a coarse pointer, and motion is reduced', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: app } });
  try {
    const plainly = await cli([`${s.origin}/?touch`, '-o', 'touch-1', '--wait', '8']);
    assert.equal(plainly.shots[0].title, 'pointer:fine,motion:reduce');
    const touched = await cli([`${s.origin}/?touch`, '--touch', '--reduced-motion', '-o', 'touch-2', '--wait', '8']);
    assert.equal(touched.shots[0].title, 'pointer:coarse,motion:reduce');
    assert.equal(touched.shots[0].touch, true);
    const tapped = await cli([`${s.origin}/`, '--touch', '--steps', json('tap.json', [{ tap: '#go' }]), '-o', 'touch-3', '--wait', '8']);
    assert.equal(tapped.shots[0].title, 'click:true', tapped.stdout);
  } finally { await s.close(); }
});

const SECRET = 'correct horse&battery';
function loginServer() {
  const form = '<!doctype html><title>Sign in</title><form method="post" action="/login"><input name="user"><input id="pw" name="password" type="password"><button type="submit">Sign in</button></form>';
  return fx.server({
    '/login': (req, res) => {
      if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(form); return; }
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        const q = new URLSearchParams(body);
        if (q.get('user') === 'someone' && q.get('password') === SECRET) { res.writeHead(303, { 'set-cookie': 'in=yes; Path=/; HttpOnly', location: '/home' }); res.end(); } else { res.writeHead(200, { 'content-type': 'text/html' }); res.end(form); }
      });
    },
    '/home': { body: '<title>home</title><h1 id="account">Signed in</h1>' },
    '/private': (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      const inside = /in=yes/.test(req.headers.cookie || '');
      res.end(`<title>${inside ? 'private page' : 'signed out'}</title><script>console.error("note ${SECRET}")</script>`);
    },
  });
}

real('a real shot: --login signs in from a file, then shoots, and the values appear nowhere', { timeout: 180000 }, async () => {
  const s = await loginServer();
  try {
    const login = json('login.json', { url: `${s.origin}/login`, fields: { user: 'someone', '#pw': SECRET }, submit: 'button[type=submit]', waitFor: '#account' });
    const r = await cli([`${s.origin}/private`, '--login', login, '-o', 'login-out', '--sizes', 'phone,desktop', '--no-sheet', '--wait', '8']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.shots.map((x) => [x.title, x.signedIn]), [['private page', true], ['private page', true]]);
    assert.ok(!(r.stdout + r.stderr).includes('correct horse') && !(r.stdout + r.stderr).includes('someone'));
    const wrong = json('wrong.json', { url: `${s.origin}/login`, fields: { user: 'someone', password: 'not the one' }, submit: 'button', waitFor: '#account' });
    const x = await cli([`${s.origin}/private`, '--login', wrong, '-o', 'login-wrong', '--wait', '2']);
    assert.equal(x.status, 1, x.stdout);
    assert.equal(x.errors[0].code, 'login-failed');
    assert.ok(!(x.stdout + x.stderr).includes('not the one'));
  } finally { await s.close(); }
});

real('a real shot: a sign-in the page sends itself fails when it is refused, or not answered, though the form is gone', { timeout: 180000 }, async () => {
  // The form is taken away (refused) or hidden (while waiting) by the page's own script.
  const body = (route, hide) => `<!doctype html><title>Sign in</title><form><input name="user"><input name="password" type="password"><button>in</button></form><script>
    document.querySelector('form').addEventListener('submit', async (e) => { e.preventDefault(); const f = e.target; const sent = new URLSearchParams(new FormData(f)); ${hide ? "f.style.display = 'none';" : ''}
      const r = await fetch('${route}', { method: 'POST', body: sent }); if (r.ok) location.href = '/in'; else { f.remove(); document.title = 'no'; } });</script>`;
  const answer = (delayMs) => (req, res) => {
    let got = '';
    req.on('data', (d) => { got += d; });
    req.on('end', () => setTimeout(() => { const good = new URLSearchParams(got).get('password') === SECRET; res.writeHead(good ? 200 : 401, good ? { 'set-cookie': 'in=yes; Path=/' } : {}); res.end(); }, delayMs));
  };
  const s = await fx.server({
    '/login': { body: body('/api', false) }, '/api': answer(0),
    '/login-slow': { body: body('/api-slow', true) }, '/api-slow': answer(7000),
    '/in': { body: '<title>in</title>' },
    '/private': (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<title>${/in=yes/.test(req.headers.cookie || '') ? 'private page' : 'signed out'}</title>`); },
  });
  try {
    const run = (name, page, password, wait) => cli([`${s.origin}/private`, '--login', json(`${name}.json`, { url: `${s.origin}${page}`, fields: { user: 'someone', password }, submit: 'button' }), '-o', name, '--wait', wait]);
    for (const [name, page, password, wait, said] of [
      ['sent-wrong', '/login', 'not the one', '8', /The page answered 401/],
      ['hidden-wrong', '/login-slow', 'not the one', '12', /The page answered 401/],
      ['hidden-short', '/login-slow', SECRET, '3', /It took too long to answer/],
    ]) {
      const x = await run(name, page, password, wait);
      assert.equal(x.status, 1, `${name}: ${x.stdout}`);
      assert.equal(x.errors[0].code, 'login-failed', name);
      assert.match(x.errors[0].message, said, name);
    }
    for (const [name, page, wait] of [['sent-right', '/login', '8'], ['hidden-right', '/login-slow', '12']]) {
      const r = await run(name, page, SECRET, wait);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual([r.shots[0].title, r.shots[0].signedIn], ['private page', true], name);
    }
  } finally { await s.close(); }
});

real('a real shot: the whole wait is there after a sign-in that took longer than it', { timeout: 180000 }, async () => {
  const s = await fx.server({
    '/login': (req, res) => {
      if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><form method="post" action="/login"><input name="user"><button>in</button></form>'); return; }
      req.resume();
      setTimeout(() => { res.writeHead(303, { location: '/in' }); res.end(); }, 3500);
    },
    '/in': { body: '<title>in</title><h1 id="account">in</h1>' },
    '/slow-to-draw': { body: '<!doctype html><title>x</title><script>setTimeout(() => { window.drawn = true; document.title = "drawn"; }, 1200)</script>' },
  });
  try {
    const login = json('slow-login.json', { url: `${s.origin}/login`, fields: { user: 'someone' }, submit: 'button', waitFor: '#account' });
    const r = await cli([`${s.origin}/slow-to-draw`, '--login', login, '--wait-for', 'window.drawn', '-o', 'slow-login-out', '--wait', '3']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([r.shots[0].title, r.shots[0].settled.state], ['drawn', 'settled'], r.stdout);
  } finally { await s.close(); }
});

real('a real shot: the wait is still there after steps that took longer than it', { timeout: 180000 }, async () => {
  // Each click brings the next button late; scrolling down afterwards asks for something slow.
  const body = `<!doctype html><title>x</title><body style="margin:0"><button id="b0">next</button><div style="height:3000px"></div><script>
    let n = 0; const add = () => document.getElementById('b' + n).addEventListener('click', () => setTimeout(() => { n++; const b = document.createElement('button'); b.id = 'b' + n; b.textContent = 'next'; document.body.prepend(b); add(); }, 1400)); add();
    let asked = false; addEventListener('scroll', () => { if (!asked && n === 3 && scrollY > 100) { asked = true; fetch('/slow').then(() => { document.title = 'came'; }); } });
  </script>`;
  const s = await fx.server({ '/': { body }, '/slow': { body: 'ok', delayMs: 400 } });
  try {
    const r = await cli([`${s.origin}/`, '--click', '#b0', '--click', '#b1', '--click', '#b2', '--click', '#b3', '--full', '-o', 'slow-steps-out', '--wait', '3']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([r.shots[0].title, r.shots[0].settled.state], ['came', 'settled'], r.stdout);
  } finally { await s.close(); }
});

real('a real shot: --fill types nothing into a field that cannot take it', { timeout: 180000 }, async () => {
  // Every input event anywhere on the page is noted in the title.
  const body = `<!doctype html><title>clean</title><input id="off" disabled><input id="fixed" readonly><input id="away"><input id="other"><input id="unlocks" readonly onfocus="this.removeAttribute('readonly')"><textarea id="offarea" disabled></textarea><fieldset disabled><input id="inset"></fieldset><script>
    addEventListener('input', () => { document.title = 'typed'; }, true);
    away.addEventListener('focus', () => other.focus());
  </script>`;
  const s = await fx.server({ '/': { body } });
  try {
    for (const id of ['off', 'fixed', 'away', 'offarea', 'inset']) {
      const r = await cli([`${s.origin}/`, '--fill', `#${id}=hunter2-secret`, '-o', `fill-${id}`, '--wait', '2']);
      assert.equal(r.status, 1, `${id}: ${r.stdout}`);
      assert.equal(r.errors[0].code, 'step-failed', id);
      assert.match(r.errors[0].message, /is not something that can be typed into/, id);
      assert.equal(fs.existsSync(path.join(dir, `fill-${id}`)), false, id);
    }
    // The same page, fields that take it (one only once it is entered): the note in the title does work.
    for (const id of ['other', 'unlocks']) {
      const ok = await cli([`${s.origin}/`, '--fill', `#${id}=words`, '-o', `fill-ok-${id}`, '--wait', '3']);
      assert.equal(ok.shots[0].title, 'typed', ok.stdout);
    }
  } finally { await s.close(); }
});

// The text a step would type, read back from the page: on a failed step there is no shot to read it from,
// so the steps are driven by hand.
test('fill asks the page before it types, and types nothing when the answer is no', async () => {
  const typed = [];
  const answers = (list) => ({ evaluate: async () => list.shift(), insertText: async (t) => typed.push(t), press: async (k) => typed.push(k), sleep: async () => {}, settle: async () => {}, moveAway: async () => {} });
  const found = { index: 0, x: 1, y: 1 };
  for (const said of [[found, 'no'], [found, 'type', false]]) {
    await assert.rejects(steps.runSteps(answers(said), [{ do: 'fill', selector: '#a', text: 'hunter2-secret' }], 1000), (e) => e.code === 'step-failed' && /typed into/.test(e.message));
  }
  assert.deepEqual(typed, []);
});

real('a real shot: a sign-in form sent by GET never shows the password', { timeout: 180000 }, async () => {
  const page = (res, text) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(text); };
  let sent = '';
  // The page shot goes on to an address that holds the password, in its query and in its path.
  const route = `/landing/${everyByte(AWKWARD)}/${encodeURIComponent(AWKWARD)}`;
  // It has no title, so the address stands in for one; a refused request, a failed one and an error all quote it.
  const landing = `<!doctype html><body><script>
    const q = location.search;
    fetch('http://other.example.test/x' + q).catch(() => {});
    fetch('/gone/' + q.slice(10) + q);
    console.error('at ' + location.href);
  </script>`;
  const all = await fx.server({
    '/login': (req, res) => page(res, '<!doctype html><form method="get" action="/session"><input name="password" type="password"><button>in</button></form>'),
    '/session': (req, res) => { sent = new URL(req.url, 'http://x').searchParams.get('password'); page(res, '<title>ok</title><h1 id="account">in</h1>'); },
    '/private': (req, res) => { res.writeHead(302, { location: `${route}?password=${formEncoded(sent)}#${encodeURIComponent(sent)}` }); res.end(); },
    [route]: (req, res) => page(res, landing),
  });
    try {
      const login = json('get-login.json', { url: `${all.origin}/login`, fields: { password: AWKWARD }, submit: 'button', waitFor: '#account' });
      const r = await cli([`${all.origin}/private`, '--login', login, '--offline', '-o', 'get-out', '--sizes', 'phone,desktop', '--wait', '8']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(sent, AWKWARD);
      const [shot] = r.shots;
      assert.equal(shot.requests.blocked.length, 1, r.stdout);
      assert.ok(shot.requests.failed.length >= 1 && shot.pageErrors.length >= 1, r.stdout);
      for (const url of [shot.finalUrl, shot.requests.blocked[0].url, shot.requests.failed[0].url]) assert.ok(!/[?#]/.test(url), url);
      const written = fs.readdirSync(path.join(dir, 'get-out'), { recursive: true }).join('\n');
      for (const [where, text] of [['stdout', r.stdout], ['stderr', r.stderr], ['files', written]]) assert.ok(!/pa!ss/i.test(unescaped(text)), `${where}: ${text}`);
      // A sign-in that fails after the form was sent says so without it too.
      const bad = json('get-bad.json', { url: `${all.origin}/login`, fields: { password: AWKWARD }, submit: 'button', waitFor: '#nothing' });
      const x = await cli([`${all.origin}/private`, '--login', bad, '-o', 'get-bad', '--wait', '2']);
      assert.equal(x.errors[0].code, 'login-failed', x.stdout);
      assert.ok(!/pa!ss/i.test(unescaped(x.stdout + x.stderr)), x.stdout + x.stderr);
    } finally { await all.close(); }
});

real('a real shot: the status bar makes the picture the size of the whole screen', { timeout: 120000 }, async () => {
  const s = await fx.server({ '/': { body: '<!doctype html><meta name="viewport" content="width=device-width"><title>x</title><style>body{margin:0;background:#024}</style><script>document.title = String(innerHeight)</script>' } });
  try {
    const r = await cli([`${s.origin}/`, '--sizes', 'phone', '--phone-frame', '-o', 'framed', '--wait', '8']);
    assert.equal(r.status, 0, r.stdout);
    assert.equal(r.shots[0].title, String(844 - plan.STATUS_BAR));
    assert.deepEqual([r.shots[0].pxWidth, r.shots[0].pxHeight, r.shots[0].phoneFrame], [1170, 2532, true]);
    assert.deepEqual(engine.readPngSize(fs.readFileSync(r.shots[0].path)), { width: 1170, height: 2532 });
  } finally { await s.close(); }
});

real('a real shot: an SVG at its own size, and fitted to a size asked for', { timeout: 120000 }, async () => {
  w('mark.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><rect width="64" height="32" fill="#c00"/></svg>');
  const own = await cli(['mark.svg', '-o', 'svg-own', '--wait', '8']);
  assert.equal(own.status, 0, own.stdout);
  assert.deepEqual([own.shots[0].pxWidth, own.shots[0].pxHeight], [64, 32]);
  const big = await cli(['mark.svg', '--sizes', '800x600', '-o', 'svg-big', '--wait', '8']);
  assert.deepEqual([big.shots[0].pxWidth, big.shots[0].pxHeight], [800, 600]);
});

real('a sign-in that shows no sign of having worked is not called signed in', { timeout: 180000 }, async () => {
  const s = await loginServer();
  try {
    for (const [name, password, signedIn] of [['unsure-wrong', 'not the one', false], ['unsure-right', SECRET, true]]) {
      const login = json(`${name}.json`, { url: `${s.origin}/login`, fields: { user: 'someone', password }, submit: 'button' });
      const r = await cli([`${s.origin}/private`, '--login', login, '-o', name, '--wait', '8']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual([r.shots[0].signedIn, r.shots[0].warnings.some((x) => x.id === 'login-unconfirmed')], [signedIn, !signedIn], name);
      assert.ok(!(r.stdout + r.stderr).includes('not the one'));
    }
  } finally { await s.close(); }
});
