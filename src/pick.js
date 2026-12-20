'use strict';

/*
 * Just Shots, picking a part of a page by pointing at it: the short, unique
 * CSS selector for an element, and the two questions the window asks of a page
 * (what is at this point, and what does this selector match). Pure: they take
 * the document they are given, so the tests run them against a stand-in and
 * the shooter runs the very same text inside the page (shoot-electron.cjs
 * sends each function's source, which is why each one is self-contained and
 * refers to nothing outside itself).
 */

/**
 * A short CSS selector that matches exactly this element in `doc`. An id that
 * looks chosen by a person comes first, then the element's own tag and its
 * steadier classes, then the same for its parents one at a time until the
 * path is unique, with :nth-of-type where a parent has look-alike children.
 * Classes and ids that look made by a tool (long digit runs, hashes) are left out.
 */
function selectorFor(el, doc) {
  const count = (s) => { try { return doc.querySelectorAll(s).length; } catch (e) { return -1; } };
  const esc = (s) => String(s)
    .replace(/[^a-zA-Z0-9_\u00a0-\uffff-]/g, (c) => `\\${c}`)
    .replace(/^(-?)(\d)/, (m, dash, d) => `${dash}\\3${d} `);
  const steady = (s) => s.length > 0 && s.length <= 40 && !/\d{4,}|[0-9a-f]{8,}/i.test(s) && !/^(css|sc|jsx|svelte|astro|ember|ng)-/i.test(s) && !/^(is|has)-/.test(s)
    && !/^(active|open|opened|show|shown|hover|focus|focused|selected|current|visible|hidden|loaded|loading)$/i.test(s);
  const classesOf = (n) => Array.from(n.classList || []).filter(steady).slice(0, 2);
  const segment = (n) => {
    const tag = n.tagName.toLowerCase();
    const cls = classesOf(n);
    const parent = n.parentElement;
    const own = tag + cls.map((c) => `.${esc(c)}`).join('');
    if (!parent) return own;
    const same = Array.from(parent.children).filter((c) => c.tagName === n.tagName);
    const alike = same.filter((c) => cls.every((k) => c.classList && c.classList.contains(k)));
    return alike.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : own;
  };
  if (el.id && steady(el.id)) {
    const only = `#${esc(el.id)}`;
    if (count(only) === 1) return only;
  }
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1) {
    if (node !== el && node.id && steady(node.id) && count(`#${esc(node.id)}`) === 1) {
      parts.unshift(`#${esc(node.id)}`);
      break;
    }
    parts.unshift(segment(node));
    const path = parts.join(' > ');
    if (count(path) === 1) return path;
    if (node === doc.documentElement) break;
    node = node.parentElement;
  }
  return parts.join(' > ');
}

/**
 * The element at a point on the page (x across, y down, in page pixels), as { selector, count, rect },
 * or { none: true } when there is nothing there. The page is scrolled so the point is on screen first,
 * because only what is on screen can be pointed at, and at once: a page that asks for smooth scrolling would
 * otherwise still be at the top when the question is put, and the point would land on whatever is there.
 * `win` and `doc` are the page's own.
 */
function inspectPoint(build, win, doc, x, y) {
  const top = Math.max(0, Math.round(y - win.innerHeight / 2));
  win.scrollTo({ top, left: 0, behavior: 'instant' });
  const el = doc.elementFromPoint(Math.min(Math.max(0, x), win.innerWidth - 1), Math.min(Math.max(0, y - win.scrollY), win.innerHeight - 1));
  if (!el) return { none: true };
  const selector = build(el, doc);
  let count = 0;
  try { count = doc.querySelectorAll(selector).length; } catch (e) { count = 0; }
  const b = el.getBoundingClientRect();
  return { selector, count, rect: { x: b.left + win.scrollX, y: b.top + win.scrollY, width: b.width, height: b.height } };
}

/**
 * What a typed selector finds on the page: { bad: true } when it is not CSS, else how many things match and
 * where the first one is (the one a shot would take).
 */
function inspectSelector(win, doc, css) {
  let list;
  try { list = doc.querySelectorAll(css); } catch (e) { return { bad: true }; }
  if (!list.length) return { count: 0 };
  const b = list[0].getBoundingClientRect();
  return { count: list.length, rect: { x: b.left + win.scrollX, y: b.top + win.scrollY, width: b.width, height: b.height } };
}

/**
 * The expression to run in the page for a question. The pieces are sent as source text and the person's
 * numbers and CSS go in through JSON.stringify, so a selector is only ever a value, never part of the script.
 */
function expressionFor(question) {
  if (question && question.kind === 'point') {
    return `(() => { const selectorFor = ${selectorFor.toString()}; return (${inspectPoint.toString()})(selectorFor, window, document, ${JSON.stringify(Number(question.x))}, ${JSON.stringify(Number(question.y))}); })()`;
  }
  if (question && question.kind === 'selector') {
    return `(${inspectSelector.toString()})(window, document, ${JSON.stringify(String(question.css))})`;
  }
  throw new Error('Not a question the page can be asked.');
}

module.exports = { selectorFor, inspectPoint, inspectSelector, expressionFor };
