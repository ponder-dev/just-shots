'use strict';

/*
 * The two Windows-only choices, as pure logic (the Windows behaviour itself was proved on a real
 * Windows desktop, and cannot run here), and the message-channel transport run for real on this
 * machine so both ways of talking to the browser stay working.   node test/windows.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const { findElectron, transportFor } = require('../src/shooter-proc.cjs');
const { shotWindowOptions } = require('../src/shoot-electron.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-win-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const real = findElectron() ? test : test.skip;

test('the browser is talked to over the message channel on Windows, over stdin elsewhere', () => {
  assert.equal(transportFor('win32', {}), 'ipc');
  assert.equal(transportFor('darwin', {}), 'stdin');
  assert.equal(transportFor('linux', {}), 'stdin');
});

test('the transport can be forced either way, and nonsense is ignored', () => {
  assert.equal(transportFor('darwin', { JUSTSHOTS_TRANSPORT: 'ipc' }), 'ipc');
  assert.equal(transportFor('win32', { JUSTSHOTS_TRANSPORT: 'stdin' }), 'stdin');
  assert.equal(transportFor('win32', { JUSTSHOTS_TRANSPORT: 'carrier-pigeon' }), 'ipc');
  assert.equal(transportFor('linux', { JUSTSHOTS_TRANSPORT: '' }), 'stdin');
});

test('on Windows the shot window is shown, on the screen, see-through, unfocused and off the taskbar', () => {
  const o = shotWindowOptions('win32');
  assert.equal(o.showTransparent, true);
  assert.equal(o.window.opacity, 0);
  assert.equal(o.window.focusable, false);
  assert.equal(o.window.skipTaskbar, true);
  // A window placed off every screen is judged hidden again: no frames, no picture.
  assert.ok(o.window.x >= 0 && o.window.y >= 0);
});

test('on Linux the shot window is shown see-through too: a window never shown gets no frames in a container, and off screen drawing hangs', () => {
  assert.deepEqual(shotWindowOptions('linux'), shotWindowOptions('win32'));
});

test('on the Mac the shot window stays hidden, as it was', () => {
  assert.deepEqual(shotWindowOptions('darwin'), { window: {}, showTransparent: false, offscreen: false });
});

for (const transport of ['ipc', 'stdin']) {
  // Electron on Windows is a program with no console and its stdin is closed the moment it starts
  // (see shooter-proc.cjs), so the stdin way cannot work there and is never chosen there: the real
  // run is the message channel. Forcing stdin on Windows only proves what the comment above says.
  const cannot = transport === 'stdin' && process.platform === 'win32';
  (cannot ? test.skip : real)(`a real run over ${transport}: three pictures, exit 0, nothing on stderr`, () => {
    const f = path.join(dir, `p-${transport}.html`);
    fs.writeFileSync(f, fx.page());
    const r = spawnSync(process.execPath, [CLI, f, '--sizes', 'phone,tablet,desktop', '-o', path.join(dir, `out-${transport}`), '--no-sheet', '--wait', '8', '--json'], { encoding: 'utf8', timeout: 120000, env: { ...process.env, JUSTSHOTS_TRANSPORT: transport } });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const lines = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(lines.filter((l) => l.type === 'result').length, 3);
    assert.equal(lines.at(-1).exit, 0);
    assert.equal(r.stderr, '');
    assert.equal(fs.readdirSync(path.join(dir, `out-${transport}`)).length, 3);
  });
}
