'use strict';

/*
 * Taking pictures on a Linux machine with no screen and no system D-Bus, such as a container.
 *   node test/container.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const { findElectron, displaylessSwitches, runsHere, startFailure } = require('../src/shooter-proc.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-container-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a Linux machine with no screen is told to draw without one; a desktop is left alone', () => {
  assert.deepEqual(displaylessSwitches({}, 'linux'), ['--headless', '--ozone-platform=headless', '--disable-gpu']);
  assert.deepEqual(displaylessSwitches({ DISPLAY: ':0' }, 'linux'), []);
  assert.deepEqual(displaylessSwitches({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux'), []);
  assert.deepEqual(displaylessSwitches({}, 'darwin'), []);
});

test('a program built for a Mac is not taken for one that runs on Linux', () => {
  const mac = path.join(dir, 'mac'); fs.writeFileSync(mac, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0]));
  const elf = path.join(dir, 'elf'); fs.writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0]));
  assert.equal(runsHere(mac, 'linux'), false);
  assert.equal(runsHere(elf, 'linux'), true);
  assert.equal(runsHere(mac, 'darwin'), true);
});

test('when Chromium cannot start on Linux, the error says to use Firefox and leaves out the bus noise', () => {
  const said = startFailure(1, 'ERROR:env.cc: The platform failed to initialize.\nERROR:dbus/bus.cc: Failed to connect to the bus: no such file\n', 'linux');
  assert.match(said, /--browser firefox/);
  assert.match(said, /platform failed to initialize/);
  assert.ok(!/dbus|connect to the bus/.test(said));
  assert.ok(!/firefox/i.test(startFailure(1, 'x', 'darwin')));
});

const linux = process.platform === 'linux' && findElectron() ? test : test.skip;

linux('a real shot with no display and no system bus', { timeout: 120000 }, () => {
  const page = path.join(dir, 'p.html'); fs.writeFileSync(page, fx.page());
  const env = { ...process.env, DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/nowhere/bus', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nowhere/bus' };
  delete env.DISPLAY; delete env.WAYLAND_DISPLAY;
  const r = spawnSync(process.execPath, [CLI, page, '--sizes', 'phone,desktop', '--full', '-o', path.join(dir, 'out'), '--wait', '8', '--json'], { env, encoding: 'utf8', timeout: 100000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const done = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(done.failed, 0);
});

linux('a browser that cannot start says to use Firefox', { timeout: 60000 }, () => {
  const stand = path.join(dir, 'broken-electron'); fs.writeFileSync(stand, '#!/bin/sh\necho "cannot open shared object file" >&2\nexit 127\n', { mode: 0o755 });
  const page = path.join(dir, 'q.html'); fs.writeFileSync(page, fx.page());
  const r = spawnSync(process.execPath, [CLI, page, '-o', path.join(dir, 'out2'), '--json'], { env: { ...process.env, JUSTSHOTS_ELECTRON: stand }, encoding: 'utf8', timeout: 50000 });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--browser firefox/);
});
