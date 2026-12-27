/* PonderDev kit 1.9.0, built from kit/src. Do not edit: run bin/kit-sync. */
'use strict';

/*
 * Writes src/electron-pins.json: the exact Electron version the command line fetches when none is installed,
 * and the SHA-256 of each platform's zip, copied from Electron's own SHASUMS256.txt for that release.
 *
 *   npm run pin-electron            the exact version in package.json devDependencies
 *   npm run pin-electron 43.9.0     a newer one (also set it in package.json devDependencies, exactly)
 *
 * The release workflow runs it and checks the file has not changed, so the pin can never drift from what the
 * app is built with.
 */

const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { parseShasums, BASE_URL } = require('../../src/kit/own-electron.cjs');

const root = path.join(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = process.argv[2] || pkg.devDependencies.electron;
if (!/^\d+\.\d+\.\d+$/.test(version)) { process.stderr.write(`Electron needs an exact version here, not "${version}". Set it exactly in package.json devDependencies, or give it as an argument.\n`); process.exit(2); }

function text(url, left = 6) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'user-agent': 'pin-electron' } }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && left > 0) { res.resume(); resolve(text(new URL(res.headers.location, url).toString(), left - 1)); return; }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`${url} answered ${res.statusCode}`)); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

(async () => {
  const source = `${BASE_URL}/v${version}/SHASUMS256.txt`;
  const sha256 = parseShasums(await text(source), version);
  fs.writeFileSync(path.join(root, 'src', 'electron-pins.json'), `${JSON.stringify({ version, source, sha256 }, null, 2)}\n`);
  process.stdout.write(`Pinned Electron ${version}.\n`);
})().catch((e) => { process.stderr.write(`${e.message}\n`); process.exit(1); });
