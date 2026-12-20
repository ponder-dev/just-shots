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
