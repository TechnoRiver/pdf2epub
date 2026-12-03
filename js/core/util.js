/* pdf2epub - shared helpers. Classic script, attaches to window.P2E */
(function (G) {
  'use strict';
  const P2E = G.P2E = G.P2E || {};
  const U = P2E.util = {};

  U.esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    // strip characters that are illegal in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  U.uuid = () => {
    const b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  U.sleep = ms => new Promise(r => setTimeout(r, ms));
  U.yieldUI = () => new Promise(r => setTimeout(r, 0));
  U.b64ToBytes = b64 => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  U.bytesToB64 = bytes => { let s = ''; const CH = 0x8000; for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH)); return btoa(s); };
  U.readFile = (file, as) => new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error);
    if (as === 'text') fr.readAsText(file, 'utf-8'); else if (as === 'dataurl') fr.readAsDataURL(file); else fr.readAsArrayBuffer(file);
  });
  U.loadScript = src => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.async = true;
    s.onload = () => res(); s.onerror = () => rej(new Error('Could not load ' + src));
    document.head.appendChild(s);
  });
  // ---- character classes
  U.isCJKChar = ch => {
    const c = ch.codePointAt(0);
    return (c >= 0x2E80 && c <= 0x2FDF) || (c >= 0x3000 && c <= 0x303F) || (c >= 0x3040 && c <= 0x30FF) ||
      (c >= 0x3100 && c <= 0x31BF) || (c >= 0x3200 && c <= 0x9FFF) || (c >= 0xAC00 && c <= 0xD7AF) ||
      (c >= 0xF900 && c <= 0xFAFF) || (c >= 0xFE30 && c <= 0xFE4F) || (c >= 0xFF00 && c <= 0xFFEF) ||
      (c >= 0x20000 && c <= 0x3134F);
  };
  U.cjkRatio = s => { let n = 0, t = 0; for (const ch of s) { if (/\s/.test(ch)) continue; t++; if (U.isCJKChar(ch)) n++; } return t ? n / t : 0; };
  // ---- 2D affine matrices [a,b,c,d,e,f] (same convention as pdf.js Util.transform)
  U.mul = (m1, m2) => [m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1], m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3], m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5]];
  U.apply = (p, m) => [p[0] * m[0] + p[1] * m[2] + m[4], p[0] * m[1] + p[1] * m[3] + m[5]];
  U.inv = m => { const d = m[0] * m[3] - m[1] * m[2] || 1e-12; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]; };
  U.scaleOf = m => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  U.rectBox = (x0, y0, x1, y1, m) => { // transform rectangle, return axis-aligned bbox
    const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(p => U.apply(p, m));
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  U.boxInter = (a, b) => { if (!a) return b; if (!b) return a; const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]; return r; };
  U.boxUnion = (a, b) => !a ? b.slice() : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  U.boxEmpty = b => !b || b[2] <= b[0] || b[3] <= b[1];
  U.boxArea = b => U.boxEmpty(b) ? 0 : (b[2] - b[0]) * (b[3] - b[1]);
  U.boxGrow = (b, d) => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
  U.boxesTouch = (a, b, gap) => a[0] - gap <= b[2] && b[0] - gap <= a[2] && a[1] - gap <= b[3] && b[1] - gap <= a[3];
  U.fmt = n => { const r = Math.round(n * 1000) / 1000; return Object.is(r, -0) ? '0' : String(r); };
  U.hex = (r, g, b) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  U.median = arr => { if (!arr.length) return 0; const a = arr.slice().sort((x, y) => x - y); return a[a.length >> 1]; };
  U.mode = (arr, q) => { const m = new Map(); let best = null, bc = -1; for (const [v, w] of arr) { const k = Math.round(v / q) * q; const c = (m.get(k) || 0) + w; m.set(k, c); if (c > bc) { bc = c; best = k; } } return best; };
  U.slug = s => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'book';
  U.normText = s => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  U.canvasToBlob = (cv, type, q) => new Promise(r => cv.toBlob(r, type, q));
  U.blobToBytes = async b => new Uint8Array(await b.arrayBuffer());
  // ---- compact PNG for black-and-white / grey artwork (equations): 4-bit greyscale when the canvas has no
  // colour, otherwise the browser's RGBA PNG. 4-bit grey keeps anti-aliasing (16 levels) at ~1/4 of the size.
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (buf) => { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const zlib = async (data) => {
    if (typeof CompressionStream === 'undefined') return null;
    const cs = new CompressionStream('deflate'); const w = cs.writable.getWriter(); w.write(data); w.close();
    return new Uint8Array(await new Response(cs.readable).arrayBuffer());
  };
  U.canvasToPngCompact = async (cv) => {
    const w = cv.width, h = cv.height;
    const px = cv.getContext('2d').getImageData(0, 0, w, h).data;
    // near-neutral colours only (dark grey text such as #2c2e35 counts as grey); otherwise keep full colour
    for (let i = 0; i < px.length; i += 4) { const r = px[i], g = px[i + 1], b = px[i + 2]; if (Math.max(r, g, b) - Math.min(r, g, b) > 20 || px[i + 3] < 250) return U.blobToBytes(await U.canvasToBlob(cv, 'image/png')); }
    const rowB = (w + 1) >> 1, raw = new Uint8Array((rowB + 1) * h);
    for (let y = 0; y < h; y++) {
      const o = y * (rowB + 1); raw[o] = 0;
      for (let x = 0; x < w; x++) { const o4 = (y * w + x) * 4; const v = ((px[o4] * 77 + px[o4 + 1] * 150 + px[o4 + 2] * 29) / 256 + 8) / 17 | 0; const q = v > 15 ? 15 : v; raw[o + 1 + (x >> 1)] |= (x & 1) ? q : q << 4; }
    }
    const idat = await zlib(raw); if (!idat) return U.blobToBytes(await U.canvasToBlob(cv, 'image/png'));
    const chunk = (type, data) => { const out = new Uint8Array(12 + data.length); const dv = new DataView(out.buffer); dv.setUint32(0, data.length); for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i); out.set(data, 8); dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length))); return out; };
    const ihdr = new Uint8Array(13); const dv = new DataView(ihdr.buffer); dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 4; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
})(window);
