'use strict';

/*
 * Picking a part by clicking the picture: a point on the whole-page picture must reach the element that is
 * there. A page shaped like the demo (a header, then main holding a heading, a line and a big picture),
 * with and without smooth scrolling, asked through the real hidden browser.
 *   node test/pickpoint.test.cjs
 */

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const plan = require('../src/plan.js');
const { create, findElectron } = require('../src/shooter-proc.cjs');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justshots-pickpoint-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const real = findElectron() ? test : test.skip;

const demo = (extra) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Beach Day</title><style>
body{margin:0;font:16px/1.4 sans-serif}${extra}
header{height:80px;background:#246;color:#fff;padding:0 20px;display:flex;align-items:center}
main{display:block;padding:20px}
h1{margin:0 0 12px;font-size:40px}
p{margin:0 0 20px}
.sea{position:relative;height:1500px;background:linear-gradient(#8cf,#fc8)}
.buoy{position:absolute;left:40px;top:1000px;width:200px;height:60px;background:#f60}
footer{height:120px;background:#333;color:#fff;padding:20px}
</style></head><body><header>Beach Day</header><main><h1>A day at the beach</h1><p>Sun, sand and a long swim.</p><div class="sea"><span class="buoy">Buoy</span></div></main><footer>The end</footer></body></html>`;

function job(file, inspect, size) {
  return {
    id: 'ask', target: { kind: 'file', url: null, file }, size: plan.parseSize(size), scheme: 'light', full: inspect.kind === 'preview',
    waitMs: 15000, delayMs: 0, offline: true, allowLocal: false, allow: [], root: null,
    selector: null, scroll: 0, waitFor: null, storage: null, session: null, stateOrigin: '', mark: null, inspect,
  };
}

for (const [name, css, size] of [
  ['plain scrolling', '', 'desktop'],
  ['a phone', '', 'phone'],
  ['a tablet', '', 'tablet'],
  ['smooth scrolling', 'html{scroll-behavior:smooth}', 'desktop'],
  ['smooth scrolling and a sticky header', 'html{scroll-behavior:smooth}header{position:sticky;top:0}', 'desktop'],
]) {
  real(`a click on the picture reaches the element there (${name})`, { timeout: 180000 }, async () => {
    const file = path.join(dir, `${name.replace(/\W+/g, '-')}.html`);
    fs.writeFileSync(file, demo(css));
    const shooter = create({ version: '0' });
    try {
      const ask = async (inspect) => shooter.shoot(job(file, inspect, size));
      const pic = await ask({ kind: 'preview' });
      assert.ok(pic.cssHeight > 1700, 'the whole page is in the picture');
      for (const [css, tag] of [['h1', 'h1'], ['p', 'p'], ['.sea', 'div'], ['.buoy', 'span'], ['footer', 'footer']]) {
        const box = (await ask({ kind: 'selector', css })).inspect.rect;
        // The middle of the element, as a click on the picture is scaled to page pixels.
        const got = (await ask({ kind: 'point', x: box.x + Math.min(box.width, 200) / 2, y: box.y + box.height / 2 })).inspect;
        assert.equal(got.count, 1, `${css}: one match`);
        assert.ok(got.selector === css || got.selector.endsWith(` > ${tag}`) || got.selector.startsWith(`${tag}.`) || got.selector.startsWith(`${tag}:`), `${css}: picked ${got.selector}`);
        assert.equal(Math.round(got.rect.y), Math.round(box.y), `${css}: its own box`);
      }
    } finally { await shooter.close(); }
  });
}
