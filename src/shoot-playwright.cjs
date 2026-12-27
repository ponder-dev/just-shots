'use strict';

/*
 * The shooter for Firefox and WebKit: the same job in, the same result out as shoot-electron.cjs, driven from
 * plain Node through playwright-core. Only the build of the browser is Playwright's (fetched and checked by
 * playwright-browsers.cjs); nothing here installs anything, and the browser is launched by its path.
 *
 * One browser process serves every shot of a run; each shot has a context of its own, in memory, with no
 * permission granted, and it is closed when the shot is done. What a page may load is decided by
 * plan.requestVerdict for every request, the same one pure function the Electron shooter asks.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dns = require('node:dns');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const plan = require('./plan.js');
const pick = require('./pick.js');
const steps = require('./steps.cjs');
const { readPngSize } = require('./png.cjs');
const browsers = require('./playwright-browsers.cjs');
const { SHOWN_SCHEME, sameStateSite } = require('./shoot-electron.cjs');

const SETTLE_QUIET_MS = 500;
const HARD_EXTRA_MS = 20000;
const LOAD_MS = 40000;
const MAX_ERRORS = 50;
const MAX_FAILED = 100;
const MESSAGE_CHARS = 300;

const say = () => plan.words();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fail(code, message, extra = {}) { return Object.assign(new Error(message), { code }, extra); }

const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', xhtml: 'application/xhtml+xml', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', txt: 'text/plain; charset=utf-8', xml: 'application/xml', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', wasm: 'application/wasm', map: 'application/json',
};

/*
 * A local file is shown from a small server of this shot's own, on 127.0.0.1 and nowhere else, which gives out the
 * files under the page's folder and nothing outside it (a link out of the folder, by name or by symlink, is a 404).
 * Firefox and WebKit do not hand file: requests to the rule that decides what loads, and a server they can see does.
 * The rule is still asked in terms of the file (see fileFor), so it is the same rule.
 */
function serveFolder(dir) {
  const root = fs.realpathSync(dir);
  let origin = null;
  const server = http.createServer((req, res) => {
    const refuse = (code) => { res.writeHead(code, { 'content-type': 'text/plain' }); res.end(code === 404 ? 'not found' : 'refused'); };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { refuse(405); return; }
      if (req.headers.host !== new URL(origin).host) { refuse(403); return; }
      const rel = decodeURIComponent(new URL(req.url, origin).pathname);
      const file = fs.realpathSync(path.join(root, rel));
      if (!plan.insideFolder(file, root)) { refuse(404); return; }
      const st = fs.statSync(file);
      if (!st.isFile()) { refuse(404); return; }
      const type = MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'cache-control': 'no-store' });
      if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
    } catch (e) { refuse(404); }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      origin = `http://127.0.0.1:${server.address().port}`;
      resolve({
        origin,
        root,
        urlFor: (file) => `${origin}/${path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/')}`,
        // The file a served address stands for, as a file: address (what the rule judges); null for any other address.
        fileFor: (u) => {
          try {
            const x = new URL(u);
            if (x.origin !== origin) return null;
            return pathToFileURL(path.join(root, decodeURIComponent(x.pathname))).href;
          } catch (e) { return null; }
        },
        close: () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(r); }),
      });
    });
  });
}

// Which environment variable names a program to use in place of the fetched build.
const ENV_NAMES = { firefox: 'JUSTSHOTS_FIREFOX', webkit: 'JUSTSHOTS_WEBKIT' };

function plainLoadError(message) {
  const d = String(message || '');
  if (/NAME_NOT_RESOLVED|UNKNOWN_HOST|Could not resolve|hostname.*not.*found|server not found/i.test(d)) return say().t('That address could not be found. Check the spelling and your connection.');
  if (/CONNECTION_REFUSED|Could not connect|connection refused|NS_ERROR_CONNECTION_REFUSED/i.test(d)) return say().t('Nothing answered at that address.');
  if (/CERT|SSL|SEC_ERROR|MOZILLA_PKIX|certificate|secure connection/i.test(d)) return say().t('The secure connection could not be trusted (certificate problem).');
  if (/TIMED_OUT|NET_TIMEOUT|timed out/i.test(d)) return say().t('It took too long to answer.');
  if (/INTERNET_DISCONNECTED|offline|NS_ERROR_OFFLINE/i.test(d)) return say().t('There is no internet connection.');
  if (/FILE_NOT_FOUND|file.*not found|No such file/i.test(d)) return say().t('That file could not be found.');
  return say().t('The page could not be loaded ({why}).', { why: d.split('\n')[0].replace(/^page\.goto: /, '').slice(0, 200) });
}

// A request that ended because the page moved on or was stopped, or this tool refused it: not one that failed.
const ABORTED = /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|NS_BINDING_ABORTED|NS_ERROR_ABORT|cancelled|canceled|aborted|blocked/i;

// What steps.cjs needs of a page. Clicks and typing are the browser's own, so the page sees a person's.
function pageDriver({ page, guard, touch, quiet }) {
  const element = async ({ selector, index }) => (await guard(page.evaluateHandle(`document.querySelectorAll(${JSON.stringify(selector)})[${Number(index)}]`))).asElement();
  const act = async (found, how) => {
    const el = await element(found);
    try {
      if (!el) throw new Error('it went away');
      await guard(el[how]({ timeout: 5000 }));
    } catch (e) {
      if (e && e.code) throw e;
      throw fail('step-failed', say().t('{selector} could not be clicked ({why}).', { selector: plan.shownText(found.selector).slice(0, 200), why: String(e.message).split('\n')[0].slice(0, 200) }));
    }
  };
  return {
    evaluate: (expression) => guard(page.evaluate(expression)),
    sleep: (ms) => guard(sleep(ms)),
    click: (found) => act(found, 'click'),
    tap: (found) => act(found, touch ? 'tap' : 'click'),
    insertText: (text) => guard(page.keyboard.insertText(text)),
    press: (spec) => guard(page.keyboard.press(spec)),
    moveAway: () => guard(page.mouse.move(-1, -1)),
    // A new page is waited for up to the wait; a page that only never stops asking for things, not so long.
    async settle(ms) {
      await guard(sleep(150));
      const started = Date.now();
      while (Date.now() - started < ms) {
        let complete = false;
        try { complete = (await guard(page.evaluate('document.readyState'))) === 'complete'; } catch (e) { if (e && e.code) throw e; }
        if (complete && (quiet() || Date.now() - started > 5000)) return;
        await guard(sleep(50));
      }
    },
  };
}

function create({ browser, version = '0', onFetch = null, pins = null, mirrors = null, tool = 'justshots', userAgent = null, executablePath = null } = {}) {
  if (browser !== 'firefox' && browser !== 'webkit') throw fail('usage', `${browser} is not a browser this shooter drives.`);
  const resolved = new Map();
  let closed = false;
  let running = null;      // the browser process, once started
  let starting = null;
  let baseUA = null;
  const contexts = new Set();

  async function hostIsPrivate(u) {
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (/^[\d.]+$/.test(host) || host.includes(':')) return plan.isPrivateAddress(host);
    if (!resolved.has(host)) {
      resolved.set(host, dns.promises.lookup(host, { all: true }).then(
        (found) => found.some((a) => plan.isPrivateAddress(a.address)),
        () => false, // it will fail properly when the browser asks
      ));
    }
    return resolved.get(host);
  }

  async function programPath() {
    const named = executablePath || process.env[ENV_NAMES[browser]];
    if (named) {
      if (!fs.existsSync(named)) throw fail('no-browser', say().t('{browser} could not be found at {path}.', { browser: browsers.NAMES[browser], path: plan.shownText(named) }));
      return named;
    }
    try {
      return await browsers.ensure({ browser, pins: pins || browsers.loadPins(), mirrors, tool, onFetch });
    } catch (e) {
      if (e && e.code === 'no-browser') throw fail('no-browser', e.message, { reason: e.reason });
      throw e;
    }
  }

  // Started on the first shot, and again if it died between two.
  function launched() {
    if (running) return Promise.resolve(running);
    if (!starting) {
      starting = (async () => {
        const exe = await programPath();
        const { firefox, webkit } = require('playwright-core');
        let b;
        try {
          b = await (browser === 'firefox' ? firefox : webkit).launch({ executablePath: exe, headless: true, timeout: 60000 });
        } catch (e) {
          const why = String(e && e.message).split('\n').find((l) => l.trim() && !/^browserType\.launch/.test(l.trim())) || String(e && e.message).split('\n')[0];
          throw fail('capture-failed', say().t('{browser} could not start ({why}). Its system libraries may be missing.', { browser: browsers.NAMES[browser], why: plan.shownText(why).slice(0, 200) }));
        }
        b.on('disconnected', () => { if (running === b) running = null; });
        if (!baseUA) {
          const c = await b.newContext();
          try { const p = await c.newPage(); baseUA = await p.evaluate('navigator.userAgent'); } finally { await c.close().catch(() => {}); }
        }
        running = b;
        return b;
      })().finally(() => { starting = null; });
    }
    return starting;
  }

  async function shoot(job, { ctl = null } = {}) {
    if (closed) throw fail('capture-failed', say().t('The browser is closed.'));
    if (ctl && ctl.cancelled) throw fail('cancelled', say().t('Stopped.'), { cancelled: true });
    const { target, size, scheme } = job;
    const fileUrl = target.kind === 'file' ? pathToFileURL(target.file).href : target.url;
    const url = fileUrl;
    const waitMs = Math.max(1000, job.waitMs || 15000);
    let started = Date.now();

    let kind = plan.pageKind(url);
    let dir = null;
    let served = null;
    let goUrl = url;
    if (kind === 'local-file') {
      try { dir = fs.realpathSync(job.root || path.dirname(target.file)); } catch (e) { throw fail('load-failed', say().t('That file could not be found.')); }
      let real;
      try { real = fs.realpathSync(target.file); } catch (e) { throw fail('load-failed', say().t('That file could not be found.')); }
      if (!plan.insideFolder(real, dir)) throw fail('blocked', say().t('That address was not loaded: {reason}.', { reason: say().t("outside the page's folder") }));
      served = await serveFolder(dir);
      goUrl = served.urlFor(real);
    } else if (kind === 'public') {
      if (await hostIsPrivate(new URL(url))) kind = 'private';
    }
    let pageHost = null;
    try { pageHost = new URL(url).hostname; } catch (e) { /* a local file has none */ }
    const shownUrl = (u) => (served ? (served.fileFor(u) || u) : u);
    let ctx = { page: { kind, dir }, offline: !!job.offline, allowLocal: !!job.allowLocal, allow: Array.isArray(job.allow) ? job.allow : [], pageHost };
    // The login page is judged by its own address, as a page the person named; the rule goes back to the page's after.
    const pageCtx = ctx;
    let loginCtx = null;
    if (job.login) {
      let loginKind = plan.pageKind(job.login.url);
      if (loginKind === 'public' && await hostIsPrivate(new URL(job.login.url))) loginKind = 'private';
      loginCtx = { ...ctx, page: { kind: loginKind, dir: null }, pageHost: new URL(job.login.url).hostname };
    }

    const requests = { total: 0, hosts: new Set(), blocked: [], failed: [] };
    const refused = new WeakSet();
    const pageErrors = [];
    const addError = (message) => {
      const text = plan.shownText(String(message || '').trim().split('\n')[0]).slice(0, MESSAGE_CHARS);
      if (text && pageErrors.length < MAX_ERRORS && !pageErrors.some((e) => e.message === text)) pageErrors.push({ message: text });
    };
    const inflight = new Set();
    let lastActivity = Date.now();
    let mainStatus = null;
    let answered = false;
    let mainBlocked = null;
    const sent = job.login ? steps.sentLog(job.login, sameStateSite) : null;
    const addFailed = (entry) => {
      if (requests.failed.length >= MAX_FAILED) return;
      if (requests.failed.some((f) => f.url === entry.url && f.status === entry.status && f.reason === entry.reason)) return;
      requests.failed.push(entry);
    };

    // The folder's server is closed again if the browser never gets as far as a page, or the program would not end.
    let b;
    try { b = await launched(); } catch (e) { if (served) served.close().catch(() => {}); throw e; }
    started = Date.now();   // the page's wait starts when the browser is there; getting it is not the page's time
    const ua = userAgent || `${baseUA} JustShots/${version}`;
    const options = {
      viewport: { width: size.width, height: size.height },
      screen: { width: size.width, height: size.height },
      deviceScaleFactor: size.ratio,
      colorScheme: scheme,
      reducedMotion: 'reduce',
      userAgent: ua,
      locale: 'en-US',
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      ignoreHTTPSErrors: false,
      bypassCSP: false,
      javaScriptEnabled: true,
    };
    // Firefox has no mobile mode (no meta viewport, no mobile layout); touch it can pretend.
    if (size.mobile) { options.hasTouch = true; if (browser !== 'firefox') options.isMobile = true; }
    if (job.touch) options.hasTouch = true;
    let context;
    try { context = await b.newContext(options); } catch (e) { if (served) served.close().catch(() => {}); throw e; }
    contexts.add(context);

    let cancelHook = null;
    let hardTimer = null;
    const dead = new Promise((_, reject) => {
      if (ctl) { cancelHook = () => reject(fail('cancelled', say().t('Stopped.'), { cancelled: true })); ctl.on(cancelHook); }
      hardTimer = setTimeout(() => reject(fail('capture-failed', say().t('This page took too long to shoot.'))), waitMs + HARD_EXTRA_MS + steps.extraTime(job, waitMs));
    });
    dead.catch(() => {});
    const guard = (p) => Promise.race([p, dead]);
    const trace = (m) => { if (process.env.JUSTSHOTS_TRACE) process.stderr.write(`[trace ${Date.now() - started}] ${m}\n`); };
    let page = null;
    const ev = (expression) => { trace('evaluate'); return guard(page.evaluate(expression)); };

    try {
      // The rule for what loads, for every request the page makes.
      await context.route('**/*', async (route) => {
        const request = route.request();
        const reqUrl = request.url();
        let verdict;
        try {
          let uu = null;
          try { uu = new URL(reqUrl); } catch (e) { /* verdict says so */ }
          let priv = false;
          if (uu && /^(https?|wss?):$/.test(uu.protocol)) priv = await hostIsPrivate(uu);
          let asked = reqUrl;
          const mapped = served && served.fileFor(reqUrl);
          if (mapped) { try { asked = pathToFileURL(fs.realpathSync(plan.fileUrlToPath(mapped))).href; } catch (e) { asked = mapped; } priv = false; }
          if (uu && uu.protocol === 'file:') {
            try { const local = plan.fileUrlToPath(reqUrl); if (local) asked = pathToFileURL(fs.realpathSync(local)).href; } catch (e) { /* a missing file fails by itself */ }
          }
          const isMain = !!page && request.isNavigationRequest() && request.frame() === page.mainFrame();
          verdict = plan.requestVerdict(asked, ctx, priv, { mainFrame: isMain });
          if (!verdict.allow && isMain) mainBlocked = verdict.reason;
        } catch (e) {
          verdict = { allow: false, reason: say().t('could not be checked') };
        }
        if (!verdict.allow) {
          requests.blocked.push({ url: plan.shownText(shownUrl(reqUrl)).slice(0, 300), reason: verdict.reason });
          refused.add(request);
          await route.abort('blockedbyclient').catch(() => {});
          return;
        }
        if (!/^(data|blob):/.test(reqUrl)) {
          requests.total++;
          try { const h = served && served.fileFor(reqUrl) ? '' : new URL(reqUrl).host; if (h) requests.hosts.add(h); } catch (e) { /* ignore */ }
        }
        await route.continue().catch(() => {});
      });
      await context.routeWebSocket(/.*/, async (ws) => {
        let verdict;
        try {
          const u = new URL(ws.url());
          verdict = plan.requestVerdict(ws.url(), ctx, await hostIsPrivate(u), { mainFrame: false });
        } catch (e) { verdict = { allow: false, reason: say().t('could not be checked') }; }
        if (!verdict.allow) {
          requests.blocked.push({ url: plan.shownText(ws.url()).slice(0, 300), reason: verdict.reason });
          ws.close({ code: 1008, reason: 'blocked' });
          return;
        }
        requests.total++;
        try { requests.hosts.add(new URL(ws.url()).host); } catch (e) { /* ignore */ }
        ws.connectToServer();
      });

      // State the person supplied, set before the page's own scripts run. Values are never traced or reported.
      const storage = { ...((job.session && job.session.storage) || {}), ...(job.storage || {}) };
      const origins = (job.session && Array.isArray(job.session.origins)) ? job.session.origins : [];
      const stateAsked = !!(Object.keys(storage).length || origins.length);
      const sameStateOrigin = (u, o) => { try { const x = new URL(u); return sameStateSite(x.protocol === 'file:' ? 'file:' : x.origin, o); } catch (e) { return false; } };
      if (stateAsked) {
        const source = `(() => { if (window.parent !== window) return; const here = ${JSON.stringify(served ? served.origin : '')} === location.origin || location.protocol === 'file:' ? 'file:' : location.origin; const sameStateSite = ${sameStateSite.toString()}; if (!sameStateSite(here, ${JSON.stringify(job.stateOrigin || '')})) return; const put = (o) => { for (const k of Object.keys(o)) localStorage.setItem(k, o[k]); }; try { put(${JSON.stringify(storage)}); for (const o of ${JSON.stringify(origins)}) if (o.origin === location.origin) put(o.storage); } catch (e) { /* no storage here */ } })();`;
        await guard(context.addInitScript(source));
      }
      const cookies = (job.session && Array.isArray(job.session.cookies)) ? job.session.cookies : [];
      for (let i = 0; i < cookies.length; i++) {
        const c = cookies[i];
        const one = { name: c.name, value: c.value };
        if (c.domain) { one.domain = c.domain; one.path = c.path || '/'; } else one.url = served ? `${served.origin}/` : url;
        if (c.secure !== undefined) one.secure = !!c.secure;
        if (c.httpOnly !== undefined) one.httpOnly = !!c.httpOnly;
        if (c.sameSite) one.sameSite = { strict: 'Strict', lax: 'Lax', none: 'None', no_restriction: 'None' }[String(c.sameSite).toLowerCase()] || c.sameSite;
        if (c.expires > 0) one.expires = c.expires;
        try { await guard(context.addCookies([one])); } catch (e) {
          if (e && e.code) throw e;
          throw fail('session-failed', say().t('Cookie {n} in the session file could not be set for that page.', { n: i + 1 }));
        }
      }

      page = await guard(context.newPage());
      page.on('pageerror', (e) => addError((e && (e.stack ? String(e.message) : e.message)) || e));
      page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) addError(m.text()); });
      page.on('request', (r) => { if (sent) sent.started(r, r.method(), r.url(), r.postData()); if (!/^(data|blob):/.test(r.url()) && !refused.has(r)) { inflight.add(r); lastActivity = Date.now(); } });
      const isMainRequest = (r) => r.isNavigationRequest() && r.frame() === page.mainFrame();
      page.on('response', (res) => { if (sent) sent.answered(res.request(), res.status());
        const r = res.request();
        if (isMainRequest(r)) { answered = true; mainStatus = res.status(); }
      });
      page.on('requestfinished', async (r) => {
        inflight.delete(r); lastActivity = Date.now();
        try {
          const res = await r.response();
          if (!res) return;
          if (isMainRequest(r)) mainStatus = res.status();
          else if (res.status() >= 400 && !/^(data|blob):/.test(r.url())) addFailed({ url: plan.shownText(shownUrl(r.url())).slice(0, 300), status: res.status() });
        } catch (e) { /* the page is gone */ }
      });
      page.on('requestfailed', (r) => { if (sent) sent.answered(r, 0);
        inflight.delete(r); lastActivity = Date.now();
        const why = String(r.failure() && r.failure().errorText || '').replace(/^net::/, '');
        if (!isMainRequest(r) && !refused.has(r) && why && !ABORTED.test(why) && !/^(data|blob):/.test(r.url())) addFailed({ url: plan.shownText(shownUrl(r.url())).slice(0, 300), reason: why });
      });
      // Pages that open another window or ask for one are not followed.
      page.on('popup', (p) => { p.close().catch(() => {}); });

      // Load, but not for ever: past the wait it takes what is there. Answers what it gave up on, if anything.
      const refusedOrFailed = () => {
        if (mainBlocked) throw fail('blocked', say().t('That address was not loaded: {reason}.', { reason: mainBlocked }));
      };
      const answeredWell = () => {
        if (mainStatus !== null && mainStatus >= 400) throw fail('http-status', say().t('The page answered {status}.', { status: mainStatus }), { status: mainStatus });
      };
      const go = async (to) => {
        answered = false; mainStatus = null; mainBlocked = null;
        let loaded = true;
        let loadError = null;
        try {
          await guard(page.goto(to, { waitUntil: 'load', timeout: Math.min(LOAD_MS, waitMs) }));
        } catch (e) {
          if (e && e.code) throw e;
          if (e && e.name === 'TimeoutError') loaded = false; else loadError = e;
        }
        refusedOrFailed();
        if (loadError) {
          if (/Download is starting|download/i.test(String(loadError.message)) && !answered) throw fail('load-failed', say().t('The page could not be loaded ({why}).', { why: say().t('it is a download, not a page') }));
          throw fail('load-failed', plainLoadError(loadError.message));
        }
        if (!loaded && !answered) {
          throw fail('load-failed', say().tn(Math.round(waitMs / 1000), 'Nothing came back from that address in {n} second.', 'Nothing came back from that address in {n} seconds.'));
        }
        let gave = null;
        if (!loaded) { gave = 'load'; try { await guard(page.evaluate('window.stop()')); } catch (e) { if (e && e.code) throw e; } }
        answeredWell();
        return gave;
      };
      const driver = pageDriver({ page, guard, touch: !!options.hasTouch, quiet: () => !inflight.size && Date.now() - lastActivity >= SETTLE_QUIET_MS });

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
        requests.failed.length = 0;
      }

      let gaveUp = await go(goUrl);
      if (job.svg) await ev(steps.FIT_SVG);

      // Fonts, then quiet.
      let deadline = started + spent + waitMs;
      if (!gaveUp) {
        const left = Math.max(200, deadline - Date.now());
        const fonts = await guard(Promise.race([
          page.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true').then(() => true, () => true),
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

      if (job.waitFor) {
        const probe = `(() => { try { return !!(${job.waitFor}); } catch (e) { return false; } })()`;
        let ready = false;
        while (true) {
          const r = await ev(probe);
          if (r === true) { ready = true; break; }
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

      if (job.inspect && job.inspect.kind !== 'preview') {
        const asked = await ev(pick.expressionFor(job.inspect));
        return { inspect: asked || { none: true }, cssWidth: size.width, cssHeight: size.height };
      }

      if (job.selector) {
        const at = await ev(`(() => { let el; try { el = document.querySelector(${JSON.stringify(job.selector)}); } catch (e) { return null; } if (!el) return null; try { el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' }); } catch (e) { el.scrollIntoView(); } const b = el.getBoundingClientRect(); return { height: b.height, view: window.innerHeight }; })()`);
        if (at && at.height > 0) {
          await guard(sleep(60));
          const steps = Math.min(40, Math.ceil(at.height / Math.max(1, at.view)) - 1);
          for (let i = 0; i < steps; i++) {
            await ev(`window.scrollBy(0, ${Math.max(1, at.view)})`);
            await guard(sleep(60));
          }
          if (steps > 0) { await ev(`(() => { let el; try { el = document.querySelector(${JSON.stringify(job.selector)}); } catch (e) { return; } if (el) el.scrollIntoView({ block: 'start', behavior: 'instant' }); })()`); await guard(sleep(60)); }
          if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';
          const loadedAll = `(() => { let el; try { el = document.querySelector(${JSON.stringify(job.selector)}); } catch (e) { return true; } if (!el) return true; return Array.from(el.querySelectorAll('img')).every((i) => i.complete); })()`;
          while (Date.now() < deadline) {
            if ((await ev(loadedAll)) === true) break;
            await guard(sleep(100));
          }
          await ev('window.scrollTo(0, 0)');
          if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';
        }
      }

      const contentHeight = async () => Math.ceil(await ev('Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, window.innerHeight)'));
      let contentH = await contentHeight();
      if (job.full) {
        const steps = Math.min(40, Math.ceil(contentH / size.height));
        for (let i = 1; i <= steps; i++) {
          await ev(`window.scrollTo(0, ${i * size.height})`);
          await guard(sleep(60));
        }
        await ev('window.scrollTo(0, 0)');
        if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';
        contentH = await contentHeight();
      }
      let scrolledTo = null;
      if (job.scroll > 0 && !job.full && !job.selector) {
        scrolledTo = (await ev(`(() => { const el = document.scrollingElement || document.documentElement; const max = Math.max(0, el.scrollHeight - window.innerHeight); window.scrollTo(0, Math.round(max * ${JSON.stringify(Number(job.scroll))} / 100)); return { y: window.scrollY, max }; })()`)) || { y: 0, max: 0 };
        await guard(sleep(60));
        if (!gaveUp && !(await waitQuiet())) gaveUp = 'network';
      }
      if (job.delayMs) await guard(sleep(job.delayMs));
      if (job.delayMs && job.full) contentH = await contentHeight(); // the page may have grown meanwhile
      const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';
      await ev(frames);

      // What is pictured is where the page ended up: an error answered there, or no page at all, fails it.
      answeredWell();
      if (page.url() === 'about:blank') throw fail('load-failed', say().t('The page could not be loaded ({why}).', { why: say().t('there is no page to show, as with a download or an empty reply') }));

      let truncated = false;
      const params = { type: 'png', animations: 'allow', caret: 'initial', scale: 'device' };
      let cssHeight = size.height;
      let cssWidth = size.width;
      let crop = null;
      let markMissed = false;
      if (job.selector) {
        const box = await ev(`(() => { let el; try { el = document.querySelector(${JSON.stringify(job.selector)}); } catch (e) { return { bad: true }; } if (!el) return { none: true }; const b = el.getBoundingClientRect(); return { x: b.left + window.scrollX, y: b.top + window.scrollY, width: b.width, height: b.height }; })()`);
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
        params.fullPage = true;
        params.clip = { x, y, width: w, height: h };
      }
      if (job.mark && job.mark.text) {
        const origin = crop || { x: 0, y: scrolledTo ? scrolledTo.y : 0 };
        const drawn = await ev(`(() => { const text = ${JSON.stringify(String(job.mark.text))}; const at = ${JSON.stringify(job.mark.at || null)}; let x = ${origin.x} + 4; let y = ${origin.y} + 4; let missed = false; let rect = null;
            if (at) { let el = null; try { el = document.querySelector(at); } catch (e) { el = null; } if (el) { const b = el.getBoundingClientRect(); if (b.width >= 1 && b.height >= 1) { rect = { x: b.left + window.scrollX, y: b.top + window.scrollY, width: b.width, height: b.height }; x = rect.x; y = rect.y; } else missed = true; } else missed = true; }
            const root = document.createElement('div'); root.setAttribute('style', 'all:initial;position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none');
            if (rect) { const o = document.createElement('div'); o.setAttribute('style', 'all:initial;position:absolute;box-sizing:border-box;border:3px solid #d4002a;left:' + rect.x + 'px;top:' + rect.y + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px'); root.appendChild(o); }
            const label = document.createElement('div'); label.textContent = text;
            label.setAttribute('style', 'all:initial;position:absolute;left:' + x + 'px;top:' + y + 'px;background:#d4002a;color:#fff;font:700 14px/1.2 system-ui,sans-serif;padding:3px 8px;border-radius:3px;white-space:nowrap;max-width:90vw;overflow:hidden;text-overflow:ellipsis');
            root.appendChild(label); document.documentElement.appendChild(root); return { missed }; })()`);
        markMissed = !!(drawn && drawn.missed);
        await ev(frames);
      }
      if (!crop && job.full) {
        const cap = Math.floor(plan.LIMITS.fullHeight / size.ratio);
        truncated = contentH > cap;
        cssHeight = Math.max(size.height, Math.min(contentH, cap));
        params.fullPage = true;
        params.clip = { x: 0, y: 0, width: size.width, height: cssHeight };
      }
      let shown = null;
      try {
        const v = await ev(SHOWN_SCHEME);
        if (v === 'dark' || v === 'light') shown = v;
      } catch (e) { if (e && e.code) throw e; }
      const topColor = job.phoneFrame ? await ev(steps.TOP_COLOR) : null;
      trace('screenshot');
      const png = await guard(page.screenshot(params));
      const px = readPngSize(png);
      if (!px) throw fail('capture-failed', say().t('The picture could not be taken.'));
      let finalUrl = ''; let title = '';
      try { finalUrl = shownUrl(page.url()); title = await guard(page.title()); } catch (e) { if (e && e.code) throw e; }
      return {
        shown, topColor, unconfirmed,
        png, pxWidth: px.width, pxHeight: px.height, cssWidth, cssHeight,
        status: mainStatus, finalUrl: plan.shownText(finalUrl), title: plan.shownText(title),
        settled: { state: gaveUp ? 'gave-up' : 'settled', reason: gaveUp, waitedMs: Date.now() - started },
        requests: { total: requests.total, hosts: [...requests.hosts].sort(), blocked: requests.blocked, failed: requests.failed },
        pageErrors: pageErrors.slice(),
        crop, markMissed, scrolledTo,
        truncated,
        stateSkipped: stateAsked && !sameStateOrigin(finalUrl, job.stateOrigin),
      };
    } catch (err) {
      if (err && err.code) throw err;
      throw fail('capture-failed', say().t('The picture could not be taken ({why}).', { why: String(err && err.message).split('\n')[0] }));
    } finally {
      clearTimeout(hardTimer);
      if (ctl && cancelHook) ctl.off(cancelHook);
      contexts.delete(context);
      if (served) served.close().catch(() => {});
      try { await Promise.race([context.close(), sleep(5000)]); } catch (e) { /* closed */ }
    }
  }

  // The sheets and side by sides of a run in this browser: an SVG of the tool's own, shown with no script and
  // no network, and photographed at its size. An asset is a PNG, given as bytes or as a file.
  async function draw({ svg, width, height, assets = {} }) {
    if (closed) throw fail('capture-failed', say().t('The browser is closed.'));
    const b = await launched();
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-draw-'));
    let context = null;
    try {
      let text = svg;
      // Longest names first, so asset:c1 is never taken out of asset:c10.
      for (const [key, value] of Object.entries(assets).sort((x, y) => y[0].length - x[0].length)) {
        let file = value;
        if (Buffer.isBuffer(value)) { file = path.join(work, key.replace(/[^\w.-]/g, '_')); fs.writeFileSync(file, value); }
        text = text.split(`asset:${key}`).join(pathToFileURL(file).href);
      }
      const svgFile = path.join(work, 'draw.svg');
      fs.writeFileSync(svgFile, text);
      context = await b.newContext({ viewport: { width, height }, deviceScaleFactor: 1, javaScriptEnabled: false, serviceWorkers: 'block' });
      contexts.add(context);
      await context.route(/^(?!file:|data:)/i, (route) => route.abort());
      const page = await context.newPage();
      await page.goto(pathToFileURL(svgFile).href, { waitUntil: 'load', timeout: LOAD_MS });
      await sleep(150);
      return await page.screenshot({ type: 'png', timeout: LOAD_MS });
    } catch (err) {
      if (err && err.code) throw err;
      throw fail('capture-failed', say().t('The picture could not be drawn ({why}).', { why: String(err && err.message).split('\n')[0] }));
    } finally {
      if (context) { contexts.delete(context); try { await Promise.race([context.close(), sleep(5000)]); } catch (e) { /* closed */ } }
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  async function close() {
    closed = true;
    const b = running || (starting ? await starting.catch(() => null) : null);
    running = null;
    if (b) { try { await Promise.race([b.close(), sleep(5000)]); } catch (e) { /* gone */ } }
  }

  return { shoot, draw, close };
}

module.exports = { create, plainLoadError };
