/* pdf2epub - layout analysis: reading order (multi-column band/gutter analysis),
 * header/footer removal, figure detection, paragraphs, headings, lists, hyphenation, CJK joining. */
(function (G) {
  'use strict';
  const P2E = G.P2E; const U = P2E.util;
  const L = P2E.layout = {};
  const isCJK = U.isCJKChar;
  const firstChar = s => { const t = s.replace(/^\s+/, ''); return t ? String.fromCodePoint(t.codePointAt(0)) : ''; };
  const lastChar = s => { const t = s.replace(/\s+$/, ''); if (!t) return ''; const a = Array.from(t); return a[a.length - 1]; };
  const TERMINAL = /[.!?。！？…:：”’"」』)）\]]$/;
  const BULLET_RE = /^\s*([•◦▪▫‣⁃●○■□►▸–—·\-*✓✔➢➤])\s+/;
  const OL_RE = /^\s*((\d{1,3})|([a-zA-Z])|([ivxlcdm]{1,6}))([.)、．])\s+/;
  // fonts that only set mathematics (TeX, MathTime, Symbol, STIX/Cambria math, xy-pic and picture fonts)
  const MATHFONT = /(^|[+_-])(cm(mi|sy|ex|bsy|mib|bx?ti?)?(mi|sy|ex)\d*|cm(mi|sy|ex)\d+|msbm|msam|eu(fm|sm|rm|ex|fb)|mt(mi|sy|ex|syn|msb|ms)|symbol|rsfs|stix\w*math|cambria ?math|euclid|mathematica|lmmath|latinmodern-?math|xits|asana|(tx|px)(sy|ex|mi|sya|exa)|esint|wasy|line\d|lcircle|xy(atip|btip|bsql|dash|comb|circ|eu)|stmary|bbold|dsrom)/i;
  const MATHCH = /[\u2190-\u23FF\u27C0-\u27EF\u2980-\u2AFF\u0391-\u03C9\u03D0-\u03F5±×÷√∞∑∏∫≠≤≥∈∉⊂⊃⊆⊇∪∩∧∨¬→⇒⇔↦∘′″]/;
  const EQNO_TAIL = /\(\s*[A-Z]?\d+(\.\d+)*[a-z]?\s*\)\s*$/;
  const CAPTION_RE = /^\s*(Figure|Fig\.?|Table|Chart|Plate|Exhibit|Diagram|Image|Photo|图|圖|表|插图)\s*[\dA-Za-z一二三四五六七八九十][\d.\-–:：]*/i;

  // ---------- fragments (pieces of text on one baseline, split at wide gaps)
  function buildFragments(runs, splitGapEm) {
    const rs = runs.filter(r => !r.rotated && r.str.length).sort((a, b) => a.y - b.y || a.x0 - b.x0);
    const lines = [];
    for (const r of rs) {
      let best = null;
      for (let i = lines.length - 1; i >= 0 && i >= lines.length - 12; i--) {
        const l = lines[i];
        const tol = 0.32 * Math.min(r.fs, l.fs);
        if (Math.abs(r.y - l.y) <= tol) { best = l; break; }
        // superscript / subscript: smaller run overlapping the line's x-height band
        if (r.fs < 0.85 * l.fs && r.y < l.y && r.y > l.top + 0.1 * l.fs && r.str.trim().length <= 6) { best = l; r.sup = true; break; }
        if (r.fs < 0.85 * l.fs && r.y > l.y && r.y < l.bottom + 0.35 * l.fs && r.top < l.y && r.str.trim().length <= 6) { best = l; r.sub = true; break; }
      }
      if (best) { best.runs.push(r); if (!r.sup && !r.sub && r.fs > best.fs) best.fs = r.fs; best.top = Math.min(best.top, r.top); best.bottom = Math.max(best.bottom, r.bottom); }
      else lines.push({ y: r.y, fs: r.fs, top: r.top, bottom: r.bottom, runs: [r] });
    }
    // small runs merged into a line by the baseline tolerance (TeX subscripts drop only ~0.15 em): classify
    // them against the line's main baseline
    for (const l of lines) {
      const big = Math.max(...l.runs.map(r => r.fs));
      const main = l.runs.filter(r => r.fs > 0.92 * big && r.str.trim());
      if (!main.length || main.length === l.runs.length) continue;
      const by = U.median(main.map(r => r.y));
      for (const r of l.runs) {
        if (r.sup || r.sub || !(r.fs < 0.85 * big) || r.str.trim().length > 8) continue;
        const d = r.y - by;
        if (d > 0.08 * big) r.sub = true; else if (d < -0.12 * big) r.sup = true;
      }
      l.y = by; l.fs = big;
    }
    // second pass: superscripts/subscripts that sit above their base line were met first (runs are sorted
    // top-down) and formed lines of their own; move each small run into the bigger line it belongs to
    for (const l of lines) { l.x0 = Math.min(...l.runs.map(r => r.x0)); l.x1 = Math.max(...l.runs.map(r => r.x1)); }
    for (const S of lines) {
      if (!S.runs.length) continue;
      const keep = [];
      for (const r of S.runs) {
        let host = null;
        if (r.str.trim().length <= 8) for (const B of lines) {
          if (B === S || !B.runs.length || !(r.fs < 0.85 * B.fs)) continue;
          if (r.x0 < B.x0 - 0.5 * B.fs || r.x0 > B.x1 + 0.6 * B.fs) continue;
          const d = r.y - B.y; // baseline offset; negative = above
          if (d < 0 && d > -0.75 * B.fs && d < -0.12 * B.fs) { host = B; r.sup = true; break; }
          if (d > 0 && d < 0.5 * B.fs && d > 0.08 * B.fs) { host = B; r.sub = true; break; }
        }
        if (host) { host.runs.push(r); host.x1 = Math.max(host.x1, r.x1); host.top = Math.min(host.top, r.top); host.bottom = Math.max(host.bottom, r.bottom); }
        else keep.push(r);
      }
      S.runs = keep;
    }
    for (let i = lines.length - 1; i >= 0; i--) if (!lines[i].runs.length) lines.splice(i, 1);
    const frags = [];
    for (const l of lines) {
      l.runs.sort((a, b) => a.x0 - b.x0);
      let cur = null;
      for (const r of l.runs) {
        // a whitespace run wider than 3 em (e.g. between two side-by-side chart axes) must not bridge the gap
        if (!r.str.trim() && r.x1 - r.x0 > 3 * l.fs) continue;
        const gap = cur ? r.x0 - cur.x1 : 0;
        const th = splitGapEm * l.fs;
        if (!cur || gap > th || gap < -2 * l.fs) {
          cur = { runs: [r], x0: r.x0, x1: r.x1, y: l.y, fs: l.fs, top: r.top, bottom: r.bottom, kind: 'text' };
          frags.push(cur);
        } else { cur.runs.push(r); cur.x1 = Math.max(cur.x1, r.x1); cur.top = Math.min(cur.top, r.top); cur.bottom = Math.max(cur.bottom, r.bottom); }
      }
    }
    for (const fr of frags) {
      const main = fr.runs.filter(r => !r.sup && !r.sub);
      fr.fs = main.length ? Math.max(...main.map(r => r.fs)) : fr.fs;
      fr.box = [fr.x0, fr.top, fr.x1, fr.bottom];
      fr.text = joinRunsPlain(fr.runs);
    }
    return frags;
  }
  // join runs on one line into plain text (spaces from geometry, none between CJK)
  function joinRunsPlain(runs) { return joinRunsSegments(runs).map(s => s.text).join(''); }
  function joinRunsSegments(runs) {
    const segs = []; let prev = null;
    // small-caps words set as a big initial + smaller capitals ("C" + "OMMUTATIVE"): no space after the initial
    const glue = new Set(), skip = new Set();
    for (let i = 0; i + 1 < runs.length; i++) {
      const a = runs[i]; if (!/(^|[\s.])\p{Lu}\s*$/u.test(a.str)) continue;
      let j = i + 1; if (!runs[j].str.trim() && j + 1 < runs.length) j++;
      const b = runs[j], ratio = b.fs / (a.fs || 1);
      if (/^\s*\p{L}/u.test(b.str) && ratio > 0.55 && ratio < 0.92 && b.x0 - a.x1 < 0.25 * a.fs && b.x0 - a.x1 > -0.2 * a.fs) { glue.add(b); if (j > i + 1) skip.add(runs[i + 1]); }
    }
    for (const r of runs) {
      if (skip.has(r)) continue;
      let s = r.str;
      if (glue.has(r)) { s = s.replace(/^\s+/, ''); if (segs.length) segs[segs.length - 1].text = segs[segs.length - 1].text.replace(/\s+$/, ''); segs.push({ text: s, bold: r.bold && !r.mono, italic: r.italic, mono: r.mono, sup: false, sub: false, href: r.href || null }); prev = r; continue; }
      if (prev) {
        const gap = r.x0 - prev.x1, fs = Math.min(prev.fs, r.fs) || 1;
        const pc = lastChar(prev.str), nc = firstChar(s);
        const prevSp = /\s$/.test(prev.str) || (segs.length && /\s$/.test(segs[segs.length - 1].text)), nextSp = /^\s/.test(s);
        if (pc && nc && isCJK(pc) && isCJK(nc)) { // never a space between two CJK characters
          if (segs.length) segs[segs.length - 1].text = segs[segs.length - 1].text.replace(/\s+$/, '');
          s = s.replace(/^\s+/, '');
        } else if (!prevSp && !nextSp) {
          const th = (pc && isCJK(pc)) || (nc && isCJK(nc)) ? 0.45 : 0.17;
          if (gap > th * fs) s = ' ' + s;
        }
      }
      s = s.replace(/([\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F])[ \t]+(?=[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F])/g, '$1');
      segs.push({ text: s, bold: r.bold && !r.mono, italic: r.italic, mono: r.mono, sup: !!r.sup, sub: !!r.sub, href: r.href || null });
      prev = r;
    }
    return segs;
  }
  L.joinRunsSegments = joinRunsSegments;

  // ---------- path geometry helpers
  function shapeInfo(e) {
    const O = G.pdfjsLib.OPS;
    if (e.kind !== 'path') return { curve: true, diag: true, rectOnly: false };
    let curve = false, diag = false, j = 0, px = 0, py = 0, segs = 0;
    const axis = Math.abs(e.ctm[1]) < 1e-6 && Math.abs(e.ctm[2]) < 1e-6 || Math.abs(e.ctm[0]) < 1e-6 && Math.abs(e.ctm[3]) < 1e-6;
    for (const op of e.ops) {
      if (op === O.moveTo) { px = e.coords[j]; py = e.coords[j + 1]; j += 2; }
      else if (op === O.lineTo) { const x = e.coords[j], y = e.coords[j + 1]; if (Math.abs(x - px) > 0.01 && Math.abs(y - py) > 0.01) diag = true; px = x; py = y; j += 2; segs++; }
      else if (op === O.curveTo) { curve = true; j += 6; }
      else if (op === O.curveTo2 || op === O.curveTo3) { curve = true; j += 4; }
      else if (op === O.rectangle) { j += 4; segs++; }
    }
    if (!axis) diag = true;
    return { curve, diag, rectOnly: !curve && !diag, segs };
  }
  const isWhiteish = c => c && c[0] > 245 && c[1] > 245 && c[2] > 245;
  const visible = e => e.kind === 'shading' || (e.stroke && !isWhiteish(e.strokeColor) && e.sa > 0.05) || (e.fill && (!isWhiteish(e.fillColor) || e.fillPat) && e.fa > 0.05);

  // cluster boxes (sweep over x) with a gap tolerance -> arrays of indices
  function clusterBoxes(boxes, gap) {
    const n = boxes.length, parent = new Int32Array(n).map((_, i) => i);
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const idx = [...Array(n).keys()].sort((a, b) => boxes[a][0] - boxes[b][0]);
    const active = [];
    for (const i of idx) {
      const b = boxes[i];
      for (let k = active.length - 1; k >= 0; k--) {
        const j = active[k];
        if (boxes[j][2] + gap < b[0]) { active.splice(k, 1); continue; }
        if (U.boxesTouch(b, boxes[j], gap)) parent[find(i)] = find(j);
      }
      active.push(i);
    }
    const groups = new Map();
    for (let i = 0; i < n; i++) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); }
    return [...groups.values()];
  }

  // ---------- per page: figures, images, bullets, rules
  function analyzeGraphics(pg, bodyFs, opts) {
    const W = pg.width, H = pg.height, pageArea = W * H;
    const els = pg.elements.filter(e => e.box && !U.boxEmpty(e.box) || (e.box && e.stroke && (e.box[2] - e.box[0] >= 0)));
    const usable = els.filter(e => !(U.boxArea(e.box) > 0.8 * pageArea && !e.stroke && (isWhiteish(e.fillColor) || !e.fill)));
    const vis = usable.filter(visible);
    const groups = clusterBoxes(vis.map(e => e.box), 3);
    const frags0 = buildFragments(pg.runs, 0.8);
    const figures = [], rules = [], bullets = [], loneQed = [];
    for (const g of groups) {
      const items = g.map(i => vis[i]);
      let box = null; for (const e of items) box = U.boxUnion(box, e.box);
      const w = box[2] - box[0], h = box[3] - box[1];
      const shapes = items.map(shapeInfo);
      const rectOnly = shapes.every(s => s.rectOnly);
      // tiny glyph-like marks left of a text line -> list bullets
      if (w < 0.75 * bodyFs && h < 0.75 * bodyFs && items.length <= 3) {
        const cy = (box[1] + box[3]) / 2;
        const fr = frags0.find(f => f.x0 >= box[2] - 0.5 && f.x0 - box[2] < 2.5 * f.fs && cy > f.top && cy < f.bottom);
        if (fr) { bullets.push({ box, frag: fr, ch: rectOnly ? '▪' : (items[0].fill ? '•' : '◦') }); continue; }
        if (items.length <= 1) continue;
      }
      // end-of-proof box (□ / ∎) drawn as a small square at the end of a text line → a character on that line
      if (w < 1.0 * bodyFs && h < 1.0 * bodyFs && w > 0.3 * bodyFs && Math.abs(w - h) < 0.3 * bodyFs && items.length <= 4) {
        const cy = (box[1] + box[3]) / 2;
        const fr = frags0.filter(f => f.x1 <= box[0] + 0.5 && cy > f.top && cy < f.bottom + 0.2 * f.fs).sort((p, q) => q.x1 - p.x1)[0];
        const ch = items.some(e => e.fill && !isWhiteish(e.fillColor)) && shapes.every(sh => sh.rectOnly) && items.length === 1 ? '∎' : '□';
        if (fr) { bullets.push({ box, frag: fr, ch, qed: true }); continue; }
        // on a line of its own (after a display): a one-character text line
        const tpl = pg.runs.find(r => Math.abs(r.fs - bodyFs) < 0.15 * bodyFs && r.str.trim());
        if (tpl && h > 0.4 * bodyFs) { loneQed.push(Object.assign({}, tpl, { str: ch, x0: box[0], x1: box[2], w: w, y: box[3], top: box[1], bottom: box[3] + 0.1 * bodyFs, bold: false, italic: false, sup: false, sub: false, virtual: true, href: null, font: Object.assign({}, tpl.font, { name: 'qed' }) })); continue; }
      }
      // thin rules
      if ((w < 2.5 || h < 2.5) && items.length <= 3) {
        const under = frags0.some(f => box[1] >= f.y - 0.3 * f.fs && box[1] <= f.bottom + 0.3 * f.fs && box[0] >= f.x0 - 2 && box[2] <= f.x1 + 2);
        if (!under && w > 0.3 * W) rules.push({ box });
        continue;
      }
      // text boxes / table grids / code backgrounds: axis-aligned rects with lots of text inside
      const inside = frags0.filter(f => U.boxArea(U.boxInter(f.box, box)) > 0.6 * U.boxArea(f.box));
      const textArea = inside.reduce((s, f) => s + U.boxArea(f.box), 0);
      if (rectOnly && (textArea / (w * h) > 0.1 || items.length <= 2)) continue;
      // a shaded / ruled bar behind a heading or a short text line is decoration, not a figure
      if (rectOnly && items.length <= 6 && inside.length > 0 && h < 3.5 * bodyFs) continue;
      if (items.length < 3 && w * h < 4 * bodyFs * bodyFs) continue;
      // fraction bars, radical signs and overlines of a formula: leave them to the display-equation pass
      // (which rasterises the whole formula region) instead of making a vector figure of half an equation
      if (h < 2.5 * bodyFs && w < 0.75 * W && items.every(e => { const ew = e.box[2] - e.box[0], eh = e.box[3] - e.box[1]; return Math.min(ew, eh) < 0.3 * bodyFs || (ew < 1.3 * bodyFs && eh < 1.6 * bodyFs); })) {
        const near = frags0.filter(f => U.boxesTouch(f.box, box, 0.8 * bodyFs));
        if (near.length && near.some(f => f.runs.some(r => MATHFONT.test(r.font.name) || MATHCH.test(r.str)))) continue;
      }
      figures.push({ box, elements: items, images: [], runs: [], pageNum: pg.pageNum });
    }
    // include invisible (white) elements that sit inside figure boxes, for faithful SVG
    for (const e of usable) if (!visible(e)) {
      const fg = figures.find(f => U.boxArea(U.boxInter(f.box, e.box)) > 0.5 * U.boxArea(e.box));
      if (fg) fg.elements.push(e);
    }
    // grab text labels iteratively: fragments inside / touching the (growing) figure box
    const taken = new Set();
    const bodyFont = opts.bodyFontName || '';
    // a fragment that is part of a running paragraph (has a long neighbour line at normal leading)
    const isBodyLine = fr => frags0.some(n => n !== fr && n.text.trim().length > 25 && Math.abs(n.fs - fr.fs) < 0.5 &&
      Math.abs(Math.abs(n.y - fr.y) - 1.35 * fr.fs) < 0.5 * fr.fs && (Math.abs(n.x0 - fr.x0) < 2 || Math.abs(n.x1 - fr.x1) < 2) &&
      n.runs[0].font.name === fr.runs[0].font.name);
    const capture = () => {
      let changed = true, pass = 0;
      while (changed && pass++ < 6) {
        changed = false;
        for (const fg of figures) {
          for (const fr of frags0) {
            if (fr.runs.every(r => taken.has(r))) continue;
            const txt = fr.text.trim();
            if (CAPTION_RE.test(txt) && txt.length > 12) continue;
            const g = Math.max(bodyFs, fr.fs);
            const grow = U.boxGrow(fg.box, 1.0 * g);
            const a = U.boxArea(fr.box) || 1;
            const inside = U.boxArea(U.boxInter(fr.box, U.boxGrow(fg.box, 0.3 * g))) >= 0.85 * a;
            const touching = U.boxArea(U.boxInter(fr.box, grow)) > 0;
            const fontDiff = fr.runs.some(r => r.font.name !== bodyFont) || Math.abs(fr.fs - bodyFs) > 0.06 * bodyFs;
            const short = txt.length <= 28 && (fr.x1 - fr.x0) < 0.6 * (fg.box[2] - fg.box[0]) + 2 * g;
            const within = U.boxArea(U.boxInter(fr.box, grow)) >= 0.9 * a;
            const fcx = (fr.x0 + fr.x1) / 2, gcx = (fg.box[0] + fg.box[2]) / 2, gw = fg.box[2] - fg.box[0];
            const titleAbove = fontDiff && short && fr.bottom <= fg.box[1] + 2 && fg.box[1] - fr.bottom < 2.5 * g && Math.abs(fcx - gcx) < 0.15 * gw && fr.x0 > fg.box[0] && fr.x1 < fg.box[2];
            const bodyLike = isBodyLine(fr);
            if (inside || (within && (fontDiff || short) && !bodyLike) || (touching && short && (fontDiff || !bodyLike)) || titleAbove) {
              for (const r of fr.runs) if (!taken.has(r)) { taken.add(r); fg.runs.push(r); }
              fg.box = U.boxUnion(fg.box, fr.box); changed = true;
            }
          }
          for (const r of pg.runs) if (r.rotated && !taken.has(r) && U.boxesTouch(r.box, U.boxGrow(fg.box, bodyFs), 0)) { taken.add(r); fg.runs.push(r); fg.box = U.boxUnion(fg.box, r.box); changed = true; }
        }
      }
    };
    capture();
    // merge overlapping or side-by-side close figures (e.g. a plot and its colour bar)
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < figures.length && !merged; i++) for (let j = i + 1; j < figures.length; j++) {
        const A = figures[i].box, B = figures[j].box;
        const vov = Math.min(A[3], B[3]) - Math.max(A[1], B[1]), hgap = Math.max(A[0], B[0]) - Math.min(A[2], B[2]);
        const side = vov > 0.5 * Math.min(A[3] - A[1], B[3] - B[1]) && hgap < 2.0 * bodyFs;
        if (U.boxesTouch(A, B, 2) || side) {
          const a = figures[i], b = figures.splice(j, 1)[0];
          a.box = U.boxUnion(a.box, b.box); a.elements = a.elements.concat(b.elements); a.runs = a.runs.concat(b.runs); merged = true; break;
        }
      }
    }
    capture();
    // images
    const standalone = [];
    for (const im of pg.images) {
      if (!im.box || U.boxEmpty(im.box)) continue;
      const bw = im.box[2] - im.box[0], bh = im.box[3] - im.box[1];
      if (bw < 3 || bh < 3) continue;
      const fg = figures.find(f => U.boxArea(U.boxInter(f.box, im.box)) > 0.3 * U.boxArea(im.box) && U.boxArea(im.box) < 0.9 * U.boxArea(f.box));
      if (fg) { fg.images.push(im); fg.box = U.boxUnion(fg.box, im.box); continue; }
      standalone.push(im);
    }
    // text drawn over a standalone photo is left in flow; text within a figure is removed from flow
    const runs = pg.runs.filter(r => !taken.has(r) && !r.rotated);
    runs.push(...loneQed);
    for (const b of bullets) {
      if (b.frag.runs.some(r => taken.has(r))) continue;
      const fr = b.frag; const r0 = fr.runs[0];
      if (b.qed) { runs.push(Object.assign({}, r0, { str: ' ' + b.ch, x0: b.box[0], x1: b.box[2], w: b.box[2] - b.box[0], y: fr.y, bold: false, italic: false, sup: false, sub: false, virtual: true, font: Object.assign({}, r0.font, { name: 'qed' }) })); continue; }
      if (BULLET_RE.test(fr.text)) continue;
      runs.push(Object.assign({}, r0, { str: b.ch + ' ', x0: b.box[0], x1: b.box[2], w: b.box[2] - b.box[0], bold: false, italic: false, sup: false, sub: false, virtual: true }));
    }
    for (const fg of figures) fg.runs.sort((a, b) => a.y - b.y || a.x0 - b.x0);
    return { figures, rules, images: standalone, runs };
  }

  // ---------- reading order: band / gutter analysis (recursive)
  function gapsOf(atoms, minGap) {
    const iv = atoms.map(a => [a.box[0], a.box[2]]).sort((a, b) => a[0] - b[0]);
    const gaps = []; let end = iv[0][1];
    for (let i = 1; i < iv.length; i++) { if (iv[i][0] - end >= minGap) gaps.push([end, iv[i][0]]); end = Math.max(end, iv[i][1]); }
    return gaps;
  }
  const ovl = (a, b) => Math.min(a[1], b[1]) - Math.max(a[0], b[0]);
  function orderAtoms(atoms, bodyFs, depth) {
    if (atoms.length < 2 || depth > 5) return [atoms.slice().sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])];
    const minGutter = 0.9 * bodyFs;
    const sorted = atoms.slice().sort((a, b) => a.box[1] - b.box[1]);
    const bands = [];
    for (const a of sorted) {
      const last = bands[bands.length - 1];
      const hgt = a.box[3] - a.box[1];
      if (last && a.box[1] < last.y1 - Math.min(2, 0.25 * hgt)) { last.atoms.push(a); last.y1 = Math.max(last.y1, a.box[3]); }
      else bands.push({ atoms: [a], y0: a.box[1], y1: a.box[3] });
    }
    for (const b of bands) { b.x0 = Math.min(...b.atoms.map(a => a.box[0])); b.x1 = Math.max(...b.atoms.map(a => a.box[2])); b.gaps = gapsOf(b.atoms, minGutter); }
    const groups = [];
    for (const b of bands) {
      const g = groups[groups.length - 1];
      if (g && g.gutters.length) {
        const keep = [];
        for (const gt of g.gutters) {
          const hit = b.gaps.find(bg => ovl(bg, gt) >= minGutter * 0.5);
          if (hit) keep.push([Math.max(hit[0], gt[0]), Math.min(hit[1], gt[1])]);
          else if (b.x1 <= gt[0] + 1 || b.x0 >= gt[1] - 1) keep.push(gt);
        }
        if (keep.length) { g.bands.push(b); g.gutters = keep; continue; }
      } else if (g && !b.gaps.length) { g.bands.push(b); continue; }
      groups.push({ bands: [b], gutters: b.gaps.slice() });
    }
    // bands just above a multi-column group that sit entirely inside one column belong to it
    // (e.g. column 2 starts higher than a heading that opens column 1)
    for (let k = 1; k < groups.length; k++) {
      const g = groups[k]; if (!g.gutters.length) continue;
      const prev = groups[k - 1];
      while (prev.bands.length) {
        const b = prev.bands[prev.bands.length - 1];
        const fits = g.gutters.every(gt => b.x1 <= (gt[0] + gt[1]) / 2 || b.x0 >= (gt[0] + gt[1]) / 2);
        if (!fits || b.y1 < g.bands[0].y0 - 3 * bodyFs) break;
        g.bands.unshift(prev.bands.pop());
      }
    }
    for (let k = groups.length - 1; k >= 0; k--) if (!groups[k].bands.length) groups.splice(k, 1);
    const flows = [];
    let single = null;
    for (const g of groups) {
      const ga = g.bands.flatMap(b => b.atoms);
      const y0 = g.bands[0].y0, y1 = g.bands[g.bands.length - 1].y1;
      const x0 = Math.min(...ga.map(a => a.box[0])), x1 = Math.max(...ga.map(a => a.box[2]));
      let cols = null;
      if (g.gutters.length && (g.bands.length >= 2 || (y1 - y0) >= 3 * bodyFs)) {
        const cuts = g.gutters.map(gt => (gt[0] + gt[1]) / 2).sort((a, b) => a - b);
        cols = cuts.map(() => []).concat([[]]);
        for (const a of ga) { const cx = (a.box[0] + a.box[2]) / 2; let k = 0; while (k < cuts.length && cx > cuts[k]) k++; cols[k].push(a); }
        const edges = [x0, ...cuts, x1];
        const ok = cols.every((c, k) => c.length && (edges[k + 1] - edges[k]) >= 0.12 * (x1 - x0));
        // a real text column has several long lines; indented display equations next to short words
        // ("and", "but") must not be mistaken for a two-column layout
        const textCols = cols.filter(c => c.filter(a => a.kind === 'text' && a.text.length > 20).length >= 2).length;
        const anyFig = cols.some(c => c.some(a => a.kind !== 'text'));
        if (!ok || textCols < (anyFig ? 1 : 2)) cols = null;
      }
      if (cols) {
        single = null;
        for (const c of cols) for (const fl of orderAtoms(c, bodyFs, depth + 1)) flows.push(fl);
      } else {
        const ordered = [];
        for (const b of g.bands) ordered.push(...b.atoms.slice().sort((p, q) => (p.y || p.box[1]) - (q.y || q.box[1]) || p.box[0] - q.box[0]));
        if (single) single.push(...ordered); else { single = ordered; flows.push(single); }
      }
    }
    return flows;
  }
  L.orderAtoms = orderAtoms;

  // ---------- lines within a flow
  function flowLines(flow) {
    const out = []; let cur = null;
    for (const a of flow) {
      if (a.kind !== 'text') { cur = null; out.push(a); continue; }
      if (cur && Math.abs(a.y - cur.y) <= 0.35 * Math.min(a.fs, cur.fs) && a.x0 >= cur.x1 - 1) {
        cur.runs.push(...a.runs); cur.x1 = Math.max(cur.x1, a.x1); cur.top = Math.min(cur.top, a.top); cur.bottom = Math.max(cur.bottom, a.bottom); cur.fs = Math.max(cur.fs, a.fs);
      } else { cur = { kind: 'line', runs: a.runs.slice(), x0: a.x0, x1: a.x1, y: a.y, fs: a.fs, top: a.top, bottom: a.bottom, page: a.page }; out.push(cur); }
    }
    for (const l of out) if (l.kind === 'line') {
      l.runs.sort((p, q) => p.x0 - q.x0);
      l.segs = joinRunsSegments(l.runs);
      l.text = l.segs.map(s => s.text).join('');
      const main = l.runs.filter(r => !r.sup && !r.sub && r.str.trim());
      const chars = main.reduce((s, r) => s + r.str.trim().length, 0) || 1;
      l.boldAll = main.length > 0 && main.every(r => r.bold || !r.str.trim());
      l.italicAll = main.length > 0 && main.every(r => r.italic || !r.str.trim());
      l.monoAll = main.length > 0 && main.every(r => r.mono || !r.str.trim());
      l.serif = main.filter(r => r.font.serif).reduce((s, r) => s + r.str.length, 0) / chars > 0.5;
      const fcount = {}; for (const r of main) fcount[r.font.name] = (fcount[r.font.name] || 0) + r.str.trim().length;
      l.fontMain = Object.keys(fcount).sort((a, b) => fcount[b] - fcount[a])[0] || '';
      l.box = [l.x0, l.top, l.x1, l.bottom];
    }
    return out;
  }

  // ---------- display equations: centred math lines, lines ending in an equation number, and the
  // numerator / denominator / limit lines stacked around them become one raster figure
  function mathRatio(l) {
    let m = 0, n = 0;
    for (const r of l.runs) { const t = r.str.replace(/\s+/g, ''); if (!t) continue; n += t.length; if (MATHFONT.test(r.font.name) || (r.sup || r.sub)) m += t.length; else m += [...t].filter(c => MATHCH.test(c)).length; }
    return n ? m / n : 0;
  }
  function displayEquations(items, colX0, colX1, bodyFs) {
    const colW = colX1 - colX0; if (!(colW > 4 * bodyFs)) return items;
    const info = new Map();
    for (const it of items) if (it.kind === 'line') {
      const l = it, fs = l.fs || bodyFs, t = l.text.trim();
      const eq = EQNO_TAIL.exec(t);
      let eqno = false, coreX1 = l.x1;
      if (eq) { // the number must be set off to the right
        const pre = t.slice(0, eq.index).trim();
        const runsBefore = l.runs.filter(r => r.str.trim() && r.x1 <= l.x1 - (eq[0].trim().length * 0.35 * fs));
        coreX1 = runsBefore.length ? Math.max(...runsBefore.map(r => r.x1)) : l.x0;
        const tailX0 = Math.min(...l.runs.filter(r => r.x0 >= coreX1 - 0.1 && r.str.trim()).map(r => r.x0).concat([l.x1]));
        eqno = l.x1 > colX1 - 2.5 * fs && (tailX0 - coreX1 > 1.2 * fs || !pre);
      }
      const mr = mathRatio(l);
      const cx = (l.x0 + coreX1) / 2;
      const centred = l.x0 > colX0 + 1.2 * fs && coreX1 < colX1 - 1.2 * fs && Math.abs(cx - (colX0 + colX1) / 2) < 0.22 * colW;
      const rel = /[=≤≥≠<>∈∉⊂⊆⊃⊇→⇒⇔↦≅≃≡∼≈]/.test(t);
      // words set in the text font: three or more mean this is a sentence (a list item, a run-in theorem), not a display
      let prose = 0; for (const r of l.runs) if (!MATHFONT.test(r.font.name)) prose += (r.str.match(/\b[A-Za-z]{3,}\b/g) || []).length;
      const listy = BULLET_RE.test(t) || OL_RE.test(t) || /^\(?([ivx]{1,4}|[a-z]|\d{1,2})\)\s/.test(t);
      const disp = !CAPTION_RE.test(t) && t.length < 260 && (eqno ? !(listy && prose >= 3) : (centred && !listy && prose < 3 && (mr >= 0.3 || (rel && mr >= 0.12) || (rel && t.length < 60))));
      info.set(l, { eqno, mr, disp, coreX1, fs });
    }
    const out = []; let i = 0;
    const isSat = (l, g) => {
      const inf = info.get(l); if (!inf || inf.disp) return !!inf;
      const fs = inf.fs, t = l.text.trim();
      const vgap = l.top > g.box[3] ? l.top - g.box[3] : g.box[1] - l.bottom;
      if (vgap > 0.9 * fs) return false;
      if (l.x0 < g.box[0] - 1.5 * fs || l.x1 > g.box[2] + 1.5 * fs) return false;
      if (l.x0 < colX0 + 0.8 * fs && l.x1 > colX1 - 2 * fs) return false; // full-width text line
      return inf.mr >= 0.4 || t.length <= 6 || EQNO_TAIL.test(t);
    };
    while (i < items.length) {
      const it = items[i];
      const inf = it.kind === 'line' && info.get(it);
      if (!inf || !inf.disp) { out.push(it); i++; continue; }
      // grow a group around the display line
      const g = { lines: [it], box: [it.x0, it.top, it.x1, it.bottom] };
      // satellites already emitted just before (numerators, upper limits)
      while (out.length && out[out.length - 1].kind === 'line' && isSat(out[out.length - 1], g)) { const l = out.pop(); g.lines.unshift(l); g.box = U.boxUnion(g.box, [l.x0, l.top, l.x1, l.bottom]); }
      let j = i + 1;
      while (j < items.length) {
        const n = items[j];
        if (n.kind === 'line') {
          const ni = info.get(n);
          const close = ni && ((ni.disp && (n.top - g.box[3]) < 1.0 * ni.fs) || isSat(n, g));
          if (!close) break;
          g.lines.push(n); g.box = U.boxUnion(g.box, [n.x0, n.top, n.x1, n.bottom]); j++;
        } else if (n.kind === 'hr' && n.box[1] < g.box[3] + bodyFs && n.box[2] - n.box[0] < colW * 0.9) { g.box = U.boxUnion(g.box, n.box); j++; }
        else break;
      }
      const fs = Math.max(...g.lines.map(l => l.fs || bodyFs));
      const box = [g.box[0] - 0.3 * fs, g.box[1] - 0.12 * fs, g.box[2] + 0.3 * fs, g.box[3] + 0.12 * fs];
      // never bite into the neighbouring text lines (their ascenders/descenders would show as a row of dots)
      const pl = out.length && out[out.length - 1].kind === 'line' && out[out.length - 1].page === g.lines[0].page ? out[out.length - 1] : null;
      const nl = j < items.length && items[j].kind === 'line' && items[j].page === g.lines[0].page ? items[j] : null;
      if (pl && pl.bottom < g.box[1]) box[1] = Math.max(box[1], pl.bottom + 0.02 * fs);
      if (nl && nl.top > g.box[3]) box[3] = Math.min(box[3], Math.min(nl.top, nl.y - 0.78 * (nl.fs || fs)) - 0.02 * fs);
      const text = g.lines.slice().sort((a, b) => a.y - b.y).map(l => l.text.trim()).join(' ').replace(/\u21AA\uE000\s*→/g, '\u21AA').replace(/←\s*\uE000\u21A9/g, '\u21A9').replace(/\uE000/g, '');
      const page = g.lines[0].page;
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'figure' && prev.fig.equation && prev.page === page && box[1] - prev.box[3] < 0.5 * fs && box[3] > prev.box[1]) {
        // pieces of one equation (a big operator, a stacked limit) found as separate groups
        prev.box = prev.fig.box = U.boxUnion(prev.box, box); prev.fig.text += ' ' + text;
      } else out.push({ kind: 'figure', page, box, fig: { box, elements: [], images: [], runs: [], pageNum: page, forceRaster: 'display equation', equation: true, text, colW, colX0, colX1 } });
      i = j;
    }
    return out;
  }

  // ---------- paragraphs within a flow
  function flowParagraphs(items, bodyFs, pitchHint) {
    const lines = items.filter(i => i.kind === 'line');
    if (!lines.length) return items.map(i => ({ kind: i.kind, atom: i, page: i.page, box: i.box }));
    const bodyLines = lines.filter(l => Math.abs(l.fs - bodyFs) < 0.15 * bodyFs);
    const ref = bodyLines.length >= 3 ? bodyLines : lines;
    const xs0 = ref.map(l => l.x0).sort((a, b) => a - b), xs1 = ref.map(l => l.x1).sort((a, b) => a - b);
    const colX0 = xs0[Math.floor(xs0.length * 0.1)], colX1 = xs1[Math.floor(xs1.length * 0.9)];
    const pitches = [];
    for (let i = 1; i < lines.length; i++) { const d = lines[i].y - lines[i - 1].y; if (d > 0 && Math.abs(lines[i].fs - lines[i - 1].fs) < 0.1 * lines[i].fs) pitches.push(d / lines[i].fs); }
    // the book-wide line pitch is more reliable than a page's own median (pages full of displays and
    // theorem blocks have more paragraph gaps than ordinary line gaps)
    const pitchEm = (pitchHint && Math.abs(lines[0].fs - bodyFs) < 0.15 * bodyFs ? Math.min(pitchHint, U.median(pitches) || pitchHint) : 0) || U.median(pitches) || 1.25;
    const justified = ref.filter(l => colX1 - l.x1 < 1.0 * l.fs).length / ref.length > 0.55;
    items = displayEquations(items, colX0, colX1, bodyFs);
    const out = []; let para = null, prev = null;
    const close = () => { if (para) out.push(para); para = null; };
    for (const it of items) {
      if (it.kind !== 'line') { close(); prev = null; out.push({ kind: it.kind, atom: it, page: it.page, box: it.box }); continue; }
      const l = it; let brk = !para;
      let listStart = BULLET_RE.test(l.text) || (OL_RE.test(l.text) && !/^\s*\d+\.\d/.test(l.text));
      // a lone capital initial ("J. William") is a name, not a lettered list item
      if (listStart && /^\s*[I-Zi-z][.)]\s/.test(l.text) && !/^\s*[ivx]{1,4}[.)]\s/.test(l.text) && !/^\s*[ivxIVX][.)]\s/.test(l.text)) listStart = false;
      // "…ideal of / R. Then there are…": a marker-like start after a full justified line that did not end a
      // sentence or a lead-in is just a wrapped line
      if (listStart && para && prev && !para.list && !BULLET_RE.test(l.text) && prev.x1 > colX1 - 1.5 * l.fs && !/[:;.!?]$/.test(prev.text.trim())) listStart = false;
      if (para && prev) {
        const pitch = (l.y - prev.y) / l.fs;
        if (Math.abs(l.fs - prev.fs) > 0.12 * l.fs) brk = true;
        else if (pitch > Math.max(pitchEm * 1.28, pitchEm + 0.3) || pitch < -0.5) brk = true;
        else if (l.boldAll !== prev.boldAll && (para.lines.every(x => x.boldAll) || l.boldAll && l.text.length < 120 && l.x1 < colX1 - 2 * l.fs)) brk = true;
        else if (l.monoAll !== prev.monoAll) brk = true;
        // a short line in another type family (e.g. a sans run-in heading above serif text) ends the paragraph
        else if (l.fontMain !== prev.fontMain && l.serif !== prev.serif && (prev.x1 < colX1 - 2 * l.fs || l.x1 < colX1 - 2 * l.fs) && !para.list) brk = true;
        else if (listStart) brk = true;
        else if (para.list && Math.abs(l.x0 - para.listTextX) < 0.7 * l.fs) brk = false;
        else if (l.x0 > prev.x0 + 0.8 * l.fs && !para.list && !l.monoAll) brk = true;
        else if (justified && prev.x1 < colX1 - 2.0 * l.fs && TERMINAL.test(prev.text.trim()) && !prev.monoAll) brk = true;
        else if (!justified && prev.x1 < colX0 + 0.55 * (colX1 - colX0) && TERMINAL.test(prev.text.trim()) && !prev.monoAll) brk = true;
      }
      if (brk) {
        close();
        para = { kind: 'para', lines: [l], page: l.page, colX0, colX1 };
        if (listStart) {
          para.list = true;
          const m = l.text.match(BULLET_RE) || l.text.match(OL_RE);
          // x where item text starts: first run after the marker
          let acc = '', tx = l.x0;
          for (const r of l.runs) { if (acc.trim().length >= m[0].trim().length) { tx = r.x0; break; } acc += r.str; tx = r.x1; }
          para.listTextX = tx;
        }
      } else para.lines.push(l);
      prev = l;
    }
    close();
    return out;
  }

  // ---------- turn lines of a paragraph into styled segments (hyphenation + CJK aware)
  // a TeX "\not" (negation slash, U+0338) drawn over a relation: compose to the negated symbol
  const NEG = { '=': '≠', '∈': '∉', '⊂': '⊄', '⊃': '⊅', '⊆': '⊈', '⊇': '⊉', '≡': '≢', '∣': '∤', '|': '∤', '<': '≮', '>': '≯', '≤': '≰', '≥': '≱', '∼': '≁', '≃': '≄', '≅': '≇', '≈': '≉', '∃': '∄', '∋': '∌' };
  // spacing accents overprinted on the following letter (TeX: \=u -> "¯u"): compose to one character
  const ACC = { '\u00AF': '\u0304', '\u00B4': '\u0301', '\u02C6': '\u0302', '\u02DC': '\u0303', '\u00A8': '\u0308', '\u02D9': '\u0307', '\u02D8': '\u0306', '\u02C7': '\u030C', '\u02DA': '\u030A', '\u00B8': '\u0327' };
  const composeAccents = t => t.replace(/([\u00AF\u00B4\u02C6\u02DC\u00A8\u02D9\u02D8\u02C7\u02DA])([A-Za-z\u0131\u0237])/g, (a, acc, ch) => ((ch === '\u0131' ? 'i' : ch === '\u0237' ? 'j' : ch) + ACC[acc]).normalize('NFC'));
  function fixNegations(segs) {
    for (const x of segs) if (/[\u00AF\u00B4\u02C6\u02DC\u00A8\u02D9\u02D8\u02C7\u02DA]/.test(x.text)) x.text = composeAccents(x.text);
    // hook arrows: the hook glyph (marked \uE000 above) followed/preceded by an arrow glyph
    const all = segs.map(x => x.text).join('');
    if (all.includes('\uE000')) {
      for (let i = 0; i < segs.length; i++) {
        segs[i].text = segs[i].text.replace(/\u21AA\uE000\s*[→\u2192]/g, '\u21AA').replace(/[←\u2190]\s*\uE000\u21A9/g, '\u21A9');
        if (/\u21AA\uE000\s*$/.test(segs[i].text) && segs[i + 1] && /^\s*→/.test(segs[i + 1].text)) { segs[i].text = segs[i].text.replace(/\uE000\s*$/, ''); segs[i + 1].text = segs[i + 1].text.replace(/^\s*→/, ''); }
        segs[i].text = segs[i].text.replace(/\uE000/g, '');
      }
    }
    for (let i = 0; i < segs.length; i++) {
      if (!segs[i].text.includes('\u0338')) continue;
      // pull the next relation into this segment when the slash ends it
      if (/\u0338\s*$/.test(segs[i].text) && segs[i + 1]) {
        const m = /^\s*(.)/u.exec(segs[i + 1].text);
        if (m && NEG[m[1]]) { segs[i].text = segs[i].text.replace(/\u0338\s*$/, NEG[m[1]]); segs[i + 1].text = segs[i + 1].text.replace(/^\s*./u, ''); continue; }
      }
      segs[i].text = segs[i].text.replace(/\u0338\s*(.)/gu, (a, r) => NEG[r] || r).replace(/(.)\s*\u0338/gu, (a, r) => NEG[r] || r).replace(/\u0338/g, '');
    }
    return segs.filter(x => x.text.length);
  }
  function paraSegments(p, hyphenWords) {
    const segs = [];
    p.lines.forEach((l, i) => {
      let ls = l.segs.map(s => Object.assign({}, s));
      if (i > 0 && segs.length) {
        const prevSeg = segs[segs.length - 1];
        const pt = prevSeg.text.replace(/\s+$/, ''); prevSeg.text = pt;
        const nt = ls.length ? ls[0].text.replace(/^\s+/, '') : ''; if (ls.length) ls[0].text = nt;
        const pc = lastChar(pt), nc = firstChar(nt);
        if (/[A-Za-z\u00C0-\u024F][-\u00AD\u2010]$/.test(pt) && /^[a-z\u00DF-\u024F]/.test(nt)) {
          const head = (pt.match(/([A-Za-z\u00C0-\u024F]+)[-\u00AD\u2010]$/) || [])[1] || '';
          const tail = (nt.match(/^([A-Za-z\u00C0-\u024F]+)/) || [])[1] || '';
          const keep = pt.endsWith('-') && hyphenWords.has((head + '-' + tail).toLowerCase()) && !hyphenWords.has((head + tail).toLowerCase() + '#');
          if (!keep) prevSeg.text = pt.slice(0, -1);
        } else if (pc && nc && (isCJK(pc) || isCJK(nc))) { /* CJK: join without space */ }
        else if (pc === '\u00AD') prevSeg.text = pt.slice(0, -1);
        else if (pt && nt) prevSeg.text = pt + ' ';
      }
      segs.push(...ls);
    });
    // merge adjacent segments with identical style
    const out = [];
    for (const s of segs) {
      const o = out[out.length - 1];
      if (o && o.bold === s.bold && o.italic === s.italic && o.mono === s.mono && o.sup === s.sup && o.sub === s.sub && o.href === s.href) o.text += s.text;
      else out.push(Object.assign({}, s));
    }
    // style of whitespace-only segments should not split formatting
    return out.filter(s => s.text.length);
  }

  // ---------- header / footer detection
  function headerFooterFilter(pages) {
    const N = pages.length;
    const key = t => t.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
    const PAGENUM = /^\s*([-–—·•|]?\s*(page|p\.|pg\.?|第)?\s*([0-9]{1,4}|[ivxlcdm]{1,7})\s*(页|頁|of\s*\d+|\/\s*\d+)?\s*[-–—·•|]?)\s*$/i;
    const counts = new Map();
    for (const pg of pages) {
      const seen = new Set();
      for (const f of pg.frags) {
        const zone = f.bottom < pg.height * 0.1 ? 'T' : f.top > pg.height * 0.9 ? 'B' : null; f.zone = zone;
        if (!zone) continue;
        const k = zone + ':' + key(f.text); if (seen.has(k)) continue; seen.add(k);
        counts.set(k, (counts.get(k) || 0) + 1);
        // same text at the same height on several pages (running heads that change per chapter)
        const ky = k + '@' + Math.round(f.y / 3); counts.set(ky, (counts.get(ky) || 0) + 1);
      }
    }
    let removed = 0;
    for (const pg of pages) {
      pg.frags = pg.frags.filter(f => {
        if (!f.zone) return true;
        const c = counts.get(f.zone + ':' + key(f.text)) || 0;
        const cy = counts.get(f.zone + ':' + key(f.text) + '@' + Math.round(f.y / 3)) || 0;
        const rep = N >= 2 && (c >= Math.max(2, Math.ceil(N * 0.4)) || (cy >= 3 && key(f.text).length >= 3));
        const num = PAGENUM.test(f.text);
        if (rep || num) { removed++; return false; }
        return true;
      });
    }
    return removed;
  }

  // ---------- main entry: pages (from pdfx.analyzePage) -> blocks
  L.build = (pages, opts) => {
    opts = opts || {};
    // CJK angle brackets in a non-CJK book are mathematical angle brackets
    { let cj = 0, all = 0; for (const pg of pages) for (const r of pg.runs) { all += r.str.length; for (const ch of r.str) if (isCJK(ch)) cj++; }
      if (cj < 0.02 * all) for (const pg of pages) for (const r of pg.runs) if (/[\u3008\u3009]/.test(r.str)) r.str = r.str.replace(/\u3008/g, '\u27E8').replace(/\u3009/g, '\u27E9'); }
    // TeX extension fonts (cmex, MathTime mtex...) put the glyph origin at the TOP of big operators and
    // delimiters, so ∑/∏/⋂ in running text sit ~0.75 em above the baseline and would form a line of their own
    for (const pg of pages) for (const r of pg.runs) if (/^(cm|lm|eu|tx|px)ex\d|^mtex|^cmex|^msbmex|stixsize|^ex\d/i.test(r.font.name) && !r.cmexFixed) {
      const y0 = r.y; r.cmexFixed = true;
      r.top = Math.min(r.top, y0 - 0.05 * r.fs); r.bottom = Math.max(r.bottom, y0 + 1.05 * r.fs); r.y = y0 + 0.75 * r.fs;
    }
    // TeX \not mapped to a SPACE by the PDF's ToUnicode (InDesign does this for 'negationslash'): a symbol-font
    // space that is not pdf.js's inter-glyph space (that one follows a glyph of the same font) and sits right
    // before a relation is the slash: ' =' → '≠'
    for (const pg of pages) {
      const R = pg.runs;
      for (let k = 1; k < R.length; k++) {
        const r = R[k];
        if (r.str !== ' ' || !/^(cm|lm)sy\d|^mtsy|^msbm|^cmbsy|^txsy|^pxsy/i.test(r.font.name)) continue;
        const pv = R[k - 1];
        if (pv.font.name === r.font.name && pv.str.trim()) continue;
        const nx = R.slice(k + 1, k + 4).find(x => x.str.trim());
        if (!nx || Math.abs(nx.y - r.y) > 0.2 * r.fs || nx.x0 - r.x0 > 0.8 * r.fs || nx.x0 < r.x0 - 0.2 * r.fs) continue;
        const m = nx.str.match(/^(\s*)([=∈⊂⊃⊆⊇≡∼≃≅<>≤≥∣])/);
        if (!m) continue;
        nx.str = m[1] + (m[2] + '\u0338').normalize('NFC') + nx.str.slice(m[0].length);
        r.str = '';
      }
      pg.runs = R.filter(r => r.str !== '');
    }
    // TeX \not: a slash glyph drawn over a relation that came earlier in the stream (∈ ⟨ / → ∉ ⟨)
    for (const pg of pages) {
      const slashes = pg.runs.filter(r => MATHFONT.test(r.font.name) && /^\s*[\/\u0338]\s*$/.test(r.str));
      if (!slashes.length) continue;
      const kill = new Set();
      for (const sl of slashes) {
        const cx = (sl.x0 + sl.x1) / 2;
        for (const r of pg.runs) {
          if (r === sl || kill.has(r) || Math.abs(r.y - sl.y) > 0.35 * sl.fs || r.x1 < sl.x0 || r.x0 > sl.x1) continue;
          const ch = [...r.str]; if (!ch.length) continue;
          const w = (r.x1 - r.x0) / ch.length;
          const k = ch.findIndex((c, idx) => /[∈∋=⊂⊃⊆⊇<>≤≥∼≃≅≡∣≺≻]/.test(c) && Math.abs(r.x0 + (idx + 0.5) * w - cx) < 0.45 * Math.max(w, sl.x1 - sl.x0));
          if (k < 0) continue;
          ch[k] = (ch[k] + '\u0338').normalize('NFC'); r.str = ch.join(''); kill.add(sl); break;
        }
      }
      if (kill.size) pg.runs = pg.runs.filter(r => !kill.has(r));
    }
    // TeX AMS/symbol fonts whose glyph names pdf.js maps into the Armenian/Hebrew blocks
    for (const pg of pages) for (const r of pg.runs) if (MATHFONT.test(r.font.name) && /[\u0589\u0592\u0593]/.test(r.str)) {
      r.str = r.str.replace(/\u0589/g, '\u21A0').replace(/\u0592/g, '\u21AA\uE000').replace(/\u0593/g, '\uE000\u21A9');
    }
    // body font size: char-weighted mode
    const fsList = [];
    for (const pg of pages) for (const r of pg.runs) if (!r.rotated) fsList.push([r.fs, r.str.trim().length]);
    const bodyFs = U.mode(fsList, 0.25) || 10;
    const fontChars = new Map();
    for (const pg of pages) for (const r of pg.runs) if (!r.rotated && Math.abs(r.fs - bodyFs) < 0.3) fontChars.set(r.font.name, (fontChars.get(r.font.name) || 0) + r.str.length);
    let serifChars = 0, allChars = 0;
    for (const pg of pages) for (const r of pg.runs) if (!r.rotated && Math.abs(r.fs - bodyFs) < 0.3) { const n = r.str.trim().length; allChars += n; if (r.font.serif) serifChars += n; }
    const bodySerif = serifChars * 2 > allChars;
    opts = Object.assign({}, opts, { bodyFontName: [...fontChars.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0])[0] || '' });
    // graphics per page
    for (const pg of pages) {
      if (pg.failed) { // unreadable page: one full-page raster figure
        pg.figures = [{ box: [0, 0, pg.width, pg.height], elements: [], images: [], runs: [], pageNum: pg.pageNum, forceRaster: 'page content could not be parsed', wholePage: true }];
        pg.rules = []; pg.rasters = []; pg.frags = []; continue;
      }
      let g;
      try { g = analyzeGraphics(pg, bodyFs, opts); }
      catch (e) {
        console.warn('graphics', pg.pageNum, e);
        if (opts.warn) opts.warn(`Page ${pg.pageNum}: figure detection failed (${e.message || e}); its text was kept, graphics skipped.`);
        g = { figures: [], rules: [], images: [], runs: pg.runs };
      }
      pg.figures = g.figures; pg.rules = g.rules; pg.rasters = g.images;
      // attach links
      for (const r of g.runs) { const cx = (r.x0 + r.x1) / 2, cy = (r.top + r.bottom) / 2; const ln = pg.links.find(k => cx >= k.box[0] && cx <= k.box[2] && cy >= k.box[1] - 1 && cy <= k.box[3] + 1); if (ln) r.href = ln.url; }
      pg.frags = buildFragments(g.runs, 0.8);
      for (const f of pg.frags) f.page = pg.pageNum;
    }
    // repeated decoration images in margins
    const imgPages = new Map();
    for (const pg of pages) for (const im of pg.rasters) if (im.id) { const s = imgPages.get(im.id) || new Set(); s.add(pg.pageNum); imgPages.set(im.id, s); }
    for (const pg of pages) pg.rasters = pg.rasters.filter(im => !(im.id && imgPages.get(im.id).size >= Math.max(3, pages.length * 0.5) && (im.box[3] < pg.height * 0.12 || im.box[1] > pg.height * 0.88)));
    const hfRemoved = opts.removeHeaders === false ? 0 : headerFooterFilter(pages);
    // hyphenation dictionary: words seen with an in-line hyphen, and unhyphenated
    const hyphenWords = new Set();
    for (const pg of pages) for (const f of pg.frags) {
      for (const m of f.text.matchAll(/([A-Za-z]+-[A-Za-z]+)/g)) hyphenWords.add(m[1].toLowerCase());
      for (const m of f.text.matchAll(/([A-Za-z]{4,})/g)) hyphenWords.add(m[1].toLowerCase() + '#');
    }
    // book-wide body line pitch (in em): the most common baseline distance between consecutive body lines
    const pv = [];
    for (const pg of pages) {
      const fs = pg.frags.filter(f => Math.abs(f.fs - bodyFs) < 0.12 * bodyFs).sort((a, b) => a.y - b.y || a.x0 - b.x0);
      for (let k = 1; k < fs.length; k++) { const d = fs[k].y - fs[k - 1].y; if (d > 0.9 * bodyFs && d < 2.2 * bodyFs && fs[k].x0 < fs[k - 1].x1 && fs[k].x1 > fs[k - 1].x0) pv.push([d / bodyFs, 1]); }
    }
    const bodyPitch = pv.length >= 20 ? U.mode(pv, 0.02) : 0;
    // reading order + paragraphs
    const blocks = [];
    // equation numbers set at the right margin: glue them to the equation on the same baseline so the
    // column analysis does not mistake a stack of "(2.1) (2.2)" for a text column
    for (const pg of pages) {
      const fr = pg.frags;
      for (let k = fr.length - 1; k >= 0; k--) {
        const e = fr[k]; if (!/^\(\s*[A-Z]?\d+(\.\d+)*[a-z]?\s*\)$/.test(e.text.trim())) continue;
        let best = null;
        for (const o of fr) if (o !== e && o.x1 <= e.x0 + 1 && Math.abs(o.y - e.y) < 0.6 * Math.max(o.fs, e.fs) && (!best || o.x1 > best.x1)) best = o;
        if (!best) {
          // equation set on two baselines (e.g. a fraction): take the closest line ending to the left within 1 em
          for (const o of fr) if (o !== e && o.x1 <= e.x0 + 1 && Math.abs((o.top + o.bottom) / 2 - (e.top + e.bottom) / 2) < 1.0 * e.fs && (!best || o.x1 > best.x1)) best = o;
        }
        if (!best) continue;
        best.runs = best.runs.concat(e.runs); best.x1 = e.x1; best.box = U.boxUnion(best.box, e.box);
        best.top = Math.min(best.top, e.top); best.bottom = Math.max(best.bottom, e.bottom); best.text = best.text + ' ' + e.text;
        fr.splice(k, 1);
      }
    }
    for (const pg of pages) {
      const atoms = pg.frags.slice();
      for (const fg of pg.figures) atoms.push({ kind: 'figure', fig: fg, box: fg.box, page: pg.pageNum });
      for (const im of pg.rasters) atoms.push({ kind: 'image', im, box: im.box, page: pg.pageNum });
      for (const r of pg.rules) atoms.push({ kind: 'hr', box: r.box, page: pg.pageNum });
      try {
        const flows = orderAtoms(atoms, bodyFs, 0);
        const pb = [];
        for (const fl of flows) {
          const items = flowLines(fl);
          const paras = flowParagraphs(items, bodyFs, bodyPitch);
          paras.forEach((p, i) => { p.flowStart = i === 0; p.flowEnd = i === paras.length - 1; });
          pb.push(...paras);
        }
        blocks.push(...pb);
      } catch (e) {
        // fall back to plain top-to-bottom order for this page
        console.warn('order', pg.pageNum, e);
        if (opts.warn) opts.warn(`Page ${pg.pageNum}: reading-order analysis failed (${e.message || e}); simple top-to-bottom order used.`);
        atoms.sort((a, b) => (a.box[1] - b.box[1]) || (a.box[0] - b.box[0]));
        const paras = flowParagraphs(flowLines(atoms), bodyFs, bodyPitch);
        paras.forEach((p, i) => { p.flowStart = i === 0; p.flowEnd = i === paras.length - 1; });
        blocks.push(...paras);
      }
    }
    // paragraph metrics
    for (const b of blocks) if (b.kind === 'para') {
      const chars = b.lines.reduce((s, l) => s + l.text.length, 0);
      b.fs = U.mode(b.lines.map(l => [l.fs, l.text.length]), 0.25);
      b.boldAll = b.lines.every(l => l.boldAll); b.italicAll = b.lines.every(l => l.italicAll); b.monoAll = b.lines.every(l => l.monoAll);
      b.serif = b.lines.filter(l => l.serif).length * 2 >= b.lines.length;
      b.text = b.lines.map(l => l.text).join(' ').trim(); b.chars = chars;
      b.box = b.lines.reduce((bb, l) => U.boxUnion(bb, l.box), null);
      b.y = b.lines[0].top;
    }
    // continuation of paragraphs across columns/pages (and across interleaved figures)
    for (let i = 0; i < blocks.length; i++) {
      const a = blocks[i]; if (a.kind !== 'para' || !a.flowEnd || a.monoAll) continue;
      let j = i + 1; while (j < blocks.length && (blocks[j].kind === 'figure' || blocks[j].kind === 'image') && j - i <= 3) j++;
      const b = blocks[j]; if (!b || b.kind !== 'para' || !b.flowStart || b.monoAll || b.list) continue;
      if (Math.abs(a.fs - b.fs) > 0.1 * a.fs || a.boldAll !== b.boldAll) continue;
      const at = a.text.trim(), bt = b.text.trim();
      const pc = lastChar(at), nc = firstChar(bt);
      const firstIndented = b.lines[0].x0 > b.colX0 + 0.8 * b.fs;
      const cont = !TERMINAL.test(at) && !firstIndented && (/^[a-z(\u00DF-\u024F]/.test(nc) || (isCJK(pc) && isCJK(nc)) || /[,;\-\u00AD–]$/.test(at) || (/[A-Za-z]$/.test(pc) && /^[A-Za-z]/.test(nc) && a.lines.length >= 2));
      if (!cont) continue;
      a.lines.push(...b.lines); a.text = (a.text + ' ' + b.text); a.flowEnd = b.flowEnd; a.chars += b.chars;
      const moved = blocks.splice(i + 1, j - i); moved.pop(); // remove figures + b
      blocks.splice(i + 1, 0, ...moved);
      i--; // re-check (may continue again)
    }
    // headings
    const cands = [];
    for (const b of blocks) if (b.kind === 'para') {
      const t = b.text; const cjk = U.cjkRatio(t) > 0.3;
      const maxLen = cjk ? 50 : 140;
      const big = b.fs >= bodyFs * 1.12;
      // slightly larger and in another family (serif vs sans) than the body: a heading set in a display face
      const centred = b.colX1 > b.colX0 && b.box[0] > b.colX0 + 2 * b.fs && Math.abs((b.box[0] + b.box[2]) / 2 - (b.colX0 + b.colX1) / 2) < 2 * b.fs;
      const styleHead = !centred && b.fs >= bodyFs * 1.04 && b.lines.length <= 2 && b.serif !== bodySerif && t.length < (cjk ? 30 : 90) && !/[.,;:，。；：]$/.test(t);
      const boldHead = b.boldAll && b.fs >= bodyFs * 0.95 && b.lines.length <= 2 && t.length < (cjk ? 30 : 90) && !/[.,;:，。；：]$/.test(t);
      const okShape = b.lines.length <= 3 && t.length <= maxLen && t.length > 0 && !b.list && !b.monoAll && !/^[\d\s\p{P}\p{S}]+$/u.test(t);
      if (okShape && (big || boldHead || styleHead) && !(/[.;,，。；]$/.test(t) && !big)) { b.isHeading = true; cands.push(b); }
    }
    const styles = [...new Set(cands.map(b => Math.round(b.fs * 2) / 2 + (b.boldAll ? 0.1 : 0)))].sort((a, b) => b - a);
    for (const b of cands) b.level = Math.min(6, styles.indexOf(Math.round(b.fs * 2) / 2 + (b.boldAll ? 0.1 : 0)) + 1);
    // captions
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i]; if (b.kind !== 'para' || b.isHeading || !CAPTION_RE.test(b.text) || b.text.length > 600) continue;
      b.isCaption = true;
      const near = [blocks[i - 1], blocks[i + 1]].find(n => n && (n.kind === 'figure' || n.kind === 'image') && n.box && b.box && !n.caption && Math.abs(((n.box[1] + n.box[3]) / 2) - ((b.box[1] + b.box[3]) / 2)) < (n.box[3] - n.box[1]) / 2 + 4 * b.fs);
      if (near) { near.caption = b; b.attached = true; }
    }
    for (const b of blocks) if (b.kind === 'para') { b.segs = fixNegations(paraSegments(b, hyphenWords)); b.text = b.segs.map(x => x.text).join(''); }
    return { blocks, bodyFs, hfRemoved };
  };
  L._internal = { buildFragments, orderAtoms, flowLines, flowParagraphs, headerFooterFilter };
})(window);
