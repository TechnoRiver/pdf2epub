/* pdf2epub - vector figure -> SVG converter (own implementation on top of pdf.js
 * operator lists), plus region rasteriser used as a fallback. */
(function (G) {
  'use strict';
  const P2E = G.P2E; const U = P2E.util;
  const S = P2E.pdfsvg = {};
  const f = U.fmt;

  function pathD(ops, coords) {
    const O = G.pdfjsLib.OPS; let d = '', j = 0, cx = 0, cy = 0, sx = 0, sy = 0;
    for (const op of ops) {
      switch (op) {
        case O.moveTo: cx = sx = coords[j++]; cy = sy = coords[j++]; d += `M${f(cx)} ${f(cy)}`; break;
        case O.lineTo: cx = coords[j++]; cy = coords[j++]; d += `L${f(cx)} ${f(cy)}`; break;
        case O.curveTo: d += `C${f(coords[j])} ${f(coords[j + 1])} ${f(coords[j + 2])} ${f(coords[j + 3])} ${f(coords[j + 4])} ${f(coords[j + 5])}`; cx = coords[j + 4]; cy = coords[j + 5]; j += 6; break;
        case O.curveTo2: d += `C${f(cx)} ${f(cy)} ${f(coords[j])} ${f(coords[j + 1])} ${f(coords[j + 2])} ${f(coords[j + 3])}`; cx = coords[j + 2]; cy = coords[j + 3]; j += 4; break;
        case O.curveTo3: d += `C${f(coords[j])} ${f(coords[j + 1])} ${f(coords[j + 2])} ${f(coords[j + 3])} ${f(coords[j + 2])} ${f(coords[j + 3])}`; cx = coords[j + 2]; cy = coords[j + 3]; j += 4; break;
        case O.closePath: d += 'Z'; cx = sx; cy = sy; break;
        case O.rectangle: { const x = coords[j++], y = coords[j++], w = coords[j++], h = coords[j++]; d += `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}Z`; cx = sx = x; cy = sy = y; break; }
      }
    }
    return d;
  }
  const mat = m => `matrix(${m.map(f).join(' ')})`;
  const col = c => U.hex(c[0], c[1], c[2]);
  const contains = (outer, inner) => outer[0] <= inner[0] + 0.5 && outer[1] <= inner[1] + 0.5 && outer[2] >= inner[2] - 0.5 && outer[3] >= inner[3] - 0.5;

  // Does this figure need raster fallback in "auto" mode?
  S.needsRaster = fig => {
    if (fig.forceRaster) return fig.forceRaster;
    // labels drawn with picture/diagram fonts (LaTeX line/circle fonts, xy-pic, Mathematica) have no faithful text form
    if (fig.runs.some(r => /(^|[+_-])(line\d|lcircle|xy\w*|mathematica|wasy)/i.test(r.font.name) || /[\u2700-\u27BF\u0589-\u0593]/.test(r.str))) return 'diagram glyphs';
    if (fig.images.some(im => !im.href)) return 'contains raster image';
    for (const e of fig.elements) {
      if (e.kind === 'shading' && (!e.ir || e.ir[0] !== 'RadialAxial')) return 'mesh shading';
      if ((e.fillPat && (e.fillPat.tiling || !e.fillPat.ir || e.fillPat.ir[0] !== 'RadialAxial')) || (e.strokePat && (e.strokePat.tiling || !e.strokePat.ir))) return 'pattern fill';
    }
    if (fig.elements.length > 25000) return 'too complex';
    return null;
  };

  // fig: {box, elements, runs, pageNum}; fontFor(run) -> css font-family
  S.toSVG = (fig, idp, fontFor) => {
    const box = fig.box, W = box[2] - box[0], H = box[3] - box[1];
    const defs = []; const body = [];
    const clipIds = new Map(); let gid = 0;
    // simplify clip chain: drop clips that do not cut into the figure
    const eff = c => { while (c && contains(c.box, box)) c = c.parent; return c; };
    const clipRef = c => {
      c = eff(c); if (!c) return null;
      if (clipIds.has(c)) return clipIds.get(c);
      const parent = clipRef(c.parent);
      const id = `${idp}c${clipIds.size + 1}`; clipIds.set(c, id);
      defs.push(`<clipPath id="${id}" clipPathUnits="userSpaceOnUse"${parent ? ` clip-path="url(#${parent})"` : ''}><path d="${pathD(c.ops, c.coords)}" transform="${mat(c.ctm)}"${c.eo ? ' clip-rule="evenodd"' : ''}/></clipPath>`);
      return id;
    };
    const gradient = (ir, gT) => {
      const id = `${idp}g${++gid}`;
      const stops = (ir[3] || []).map(s => `<stop offset="${f(s[0])}" stop-color="${s[1]}"/>`).join('');
      if (ir[1] === 'axial') defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f(ir[4][0])}" y1="${f(ir[4][1])}" x2="${f(ir[5][0])}" y2="${f(ir[5][1])}" gradientTransform="${mat(gT)}">${stops}</linearGradient>`);
      else defs.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" fx="${f(ir[4][0])}" fy="${f(ir[4][1])}" fr="${f(ir[6] || 0)}" cx="${f(ir[5][0])}" cy="${f(ir[5][1])}" r="${f(ir[7])}" gradientTransform="${mat(gT)}">${stops}</radialGradient>`);
      return `url(#${id})`;
    };
    let curClip = undefined, open = false;
    const setClip = c => { const id = clipRef(c); if (id === curClip) return; if (open) body.push('</g>'); open = false; curClip = id; if (id) { body.push(`<g clip-path="url(#${id})">`); open = true; } };
    const items = fig.elements.concat(fig.images.filter(im => im.href).map(im => Object.assign({ kind: 'image' }, im))).sort((a, b) => a.order - b.order);
    for (const e of items) {
      setClip(e.clip);
      if (e.kind === 'image') {
        const m = U.mul(e.ctm, [1, 0, 0, -1, 0, 1]);
        body.push(`<image xlink:href="${U.esc(e.href)}" x="0" y="0" width="1" height="1" preserveAspectRatio="none" transform="${mat(m)}"${e.fa < 1 ? ` opacity="${f(e.fa)}"` : ''}/>`);
        continue;
      }
      if (e.kind === 'shading') {
        if (!e.ir || e.ir[0] !== 'RadialAxial') continue;
        const fill = gradient(e.ir, e.ctm);
        body.push(`<rect x="${f(e.box[0])}" y="${f(e.box[1])}" width="${f(e.box[2] - e.box[0])}" height="${f(e.box[3] - e.box[1])}" fill="${fill}"${e.fa < 1 ? ` fill-opacity="${f(e.fa)}"` : ''}/>`);
        continue;
      }
      const a = [];
      if (e.fill) {
        let fill = col(e.fillColor || [0, 0, 0]);
        if (e.fillPat && e.fillPat.ir && e.fillPat.ir[0] === 'RadialAxial') fill = gradient(e.fillPat.ir, U.mul(U.mul(U.inv(e.ctm), e.baseCtm || e.ctm), e.fillPat.matrix));
        a.push(`fill="${fill}"`); if (e.fa < 1) a.push(`fill-opacity="${f(e.fa)}"`); if (e.eo) a.push('fill-rule="evenodd"');
      } else a.push('fill="none"');
      if (e.stroke) {
        let stroke = col(e.strokeColor || [0, 0, 0]);
        if (e.strokePat && e.strokePat.ir && e.strokePat.ir[0] === 'RadialAxial') stroke = gradient(e.strokePat.ir, U.mul(U.mul(U.inv(e.ctm), e.baseCtm || e.ctm), e.strokePat.matrix));
        // zero-width lines are "thinnest possible": approximate with 1 device px
        const lw = e.lw > 0 ? e.lw : 0.75 / (U.scaleOf(e.ctm) || 1);
        a.push(`stroke="${stroke}" stroke-width="${f(lw)}"`);
        if (e.sa < 1) a.push(`stroke-opacity="${f(e.sa)}"`);
        if (e.cap) a.push(`stroke-linecap="${['butt', 'round', 'square'][e.cap] || 'butt'}"`);
        if (e.join) a.push(`stroke-linejoin="${['miter', 'round', 'bevel'][e.join] || 'miter'}"`);
        if (e.ml && e.ml !== 4) a.push(`stroke-miterlimit="${f(Math.max(1, e.ml))}"`);
        if (e.dash && e.dash[0].length && e.dash[0].some(v => v > 0)) { a.push(`stroke-dasharray="${e.dash[0].map(f).join(' ')}"`); if (e.dash[1]) a.push(`stroke-dashoffset="${f(e.dash[1])}"`); }
      }
      body.push(`<path d="${pathD(e.ops, e.coords)}" transform="${mat(e.ctm)}" ${a.join(' ')}/>`);
    }
    if (open) body.push('</g>');
    // text labels (kept as real, selectable text)
    for (const r of fig.runs) {
      const str = r.str.replace(/[\uE000\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/\s+$/, ''); if (!str.trim()) continue;
      const fs = r.fs; const m = U.mul(r.m, [1 / fs, 0, 0, -1 / fs, 0, 0]);
      // pdf.js text matrix is y-up in glyph space; flip to SVG's y-down text space
      const sx = Math.hypot(m[0], m[1]) || 1;
      const len = r.w / sx;
      const fam = fontFor(r);
      const w8 = r.bold ? ' font-weight="bold"' : '', it = r.italic ? ' font-style="italic"' : '';
      body.push(`<text transform="matrix(${f(m[0])} ${f(m[1])} ${f(-m[2] * -1)} ${f(-m[3] * -1)} ${f(m[4])} ${f(m[5])})" font-size="${f(fs)}" font-family="${U.esc(fam)}"${w8}${it}${len > 0 ? ` textLength="${f(len)}" lengthAdjust="spacingAndGlyphs"` : ''} xml:space="preserve">${U.esc(str)}</text>`);
    }
    const pxW = W * 4 / 3, pxH = H * 4 / 3;
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" class="p2e-vector" width="${f(pxW)}" height="${f(pxH)}" viewBox="${f(box[0])} ${f(box[1])} ${f(W)} ${f(H)}" role="img" aria-label="${U.esc(fig.alt || 'Figure')}" data-pdf-page="${fig.pageNum}" data-pdf-bbox="${box.map(f).join(',')}">` +
      (defs.length ? `<defs>${defs.join('')}</defs>` : '') + body.join('') + '</svg>';
  };

  // Rasterise a page region with pdf.js at `scale` (>=3 recommended) -> PNG bytes
  const pageCache = new Map();
  S.renderPage = async (page, scale) => {
    const key = page.pageNumber + '@' + scale;
    if (pageCache.has(key)) return pageCache.get(key);
    // keep the canvas inside browser limits (max side 8192 px, 40 Mpx)
    const vp1 = page.getViewport({ scale: 1 });
    const eff = Math.max(0.1, Math.min(scale, 8192 / Math.max(vp1.width, vp1.height), Math.sqrt(40e6 / (vp1.width * vp1.height))));
    const vp = page.getViewport({ scale: eff });
    const cv = document.createElement('canvas'); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height); cv._scale = eff;
    const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
    try { await page.render({ canvasContext: cx, viewport: vp, annotationMode: G.pdfjsLib.AnnotationMode.DISABLE }).promise; }
    catch (e) { console.warn('render', page.pageNumber, e); cv._renderError = String(e && e.message || e); } // keep what was drawn
    pageCache.clear(); pageCache.set(key, cv);
    return cv;
  };
  S.rasterRegion = async (page, box, scale, compact) => {
    const cv = await S.renderPage(page, scale); scale = cv._scale || scale;
    const x = Math.max(0, Math.floor(box[0] * scale)), y = Math.max(0, Math.floor(box[1] * scale));
    const w = Math.min(cv.width - x, Math.ceil((box[2] - box[0]) * scale)), h = Math.min(cv.height - y, Math.ceil((box[3] - box[1]) * scale));
    const out = document.createElement('canvas'); out.width = Math.max(1, w); out.height = Math.max(1, h);
    out.getContext('2d').drawImage(cv, x, y, w, h, 0, 0, w, h);
    return { bytes: compact ? await U.canvasToPngCompact(out) : await U.blobToBytes(await U.canvasToBlob(out, 'image/png')), width: out.width, height: out.height, renderError: cv._renderError || null };
  };
  S.clearCache = () => pageCache.clear();
})(window);
