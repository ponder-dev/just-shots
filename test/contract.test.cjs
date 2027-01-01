'use strict';

/* The command-line contract every Just tool promises.   node test/contract.test.cjs */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-contract-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function run(args, opts = {}) { return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 60000, ...opts }); }

test('--help, --version and --describe answer first, with no work, no browser, no request', async () => {
  const s = await fx.server({});
  try {
    const placements = [
      (flag) => ['--no-such-option', 'missing.html', flag],
      (flag) => [`${s.origin}/page`, '--bogus', flag],
      (flag) => [`${s.origin}/page`, flag, '-o', 'x'],
    ];
    for (const flag of ['--help', '-h', '--version', '-V', '--describe']) {
      for (const args of placements.map((p) => p(flag))) {
        const before = fs.readdirSync(dir).sort();
        const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] });
        assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
        assert.equal(r.stderr, '');
        assert.deepEqual(fs.readdirSync(dir).sort(), before);
      }
    }
    assert.equal(s.hits.length, 0, 'not one request');
  } finally { await s.close(); }
});

test('--describe is the shared schema, matches --help, and declares the one network file', () => {
  const d = JSON.parse(run(['--describe']).stdout);
  assert.equal(d.schema, 'ponderdev.cli-describe/1');
  assert.equal(d.name, 'justshots');
  assert.equal(d.command, 'justshots');
  assert.equal(d.product, 'Just Shots');
  assert.equal(d.version, require('../package.json').version);
  assert.equal(d.kit, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'kit.lock'), 'utf8')).kit);
  assert.equal(typeof d.network, 'object');
  assert.equal(d.network.fetches, true);
  assert.equal(d.network.file, 'src/shoot-electron.cjs');
  assert.match(d.network.scope, /address you give/);
  assert.deepEqual(d.needs, []);
  assert.ok(d.accepts && d.emits && d.result && d.result.fields && d.guarantees.length);
  const help = run(['--help']).stdout;
  for (const o of d.options) for (const f of o.flags) assert.ok(help.includes(f), `--help lists ${f}`);
  assert.deepEqual(d.exitCodes.map((e) => e.code), [0, 1, 2, 3, 4, 129, 130, 143]);
  assert.ok(!d.options.some((o) => o.flags.includes('-q')));
  assert.deepEqual(d.related.map((r) => r.name), ['justpeek']);
  assert.deepEqual(d.presets.map((p) => p.id), ['phone', 'tablet', 'desktop', 'wide']);
});

test('--describe needs nothing the installed app does not carry', () => {
  // The app packs src/ and package.json (electron-builder.yml, files), and not kit.lock.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-packed-'));
  try {
    for (const f of ['src', 'package.json']) fs.cpSync(path.join(__dirname, '..', f), path.join(dir, f), { recursive: true });
    const r = spawnSync(process.execPath, [path.join(dir, 'src', 'cli.cjs'), '--describe'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).kit, JSON.parse(run(['--describe']).stdout).kit);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the presets in --describe are the presets the plan uses', () => {
  const d = JSON.parse(run(['--describe']).stdout);
  const plan = require('../src/plan.js');
  assert.deepEqual(d.presets, plan.SIZES.map((s) => ({ id: s.id, width: s.width, height: s.height, ratio: s.ratio, mobile: s.mobile })));
});

test('pages are loaded in one file, and only that file', () => {
  const LOADS = /\bloadURL\s*\(|\bloadFile\s*\(|\bfetch\s*\(|XMLHttpRequest|\bWebSocket\b|sendBeacon|require\(\s*['"](?:node:)?(?:http|https|net|tls|dgram|http2)['"]\s*\)|from\s+['"](?:node:)?(?:http|https|net|tls|dgram)['"]|net\.request|\bnet\.fetch|autoUpdater/;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'kit' && d.endsWith('renderer') ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  const src = path.join(__dirname, '..', 'src');
  const hits = walk(src).filter((f) => /\.(js|cjs|mjs|html)$/.test(f) && LOADS.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(src, f));
  // main.cjs, the app's shell, loads its own window and the licences page from disk: that is not a page the person named.
  // kit/own-electron.cjs fetches Electron itself, once, checked against a pinned SHA-256 (CONTRACT.md section 2); it loads no page.
  // kit/window.cjs opens the licences window from disk, for main.cjs: not a page the person named either.
  // shoot-playwright.cjs loads the page for Firefox and WebKit, and serves a local file's own folder on 127.0.0.1.
  assert.deepEqual(hits.filter((h) => h !== 'main.cjs'), [path.join('kit', 'own-electron.cjs'), path.join('kit', 'window.cjs'), 'shoot-electron.cjs', 'shoot-playwright.cjs']);
});

test('the pure part has no require, no Electron and no network', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'plan.js'), 'utf8');
  assert.ok(!/\brequire\s*\((?!.*module)/.test(src.replace(/typeof module[^\n]*\n/g, '')) || !/\brequire\(/.test(src));
  assert.ok(!/electron|node:|fetch\(|XMLHttpRequest/.test(src));
});

test('--dry-run results are JSON lines, then done, and stderr is silent', () => {
  fs.writeFileSync(path.join(dir, 'p.html'), fx.page());
  const r = run(['p.html', '--dry-run', '--json']);
  const lines = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(lines[0].type, 'result');
  assert.equal(lines[0].file, 'p_desktop_light.png');
  assert.equal(lines.at(-1).type, 'done');
  assert.equal(r.stderr, '');
});

for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) {
  test(`${signal} stops a run, leaves nothing half-written, and exits ${code}`, { skip: process.platform === 'win32' || !require('../src/shooter-proc.cjs').findElectron(), timeout: 60000 }, async () => {
    const s = await fx.server({ '/slow': () => { /* never answers */ } });
    try {
      const out = path.join(dir, `never-${code}`);
      const child = spawn(process.execPath, [CLI, `${s.origin}/slow`, '--json', '-o', out, '--wait', '30'], { cwd: dir });
      let stdout = '';
      child.stdout.on('data', (d) => { stdout += d; });
      await new Promise((resolve) => { const t = setInterval(() => { if (s.hits.length) { clearInterval(t); resolve(); } }, 20); });
      child.kill(signal);
      const status = await new Promise((resolve) => child.on('exit', (c) => resolve(c)));
      assert.equal(status, code);
      const lines = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      assert.equal(lines[0].code, 'cancelled');
      assert.equal(lines.at(-1).exit, code);
      assert.deepEqual(fs.existsSync(out) ? fs.readdirSync(out) : [], []);
    } finally { await s.close(); }
  });
}
