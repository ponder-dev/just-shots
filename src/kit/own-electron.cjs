/* PonderDev kit 1.9.0, built from kit/src. Do not edit: run bin/kit-sync. */
'use strict';

/*
 * Gets Electron once, for a command line that was installed from npm (which leaves out devDependencies, and
 * Electron is one). Self-contained: Node's own modules only, and nothing here knows which tool it serves
 * beyond the `tool` name it is handed (the cache folder, the environment variable it tells people about).
 *
 *   const own = require('./kit/own-electron.cjs');
 *   const exe = await own.ensure({ tool: 'justpeek', product: 'Just Peek', pins, say });
 *
 * `pins` is { version, sha256: { 'linux-x64': '<hex>', ... } }, written by scripts/pin-electron.cjs from
 * Electron's own SHASUMS256.txt for that release, so a download is only ever trusted if it is the file the
 * pinned list names. The zip is checked before anything is unpacked, and a mismatch deletes it.
 *
 * The copy lives in a per-user cache folder, outside the install, so one download serves every update of the
 * tool. A marker file is written only after a complete unpack, so an interrupted run is redone, and a lock
 * folder keeps two runs from downloading at once. The unpack is our own (zlib and a central-directory
 * reader) so it behaves the same on all three systems and keeps the symlinks and program bits the Mac app
 * needs; the system's unzip is neither present everywhere nor careful about either.
 */

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const nodePath = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');

const BASE_URL = 'https://github.com/electron/electron/releases/download';
const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64'];
const MARKER = '.complete';

class OwnElectronError extends Error {
  constructor(reason, message) { super(message); this.code = 'no-electron'; this.reason = reason; }
}

/* The file names, and the sums, out of Electron's SHASUMS256.txt for one release. */
function parseShasums(text, version) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *]electron-v([^ ]+)-(darwin|linux|win32)-(x64|arm64)\.zip$/.exec(line.trim());
    if (m && m[2] === version) out[`${m[3]}-${m[4]}`] = m[1];
  }
  for (const k of PLATFORMS) if (!out[k]) throw new Error(`The checksum list for Electron ${version} has no entry for ${k}.`);
  return Object.fromEntries(PLATFORMS.map((k) => [k, out[k]]));
}

/* The per-user cache folder for a tool, and a named entry inside it (electron-<version>, firefox-<build>, ...). */
function cacheRoot({ tool, platform = process.platform, env = process.env, home = os.homedir(), path = nodePath }) {
  let base;
  if (platform === 'darwin') base = path.join(home, 'Library', 'Caches');
  else if (platform === 'win32') base = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  else base = env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(base, tool);
}

function entryDir({ name, path = nodePath, ...where }) { return path.join(cacheRoot({ path, ...where }), name); }

function cacheDir({ tool, version, ...where }) { return entryDir({ tool, name: `electron-${version}`, ...where }); }

/* An entry is whole only when its marker is there; the marker is written last, after a complete unpack. */
function isComplete(dir) { return fs.existsSync(nodePath.join(dir, MARKER)); }
function markComplete(dir, info = {}) { fs.writeFileSync(nodePath.join(dir, MARKER), `${JSON.stringify(info)}\n`); }

function executableIn(root, platform = process.platform) {
  if (platform === 'darwin') return nodePath.join(root, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  if (platform === 'win32') return nodePath.join(root, 'electron.exe');
  return nodePath.join(root, 'electron');
}

/* The copy this tool got before, if it is whole. */
function findCached({ tool, pins, platform = process.platform, env = process.env, home = os.homedir() }) {
  const root = cacheDir({ tool, version: pins.version, platform, env, home });
  const exe = executableIn(root, platform);
  return isComplete(root) && fs.existsSync(exe) ? exe : null;
}

/* --- unzip ------------------------------------------------------------- */

function inside(dest, target) {
  const rel = nodePath.relative(dest, target);
  return rel !== '' && !rel.startsWith('..') && !nodePath.isAbsolute(rel);
}

function readAt(fd, length, position) {
  const buf = Buffer.alloc(length);
  const n = fs.readSync(fd, buf, 0, length, position);
  return buf.subarray(0, n);
}

async function unzip(zipPath, dest) {
  dest = nodePath.resolve(dest);
  const fd = fs.openSync(zipPath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = readAt(fd, tailLen, size - tailLen);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('not a zip file');
    const count = tail.readUInt16LE(e + 10);
    const dirSize = tail.readUInt32LE(e + 12);
    const dirAt = tail.readUInt32LE(e + 16);
    if (count === 0xffff || dirSize === 0xffffffff || dirAt === 0xffffffff) throw new Error('a zip64 archive is not supported');
    const dir = readAt(fd, dirSize, dirAt);
    fs.mkdirSync(dest, { recursive: true });
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error('the zip directory is damaged');
      const madeBy = dir.readUInt16LE(p + 4);
      const method = dir.readUInt16LE(p + 10);
      const csize = dir.readUInt32LE(p + 20);
      const usize = dir.readUInt32LE(p + 24);
      const nameLen = dir.readUInt16LE(p + 28);
      const extraLen = dir.readUInt16LE(p + 30);
      const commentLen = dir.readUInt16LE(p + 32);
      const attrs = dir.readUInt32LE(p + 38);
      const at = dir.readUInt32LE(p + 42);
      const name = dir.toString('utf8', p + 46, p + 46 + nameLen);
      p += 46 + nameLen + extraLen + commentLen;

      const mode = (madeBy >> 8) === 3 ? (attrs >>> 16) : 0;
      const target = nodePath.resolve(dest, name);
      if (nodePath.isAbsolute(name) || /^[a-zA-Z]:/.test(name) || (!inside(dest, target) && target !== dest)) throw new Error(`the zip has an entry outside its folder (${name})`);
      if (name.endsWith('/')) { fs.mkdirSync(target, { recursive: true }); continue; }

      const local = readAt(fd, 30, at);
      if (local.readUInt32LE(0) !== 0x04034b50) throw new Error('the zip is damaged');
      const start = at + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      fs.mkdirSync(nodePath.dirname(target), { recursive: true });
      if (method !== 0 && method !== 8) throw new Error(`the zip uses a method this cannot read (${method})`);

      if ((mode & 0o170000) === 0o120000) {
        const raw = readAt(fd, csize, start);
        const link = (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
        if (nodePath.isAbsolute(link) || !inside(dest, nodePath.resolve(nodePath.dirname(target), link))) throw new Error(`the zip has a link that points outside its folder (${name})`);
        fs.rmSync(target, { force: true });
        fs.symlinkSync(link, target);
        continue;
      }
      const out = fs.createWriteStream(target, { mode: (mode & 0o777) || 0o644 });
      if (csize === 0) { out.end(); await new Promise((r, j) => { out.on('finish', r); out.on('error', j); }); } else {
        const src = fs.createReadStream(zipPath, { start, end: start + csize - 1 });
        await (method === 8 ? pipeline(src, zlib.createInflateRaw(), out) : pipeline(src, out));
      }
      if (fs.statSync(target).size !== usize) throw new Error(`the zip entry ${name} came out the wrong size`);
      if (mode & 0o777) fs.chmodSync(target, mode & 0o777);
    }
  } finally { fs.closeSync(fd); }
}

/* --- download ---------------------------------------------------------- */

function get(url, redirects = 6) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: { 'user-agent': 'own-electron' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects <= 0) { reject(new Error('too many redirects')); return; }
        resolve(get(new URL(res.headers.location, url).toString(), redirects - 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`the server answered ${res.statusCode}`)); return; }
      res.setTimeout(30000, () => res.destroy(new Error('the connection stalled')));
      resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(new Error('the connection timed out')));
    req.on('error', reject);
  });
}

async function download(url, file) {
  const res = await get(url);
  const hash = crypto.createHash('sha256');
  res.on('data', (d) => hash.update(d));
  await pipeline(res, fs.createWriteStream(file));
  return hash.digest('hex');
}

/*
 * Downloads `url` to `dest` and checks its SHA-256 against `sha256`. A mismatch deletes the file and fails
 * with reason 'checksum'; any network failure fails with reason 'download'. `what` and `hint` word the errors.
 */
async function fetchChecked({ url, sha256, dest, what = 'the download', hint = 'Connect to the internet and run it again.' }) {
  let sum;
  try { sum = await download(url, dest); } catch (e) {
    fs.rmSync(dest, { force: true });
    throw new OwnElectronError('download', `${what} could not be downloaded (${e.message}). ${hint}`);
  }
  if (sum !== sha256) {
    fs.rmSync(dest, { force: true });
    throw new OwnElectronError('checksum', `${what} was downloaded but does not match the checksum that is expected, so it was thrown away. Run it again.`);
  }
}

/* --- lock -------------------------------------------------------------- */

async function withLock(lock, waitMs, work, whileWaiting) {
  const until = Date.now() + waitMs;
  let told = false;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch (x) { continue; }
      if (age > 120000) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
      if (Date.now() > until) throw new OwnElectronError('busy', 'Another run has been getting the browser for a long time. Wait for it, or remove the folder it is using and run again.');
      if (!told) { told = true; if (whileWaiting) whileWaiting(); }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  const beat = setInterval(() => { try { const t = new Date(); fs.utimesSync(lock, t, t); } catch (e) { /* gone */ } }, 10000);
  beat.unref();
  try { return await work(); } finally { clearInterval(beat); fs.rmSync(lock, { recursive: true, force: true }); }
}

/* --- ensure ------------------------------------------------------------ */

/*
 * The path to a whole Electron for this machine, downloading it first if it was never got. `onFetch({ browser: 'chromium',
 * sizeMB, folder })` is called once, just before a download starts, so the caller can say so (this prints nothing). Fails with code 'no-electron' and a reason of
 * 'unsupported', 'download', 'checksum', 'extract' or 'busy', each with a message that says what to do.
 */
async function ensure({ tool, product = tool, pins, onFetch = null, baseUrl = BASE_URL, platform = process.platform, arch = process.arch, env = process.env, home = os.homedir(), lockWaitMs = 600000 }) {
  const envName = `${tool.toUpperCase()}_ELECTRON`;
  const key = `${platform}-${arch}`;
  const want = pins && pins.sha256 && pins.sha256[key];
  if (!want) throw new OwnElectronError('unsupported', `There is no browser for ${key} that ${product} can get by itself. Set ${envName} to an Electron program.`);
  const found = findCached({ tool, pins, platform, env, home });
  if (found) return found;

  const root = cacheDir({ tool, version: pins.version, platform, env, home });
  const parent = nodePath.dirname(root);
  try { fs.mkdirSync(parent, { recursive: true }); } catch (e) {
    throw new OwnElectronError('extract', `${product} could not make its cache folder ${parent} (${e.message}). Make it writable, or set ${envName} to an Electron program.`);
  }
  return withLock(`${root}.lock`, lockWaitMs, async () => {
    const again = findCached({ tool, pins, platform, env, home });
    if (again) return again;
    if (onFetch) onFetch({ browser: 'chromium', sizeMB: 100, folder: root });
    const zip = `${root}.zip.part`;
    const url = `${baseUrl}/v${pins.version}/electron-v${pins.version}-${key}.zip`;
    try {
      try { await fetchChecked({ url, sha256: want, dest: zip, what: `${product}'s browser`, hint: `Connect to the internet and run it again, or set ${envName} to an Electron program.` }); } catch (e) {
        if (e instanceof OwnElectronError && e.reason === 'checksum') e.message += ` Or set ${envName} to an Electron program.`;
        throw e;
      }
      fs.rmSync(root, { recursive: true, force: true });
      try { await unzip(zip, root); } catch (e) {
        fs.rmSync(root, { recursive: true, force: true });
        throw new OwnElectronError('extract', `${product} could not unpack its browser into ${root} (${e.message}). Free some space or fix the folder and run it again, or set ${envName} to an Electron program.`);
      }
      const exe = executableIn(root, platform);
      if (!fs.existsSync(exe)) { fs.rmSync(root, { recursive: true, force: true }); throw new OwnElectronError('extract', `The browser that was downloaded has no program in it. Run it again, or set ${envName} to an Electron program.`); }
      markComplete(root, { version: pins.version, sha256: want });
      return exe;
    } finally { fs.rmSync(zip, { force: true }); }
  }, null);
}

module.exports = { ensure, findCached, cacheRoot, entryDir, cacheDir, isComplete, markComplete, fetchChecked, withLock, executableIn, parseShasums, unzip, OwnElectronError, BASE_URL, PLATFORMS };
