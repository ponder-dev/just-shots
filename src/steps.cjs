'use strict';

/*
 * What is done to a page before its picture is taken: parts hidden, things clicked and typed into,
 * signing in. Both shooters use this. It loads no page itself: the shooter hands in a driver,
 *
 *   evaluate(expression)        the value the expression has in the page
 *   click(found) / tap(found)   found = { selector, index, x, y }, the element and its middle
 *   insertText(text), press(key), moveAway()
 *   settle(ms)                  wait for what a step started: a new page, requests
 *   sleep(ms)
 */

const plan = require('./plan.js');

const say = () => plan.words();
const fail = (code, message) => Object.assign(new Error(message), { code });
const shown = (selector) => plan.shownText(selector).slice(0, 200);

/** Hide every match, now and for anything that appears later. The answer names a selector the page cannot use. */
function hideExpression(selectors) {
  return `(() => { const sheet = new CSSStyleSheet(); for (const s of ${JSON.stringify(selectors)}) { try { document.querySelector(s); sheet.insertRule(s + ' { display: none !important; }', sheet.cssRules.length); } catch (e) { return { bad: s }; } } document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; return {}; })()`;
}

async function hide(driver, selectors) {
  if (!selectors || !selectors.length) return;
  const got = await driver.evaluate(hideExpression(selectors));
  if (got && got.bad) throw fail('bad-selector', say().t('{selector} is not a CSS selector this page can use.', { selector: shown(got.bad) }));
}

// The first match that can be seen. For a click it must also be the thing on top, and not disabled.
function findExpression(selector, clickable) {
  return `(() => { let all; try { all = document.querySelectorAll(${JSON.stringify(selector)}); } catch (e) { return { bad: true }; }
    let why = 'none';
    for (let index = 0; index < all.length; index++) {
      const el = all[index];
      let b = el.getBoundingClientRect();
      if (b.width < 1 || b.height < 1 || getComputedStyle(el).visibility === 'hidden') continue;
      if (b.bottom <= 0 || b.top >= innerHeight || b.right <= 0 || b.left >= innerWidth) { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); b = el.getBoundingClientRect(); }
      const cx = b.left + b.width / 2; const cy = b.top + b.height / 2;
      if (${clickable ? 'true' : 'false'}) {
        if (el.disabled) { why = 'disabled'; continue; }
        const top = el.getRootNode().elementFromPoint ? el.getRootNode().elementFromPoint(cx, cy) : null;
        if (top && top !== el && !el.contains(top) && !top.contains(el) && !(top.closest('label') && top.closest('label').control === el)) { why = 'covered'; continue; }
      }
      return { index, x: cx, y: cy };
    }
    return { why }; })()`;
}

// Wait, up to the time allowed, for something a step can act on.
async function find(driver, selector, waitMs, clickable) {
  const until = Date.now() + waitMs;
  let why = 'none';
  for (;;) {
    let got = null;
    // A page that is on its way somewhere else answers nothing for a moment: ask again.
    try { got = await driver.evaluate(findExpression(selector, clickable)); } catch (e) { if (e && e.code) throw e; }
    if (got && got.bad) throw fail('bad-selector', say().t('{selector} is not a CSS selector this page can use.', { selector: shown(selector) }));
    if (got && got.index !== undefined) return { ...got, selector };
    if (got && got.why) why = got.why;
    if (Date.now() >= until) break;
    await driver.sleep(100);
  }
  const vars = { selector: shown(selector), seconds: Math.round(waitMs / 1000) };
  if (why === 'covered') throw fail('step-failed', say().t('{selector} stayed under something else for {seconds} seconds, so it could not be clicked. --hide can take what is on top out of the way.', vars));
  if (why === 'disabled') throw fail('step-failed', say().t('{selector} stayed disabled for {seconds} seconds, so it could not be clicked.', vars));
  throw fail('no-match', say().t('Nothing to see on this page matched {selector} within {seconds} seconds.', vars));
}

// True of an element that has the cursor and will take what is typed. A disabled or read-only field,
// or one that hands the cursor to something else, does not: typing would land elsewhere or nowhere.
const TAKES_TYPING = `(el) => el.getRootNode().activeElement === el && !el.matches(':disabled') && !el.readOnly`;

// Puts the cursor in the field with what is there selected, so typing replaces it. A date, colour or
// slider cannot be typed into, so its value is set and the page told.
function focusExpression(found, text) {
  return `(() => { const el = document.querySelectorAll(${JSON.stringify(found.selector)})[${Number(found.index)}]; if (!el) return 'no';
    const takes = ${TAKES_TYPING};
    el.focus();
    if (el.tagName === 'INPUT' && /^(date|time|datetime-local|month|week|color|range)$/.test(el.type)) {
      if (!takes(el)) return 'no';
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)});
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return 'set';
    }
    if ((el.tagName === 'INPUT' && !/^(button|submit|reset|checkbox|radio|file|image)$/.test(el.type)) || el.tagName === 'TEXTAREA') { el.select(); return takes(el) ? 'type' : 'no'; }
    if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return takes(el) ? 'type' : 'no'; }
    return 'no'; })()`;
}

async function fill(driver, selector, text, waitMs) {
  const found = await find(driver, selector, waitMs, false);
  let how = await driver.evaluate(focusExpression(found, text));
  // Asked once more just before typing: a page may move the cursor a moment after giving it.
  if (how === 'type' && !(await driver.evaluate(`(() => { const el = document.querySelectorAll(${JSON.stringify(found.selector)})[${Number(found.index)}]; return !!el && (${TAKES_TYPING})(el); })()`))) how = 'no';
  if (how === 'no') throw fail('step-failed', say().t('{selector} is not something that can be typed into.', { selector: shown(selector) }));
  if (how === 'type') { if (text) await driver.insertText(text); else await driver.press('Delete'); }
}

// No focus ring, no caret, no hover, and the page back at its top: the picture is of the page, not of the steps.
const REST = `(() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; if (a && a.blur) a.blur(); window.scrollTo(0, 0); })()`;

async function runSteps(driver, steps, waitMs) {
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    try {
      if (step.do === 'press') await driver.press(step.key);
      else if (step.do === 'fill') await fill(driver, step.selector, step.text, waitMs);
      else await driver[step.do](await find(driver, step.selector, waitMs, true));
    } catch (e) {
      if (e && (e.code === 'no-match' || e.code === 'bad-selector' || e.code === 'step-failed')) throw fail(e.code, say().t('Step {n} ({kind}): {why}', { n: i + 1, kind: step.do, why: e.message }));
      throw e;
    }
    await driver.settle(waitMs);
  }
  await driver.moveAway();
  await driver.evaluate(REST);
  await driver.settle(waitMs);
}

// The sign-in form as it was: a field that was filled still shows, with the button or as a password box.
const formShowing = (login) => `(() => { const seen = (s) => Array.from(document.querySelectorAll(s)).find((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }); const button = seen(${JSON.stringify(login.submit)}); return ${JSON.stringify(login.fields.map((f) => f.selector))}.some((s) => { const e = seen(s); return !!e && (!!button || e.type === 'password'); }); })()`;

// What answered the sign-in once its button was pressed. When a page's own script sends it, this is the
// only sign of a refusal or of an answer still to come: the form may be gone either way.
function sentLog(login, sameSite) {
  const values = login.fields.map((f) => f.value);
  const list = new Map();
  let on = false;
  const holds = (text) => plan.scrubSecrets(text, values) !== text;
  const site = (u) => { try { return new URL(u).origin; } catch (e) { return ''; } };
  return {
    start() { on = true; },
    // A request that carries what was typed, or else one that sends something to the login page's site.
    started(id, method, url, body) {
      if (!on || list.has(id)) return; // a redirect keeps the request's number: its first form is judged
      const typed = holds(String(body || '')) || holds(String(url).replace(/^[^?]*/, ''));
      if (typed || (!/^(GET|HEAD|OPTIONS)$/.test(method) && sameSite(site(url), site(login.url)))) list.set(id, { typed, done: false, status: 0 });
    },
    answered(id, status) { const r = list.get(id); if (r) { r.done = true; r.status = r.status || status || 0; } },
    // Judged by those that carried what was typed, else by the first that sent something. One of them
    // answered well is enough: a page may ask again after a refusal.
    verdict() {
      const all = [...list.values()];
      const judged = all.some((r) => r.typed) ? all.filter((r) => r.typed) : all.slice(0, 1);
      if (judged.some((r) => r.status > 0 && r.status < 400)) return {};
      if (judged.some((r) => !r.done)) return { pending: true };
      const bad = judged.filter((r) => r.status >= 400).pop();
      return bad ? { status: bad.status } : {};
    },
  };
}

/**
 * Open the login page, type each field, press submit, wait. From the shooter: open() loads the login page,
 * check() throws when what is showing was refused or answered an error, sameSite(a, b) compares origins,
 * sent is this file's sentLog, which the shooter tells of every request.
 */
async function signIn(driver, login, waitMs, { open, check, sameSite, sent }) {
  let pressed = 0;
  try {
    await open();
    await driver.settle(waitMs);
    for (let i = 0; i <= login.fields.length; i++) {
      const field = login.fields[i];
      const found = await find(driver, field ? field.selector : login.submit, waitMs, !field);
      // Asked just before each thing is typed or sent: a page that moved elsewhere gets nothing.
      if (!sameSite(await driver.evaluate('location.origin'), new URL(login.url).origin)) throw fail('login-failed', say().t('The login page went on to another address, so nothing more was typed there.'));
      if (field) await fill(driver, found.selector, field.value, waitMs);
      else { sent.start(); pressed = Date.now(); await driver.click(found); }
    }
    await driver.settle(waitMs);
    check();
    if (login.waitFor) { await find(driver, login.waitFor, waitMs, false); return true; }
    // With no sign named, a form that is still there is all that can be seen: then it is not called signed in.
    const showing = () => driver.evaluate(formShowing(login)).catch((e) => { if (e && e.code) throw e; return true; });
    if (await showing()) return false;
    // The form is gone. A page's own script may still be waiting for the answer, or have been refused.
    let said = sent.verdict();
    const waited = !!said.pending;
    for (; said.pending && Date.now() < pressed + waitMs; said = sent.verdict()) await driver.sleep(100);
    if (said.pending) throw fail('load-failed', say().t('It took too long to answer.'));
    if (said.status) throw fail('http-status', say().t('The page answered {status}.', { status: said.status }));
    if (!waited) return true;
    await driver.settle(waitMs);
    check();
    return !(await showing());
  } catch (e) {
    if (!e || !e.code || e.code === 'cancelled' || e.code === 'capture-failed') throw e;
    throw fail('login-failed', say().t('Signing in did not work. {why}', { why: e.message }));
  }
}

// The colour at the top of what is on screen, for the status bar drawn above it.
const TOP_COLOR = `(() => { try {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
  for (const el of document.elementsFromPoint(Math.floor(innerWidth / 2), 1)) {
    g.clearRect(0, 0, 1, 1); g.fillStyle = getComputedStyle(el).backgroundColor; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data;
    if (d[3] >= 230) return 'rgb(' + d[0] + ', ' + d[1] + ', ' + d[2] + ')';
  }
  const scheme = getComputedStyle(document.documentElement).colorScheme || '';
  return /dark/.test(scheme) && (matchMedia('(prefers-color-scheme: dark)').matches || !/light/.test(scheme)) ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)';
} catch (e) { return null; } })()`;

// An SVG file shot at a size is fitted to it, whole and in the middle, whatever size it names for itself.
const FIT_SVG = `(() => { const s = document.documentElement; if (!s || s.localName !== 'svg') return false;
  if (!s.getAttribute('viewBox')) { const w = s.width.baseVal; const h = s.height.baseVal; if (w.unitType !== 2 && h.unitType !== 2 && w.value && h.value) s.setAttribute('viewBox', '0 0 ' + w.value + ' ' + h.value); else return false; }
  s.setAttribute('width', '100%'); s.setAttribute('height', '100%'); return true; })()`;

// How much longer than usual a shot with steps or a sign-in may take.
function extraTime(job, waitMs) {
  return (job.login ? waitMs * 3 : 0) + (job.steps && job.steps.length ? waitMs + job.steps.length * 5000 : 0);
}

module.exports = { hide, runSteps, signIn, sentLog, extraTime, TOP_COLOR, FIT_SVG };
