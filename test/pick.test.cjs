'use strict';

/* Picking a part of a page: the selector builder and the two questions, against a small stand-in
   page (no browser).   node test/pick.test.cjs */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const pick = require('../src/pick.js');

/* --- a stand-in page: elements with a tag, an id, classes and children, and the few selectors the builder writes ---- */

function el(tag, { id = '', cls = [], kids = [] } = {}) {
  const n = { nodeType: 1, tagName: tag.toUpperCase(), id, classList: Object.assign([...cls], { contains: (c) => cls.includes(c) }), children: kids, parentElement: null };
  for (const k of kids) k.parentElement = n;
  return n;
}

function page(root) {
  const all = [];
  (function walk(n) { all.push(n); n.children.forEach(walk); })(root);
  const unesc = (s) => s.replace(/\\3(\d) /g, '$1').replace(/\\(.)/g, '$1');
  // "a > b > c": each part is tag.class.class, #id, or tag:nth-of-type(n); every part but the last must be the parent of the next.
  const matchPart = (n, part) => {
    const m = /^(?:([a-z0-9]+))?((?:\.(?:\\.|[^.#:\s])+)*)(?:#((?:\\.|[^.#:\s])+))?(?::nth-of-type\((\d+)\))?$/i.exec(part);
    if (!m) throw new SyntaxError(`not a selector: ${part}`);
    const [, tag, classes, id, nth] = m;
    if (tag && n.tagName !== tag.toUpperCase()) return false;
    if (id && n.id !== unesc(id)) return false;
    for (const c of (classes || '').split('.').filter(Boolean)) if (!n.classList.contains(unesc(c))) return false;
    if (nth) {
      const same = n.parentElement ? n.parentElement.children.filter((x) => x.tagName === n.tagName) : [n];
      if (same.indexOf(n) + 1 !== Number(nth)) return false;
    }
    return true;
  };
  const matches = (n, selector) => {
    const parts = selector.split(' > ');
    let node = n;
    for (let i = parts.length - 1; i >= 0; i--) {
      if (!node || !matchPart(node, parts[i])) return false;
      node = node.parentElement;
    }
    return true;
  };
  const doc = { documentElement: root, querySelectorAll: (s) => all.filter((n) => matches(n, s)) };
  return { doc, all };
}

const site = () => {
  const cards = [0, 1, 2].map((i) => el('div', { cls: ['card', 'tall'], kids: [el('h2'), el('a', { cls: ['buy'] }), el('p', { cls: ['note'] })] }));
  const odd = el('div', { cls: ['card', 'tall'], kids: [el('span', { id: 'only', cls: [] })] });
  const list = el('ul', { id: 'menu', kids: [el('li', { kids: [el('a')] }), el('li', { kids: [el('a')] }), el('li', { cls: ['css-9f8a7b6c5d'], kids: [el('a')] })] });
  const spare = el('ul', { kids: [1, 2, 3].map(() => el('li', { kids: [el('a')] })) });
  const main = el('main', { cls: ['content'], kids: [...cards, odd, spare] });
  const body = el('body', { kids: [el('header', { id: 'top', kids: [list]}), main, el('footer', { id: 'x1234567' })] });
  const html = el('html', { kids: [el('head'), body] });
  return { html, cards, odd, list, main, body };
};

test('an id the person chose is the whole selector', () => {
  const s = site(); const { doc } = page(s.html);
  assert.equal(pick.selectorFor(s.list, doc), '#menu');
  assert.equal(pick.selectorFor(s.odd.children[0], doc), '#only');
});

test('a made-up id is passed over, and the path is as short as it can be and still unique', () => {
  const s = site(); const { doc } = page(s.html);
  const footer = s.body.children[2];
  const got = pick.selectorFor(footer, doc);
  assert.equal(got, 'footer');
  assert.equal(doc.querySelectorAll(got).length, 1);
  // Under an id: the id and the way down from it.
  const link = s.list.children[1].children[0];
  const sel = pick.selectorFor(link, doc);
  assert.equal(sel, '#menu > li:nth-of-type(2) > a');
  assert.deepEqual(doc.querySelectorAll(sel), [link]);
});

test('look-alike children get :nth-of-type, and a class that is made by a tool is left out', () => {
  const s = site(); const { doc } = page(s.html);
  const third = s.list.children[2];
  assert.equal(pick.selectorFor(third, doc), '#menu > li:nth-of-type(3)');
  const buy = s.cards[1].children[1];
  const sel = pick.selectorFor(buy, doc);
  assert.deepEqual(doc.querySelectorAll(sel), [buy]);
  assert.match(sel, /nth-of-type\(2\)/);
  // The one thing that has a class of its own and is alone of its kind needs no path.
  const h = el('main', { kids: [el('section', { cls: ['hero'] }), el('section', { cls: ['grid'] })] });
  const p = page(el('html', { kids: [el('body', { kids: [h] })] }));
  assert.equal(pick.selectorFor(h.children[1], p.doc), 'section.grid');
});

test('every element of the page gets a selector that finds exactly it', () => {
  const s = site(); const { doc, all } = page(s.html);
  for (const n of all) {
    const sel = pick.selectorFor(n, doc);
    assert.deepEqual(doc.querySelectorAll(sel), [n], `${n.tagName} ${sel}`);
  }
});

test('a name with odd characters is escaped, never written raw', () => {
  const odd = el('div', { cls: ['md:flex', '2col'], kids: [] });
  const other = el('div', { cls: ['x'] });
  const html = el('html', { kids: [el('body', { kids: [odd, other] })] });
  const { doc } = page(html);
  const sel = pick.selectorFor(odd, doc);
  assert.ok(sel.includes('md\\:flex'), sel);
  assert.ok(sel.includes('\\32 col') || sel.includes('\\3'), sel);
  assert.ok(!/[:]flex/.test(sel.replace(/\\:/g, '')), sel);
});

test('the question for a point scrolls to it, asks, and answers with the selector and the box', () => {
  const s = site(); const { doc } = page(s.html);
  const target = s.cards[2].children[1];
  const asked = [];
  const win = {
    innerWidth: 1000, innerHeight: 600, scrollX: 0, scrollY: 0,
    scrollTo(at) { this.scrollY = at.top; asked.push(['scrollTo', at.top, at.behavior]); },
  };
  doc.elementFromPoint = (x, y) => { asked.push(['at', x, y]); return target; };
  target.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 40 });
  const got = pick.inspectPoint(pick.selectorFor, win, doc, 50, 1500);
  assert.deepEqual(asked, [['scrollTo', 1200, 'instant'], ['at', 50, 300]]);
  assert.deepEqual(got.rect, { x: 10, y: 1220, width: 100, height: 40 });
  assert.equal(got.count, 1);
  assert.deepEqual(doc.querySelectorAll(got.selector), [target]);
  // Nothing there.
  doc.elementFromPoint = () => null;
  assert.deepEqual(pick.inspectPoint(pick.selectorFor, win, doc, 5000, 5), { none: true });
});

test('a typed selector: not CSS, nothing, or how many and where the first is', () => {
  const s = site(); const { doc } = page(s.html);
  const win = { scrollX: 0, scrollY: 100 };
  for (const n of doc.querySelectorAll('div.card')) n.getBoundingClientRect = () => ({ left: 1, top: 2, width: 3, height: 4 });
  assert.deepEqual(pick.inspectSelector(win, doc, 'div['), { bad: true });
  assert.deepEqual(pick.inspectSelector(win, doc, 'section'), { count: 0 });
  assert.deepEqual(pick.inspectSelector(win, doc, 'div.card'), { count: 4, rect: { x: 1, y: 102, width: 3, height: 4 } });
});

test('the page is sent source text, and what a person typed goes in only as a JSON value', () => {
  const evil = '"); throw new Error("ran"); ("';
  const expr = pick.expressionFor({ kind: 'selector', css: evil });
  assert.ok(expr.endsWith(`(window, document, ${JSON.stringify(evil)})`));
  assert.doesNotThrow(() => new Function(`return ${expr};`));
  const point = pick.expressionFor({ kind: 'point', x: 12.5, y: 300 });
  assert.ok(point.includes('document, 12.5, 300)'));
  assert.doesNotThrow(() => new Function(`return ${point};`));
  // Numbers that are not numbers do not become code either.
  assert.ok(pick.expressionFor({ kind: 'point', x: 'alert(1)', y: 0 }).includes('document, null, 0)'));
  assert.throws(() => pick.expressionFor({ kind: 'run', code: 'alert(1)' }));
  // The pieces carry everything they use: run against a stand-in as plain text, they still work.
  const s = site(); const { doc } = page(s.html);
  const run = new Function('window', 'document', `return ${pick.expressionFor({ kind: 'selector', css: '#menu' })};`);
  doc.querySelectorAll('#menu')[0].getBoundingClientRect = () => ({ left: 0, top: 0, width: 5, height: 5 });
  assert.equal(run({ scrollX: 0, scrollY: 0 }, doc).count, 1);
});
