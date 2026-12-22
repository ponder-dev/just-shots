'use strict';

/*
 * Real pictures in Firefox and WebKit, and checks that each is the size the job asked for. It fetches the browsers
 * (once, into the cache folder) and so only runs when asked, and only inside the Linux container, never on a screen:
 *
 *   ~/dev/PND/_staff/bin/pnd-browser run --dir <this folder> -- env JUSTSHOTS_REAL_BROWSERS=1 node test/browsers-real.test.cjs
 *
 * JUSTSHOTS_REAL_BROWSERS_LIST=firefox (or webkit) takes one of them; XDG_CACHE_HOME keeps the fetched builds between runs.
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fx = require('./fixtures.cjs');
const plan = require('../src/plan.js');
const shooters = require('../src/shooters.cjs');
const { readPngSize } = require('../src/png.cjs');

const on = process.env.JUSTSHOTS_REAL_BROWSERS === '1';
const list = (process.env.JUSTSHOTS_REAL_BROWSERS_LIST || 'firefox,webkit').split(',').filter(Boolean);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-real-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const size = (id) => plan.SIZES.find((s) => s.id === id);
const px = (r) => { const s = readPngSize(r.png); return { w: s.width, h: s.height }; };

// A page that changes with the scheme, has a marked block 1000 px down, a lazy picture, and says if it is touch.
const PAGE = fx.page({
  title: 'Real shot',
  height: 1500,
  body: '<h1 id="top">Top</h1><div style="height:900px"></div><section id="target" style="height:300px;width:240px;background:#0a0">Target</section><div id="late"></div><script>setTimeout(()=>{document.getElementById("late").textContent="ready";window.__ready=true},300);console.error("a complaint");</script>',
});

for (const browser of on ? list : []) {
  test(`${browser}: sizes, schemes, full page, selector, scroll`, { timeout: 600000 }, async (t) => {
    const site = await fx.server({
      '/': { body: PAGE },
      '/gone': { status: 404, body: 'no' },
      '/img.png': { type: 'image/png', body: fx.png(10, 10) },
    });
    const fetched = [];
    const shooter = shooters.create(browser, { version: '1.0.0', onFetch: (x) => fetched.push(x) });
    t.after(async () => { await shooter.close(); await site.close(); });
    const base = { target: { kind: 'url', url: `${site.origin}/`, name: 'real' }, waitMs: 15000 };

    for (const id of ['phone', 'desktop']) {
      for (const scheme of ['light', 'dark']) {
        const s = size(id);
        const r = await shooter.shoot({ ...base, size: s, scheme });
        assert.deepEqual(px(r), { w: s.width * s.ratio, h: s.height * s.ratio }, `${id} ${scheme} plain`);
        assert.equal(r.pxWidth, s.width * s.ratio);
        assert.equal(r.shown, scheme, `${id} ${scheme}: the page shows the scheme that was asked for`);
        assert.equal(r.status, 200);
        assert.equal(r.title, 'Real shot');
        assert.ok(r.finalUrl.startsWith(site.origin));
        assert.equal(r.settled.state, 'settled', JSON.stringify(r.settled));
        assert.deepEqual(r.pageErrors.map((e) => e.message), ['a complaint']);
        assert.ok(r.requests.total >= 1 && r.requests.hosts.includes(`127.0.0.1:${site.port}`));

        const full = await shooter.shoot({ ...base, size: s, scheme, full: true });
        assert.deepEqual(px(full), { w: s.width * s.ratio, h: full.cssHeight * s.ratio }, `${id} ${scheme} full`);
        assert.ok(full.cssHeight >= 2400 && full.cssHeight <= 2900, `full page height ${full.cssHeight} is the page's own`);
        assert.equal(full.truncated, false);

        const sel = await shooter.shoot({ ...base, size: s, scheme, selector: '#target' });
        assert.deepEqual(px(sel), { w: sel.crop.width * s.ratio, h: sel.crop.height * s.ratio }, `${id} ${scheme} selector`);
        assert.ok(Math.abs(sel.crop.height - 300) <= 1 && Math.abs(sel.crop.width - 240) <= 1, `selector box ${JSON.stringify(sel.crop)}`);
        assert.ok(sel.crop.y >= 900, 'the box is where it is on the page, not in the view');
      }
    }

    const s = size('desktop');
    const top = await shooter.shoot({ ...base, size: s, scheme: 'light' });
    const down = await shooter.shoot({ ...base, size: s, scheme: 'light', scroll: 50 });
    assert.ok(down.scrolledTo && down.scrolledTo.y > 0 && down.scrolledTo.max > 0, 'scrolled part way');
    assert.deepEqual(px(down), { w: 1440, h: 900 });
    assert.notDeepEqual(Buffer.compare(top.png, down.png), 0, 'a screen part way down is another picture');

    // Waiting, delay and the mark.
    const waited = await shooter.shoot({ ...base, size: s, scheme: 'light', waitFor: 'window.__ready === true', delayMs: 100 });
    assert.equal(waited.settled.state, 'settled', JSON.stringify(waited.settled));
    const never = await shooter.shoot({ ...base, size: s, scheme: 'light', waitFor: 'window.__never === true', waitMs: 1500 });
    assert.equal(never.settled.reason, 'wait-for');
    const marked = await shooter.shoot({ ...base, size: s, scheme: 'light', mark: { text: 'Before', at: '#target' } });
    assert.equal(marked.markMissed, false);
    const missed = await shooter.shoot({ ...base, size: s, scheme: 'light', mark: { text: 'Before', at: '#nothing' } });
    assert.equal(missed.markMissed, true);

    // Mistakes are named, not shot.
    await assert.rejects(shooter.shoot({ ...base, size: s, scheme: 'light', selector: '#nothing' }), (e) => e.code === 'no-match');
    await assert.rejects(shooter.shoot({ ...base, size: s, scheme: 'light', selector: '((' }), (e) => e.code === 'bad-selector');
    await assert.rejects(shooter.shoot({ ...base, size: s, scheme: 'light', target: { kind: 'url', url: `${site.origin}/gone`, name: 'g' } }), (e) => e.code === 'http-status' && e.status === 404);
    await assert.rejects(shooter.shoot({ ...base, size: s, scheme: 'light', target: { kind: 'url', url: 'http://127.0.0.1:1/', name: 'g' }, waitMs: 4000 }), (e) => e.code === 'load-failed' && /Nothing answered|could not be loaded|Nothing came back/.test(e.message));

    // Stopping.
    const ctl = new (require('node:events'))();
    ctl.cancelled = false;
    const slow = await fx.server({ '/': { body: 'x', delayMs: 8000 } });
    const pending = shooter.shoot({ ...base, size: s, scheme: 'light', target: { kind: 'url', url: `${slow.origin}/`, name: 's' } }, { ctl });
    setTimeout(() => { ctl.cancelled = true; ctl.emit('x'); }, 500);
    pending.catch(() => {});
    await slow.close();

    assert.ok(fetched.length <= 1, 'told once at most');
  });

  test(`${browser}: the network rule for a local file`, { timeout: 300000 }, async (t) => {
    fs.mkdirSync(path.join(dir, 'site'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'outside.png'), fx.png(8, 8));
    fs.writeFileSync(path.join(dir, 'site', 'inside.png'), fx.png(8, 8));
    fs.writeFileSync(path.join(dir, 'site', 'a.html'), `<!doctype html><title>Local</title><img src="inside.png"><img src="../outside.png"><img src="http://blocked.invalid/x.png"><script>fetch("http://blocked.invalid/y").catch(()=>{})</script>`);
    const shooter = shooters.create(browser, { version: '1.0.0' });
    t.after(() => shooter.close());
    const r = await shooter.shoot({ target: { kind: 'file', file: path.join(dir, 'site', 'a.html'), name: 'a' }, size: size('desktop'), scheme: 'light', waitMs: 8000 });
    const blocked = r.requests.blocked.map((b) => b.url);
    assert.ok(blocked.some((u) => u.includes('blocked.invalid/x.png')), `the internet is not reached from a local file: ${blocked}`);
    assert.ok(r.requests.failed.some((f) => f.url.includes('outside.png') && f.status === 404), `a file outside the folder is not given out: ${JSON.stringify(r.requests.failed)}`);
    assert.ok(!blocked.some((u) => u.includes('inside.png')), 'a file inside the folder is');
    assert.equal(r.stateSkipped, false);
  });

  test(`${browser}: offline, storage and cookies`, { timeout: 300000 }, async (t) => {
    const site = await fx.server({
      '/': { body: '<!doctype html><title>S</title><img src="http://elsewhere.invalid/p.png"><div id="v"></div><script>document.getElementById("v").textContent=localStorage.getItem("k")+"|"+document.cookie</script>' },
    });
    const shooter = shooters.create(browser, { version: '1.0.0' });
    t.after(async () => { await shooter.close(); await site.close(); });
    const job = { target: { kind: 'url', url: `${site.origin}/`, name: 's' }, size: size('desktop'), scheme: 'light', waitMs: 8000, offline: true, storage: { k: 'v1' }, stateOrigin: site.origin, session: { cookies: [{ name: 'c', value: '1' }] } };
    const r = await shooter.shoot(job);
    assert.ok(r.requests.blocked.some((b) => b.url.includes('elsewhere.invalid')), 'offline refuses a public host');
    assert.equal(r.stateSkipped, false);
    const text = await shooter.shoot({ ...job, selector: '#v' });
    assert.ok(text.png.length > 100);
  });
}

if (!on) test('real browsers: skipped unless JUSTSHOTS_REAL_BROWSERS=1', { skip: true }, () => {});

// The first picture of a run that has to fetch its browser: the fetch is not part of the page's own wait.
for (const browser of on ? list.slice(0, 1) : []) {
  test(`${browser}: a slow first fetch does not use up the page's wait`, { timeout: 600000 }, async (t) => {
    const pb = require('../src/playwright-browsers.cjs');
    const real = pb.ensure;
    pb.ensure = async (o) => { await new Promise((r) => setTimeout(r, 6000)); return real(o); };
    const site = await fx.server({ '/': { body: PAGE } });
    const shooter = shooters.create(browser, { version: '1.0.0' });
    t.after(async () => { pb.ensure = real; await shooter.close(); await site.close(); });
    const r = await shooter.shoot({ target: { kind: 'url', url: `${site.origin}/`, name: 'slow' }, size: size('phone'), scheme: 'light', waitMs: 4000 });
    assert.equal(r.settled.state, 'settled', JSON.stringify(r.settled));
  });
}

for (const browser of on ? list : []) {
  test(`${browser}: draws the side by side and the contact sheet of its own run`, { timeout: 600000 }, async () => {
    const engine = require('../src/engine.cjs');
    const a = path.join(dir, `${browser}-a.html`); const b = path.join(dir, `${browser}-b.html`);
    fs.writeFileSync(a, fx.page()); fs.writeFileSync(b, fx.page());
    const out = path.join(dir, `${browser}-out`);
    const r = await engine.run(engine.resolveInputs([a]).targets, { compare: engine.resolveInputs([b]).targets, sizes: ['phone', 'desktop'], browsers: [browser], folder: out });
    assert.deepEqual(r.warnings.filter((w) => /not-made/.test(w.id)), []);
    assert.deepEqual(r.composites.map((c) => c.kind), ['compare', 'compare', 'sheet']);
    for (const c of r.composites) {
      const size = readPngSize(fs.readFileSync(path.join(out, c.file)));
      assert.ok(size.width > 390 && size.height > 300, `${c.file} ${size.width}x${size.height}`);
    }
    const phone = readPngSize(fs.readFileSync(path.join(out, r.composites[0].file)));
    assert.deepEqual(phone, { width: 1170 * 2 + 24, height: 2532 + 36 }, 'the side by side is drawn at picture size');
  });
}
