'use strict';

/*
 * Gets Firefox or WebKit once, for the pictures taken in them. The builds are the exact ones the pinned
 * playwright-core names; src/browser-pins.json (made by scripts/pin-browsers.mjs) holds each platform's
 * download path, size and SHA-256, and a build is only used if it is the file that list names. Playwright's
 * own installer is never run, and PLAYWRIGHT_BROWSERS_PATH is never set: the build is unpacked into this
 * tool's per-user cache folder and launched by its path.
 *
 * The cache folder, the checked download, the lock and the unpack are own-electron.cjs's.
 */

const fs = require('node:fs');
const os = require('node:os');
const nodePath = require('node:path');

const NAMES = { firefox: 'Firefox', webkit: 'WebKit' };

class BrowserFetchError extends Error {
  constructor(reason, message) { super(message); this.code = 'no-browser'; this.reason = reason; }
}

/* The cache folder, checked download, lock and unpack are own-electron.cjs's, shared with Electron's own fetch. */
const own = require('./kit/own-electron.cjs');
const { cacheRoot, entryDir, isComplete, markComplete, unzip } = own;

// Their errors say what went wrong in the same words; here they carry this fetch's own code.
async function guarded(work) {
  try { return await work(); } catch (e) {
    if (e instanceof own.OwnElectronError) throw new BrowserFetchError(e.reason, e.message);
    throw e;
  }
}
const fetchChecked = (a) => guarded(() => own.fetchChecked(a));
const withLock = (lock, waitMs, work, whileWaiting) => guarded(() => own.withLock(lock, waitMs, work, whileWaiting));

/* --- which build is this machine's ---------------------------------------- */

/*
 * The name Playwright gives this machine's platform, which is the key of the pinned list. null when there is
 * no build for it. `osRelease` is the text of /etc/os-release and `darwin` the Mac's kernel release, both
 * passed in by tests.
 */
function hostPlatform({ platform = process.platform, arch = process.arch, osRelease = null, darwin = os.release() } = {}) {
  const cpu = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : null;
  if (!cpu) return null;
  if (platform === 'win32') return 'win64';
  if (platform === 'darwin') {
    const major = parseInt(String(darwin).split('.')[0], 10);
    const mac = major >= 25 ? '26' : major === 24 ? '15' : major === 23 ? '14' : null;
    if (!mac) return null;
    return `mac${mac}${cpu === 'arm64' ? '-arm64' : ''}`;
  }
  if (platform === 'linux') {
    let text = osRelease;
    if (text === null) { try { text = fs.readFileSync('/etc/os-release', 'utf8'); } catch (e) { text = ''; } }
    const field = (k) => { const m = new RegExp(`^${k}=("?)([^\\n"]*)\\1$`, 'm').exec(text); return m ? m[2].toLowerCase() : ''; };
    const id = field('ID'); const version = field('VERSION_ID'); const like = field('ID_LIKE');
    if (id === 'ubuntu' && ['22.04', '24.04', '26.04'].includes(version)) return `ubuntu${version}-${cpu}`;
    if (id === 'debian' && ['12', '13'].includes(version)) return `debian${version}-${cpu}`;
    // Another system of the same family (Mint, Pop, a newer release): the newest build that is known to run on it.
    if (/ubuntu|debian/.test(`${id} ${like}`)) return `ubuntu24.04-${cpu}`;
    return null;
  }
  return null;
}

/* Where the program is, inside the unpacked build. */
function executableIn(root, browser, platform = process.platform) {
  if (browser === 'firefox') {
    if (platform === 'darwin') return nodePath.join(root, 'firefox', 'Nightly.app', 'Contents', 'MacOS', 'firefox');
    if (platform === 'win32') return nodePath.join(root, 'firefox', 'firefox.exe');
    return nodePath.join(root, 'firefox', 'firefox');
  }
  return nodePath.join(root, platform === 'win32' ? 'Playwright.exe' : 'pw_run.sh');
}

/* What is needed to say what is about to be fetched, and where it goes: { build, root, sizeMB, key }. */
function describe({ browser, pins, tool = 'justshots', platform = process.platform, arch = process.arch, env = process.env, home = os.homedir(), osRelease = null, darwin = os.release() }) {
  const entry = pins && pins[browser];
  if (!entry) throw new BrowserFetchError('unsupported', `${NAMES[browser] || browser} is not a browser this tool can take pictures with.`);
  const key = hostPlatform({ platform, arch, osRelease, darwin });
  const build = key && entry.builds[key];
  if (!build) throw new BrowserFetchError('unsupported', `There is no ${NAMES[browser]} build for this computer (${platform} ${arch}) that this tool can get by itself. Take the pictures in Chromium instead.`);
  const root = entryDir({ tool, name: `${browser}-${build.revision}`, platform, env, home });
  return { build, key, root, sizeMB: Math.round(build.size / 1048576), version: entry.version };
}

function findCached(opts) {
  const d = describe(opts);
  const exe = executableIn(d.root, opts.browser, opts.platform || process.platform);
  return isComplete(d.root) && fs.existsSync(exe) ? exe : null;
}

/*
 * The path to a whole Firefox or WebKit for this machine, fetching it first if it was never got.
 * `onFetch({ browser, sizeMB, folder })` is called once, just before a download starts. Fails with code
 * 'no-browser' and a reason of 'unsupported', 'download', 'checksum', 'extract' or 'busy'.
 * `mirrors` and `pins` can be handed in, which is how the tests use a server of their own.
 */
async function ensure({ browser, pins, mirrors = null, tool = 'justshots', onFetch = null, platform = process.platform, arch = process.arch, env = process.env, home = os.homedir(), osRelease = null, darwin = os.release(), lockWaitMs = 600000 }) {
  const where = { browser, pins, tool, platform, arch, env, home, osRelease, darwin };
  const d = describe(where);
  const exe = executableIn(d.root, browser, platform);
  if (isComplete(d.root) && fs.existsSync(exe)) return exe;

  const parent = nodePath.dirname(d.root);
  try { fs.mkdirSync(parent, { recursive: true }); } catch (e) {
    throw new BrowserFetchError('extract', `The cache folder ${parent} could not be made (${e.message}). Make it writable and run again.`);
  }
  return withLock(`${d.root}.lock`, lockWaitMs, async () => {
    if (isComplete(d.root) && fs.existsSync(exe)) return exe;
    if (onFetch) onFetch({ browser, sizeMB: d.sizeMB, folder: d.root });
    const zip = `${d.root}.zip.part`;
    const list = mirrors || pins.mirrors;
    let lastError = null;
    try {
      let got = false;
      for (const mirror of list) {
        try {
          await fetchChecked({ url: `${mirror}/${d.build.path}`, sha256: d.build.sha256, dest: zip, what: `${NAMES[browser]}`, hint: 'Connect to the internet and run it again.' });
          got = true; break;
        } catch (e) { lastError = e; if (e.reason === 'checksum') break; }
      }
      if (!got) throw lastError;
      fs.rmSync(d.root, { recursive: true, force: true });
      try { await unzip(zip, d.root); } catch (e) {
        fs.rmSync(d.root, { recursive: true, force: true });
        throw new BrowserFetchError('extract', `${NAMES[browser]} could not be unpacked into ${d.root} (${e.message}). Free some space or fix the folder and run again.`);
      }
      if (!fs.existsSync(exe)) { fs.rmSync(d.root, { recursive: true, force: true }); throw new BrowserFetchError('extract', `The ${NAMES[browser]} that was downloaded has no program in it. Run again.`); }
      if (platform !== 'win32') { try { fs.chmodSync(exe, 0o755); } catch (e) { /* the zip's own bits stand */ } }
      markComplete(d.root, { browser, revision: d.build.revision, sha256: d.build.sha256 });
      return exe;
    } finally { fs.rmSync(zip, { force: true }); }
  }, null);
}

function loadPins() { return require('./browser-pins.json'); }

module.exports = { ensure, describe, findCached, hostPlatform, executableIn, loadPins, cacheRoot, entryDir, isComplete, markComplete, fetchChecked, withLock, unzip, BrowserFetchError, NAMES };
