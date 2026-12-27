'use strict';

/*
 * The only file in this tool that loads a page (CONTRACT.md sections 1 to 3).
 * It runs inside Electron, in the window's own process or in the one the
 * command line starts (shoot-main.cjs), and gives the engine a shooter: take
 * a shot, draw an SVG, close.
 *
 * Each shot is a hidden window with a private in-memory session. The page runs
 * sandboxed with no node and no preload. What it may load is decided by
 * plan.requestVerdict for every request, so the rule is one pure function with
 * tests, and this file only asks it. Nothing is kept: no cookies, no cache, no
 * history, and no permission is ever granted.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dns = require('node:dns');
const { pathToFileURL } = require('node:url');

const plan = require('./plan.js');
const { readPngSize } = require('./png.cjs');
const pick = require('./pick.js');
const steps = require('./steps.cjs');

const SETTLE_QUIET_MS = 500;
// The longest a shot may take beyond the wait the person allowed: the whole-page walk, the capture.
const HARD_EXTRA_MS = 20000;
const LOAD_MS = 40000;
// What is kept of a page's own complaints: enough to see what is wrong, never a flood.
const MAX_ERRORS = 50;
const MAX_FAILED = 100;
const MESSAGE_CHARS = 300;

// What this file says goes through plan's words, so the window has it in its
// language (the command line's shooter runs apart and stays English).
const say = () => plan.words();

function fail(code, message, extra = {}) {
  return Object.assign(new Error(message), { code }, extra);
}

// Light or dark, as the page looks: the first solid background found under a few points on the screen
// (colour read through a canvas, so any colour syntax works); a page with none has its canvas, which
// follows color-scheme. null when it cannot tell.
const SHOWN_SCHEME = `(() => { try {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
  const w = window.innerWidth; const h = window.innerHeight; let dark = 0; let light = 0;
  for (const [fx, fy] of [[0.5, 0.5], [0.1, 0.5], [0.9, 0.9]]) {
    let found = null;
    for (const el of document.elementsFromPoint(Math.floor(w * fx), Math.floor(h * fy))) {
      const c = rgba(getComputedStyle(el).backgroundColor);
      if (c.a >= 0.9) { found = c; break; }
    }
    if (!found) {
      const cs = getComputedStyle(document.documentElement).colorScheme || '';
      const asked = window.matchMedia('(prefers-color-scheme: dark)').matches;
      found = /dark/.test(cs) && (asked || !/light/.test(cs)) ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
    }
    if ((0.2126 * found.r + 0.7152 * found.g + 0.0722 * found.b) / 255 < 0.45) dark++; else light++;
  }
  return dark > light ? 'dark' : 'light';
} catch (e) { return null; } })()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A hidden window is enough on the Mac and Linux. On Windows a window that was never shown gets no
// frames from the compositor: Page.captureScreenshot never answers for a desktop-sized shot, and the
// double requestAnimationFrame never fires for the rest. A window placed off every screen is judged
// hidden as well. So there the window is shown, without taking focus, on the screen but fully
// transparent and out of the taskbar: nobody sees it, and it paints.
//
// Linux, under a virtual display or a container, is the same: a window that was never shown gets no
// frames from the compositor, so Page.captureScreenshot never answers. Drawing it off screen is no way
// out either: there the screenshot command crashes the browser or hangs. So Linux shows the window too,
// inactive, fully transparent and out of the taskbar.
function shotWindowOptions(platform) {
  if (platform === 'win32' || platform === 'linux') return { window: { x: 0, y: 0, opacity: 0, skipTaskbar: true, focusable: false }, showTransparent: true };
  return { window: {}, showTransparent: false, offscreen: false };
}

// Whether the page now showing (an origin, "file:" for a local file) is the site the person named: the same
// origin, or the same host with or without a leading "www.", on the same port, upgraded from http to https.
// Never https down to http, and never another host. It is also written into the page's own script, so it
// stands alone.
function sameStateSite(here, named) {
  try {
    if (here === named) return here !== '';
    if (!here || !named || here === 'file:' || named === 'file:') return false;
    const a = new URL(named); const b = new URL(here);
    if (!/^https?:$/.test(a.protocol) || !/^https?:$/.test(b.protocol)) return false;
    if (a.port !== b.port) return false;
    if (a.protocol !== b.protocol && !(a.protocol === 'http:' && b.protocol === 'https:')) return false;
    return a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '');
  } catch (e) { return false; }
}

function create({ version = '0', electron = require('electron'), userAgent = null } = {}) {
  const { BrowserWindow, session } = electron;
  const resolved = new Map();
  let closed = false;
  const open = new Set();
  let counter = 0;

  async function hostIsPrivate(u) {
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (/^[\d.]+$/.test(host) || host.includes(':')) return plan.isPrivateAddress(host);
    if (!resolved.has(host)) {
      resolved.set(host, dns.promises.lookup(host, { all: true }).then(
        (found) => found.some((a) => plan.isPrivateAddress(a.address)),
        () => false, // it will fail properly when Chromium asks
      ));
    }
    return resolved.get(host);
  }

  function makeSession() {
    const ses = session.fromPartition(`justshots-${process.pid}-${Date.now()}-${++counter}`); // no "persist:", so memory only
    ses.setPermissionRequestHandler((wc, permission, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    if (ses.setDevicePermissionHandler) ses.setDevicePermissionHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());
    return ses;
  }

  async function shoot(job, { ctl = null } = {}) {
    if (closed) throw fail('capture-failed', say().t('The browser is closed.'));
    if (ctl && ctl.cancelled) throw fail('cancelled', say().t('Stopped.'), { cancelled: true });
    const { target, size, scheme } = job;
    const url = target.kind === 'file' ? pathToFileURL(target.file).href : target.url;
    const waitMs = Math.max(1000, job.waitMs || 15000);
    const started = Date.now();

    // What the page may load: decided from the address the person gave.
    let kind = plan.pageKind(url);
    let dir = null;
    if (kind === 'local-file') {
      try {
        dir = fs.realpathSync(job.root || path.dirname(target.file));
      } catch (e) { throw fail('load-failed', say().t('That file could not be found.')); }
    } else if (kind === 'public') {
      if (await hostIsPrivate(new URL(url))) kind = 'private'; // a name the person typed that points at their own machine
    }
    let pageHost = null;
    try { pageHost = new URL(url).hostname; } catch (e) { /* a local file has none */ }
    let ctx = { page: { kind, dir }, offline: !!job.offline, allowLocal: !!job.allowLocal, allow: Array.isArray(job.allow) ? job.allow : [], pageHost };
    // The login page is judged by its own address, as a page the person named; the rule goes back to the page's after.
    const pageCtx = ctx;
    let loginCtx = null;
    if (job.login) {
      let loginKind = plan.pageKind(job.login.url);
      if (loginKind === 'public' && await hostIsPrivate(new URL(job.login.url))) loginKind = 'private';
      loginCtx = { ...ctx, page: { kind: loginKind, dir: null }, pageHost: new URL(job.login.url).hostname };
    }

    const ses = makeSession();
    const requests = { total: 0, hosts: new Set(), blocked: [], failed: [] };
    const refused = new Set();   // request ids this tool cancelled itself: blocked, not failed
    const pageErrors = [];
    const addError = (message) => {
      const text = plan.shownText(String(message || '').trim().split('\n')[0]).slice(0, MESSAGE_CHARS);
      if (text && pageErrors.length < MAX_ERRORS && !pageErrors.some((e) => e.message === text)) pageErrors.push({ message: text });
    };
    const inflight = new Set();
    let lastActivity = Date.now();
    let mainStatus = null;
    let answered = false;   // the page's own address sent its first bytes
    let mainFailure = null;
    let mainBlocked = null;
    const sent = job.login ? steps.sentLog(job.login, sameStateSite) : null;

    ses.webRequest.onBeforeRequest(async (details, callback) => {
      if (sent) sent.started(details.id, details.method, details.url, (details.uploadData || []).map((d) => (d.bytes ? d.bytes.toString('utf8') : '')).join(''));
      let verdict;
      try {
        let uu = null;
        try { uu = new URL(details.url); } catch (e) { /* verdict says so */ }
        let priv = false;
        if (uu && /^(https?|wss?):$/.test(uu.protocol)) priv = await hostIsPrivate(uu);
        let asked = details.url;
        if (uu && uu.protocol === 'file:') {
          // Judged on where the file really is, so a link inside the folder that points outside it is outside.
          try { const local = plan.fileUrlToPath(details.url); if (local) asked = pathToFileURL(fs.realpathSync(local)).href; } catch (e) { /* a missing file fails by itself */ }
        }
        verdict = plan.requestVerdict(asked, ctx, priv, { mainFrame: details.resourceType === 'mainFrame' });
      } catch (e) {
        verdict = { allow: false, reason: say().t('could not be checked') };
      }
      if (!verdict.allow) {
        requests.blocked.push({ url: plan.shownText(details.url).slice(0, 300), reason: verdict.reason });
        refused.add(details.id);
        if (details.resourceType === 'mainFrame') mainBlocked = verdict.reason;
        callback({ cancel: true });
        return;
      }
      if (!/^(data|blob):/.test(details.url)) {
        requests.total++;
        try { const h = new URL(details.url).host; if (h) requests.hosts.add(h); } catch (e) { /* ignore */ }
        if (details.resourceType !== 'webSocket') { inflight.add(details.id); lastActivity = Date.now(); }
      }
      callback({});
    });
    const finishRequest = (details) => { inflight.delete(details.id); lastActivity = Date.now(); };
    // A request the page made that answered 400 or more, or never loaded. The page's own address is not
    // listed here: it fails the shot (http-status, load-failed) instead.
    const failures = failureLog(MAX_FAILED, refused);
    requests.failed = failures.list;
    ses.webRequest.onResponseStarted((details) => {
      if (sent) sent.answered(details.id, details.statusCode);
      if (details.resourceType === 'mainFrame') { answered = true; mainStatus = details.statusCode; }
      else failures.responseStarted(details);
    });
    ses.webRequest.onCompleted((details) => {
      if (details.resourceType === 'mainFrame') mainStatus = details.statusCode;
      else failures.completed(details);
      finishRequest(details);
    });
    ses.webRequest.onErrorOccurred((details) => {
      if (sent) sent.answered(details.id, details.statusCode);
      failures.errorOccurred(details);
      finishRequest(details);
    });

    const ua = userAgent || `${ses.getUserAgent().replace(/\s*Electron\/\S+/, '').replace(/\s*justshots\/\S+/i, '')} JustShots/${version}`;
    ses.setUserAgent(ua, 'en');

    const hiding = shotWindowOptions(process.platform);
    const win = new BrowserWindow({
      show: false, width: size.width, height: size.height, useContentSize: true, frame: false, backgroundColor: '#ffffff',
      paintWhenInitiallyHidden: true, ...hiding.window,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false, backgroundThrottling: false, spellcheck: false, webgl: true, offscreen: hiding.offscreen },
    });
    if (hiding.showTransparent) { win.setIgnoreMouseEvents(true); win.showInactive(); }
    open.add(win);
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.on('did-fail-load', (e, code, desc, validated, isMain) => { if (isMain && code !== -3) mainFailure = { code, desc }; });
    let loaded = false;
    wc.on('did-finish-load', () => { loaded = true; });

    let cancelHook = null;
    let hardTimer = null;
    const dead = new Promise((_, reject) => {
      if (ctl) { cancelHook = () => reject(fail('cancelled', say().t('Stopped.'), { cancelled: true })); ctl.on(cancelHook); }
      hardTimer = setTimeout(() => reject(fail('capture-failed', say().t('This page took too long to shoot.'))), waitMs + HARD_EXTRA_MS + steps.extraTime(job, waitMs));
    });
    dead.catch(() => {});
    const guard = (p) => Promise.race([p, dead]);

    const trace = (m) => { if (process.env.JUSTSHOTS_TRACE) process.stderr.write(`[trace ${Date.now() - started}] ${m}\n`); };
    const send = (method, params) => { trace(method); return wc.debugger.sendCommand(method, params); };
    try {
      await guard(wc.loadURL('about:blank'));
      loaded = false;
      wc.debugger.attach('1.3');
      // What the page says when it breaks: an uncaught error, or a line sent to console.error.
      wc.debugger.on('message', (e, method, params) => {
        try {
          if (method === 'Runtime.exceptionThrown') {
            const d = params.exceptionDetails || {};
            addError((d.exception && (d.exception.description || d.exception.value)) || d.text);
          } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
            addError((params.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || a.type))).join(' '));
          }
        } catch (err) { /* a message we cannot read is not worth a failed shot */ }
      });
      await guard(send('Runtime.enable'));
      await guard(send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: size.ratio, mobile: !!size.mobile, screenWidth: size.width, screenHeight: size.height }));
      await guard(send('Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }] }));
      // A window nobody sees sends no focus events. A page being typed into gets them, as it would from a
      // person, so one that moves the cursor, or unlocks a field when it is entered, does so here too.
      if (job.login || (job.steps && job.steps.length)) await guard(send('Emulation.setFocusEmulationEnabled', { enabled: true }));
      const touch = !!(size.mobile || job.touch);
      if (touch) await guard(send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }));

      // State the person supplied, set before the page's own scripts run. Values are never traced or reported.
      const storage = { ...((job.session && job.session.storage) || {}), ...(job.storage || {}) };
      const origins = (job.session && Array.isArray(job.session.origins)) ? job.session.origins : [];
      const stateAsked = !!(Object.keys(storage).length || origins.length);
      const sameStateOrigin = (u, o) => { try { const x = new URL(u); return sameStateSite(x.protocol === 'file:' ? 'file:' : x.origin, o); } catch (e) { return false; } };
      if (Object.keys(storage).length || origins.length) {
        // Only on the page's own site, the one the person named (a www. or an http to https redirect is still it): after a redirect elsewhere nothing is set.
        const source = `(() => { if (window.parent !== window) return; const here = location.protocol === 'file:' ? 'file:' : location.origin; const sameStateSite = ${sameStateSite.toString()}; if (!sameStateSite(here, ${JSON.stringify(job.stateOrigin || '')})) return; const put = (o) => { for (const k of Object.keys(o)) localStorage.setItem(k, o[k]); }; try { put(${JSON.stringify(storage)}); for (const o of ${JSON.stringify(origins)}) if (o.origin === location.origin) put(o.storage); } catch (e) { /* no storage here */ } })();`;
        await guard(send('Page.enable'));
        await guard(send('Page.addScriptToEvaluateOnNewDocument', { source }));
      }
      const cookies = (job.session && Array.isArray(job.session.cookies)) ? job.session.cookies : [];
      for (let i = 0; i < cookies.length; i++) {
        const c = cookies[i];
        const params = { name: c.name, value: c.value, path: c.path || '/' };
        if (c.domain) params.domain = c.domain; else params.url = url;
        if (c.secure !== undefined) params.secure = !!c.secure;
        if (c.httpOnly !== undefined) params.httpOnly = !!c.httpOnly;
        if (c.sameSite) params.sameSite = c.sameSite;
        if (c.expires > 0) params.expires = c.expires;
        let ok = false;
        try { ok = !!(await guard(send('Network.setCookie', params))).success; } catch (e) { ok = false; }
        if (!ok) throw fail('session-failed', say().t('Cookie {n} in the session file could not be set for that page.', { n: i + 1 }));
      }

      // Load, but not for ever: past the wait it takes what is there. Answers what it gave up on, if anything.
      const go = async (to) => {
        loaded = false; answered = false; mainStatus = null; mainFailure = null; mainBlocked = null;
        const nav = wc.loadURL(to).catch(() => {});
        const loadedBy = Date.now() + Math.min(LOAD_MS, waitMs);
        while (!loaded && !mainFailure && !mainBlocked && Date.now() < loadedBy) await guard(sleep(25));
        await Promise.race([nav, sleep(0)]);
        refusedOrFailed();
        // An address that never answered at all has nothing to shoot: say so at the wait the person
        // allowed, rather than sit on it. One that answered and never finished is shot as it is.
        if (!loaded && !answered) {
          try { wc.stop(); } catch (e) { /* closing */ }
          throw fail('load-failed', say().tn(Math.round(waitMs / 1000), 'Nothing came back from that address in {n} second.', 'Nothing came back from that address in {n} seconds.'));
        }
        let gave = null;
        if (!loaded) { gave = 'load'; try { wc.stop(); } catch (e) { /* closing */ } }
        answeredWell();
        return gave;
      };
      const refusedOrFailed = () => {
        if (mainBlocked) throw fail('blocked', say().t('That address was not loaded: {reason}.', { reason: mainBlocked }));
        if (mainFailure) throw fail('load-failed', plainLoadError(mainFailure));
      };
      const answeredWell = () => {
        if (mainStatus !== null && mainStatus >= 400) throw fail('http-status', say().t('The page answered {status}.', { status: mainStatus }), { status: mainStatus });
      };
      const driver = pageDriver({ send, guard, touch, quiet: () => !inflight.size && Date.now() - lastActivity >= SETTLE_QUIET_MS });

      // The wait is the page's own: time spent signing in (and, below, on the steps) is added on to it.
      let spent = 0;
      let unconfirmed = false;
      if (job.login) {
        const from = Date.now();
        ctx = loginCtx;
        unconfirmed = !await steps.signIn(driver, job.login, waitMs, { open: () => go(job.login.url), check: () => { refusedOrFailed(); answeredWell(); }, sameSite: sameStateSite, sent });
        ctx = pageCtx;
        spent = Date.now() - from;
        // What the login page complained of is not the page's, and could quote what was typed.
        pageErrors.length = 0;
        failures.list.length = 0;
      }

      let gaveUp = await go(url);
      if (job.svg) await guard(send('Runtime.evaluate', { expression: steps.FIT_SVG }));

      // Fonts, then quiet.
      let deadline = started + spent + waitMs;
      if (!gaveUp) {
        const left = Math.max(200, deadline - Date.now());
        const fonts = await guard(Promise.race([
          send('Runtime.evaluate', { expression: 'document.fonts ? document.fonts.ready.then(() => true) : true', awaitPromise: true, returnByValue: true }).then(() => true, () => true),
          sleep(left).then(() => false),
        ]));
        if (!fonts) gaveUp = 'fonts';
      }
      const waitQuiet = async () => {
        while (true) {
          if (!inflight.size && Date.now() - lastActivity >= SETTLE_QUIET_MS) return true;
          if (Date.now() >= deadline) return false;
          await guard(sleep(50));
        }
      };
      if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';

      // The page's own sign that it has drawn: an expression the person gave, true or the wait runs out.
      if (job.waitFor) {
        const probe = `(() => { try { return !!(${job.waitFor}); } catch (e) { return false; } })()`;
        let ready = false;
        while (true) {
          const r = await guard(send('Runtime.evaluate', { expression: probe, returnByValue: true }));
          if (r && r.result && r.result.value === true) { ready = true; break; }
          if (Date.now() >= deadline) break;
          await guard(sleep(100));
        }
        if (!ready) gaveUp = 'wait-for';
      }

      await steps.hide(driver, job.hide);
      if (job.steps && job.steps.length) {
        const from = Date.now();
        await steps.runSteps(driver, job.steps, waitMs);
        deadline += Date.now() - from;
        refusedOrFailed();
        answeredWell();
        await steps.hide(driver, job.hide); // a step may have led to another page
        // The page a step led to is waited for, and judged, as the first one was.
        if (!gaveUp) {
          const quiet = await waitQuiet();
          if ((await driver.evaluate('document.readyState').catch(() => null)) !== 'complete') gaveUp = 'load'; else if (!quiet) gaveUp = 'network';
        }
      }

      // The window asking a question of the page instead of taking its picture (pointing at a part of it, or
      // checking a typed selector): the answer, and nothing is shot. The question is built by pick.js and
      // carries the person's CSS only as a JSON value.
      if (job.inspect && job.inspect.kind !== 'preview') {
        const asked = await guard(send('Runtime.evaluate', { expression: pick.expressionFor(job.inspect), returnByValue: true }));
        return { inspect: (asked && asked.result && asked.result.value) || { none: true }, cssWidth: size.width, cssHeight: size.height };
      }

      // An element shot: bring the element into view and walk down it, so the pictures in it that load
      // only when they are seen (loading="lazy", or a script watching the scroll) are fetched, then
      // wait for them. Without this such a picture comes out blank.
      if (job.selector) {
        const where = await guard(send('Runtime.evaluate', {
          expression: `(() => { let el; try { el = document.querySelector(${JSON.stringify(job.selector)}); } catch (e) { return null; } if (!el) return null; try { el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' }); } catch (e) { el.scrollIntoView(); } const b = el.getBoundingClientRect(); return { height: b.height, view: window.innerHeight }; })()`,
          returnByValue: true,
        }));
        const at = where && where.result && where.result.value;
        if (at && at.height > 0) {
          await guard(sleep(60));
          const steps = Math.min(40, Math.ceil(at.height / Math.max(1, at.view)) - 1);
          for (let i = 0; i < steps; i++) {
            await guard(send('Runtime.evaluate', { expression: `window.scrollBy(0, ${Math.max(1, at.view)})` }));
            await guard(sleep(60));
          }
          if (steps > 0) { await guard(send('Runtime.evaluate', { expression: `(() => { let el; try { el = document.querySelector(${JSON.stringify(job.selector)}); } catch (e) { return; } if (el) el.scrollIntoView({ block: 'start', behavior: 'instant' }); })()` })); await guard(sleep(60)); }
          if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';
          // The pictures in the element: until each has loaded (or failed), up to the wait.
          const loadedAll = `(() => { let el; try { el = document.querySelector(${JSON.stringify(job.selector)}); } catch (e) { return true; } if (!el) return true; return Array.from(el.querySelectorAll('img')).every((i) => i.complete); })()`;
          while (Date.now() < deadline) {
            const r = await guard(send('Runtime.evaluate', { expression: loadedAll, returnByValue: true }));
            if (r && r.result && r.result.value === true) break;
            await guard(sleep(100));
          }
          await guard(send('Runtime.evaluate', { expression: 'window.scrollTo(0, 0)' }));
          if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';
        }
      }

      let metrics = await guard(send('Page.getLayoutMetrics'));
      const contentH = Math.ceil((metrics.cssContentSize || metrics.contentSize).height);
      if (job.full) {
        // Walk down the page once so lazy pictures start loading, then wait for them.
        const steps = Math.min(40, Math.ceil(contentH / size.height));
        for (let i = 1; i <= steps; i++) {
          await guard(send('Runtime.evaluate', { expression: `window.scrollTo(0, ${i * size.height})` }));
          await guard(sleep(60));
        }
        await guard(send('Runtime.evaluate', { expression: 'window.scrollTo(0, 0)' }));
        if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';
        metrics = await guard(send('Page.getLayoutMetrics'));
      }
      // A screen part way down: scroll to that share of how far the page can scroll, let what that shows load,
      // and shoot the screen there. A page that does not scroll stays at its top and says so.
      let scrolledTo = null;
      if (job.scroll > 0 && !job.full && !job.selector) {
        const at = await guard(send('Runtime.evaluate', {
          expression: `(() => { const el = document.scrollingElement || document.documentElement; const max = Math.max(0, el.scrollHeight - window.innerHeight); window.scrollTo(0, Math.round(max * ${JSON.stringify(Number(job.scroll))} / 100)); return { y: window.scrollY, max }; })()`,
          returnByValue: true,
        }));
        scrolledTo = (at && at.result && at.result.value) || { y: 0, max: 0 };
        await guard(sleep(60));
        if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';
      }
      if (job.delayMs) await guard(sleep(job.delayMs));
      if (job.delayMs && job.full) metrics = await guard(send('Page.getLayoutMetrics')); // the page may have grown meanwhile
      await guard(send('Runtime.evaluate', { expression: 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true }));

      // What is pictured is where the page ended up: an error answered there, or no page at all, fails it.
      answeredWell();
      if (wc.getURL() === 'about:blank') throw fail('load-failed', say().t('The page could not be loaded ({why}).', { why: say().t('there is no page to show, as with a download or an empty reply') }));

      let truncated = false;
      const params = { format: 'png', fromSurface: true };
      let cssHeight = size.height;
      let cssWidth = size.width;
      let crop = null;
      let markMissed = false;
      if (job.selector) {
        // The shot is the first match's box, wherever it is on the page.
        const found = await guard(send('Runtime.evaluate', {
          expression: `(() => { let el; try { el = document.querySelector(${JSON.stringify(job.selector)}); } catch (e) { return { bad: true }; } if (!el) return { none: true }; const b = el.getBoundingClientRect(); return { x: b.left + window.scrollX, y: b.top + window.scrollY, width: b.width, height: b.height }; })()`,
          returnByValue: true,
        }));
        const box = found && found.result && found.result.value;
        const shownSelector = plan.shownText(job.selector).slice(0, 200);
        if (!box || box.bad) throw fail('bad-selector', say().t('{selector} is not a CSS selector this page can use.', { selector: shownSelector }));
        if (box.none) throw fail('no-match', say().t('Nothing on this page matches {selector}.', { selector: shownSelector }));
        if (!(box.width >= 1 && box.height >= 1)) throw fail('no-match', say().t('{selector} matches something with no size, so there is nothing to shoot. It may be hidden.', { selector: shownSelector }));
        const x = Math.max(0, Math.floor(box.x)); const y = Math.max(0, Math.floor(box.y));
        const cap = Math.floor(plan.LIMITS.fullHeight / size.ratio);
        const w = Math.min(cap, Math.ceil(box.x + box.width) - x); const h = Math.min(cap, Math.ceil(box.y + box.height) - y);
        truncated = w < Math.ceil(box.x + box.width) - x || h < Math.ceil(box.y + box.height) - y;
        crop = { x, y, width: w, height: h };
        cssWidth = w; cssHeight = h;
        params.captureBeyondViewport = true;
        params.clip = { x, y, width: w, height: h, scale: 1 };
      }
      if (job.mark && job.mark.text) {
        // A short label drawn on the page itself, so it is in the picture at the picture's own scale.
        const origin = crop || { x: 0, y: scrolledTo ? scrolledTo.y : 0 };
        const drawn = await guard(send('Runtime.evaluate', {
          expression: `(() => { const text = ${JSON.stringify(String(job.mark.text))}; const at = ${JSON.stringify(job.mark.at || null)}; let x = ${origin.x} + 4; let y = ${origin.y} + 4; let missed = false; let rect = null;
            if (at) { let el = null; try { el = document.querySelector(at); } catch (e) { el = null; } if (el) { const b = el.getBoundingClientRect(); if (b.width >= 1 && b.height >= 1) { rect = { x: b.left + window.scrollX, y: b.top + window.scrollY, width: b.width, height: b.height }; x = rect.x; y = rect.y; } else missed = true; } else missed = true; }
            const root = document.createElement('div'); root.setAttribute('style', 'all:initial;position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none');
            if (rect) { const o = document.createElement('div'); o.setAttribute('style', 'all:initial;position:absolute;box-sizing:border-box;border:3px solid #d4002a;left:' + rect.x + 'px;top:' + rect.y + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px'); root.appendChild(o); }
            const label = document.createElement('div'); label.textContent = text;
            label.setAttribute('style', 'all:initial;position:absolute;left:' + x + 'px;top:' + y + 'px;background:#d4002a;color:#fff;font:700 14px/1.2 system-ui,sans-serif;padding:3px 8px;border-radius:3px;white-space:nowrap;max-width:90vw;overflow:hidden;text-overflow:ellipsis');
            root.appendChild(label); document.documentElement.appendChild(root); return { missed }; })()`,
          returnByValue: true,
        }));
        markMissed = !!(drawn && drawn.result && drawn.result.value && drawn.result.value.missed);
        await guard(send('Runtime.evaluate', { expression: 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true }));
      }
      if (!crop && job.full) {
        const natural = Math.ceil((metrics.cssContentSize || metrics.contentSize).height);
        const cap = Math.floor(plan.LIMITS.fullHeight / size.ratio);
        truncated = natural > cap;
        cssHeight = Math.max(size.height, Math.min(natural, cap));
        params.captureBeyondViewport = true;
        params.clip = { x: 0, y: 0, width: size.width, height: cssHeight, scale: 1 };
      }
      // What the page shows, for a page that keeps its own theme in storage: the name of the file
      // follows this, not the theme that was asked for.
      let shown = null;
      try {
        const seen = await guard(send('Runtime.evaluate', { expression: SHOWN_SCHEME, returnByValue: true }));
        const v = seen && seen.result && seen.result.value;
        if (v === 'dark' || v === 'light') shown = v;
      } catch (e) { if (e && e.code) throw e; }
      let topColor = null;
      if (job.phoneFrame) {
        const top = await guard(send('Runtime.evaluate', { expression: steps.TOP_COLOR, returnByValue: true }));
        topColor = (top && top.result && top.result.value) || null;
      }
      const shot = await guard(send('Page.captureScreenshot', params));
      const png = Buffer.from(shot.data, 'base64');
      const px = readPngSize(png);
      if (!px) throw fail('capture-failed', say().t('The picture could not be taken.'));
      return {
        shown, topColor, unconfirmed,
        png, pxWidth: px.width, pxHeight: px.height, cssWidth, cssHeight,
        status: mainStatus, finalUrl: plan.shownText(wc.getURL()), title: plan.shownText(wc.getTitle()),
        settled: { state: gaveUp ? 'gave-up' : 'settled', reason: gaveUp, waitedMs: Date.now() - started },
        requests: { total: requests.total, hosts: [...requests.hosts].sort(), blocked: requests.blocked, failed: requests.failed },
        pageErrors: pageErrors.slice(),
        crop, markMissed, scrolledTo,
        truncated,
        stateSkipped: stateAsked && !sameStateOrigin(wc.getURL(), job.stateOrigin),
      };
    } catch (err) {
      if (err && err.code) throw err;
      throw fail('capture-failed', say().t('The picture could not be taken ({why}).', { why: String(err && err.message).split('\n')[0] }));
    } finally {
      clearTimeout(hardTimer);
      if (ctl && cancelHook) ctl.off(cancelHook);
      try { if (wc.debugger.isAttached()) wc.debugger.detach(); } catch (e) { /* closing */ }
      open.delete(win);
      try { win.destroy(); } catch (e) { /* closed */ }
      try { await ses.clearStorageData(); await ses.clearCache(); } catch (e) { /* closed */ }
    }
  }

  async function draw({ svg, width, height, assets = {} }) {
    if (closed) throw fail('capture-failed', say().t('The browser is closed.'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-draw-'));
    const ses = makeSession();
    // Drawing is the tool's own: no network at all, a file only from the work folder or a named asset.
    const allowedFiles = new Set();
    let text = svg;
    // Longest names first, so asset:c1 is never taken out of asset:c10.
    for (const [key, value] of Object.entries(assets).sort((x, y) => y[0].length - x[0].length)) {
      let file = value;
      if (Buffer.isBuffer(value)) { file = path.join(work, key.replace(/[^\w.-]/g, '_')); fs.writeFileSync(file, value); }
      allowedFiles.add(fs.realpathSync(file));
      text = text.split(`asset:${key}`).join(pathToFileURL(file).href);
    }
    const svgFile = path.join(work, 'draw.svg');
    fs.writeFileSync(svgFile, text);
    allowedFiles.add(fs.realpathSync(svgFile));
    ses.webRequest.onBeforeRequest((details, callback) => {
      let ok = false;
      try {
        if (details.url.startsWith('data:')) ok = true;
        else if (details.url.startsWith('file:')) { const local = plan.fileUrlToPath(details.url); ok = !!local && allowedFiles.has(fs.realpathSync(local)); }
      } catch (e) { ok = false; }
      callback({ cancel: !ok });
    });
    const hiding = shotWindowOptions(process.platform);
    const win = new BrowserWindow({ show: false, width: 800, height: 600, useContentSize: true, frame: false, backgroundColor: '#ffffff', paintWhenInitiallyHidden: true, ...hiding.window,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, backgroundThrottling: false, offscreen: hiding.offscreen } });
    if (hiding.showTransparent) { win.setIgnoreMouseEvents(true); win.showInactive(); }
    open.add(win);
    const wc = win.webContents;
    try {
      await wc.loadURL('about:blank');
      wc.debugger.attach('1.3');
      await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await wc.loadFile(svgFile);
      await sleep(150);
      const shot = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
      return Buffer.from(shot.data, 'base64');
    } catch (err) {
      throw fail('capture-failed', say().t('The picture could not be drawn ({why}).', { why: String(err && err.message).split('\n')[0] }));
    } finally {
      try { if (wc.debugger.isAttached()) wc.debugger.detach(); } catch (e) { /* closing */ }
      open.delete(win);
      try { win.destroy(); } catch (e) { /* closed */ }
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  async function close() {
    closed = true;
    for (const w of [...open]) { try { w.destroy(); } catch (e) { /* closed */ } }
    open.clear();
  }

  return { shoot, draw, close };
}

// What steps.cjs needs of a page, through the debugger: real input, so the page sees a person's click and typing.
function pageDriver({ send, guard, touch, quiet }) {
  const evaluate = async (expression) => {
    const r = await guard(send('Runtime.evaluate', { expression, returnByValue: true }));
    if (r && r.exceptionDetails) throw new Error('the page did not answer');
    return r && r.result ? r.result.value : undefined;
  };
  const mouse = (type, x, y, more = {}) => guard(send('Input.dispatchMouseEvent', { type, x, y, ...more }));
  const click = async ({ x, y }) => {
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 });
  };
  return {
    evaluate,
    sleep: (ms) => guard(sleep(ms)),
    click,
    async tap(found) {
      if (!touch) return click(found);
      await guard(send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: found.x, y: found.y }] }));
      await guard(send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
    },
    insertText: (text) => guard(send('Input.insertText', { text })),
    async press(spec) {
      const k = plan.parseKey(spec);
      const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: k.modifiers };
      await guard(send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text } : {}) }));
      await guard(send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }));
    },
    moveAway: () => mouse('mouseMoved', -1, -1),
    // A new page is waited for up to the wait; a page that only never stops asking for things, not so long.
    async settle(ms) {
      await guard(sleep(150));
      const started = Date.now();
      while (Date.now() - started < ms) {
        let complete = false;
        try { complete = (await evaluate('document.readyState')) === 'complete'; } catch (e) { if (e && e.code) throw e; }
        if (complete && (quiet() || Date.now() - started > 5000)) return;
        await guard(sleep(50));
      }
    },
  };
}

// The files a page asked for that did not come: answered 400 or more, or never loaded. An answer is
// counted when it starts, because Chromium sometimes aborts a 404 stylesheet right after, and that
// abort arrives as an error instead of a completed request. `refused` holds the request ids this tool
// cancelled itself: blocked, not failed.
function failureLog(max, refused) {
  const list = [];
  const add = (entry) => {
    if (list.length >= max) return;
    if (list.some((f) => f.url === entry.url && f.status === entry.status && f.reason === entry.reason)) return;
    list.push(entry);
  };
  const shown = (details) => plan.shownText(details.url).slice(0, 300);
  const answeredBad = (details) => details.resourceType !== 'mainFrame' && details.statusCode >= 400 && !/^(data|blob):/.test(details.url);
  return {
    list,
    responseStarted(details) { if (answeredBad(details)) add({ url: shown(details), status: details.statusCode }); },
    completed(details) { if (answeredBad(details)) add({ url: shown(details), status: details.statusCode }); },
    errorOccurred(details) {
      const why = String(details.error || '').replace(/^net::/, '');
      if (details.resourceType === 'mainFrame' || refused.has(details.id) || /^(data|blob):/.test(details.url)) return;
      if (details.statusCode >= 400) return; // it answered; the answer is already counted
      // Cancelled by the page itself moving on or stopping: not a request that failed.
      if (why && why !== 'ERR_ABORTED' && why !== 'ERR_BLOCKED_BY_CLIENT') add({ url: shown(details), reason: why });
    },
  };
}

function plainLoadError({ code, desc }) {
  const d = String(desc || '');
  if (/NAME_NOT_RESOLVED/.test(d)) return say().t('That address could not be found. Check the spelling and your connection.');
  if (/CONNECTION_REFUSED/.test(d)) return say().t('Nothing answered at that address.');
  if (/CERT|SSL/.test(d)) return say().t('The secure connection could not be trusted (certificate problem).');
  if (/TIMED_OUT/.test(d)) return say().t('It took too long to answer.');
  if (/INTERNET_DISCONNECTED/.test(d)) return say().t('There is no internet connection.');
  if (/FILE_NOT_FOUND/.test(d)) return say().t('That file could not be found.');
  return say().t('The page could not be loaded ({why}).', { why: d || code });
}

module.exports = { create, failureLog, shotWindowOptions, sameStateSite, SHOWN_SCHEME };
