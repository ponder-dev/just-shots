'use strict';

/*
 * Small generated inputs for the tests: pictures, pages and a local web
 * server on 127.0.0.1. Nothing here reaches the internet, and nothing reads
 * anything that is not made in the test.
 */

const zlib = require('node:zlib');
const http = require('node:http');

function crc32(buf) {
  let c; let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A real, decodable PNG of one flat colour. `pad` adds that many bytes of text chunk (to make a heavy file). */
function png(width, height, { rgb = [200, 80, 40], pad = 0 } = {}) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  const raw = Buffer.alloc(row.length * height);
  for (let y = 0; y < height; y++) row.copy(raw, y * row.length);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (pad) parts.push(chunk('tEXt', Buffer.concat([Buffer.from('pad\0'), Buffer.alloc(pad, 0x61)])));
  parts.push(chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/** A local server. routes: { '/path': { status, type, body, headers, delayMs } | fn(req, res) }. */
function server(routes) {
  const hits = [];
  const s = http.createServer((req, res) => {
    hits.push({ url: req.url, headers: req.headers, method: req.method });
    const r = routes[req.url.split('?')[0]] || routes[req.url];
    if (typeof r === 'function') { r(req, res); return; }
    if (!r) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('no'); return; }
    const send = () => { const body = r.body === undefined ? '' : r.body; const headers = { 'content-type': r.type || 'text/html; charset=utf-8', ...(r.headers || {}) }; if (!('content-length' in headers) && !('Content-Length' in headers)) headers['content-length'] = Buffer.byteLength(body); res.writeHead(r.status || 200, headers); res.end(body); };
    if (r.delayMs) setTimeout(send, r.delayMs); else send();
  });
  return new Promise((resolve) => {
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      resolve({ port, origin: `http://127.0.0.1:${port}`, hits, close: () => new Promise((r) => { s.closeAllConnections && s.closeAllConnections(); s.close(r); }) });
    });
  });
}

/** A page that changes with the colour scheme, with a tall block under it. */
function page({ title = 'A test page', body = '<h1>Hello</h1>', height = 1500, extra = '' } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>:root{color-scheme:light dark}body{margin:0;background:#fff;color:#000}@media(prefers-color-scheme:dark){body{background:#102030;color:#fff}}.tall{height:${height}px;background:linear-gradient(#f00,#00f)}</style>${extra}</head><body>${body}<div class="tall"></div></body></html>`;
}

/** A stand-in shooter: a real PNG at the size asked for, no browser. `fail(job)` may return an error to throw. */
function fakeShooter({ fail = null, settled = null, delayMs = 0, extra = null } = {}) {
  const calls = [];
  return {
    calls, drawn: [], closed: false,
    async shoot(job, { ctl } = {}) {
      calls.push(job);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (ctl && ctl.cancelled) throw Object.assign(new Error('Stopped.'), { code: 'cancelled', cancelled: true });
      const err = fail && fail(job);
      if (err) throw err;
      const w = job.size.width * job.size.ratio; const h = (job.full ? 2000 : job.size.height) * job.size.ratio;
      return { png: png(w, h, { rgb: job.scheme === 'dark' ? [20, 30, 50] : [240, 240, 240] }), pxWidth: w, pxHeight: h, cssWidth: job.size.width, cssHeight: job.full ? 2000 : job.size.height, status: 200,
        finalUrl: job.target.url || `file://${job.target.file}`, title: 'T', settled: settled || { state: 'settled', reason: null, waitedMs: 5 }, requests: { total: 1, hosts: [], blocked: [] }, truncated: false, ...(extra ? extra(job) : {}) };
    },
    async draw({ svg, width, height, assets }) { this.drawn.push({ svg, width, height, assets }); return png(Math.min(width, 64), Math.min(height, 64)); },
    async close() { this.closed = true; },
  };
}

module.exports = { png, page, server, fakeShooter };
