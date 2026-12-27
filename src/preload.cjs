'use strict';

/*
 * The five standard keys come first and are in every tool. Then Just Shots's own.
 *
 * This is the only surface the page gets. No node, no filesystem, no network.
 * openSite goes to one hardcoded address decided in main, openLicences opens a
 * local window, and resolve() hands what was typed to the engine, which fetches
 * only the page and what it loads itself (see the note on the channels).
 *
 * Keep this file free of require() calls for anything but 'electron'. A
 * sandboxed preload cannot require a local file, and when it tries it dies
 * silently: no error in the terminal, no bridge on the page, and a renderer
 * that looks like it simply stopped working. test/window.test.cjs catches it.
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Kept in step with MEDIA_SCHEME in main.cjs by hand rather than by import,
// because a preload is sandboxed and can only require Electron's own modules.
// It is one short string, and main refuses anything the person using the app
// did not pick, so a mismatch fails loudly instead of quietly widening.
const MEDIA_SCHEME = 'justshots-media';

// The tool's version, put on argv by main, for the start screen and the footer.
const version = (process.argv.find((a) => a.startsWith('--app-version=')) || '').slice('--app-version='.length);

contextBridge.exposeInMainWorld('justshots', {
  version,

  /* --- the standard five, in every tool -------------------------------- */

  openSite: () => ipcRenderer.invoke('open-site'),
  openLicences: () => ipcRenderer.invoke('open-licences'),
  revealFile: (file) => ipcRenderer.invoke('reveal', file),

  /* Dropped files never went through the picker, so main has not been told it
     may read them. Electron 32 removed File.path, so the old trick of reading
     it off the File object returns undefined rather than failing, and the drop
     quietly does nothing. webUtils.getPathForFile is the replacement, and the
     same call registers the path with main, which is why this is one function
     and not two: the page can only ever hand over a File it was actually
     given, never a path it made up. */
  admitDropped: async (files) => {
    const paths = [];
    // Array.from, not the list itself: see admitDropped in the renderer.
    for (const f of Array.from(files || [])) {
      try {
        const p = webUtils.getPathForFile(f);
        if (p) paths.push(p);
      } catch (err) {
        // Not a real dropped file. Nothing to admit, nothing to say.
      }
    }
    if (!paths.length) return [];
    return ipcRenderer.invoke('admit-dropped', paths);
  },

  // Your turn in a flow (the kit's, kit/turn.cjs): the flow this window was opened for, and the answer.
  turn: {
    current: () => ipcRenderer.invoke('kit:turn-current'),
    answer: (a) => ipcRenderer.invoke('kit:turn-answer', a),
    onTurn: (cb) => {
      const handler = (_e, info) => cb(info);
      ipcRenderer.on('kit:turn', handler);
      return () => ipcRenderer.removeListener('kit:turn', handler);
    },
  },

  // A URL for the page to put in a <video>, an <audio> or an <img>.
  // Synchronous because it is only string building: main decides whether it
  // will actually serve the file, and refuses anything that was not chosen.
  fileUrl: (file) => `${MEDIA_SCHEME}://file/?p=${encodeURIComponent(file)}`,

  /* --- Just Shots's own --------------------------------------------------

     resolve() takes lines the person typed (web addresses only: main refuses
     anything else) and paths that were picked or dropped (main checks each),
     and answers with names. shoot() takes only the choices (sizes, light and
     dark, whole page or first screen), never a page: what is shot is what
     main kept from resolve(). Nothing here opens a link. */

  pickPages: () => ipcRenderer.invoke('pick-pages'),
  resolve: (request) => ipcRenderer.invoke('resolve', request),
  forget: (slot) => ipcRenderer.invoke('forget', slot),
  // The typed boxes, held by main across a language switch.
  keepTyped: (typed) => ipcRenderer.invoke('keep-typed', typed),
  takeTyped: () => ipcRenderer.invoke('take-typed'),
  shoot: (request) => ipcRenderer.invoke('shoot', request),
  shootAgain: () => ipcRenderer.invoke('shoot-again'),
  cancel: () => ipcRenderer.invoke('cancel'),
  // A picture of the first page, and what is at a point or what a selector finds; never an address.
  inspectPage: (request) => ipcRenderer.invoke('inspect-page', request),

  // Returns its own unsubscribe, so a view that is built twice does not end up
  // with two listeners quietly doubling every update.
  onProgress: (callback) => {
    const handler = (_event, progress) => callback(progress);
    ipcRenderer.on('progress', handler);
    return () => ipcRenderer.removeListener('progress', handler);
  },

  // The first time a browser is needed it is fetched; this says which, and how far on, while it comes.
  onFetch: (callback) => {
    const handler = (_event, info) => callback(info);
    ipcRenderer.on('fetching', handler);
    return () => ipcRenderer.removeListener('fetching', handler);
  },

  /* The window's language (the kit's, kit/lang.cjs): telling main which one
     the page is in, so its pickers and messages follow, and opening the
     tool's own issue page for a wrong translation. Neither takes a URL: main
     builds the one address it opens. Picking a language reloads the window,
     which a page cannot do for itself where every navigation is refused, so
     main reloads the window that asked. */
  language: (code) => ipcRenderer.invoke('kit:language', code),
  translationMistake: (code) => ipcRenderer.invoke('kit:translation-mistake', code),
  reloadWindow: () => ipcRenderer.invoke('kit:reload'),

});
