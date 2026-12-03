/* pdf2epub - PDF reverse engineering layer.
 * Walks pdf.js operator lists to recover vector paths, shadings, clips and image
 * placements in device space; reads the real text layer with font styles; finds
 * original JPEG streams in the raw file so photos can be copied byte-for-byte. */
(function (G) {
  'use strict';
  const P2E = G.P2E; const U = P2E.util;
  const X = P2E.pdfx = {};

  // ---- offline asset factories for pdf.js (no fetch / XHR over file://)
  class EmbeddedCMapFactory {
    constructor() {}
    async fetch({ name }) {
      const b = G.P2E_ASSETS && G.P2E_ASSETS.cmaps && G.P2E_ASSETS.cmaps[name];
      if (!b) throw new Error('CMap not bundled: ' + name);
      return { cMapData: U.b64ToBytes(b), compressionType: 1 };
    }
  }
  class EmbeddedStdFontFactory {
    constructor() {}
    async fetch({ filename }) {
      const b = G.P2E_ASSETS && G.P2E_ASSETS.standardFonts && G.P2E_ASSETS.standardFonts[filename];
      if (!b) throw new Error('Standard font not bundled: ' + filename);
      return U.b64ToBytes(b);
    }
  }

  X.open = async bytes => {
    const lib = G.pdfjsLib;
    const task = lib.getDocument({
      data: bytes, isOffscreenCanvasSupported: false, fontExtraProperties: true,
      CMapReaderFactory: EmbeddedCMapFactory, StandardFontDataFactory: EmbeddedStdFontFactory,
      cMapUrl: 'embedded/', cMapPacked: true, standardFontDataUrl: 'embedded/',
      useSystemFonts: false, isEvalSupported: true, disableAutoFetch: true, disableStream: true,
    });
    return task.promise;
  };

  const OPS = () => G.pdfjsLib.OPS;
  // resolves to null if the object never arrives (broken or unsupported image) instead of hanging
  const getObj = (page, id, ms = 8000) => new Promise(res => {
    const store = id.startsWith('g_') ? page.commonObjs : page.objs;
    const t = setTimeout(() => res(null), ms);
    try { store.get(id, v => { clearTimeout(t); res(v); }); } catch (e) { clearTimeout(t); res(null); }
  });
  const getObjSync = (page, id) => { try { const store = id.startsWith('g_') ? page.commonObjs : page.objs; return store.has(id) ? store.get(id) : null; } catch (e) { return null; } };

  // ---- glyph name -> Unicode (Adobe Glyph List + TeX names; variant suffixes stripped)
  X.glyphToUnicode = (name) => {
    const T = (G.P2E_ASSETS && G.P2E_ASSETS.glyphs) || {};
    const tryName = n => {
      if (T[n] != null) return String.fromCodePoint(T[n]);
      let m = /^uni([0-9A-F]{4})+$/i.exec(n); if (m) return n.slice(3).match(/.{4}/g).map(h => String.fromCodePoint(parseInt(h, 16))).join('');
      m = /^u([0-9A-F]{4,6})$/i.exec(n); if (m) return String.fromCodePoint(parseInt(m[1], 16));
      return null;
    };
    const cands = [name, name.replace(/\..*$/, ''), name.replace(/_.*$/, ''), name.replace(/\d+$/, ''), name.replace(/(alt|var|ital|italic|sc|small|osf|swash|display|text)$/i, ''), name.toLowerCase()];
    for (const n of cands) { const u = n && tryName(n); if (u && !/[\uE000-\uF8FF]/.test(u)) return u; }
    return null;
  };
  // ---- font style info from pdf.js font objects
  X.fontInfo = (page, fontName, styles) => {
    let f = null; try { f = page.commonObjs.has(fontName) ? page.commonObjs.get(fontName) : null; } catch (e) { }
    const raw = (f && f.name) || (styles[fontName] && styles[fontName].fontFamily) || fontName;
    const name = String(raw).replace(/^[A-Z]{6}\+/, '');
    const bold = !!(f && (f.bold || f.black)) || /bold|black|heavy|semibold|demi|[-_ ]w[6-9]\b|-b$/i.test(name);
    const italic = !!(f && f.italic) || /italic|oblique|[-_]it$|-i$|kursiv|^(cm|lm|ec)(mi|ti|bxti|sl|mib)\d|^mtmi|^(tx|px)mi|mathit/i.test(name);
    // the name is a strong signal; pdf.js' fixed-pitch flag is weak (every CJK font is fixed-pitch) and is
    // checked against the text later
    const monoName = /mono|courier|consol|code|fixed|menlo|typewriter|inconsolata|^(cm|lm|ec|sf)tt|^tt\d|lucida ?(console|sans ?typewriter)/i.test(name);
    const monoFlag = !!(f && f.isMonospace) || (styles[fontName] && styles[fontName].fontFamily === 'monospace');
    const cjkName = /\b(SC|TC|HK|JP|KR|CJK)\b|[-_ ](SC|TC|JP|KR|CN)[-_ ]|song|hei|kai|ming|fang|gothic|mincho|simsun|yahei|pingfang|hiragino|batang|gulim|wenkai|[\u3400-\u9fff]/i.test(name);
    // pdf.js' flag alone also fires for small subset fonts (digits only, fraktur, math): trust it only when the font has no real name
    const anonymous = !f || !f.name || /^g_d\d+_f\d+$/.test(String(f.name));
    const mono = monoName || (monoFlag && !cjkName && anonymous);
    const serif = (f && f.isSerifFont) || /serif|times|roman|georgia|garamond|minion|palatino|song|ming|literata|cambria|book|baskerville|caslon|utopia|charter|libertine|lmroman|^(cm|lm|ec)(r|ti|sl|bx|csc|mi|sy|ex|u|b|bxti|bxsl)\d|^ec(rm|ti|bx|sl|cc)\d|nimbus ?rom|kai|fang|stix|termes|pagella|schola|bonum|^(tx|px)(r|mi|sy)|^mt(mi|sy|ex)/i.test(name) && !/sans|^cmss|^lmss/i.test(name);
    const st = styles[fontName] || {};
    return { name, bold, italic, mono, monoName, serif: !!serif, ascent: st.ascent || 0.8, descent: st.descent || -0.2, vertical: !!st.vertical };
  };

  // ---- graphics state walk
  function newState(ctm) {
    return { ctm, fill: [0, 0, 0], stroke: [0, 0, 0], fa: 1, sa: 1, lw: 1, cap: 0, join: 0, ml: 10, dash: null,
      fillPat: null, strokePat: null, clip: null, clipBox: null, baseCtm: ctm };
  }
  const clone = s => Object.assign({}, s);
  const isWhite = c => c && c[0] > 247 && c[1] > 247 && c[2] > 247;

  function pathBox(ops, coords, minMax, ctm) {
    const O = OPS();
    let mm = minMax;
    if (!mm || !isFinite(mm[0])) { // compute from coords
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, j = 0;
      for (const op of ops) {
        const n = op === O.rectangle ? 4 : op === O.curveTo ? 6 : (op === O.curveTo2 || op === O.curveTo3) ? 4 : (op === O.closePath ? 0 : 2);
        if (op === O.rectangle) { const x = coords[j], y = coords[j + 1], w = coords[j + 2], h = coords[j + 3]; x0 = Math.min(x0, x, x + w); x1 = Math.max(x1, x, x + w); y0 = Math.min(y0, y, y + h); y1 = Math.max(y1, y, y + h); }
        else for (let k = 0; k < n; k += 2) { x0 = Math.min(x0, coords[j + k]); x1 = Math.max(x1, coords[j + k]); y0 = Math.min(y0, coords[j + k + 1]); y1 = Math.max(y1, coords[j + k + 1]); }
        j += n;
      }
      mm = [x0, x1, y0, y1];
    } else {
      // pdf.js minMax ignores curve control points; include them for safety
      let j = 0, x0 = mm[0], x1 = mm[1], y0 = mm[2], y1 = mm[3];
      for (const op of ops) {
        const n = op === O.rectangle ? 4 : op === O.curveTo ? 6 : (op === O.curveTo2 || op === O.curveTo3) ? 4 : (op === O.closePath ? 0 : 2);
        if (op !== O.rectangle) for (let k = 0; k < n; k += 2) { x0 = Math.min(x0, coords[j + k]); x1 = Math.max(x1, coords[j + k]); y0 = Math.min(y0, coords[j + k + 1]); y1 = Math.max(y1, coords[j + k + 1]); }
        j += n;
      }
      mm = [x0, x1, y0, y1];
    }
    if (!isFinite(mm[0])) return null;
    return U.rectBox(mm[0], mm[2], mm[1], mm[3], ctm);
  }

  // Returns {width,height,viewport,runs,elements,images,flags}
  X.analyzePage = async (doc, pageNum) => {
    const O = OPS();
    const page = await doc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1 });
    const W = vp.width, H = vp.height, V = vp.transform.slice();
    const opList = await page.getOperatorList({ annotationMode: G.pdfjsLib.AnnotationMode.DISABLE });
    const fnA = opList.fnArray, argA = opList.argsArray;
    let st = newState(V); st.clipBox = [0, 0, W, H];
    const stack = [];
    const elements = []; // vector paint ops, in paint order
    const images = [];
    let cur = null, pendingClip = 0, clipSeq = 0;
    const flags = { mesh: 0, tiling: 0, smaskGroups: 0, type3: 0 };
    let order = 0;
    // marked-content spans and the clip active when their text is shown: InDesign 'PlacedPDF' pages are
    // assembled from several placements of a page, each clipped to a strip; text outside its clip is invisible
    const mcStack = []; let mcCount = 0;
    // text positioning, tracked only far enough to know where each show-text op starts/ends and which clip it is under
    const ts = { tm: [1, 0, 0, 1, 0, 0], lx: 0, ly: 0, x: 0, y: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, fsz: 1 };
    const textOps = []; let anyTextClip = false;
    const tpt = (x, y) => { const m = U.mul(st.ctm, ts.tm); return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; };
    const showText = glyphs => {
      const p0 = tpt(ts.x, ts.y + ts.rise);
      for (const g of glyphs || []) {
        if (typeof g === 'number') { ts.x -= g * 0.001 * ts.fsz * ts.th; continue; }
        if (!g) continue;
        ts.x += ((g.width || 0) * 0.001 * ts.fsz + ts.tc + (g.isSpace ? ts.tw : 0)) * ts.th;
      }
      const p1 = tpt(ts.x, ts.y + ts.rise);
      const cb = st.clipBox || [0, 0, W, H];
      if (cb[0] > 1 || cb[1] > 1 || cb[2] < W - 1 || cb[3] < H - 1) anyTextClip = true;
      textOps.push({ mc: mcStack.length ? mcStack[mcStack.length - 1] : -1, p0, p1, clip: cb, fs: Math.abs(ts.fsz) * U.scaleOf(U.mul(st.ctm, ts.tm)) });
    };
    const commit = (paint) => {
      if (cur && paint) {
        const { fill, stroke, eo } = paint;
        let box = pathBox(cur.ops, cur.coords, cur.minMax, st.ctm);
        if (box) {
          if (stroke) box = U.boxGrow(box, Math.max(0.5, st.lw * U.scaleOf(st.ctm)) / 2);
          const vis = U.boxInter(box, st.clipBox);
          if (!U.boxEmpty(vis) || (vis && (vis[2] - vis[0] >= 0) && (vis[3] - vis[1] >= 0) && stroke)) {
            elements.push({ kind: 'path', order: order++, ops: cur.ops, coords: cur.coords, ctm: st.ctm, fill, stroke, eo,
              fillColor: st.fill, strokeColor: st.stroke, fa: st.fa, sa: st.sa, lw: st.lw, cap: st.cap, join: st.join, ml: st.ml,
              dash: st.dash, fillPat: fill ? st.fillPat : null, strokePat: stroke ? st.strokePat : null, baseCtm: st.baseCtm,
              clip: st.clip, box: vis, rawBox: box });
          }
        }
      }
      if (cur && pendingClip) {
        const box = pathBox(cur.ops, cur.coords, cur.minMax, st.ctm) || [0, 0, 0, 0];
        st.clip = { id: ++clipSeq, ops: cur.ops, coords: cur.coords, ctm: st.ctm, eo: pendingClip === 2, parent: st.clip, box: U.boxInter(box, st.clipBox) };
        st.clipBox = st.clip.box;
      }
      pendingClip = 0; cur = null;
    };
    const imgBox = ctm => U.boxInter(U.rectBox(0, 0, 1, 1, ctm), st.clipBox);
    for (let i = 0; i < fnA.length; i++) {
      const fn = fnA[i], a = argA[i];
      switch (fn) {
        case O.save: stack.push(clone(st)); break;
        case O.restore: if (stack.length) st = stack.pop(); break;
        case O.transform: st.ctm = U.mul(st.ctm, a); break;
        case O.setLineWidth: st.lw = a[0]; break;
        case O.setLineCap: st.cap = a[0]; break;
        case O.setLineJoin: st.join = a[0]; break;
        case O.setMiterLimit: st.ml = a[0]; break;
        case O.setDash: st.dash = (a[0] && a[0].length) ? [a[0].slice(), a[1] || 0] : null; break;
        case O.setGState:
          for (const [k, v] of a[0]) {
            if (k === 'LW') st.lw = v; else if (k === 'LC') st.cap = v; else if (k === 'LJ') st.join = v; else if (k === 'ML') st.ml = v;
            else if (k === 'D') st.dash = (v[0] && v[0].length) ? [v[0].slice(), v[1] || 0] : null;
            else if (k === 'CA') st.sa = v; else if (k === 'ca') st.fa = v;
            else if (k === 'SMask' && v) flags.smaskGroups++;
          }
          break;
        case O.setFillRGBColor: st.fill = [a[0], a[1], a[2]]; st.fillPat = null; break;
        case O.setStrokeRGBColor: st.stroke = [a[0], a[1], a[2]]; st.strokePat = null; break;
        case O.setFillColorN: case O.setStrokeColorN: {
          let pat = null;
          if (a && a[0] === 'Shading') { const ir = getObjSync(page, a[1]); pat = { ir, matrix: a[2] || [1, 0, 0, 1, 0, 0] }; if (!ir || ir[0] !== 'RadialAxial') flags.mesh++; }
          else if (a && a[0] === 'TilingPattern') { pat = { tiling: true, color: a[1] }; flags.tiling++; }
          if (fn === O.setFillColorN) { st.fillPat = pat; if (pat && pat.tiling && pat.color) st.fill = pat.color; }
          else { st.strokePat = pat; if (pat && pat.tiling && pat.color) st.stroke = pat.color; }
          break;
        }
        case O.constructPath:
          if (cur) { cur.ops = cur.ops.concat(a[0]); cur.coords = cur.coords.concat(a[1]); cur.minMax = null; }
          else cur = { ops: a[0], coords: a[1], minMax: a[2] };
          break;
        case O.clip: pendingClip = 1; break;
        case O.eoClip: pendingClip = 2; break;
        case O.fill: commit({ fill: true }); break;
        case O.eoFill: commit({ fill: true, eo: true }); break;
        case O.stroke: commit({ stroke: true }); break;
        case O.closeStroke: if (cur) { cur.ops = cur.ops.concat([O.closePath]); } commit({ stroke: true }); break;
        case O.fillStroke: commit({ fill: true, stroke: true }); break;
        case O.eoFillStroke: commit({ fill: true, stroke: true, eo: true }); break;
        case O.closeFillStroke: if (cur) cur.ops = cur.ops.concat([O.closePath]); commit({ fill: true, stroke: true }); break;
        case O.closeEOFillStroke: if (cur) cur.ops = cur.ops.concat([O.closePath]); commit({ fill: true, stroke: true, eo: true }); break;
        case O.endPath: commit(null); break;
        case O.shadingFill: {
          const ir = typeof a[0] === 'string' ? getObjSync(page, a[0]) : a[0];
          if (!ir || ir[0] !== 'RadialAxial') flags.mesh++;
          const box = st.clipBox && !U.boxEmpty(st.clipBox) ? st.clipBox : [0, 0, W, H];
          elements.push({ kind: 'shading', order: order++, ir, ctm: st.ctm, clip: st.clip, box, fa: st.fa });
          break;
        }
        case O.paintFormXObjectBegin: {
          stack.push(clone(st));
          if (a[0]) st.ctm = U.mul(st.ctm, a[0]);
          st.baseCtm = st.ctm;
          if (a[1]) { const b = a[1]; const bb = U.rectBox(b[0], b[1], b[2], b[3], st.ctm); st.clipBox = U.boxInter(st.clipBox, bb);
            st.clip = { id: ++clipSeq, ops: [O.rectangle], coords: [b[0], b[1], b[2] - b[0], b[3] - b[1]], ctm: st.ctm, eo: false, parent: st.clip, box: st.clipBox }; }
          break;
        }
        case O.paintFormXObjectEnd: if (stack.length) st = stack.pop(); break;
        case O.beginGroup: {
          stack.push(clone(st)); const g = a[0] || {};
          if (g.matrix) st.ctm = U.mul(st.ctm, g.matrix);
          if (g.smask) flags.smaskGroups++;
          break;
        }
        case O.endGroup: if (stack.length) st = stack.pop(); break;
        case O.paintImageXObject: case O.paintImageXObjectRepeat: {
          const id = a[0];
          if (fn === O.paintImageXObjectRepeat) { const sx = a[1], sy = a[2], pos = a[3]; for (let k = 0; k < pos.length; k += 2) { const m = U.mul(st.ctm, [sx, 0, 0, sy, pos[k], pos[k + 1]]); images.push({ order: order++, id, ctm: m, box: imgBox(m), clip: st.clip, fa: st.fa }); } }
          else images.push({ order: order++, id, w: a[1], h: a[2], ctm: st.ctm, box: imgBox(st.ctm), clip: st.clip, fa: st.fa });
          break;
        }
        case O.paintInlineImageXObject:
          images.push({ order: order++, inline: a[0], ctm: st.ctm, box: imgBox(st.ctm), clip: st.clip, fa: st.fa }); break;
        case O.paintImageMaskXObject:
          images.push({ order: order++, mask: a[0], color: st.fill, ctm: st.ctm, box: imgBox(st.ctm), clip: st.clip, fa: st.fa }); break;
        case O.paintSolidColorImageMask:
          elements.push({ kind: 'path', order: order++, ops: [O.rectangle], coords: [0, 0, 1, 1], ctm: st.ctm, fill: true, fillColor: st.fill, fa: st.fa, clip: st.clip, box: imgBox(st.ctm), lw: 0 });
          break;
        case O.beginMarkedContent: case O.beginMarkedContentProps: mcStack.push(mcCount++); break;
        case O.endMarkedContent: mcStack.pop(); break;
        case O.beginText: ts.tm = [1, 0, 0, 1, 0, 0]; ts.x = ts.y = ts.lx = ts.ly = 0; break;
        case O.setTextMatrix: ts.tm = Array.isArray(a[0]) ? a[0].slice() : [a[0], a[1], a[2], a[3], a[4], a[5]]; ts.x = ts.y = ts.lx = ts.ly = 0; break;
        case O.moveText: ts.x = ts.lx += a[0]; ts.y = ts.ly += a[1]; break;
        case O.setLeading: ts.tl = -a[0]; break;
        case O.setLeadingMoveText: ts.tl = a[1]; ts.x = ts.lx += a[0]; ts.y = ts.ly += a[1]; break;
        case O.nextLine: ts.x = ts.lx; ts.y = ts.ly += ts.tl; break;
        case O.setCharSpacing: ts.tc = a[0]; break;
        case O.setWordSpacing: ts.tw = a[0]; break;
        case O.setHScale: ts.th = a[0] / 100; break;
        case O.setTextRise: ts.rise = a[0]; break;
        case O.showText: case O.showSpacedText: showText(a[0]); break;
        case O.nextLineShowText: ts.x = ts.lx; ts.y = ts.ly += ts.tl; showText(a[0]); break;
        case O.nextLineSetSpacingShowText: ts.tw = a[0]; ts.tc = a[1]; ts.x = ts.lx; ts.y = ts.ly += ts.tl; showText(a[2]); break;
        case O.setFont: ts.fsz = a[1] || 1; break;
        default: break;
      }
    }

    // ---- text layer
    const tc = await page.getTextContent({ includeMarkedContent: true });
    // apply /ActualText replacements (ligatures, contextual alternates, unmapped glyphs)
    const items = []; const mstack = [];
    const mcIds = []; let tmc = 0;
    for (const it of tc.items) {
      if (it.type === 'beginMarkedContent' || it.type === 'beginMarkedContentProps') { mcIds.push(tmc++); mstack.push({ actual: it.actualText, items: [] }); continue; }
      if (it.type === 'endMarkedContent') mcIds.pop();
      else if (mcIds.length) it._mc = mcIds[mcIds.length - 1];
      if (it.type === 'endMarkedContent') {
        const m = mstack.pop(); if (!m) continue;
        let out = m.items;
        const target0 = mstack.length ? mstack[mstack.length - 1].items : items;
        // pdf.js may emit a synthetic space item at the start of the span: keep it outside
        while (m.actual != null && out.length && !out[0].str.trim()) target0.push(out.shift());
        if (m.actual != null && out.length) {
          const first = Object.assign({}, out[0]);
          const last = out[out.length - 1];
          const sx = Math.hypot(first.transform[0], first.transform[1]) || 1;
          const span = (last.transform[4] - first.transform[4]) / (first.transform[0] / sx || 1) + last.width;
          first.str = m.actual; first.width = Math.max(first.width, span);
          out = [first];
        } else if (m.actual != null && !out.length) out = [];
        const target = mstack.length ? mstack[mstack.length - 1].items : items;
        target.push(...out);
        continue;
      }
      (mstack.length ? mstack[mstack.length - 1].items : items).push(it);
    }
    while (mstack.length) { const m = mstack.pop(); (mstack.length ? mstack[mstack.length - 1].items : items).push(...m.items); }
    // text hidden by a clip path (e.g. InDesign placed-PDF strips): an item is dropped when every show-text op
    // that could have produced it (same marked-content span, same baseline, covering its start) is clipped there
    const mcOk = tmc === mcCount;
    let clippedOut = 0;
    const hiddenByClip = (x, y, fs, mc) => {
      let cand = 0;
      for (const o of textOps) {
        if (mcOk && mc != null && o.mc !== mc) continue;
        const t = 0.4 * Math.max(fs, o.fs || fs);
        if (Math.abs(o.p0[1] - y) > t && Math.abs(o.p1[1] - y) > t) continue;
        if (x < Math.min(o.p0[0], o.p1[0]) - t || x > Math.max(o.p0[0], o.p1[0]) + t) continue;
        cand++;
        const c = o.clip;
        if (!U.boxEmpty(c) && x >= c[0] - t && x <= c[2] + t && y >= c[1] - t && y <= c[3] + fs) return false;
      }
      return cand > 0;
    };
    const finfo = {};
    const runs = [];
    const fobjs = {};
    for (const it of items) {
      // glyphs pdf.js could not map come through as their raw (control-range) char code: recover them from
      // the font's glyph names (e.g. MathTime 'Omega1', TeX 'negationslash')
      if (it.str && /[\u0000-\u001F\u007F-\u009F]/.test(it.str)) {
        let fo = fobjs[it.fontName];
        if (fo === undefined) { try { fo = page.commonObjs.has(it.fontName) ? page.commonObjs.get(it.fontName) : null; } catch (e) { fo = null; } fobjs[it.fontName] = fo; }
        it.str = it.str.replace(/[\u0000-\u001F\u007F-\u009F]/g, ch => {
          const c = ch.charCodeAt(0);
          const nm = fo && ((fo.differences && fo.differences[c]) || (fo.defaultEncoding && fo.defaultEncoding[c]));
          return (nm && X.glyphToUnicode(nm)) || '';
        });
      }
      if (it.str) it.str = it.str.replace(/[\uE000-\uF8FF\uFFFD]/g, '').replace(/[\u2329\u232A]/g, c => c === '\u2329' ? '\u27E8' : '\u27E9');
      if (!it.str) continue;
      const m = U.mul(V, it.transform);
      const fs = Math.hypot(m[2], m[3]);
      if (!(fs > 0.5)) continue;
      if (anyTextClip && it.str.trim() && hiddenByClip(m[4], m[5], fs, it._mc)) { clippedOut++; continue; }
      const fi = finfo[it.fontName] || (finfo[it.fontName] = X.fontInfo(page, it.fontName, tc.styles));
      const ang = Math.atan2(m[1], m[0]);
      const rotated = Math.abs(ang) > 0.02 || fi.vertical;
      const x0 = m[4], y = m[5];
      const w = it.width; // already in page units
      const top = y - fi.ascent * fs, bottom = y - fi.descent * fs;
      runs.push({ str: it.str, x0, x1: x0 + (rotated ? 0 : w), y, top, bottom, fs, w, h: it.height, rotated, ang, m,
        tm: it.transform, font: fi, bold: fi.bold, italic: fi.italic, mono: fi.mono, eol: it.hasEOL, page: pageNum,
        box: rotated ? U.rectBox(0, -0.2, w / (Math.hypot(it.transform[0], it.transform[1]) || 1), 0.8, U.mul(V, [it.transform[0], it.transform[1], it.transform[2], it.transform[3], it.transform[4], it.transform[5]])) : [x0, top, x0 + w, bottom] });
    }
    // overprinted text (fake bold: the same glyphs drawn twice with a tiny offset) -> keep one, mark bold
    {
      const grid = new Map(), drop = new Set();
      for (const r of runs) {
        if (r.rotated || !r.str.trim()) continue;
        const k = r.str + '|' + Math.round(r.y);
        const list = grid.get(k) || []; let dup = null;
        for (const o of list) if (Math.abs(o.x0 - r.x0) < Math.max(0.6, 0.08 * r.fs) && Math.abs(o.y - r.y) < 0.6 && Math.abs(o.fs - r.fs) < 0.2) { dup = o; break; }
        if (dup) { drop.add(r); dup.bold = true; } else { list.push(r); grid.set(k, list); }
      }
      if (drop.size) for (let k = runs.length - 1; k >= 0; k--) if (drop.has(runs[k])) runs.splice(k, 1);
    }
    // fonts that draw CJK text are never treated as code fonts on the strength of the fixed-pitch flag alone
    const cjkFonts = new Set(runs.filter(r => /[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(r.str)).map(r => r.font.name));
    for (const r of runs) if (r.mono && !r.font.monoName && cjkFonts.has(r.font.name)) r.mono = false;
    // fix rotated boxes: compute via glyph space unit vectors
    for (const r of runs) if (r.rotated) {
      const t = r.tm, sx = Math.hypot(t[0], t[1]) || 1;
      const along = r.w / sx; // text width in text-space units
      r.box = U.rectBox(0, -0.25, along, 0.85, U.mul(V, t));
    }

    // ---- links
    let links = [];
    try {
      const ann = await page.getAnnotations({ intent: 'display' });
      for (const a of ann) if (a.subtype === 'Link' && a.url && a.rect) {
        const b = U.rectBox(a.rect[0], a.rect[1], a.rect[2], a.rect[3], V);
        links.push({ url: a.url, box: b });
      }
    } catch (e) { }
    return { page, pageNum, width: W, height: H, V, elements, images, runs, links, flags, clipInfo: { tmc, mcCount, anyTextClip, clippedOut, textOps: textOps.length } };
  };

  // ---- image pixel recovery
  X.imageRGBA = async (page, im) => {
    let obj;
    if (im.inline) obj = im.inline;
    else if (im.mask) obj = typeof im.mask.data === 'string' ? await getObj(page, im.mask.data) : im.mask;
    else obj = await getObj(page, im.id);
    if (!obj) return null;
    if (obj.bitmap) { // ImageBitmap path (should not happen with isOffscreenCanvasSupported=false)
      const cv = document.createElement('canvas'); cv.width = obj.bitmap.width; cv.height = obj.bitmap.height;
      const cx = cv.getContext('2d'); cx.drawImage(obj.bitmap, 0, 0);
      return { width: cv.width, height: cv.height, rgba: cx.getImageData(0, 0, cv.width, cv.height).data, alpha: true };
    }
    const w = obj.width, h = obj.height, src = obj.data;
    if (!w || !h || !src) return null;
    const out = new Uint8ClampedArray(w * h * 4);
    let alpha = false;
    if (im.mask) {
      const rowB = (w + 7) >> 3; const c = im.color || [0, 0, 0];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const bit = (src[y * rowB + (x >> 3)] >> (7 - (x & 7))) & 1;
        const o = (y * w + x) * 4; out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = bit ? 0 : 255;
      }
      alpha = true;
    } else if (obj.kind === 1) { // 1bpp gray
      const rowB = (w + 7) >> 3;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = ((src[y * rowB + (x >> 3)] >> (7 - (x & 7))) & 1) ? 255 : 0;
        const o = (y * w + x) * 4; out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = 255;
      }
    } else if (obj.kind === 2) {
      for (let p = 0, q = 0; p < w * h; p++, q += 3) { const o = p * 4; out[o] = src[q]; out[o + 1] = src[q + 1]; out[o + 2] = src[q + 2]; out[o + 3] = 255; }
    } else {
      out.set(src.subarray ? src.subarray(0, w * h * 4) : src);
      for (let o = 3; o < out.length; o += 4) if (out[o] < 255) { alpha = true; break; }
    }
    return { width: w, height: h, rgba: out, alpha, kind: obj.kind };
  };

  // ---- raw scan: find /Subtype /Image streams that are plain DCTDecode (JPEG) so they can be passed through
  X.scanJpegs = bytes => {
    const res = [];
    const s = new TextDecoder('latin1').decode(bytes);
    const re = /\/Subtype\s*\/Image\b/g; let m;
    while ((m = re.exec(s))) {
      const objStart = s.lastIndexOf(' obj', m.index);
      const stIdx = s.indexOf('stream', m.index);
      if (objStart < 0 || stIdx < 0 || stIdx - objStart > 4000) continue;
      const dict = s.slice(objStart, stIdx);
      if (!/\/Filter\s*(\[\s*)?\/DCTDecode\s*\]?/.test(dict) || /\/Filter\s*\[[^\]]*\/\w+[^\]]*\/\w+/.test(dict)) continue;
      if (/\/SMask|\/Mask\b|\/Decode\s*\[|DeviceCMYK|\/Indexed|\/Separation|\/DeviceN/.test(dict)) continue;
      const W = +(dict.match(/\/Width\s+(\d+)/) || [])[1], Hh = +(dict.match(/\/Height\s+(\d+)/) || [])[1];
      let p = stIdx + 6; if (s[p] === '\r') p++; if (s[p] === '\n') p++;
      let len = null; const lm = dict.match(/\/Length\s+(\d+)(\s+\d+\s+R)?/);
      if (lm && !lm[2]) len = +lm[1];
      if (len == null || s.slice(p + len, p + len + 12).indexOf('endstream') < 0) { const e = s.indexOf('endstream', p); if (e < 0) continue; len = e - p; while (len > 0 && (s[p + len - 1] === '\n' || s[p + len - 1] === '\r')) len--; }
      if (bytes[p] !== 0xFF || bytes[p + 1] !== 0xD8) continue;
      res.push({ width: W, height: Hh, bytes: bytes.slice(p, p + len), used: false });
    }
    return res;
  };
  // check whether a raw JPEG decodes to (nearly) the same pixels pdf.js produced
  X.verifyJpeg = async (jpg, img) => {
    try {
      const bmp = await createImageBitmap(new Blob([jpg.bytes], { type: 'image/jpeg' }));
      if (bmp.width !== img.width || bmp.height !== img.height) return false;
      const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
      const cx = cv.getContext('2d'); cx.drawImage(bmp, 0, 0);
      const d = cx.getImageData(0, 0, cv.width, cv.height).data;
      let diff = 0, n = 0; const step = Math.max(1, Math.floor(d.length / 4 / 4000));
      for (let p = 0; p < d.length / 4; p += step) { const o = p * 4; diff += Math.abs(d[o] - img.rgba[o]) + Math.abs(d[o + 1] - img.rgba[o + 1]) + Math.abs(d[o + 2] - img.rgba[o + 2]); n += 3; }
      return diff / n < 8;
    } catch (e) { return false; }
  };
})(window);
