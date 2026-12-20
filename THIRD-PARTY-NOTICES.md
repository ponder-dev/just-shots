# Third party notices

This file records what Just Shots carries that somebody else wrote, under what
terms, and where to get the original source. The full licence texts are in the
`licenses/` folder and are also readable inside the app under **Licences and
credits** in the footer.

Just Shots itself is GPL-3.0-or-later. See `LICENSE`.

## The short version, which is genuinely short

**There is one third party component: Electron.**

Just Shots vendors no binaries and has no runtime dependencies. Installed from npm, the command line gets Electron once, from Electron's own release page, checked against a pinned SHA-256 (`src/electron-pins.json`), into the user's cache folder. Nothing under
`node_modules` ships except what electron-builder packs to make the app. There
is no image library, no separate browser, no font, no model and no wasm module.

The pictures are taken by the browser inside Electron itself, so the app needs
nothing installed beside it. The one file that decodes or encodes pictures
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

## What is not here

No fonts are bundled: the interface uses the system UI font. No models, no
sounds, no icon sets, no analytics, no crash reporter, no update checker.

If any of that changes, this file changes with it in the same commit.

## Meeting the GPL terms

Just Shots is GPL-3.0-or-later and bundles one MIT component, which is a small
obligation. It is met like this:

0. **Compatibility.** MIT is compatible with the GPL in the direction that
   matters: MIT code can be combined into a GPL work.
1. **Notice.** This file, and the credits screen inside the app, name every
   bundled component, its licence and whether it was modified. Nothing was
   modified.
2. **Licence texts.** Shipped in full, in `licenses/`, in the packaged app, and
   readable from the footer without leaving the app. GPL v3 and the Electron
   MIT text are both present.
3. **Source.** Just Shots's own source is the repository this file is in:
   <https://github.com/ponder-dev/just-shots>. Electron's is linked above, and
   the build used is the published release, unmodified.
4. **Replacing it.** Electron is packed by electron-builder from the version
   pinned in `package.json` and `package-lock.json`. Change the pin, run the
   build, and the app is built on your Electron instead. Nothing is patched.
5. **Provenance.** There is no fetch script here, because there is nothing to
   fetch. `package-lock.json` is the whole record of where the one component
   came from.

If you would rather have the source on a disk than a link, ask and it will be
sent.
