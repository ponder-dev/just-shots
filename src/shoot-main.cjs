'use strict';

/*
 * Run by Electron, never by node: the command line's browser (CONTRACT.md
 * section 1). It talks in JSON messages (lines on stdin and stdout, or the message channel on
 * Windows, see shooter-proc.cjs). Each message in is a request,
 *   { id, op: 'shoot', job, out }      -> the PNG is written to `out`
 *   { id, op: 'draw', svg, width, height, assets, out }
 *   { op: 'quit' }
 * and each message out is { id, ok: true, result } or { id, ok: false, code,
 * message, status? }. First message out is { ready: true }. Electron's own
 * profile folders are pointed at a throwaway folder so nothing is written to
 * the person's own settings.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { app } = require('electron');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-profile-'));
app.setPath('userData', scratch);
app.setPath('sessionData', scratch);
app.disableHardwareAcceleration();
// A container's shared memory is 64 MB, and the software renderer runs out of it on a tall picture: use the disk.
if (process.platform === 'linux') app.commandLine.appendSwitch('disable-dev-shm-usage');
if (app.dock && app.dock.hide) app.dock.hide();
app.on('window-all-closed', () => {});

const cleanup = () => { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch (e) { /* in use */ } };

// Over the message channel on Windows (see shooter-proc.cjs), JSON lines on stdout elsewhere.
const viaIpc = process.env.JUSTSHOTS_TRANSPORT === 'ipc' && typeof process.send === 'function';
function reply(object) { if (viaIpc) process.send(object); else process.stdout.write(`${JSON.stringify(object)}\n`); }

app.whenReady().then(() => {
  const version = process.env.JUSTSHOTS_VERSION || '0';
  const shooter = require('./shoot-electron.cjs').create({ version });
  let busy = Promise.resolve();
  const quit = async () => { await shooter.close(); cleanup(); app.exit(0); };
  const handle = (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.op === 'quit') { quit(); return; }
    busy = busy.then(async () => {
      try {
        if (msg.op === 'shoot') {
          const r = await shooter.shoot(msg.job);
          if (r.png) fs.writeFileSync(msg.out, r.png); // a question put to the page has an answer and no picture
          const { png, ...rest } = r;
          reply({ id: msg.id, ok: true, result: rest });
        } else if (msg.op === 'draw') {
          const png = await shooter.draw({ svg: msg.svg, width: msg.width, height: msg.height, assets: msg.assets });
          fs.writeFileSync(msg.out, png);
          reply({ id: msg.id, ok: true, result: {} });
        }
      } catch (err) {
        reply({ id: msg.id, ok: false, code: err.code || 'capture-failed', message: String(err.message || err).split('\n')[0], status: err.status });
      }
    });
  };
  if (viaIpc) {
    process.on('message', handle);
    process.on('disconnect', quit);
  } else {
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('close', quit);
    rl.on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch (e) { return; }
      handle(msg);
    });
  }
  reply({ ready: true });
}).catch((err) => { process.stderr.write(`${err && err.message}\n`); cleanup(); app.exit(1); });
