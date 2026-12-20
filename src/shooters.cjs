'use strict';

/*
 * One shooter per browser: create('chromium' | 'firefox' | 'webkit', opts) gives { shoot(job, { ctl }), draw(...),
 * close() }. Every shooter takes the same job and returns the same result, so the engine does not know which
 * browser it is asking.
 *
 *   chromium  the Electron shooter, run apart by shooter-proc.cjs, on an Electron that is got first if there is
 *             none (obtainElectron); or the one the caller hands in as opts.shooter (the window passes its own)
 *   firefox   shoot-playwright.cjs, on a Firefox that is fetched once, checked, and kept in the user's cache folder
 *   webkit    the same, on WebKit
 *
 * opts: { version, say, onFetch({ browser, sizeMB, folder }), shooter }. Every browser is only got and started at
 * its first shot; a run that does not use one loads none of it.
 */

const BROWSERS = ['chromium', 'firefox', 'webkit'];

// The Electron shooter, started at its first use, after the Electron it needs is there.
function lazyChromium({ version, onFetch }) {
  // A named Electron that is not there is told at once, before anything is made; only a missing one with no name is fetched, at the first shot.
  const proc0 = require('./shooter-proc.cjs');
  if (process.env.JUSTSHOTS_ELECTRON && !proc0.findElectron()) {
    throw Object.assign(new Error(`There is no browser to take pictures with here: JUSTSHOTS_ELECTRON is set to ${process.env.JUSTSHOTS_ELECTRON}, and there is nothing there. Point it at an Electron program, or unset it.`), { code: 'no-electron' });
  }
  let inner = null;
  let starting = null;
  let closed = false;
  const get = () => {
    if (closed) return Promise.reject(Object.assign(new Error('The browser is closed.'), { code: 'capture-failed' }));
    if (inner) return Promise.resolve(inner);
    if (!starting) {
      const proc = require('./shooter-proc.cjs');
      starting = proc.obtainElectron({ onFetch }).then(() => { inner = proc.create({ version }); return inner; }).finally(() => { starting = null; });
    }
    return starting;
  };
  return {
    shoot: async (job, o) => (await get()).shoot(job, o),
    draw: async (a) => (await get()).draw(a),
    close: async () => { closed = true; const s = inner || (starting ? await starting.catch(() => null) : null); inner = null; if (s) await s.close(); },
  };
}

function create(browser, opts = {}) {
  if (!BROWSERS.includes(browser)) throw Object.assign(new Error(`${browser} is not a browser Just Shots can use.`), { code: 'usage' });
  if (browser === 'chromium') return opts.shooter || lazyChromium(opts);
  return require('./shoot-playwright.cjs').create({ browser, version: opts.version, onFetch: opts.onFetch, pins: opts.pins, mirrors: opts.mirrors, tool: opts.tool });
}

module.exports = { create, BROWSERS };
