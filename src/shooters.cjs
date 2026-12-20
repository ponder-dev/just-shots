'use strict';

/*
 * PLACEHOLDER. This file belongs to the helper who writes the Firefox and
 * WebKit shooters, and replaces this one whole. It exists only so the engine
 * and the command line have something to call: chromium is the Electron
 * shooter as it has always been, and the other browsers say plainly that they
 * are not here yet.
 *
 * The shape the engine relies on: create(browser, { version, say, onFetch })
 * returns { shoot(job, { ctl }), draw(...) (chromium only), close() }.
 */

function create(browser, opts = {}) {
  if (browser === 'chromium') {
    const proc = require('./shooter-proc.cjs');
    if (!proc.findElectron()) {
      throw Object.assign(new Error('There is no browser to take pictures with here. Install the Just Shots app, or set JUSTSHOTS_ELECTRON to an Electron program.'), { code: 'no-electron' });
    }
    return proc.create({ version: opts.version });
  }
  throw Object.assign(new Error(`not-yet: ${browser} pictures are not available in this build.`), { code: 'no-browser' });
}

module.exports = { create };
