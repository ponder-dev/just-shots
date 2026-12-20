'use strict';

/* The command line as a real process, with real shots of generated pages.   node test/cli.test.cjs */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const { findElectron } = require('../src/shooter-proc.cjs');
const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-cli-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const real = findElectron() ? test : test.skip;

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 120000, ...opts });
  const lines = args.includes('--json') ? (r.stdout || '').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...r, lines };
}
const page = (name, opts) => { const f = path.join(dir, name); fs.writeFileSync(f, fx.page(opts)); return f; };

test('--dry-run lists the files and loads and writes nothing', () => {
  const a = page('a.html'); const b = page('b.html');
  const r = run([a, b, '--sizes', 'phone,1440x900@2', '--both', '--dry-run', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const files = r.lines.filter((l) => l.action === 'plan').map((l) => l.file);
  assert.equal(files.length, 9);
  assert.ok(files.includes('a_phone_dark.png') && files.includes('b_1440x900@2_light.png') && files.includes('contact-sheet.png'));
  const last = r.lines.at(-1);
  assert.deepEqual({ type: last.type, ok: last.ok, results: last.results, skipped: last.skipped, failed: last.failed, exit: last.exit, folder: last.folder }, { type: 'done', ok: true, results: 9, skipped: 0, failed: 0, exit: 0, folder: path.join(dir, 'shots') });
  assert.equal(last.outputs.length, 9);
  assert.ok(last.outputs.every((o) => o.planned === true && path.isAbsolute(o.path)));
  assert.ok(!fs.existsSync(path.join(dir, 'shots')));
});

test('--dry-run in words, and from a list', () => {
  page('c.html');
  fs.writeFileSync(path.join(dir, 'list.txt'), '# pages\nc.html\nhttps://example.com/x\n');
  const r = run(['list.txt', '--dry-run']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /2 pictures would go into/);
  assert.match(r.stdout, /c_desktop_light\.png/);
  assert.match(r.stdout, /example-com_x_desktop_light\.png/);
});

test('usage mistakes are exit 2 with a plain line, in JSON too', () => {
  const cases = [
    [[], /web address/],
    [['a.html', '--sizes', 'huge'], /not a size/],
    [['a.html', '--bogus'], /do not know/],
    [['a.html', '--wait', '0'], /needs a number/],
    [['a.html', '--slider'], /goes with --compare/],
    [['a.html', '--dark', '--both'], /not both/],
    [['a.html', '-o', 'a.html'], /is a file/],
    [['a.html', '--compare', 'a.html', 'c.html'], /as many pages/],
    [['ftp://x.test/'], /Only http and https/],
  ];
  page('a.html'); page('c.html');
  for (const [args, re] of cases) {
    const r = run([...args, '--json']);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}`);
    assert.equal(r.lines[0].code, 'usage');
    assert.match(r.lines[0].message, re);
    assert.deepEqual(r.lines.at(-1).exit, 2);
  }
});

test('a missing file is exit 1 and says where', () => {
  const r = run(['nothing-here.html', '--json']);
  assert.equal(r.status, 1);
  assert.equal(r.lines[0].code, 'missing');
  assert.equal(r.lines.filter((l) => l.type === 'error').length, 1, 'said once');
  assert.match(r.stderr, /missing: /);
});

test('no browser is exit 1 and a plain sentence', () => {
  page('nb.html');
  const r = run(['nb.html', '--json'], { env: { ...process.env, JUSTSHOTS_ELECTRON: path.join(dir, 'nope') } });
  assert.equal(r.status, 1);
  assert.equal(r.lines[0].code, 'no-electron');
  assert.match(r.lines[0].message, /no browser/i);
  assert.ok(!fs.existsSync(path.join(dir, 'shots')));
});

test('reads lines from stdin with -', () => {
  page('s.html');
  const r = run(['-', '--dry-run', '--json'], { input: 's.html\nexample.com\n' });
  assert.equal(r.lines.filter((l) => l.action === 'plan').length, 3);
});

real('end to end: a phone, dark, full page of a local file, with the JSON result', () => {
  page('e2e.html', { height: 2000 });
  const r = run(['e2e.html', '--sizes', 'phone', '--dark', '--full', '-o', 'pics', '--wait', '8', '--json']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.lines.map((l) => l.type), ['result', 'done']);
  const s = r.lines[0];
  assert.equal(s.action, 'shot');
  assert.equal(s.file, 'e2e_phone_dark_full.png');
  assert.deepEqual(s.size, { id: 'phone', width: 390, height: 844, ratio: 3 });
  assert.equal(s.pxWidth, 1170);
  assert.ok(s.pxHeight > 2000 * 3);
  assert.equal(s.settled.state, 'settled');
  assert.ok(fs.existsSync(path.join(dir, 'pics', s.file)));
  assert.equal(r.lines[1].exit, 0);
  assert.equal(r.stderr, '');
});

real('a list with one dead page: the rest are written and the exit is 3', async () => {
  const s = await fx.server({ '/ok': { body: fx.page() } });
  try {
    fs.writeFileSync(path.join(dir, 'mixed.txt'), `${s.origin}/ok\n${s.origin}/gone\n`);
    const r = await new Promise((resolve) => {
      const { spawn } = require('node:child_process');
      const c = spawn(process.execPath, [CLI, 'mixed.txt', '--no-sheet', '-o', 'mixed', '--wait', '5', '--json'], { cwd: dir });
      let stdout = ''; let stderr = '';
      c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
      c.on('exit', (code) => resolve({ status: code, stdout, stderr }));
    });
    const lines = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(r.status, 3, r.stderr);
    assert.equal(lines.filter((l) => l.action === 'shot').length, 1);
    const err = lines.find((l) => l.type === 'error');
    assert.equal(err.code, 'http-status');
    assert.match(err.message, /404/);
    const last = lines.at(-1);
    assert.deepEqual({ type: last.type, ok: last.ok, results: last.results, skipped: last.skipped, failed: last.failed, exit: last.exit, folder: last.folder }, { type: 'done', ok: false, results: 1, skipped: 0, failed: 1, exit: 3, folder: path.join(dir, 'mixed') });
    assert.equal(last.fetched.length, 1);
    assert.match(last.fetched[0].url, /\/ok$/);
  } finally { await s.close(); }
});

real('--compare writes both shots, the side by side picture and the slider', () => {
  page('v1.html'); page('v2.html', { body: '<h1>Changed</h1>' });
  const r = run(['v1.html', '--compare', 'v2.html', '--slider', '--sizes', 'tablet', '-o', 'cmp', '--wait', '8', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const kinds = r.lines.filter((l) => l.type === 'result').map((l) => l.action);
  assert.deepEqual(kinds, ['shot', 'shot', 'compare', 'slider', 'sheet']);
  assert.deepEqual(r.lines.filter((l) => l.action === 'shot').map((l) => l.pair), ['before', 'after']);
});

real('the same page twice: the second run does not replace the first', () => {
  page('twice.html');
  const first = run(['twice.html', '-o', 'tw', '--wait', '8', '--json']);
  const second = run(['twice.html', '-o', 'tw', '--wait', '8', '--json']);
  assert.equal(first.lines[0].file, 'twice_desktop_light.png');
  assert.equal(second.lines[0].file, 'twice_desktop_light 2.png');
});

test('the help and the README say timer-driven content is not waited for, and how to wait longer', () => {
  const h = run(['--help']);
  assert.match(h.stdout, /timer/);
  assert.match(h.stdout, /--delay/);
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.match(readme, /timer/);
  assert.match(readme, /not waited for/);
});

test('a file that is not a page says so', () => {
  const f = path.join(dir, 'not-a-page.bin'); fs.writeFileSync(f, 'x');
  const r = run(['not-a-page.bin']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /not-a-page\.bin is not a web page/);
});

/* the shared result keys, the switches, and the stalled server */

const SHARED = ['tool', 'version', 'input', 'fetched', 'outputs', 'warnings', 'ok'];

test('the last JSON line carries the keys the family shares, even for a mistake', () => {
  page('k.html');
  const done = run(['k.html', '--dry-run', '--json']).lines.at(-1);
  for (const key of SHARED) assert.ok(key in done, `${key} missing`);
  assert.equal(done.tool, 'justshots');
  assert.equal(done.version, require('../package.json').version);
  assert.equal(done.input, 'k.html');
  assert.deepEqual(done.fetched, []);
  assert.deepEqual(done.warnings, []);
  const bad = run(['k.html', '--sizes', 'huge', '--json']).lines.at(-1);
  for (const key of SHARED) assert.ok(key in bad, `${key} missing from a mistake`);
  assert.equal(bad.ok, false);
  const several = run(['k.html', 'c.html', '--dry-run', '--json']).lines.at(-1);
  assert.deepEqual(several.input, ['k.html', 'c.html']);
});

test('switch: the folder name. shots is the default, family names it after a local page', () => {
  page('home.html');
  const plain = run(['home.html', '--dry-run', '--json']).lines.at(-1);
  assert.equal(plain.folder, path.join(dir, 'shots'));
  const family = run(['home.html', '--folder-name', 'family', '--dry-run', '--json']).lines.at(-1);
  assert.equal(family.folder, path.join(dir, 'home (shots)'));
  // taken: " 2"
  fs.mkdirSync(path.join(dir, 'home (shots)'), { recursive: true });
  assert.equal(run(['home.html', '--folder-name', 'family', '--dry-run', '--json']).lines.at(-1).folder, path.join(dir, 'home (shots) 2'));
  // an address still goes to shots; -o always wins
  assert.equal(run(['https://example.com/', '--folder-name', 'family', '--dry-run', '--json']).lines.at(-1).folder, path.join(dir, 'shots'));
  assert.equal(run(['home.html', '--folder-name', 'family', '-o', 'mine', '--dry-run', '--json']).lines.at(-1).folder, path.join(dir, 'mine'));
  const bad = run(['home.html', '--folder-name', 'weird', '--json']);
  assert.equal(bad.status, 2);
  assert.match(bad.lines[0].message, /shots or family/);
});

test('switch: --allow takes hosts, and does not go with --offline', () => {
  page('al.html');
  assert.equal(run(['al.html', '--allow', 'cdn.example.net,fonts.example.org', '--allow', 'img.example.com', '--dry-run']).status, 0);
  const bad = run(['al.html', '--allow', 'not a host', '--json']);
  assert.equal(bad.status, 2);
  assert.match(bad.lines[0].message, /not a host name/);
  const both = run(['al.html', '--allow', 'cdn.example.net', '--offline', '--json']);
  assert.equal(both.status, 2);
  assert.match(both.lines[0].message, /do not go together/);
  const d = JSON.parse(run(['--describe']).stdout);
  assert.ok(d.options.some((o) => o.flags.includes('--allow')) && d.options.some((o) => o.flags.includes('--folder-name')));
});

real('a server that never answers is given up on at the wait, not at 45 seconds', async () => {
  const s = await fx.server({ '/stall': () => { /* accepts, never replies */ } });
  try {
    const t0 = Date.now();
    const r = await new Promise((resolve) => {
      const { spawn } = require('node:child_process');
      const c = spawn(process.execPath, [CLI, `${s.origin}/stall`, '--wait', '3', '-o', 'stall', '--json'], { cwd: dir });
      let stdout = '';
      c.stdout.on('data', (d) => { stdout += d; });
      c.on('exit', (code) => resolve({ status: code, stdout }));
    });
    const lines = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(Date.now() - t0 < 20000, `took ${Date.now() - t0} ms`);
    assert.equal(r.status, 1);
    const err = lines.find((l) => l.type === 'error');
    assert.equal(err.code, 'load-failed');
    assert.match(err.message, /Nothing came back from that address in 3 seconds/);
  } finally { await s.close(); }
});
