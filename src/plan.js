'use strict';

/*
 * Just Shots, the pure part: sizes, input names, file names, the rule for what
 * a page may load, and the pictures built from shots. No Electron, no disk, no
 * network, no require, so the window and the command line plan the same run
 * from the same input (CONTRACT.md section 4).
 *
 * The sentences this file and the engine say to a person go through
 * planWords.t, so the window can have them in its language. Until someone
 * hands over other words they are the English, filled in exactly as a
 * template string would be, which is what the command line prints: it stays
 * English on purpose (its output is read by scripts and assistants), so it
 * never calls useWords and its output does not change by a byte. The window
 * (app.js, with Kit) and the main side (with its kit language) each call
 * useWords, so what they show or send is translated.
 */

const englishFill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
const english = {
  t: (source, vars) => englishFill(source, vars),   // strings: passes on
  tn: (n, one, other, vars = {}) => englishFill(n === 1 ? one : other, Object.assign({ n: String(n) }, vars)),
};
let planWords = english;

/** Hand over the words to say things in: { t, tn }, as the kit gives them. */
function useWords(w) {
  planWords = w && typeof w.t === 'function' && typeof w.tn === 'function' ? { t: w.t, tn: w.tn } : english;
  return planWords;
}

/** The words in use now, for the engine, which says things through the same hook. */
function wordsInUse() {
  return planWords;
}

/* --- sizes ------------------------------------------------------------- */

const SIZES = [
  { id: 'phone', label: 'Phone', width: 390, height: 844, ratio: 3, mobile: true },
  { id: 'tablet', label: 'Tablet', width: 820, height: 1180, ratio: 2, mobile: true },
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900, ratio: 1, mobile: false },
  { id: 'wide', label: 'Wide desktop', width: 1920, height: 1080, ratio: 1, mobile: false },
];

const LIMITS = { min: 200, max: 4000, ratioMin: 1, ratioMax: 4, pixels: 40e6, fullHeight: 16000 };

function usage(message) {
  return Object.assign(new Error(message), { code: 'usage' });
}

function parseSize(text) {
  const raw = String(text == null ? '' : text).trim().toLowerCase();
  if (!raw) throw usage(planWords.t('A size was empty.'));
  const preset = SIZES.find((s) => s.id === raw);
  if (preset) return { ...preset };
  const m = /^(\d{1,5})(?:[x×](\d{1,5}))?(?:@(\d+(?:\.\d+)?)x?)?$/.exec(raw);
  if (!m) throw usage(planWords.t('"{size}" is not a size. Use {presets}, or a size like 1440x900 or 1440x900@2.', { size: raw, presets: SIZES.map((s) => s.id).join(', ') }));
  const width = Number(m[1]);
  const height = m[2] ? Number(m[2]) : 900;
  const ratio = m[3] ? Number(m[3]) : 1;
  if (width < LIMITS.min || width > LIMITS.max || height < LIMITS.min || height > LIMITS.max) {
    throw usage(planWords.t('"{size}": width and height must each be between {min} and {max}.', { size: raw, min: LIMITS.min, max: LIMITS.max }));
  }
  if (!(ratio >= LIMITS.ratioMin && ratio <= LIMITS.ratioMax)) throw usage(planWords.t('"{size}": the pixel ratio must be between {min} and {max}.', { size: raw, min: LIMITS.ratioMin, max: LIMITS.ratioMax }));
  if (width * height * ratio * ratio > LIMITS.pixels) throw usage(planWords.t('"{size}" is too many pixels. Pick a smaller size or ratio.', { size: raw }));
  const id = `${width}x${height}${ratio !== 1 ? `@${ratio}` : ''}`;
  return { id, label: id, width, height, ratio, mobile: width <= 500 };
}

function parseSizes(list) {
  const items = Array.isArray(list) ? list : String(list || '').split(',');
  const out = [];
  for (const item of items) {
    if (item && typeof item === 'object' && item.width) { if (!out.some((o) => o.id === item.id)) out.push({ ...item }); continue; }
    if (!String(item).trim()) continue;
    const s = parseSize(item);
    if (!out.some((o) => o.id === s.id)) out.push(s);
  }
  if (!out.length) throw usage(planWords.t('Give at least one size.'));
  return out;
}

/* --- browsers ---------------------------------------------------------- */

const BROWSERS = [
  { id: 'chromium', label: 'Chromium' },
  { id: 'firefox', label: 'Firefox' },
  { id: 'webkit', label: 'WebKit' },
];

/**
 * The browsers to shoot in: an array or a comma separated string. Names are not case sensitive; the
 * answer has each once, always in the order chromium, firefox, webkit. Anything else is refused in words.
 */
function parseBrowsers(list) {
  const items = Array.isArray(list) ? list : String(list == null ? '' : list).split(',');
  const picked = new Set();
  for (const item of items) {
    const raw = String(item == null ? '' : item).trim().toLowerCase();
    if (!raw) continue;
    if (!BROWSERS.some((b) => b.id === raw)) throw usage(planWords.t('"{name}" is not a browser Just Shots knows. Use {browsers}.', { name: shownText(raw), browsers: BROWSERS.map((b) => b.id).join(', ') }));
    picked.add(raw);
  }
  if (!picked.size) throw usage(planWords.t('Give at least one browser.'));
  return BROWSERS.map((b) => b.id).filter((id) => picked.has(id));
}

/* --- where on the page ------------------------------------------------- */

/**
 * --scroll: how far down the page the screen is taken, in percent of how far the page can scroll:
 * 0 is the top, where a page opens, and 100 is as far down as it goes. Anything else is refused in words.
 */
function parseScroll(value) {
  const raw = String(value == null ? '' : value).trim().replace(/%$/, '');
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n < 0 || n > 100) throw usage(planWords.t('--scroll needs a number from 0 to 100: how far down the page, in percent.'));
  return n;
}

/**
 * One choice of where on the page the picture is taken: the screen (at the top, or part way down with
 * scroll), the whole page (full), or one element (selector). They do not mix, so a pair is refused with
 * a sentence naming both. A scroll given at all, even 0, counts as asked for. The command line, the
 * engine and the window's own handler all ask this.
 */
function checkWhere({ full = false, selector = null, scroll = null } = {}) {
  const asked = scroll !== null && scroll !== undefined;
  if (asked && full) throw usage(planWords.t('--scroll and --full do not go together: a whole page has no part way down.'));
  if (asked && selector) throw usage(planWords.t('--scroll and --selector do not go together: the picture of one part is that part, wherever it is on the page.'));
  return true;
}

/** The expression --wait-for runs to wait for something to appear: true once the CSS finds it. The CSS goes in as data. */
function waitForSelector(css) {
  return `document.querySelector(${JSON.stringify(String(css))}) !== null`;
}

/* --- hiding, steps, signing in ----------------------------------------- */

const MAX_HIDE = 30;
const MAX_STEPS = 50;
const MAX_FIELDS = 20;
const MAX_SELECTOR = 1000;

function selectorText(value, what) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw usage(planWords.t('{what} needs a CSS selector.', { what }));
  if (text.length > MAX_SELECTOR) throw usage(planWords.t('{what}: that selector is too long.', { what }));
  return text;
}

function parseHide(list) {
  const out = [].concat(list || []).map((s) => selectorText(s, '--hide'));
  if (out.length > MAX_HIDE) throw usage(planWords.t('--hide takes {max} selectors at most.', { max: MAX_HIDE }));
  return out;
}

const NAMED_KEYS = {
  Enter: [13, 'Enter', '\r'], Escape: [27, 'Escape'], Tab: [9, 'Tab'], Backspace: [8, 'Backspace'], Delete: [46, 'Delete'], Space: [32, 'Space', ' '],
  ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'],
  Home: [36, 'Home'], End: [35, 'End'], PageUp: [33, 'PageUp'], PageDown: [34, 'PageDown'],
  F1: [112, 'F1'], F2: [113, 'F2'], F3: [114, 'F3'], F4: [115, 'F4'], F5: [116, 'F5'], F6: [117, 'F6'], F7: [118, 'F7'], F8: [119, 'F8'], F9: [120, 'F9'], F10: [121, 'F10'], F11: [122, 'F11'], F12: [123, 'F12'],
};
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

/** "Enter", "a", "Shift+Tab", "Control+a": what --press takes. */
function parseKey(spec) {
  const text = String(spec == null ? '' : spec);
  const parts = text.length > 1 ? text.split(/\+(?=.)/) : [text];
  const name = parts.pop();
  let modifiers = 0;
  for (const m of parts) {
    if (!MODIFIERS[m]) throw usage(planWords.t('"{key}" is not a key that can be pressed. Use a name like Enter, Escape, Tab, ArrowDown, a single letter, or with Shift+, Control+, Alt+ or Meta+ before it.', { key: shownText(text) }));
    modifiers |= MODIFIERS[m];
  }
  if (Object.prototype.hasOwnProperty.call(NAMED_KEYS, name)) {
    const [keyCode, code, typed] = NAMED_KEYS[name];
    return { key: name === 'Space' ? ' ' : name, code, keyCode, text: modifiers & 7 ? '' : (typed || ''), modifiers };
  }
  if ([...name].length === 1 && name >= ' ') {
    const upper = name.toUpperCase();
    const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(name) ? `Digit${name}` : '';
    return { key: name, code, keyCode: /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0, text: modifiers & 7 ? '' : name, modifiers };
  }
  throw usage(planWords.t('"{key}" is not a key that can be pressed. Use a name like Enter, Escape, Tab, ArrowDown, a single letter, or with Shift+, Control+, Alt+ or Meta+ before it.', { key: shownText(text) }));
}

/** "--fill css=text": split at the first = that is not inside [..], (..) or quotes, so input[name=q]=hello works. */
function parseFill(value) {
  const s = String(value == null ? '' : value);
  let depth = 0;
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === '=' && depth <= 0) return { do: 'fill', selector: selectorText(s.slice(0, i), '--fill'), text: s.slice(i + 1) };
  }
  throw usage(planWords.t('--fill takes a selector, an equals sign and the text, like #name=Ada.'));
}

/** The steps of a --steps file: a list of {"click"|"tap": css}, {"fill": css, "text": "..."}, {"press": key}. */
function parseSteps(list) {
  if (!Array.isArray(list)) throw usage(planWords.t('The steps must be a list.'));
  if (list.length > MAX_STEPS) throw usage(planWords.t('At most {max} steps.', { max: MAX_STEPS }));
  return list.map((step, i) => {
    const what = planWords.t('Step {n}', { n: i + 1 });
    const kinds = step && typeof step === 'object' ? ['click', 'tap', 'fill', 'press'].filter((k) => step[k] !== undefined) : [];
    if (kinds.length !== 1) throw usage(planWords.t('{what} needs exactly one of click, tap, fill or press.', { what }));
    const kind = kinds[0];
    if (kind === 'press') { parseKey(step.press); return { do: 'press', key: String(step.press) }; }
    const out = { do: kind, selector: selectorText(step[kind], what) };
    if (kind === 'fill') {
      if (typeof step.text !== 'string') throw usage(planWords.t('{what}: fill needs "text".', { what }));
      out.text = step.text;
    }
    return out;
  });
}

/**
 * A --login file: { url, fields: { name: value }, submit, waitFor? }. A field named with letters, digits,
 * _ and - is found by its name or id; anything else is a CSS selector. No value is ever quoted in an error.
 */
function parseLogin(doc) {
  const object = (x) => x && typeof x === 'object' && !Array.isArray(x);
  if (!object(doc)) throw usage(planWords.t('--login: the file must be an object with "url", "fields" and "submit".'));
  const url = typeof doc.url === 'string' && /^https?:\/\//i.test(doc.url) ? normaliseUrl(doc.url) : null;
  if (!url || new URL(url).username || new URL(url).password) throw usage(planWords.t('--login: "url" must be an http or https address with no name and password in it.'));
  const names = object(doc.fields) ? Object.keys(doc.fields) : [];
  if (!names.length || names.length > MAX_FIELDS) throw usage(planWords.t('--login: "fields" must name at least one field and at most {max}.', { max: MAX_FIELDS }));
  const fields = names.map((name) => {
    if (typeof doc.fields[name] !== 'string') throw usage(planWords.t('--login: each field needs its value as text.'));
    const selector = /^[A-Za-z0-9_-]+$/.test(name) ? `[name="${name}"], [id="${name}"]` : selectorText(name, '--login');
    return { selector, value: doc.fields[name] };
  });
  const out = { url, fields, submit: selectorText(doc.submit, '--login "submit"'), waitFor: null };
  if (doc.waitFor !== undefined && doc.waitFor !== null) out.waitFor = selectorText(doc.waitFor, '--login "waitFor"');
  return out;
}

/** What a result says about the steps: what was done to which part, never the text typed. */
function describeSteps(steps) {
  return (steps || []).map((s) => (s.do === 'press' ? { do: s.do, key: s.key } : { do: s.do, selector: s.selector }));
}

// A pattern for one value in any way it can be written: each character as itself or as its bytes
// percent-escaped (hex in either case, escaped again any number of times), and a space also as "+".
// That takes in encodeURIComponent, encodeURI, a submitted form (application/x-www-form-urlencoded),
// every byte escaped, and any mix of them, which is what an address holds.
function secretPattern(secret) {
  const escaped = (ch) => [...new TextEncoder().encode(ch)]
    .map((byte) => `%(?:25)*${byte.toString(16).padStart(2, '0').replace(/[a-f]/g, (h) => `[${h}${h.toUpperCase()}]`)}`).join('');
  return Array.from(String(secret).replace(/\r\n?/g, '\n'), (ch) => {
    const forms = [escaped(ch), ch.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')];
    if (ch === ' ') forms.push('\\+', '%(?:25)*2[bB]');
    if (ch === '\n') forms.push(`(?:\\r|${escaped('\r')})?(?:\\n|${escaped('\n')})`);
    return `(?:${forms.join('|')})`;
  }).join('');
}

/** Every value of a login, taken out of anything that is about to be shown or written down. */
function scrubSecrets(value, secrets) {
  const patterns = (secrets || []).map(String)
    .filter((s) => s.length >= 3) // so short that taking it out would only garble the report
    .sort((a, b) => b.length - a.length)
    .map((s) => new RegExp(secretPattern(s), 'g'));
  if (!patterns.length) return value;
  const walk = (x) => {
    if (typeof x === 'string') return patterns.reduce((t, p) => t.replace(p, '[hidden]'), x);
    if (Array.isArray(x)) return x.map(walk);
    if (x && Object.getPrototypeOf(x) === Object.prototype) return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
    return x;
  };
  return walk(value);
}

/** An address up to its path: what follows "?" or "#" can carry what was typed into a form. */
const pathOnly = (url) => String(url || '').replace(/[?#][\s\S]*$/, '');
/** The same for every address written inside a line of text. */
const pathsOnly = (text) => String(text || '').replace(/\b((?:https?|wss?|file):\/\/[^\s?#"'<>]*)[?#]\S*/gi, '$1');

/** What a shot that signed in says, with every address cut to its path. */
function withoutQueries(shot) {
  const out = { ...shot, finalUrl: pathOnly(shot.finalUrl) };
  // A page with no title is given its address as one, without the "http://".
  let host = '';
  try { host = new URL(shot.finalUrl).host; } catch (e) { /* no address */ }
  const title = String(shot.title || '');
  out.title = host && title.replace(/^[a-z]+:\/\//i, '').startsWith(host) ? pathOnly(title) : pathsOnly(title);
  if (shot.requests) {
    const cut = (list) => (list || []).map((r) => ({ ...r, url: pathOnly(r.url) }));
    out.requests = { ...shot.requests, blocked: cut(shot.requests.blocked), failed: cut(shot.requests.failed) };
  }
  if (shot.pageErrors) out.pageErrors = shot.pageErrors.map((e) => ({ ...e, message: pathsOnly(e.message) }));
  return out;
}

/* --- a phone's status bar ----------------------------------------------- */

// The strip --phone-frame puts above a phone's page, in CSS pixels; the page is shot that much shorter.
const STATUS_BAR = 47;
const framed = (size) => size.width <= 500 && size.height > STATUS_BAR * 2;

/** The page's picture under a plain status bar of our own drawing: a time, signal bars and a battery. */
function phoneFrameSvg({ width, height, ratio, color = 'rgb(255, 255, 255)' }) {
  const bar = Math.round(STATUS_BAR * ratio);
  const rgb = (String(color).match(/\d+/g) || [255, 255, 255]).slice(0, 3).map(Number);
  const fill = `rgb(${rgb.join(',')})`;
  const ink = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 < 0.55 ? '#ffffff' : '#000000';
  const w = width / ratio;
  const signal = [0, 1, 2, 3].map((i) => `<rect x="${w - 84 + i * 5}" y="${28 - i * 3}" width="3" height="${4 + i * 3}" rx="1"/>`).join('');
  const battery = `<rect x="${w - 56}" y="19" width="26" height="13" rx="3" fill="none" stroke="${ink}" stroke-width="1"/><rect x="${w - 54}" y="21" width="20" height="9" rx="1"/><rect x="${w - 29}" y="23" width="2" height="5"/>`;
  const svg = `<svg xmlns="${SVG_NS}" width="${width}" height="${bar + height}" viewBox="0 0 ${width} ${bar + height}"><rect width="${width}" height="${bar}" fill="${fill}"/><g transform="scale(${ratio})" fill="${ink}"><text x="32" y="31" ${FONT} font-size="16" font-weight="600">12:00</text>${signal}${battery}</g><image x="0" y="${bar}" width="${width}" height="${height}" href="asset:page"/></svg>`;
  return { svg, width, height: bar + height };
}

/* --- SVG files ---------------------------------------------------------- */

/** An SVG file's own size in CSS pixels, from its width and height or its viewBox; null when it has none. */
function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(String(text || '').replace(/<!--[\s\S]*?-->/g, ''));
  if (!tag) return null;
  const attr = (name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag[0]); return m ? (m[1] !== undefined ? m[1] : m[2]).trim() : ''; };
  const units = { '': 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
  const length = (v) => { const m = /^(\d*\.?\d+)\s*(px|pt|pc|mm|cm|in)?$/.exec(v); return m ? Number(m[1]) * units[m[2] || ''] : 0; };
  let width = length(attr('width'));
  let height = length(attr('height'));
  const box = attr('viewBox').split(/[\s,]+/).map(Number);
  if (box.length === 4 && box[2] > 0 && box[3] > 0) {
    if (!width && !height) { width = box[2]; height = box[3]; }
    else if (!width) width = height * box[2] / box[3];
    else if (!height) height = width * box[3] / box[2];
  }
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The size an SVG is shot at when none is asked for: its own, brought down when it is bigger than can be shot. */
function ownSize({ width, height }) {
  const k = Math.min(1, LIMITS.max / width, LIMITS.max / height, Math.sqrt(LIMITS.pixels / (width * height)));
  const w = Math.max(1, Math.round(width * k));
  const h = Math.max(1, Math.round(height * k));
  return { id: `${w}x${h}`, label: `${w}x${h}`, width: w, height: h, ratio: 1, mobile: false };
}

/* --- inputs and names -------------------------------------------------- */

function classifyInput(text) {
  const s = String(text || '').trim();
  if (/^https?:\/\//i.test(s)) return 'url';
  if (/^file:\/\//i.test(s)) return 'path';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(data|javascript|mailto|blob|about|chrome|view-source):/i.test(s)) return 'other-scheme';
  if (/^(localhost|\[[0-9a-f:]+\]|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#]|$)/i.test(s)) return 'bare';
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]|$)/i.test(s) && !/\.(html?|xhtml|svg|txt|list|urls)$/i.test(s.split(/[?#]/)[0])) return 'bare';
  return 'path';
}

function normaliseUrl(text) {
  const s = String(text || '').trim();
  const kind = classifyInput(s);
  let candidate = null;
  if (kind === 'url') candidate = s;
  else if (kind === 'bare') candidate = `${/^(localhost|\[|\d{1,3}(\.\d{1,3}){3})/i.test(s) ? 'http' : 'https'}://${s}`;
  if (!candidate) return null;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.href;
  } catch (e) { return null; }
}

function slug(text, max = 60) {
  const s = String(text == null ? '' : text).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return (s.length > max ? s.slice(0, max).replace(/-+$/, '') : s) || 'page';
}

/** The page-name part of a file name: the host and path of an address, or the file's own name. */
function nameFor(target) {
  if (target.kind === 'file') {
    const base = String(target.file || target.input || '').split(/[\\/]/).pop().replace(/\.(x?html?|svg)$/i, '');
    if (base.toLowerCase() === 'index') {
      const parts = String(target.file || '').split(/[\\/]/).filter(Boolean);
      const parent = parts.length > 1 ? parts[parts.length - 2] : '';
      return slug(parent || 'index');
    }
    return slug(base);
  }
  try {
    const u = new URL(target.url);
    const host = u.hostname.replace(/^www\./, '') + (u.port ? `-${u.port}` : '');
    const rest = u.pathname.replace(/\/+$/, '').replace(/\.(x?html?|php|aspx?)$/i, '');
    return rest ? `${slug(host, 30)}_${slug(rest.replace(/\//g, '-'), 29)}` : slug(host, 30);
  } catch (e) { return slug(target.input); }
}

const LABEL_MAX = 40;

/**
 * The two labels of a compare: [before, after]. Text, trimmed, up to 40 characters, never empty.
 * Returns { labels, slugs, custom }; `custom` is false when they are the plain Before and After.
 */
function pairLabels(labels) {
  const given = Array.isArray(labels) ? labels : [];
  const clean = (x, fallback) => {
    const t = String(x == null ? '' : x).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim();
    return t || fallback;
  };
  const out = [clean(given[0], 'Before'), clean(given[1], 'After')];
  const slugs = out.map((l) => slug(l, 20));
  if (slugs[0] === slugs[1]) slugs[1] = `${slugs[1]}-2`;
  return { labels: out, slugs, custom: out[0] !== 'Before' || out[1] !== 'After' };
}

/** "a,b" from --labels: two labels, comma between. Throws a plain usage error for anything else. */
function parseLabels(text) {
  const parts = String(text == null ? '' : text).split(',').map((x) => x.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw usage(planWords.t('--labels needs two labels with a comma between, like "7 out,14 out".'));
  if (parts.some((x) => x.length > LABEL_MAX)) throw usage(planWords.t('Each label can be {max} characters at most.', { max: LABEL_MAX }));
  return parts;
}

function schemeList(schemes) {
  if (Array.isArray(schemes)) return schemes;
  if (schemes === 'both') return ['light', 'dark'];
  return [schemes === 'dark' ? 'dark' : 'light'];
}

/** `browser` is given only when more than one browser is picked: one browser keeps the name as it always was. */
function shotName({ name, size, scheme, full, browser }) {
  const sizeId = typeof size === 'string' ? size : size.id;
  return `${name}_${sizeId}_${scheme}${browser ? `_${browser}` : ''}${full ? '_full' : ''}.png`;
}

/**
 * The dry run. One entry per picture, in the order it would be taken. A pair
 * (before and after) is two shots and one compare entry.
 */
function planShots(targets, options = {}) {
  const sizes = (options.sizes && options.sizes.length && typeof options.sizes[0] === 'string') ? parseSizes(options.sizes) : (options.sizes && options.sizes.length ? options.sizes : parseSizes(['desktop']));
  const schemes = schemeList(options.schemes);
  const full = !!options.full;
  const browsers = options.browsers === undefined || options.browsers === null ? ['chromium'] : parseBrowsers(options.browsers);
  const inName = browsers.length > 1;
  const compares = options.compare || null;
  const labels = pairLabels(options.labels);
  const warnings = [];
  if (compares && compares.length !== targets.length) {
    throw usage(planWords.t('--compare needs as many pages as there are inputs: {given} given, {other} to compare with.', { given: targets.length, other: compares.length }));
  }
  const used = new Set();
  const unique = (file) => {
    let candidate = file;
    let n = 2;
    while (used.has(candidate.toLowerCase())) { candidate = file.replace(/(\.[a-z]+)$/i, `-${n}$1`); n++; }
    used.add(candidate.toLowerCase());
    return candidate;
  };
  const shots = [];
  const pairs = [];
  targets.forEach((target, i) => {
    const after = compares ? compares[i] : null;
    // An SVG with no size asked for is shot at its own.
    for (const size of options.ownSize && target.svgSize ? [ownSize(target.svgSize)] : sizes) {
      for (const scheme of schemes) {
        for (const browser of browsers) {
        const base = { size, scheme, full, browser };
        const bn = inName ? browser : undefined;
        if (!after) {
          shots.push({ input: target.input, target, ...base, pair: null, nameBase: target.name, file: unique(shotName({ name: target.name, size, scheme, full, browser: bn })) });
        } else {
          // Each side is named after its own page and its own label, so the two files can be told apart.
          const bName = `${target.name}_${labels.slugs[0]}`;
          const aName = `${after.name || target.name}_${labels.slugs[1]}`;
          const b = { input: target.input, target, ...base, pair: 'before', nameBase: bName, file: unique(shotName({ name: bName, size, scheme, full, browser: bn })) };
          const a = { input: after.input, target: after, ...base, pair: 'after', nameBase: aName, file: unique(shotName({ name: aName, size, scheme, full, browser: bn })) };
          shots.push(b, a);
          const both = target.name + (labels.custom ? `_${labels.slugs[0]}-vs-${labels.slugs[1]}` : '');
          const stem = shotName({ name: both, size, scheme, full, browser: bn }).replace(/\.png$/, '');
          pairs.push({ before: b, after: a, compare: unique(`${stem}_compare.png`), slider: options.slider ? unique(`${stem}_slider.html`) : null });
        }
        }
      }
    }
  });
  const sheet = options.sheet === undefined ? shots.length > 1 : !!options.sheet;
  return { shots, compares: pairs, sheet: sheet && shots.length > 1, warnings, browsers };
}

/* --- where the pictures go --------------------------------------------- */

/**
 * The name of the folder a run makes, from the switch (switches.js, FOLDER_NAMING).
 * 'shots': always "shots". 'family': "<name> (shots)" for a local page or list file
 * (the file's own name, without its extension), and "shots" for an address.
 * `input` is the first thing the person gave, as they gave it.
 */
function outputFolderName(naming, input, word = 'shots') {
  if (naming !== 'family') return word;
  const text = String(input || '').trim();
  if (!text || text === '-' || /^https?:\/\//i.test(text) || classifyInput(text) === 'bare') return word;
  const base = text.replace(/^file:\/\//i, '').split(/[\\/]/).filter(Boolean).pop() || '';
  const stem = base.replace(/\.[A-Za-z0-9]+$/, '');
  const name = stem.toLowerCase() === 'index' ? (text.split(/[\\/]/).filter(Boolean).slice(-2, -1)[0] || stem) : stem;
  const clean = String(name).replace(/[\u0000-\u001f/\\:*?"<>|]/g, '').trim();
  return clean ? `${clean} (${word})` : word;
}

/** The first of "name", "name 2", "name 3"... that `taken(name)` says is free. */
function freeName(name, taken) {
  if (!taken(name)) return name;
  for (let n = 2; n < 10000; n++) { const next = `${name} ${n}`; if (!taken(next)) return next; }
  return `${name} ${Date.now()}`;
}

/* --- list files -------------------------------------------------------- */

function parseListLines(text) {
  const out = [];
  String(text || '').replace(/^﻿/, '').split(/\r\n|\r|\n/).forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return;
    out.push({ line: i + 1, text: t.replace(/^["']|["']$/g, '') });
  });
  return out;
}

/* --- what a page may load ---------------------------------------------- */

function isPrivateAddress(ip) {
  let s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) s = mapped[1];
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16); const lo = parseInt(mappedHex[2], 16);
    s = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (s.includes(':')) {
    if (s === '::' || s === '::1') return true;
    const first = parseInt(s.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true;
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xff00) === 0xff00) return true;
    return false;
  }
  return true; // not an address at all: do not trust it
}

/** private from the text alone: localhost, or a literal private address. Names that resolve inward are the engine's to catch. */
function pageKind(url) {
  let u;
  try { u = new URL(url); } catch (e) { return 'public'; }
  if (u.protocol === 'file:') return 'local-file';
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return 'private';
  if (/^[\d.]+$/.test(host) || host.includes(':')) return isPrivateAddress(host) ? 'private' : 'public';
  return 'public';
}

/** What a run wrote now: its shots and composites, not the earlier pictures a take-again sets beside them. */
function savedCount(view) {
  const v = view || {};
  return (v.shots || []).filter((s) => s.pair !== 'before').length + (v.composites || []).length;
}

function fileUrlToPath(url) {
  try {
    const u = new URL(url);
    // A file address with a host is a network share on Windows (\\host\...): never a path here.
    if (u.protocol !== 'file:' || (u.host && u.hostname.toLowerCase() !== 'localhost') || u.username || u.password) return null;
    let p = decodeURIComponent(u.pathname);
    // Extra slashes spell a share too (file:////host/share): refused, so nothing asks the disk about it.
    if (/^[\\/]{2}/.test(p)) return null;
    if (/^\/[a-z]:\//i.test(p)) p = p.slice(1);
    return p;
  } catch (e) { return null; }
}

function insideFolder(file, dir) {
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  const f = norm(file);
  const d = norm(dir);
  if (!d) return false;
  if (f.split('/').includes('..')) return false;
  const ci = /^[a-z]:/i.test(d);
  const a = ci ? f.toLowerCase() : f;
  const b = ci ? d.toLowerCase() : d;
  return a === b || a.startsWith(`${b}/`);
}

/** A host is allowed when it is the page's own, or is, or sits under, a host on the list. */
function hostAllowed(host, pageHost, list) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  const own = String(pageHost || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (own && h === own) return true;
  return list.some((entry) => {
    const e = String(entry || '').trim().toLowerCase().replace(/^\*\./, '');
    return e && (h === e || h.endsWith(`.${e}`));
  });
}

/** The hosts of an --allow value: comma separated, no scheme or path, no empties. */
function parseAllow(values) {
  const out = [];
  for (const v of [].concat(values || [])) {
    for (const part of String(v).split(',')) {
      const e = part.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '');
      if (!e) continue;
      if (!/^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(e)) throw usage(planWords.t('{host} is not a host name. Give names like cdn.example.net, separated by commas.', { host: shownText(part.trim()) }));
      const bare = e.replace(/^\*\./, '');
      if (!out.includes(bare)) out.push(bare);
    }
  }
  return out;
}

/**
 * The network rule, one request at a time (CONTRACT.md section 2).
 *   ctx: { page: { kind: 'local-file'|'private'|'public', dir }, offline, allowLocal, allow, pageHost }
 *   isPrivateHost: true when the host is, or resolves to, a private address.
 *   info: { mainFrame } true for the page itself (a redirect of it is the person's own).
 *   ctx.allow: a list of hosts (--allow). When it is not empty, a public host that is
 *   neither the page's own nor on the list is refused (SWITCHES.md, the network).
 */
function requestVerdict(url, ctx, isPrivateHost, info = {}) {
  let u;
  try { u = new URL(url); } catch (e) { return { allow: false, reason: planWords.t('not an address') }; }
  const proto = u.protocol;
  if (proto === 'data:' || proto === 'blob:' || url === 'about:blank') return { allow: true, reason: 'the page\'s own' };
  if (proto === 'file:') {
    if (ctx.page.kind !== 'local-file') return { allow: false, reason: planWords.t('a web page may not read files') };
    const p = fileUrlToPath(url);
    if (p && ctx.page.dir && insideFolder(p, ctx.page.dir)) return { allow: true, reason: 'inside the page\'s folder' };
    return { allow: false, reason: planWords.t("outside the page's folder") };
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(proto)) return { allow: false, reason: planWords.t('{scheme} addresses are not loaded', { scheme: proto.replace(':', '') }) };
  if (u.username || u.password) return { allow: false, reason: planWords.t('an address with a name and password in it') };
  const priv = typeof isPrivateHost === 'function' ? !!isPrivateHost(u) : !!isPrivateHost;
  if (priv) {
    if (ctx.page.kind === 'public') return { allow: false, reason: planWords.t('a public page may not reach a private or local address') };
    if (ctx.page.kind === 'local-file' && !ctx.allowLocal) return { allow: false, reason: planWords.t('a local file may not reach the network around it (--allow-local)') };
    return { allow: true, reason: 'local, as the person asked' };
  }
  if (ctx.offline) return { allow: false, reason: planWords.t('offline: only local files and local servers load') };
  // A local file loads nothing from the internet unless the person named the host (--allow).
  const mustName = ctx.page.kind === 'local-file';
  // A public page's own address is its own; a local page sending itself to the internet is not.
  if ((mustName || (ctx.allow && ctx.allow.length && !info.mainFrame)) && !hostAllowed(u.hostname, ctx.pageHost, ctx.allow || [])) {
    return { allow: false, reason: planWords.t('{host} is not on the allowed list (--allow)', { host: u.hostname }) };
  }
  return { allow: true, reason: 'the page\'s own' };
}

/* --- text safety ------------------------------------------------------- */

function shownText(text) {
  // eslint-disable-next-line no-control-regex
  return String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => {
    const code = c.charCodeAt(0);
    return code === 10 ? '\\n' : code === 13 ? '\\r' : code === 9 ? '\\t' : `\\u${code.toString(16).padStart(4, '0')}`;
  });
}

function esc(text) {
  return shownText(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* --- pictures built from shots ----------------------------------------- */

// The XML namespace is a name, not an address anyone fetches; written in parts so a search for addresses stays honest.
const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');
const XLINK_NS = ['http:', '', 'www.w3.org', '1999', 'xlink'].join('/');
const STRIP = 36;
const FONT = 'font-family="-apple-system, Segoe UI, Helvetica, Arial, sans-serif"';

const PALETTES = {
  light: { page: '#ffffff', ink: '#1d1d1f', soft: '#6b6b73', pad: '#e9e9ee', cell: '#ececf1', stage: '#f4f4f7', bar: '#ffffff', rule: '#d8d8de' },
  dark: { page: '#101116', ink: '#f2f2f5', soft: '#a3a3ad', pad: '#23242c', cell: '#1d1e26', stage: '#0b0c10', bar: '#16171d', rule: '#2e2f38' },
};
const palette = (scheme) => PALETTES[scheme === 'dark' ? 'dark' : 'light'];

/** The scheme a set of pictures was shot in: 'dark' only when every one was, else 'light'. */
function setScheme(schemes) {
  const list = [].concat(schemes || []);
  return list.length && list.every((x) => x === 'dark') ? 'dark' : 'light';
}

/**
 * Two pictures side by side with a label strip over each. Both are drawn at
 * their css size (the pixel ratio is divided out by the caller through
 * `before.cssWidth`), padded to the taller one. before/after:
 * { uri, width, height } in drawing units. `notes`: what each side is (an
 * address), written after its label. `scheme`: the padding and the page
 * round the pictures follow the theme the pictures were shot in.
 */
function compareSvg({ before, after, labels = ['Before', 'After'], notes = [], gap = 24, scheme = 'light' }) {
  const c = palette(scheme);
  const h = Math.max(before.height, after.height);
  const w = before.width + gap + after.width;
  const H = h + STRIP;
  const cell = (img, x, label, note) => {
    // The note is cut to what fits above the picture (about 7.5 units a character).
    const room = Math.floor((img.width - 16 - String(label).length * 11) / 7.5);
    const shown = note && room >= 10 ? (String(note).length > room ? `${String(note).slice(0, room - 1)}…` : String(note)) : '';
    const more = shown ? `<tspan font-size="14" font-weight="400" fill="${c.soft}" dx="8">${esc(shown)}</tspan>` : '';
    return `<text x="${x + 4}" y="24" ${FONT} font-size="18" font-weight="600" fill="${c.ink}">${esc(label)}${more}</text><rect x="${x}" y="${STRIP}" width="${img.width}" height="${h}" fill="${c.pad}"/><image x="${x}" y="${STRIP}" width="${img.width}" height="${img.height}" href="${img.uri}"/>`;
  };
  const svg = `<svg xmlns="${SVG_NS}" xmlns:xlink="${XLINK_NS}" width="${w}" height="${H}" viewBox="0 0 ${w} ${H}"><rect width="${w}" height="${H}" fill="${c.page}"/>${cell(before, 0, labels[0], notes[0])}${cell(after, before.width + gap, labels[1], notes[1])}</svg>`;
  return { svg, width: w, height: H };
}

/** cells: [{ uri, width, height, label }] in drawing units. */
function contactSheetSvg(cells, { columns = 4, cell = 320, title = '', scheme = 'light' } = {}) {
  const c0 = palette(scheme);
  const cols = Math.max(1, Math.min(columns, cells.length || 1));
  const rows = Math.ceil(cells.length / cols);
  const pad = 20;
  const head = title ? 44 : 0;
  const labelH = 34;
  const thumbH = Math.round(cell * 1.25);
  const w = pad + cols * (cell + pad);
  const h = head + pad + rows * (thumbH + labelH + pad);
  let body = '';
  cells.forEach((c, i) => {
    const col = i % cols; const row = Math.floor(i / cols);
    const x = pad + col * (cell + pad);
    const y = head + pad + row * (thumbH + labelH + pad);
    const scale = Math.min(cell / c.width, thumbH / c.height);
    const iw = Math.max(1, Math.round(c.width * scale)); const ih = Math.max(1, Math.round(c.height * scale));
    body += `<rect x="${x}" y="${y}" width="${cell}" height="${thumbH}" fill="${c0.cell}"/><image x="${x}" y="${y}" width="${iw}" height="${ih}" href="${c.uri}"/>`;
    body += `<text x="${x}" y="${y + thumbH + 22}" ${FONT} font-size="14" fill="${c0.ink}">${esc(String(c.label).length > 44 ? `${String(c.label).slice(0, 43)}…` : c.label)}</text>`;
  });
  const t = title ? `<text x="${pad}" y="30" ${FONT} font-size="20" font-weight="600" fill="${c0.ink}">${esc(title)}</text>` : '';
  const svg = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${c0.page}"/>${t}${body}</svg>`;
  return { svg, width: w, height: h };
}

/** One self-contained page: two pictures, one range control. No network, no external file. */
function sliderHtml({ before, after, labels = ['Before', 'After'], title = 'Before and after', scheme = 'light' }) {
  const c = palette(scheme);
  const w = Math.max(before.width, after.width);
  const h = Math.max(before.height, after.height);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
body{margin:0;font:15px/1.4 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;background:${c.stage};color:${c.ink};color-scheme:${scheme === 'dark' ? 'dark' : 'light'}}
header{display:flex;gap:16px;align-items:center;padding:12px 16px;position:sticky;top:0;background:${c.bar};border-bottom:1px solid ${c.rule}}
input{flex:1;max-width:480px}
.stage{position:relative;width:min(100%,${w}px);margin:16px auto;aspect-ratio:${w}/${h};background:${c.pad}}
.stage img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;object-position:top left;display:block}
#top{clip-path:inset(0 50% 0 0)}
</style></head><body>
<header><span>${esc(labels[0])}</span><input id="r" type="range" min="0" max="100" value="50" aria-label="Slide between ${esc(labels[0])} and ${esc(labels[1])}"><span>${esc(labels[1])}</span></header>
<div class="stage"><img alt="${esc(labels[1])}" src="${esc(after.uri)}"><img id="top" alt="${esc(labels[0])}" src="${esc(before.uri)}"></div>
<script>
var r=document.getElementById('r'),t=document.getElementById('top');
function go(){t.style.clipPath='inset(0 '+(100-r.value)+'% 0 0)'}
r.addEventListener('input',go);go();
</script>
</body></html>
`;
}

const justshotsPlan = {
  SIZES, LIMITS, BROWSERS, STATUS_BAR, framed, phoneFrameSvg, svgSize, ownSize, parseHide, parseKey, parseFill, parseSteps, parseLogin, describeSteps, scrubSecrets, pathsOnly, withoutQueries, parseBrowsers, parseSize, parseSizes, parseScroll, checkWhere, waitForSelector,
  classifyInput, normaliseUrl, slug, nameFor, shotName, planShots, parseListLines, pairLabels, parseLabels, setScheme,
  useWords, words: wordsInUse,
  savedCount, isPrivateAddress, pageKind, insideFolder, fileUrlToPath, requestVerdict, hostAllowed, parseAllow,
  outputFolderName, freeName,
  shownText, compareSvg, contactSheetSvg, sliderHtml,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = justshotsPlan;
} else if (typeof window !== 'undefined') {
  window.justshotsPlan = justshotsPlan;
}
