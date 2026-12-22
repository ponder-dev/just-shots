'use strict';

/*
 * The installed app named as the browser (JUSTSHOTS_ELECTRON): started with the shooter's entry file as an
 * argument, its main must run the shooter and not open a window or hang. Here the "installed app" is this
 * checkout run by Electron through a one-line launcher.   node test/packaged-main.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { findElectron } = require('../src/shooter-proc.cjs');
const electron = findElectron();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-app-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the app, named as the browser, takes the picture', { skip: !electron || process.platform === 'win32', timeout: 90000 }, () => {
  const launcher = path.join(dir, 'just-shots');
  fs.writeFileSync(launcher, `#!/bin/sh\nexec "${electron}" "${path.join(__dirname, '..')}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'p.html'), '<!doctype html><title>t</title><h1>hello</h1>');
  const env = { ...process.env, JUSTSHOTS_ELECTRON: launcher };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'cli.cjs'), path.join(dir, 'p.html'), '-o', path.join(dir, 'out'), '--json', '--no-sheet'], { encoding: 'utf8', env, timeout: 80000 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.readdirSync(path.join(dir, 'out')).some((f) => f.endsWith('.png')));
});

test('the app runs its own shooter, never the file an argument names', () => {
  const marker = path.join(dir, 'ran');
  const planted = path.join(dir, 'shoot-main.cjs');
  fs.writeFileSync(planted, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x');\n`);
  // main.cjs under plain node, with a stand-in for Electron that never gets ready.
  const probe = path.join(dir, 'probe.cjs');
  fs.writeFileSync(probe, `
const Module = require('node:module');
const fs = require('node:fs');
const load = Module._load;
const app = { setPath(k, v) { if (k === 'userData') { process.stdout.write('shooter'); fs.rmSync(v, { recursive: true, force: true }); } }, disableHardwareAcceleration() {}, commandLine: { appendSwitch() {} }, on() {}, whenReady: () => new Promise(() => {}) };
Module._load = function (request, ...rest) { return request === 'electron' ? { app } : load.call(this, request, ...rest); };
require(${JSON.stringify(path.join(__dirname, '..', 'src', 'main.cjs'))});
`);
  const r = spawnSync(process.execPath, [probe, planted], { encoding: 'utf8', env: { ...process.env, JUSTSHOTS_TRANSPORT: 'stdin' }, timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'shooter');
  assert.ok(!fs.existsSync(marker), 'the planted file did not run');
});
