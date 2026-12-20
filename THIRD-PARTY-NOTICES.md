# Third party notices

This file records what Just Shots carries that somebody else wrote, under what
terms, and where to get the original source. The full licence texts are in the
`licenses/` folder and are also readable inside the app under **Licences and
credits** in the footer.

Just Shots itself is GPL-3.0-or-later. See `LICENSE`.

## The short version, which is genuinely short

**There are two third party components: Electron, and playwright-core.**

Just Shots vendors no binaries. Its one runtime dependency is playwright-core, a
Node library with no dependencies of its own. There is no image library, no
font and no model. By default the pictures are taken by the browser inside
Electron itself, so the app needs nothing installed beside it. Only if you ask
for Firefox or WebKit does it fetch them (see below). Installed from npm, the command line gets Electron once too, from Electron's own release page, checked against a pinned SHA-256 (`src/electron-pins.json`), into the user's cache folder. The one file that decodes or encodes pictures
without it is `src/png.cjs`, which is our own.

## The network

Just Shots loads the web addresses you give it, as an ordinary browser would,
and saves what it sees. No account, no analytics, no update check and no third
party service. A page on your computer is never sent anywhere.

## Electron, Chromium and Node.js

The application shell, and the only bundled third party component. Chromium
draws the window and the pages, and takes the pictures. Node handles the files.

- Project: <https://www.electronjs.org>, source at
  <https://github.com/electron/electron>
- **Licence: MIT.** Full text: `licenses/electron-mit.txt`
- Electron is a devDependency here, because no source file in this repo needs
  it at runtime to be loaded by node, but electron-builder packs the Electron
  runtime into the desktop app, so it is genuinely bundled and belongs in this
  list.
- Electron carries Chromium and Node.js, which are themselves hundreds of
  components under their own terms. Their combined licence text ships inside
  the packaged app as `LICENSES.chromium.html`, put there by Electron rather
  than by us, and it is far too large to reproduce here.
- The command line borrows an Electron to take pictures (the one in this
  folder's `node_modules`, or the one named by `JUSTSHOTS_ELECTRON`).

## playwright-core

Drives Firefox and WebKit when you ask for pictures in them. Only its code is
bundled, unmodified, and only for that.

- Project: <https://playwright.dev>, source at
  <https://github.com/microsoft/playwright>
- **Licence: Apache-2.0.** Full text and its notice: `licenses/playwright-apache-2.0.txt`
- The version is pinned exactly in `package.json` and `package-lock.json`.

## Firefox and WebKit, fetched on first use

These are not bundled and not in the download. When you first ask for pictures
in one, Just Shots fetches the build that playwright-core's version names from
Playwright's own download servers (about 80 to 130 MB), checks it against the
SHA-256 listed in `src/browser-pins.json`, refuses it if it differs, and keeps it
in your user cache folder. `scripts/pin-browsers.mjs` makes that list by
downloading each build once. Firefox is under the Mozilla Public License 2.0,
source at <https://firefox-source-docs.mozilla.org>; WebKit is under the
GNU LGPL 2 and the BSD licences, source at <https://webkit.org>. Playwright
builds them with small patches, published at
<https://github.com/microsoft/playwright/tree/main/browser_patches>.

## What is not here

No fonts are bundled: the interface uses the system UI font. No models, no
sounds, no icon sets, no analytics, no crash reporter, no update checker.

If any of that changes, this file changes with it in the same commit.

## Meeting the GPL terms

Just Shots is GPL-3.0-or-later and bundles one MIT and one Apache-2.0 component, which is a small
obligation. It is met like this:

0. **Compatibility.** MIT, and Apache-2.0 for GPL version 3, are compatible with the GPL in the direction that
   matters: their code can be combined into a GPL work.
1. **Notice.** This file, and the credits screen inside the app, name every
   bundled component, its licence and whether it was modified. Nothing was
   modified.
2. **Licence texts.** Shipped in full, in `licenses/`, in the packaged app, and
   readable from the footer without leaving the app. GPL v3, the Electron
   MIT text and the Apache-2.0 text are all present.
3. **Source.** Just Shots's own source is the repository this file is in:
   <https://github.com/ponder-dev/just-shots>. Electron's is linked above, and
   the build used is the published release, unmodified.
4. **Replacing it.** Electron is packed by electron-builder from the version
   pinned in `package.json` and `package-lock.json`. Change the pin, run the
   build, and the app is built on your Electron instead. Nothing is patched.
5. **Provenance.** `package-lock.json` is the record of where the two
   components came from. `scripts/pin-browsers.mjs` and `src/browser-pins.json`
   record where the browsers that are fetched later come from, and their hashes.

If you would rather have the source on a disk than a link, ask and it will be
sent.
