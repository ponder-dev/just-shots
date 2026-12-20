// The drawing the final icon (build/icon.svg) was made from. It needs the icon helper (house.mjs)
// that is not in this repo, so it is kept for reference and is not part of the build.
import { icon } from '../../kit/house.mjs';
import { writeFileSync } from 'fs';
let gid = 0;
const defs = [];
function g(stops, x, y, w, h, dir = 'v') {
  const id = 'g' + (gid++);
  const [x2, y2] = dir === 'v' ? [x, y + h] : [x + w, y];
  defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x}" y1="${y}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${stops[0]}"/><stop offset="1" stop-color="${stops[1]}"/></linearGradient>`);
  return `url(#${id})`;
}
const STEEL = ['#f2f4f8', '#9aa2b4'], SLATE = ['#33333f', '#1b1b24'], ACC = ['#ffd166', '#f0a93c'];
const rect = (x, y, w, h, r, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
const grect = (x, y, w, h, r, st) => rect(x, y, w, h, r, g(st, x, y, w, h));
// mini page; dark = slate paper with steel bar
function page(x, y, w, h, r, bar, o = {}) {
  const cid = 'c' + (gid++);
  defs.push(`<clipPath id="${cid}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/></clipPath>`);
  let s = (o.dark ? grect(x, y, w, h, r, SLATE) : rect(x, y, w, h, r, '#ffffff')) + `<g clip-path="url(#${cid})">`;
  if (bar) s += rect(x, y, w, bar, 0, g(o.dark ? SLATE.slice().reverse().map((_, i) => ['#5a5a6a', '#44444f'][i]) : STEEL, x, y, w, bar));
  const pad = w * 0.09, hy = y + bar + h * 0.07, hh = h * (o.hero ?? 0.34);
  s += rect(x + pad, hy, w - 2 * pad, hh, r * 0.4, g(ACC, x, hy, w, hh));
  const ly = hy + hh + h * 0.07, lh = h * 0.06;
  const ls = o.dark ? STEEL : STEEL.slice().reverse();
  s += rect(x + pad, ly, w - 2 * pad, lh, lh / 2, g(ls, x, ly, w, lh));
  if (!o.one) s += rect(x + pad, ly + lh * 1.9, (w - 2 * pad) * 0.6, lh, lh / 2, g(ls, x, ly + lh * 1.9, w, lh));
  return s + '</g>';
}
const out = (n, art) => writeFileSync(`justshots-${n}.svg`, icon(defs.splice(0).join('\n'), art));

// pair(): desktop screen + phone in front. s scales, (ox,oy) offsets. phoneDark / deskDark pick themes.
function pair({ ox = 0, oy = 0, s = 1, deskDark = false, phoneDark = false, phoneBezel = SLATE }) {
  const X = (v) => ox + v * s, Y = (v) => oy + v * s, S = (v) => v * s;
  let c = '';
  // desktop: slate-ish bezel frame? keep light page with steel top bar, thick steel stand
  const dx = X(0), dy = Y(0), dw = S(470), dh = S(320);
  c += page(dx, dy, dw, dh, S(28), S(60), { dark: deskDark, hero: 0.36 });
  // phone in front, bottom-right
  const hx = X(280), hy = Y(70), hw = S(240), hh = S(400), b = S(17);
  c += grect(hx, hy, hw, hh, S(36), phoneBezel);
  c += page(hx + b, hy + b, hw - 2 * b, hh - 2 * b, S(26), 0, { dark: phoneDark, hero: 0.3, one: true });
  // notch bar
  c += rect(hx + hw / 2 - S(42), hy + b + S(9), S(84), S(22), S(11), g(phoneDark ? STEEL : SLATE, hx, hy + b + S(9), 1, S(22)));
  return c;
}

const wrap = (art, w, h, dx = 0, dy = 0) => `<g transform="translate(${512 - w / 2 + dx} ${512 - h / 2 + 14 + dy})">${art}</g>`;
// c3 (r3): tighter, thinner-armed corners closer to the art, bigger devices
{
  const s = 0.88, W = 520 * s, H = 470 * s;
  let a = pair({ s });
  const m = 30, L = 70, t = 30, x0 = -m, y0 = -m, x1 = W + m, y1 = H + m;
  const corner = (cx, cy, sx, sy) => `<path d="M${cx + sx * L},${cy} L${cx},${cy} L${cx},${cy + sy * L}" fill="none" stroke="#ffffff" stroke-width="${t}" stroke-linecap="round" stroke-linejoin="round"/>`;
  a += corner(x0, y0, 1, 1) + corner(x1, y0, -1, 1) + corner(x0, y1, 1, -1) + corner(x1, y1, -1, -1);
  out('c3', wrap(a, W, H, -14, 0));
}
