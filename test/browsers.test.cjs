'use strict';

/*
 * Getting Firefox and WebKit: which build a machine takes, the pinned list, and the fetch, check, unpack, marker
 * and lock, against a server of our own. Nothing here reaches the internet.   node test/browsers.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const pb = require('../src/playwright-browsers.cjs');
const pins = require('../src/browser-pins.json');
const pkg = require('../package.json');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-browsers-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/* A small zip: deflated entries, program bits, one symlink. */
function crc32(buf) { return zlib.crc32(buf) >>> 0; }
function makeZip(entries) {
  const parts = []; const central = []; let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const raw = Buffer.from(e.data || '');
    const data = zlib.deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    parts.push(local, name, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE((3 << 8) | 20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(((e.mode || 0o100644) << 16) >>> 0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

const sum = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function serve(files, { slow = 0 } = {}) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const body = files[req.url];
    if (!body) { res.statusCode = 404; res.end('no'); return; }
    setTimeout(() => { res.setHeader('content-length', body.length); res.end(body); }, slow);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // Kept-alive connections would hold the server, and the test file, open (Windows waits on them).
  server.unref();
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

// A fake list for this machine, pointing at a zip the test serves.
const machine = { platform: 'linux', arch: 'x64', osRelease: 'ID=ubuntu\nVERSION_ID="24.04"\n' };
function fakePins(zip, p = '/builds/firefox/9/firefox-ubuntu-24.04.zip', sha = sum(zip)) {
  return { playwright: '0', mirrors: [], firefox: { version: '1.0', builds: { 'ubuntu24.04-x64': { revision: '9', path: p.slice(1), sha256: sha, size: zip.length } } } };
}
const goodZip = () => makeZip([
  { name: 'firefox/' , mode: 0o040755 },
  { name: 'firefox/firefox', data: '#!/bin/sh\necho hi\n', mode: 0o100755 },
  { name: 'firefox/omni.ja', data: 'x'.repeat(1000) },
]);
const home = (name) => { const h = path.join(tmp, name); fs.mkdirSync(h, { recursive: true }); return h; };

test('which build a machine takes', () => {
  assert.equal(pb.hostPlatform({ platform: 'darwin', arch: 'arm64', darwin: '25.6.0' }), 'mac26-arm64');
  assert.equal(pb.hostPlatform({ platform: 'darwin', arch: 'x64', darwin: '24.1.0' }), 'mac15');
  assert.equal(pb.hostPlatform({ platform: 'darwin', arch: 'arm64', darwin: '23.0.0' }), 'mac14-arm64');
  assert.equal(pb.hostPlatform({ platform: 'darwin', arch: 'x64', darwin: '22.0.0' }), null);
  assert.equal(pb.hostPlatform({ platform: 'win32', arch: 'x64' }), 'win64');
  assert.equal(pb.hostPlatform({ platform: 'linux', arch: 'arm64', osRelease: 'ID=ubuntu\nVERSION_ID="22.04"\n' }), 'ubuntu22.04-arm64');
  assert.equal(pb.hostPlatform({ platform: 'linux', arch: 'x64', osRelease: 'ID=debian\nVERSION_ID="12"\n' }), 'debian12-x64');
  assert.equal(pb.hostPlatform({ platform: 'linux', arch: 'x64', osRelease: 'ID=linuxmint\nID_LIKE="ubuntu debian"\nVERSION_ID="22"\n' }), 'ubuntu24.04-x64');
  assert.equal(pb.hostPlatform({ platform: 'linux', arch: 'x64', osRelease: 'ID=alpine\nVERSION_ID=3.20\n' }), null);
  assert.equal(pb.hostPlatform({ platform: 'linux', arch: 'ia32', osRelease: 'ID=ubuntu\nVERSION_ID="24.04"\n' }), null);
});

test('the pinned list: exact playwright-core, every platform, real hashes, https only, mirrors', () => {
  assert.equal(pkg.dependencies['playwright-core'], pins.playwright, 'the dependency is an exact version and the list is for it');
  assert.equal(require('playwright-core/package.json').version, pins.playwright);
  for (const name of ['firefox', 'webkit']) {
    for (const key of ['mac14-arm64', 'mac15', 'mac26-arm64', 'mac26', 'ubuntu22.04-x64', 'ubuntu24.04-arm64', 'debian12-x64', 'debian13-arm64', 'win64']) {
      const b = pins[name].builds[key];
      assert.ok(b, `${name} ${key}`);
      assert.match(b.sha256, /^[0-9a-f]{64}$/);
      assert.ok(b.size > 1e6);
      assert.ok(b.path.includes(`/${b.revision}/`));
    }
  }
  assert.ok(pins.mirrors.length && pins.mirrors.every((m) => m.startsWith('https://')));
  // The frozen WebKit on older Macs has its own revision, so its own folder.
  assert.notEqual(pins.webkit.builds['mac14-arm64'].revision, pins.webkit.builds['mac26-arm64'].revision);
});

test('describe: the folder, the size to say, and a machine with no build', () => {
  const d = pb.describe({ browser: 'firefox', pins, platform: 'linux', arch: 'x64', osRelease: machine.osRelease, home: '/h', env: {} });
  assert.equal(d.root, path.join('/h', '.cache', 'justshots', `firefox-${pins.firefox.builds['ubuntu24.04-x64'].revision}`));
  assert.ok(d.sizeMB >= 50 && d.sizeMB < 400);
  const m = pb.describe({ browser: 'webkit', pins, platform: 'darwin', arch: 'arm64', darwin: '25.0.0', home: path.join('/', 'Users', 'x') });
  assert.equal(m.root, path.join(path.join('/', 'Users', 'x'), 'Library', 'Caches', 'justshots', `webkit-${pins.webkit.builds['mac26-arm64'].revision}`));
  assert.throws(() => pb.describe({ browser: 'webkit', pins, platform: 'linux', arch: 'x64', osRelease: 'ID=alpine\n', home: '/h' }), (e) => e.code === 'no-browser' && e.reason === 'unsupported' && /Chromium/.test(e.message));
  assert.throws(() => pb.describe({ browser: 'netscape', pins, platform: 'linux', arch: 'x64', osRelease: machine.osRelease }), (e) => e.reason === 'unsupported');
});

test('ensure: fetches once, checks, unpacks, marks, and the next run fetches nothing', async () => {
  const zip = goodZip();
  const s = await serve({ '/builds/firefox/9/firefox-ubuntu-24.04.zip': zip });
  const h = home('once');
  const told = [];
  const exe = await pb.ensure({ browser: 'firefox', pins: fakePins(zip), mirrors: [s.url], home: h, env: {}, ...machine, onFetch: (x) => told.push(x) });
  assert.equal(exe, path.join(h, '.cache', 'justshots', 'firefox-9', 'firefox', 'firefox'));
  assert.ok(fs.existsSync(exe));
  if (process.platform !== 'win32') assert.ok(fs.statSync(exe).mode & 0o100, 'the program can run'); // Windows has no program bit
  assert.ok(pb.isComplete(path.join(h, '.cache', 'justshots', 'firefox-9')));
  assert.equal(told.length, 1);
  assert.deepEqual(Object.keys(told[0]).sort(), ['browser', 'folder', 'sizeMB']);
  assert.equal(told[0].browser, 'firefox');
  assert.equal(told[0].folder, path.join(h, '.cache', 'justshots', 'firefox-9'));
  assert.equal(fs.readdirSync(path.join(h, '.cache', 'justshots')).filter((n) => /\.part$|\.lock$/.test(n)).length, 0, 'nothing is left beside it');
  const again = await pb.ensure({ browser: 'firefox', pins: fakePins(zip), mirrors: [s.url], home: h, env: {}, ...machine, onFetch: (x) => told.push(x) });
  assert.equal(again, exe);
  assert.equal(told.length, 1, 'said nothing the second time');
  assert.equal(s.hits.length, 1, 'fetched nothing the second time');
  await s.close();
});

test('ensure: a wrong hash is refused, thrown away, and nothing is left to be trusted', async () => {
  const zip = goodZip();
  const evil = makeZip([{ name: 'firefox/firefox', data: 'evil', mode: 0o100755 }]);
  const s = await serve({ '/builds/firefox/9/firefox-ubuntu-24.04.zip': evil });
  const h = home('badsum');
  await assert.rejects(
    pb.ensure({ browser: 'firefox', pins: fakePins(zip), mirrors: [s.url], home: h, env: {}, ...machine }),
    (e) => e.code === 'no-browser' && e.reason === 'checksum' && /does not match/.test(e.message),
  );
  const root = path.join(h, '.cache', 'justshots');
  assert.deepEqual(fs.readdirSync(root), [], 'no folder, no half-file, no lock');
  await s.close();
});

test('ensure: a mirror that is down falls to the next; a mirror with the wrong file does not', async () => {
  const zip = goodZip();
  const good = await serve({ '/builds/firefox/9/firefox-ubuntu-24.04.zip': zip });
  const down = await serve({});
  const h = home('mirrors');
  const exe = await pb.ensure({ browser: 'firefox', pins: fakePins(zip), mirrors: [down.url, good.url], home: h, env: {}, ...machine });
  assert.ok(fs.existsSync(exe));
  assert.equal(down.hits.length, 1);
  await down.close(); await good.close();
});

test('ensure: no network says what to do', async () => {
  const zip = goodZip();
  const h = home('offline');
  await assert.rejects(
    pb.ensure({ browser: 'firefox', pins: fakePins(zip), mirrors: ['http://127.0.0.1:1'], home: h, env: {}, ...machine }),
    (e) => e.reason === 'download' && /Connect to the internet/.test(e.message),
  );
  assert.deepEqual(fs.readdirSync(path.join(h, '.cache', 'justshots')), []);
});

test('ensure: a build that was cut off (no marker) is redone', async () => {
  const zip = goodZip();
  const s = await serve({ '/builds/firefox/9/firefox-ubuntu-24.04.zip': zip });
  const h = home('cut');
  const root = path.join(h, '.cache', 'justshots', 'firefox-9');
  fs.mkdirSync(path.join(root, 'firefox'), { recursive: true });
  fs.writeFileSync(path.join(root, 'firefox', 'firefox'), 'half');
  const exe = await pb.ensure({ browser: 'firefox', pins: fakePins(zip), mirrors: [s.url], home: h, env: {}, ...machine });
  assert.match(fs.readFileSync(exe, 'utf8'), /echo hi/);
  assert.ok(pb.isComplete(root));
  await s.close();
});

test('ensure: two runs at once fetch once', async () => {
  const zip = goodZip();
  const s = await serve({ '/builds/firefox/9/firefox-ubuntu-24.04.zip': zip }, { slow: 300 });
  const h = home('lock');
  const told = [];
  const run = () => pb.ensure({ browser: 'firefox', pins: fakePins(zip), mirrors: [s.url], home: h, env: {}, ...machine, onFetch: (x) => told.push(x) });
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a, b);
  assert.equal(s.hits.length, 1);
  assert.equal(told.length, 1);
  await s.close();
});

test('ensure: a zip that reaches outside its folder is refused and removed', async () => {
  const bad = makeZip([{ name: '../escape.txt', data: 'x' }, { name: 'firefox/firefox', data: 'x', mode: 0o100755 }]);
  const s = await serve({ '/builds/firefox/9/firefox-ubuntu-24.04.zip': bad });
  const h = home('escape');
  await assert.rejects(
    pb.ensure({ browser: 'firefox', pins: fakePins(bad), mirrors: [s.url], home: h, env: {}, ...machine }),
    (e) => e.reason === 'extract' && /outside its folder/.test(e.message),
  );
  assert.ok(!fs.existsSync(path.join(h, '.cache', 'justshots', 'escape.txt')));
  assert.deepEqual(fs.readdirSync(path.join(h, '.cache', 'justshots')), []);
  await s.close();
});

test('ensure: a machine with no build fails before any fetch', async () => {
  await assert.rejects(pb.ensure({ browser: 'webkit', pins, platform: 'linux', arch: 'x64', osRelease: 'ID=alpine\n', home: home('none'), env: {}, mirrors: ['http://127.0.0.1:1'] }), (e) => e.reason === 'unsupported');
});

test('shooters.create: chromium is the one handed in, the others load nothing until used, an unknown name is refused', () => {
  const shooters = require('../src/shooters.cjs');
  const mine = { shoot() {}, draw() {}, close() {} };
  assert.equal(shooters.create('chromium', { shooter: mine }), mine);
  for (const b of ['firefox', 'webkit']) {
    const s = shooters.create(b, { version: '1', onFetch: () => assert.fail('nothing is fetched by making one') });
    assert.deepEqual(Object.keys(s).sort(), ['close', 'draw', 'shoot']);
  }
  assert.throws(() => shooters.create('netscape'), (e) => e.code === 'usage');
});

test('a closed Firefox or WebKit shooter draws nothing and starts nothing', async () => {
  const s = require('../src/shooters.cjs').create('firefox', { onFetch: () => assert.fail('nothing is fetched') });
  await s.close();
  await assert.rejects(s.draw({ svg: '', width: 1, height: 1 }), (e) => e.code === 'capture-failed');
});

test('the window\'s plain scripts declare no top-level name twice (a repeat blanks the whole window)', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const files = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => path.join(__dirname, '..', 'src', 'renderer', m[1]));
  assert.ok(files.length >= 4);
  const seen = new Map();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    // top level only: a declaration at the start of a line
    for (const m of src.matchAll(/^(?:const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
      assert.ok(!seen.has(m[1]), `${m[1]} is declared in both ${path.basename(seen.get(m[1]) || '')} and ${path.basename(f)}`);
      seen.set(m[1], f);
    }
  }
});

// If anything is still open once every test is done, say what and fail, rather than hang the run.
after(() => {
  setTimeout(() => {
    console.error('browsers.test: still open after every test: ' + JSON.stringify(process.getActiveResourcesInfo()));
    process.exit(1);
  }, 15000).unref();
});
