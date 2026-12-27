'use strict';

/* Getting Electron once, checked and cached (src/kit/own-electron.cjs), against a local fake server.   node test/own-electron.test.cjs */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const own = require('../src/kit/own-electron.cjs');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-own-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/* A small zip writer: enough to make an Electron-shaped archive with a symlink and a program. */
function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data || '');
    const raw = e.symlink ? Buffer.from(e.symlink) : data;
    const body = e.dir ? Buffer.alloc(0) : zlib.deflateRawSync(raw);
    const crc = e.dir ? 0 : zlib.crc32 ? zlib.crc32(raw) : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(e.dir ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    parts.push(local, name, body);
    const mode = e.dir ? 0o40755 : e.symlink ? 0o120777 : (e.mode || 0o100644);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE((3 << 8) | 20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(e.dir ? 0 : 8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE((mode << 16) >>> 0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += local.length + name.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

const FILES = {
  linux: [{ name: 'electron', data: '#!/bin/sh\necho hi\n', mode: 0o100755 }, { name: 'resources/', dir: true }, { name: 'resources/a.txt', data: 'a' }, { name: 'lib', symlink: 'resources' }],
  darwin: [{ name: 'Electron.app/', dir: true }, { name: 'Electron.app/Contents/MacOS/Electron', data: '#!/bin/sh\n', mode: 0o100755 }, { name: 'Electron.app/Contents/Frameworks/F', symlink: 'Versions/A' }, { name: 'Electron.app/Contents/Frameworks/Versions/A', dir: true }],
  win32: [{ name: 'electron.exe', data: 'MZ' }],
};

function server(zip, { redirect = true } = {}) {
  const hits = { zip: 0, other: 0 };
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/dl/')) { res.writeHead(302, { location: `/real${req.url.slice(3)}` }); res.end(); return; }
    if (req.url.startsWith('/real/')) { hits.zip++; setTimeout(() => { res.writeHead(200, { 'content-length': zip.length }); res.end(zip); }, 150); return; }
    hits.other++; res.writeHead(404); res.end();
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, hits, base: `http://127.0.0.1:${srv.address().port}/dl`, close: () => new Promise((r) => srv.close(r)) })));
}

function setup(platform, name) {
  const zip = makeZip(FILES[platform]);
  const key = `${platform}-x64`;
  const pins = { version: '9.9.9', sha256: { [key]: crypto.createHash('sha256').update(zip).digest('hex') } };
  const home = path.join(tmp, name);
  fs.mkdirSync(home, { recursive: true });
  const said = [];
  return { zip, pins, home, said, opts: { tool: 'justshots', product: 'Just Shots', pins, platform, arch: 'x64', env: {}, home, onFetch: (f) => said.push(f) } };
}

test('parseShasums reads the six desktop zips and refuses a list that lacks one', () => {
  const text = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64'].map((k, i) => `${String(i).repeat(64)} *electron-v1.2.3-${k}.zip`).join('\n') + `\n${'f'.repeat(64)} *electron-v1.2.3-mas-x64.zip\n`;
  const got = own.parseShasums(text, '1.2.3');
  assert.deepEqual(Object.keys(got).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  assert.equal(got['linux-x64'], '3'.repeat(64));
  assert.throws(() => own.parseShasums(text.replace(/^.*linux-x64.*\n/m, ''), '1.2.3'), /linux-x64/);
});

test('the cache folder is the per-user one on each system', () => {
  assert.equal(own.cacheDir({ tool: 'justshots', version: '1.0.0', platform: 'darwin', env: {}, home: '/h', path: path.posix }), '/h/Library/Caches/justshots/electron-1.0.0');
  assert.equal(own.cacheDir({ tool: 'justshots', version: '1.0.0', platform: 'linux', env: {}, home: '/h', path: path.posix }), '/h/.cache/justshots/electron-1.0.0');
  assert.equal(own.cacheDir({ tool: 'justshots', version: '1.0.0', platform: 'linux', env: { XDG_CACHE_HOME: '/x' }, home: '/h', path: path.posix }), '/x/justshots/electron-1.0.0');
  assert.equal(path.win32.normalize(own.cacheDir({ tool: 'justshots', version: '1.0.0', platform: 'win32', env: { LOCALAPPDATA: 'C:\\L' }, home: 'C:\\h', path: path.win32 })), 'C:\\L\\justshots\\electron-1.0.0');
});

test('the pinned version is the exact electron in package.json, with a checksum for every platform', () => {
  const pins = require('../src/electron-pins.json');
  const dev = require('../package.json').devDependencies.electron;
  assert.equal(dev, pins.version, 'package.json devDependencies.electron must be the pinned version, exactly');
  for (const k of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']) assert.match(pins.sha256[k], /^[0-9a-f]{64}$/, k);
});

test('first run downloads, checks, unpacks with links and program bits, tells onFetch once; the second run is silent and offline', async () => {
  const s = setup('linux', 'first');
  const fake = await server(s.zip);
  try {
    assert.equal(own.findCached(s.opts), null);
    const exe = await own.ensure({ ...s.opts, baseUrl: fake.base });
    assert.equal(fake.hits.zip, 1);
    assert.equal(s.said.length, 1);
    assert.equal(s.said[0].browser, 'chromium');
    assert.equal(typeof s.said[0].sizeMB, 'number');
    assert.equal(s.said[0].folder, own.cacheDir({ ...s.opts, version: '9.9.9' }));
    assert.ok(fs.existsSync(exe));
    if (process.platform !== 'win32') assert.ok(fs.statSync(exe).mode & 0o100, 'program bit kept'); // Windows has no program bit
    const root = own.cacheDir({ ...s.opts, version: '9.9.9' });
    assert.equal(fs.readlinkSync(path.join(root, 'lib')), 'resources');
    assert.ok(!fs.readdirSync(path.dirname(root)).some((f) => f.endsWith('.zip') || f.endsWith('.part')), 'the zip is not kept');
    assert.equal(own.findCached(s.opts), exe);
    await fake.close();
    const again = await own.ensure({ ...s.opts, baseUrl: 'http://127.0.0.1:1/none' });
    assert.equal(again, exe);
    assert.equal(s.said.length, 1, 'nothing said the second time');
  } finally { await fake.close().catch(() => {}); }
});

test('a Mac archive keeps its framework links and its program', async () => {
  const s = setup('darwin', 'mac');
  const fake = await server(s.zip);
  try {
    const exe = await own.ensure({ ...s.opts, baseUrl: fake.base });
    assert.ok(exe.endsWith(path.join('Electron.app', 'Contents', 'MacOS', 'Electron')));
    assert.ok(fs.lstatSync(path.join(path.dirname(path.dirname(exe)), 'Frameworks', 'F')).isSymbolicLink());
    if (process.platform !== 'win32') assert.ok(fs.statSync(exe).mode & 0o100); // Windows has no program bit
  } finally { await fake.close(); }
});

test('--quiet says nothing', async () => {
  const s = setup('win32', 'quiet');
  const fake = await server(s.zip);
  try {
    const exe = await own.ensure({ ...s.opts, onFetch: null, baseUrl: fake.base });
    assert.ok(exe.endsWith('electron.exe'));
  } finally { await fake.close(); }
});

test('a download that does not match its checksum is refused, deleted, and leaves nothing to trust', async () => {
  const s = setup('linux', 'bad');
  s.pins.sha256['linux-x64'] = '0'.repeat(64);
  const fake = await server(s.zip);
  try {
    await assert.rejects(own.ensure({ ...s.opts, baseUrl: fake.base }), (e) => e.code === 'no-electron' && e.reason === 'checksum' && /does not match/.test(e.message) && /JUSTSHOTS_ELECTRON/.test(e.message));
    const root = own.cacheDir({ ...s.opts, version: '9.9.9' });
    assert.ok(!fs.existsSync(root));
    assert.deepEqual(fs.readdirSync(path.dirname(root)).filter((f) => !f.endsWith('.lock')), []);
    assert.equal(own.findCached(s.opts), null);
  } finally { await fake.close(); }
});

test('no network gives the reason and what to do', async () => {
  const s = setup('linux', 'offline');
  await assert.rejects(own.ensure({ ...s.opts, baseUrl: 'http://127.0.0.1:1/dl' }), (e) => e.code === 'no-electron' && e.reason === 'download' && /connect/i.test(e.message) && /JUSTSHOTS_ELECTRON/.test(e.message));
});

test('a server error is a clear failure, not a half cache', async () => {
  const s = setup('linux', 'e404');
  const fake = await server(s.zip);
  try {
    await assert.rejects(own.ensure({ ...s.opts, baseUrl: fake.base.replace('/dl', '/nope') }), (e) => e.reason === 'download' && /404/.test(e.message));
    assert.equal(own.findCached(s.opts), null);
  } finally { await fake.close(); }
});

test('an interrupted unpack (no marker) is redone', async () => {
  const s = setup('linux', 'half');
  const root = own.cacheDir({ ...s.opts, version: '9.9.9' });
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'electron'), 'half');
  assert.equal(own.findCached(s.opts), null);
  const fake = await server(s.zip);
  try {
    const exe = await own.ensure({ ...s.opts, baseUrl: fake.base });
    assert.equal(fs.readFileSync(exe, 'utf8'), '#!/bin/sh\necho hi\n');
    assert.equal(fake.hits.zip, 1);
  } finally { await fake.close(); }
});

test('an archive that reaches outside its folder is refused', async () => {
  const zip = makeZip([{ name: 'electron', data: 'x', mode: 0o100755 }, { name: '../evil.txt', data: 'no' }]);
  const dest = path.join(tmp, 'slip', 'out');
  const file = path.join(tmp, 'slip.zip');
  fs.writeFileSync(file, zip);
  await assert.rejects(own.unzip(file, dest), /outside/);
  assert.ok(!fs.existsSync(path.join(tmp, 'slip', 'evil.txt')));
  const zip2 = makeZip([{ name: 'l', symlink: '../../etc' }]);
  fs.writeFileSync(file, zip2);
  await assert.rejects(own.unzip(file, path.join(tmp, 'slip2', 'out')), /outside/);
});

test('two runs at once download once', async () => {
  const s = setup('linux', 'race');
  const fake = await server(s.zip);
  try {
    const [a, b] = await Promise.all([own.ensure({ ...s.opts, baseUrl: fake.base }), own.ensure({ ...s.opts, onFetch: () => {}, baseUrl: fake.base })]);
    assert.equal(a, b);
    assert.equal(fake.hits.zip, 1);
  } finally { await fake.close(); }
});

test('a platform with no pinned checksum is refused at once', async () => {
  const s = setup('linux', 'unsup');
  await assert.rejects(own.ensure({ ...s.opts, arch: 'ia32' }), (e) => e.reason === 'unsupported' && /JUSTSHOTS_ELECTRON/.test(e.message));
});

test('the cache layout and the checked fetch are reusable for other browsers', async () => {
  const where = { tool: 'justshots', platform: 'linux', env: {}, home: '/h', path: path.posix };
  assert.equal(own.cacheRoot(where), '/h/.cache/justshots');
  assert.equal(own.entryDir({ ...where, name: 'firefox-1234' }), '/h/.cache/justshots/firefox-1234');
  const body = Buffer.from('some browser build');
  const fake = await server(body);
  try {
    const dest = path.join(tmp, 'reuse', 'f.zip');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const url = `${fake.base}/x`.replace('/dl/x', '/dl/v1/x');
    await own.fetchChecked({ url, sha256: crypto.createHash('sha256').update(body).digest('hex'), dest });
    assert.deepEqual(fs.readFileSync(dest), body);
    await assert.rejects(own.fetchChecked({ url, sha256: '1'.repeat(64), dest }), (e) => e.reason === 'checksum');
    assert.ok(!fs.existsSync(dest));
    const dir = path.join(tmp, 'reuse', 'entry');
    fs.mkdirSync(dir);
    assert.equal(own.isComplete(dir), false);
    own.markComplete(dir, { build: 1 });
    assert.equal(own.isComplete(dir), true);
    let inside = 0; let worst = 0;
    const lock = path.join(tmp, 'reuse', 'l.lock');
    await Promise.all([1, 2, 3].map(() => own.withLock(lock, 5000, async () => { inside++; worst = Math.max(worst, inside); await new Promise((r) => setTimeout(r, 60)); inside--; })));
    assert.equal(worst, 1);
  } finally { await fake.close(); }
});
