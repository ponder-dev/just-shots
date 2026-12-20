'use strict';

/* The pure part: sizes, names, the plan of a run, and the network rule.   node test/plan.test.cjs */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const plan = require('../src/plan.js');

// Addresses are built, not written out, so the files carry none.
const addr = (...parts) => parts.join('.');

test('the presets say their exact sizes', () => {
  const by = Object.fromEntries(plan.SIZES.map((s) => [s.id, s]));
  assert.deepEqual([by.phone.width, by.phone.height, by.phone.ratio, by.phone.mobile], [390, 844, 3, true]);
  assert.deepEqual([by.tablet.width, by.tablet.height, by.tablet.ratio, by.tablet.mobile], [820, 1180, 2, true]);
  assert.deepEqual([by.desktop.width, by.desktop.height, by.desktop.ratio, by.desktop.mobile], [1440, 900, 1, false]);
});

test('parseSize reads presets and custom sizes', () => {
  assert.equal(plan.parseSize('Phone').id, 'phone');
  assert.deepEqual(plan.parseSize('1440x900@2'), { id: '1440x900@2', label: '1440x900@2', width: 1440, height: 900, ratio: 2, mobile: false });
  assert.equal(plan.parseSize('1280x720').ratio, 1);
  assert.equal(plan.parseSize('1000').height, 900);
  assert.equal(plan.parseSize('375x667@2x').ratio, 2);
  assert.equal(plan.parseSize('375x667').mobile, true);
});

test('bad sizes are usage errors in plain words', () => {
  for (const bad of ['', 'huge', '100x100', '5000x900', '1440x900@9', '4000x4000@4', '-1x5', '1440x']) {
    assert.throws(() => plan.parseSize(bad), (e) => e.code === 'usage' && e.message.length > 10, bad);
  }
});

test('parseSizes drops duplicates and refuses nothing', () => {
  assert.deepEqual(plan.parseSizes('phone,phone, 1440x900,').map((s) => s.id), ['phone', '1440x900']);
  assert.throws(() => plan.parseSizes(' , '), /at least one/);
});

test('inputs: addresses, bare hosts, local servers, paths', () => {
  assert.equal(plan.normaliseUrl('example.com/a'), 'https://example.com/a');
  assert.equal(plan.normaliseUrl('localhost:3000'), 'http://localhost:3000/');
  assert.equal(plan.normaliseUrl('127.0.0.1:8080/x'), 'http://127.0.0.1:8080/x');
  assert.equal(plan.normaliseUrl('http://a.test/x#y'), 'http://a.test/x#y');
  assert.equal(plan.normaliseUrl('ftp://a.test/x'), null);
  assert.equal(plan.classifyInput('ftp://a'), 'other-scheme');
  assert.equal(plan.classifyInput('javascript:alert(1)'), 'other-scheme');
  assert.equal(plan.classifyInput('./site/index.html'), 'path');
  assert.equal(plan.classifyInput('pages.txt'), 'path');
  assert.equal(plan.classifyInput('index.html'), 'path');
});

test('page names come from the address or the file', () => {
  assert.equal(plan.nameFor({ kind: 'url', url: 'https://www.example.com/' }), 'example-com');
  assert.equal(plan.nameFor({ kind: 'url', url: 'https://example.com/pricing/' }), 'example-com_pricing');
  assert.equal(plan.nameFor({ kind: 'url', url: 'http://localhost:4000/' }), 'localhost-4000');
  assert.equal(plan.nameFor({ kind: 'file', file: '/x/y/About Us.html' }), 'about-us');
  assert.equal(plan.nameFor({ kind: 'file', file: '/x/mysite/index.html' }), 'mysite');
  assert.equal(plan.slug('Crème Brûlée!!'), 'creme-brulee');
  assert.equal(plan.slug('///'), 'page');
  assert.ok(plan.slug('a'.repeat(200)).length <= 60);
});

test('shot names carry size, scheme and full', () => {
  assert.equal(plan.shotName({ name: 'home', size: plan.parseSize('phone'), scheme: 'dark' }), 'home_phone_dark.png');
  assert.equal(plan.shotName({ name: 'home', size: plan.parseSize('1440x900@2'), scheme: 'light', full: true }), 'home_1440x900@2_light_full.png');
});

const T = (name) => ({ kind: 'url', input: name, url: `https://${name}.test/`, name });

test('planShots: every size and scheme, in order, with unique names', () => {
  const p = plan.planShots([T('a'), T('b')], { sizes: plan.parseSizes('phone,desktop'), schemes: 'both' });
  assert.equal(p.shots.length, 8);
  assert.deepEqual(p.shots.slice(0, 4).map((s) => s.file), ['a_phone_light.png', 'a_phone_dark.png', 'a_desktop_light.png', 'a_desktop_dark.png']);
  assert.equal(new Set(p.shots.map((s) => s.file)).size, 8);
  assert.equal(p.sheet, true);
});

test('planShots: the same name twice gets -2, and one shot has no sheet', () => {
  const p = plan.planShots([T('a'), T('a')], { sizes: plan.parseSizes('phone'), schemes: 'light' });
  assert.deepEqual(p.shots.map((s) => s.file), ['a_phone_light.png', 'a_phone_light-2.png']);
  const one = plan.planShots([T('a')], { sizes: plan.parseSizes('phone'), schemes: 'light' });
  assert.equal(one.sheet, false);
  assert.equal(plan.planShots([T('a'), T('b')], { sizes: plan.parseSizes('phone'), sheet: false }).sheet, false);
});

test('planShots: a compare pair is two shots and one picture, and a slider when asked', () => {
  const p = plan.planShots([T('a')], { sizes: plan.parseSizes('phone'), schemes: 'dark', full: true, compare: [T('b')], slider: true });
  assert.deepEqual(p.shots.map((s) => [s.pair, s.file]), [['before', 'a_before_phone_dark_full.png'], ['after', 'b_after_phone_dark_full.png']]);
  assert.equal(p.compares[0].compare, 'a_phone_dark_full_compare.png');
  assert.equal(p.compares[0].slider, 'a_phone_dark_full_slider.html');
  assert.equal(plan.planShots([T('a')], { compare: [T('b')] }).compares[0].slider, null);
});

test('planShots: an unequal compare is a usage error', () => {
  assert.throws(() => plan.planShots([T('a'), T('b')], { compare: [T('c')] }), (e) => e.code === 'usage');
});

test('list lines skip blanks and comments', () => {
  const lines = plan.parseListLines('﻿# pages\n\n https://a.test/ \r\n"b.html"\n  # no\nc.test');
  assert.deepEqual(lines.map((l) => l.text), ['https://a.test/', 'b.html', 'c.test']);
});

/* the network rule */

const pub = { page: { kind: 'public' }, offline: false, allowLocal: false };
const priv = { page: { kind: 'private' }, offline: false, allowLocal: false };
const file = (dir = '/site') => ({ page: { kind: 'local-file', dir }, offline: false, allowLocal: false });

test('private addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.1', '169.254.1.1', addr(100, 64, 0, 1), '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '[::1]', '224.0.0.1', 'not an ip']) assert.equal(plan.isPrivateAddress(ip), true, ip);
  for (const ip of [addr(8, 8, 8, 8), addr(172, 32, 0, 1), addr(1, 1, 1, 1), '2606:4700::1111']) assert.equal(plan.isPrivateAddress(ip), false, ip);
});

test('pageKind from the text alone', () => {
  assert.equal(plan.pageKind('http://localhost:3000/'), 'private');
  assert.equal(plan.pageKind('http://app.localhost/'), 'private');
  assert.equal(plan.pageKind('http://192.168.1.5/'), 'private');
  assert.equal(plan.pageKind('https://example.com/'), 'public');
  assert.equal(plan.pageKind('file:///a/b.html'), 'local-file');
});

test('a public page loads public things and its own data', () => {
  assert.equal(plan.requestVerdict('https://cdn.example.net/a.js', pub, false).allow, true);
  assert.equal(plan.requestVerdict('data:image/png;base64,AA', pub, false).allow, true);
  assert.equal(plan.requestVerdict('blob:https://x/1', pub, false).allow, true);
  assert.equal(plan.requestVerdict('wss://x.test/s', pub, false).allow, true);
});

test('a public page never reaches inward, by any route', () => {
  assert.equal(plan.requestVerdict('http://127.0.0.1:9/x', pub, true).allow, false);
  assert.equal(plan.requestVerdict('http://intranet.corp/x', pub, true).allow, false);
  assert.equal(plan.requestVerdict('ws://localhost:9/x', pub, true).allow, false);
  assert.equal(plan.requestVerdict('file:///etc/passwd', pub, false).allow, false);
});

test('the person\'s own local page may reach its own network', () => {
  assert.equal(plan.requestVerdict('http://localhost:3000/api', priv, true).allow, true);
  assert.equal(plan.requestVerdict('https://fonts.example.net/f.css', priv, false).allow, true);
  assert.equal(plan.requestVerdict('file:///etc/passwd', priv, false).allow, false);
});

test('a local file reads its folder, not elsewhere, and not the network around it unless allowed', () => {
  assert.equal(plan.requestVerdict('file:///site/a.css', file(), false).allow, true);
  assert.equal(plan.requestVerdict('file:///site/sub/a.css', file(), false).allow, true);
  assert.equal(plan.requestVerdict('file:///site2/a.css', file(), false).allow, false);
  assert.equal(plan.requestVerdict('file:///site/../etc/x', file(), false).allow, false);
  assert.equal(plan.requestVerdict('file:///etc/passwd', file(), false).allow, false);
  assert.equal(plan.requestVerdict('http://127.0.0.1:9/x', file(), true).allow, false);
  assert.equal(plan.requestVerdict('http://127.0.0.1:9/x', { ...file(), allowLocal: true }, true).allow, true);
  assert.equal(plan.requestVerdict('https://cdn.example.net/x', file(), false).allow, false, 'a local file loads nothing from the internet');
});

test('a local file loads a public host only when the person named it', () => {
  for (const u of ['https://example.net/x.png', 'http://tracker.test/p.gif', 'wss://x.test/s']) {
    assert.equal(plan.requestVerdict(u, file(), false).allow, false, u);
    assert.equal(plan.requestVerdict(u, { ...file(), allow: [] }, false).allow, false, u);
  }
  const named = { ...file(), allow: ['cdn.example.net'] };
  assert.equal(plan.requestVerdict('https://cdn.example.net/x', named, false).allow, true);
  assert.equal(plan.requestVerdict('https://a.cdn.example.net/x', named, false).allow, true);
  assert.equal(plan.requestVerdict('https://other.example.net/x', named, false).allow, false);
  assert.equal(plan.requestVerdict('http://127.0.0.1:9/x', { ...named, allowLocal: true }, true).allow, true);
});

test('offline refuses every public address and keeps local ones', () => {
  assert.equal(plan.requestVerdict('https://cdn.example.net/x', { ...pub, offline: true }, false).allow, false);
  assert.equal(plan.requestVerdict('http://127.0.0.1:3000/x', { ...priv, offline: true }, true).allow, true);
  assert.equal(plan.requestVerdict('file:///site/a.css', { ...file(), offline: true }, false).allow, true);
});

test('other schemes and passwords are refused', () => {
  for (const u of ['ftp://a.test/x', 'chrome://settings', 'devtools://x', 'javascript:alert(1)', 'view-source:https://a.test/', 'not a url']) assert.equal(plan.requestVerdict(u, priv, false).allow, false, u);
  assert.equal(plan.requestVerdict('https://user:pw@a.test/', pub, false).allow, false);
});

test('text from a page is made safe for a terminal and for pictures', () => {
  assert.equal(plan.shownText('a\u001b[31mb\nc '), 'a\\u001b[31mb\\nc\\u2028');
  const svg = plan.contactSheetSvg([{ uri: 'asset:c0', width: 100, height: 200, label: '<script>x</script>\u001b' }], {}).svg;
  assert.ok(!svg.includes('<script>') && !svg.includes('\u001b'));
});

test('the pictures built from shots carry plain labels and no network', () => {
  const c = plan.compareSvg({ before: { uri: 'asset:before', width: 100, height: 200 }, after: { uri: 'asset:after', width: 100, height: 300 } });
  assert.equal(c.width, 224);
  assert.equal(c.height, 336);
  const sheet = plan.contactSheetSvg(Array.from({ length: 5 }, (_, i) => ({ uri: `asset:c${i}`, width: 390, height: 844, label: `p${i}` })), { columns: 3 });
  assert.ok(sheet.width > 900 && sheet.height > 800);
  const html = plan.sliderHtml({ before: { uri: 'data:image/png;base64,AA', width: 10, height: 10 }, after: { uri: 'data:image/png;base64,BB', width: 10, height: 10 } });
  assert.ok(!/https?:\/\//.test(html), 'a slider page has no outside address');
  assert.ok(html.includes('type="range"'));
});

/* the switches: the narrow network, and the folder name */

test('switch network: with a list, a public page loads from its own host and the list, and nothing else', () => {
  const narrow = { page: { kind: 'public' }, offline: false, allowLocal: false, allow: ['cdn.example.net'], pageHost: 'shop.example' };
  assert.equal(plan.requestVerdict('https://shop.example/app.js', narrow, false).allow, true, 'its own host');
  assert.equal(plan.requestVerdict('https://cdn.example.net/a.js', narrow, false).allow, true, 'on the list');
  assert.equal(plan.requestVerdict('https://img.cdn.example.net/a.png', narrow, false).allow, true, 'under a host on the list');
  const refused = plan.requestVerdict('https://tracker.example.org/t.js', narrow, false);
  assert.equal(refused.allow, false);
  assert.match(refused.reason, /not on the allowed list/);
  assert.equal(plan.requestVerdict('https://notcdn.example.net.evil.test/a.js', narrow, false).allow, false, 'a lookalike');
  assert.equal(plan.requestVerdict('https://elsewhere.example/', narrow, false, { mainFrame: true }).allow, true, 'a redirect of the page itself is the person\'s own');
  assert.equal(plan.requestVerdict('data:image/png;base64,AA', narrow, false).allow, true);
  // the other side: no list, or an empty one, is the built rule
  for (const ctx of [pub, { ...pub, allow: [] }]) assert.equal(plan.requestVerdict('https://tracker.example.org/t.js', ctx, false).allow, true);
  // and the inward rule still holds on top of it
  assert.equal(plan.requestVerdict('http://127.0.0.1:9/x', narrow, true).allow, false);
});

test('switch network: parseAllow reads hosts, takes the wrong ones to a plain sentence', () => {
  assert.deepEqual(plan.parseAllow(['cdn.example.net, Fonts.Example.org', 'https://img.example.com/x?y', '*.static.example.net', 'cdn.example.net']), ['cdn.example.net', 'fonts.example.org', 'img.example.com', 'static.example.net']);
  assert.deepEqual(plan.parseAllow([]), []);
  assert.throws(() => plan.parseAllow(['not a host']), /not a host name/);
});

test('switch folder name: shots by default, family beside a local page, " 2" when taken', () => {
  assert.equal(plan.outputFolderName('shots', '/a/b/home.html'), 'shots');
  assert.equal(plan.outputFolderName(undefined, '/a/b/home.html'), 'shots');
  assert.equal(plan.outputFolderName('family', '/a/b/home.html'), 'home (shots)');
  assert.equal(plan.outputFolderName('family', 'C:\\site\\pages.txt'), 'pages (shots)');
  assert.equal(plan.outputFolderName('family', '/a/mysite/index.html'), 'mysite (shots)');
  assert.equal(plan.outputFolderName('family', 'https://example.com/x'), 'shots');
  assert.equal(plan.outputFolderName('family', 'example.com/x'), 'shots');
  assert.equal(plan.outputFolderName('family', 'localhost:3000'), 'shots');
  assert.equal(plan.outputFolderName('family', '-'), 'shots');
  assert.equal(plan.outputFolderName('family', ''), 'shots');
  const taken = new Set(['home (shots)', 'home (shots) 2']);
  assert.equal(plan.freeName('home (shots)', (n) => taken.has(n)), 'home (shots) 3');
  assert.equal(plan.freeName('fresh', (n) => taken.has(n)), 'fresh');
});

test('switches.js holds the defaults the window and the command line start from', () => {
  const sw = require('../src/switches.js');
  assert.equal(sw.NETWORK, 'inward-rule');
  assert.equal(sw.OFFLINE, false);
  assert.equal(sw.FOLDER_NAMING, 'shots');
  assert.deepEqual(sw.FOLDER_NAMINGS, ['shots', 'family']);
});

test('the Done count is only what this run saved: the earlier before pictures are not counted', () => {
  const view = { shots: [{ file: 'a.png', pair: 'before' }, { file: 'a 2.png', pair: 'after' }, { file: 'b 2.png' }], composites: [{ file: 'a_compare.png' }] };
  assert.equal(plan.savedCount(view), 3);
  assert.equal(plan.savedCount({ shots: [{ file: 'a.png' }, { file: 'b.png' }], composites: [{ file: 's.png' }] }), 3);
  assert.equal(plan.savedCount({}), 0);
});

test('a file address with a host is refused, before any file is looked at', () => {
  for (const u of ['file://otherhost/C:/site/x.png', 'file://otherhost/site/x.png', 'file://evil.test/site/a.css', 'file://10.0.0.5/site/a.css', 'file://[::1]/site/a.css', 'file://user@otherhost/site/a.css']) {
    assert.equal(plan.fileUrlToPath(u), null, u);
    assert.equal(plan.requestVerdict(u, file(), false).allow, false, u);
    assert.equal(plan.requestVerdict(u, { page: { kind: 'local-file', dir: 'C:/site' }, allow: [] }, false).allow, false, u);
  }
  assert.equal(plan.fileUrlToPath('file:///site/a.css'), '/site/a.css');
  assert.equal(plan.fileUrlToPath('file://localhost/site/a.css'), '/site/a.css');
  assert.equal(plan.fileUrlToPath('file://LOCALHOST/site/a%20b.css'), '/site/a b.css');
  assert.equal(plan.fileUrlToPath('file:///C:/site/a.css'), 'C:/site/a.css');
  assert.equal(plan.requestVerdict('file://localhost/site/a.css', file(), false).allow, true);
  assert.equal(plan.requestVerdict('file://otherhost/C:/site/x.png', { page: { kind: 'local-file', dir: 'C:\\site' } }, false).allow, false);
});

test('a local page cannot send itself to the internet: its own navigation needs the host named too', () => {
  for (const u of ['https://example.net/', 'http://tracker.test/landing']) {
    assert.equal(plan.requestVerdict(u, file(), false, { mainFrame: true }).allow, false, u);
  }
  assert.equal(plan.requestVerdict('https://cdn.example.net/', { ...file(), allow: ['cdn.example.net'] }, false, { mainFrame: true }).allow, true);
  // A public page's own address is still its own.
  assert.equal(plan.requestVerdict('https://example.com/', pub, false, { mainFrame: true }).allow, true);
});

test('a file address that spells a network share with extra slashes is refused, before any file is looked at', () => {
  for (const u of ['file:////otherhost/share/x.png', 'file://///otherhost/share/x.png', 'file:///%5C%5Cotherhost/share/x.png', 'file:///%2F%2Fotherhost/share/x.png']) {
    assert.equal(plan.fileUrlToPath(u), null, u);
  }
  assert.equal(plan.fileUrlToPath('file:///C:/site/x.png'), 'C:/site/x.png');
  assert.equal(plan.fileUrlToPath('file:///srv/site/x.png'), '/srv/site/x.png');
});

test('--scroll takes a percent from 0 to 100 and refuses anything else in words', () => {
  assert.equal(plan.parseScroll('0'), 0);
  assert.equal(plan.parseScroll(' 25 '), 25);
  assert.equal(plan.parseScroll('50%'), 50);
  assert.equal(plan.parseScroll(100), 100);
  assert.equal(plan.parseScroll('33.5'), 33.5);
  for (const bad of ['', '  ', '-1', '101', 'half', 'NaN', '1e3', '5 0', null, undefined]) {
    assert.throws(() => plan.parseScroll(bad), (e) => e.code === 'usage' && /--scroll needs a number from 0 to 100/.test(e.message), String(bad));
  }
});

test('where on the page is one choice: a scroll does not go with the whole page or one part', () => {
  assert.equal(plan.checkWhere({}), true);
  assert.equal(plan.checkWhere({ full: true }), true);
  assert.equal(plan.checkWhere({ selector: '.card' }), true);
  assert.equal(plan.checkWhere({ full: true, selector: '.card' }), true, 'the old pair is not this rule\'s to refuse');
  assert.equal(plan.checkWhere({ scroll: 40 }), true);
  assert.throws(() => plan.checkWhere({ full: true, scroll: 40 }), (e) => e.code === 'usage' && /--scroll and --full/.test(e.message));
  assert.throws(() => plan.checkWhere({ selector: '.card', scroll: 40 }), (e) => e.code === 'usage' && /--scroll and --selector/.test(e.message));
  // Asked for at all counts, even at 0: the flag was given with a flag it does not go with.
  assert.throws(() => plan.checkWhere({ full: true, scroll: 0 }), /--scroll and --full/);
  assert.throws(() => plan.checkWhere({ selector: '.card', scroll: 0 }), /--scroll and --selector/);
  // No scroll asked for is null or undefined, and then nothing is refused.
  assert.equal(plan.checkWhere({ full: true, selector: '.a', scroll: null }), true);
});

test('waiting for something to appear is the same --wait-for, with the CSS only a value', () => {
  assert.equal(plan.waitForSelector('.chart canvas'), 'document.querySelector(".chart canvas") !== null');
  // A selector that tries to be script stays inside its string.
  const evil = '"); window.stolen = 1; ("';
  const expr = plan.waitForSelector(evil);
  assert.equal(expr, `document.querySelector(${JSON.stringify(evil)}) !== null`);
  let calls = 0;
  const run = new Function('document', `return ${expr};`);
  assert.equal(run({ querySelector: (s) => { calls++; assert.equal(s, evil); return null; } }), false);
  assert.equal(calls, 1);
  assert.doesNotThrow(() => new Function(`return !!(${expr});`));
});

/* --- browsers --- */

test('parseBrowsers: a list or a comma string, in the fixed order, no repeats, plain refusals', () => {
  assert.deepEqual(plan.parseBrowsers('webkit, chromium'), ['chromium', 'webkit']);
  assert.deepEqual(plan.parseBrowsers(['firefox', 'Firefox', 'chromium']), ['chromium', 'firefox']);
  assert.deepEqual(plan.parseBrowsers('chromium,firefox,webkit'), ['chromium', 'firefox', 'webkit']);
  assert.deepEqual(plan.parseBrowsers(' firefox ,'), ['firefox']);
  assert.throws(() => plan.parseBrowsers('chrome'), (e) => e.code === 'usage' && /"chrome" is not a browser/.test(e.message) && /chromium, firefox, webkit/.test(e.message));
  assert.throws(() => plan.parseBrowsers(''), (e) => e.code === 'usage' && /at least one browser/.test(e.message));
  assert.throws(() => plan.parseBrowsers([]), /at least one browser/);
  assert.deepEqual(plan.BROWSERS.map((b) => b.id), ['chromium', 'firefox', 'webkit']);
});

const tgt = (name) => ({ input: `${name}.html`, kind: 'file', file: `/x/${name}.html`, name });

test('no browser named: every name and field is as before, plus browser chromium', () => {
  const p = plan.planShots([tgt('a')], { sizes: ['phone'], schemes: 'both', full: true });
  assert.deepEqual(p.shots.map((s) => s.file), ['a_phone_light_full.png', 'a_phone_dark_full.png']);
  assert.ok(p.shots.every((s) => s.browser === 'chromium'));
  assert.deepEqual(p.browsers, ['chromium']);
  const one = plan.planShots([tgt('a')], { sizes: ['phone'], browsers: ['firefox'] });
  assert.deepEqual(one.shots.map((s) => [s.file, s.browser]), [['a_phone_light.png', 'firefox']]);
});

test('several browsers: loop is page, size, scheme, browser, and the browser joins the name after the scheme', () => {
  const p = plan.planShots([tgt('a'), tgt('b')], { sizes: ['phone', 'desktop'], schemes: 'both', browsers: 'webkit,chromium,firefox' });
  assert.equal(p.shots.length, 2 * 2 * 2 * 3);
  assert.deepEqual(p.shots.slice(0, 4).map((s) => s.file), ['a_phone_light_chromium.png', 'a_phone_light_firefox.png', 'a_phone_light_webkit.png', 'a_phone_dark_chromium.png']);
  assert.equal(p.shots[12].file, 'b_phone_light_chromium.png');
  assert.equal(plan.planShots([tgt('a')], { sizes: ['phone'], full: true, browsers: ['chromium', 'firefox'] }).shots[1].file, 'a_phone_light_firefox_full.png');
  assert.equal(plan.shotName({ name: 'a', size: 'phone', scheme: 'dark', full: false, browser: 'firefox' }), 'a_phone_dark_firefox.png');
  assert.equal(plan.shotName({ name: 'a', size: 'phone', scheme: 'dark', full: false }), 'a_phone_dark.png');
});

test('a compare pairs within one browser, and the browser is in every file name', () => {
  const p = plan.planShots([tgt('a')], { sizes: ['phone'], browsers: ['chromium', 'firefox'], compare: [tgt('b')], slider: true });
  assert.equal(p.compares.length, 2);
  for (const c of p.compares) {
    assert.equal(c.before.browser, c.after.browser);
    assert.equal(c.before.pair, 'before');
  }
  assert.deepEqual(p.compares.map((c) => c.compare), ['a_phone_light_chromium_compare.png', 'a_phone_light_firefox_compare.png']);
  assert.deepEqual(p.compares.map((c) => c.slider), ['a_phone_light_chromium_slider.html', 'a_phone_light_firefox_slider.html']);
  assert.deepEqual(p.shots.map((s) => s.file), ['a_before_phone_light_chromium.png', 'b_after_phone_light_chromium.png', 'a_before_phone_light_firefox.png', 'b_after_phone_light_firefox.png']);
  const single = plan.planShots([tgt('a')], { sizes: ['phone'], compare: [tgt('b')] });
  assert.equal(single.compares[0].compare, 'a_phone_light_compare.png');
});
