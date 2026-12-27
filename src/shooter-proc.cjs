'use strict';

/*
 * The command line's shooter: starts Electron running shoot-main.cjs and talks
 * to it in JSON lines (CONTRACT.md section 1). Nothing here loads a page; the
 * browser does, in its own process, and this only asks. Pictures come back as
 * files in a throwaway folder that close() removes.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

// Where an Electron for the shooter comes from, in order: JUSTSHOTS_ELECTRON (a program, or the installed app,
// which runs the shooter when asked, see main.cjs); the electron in this checkout's node_modules; the copy this
// tool downloaded once into the user's cache folder (src/kit/own-electron.cjs). An installed Chrome or Edge cannot
// stand in: the shooter drives Electron's own window API.
const TOOL = 'justshots';
const pins = () => require('./electron-pins.json');

// An Electron in node_modules is built for the system that ran npm install. A Linux container that mounts
// a folder installed on a Mac finds the Mac one there, which cannot start: it is passed over.
function runsHere(file, platform = process.platform) {
  if (platform !== 'linux') return true;
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    // A Linux program, or a script that starts one.
    return head.toString('latin1') === '\u007fELF' || head.toString('latin1', 0, 2) === '#!';
  } catch (e) { return false; } finally { if (fd !== null) fs.closeSync(fd); }
}

function installedElectron() {
  try {
    const bin = require(path.join(__dirname, '..', 'node_modules', 'electron'));
    return typeof bin === 'string' && fs.existsSync(bin) ? bin : null;
  } catch (e) { return null; /* not installed here: an npm install leaves devDependencies out */ }
}

const FIREFOX_WAY = 'Use --browser firefox to take the pictures with Firefox instead.';
const WRONG_SYSTEM = 'The Electron in node_modules here was installed for another system (in a Linux container that mounts a Mac folder, it is the Mac one), so it cannot run.';

// What is said when the browser stopped before it was ever ready. On Linux that is a machine Chromium cannot
// run on, and Firefox is the way that works there.
function startFailure(code, stderr, platform = process.platform) {
  // The system bus lines come from any container and say nothing about why it stopped.
  const lines = String(stderr || '').trim().split('\n').filter((l) => l.trim() && !/dbus|Failed to connect to the bus/i.test(l));
  const why = lines.length ? `: ${lines.pop().slice(0, 200)}` : '';
  if (platform !== 'linux') return `The browser stopped (${code})${why}.`;
  return `Chromium could not start on this Linux machine (${code})${why}. ${FIREFOX_WAY}`;
}

function findElectron() {
  const named = process.env.JUSTSHOTS_ELECTRON;
  if (named) return fs.existsSync(named) ? named : null;
  const installed = installedElectron();
  if (installed && runsHere(installed)) return installed;
  try { return require('./kit/own-electron.cjs').findCached({ tool: TOOL, pins: pins() }); } catch (e) { return null; }
}

// Like findElectron, and gets the browser once when there is none. `onFetch({ browser, sizeMB, folder })` is called once before a download; the caller prints.
async function obtainElectron({ onFetch = null } = {}) {
  const found = findElectron();
  if (found) return found;
  const named = process.env.JUSTSHOTS_ELECTRON;
  if (named) throw fail('no-electron', `JUSTSHOTS_ELECTRON is set to ${named}, and there is nothing there. Point it at an Electron program, or unset it.`);
  try {
    return await require('./kit/own-electron.cjs').ensure({ tool: TOOL, product: 'Just Shots', pins: pins(), onFetch });
  } catch (e) {
    if (process.platform === 'linux' && e && e.code === 'no-electron') {
      const installed = installedElectron();
      e.message = `${installed && !runsHere(installed) ? `${WRONG_SYSTEM} ` : ''}${e.message} ${FIREFOX_WAY}`;
    }
    throw e;
  }
}

// How the command line and its browser talk. On the Mac and Linux, JSON lines over the browser's
// stdin and stdout. On Windows Electron is a program with no console, and its stdin is closed the
// moment it starts (the browser then quit at once, exit 0, nothing on stderr), so there the two talk
// over the child-process message channel instead. JUSTSHOTS_TRANSPORT=ipc or stdin forces either.
function transportFor(platform = process.platform, env = process.env) {
  if (env.JUSTSHOTS_TRANSPORT === 'ipc' || env.JUSTSHOTS_TRANSPORT === 'stdin') return env.JUSTSHOTS_TRANSPORT;
  return platform === 'win32' ? 'ipc' : 'stdin';
}

function fail(code, message, extra = {}) {
  return Object.assign(new Error(message), { code }, extra);
}

// A container or a server has no screen, and often no system D-Bus either. Electron's own window system
// then gives up before it starts ("platform failed to initialize"), so on Linux with no display it is
// told to draw without one. With a display (a desktop, or xvfb) nothing changes.
function displaylessSwitches(env = process.env, platform = process.platform) {
  if (platform !== 'linux' || env.DISPLAY || env.WAYLAND_DISPLAY) return [];
  return ['--headless', '--ozone-platform=headless', '--disable-gpu'];
}

function create({ version = '0' } = {}) {
  const electron = findElectron();
  if (!electron) throw fail('no-electron', 'There is no browser to take pictures with here. Run it again with a connection to get one, or set JUSTSHOTS_ELECTRON to an Electron program.');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-run-'));
  const transport = transportFor();
  const env = { ...process.env, JUSTSHOTS_VERSION: version, JUSTSHOTS_TRANSPORT: transport };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [path.join(__dirname, 'shoot-main.cjs')];
  if (process.platform === 'linux') args.unshift('--no-sandbox', ...displaylessSwitches(env));
  const child = spawn(electron, args, { env, stdio: transport === 'ipc' ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'] });
  let dead = null;
  let nextId = 1;
  const waiting = new Map();
  let stderr = '';
  let onReady;
  const ready = new Promise((resolve, reject) => { onReady = { resolve, reject }; });
  ready.catch(() => {});
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  let isReady = false;
  const onReply = (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.ready) { isReady = true; onReady.resolve(); return; }
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.ok) w.resolve(msg.result);
    else w.reject(fail(msg.code, msg.message, msg.status ? { status: msg.status } : {}));
  };
  if (transport === 'ipc') child.on('message', onReply);
  else {
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch (e) { return; }
      onReply(msg);
    });
  }
  const tell = (msg, done) => {
    if (transport === 'ipc') child.send(msg, done);
    else child.stdin.write(`${JSON.stringify(msg)}\n`, done);
  };
  const end = (err) => {
    if (!dead) dead = err;
    onReady.reject(dead);
    for (const w of waiting.values()) w.reject(dead);
    waiting.clear();
  };
  const linux = process.platform === 'linux';
  child.on('error', (e) => end(fail('capture-failed', `The browser could not start (${e.message}).${linux ? ` ${FIREFOX_WAY}` : ''}`)));
  child.on('exit', (code, signal) => {
    if (!isReady) { end(fail('capture-failed', startFailure(code === null ? signal : code, stderr))); return; }
    const last = stderr.trim().split('\n').filter((l) => !/dbus|Failed to connect to the bus/i.test(l)).pop();
    end(fail('capture-failed', `The browser stopped (${code})${last ? `: ${last.slice(0, 200)}` : ''}.`));
  });

  function ask(msg, ctl) {
    if (dead) return Promise.reject(dead);
    if (ctl && ctl.cancelled) return Promise.reject(fail('cancelled', 'Stopped.', { cancelled: true }));
    return ready.then(() => new Promise((resolve, reject) => {
      const id = nextId++;
      let hook = null;
      const settle = (fn) => (v) => { if (hook) ctl.off(hook); fn(v); };
      if (ctl) {
        hook = () => {
          waiting.delete(id);
          dead = fail('cancelled', 'Stopped.', { cancelled: true });
          child.kill('SIGKILL');
          reject(dead);
        };
        ctl.on(hook);
      }
      waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      tell({ id, ...msg }, (e) => { if (e && waiting.has(id)) { waiting.delete(id); reject(fail('capture-failed', 'The browser did not answer.')); } });
    }));
  }

  return {
    async shoot(job, { ctl = null } = {}) {
      const out = path.join(work, `${nextId}-${process.hrtime.bigint()}.png`);
      const result = await ask({ op: 'shoot', job, out }, ctl);
      if (!fs.existsSync(out)) return result;
      const png = fs.readFileSync(out);
      fs.rmSync(out, { force: true });
      return { ...result, png };
    },
    async draw({ svg, width, height, assets = {} }) {
      const out = path.join(work, `draw-${process.hrtime.bigint()}.png`);
      const files = {};
      for (const [key, value] of Object.entries(assets)) {
        if (Buffer.isBuffer(value)) { const f = path.join(work, `asset-${key.replace(/[^\w.-]/g, '_')}`); fs.writeFileSync(f, value); files[key] = f; } else files[key] = value;
      }
      await ask({ op: 'draw', svg, width, height, assets: files, out }, null);
      const png = fs.readFileSync(out);
      fs.rmSync(out, { force: true });
      return png;
    },
    async close() {
      if (!dead) { try { tell({ op: 'quit' }); if (transport === 'ipc') child.disconnect(); else child.stdin.end(); } catch (e) { /* gone */ } }
      await new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode) { resolve(); return; }
        const t = setTimeout(() => { child.kill('SIGKILL'); }, 3000);
        child.on('exit', () => { clearTimeout(t); resolve(); });
      });
      fs.rmSync(work, { recursive: true, force: true });
    },
  };
}

module.exports = { create, findElectron, obtainElectron, transportFor, displaylessSwitches, runsHere, startFailure };
