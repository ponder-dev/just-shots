#!/usr/bin/env node
/*
 * Writes src/browser-pins.json: for the Firefox and WebKit builds that the pinned playwright-core names
 * (its browsers.json), the download path, size and SHA-256 of each platform's build. Each build is
 * downloaded once, here, and hashed as it streams; nothing is kept. The tool then refuses any build at run
 * time whose hash is not the one written here.
 *
 *   node scripts/pin-browsers.mjs            all platforms (about 2 GB of traffic, once)
 *   node scripts/pin-browsers.mjs --check    only check that the file matches the installed playwright-core
 *
 * When playwright-core is updated, run this again and check the new file in. The table of download paths below
 * is Playwright's own (its registry); this script refuses to run if the installed copy no longer holds each
 * path it lists, so a change on their side shows up here and not on a person's machine.
 */
import fs from 'node:fs';
import https from 'node:https';
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const require = createRequire(import.meta.url);
const pwDir = path.dirname(require.resolve('playwright-core/package.json'));
const pwPackage = JSON.parse(fs.readFileSync(path.join(pwDir, 'package.json'), 'utf8'));
const browsersJson = JSON.parse(fs.readFileSync(path.join(pwDir, 'browsers.json'), 'utf8'));
const bundle = fs.readFileSync(path.join(pwDir, 'lib', 'coreBundle.js'), 'utf8');
const out = path.join(root, 'src', 'browser-pins.json');

const MIRRORS = ['https://cdn.playwright.dev/dbazure/download/playwright', 'https://playwright.download.prss.microsoft.com/dbazure/download/playwright', 'https://cdn.playwright.dev'];
const ARCH = [['', 'x64'], ['-arm64', 'arm64']];

// Playwright's host platform name -> the path of the build, per browser. A name is the platform Playwright would
// call the machine; src/playwright-browsers.cjs works out the same name for the machine it runs on.
function table() {
  const t = { firefox: {}, webkit: {} };
  for (const [suffix] of ARCH) {
    t.firefox[`mac14${suffix}`] = t.firefox[`mac15${suffix}`] = t.firefox[`mac26${suffix}`] = `builds/firefox/%s/firefox-mac${suffix}.zip`;
    for (const v of ['14', '15', '26']) t.webkit[`mac${v}${suffix}`] = `builds/webkit/%s/webkit-mac-${v}${suffix}.zip`;
  }
  for (const [suffix, arch] of ARCH) {
    for (const v of ['22.04', '24.04']) {
      t.firefox[`ubuntu${v}-${arch}`] = `builds/firefox/%s/firefox-ubuntu-${v}${suffix}.zip`;
      t.webkit[`ubuntu${v}-${arch}`] = `builds/webkit/%s/webkit-ubuntu-${v}${suffix}.zip`;
    }
    t.firefox[`ubuntu26.04-${arch}`] = `builds/firefox/%s/firefox-ubuntu-24.04${suffix}.zip`;
    t.webkit[`ubuntu26.04-${arch}`] = `builds/webkit/%s/webkit-ubuntu-26.04${suffix}.zip`;
    for (const v of ['12', '13']) {
      t.firefox[`debian${v}-${arch}`] = `builds/firefox/%s/firefox-debian-${v}${suffix}.zip`;
      t.webkit[`debian${v}-${arch}`] = `builds/webkit/%s/webkit-debian-${v}${suffix}.zip`;
    }
  }
  t.firefox.win64 = 'builds/firefox/%s/firefox-win64.zip';
  t.webkit.win64 = 'builds/webkit/%s/webkit-win64.zip';
  return t;
}

function revisionFor(entry, platform) {
  return (entry.revisionOverrides && entry.revisionOverrides[platform]) || entry.revision;
}

function wanted() {
  const t = table();
  const list = [];
  for (const name of ['firefox', 'webkit']) {
    const entry = browsersJson.browsers.find((b) => b.name === name);
    for (const [platform, tpl] of Object.entries(t[name])) {
      if (!bundle.includes(`"${tpl}"`)) throw new Error(`playwright-core ${pwPackage.version} no longer lists ${tpl}; update the table in this script.`);
      const revision = revisionFor(entry, platform);
      list.push({ browser: name, platform, revision, version: entry.browserVersion, pathName: tpl.replace('%s', revision) });
    }
  }
  return list;
}

function hashOf(url, tries = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': 'justshots-pin' } }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) { res.resume(); resolve(hashOf(new URL(res.headers.location, url).toString(), tries)); return; }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`${url}: ${res.statusCode}`)); return; }
      const h = crypto.createHash('sha256'); let size = 0;
      res.on('data', (d) => { h.update(d); size += d.length; });
      res.on('end', () => resolve({ sha256: h.digest('hex'), size }));
      res.on('error', reject);
      res.setTimeout(60000, () => res.destroy(new Error('stalled')));
    });
    req.on('error', reject);
  }).catch((e) => (tries > 1 ? hashOf(url, tries - 1) : Promise.reject(e)));
}

async function pin(item) {
  let last;
  for (const mirror of MIRRORS) {
    try { return await hashOf(`${mirror}/${item.pathName}`); } catch (e) { last = e; }
  }
  throw last;
}

const list = wanted();
if (process.argv.includes('--check')) {
  const have = JSON.parse(fs.readFileSync(out, 'utf8'));
  let bad = 0;
  if (have.playwright !== pwPackage.version) { console.error(`pins are for playwright-core ${have.playwright}, installed is ${pwPackage.version}`); bad++; }
  for (const it of list) {
    const e = have[it.browser] && have[it.browser].builds[it.platform];
    if (!e || e.path !== it.pathName || !/^[0-9a-f]{64}$/.test(e.sha256)) { console.error(`missing or stale: ${it.browser} ${it.platform}`); bad++; }
  }
  process.exit(bad ? 1 : 0);
}

const unique = new Map();
for (const it of list) if (!unique.has(it.pathName)) unique.set(it.pathName, null);
const todo = [...unique.keys()];
const done = new Map();
let at = 0;
async function worker() {
  while (at < todo.length) {
    const p = todo[at++];
    const r = await pin({ pathName: p });
    done.set(p, r);
    console.error(`${done.size}/${todo.length} ${p} ${(r.size / 1048576).toFixed(1)} MB`);
  }
}
await Promise.all([worker(), worker(), worker()]);

const result = { playwright: pwPackage.version, mirrors: MIRRORS };
for (const name of ['firefox', 'webkit']) {
  const entry = browsersJson.browsers.find((b) => b.name === name);
  result[name] = { version: entry.browserVersion, builds: {} };
  for (const it of list.filter((x) => x.browser === name)) {
    const r = done.get(it.pathName);
    result[name].builds[it.platform] = { revision: it.revision, path: it.pathName, sha256: r.sha256, size: r.size };
  }
}
fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.error(`wrote ${path.relative(root, out)}`);
