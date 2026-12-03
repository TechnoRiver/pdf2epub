/* pdf2epub - PDF -> book model (chapters of XHTML, resources, TOC) */
(function (G) {
  'use strict';
  const P2E = G.P2E; const U = P2E.util; const X = P2E.pdfx; const L = P2E.layout; const S = P2E.pdfsvg;
  const C = P2E.pdfConvert = {};
  const esc = U.esc;

  function segsToHtml(segs, inHeading) {
    let h = '';
    for (const s of segs) {
      let t = esc(s.text);
      if (!t) continue;
      if (s.sup) t = `<sup>${t}</sup>`; else if (s.sub) t = `<sub>${t}</sub>`;
      if (s.mono && !inHeading) t = `<code>${t}</code>`;
      if (s.italic && !inHeading) t = `<em>${t}</em>`;
      if (s.bold && !inHeading) t = `<strong>${t}</strong>`;
      if (s.href && /^(https?:|mailto:)/i.test(s.href)) t = `<a href="${esc(s.href)}">${t}</a>`;
      h += t;
    }
    // move whitespace outside inline tags for cleaner output
    return h.replace(/(<(strong|em|code|sup|sub)>)(\s+)/g, '$3$1').replace(/(\s+)(<\/(strong|em|code|sup|sub)>)/g, '$2$1').trim();
  }
  C.segsToHtml = segsToHtml;
  const stripMarker = (segs, re) => {
    const out = segs.map(s => Object.assign({}, s));
    let full = out.map(s => s.text).join(''); const m = full.match(re); if (!m) return out;
    let n = m[0].length;
    for (const s of out) { if (n <= 0) break; const k = Math.min(n, s.text.length); s.text = s.text.slice(k); n -= k; }
    return out.filter(s => s.text);
  };
  const BULLET_RE = /^\s*([•◦▪▫‣⁃●○■□►▸–—·\-*✓✔➢➤])\s+/;
  const OL_RE = /^\s*((\d{1,3})|([a-zA-Z])|([ivxlcdm]{1,6}))([.)、．])\s+/;

  async function flattenOutline(doc, items, depth, out) {
    for (const it of items || []) {
      let pageNum = null, y = null;
      try {
        let dest = it.dest;
        if (typeof dest === 'string') dest = await doc.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) {
          const ref = dest[0];
          pageNum = (typeof ref === 'object' ? await doc.getPageIndex(ref) : ref) + 1;
          if (dest[1] && dest[1].name === 'XYZ' && typeof dest[3] === 'number') y = dest[3];
          if (dest[1] && (dest[1].name === 'FitH' || dest[1].name === 'FitBH') && typeof dest[2] === 'number') y = dest[2];
        }
      } catch (e) { }
      out.push({ title: (it.title || '').trim(), depth, pageNum, y });
      await flattenOutline(doc, it.items, depth + 1, out);
    }
    return out;
  }

  // decide photo vs graphic by colour variety
  function looksPhoto(rgba, w, h) {
    const seen = new Set(); const n = w * h; const step = Math.max(1, Math.floor(n / 30000));
    for (let p = 0; p < n; p += step) { const o = p * 4; seen.add((rgba[o] >> 2) << 12 | (rgba[o + 1] >> 2) << 6 | (rgba[o + 2] >> 2)); if (seen.size > 3000) return true; }
    return false;
  }
  async function encodeImage(img, quality) {
    const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    const cx = cv.getContext('2d'); const id = cx.createImageData(img.width, img.height); id.data.set(img.rgba); cx.putImageData(id, 0, 0);
    if (!img.alpha && looksPhoto(img.rgba, img.width, img.height)) return { bytes: await U.blobToBytes(await U.canvasToBlob(cv, 'image/jpeg', quality)), ext: 'jpg', type: 'image/jpeg', how: 'jpeg-reencoded' };
    return { bytes: await U.blobToBytes(await U.canvasToBlob(cv, 'image/png')), ext: 'png', type: 'image/png', how: img.alpha ? 'png-alpha' : 'png-lossless' };
  }

  C.convert = async (bytes, fileName, opts, progress) => {
    opts = opts || {}; progress = progress || (() => { });
    const report = { pages: 0, images: 0, jpegPassthrough: 0, svgFigures: 0, rasterFigures: 0, warnings: [], headersRemoved: 0 };
    const doc = await X.open(bytes.slice());
    const N = doc.numPages; report.pages = N;
    let meta = {}; try { meta = (await doc.getMetadata()).info || {}; } catch (e) { }
    const pages = [];
    for (let i = 1; i <= N; i++) {
      progress(0.05 + 0.55 * (i - 1) / N, `Reading page ${i} / ${N}`);
      let pg;
      try { pg = await X.analyzePage(doc, i); }
      catch (e) {
        // the page could not be parsed: keep it as a full-page picture so nothing is lost
        console.warn('page', i, e);
        let page = null, W = 612, H = 792;
        try { page = await doc.getPage(i); const vp = page.getViewport({ scale: 1 }); W = vp.width; H = vp.height; } catch (e2) { }
        pg = { page, pageNum: i, width: W, height: H, elements: [], images: [], runs: [], links: [], flags: {}, failed: String(e && e.message || e) };
        report.warnings.push(`Page ${i}: could not read its content (${pg.failed}); the page is included as a picture.`);
      }
      pages.push(pg);
      await U.yieldUI();
    }
    if (pages.every(p => p.runs.length === 0)) report.warnings.push('This PDF has no text layer (scanned?). OCR is not part of this converter, so only images were extracted.');
    progress(0.62, 'Analysing layout');
    const lay = L.build(pages, Object.assign({}, opts, { warn: w => report.warnings.push(w) }));
    report.headersRemoved = lay.hfRemoved;
    const blocks = lay.blocks;
    // ---- outline -> headings
    let outline = [];
    try { outline = await flattenOutline(doc, await doc.getOutline(), 0, []); } catch (e) { }
    const norm = s => U.normText(s).normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    if (outline.length >= 2) {
      const maxDepth = Math.max(...outline.map(o => o.depth));
      const used = new Set();
      for (const o of outline) {
        if (!o.pageNum) continue;
        const pageY = o.y != null ? pages[o.pageNum - 1].height - o.y : null;
        const t = norm(o.title);
        const matchOn = pn => blocks.find(b => b.kind === 'para' && !used.has(b) && b.lines[0].page === pn && t && (norm(b.text) === t || (norm(b.text).length < t.length + 12 && (norm(b.text).includes(t) || t.includes(norm(b.text)) && norm(b.text).length > 2))));
        // the destination is sometimes the foot of the previous page (or the page before the heading)
        let best = matchOn(o.pageNum) || matchOn(o.pageNum + 1);
        if (!best) { const p = matchOn(o.pageNum - 1); if (p && p.isHeading) best = p; }
        if (best) { used.add(best); best.isHeading = true; best.level = Math.min(6, o.depth + 1); best.outline = o; }
        else {
          const cand = blocks.filter(b => b.page === o.pageNum || (b.lines && b.lines[0].page === o.pageNum));
          const tgt = (pageY != null ? cand.find(b => (b.box ? b.box[3] : 0) >= pageY - 2) : null) || cand[0];
          if (tgt) { tgt.anchorFor = tgt.anchorFor || []; tgt.anchorFor.push(o); }
        }
      }
      for (const b of blocks) if (b.isHeading && !b.outline) b.level = Math.min(6, Math.max(b.level, maxDepth + 2));
    }
    // ---- chapter split level
    const levels = blocks.filter(b => b.isHeading).map(b => b.level);
    let split = opts.splitLevel === undefined ? 'auto' : opts.splitLevel;
    if (split === 'auto') {
      const minL = levels.length ? Math.min(...levels) : 0;
      const cnt = l => levels.filter(x => x === l).length;
      split = !minL ? 0 : (cnt(minL) === 1 && cnt(minL + 1) >= 2 ? minL + 1 : minL);
    }
    split = +split || 0;
    // ---- title / author
    let title = (opts.title || '').trim() || (meta.Title || '').trim();
    if (!title || /^(untitled|microsoft word|document\d*)|\.(docx?|pdf|tex|dvi|html?|indd|odt)$/i.test(title) || title === fileName) {
      const h = blocks.find(b => b.isHeading); title = h ? h.text : fileName.replace(/\.pdf$/i, '');
    }
    const author = (opts.author || '').trim() || (meta.Author || '').trim();
    // ---- resources
    const resources = []; const imgCache = new Map(); let imgN = 0, figN = 0, eqN = 0;
    const jpegs = opts.passJpeg === false ? [] : X.scanJpegs(new Uint8Array(bytes));
    const allText = blocks.filter(b => b.kind === 'para').map(b => b.text).join('');
    const lang = opts.lang && opts.lang !== 'auto' ? opts.lang : (U.cjkRatio(allText) > 0.25 ? (/[們這說個來時會為後還與從對開]/.test(allText) && !/[们这说个来时会为后还与从对开]/.test(allText) ? 'zh-Hant' : 'zh') : (meta.Language || 'en'));
    const serifRatio = blocks.filter(b => b.kind === 'para' && !b.isHeading).reduce((s, b) => s + (b.serif ? b.chars : 0), 0) / Math.max(1, blocks.filter(b => b.kind === 'para' && !b.isHeading).reduce((s, b) => s + b.chars, 0));
    const headSerif = blocks.filter(b => b.isHeading).filter(b => b.serif).length * 2 >= Math.max(1, blocks.filter(b => b.isHeading).length);
    // SVG labels use the book's embedded fonts; the real stack is filled in by the EPUB builder
    const fontFor = r => (r.font && r.font.mono) ? '__P2E_MONO__' : '__P2E_BODY__';
    const imageMode = opts.imageMode || 'auto';
    const rasterScale = +opts.rasterScale || 3;
    progress(0.7, 'Extracting images and vector figures');
    const imageResource = async (pg, im) => {
      const key = im.id ? 'id:' + im.id : null;
      let res = key && imgCache.get(key);
      if (res) return res;
      const img = await X.imageRGBA(pg.page, im);
      if (!img || img.width < 1 || img.height < 1) return null;
      let enc = null;
      if (!im.mask && !img.alpha) {
        for (const j of jpegs) if (j.width === img.width && j.height === img.height && await X.verifyJpeg(j, img)) { enc = { bytes: j.bytes, ext: 'jpg', type: 'image/jpeg', how: 'jpeg-original' }; break; }
      }
      if (!enc) enc = await encodeImage(img, +opts.jpegQuality || 0.92);
      const name = `Images/img${String(++imgN).padStart(3, '0')}.${enc.ext}`;
      resources.push({ name, bytes: enc.bytes, mediaType: enc.type });
      res = { name, w: img.width, h: img.height, how: enc.how };
      if (key) imgCache.set(key, res);
      report.images++; if (enc.how === 'jpeg-original') report.jpegPassthrough++;
      return res;
    };
    const blockHtml = async (b) => {
      if (b.kind === 'image') {
        const im = b.atom.im; const pg = pages[b.atom.page - 1];
        const res = await imageResource(pg, im);
        if (!res) return '';
        const cap = b.caption ? `<figcaption>${segsToHtml(b.caption.segs)}</figcaption>` : '';
        const alt = b.caption ? esc(b.caption.text.slice(0, 200)) : '';
        const bw = (im.box[2] - im.box[0]);
        return `<figure class="p2e-img"><img src="../${res.name}" alt="${alt}" style="width:${Math.min(100, Math.round(bw / (pg.width * 0.75) * 100))}%" data-pdf-page="${b.atom.page}" data-pdf-bbox="${im.box.map(U.fmt).join(',')}" data-native-size="${res.w}x${res.h}" data-encoding="${res.how}"/>${cap}</figure>`;
      }
      if (b.kind === 'figure' && b.atom.fig.equation) {
        // display equation: always a raster crop of the page (glyphs of math fonts + rules), text kept as alt
        const fig = b.atom.fig; const pg = pages[b.atom.page - 1];
        if (!pg.page) throw new Error('page not available');
        const box = U.boxInter(fig.box, [0, 0, pg.width, pg.height]);
        const r = await S.rasterRegion(pg.page, box, Math.max(3, rasterScale), true);
        const name = `Images/eq${String(++eqN).padStart(4, '0')}.png`;
        resources.push({ name, bytes: r.bytes, mediaType: 'image/png' });
        report.equations = (report.equations || 0) + 1;
        if (r.renderError) report.warnings.push(`Page ${b.atom.page}: part of an equation could not be drawn (${r.renderError}).`);
        const pct = Math.min(100, Math.max(2, Math.round((box[2] - box[0]) / (fig.colW || pg.width * 0.75) * 1000) / 10));
        return `<div class="p2e-eq"><img src="../${name}" alt="${esc(fig.text.slice(0, 400))}" style="width:${pct}%" data-pdf-page="${b.atom.page}" data-pdf-bbox="${box.map(U.fmt).join(',')}" data-equation="display"/></div>`;
      }
      if (b.kind === 'figure') {
        const fig = b.atom.fig; const pg = pages[b.atom.page - 1];
        fig.box = U.boxInter(U.boxGrow(fig.box, 2), [0, 0, pg.width, pg.height]);
        fig.alt = b.caption ? b.caption.text.slice(0, 200) : `Figure on page ${b.atom.page}`;
        if (imageMode !== 'raster') for (const im of fig.images) { const r = await imageResource(pg, im); if (r) { im.href = '../' + r.name; report.images--; report.imagesInFigures = (report.imagesInFigures || 0) + 1; } }
        const why = S.needsRaster(fig);
        const useSvg = imageMode === 'svg' || (imageMode === 'auto' && !why);
        const cap = b.caption ? `<figcaption>${segsToHtml(b.caption.segs)}</figcaption>` : '';
        figN++;
        let svgErr = null;
        if (useSvg) {
          try {
            const svg = S.toSVG(fig, 'f' + figN, fontFor);
            report.svgFigures++;
            const pct = Math.min(100, Math.round((fig.box[2] - fig.box[0]) / (pg.width * 0.75) * 100));
            return `<figure class="p2e-fig" style="width:${pct}%">${svg}${cap}</figure>`;
          } catch (e) { svgErr = e; console.warn('svg', e); }
        }
        if (!pg.page) throw new Error('page not available');
        const r = await S.rasterRegion(pg.page, fig.box, rasterScale);
        const name = `Images/fig${String(figN).padStart(3, '0')}.png`;
        resources.push({ name, bytes: r.bytes, mediaType: 'image/png' });
        report.rasterFigures++;
        if (r.renderError) report.warnings.push(`Page ${b.atom.page}: part of a figure could not be drawn (${r.renderError}).`);
        if (svgErr) report.warnings.push(`Figure on page ${b.atom.page} rasterised at ${rasterScale}× (SVG conversion failed: ${svgErr.message || svgErr}).`);
        else if (why && imageMode === 'auto' && !fig.wholePage) report.warnings.push(`Figure on page ${b.atom.page} rasterised at ${rasterScale}× (${why}).`);
        const pct = Math.min(100, Math.round((fig.box[2] - fig.box[0]) / (pg.width * 0.75) * 100));
        return `<figure class="p2e-fig"><img src="../${name}" alt="${esc(fig.alt)}" style="width:${pct}%" data-pdf-page="${b.atom.page}" data-pdf-bbox="${fig.box.map(U.fmt).join(',')}" data-figure="raster" data-scale="${rasterScale}"/>${cap}</figure>`;
      }
      return '';
    };
    // ---- chapters
    const chapters = []; const toc = [];
    let cur = null, hid = 0;
    const newChapter = (t) => { cur = { title: t || title, parts: [], hasSvg: false }; chapters.push(cur); };
    // a chapter-opening picture that sits beside/above the chapter heading belongs to the new chapter
    for (let k = 0; k + 1 < blocks.length; k++) {
      const a = blocks[k], h = blocks[k + 1];
      if ((a.kind === 'image' || a.kind === 'figure') && h.kind === 'para' && h.isHeading && split && h.level <= split && h.lines[0].page === (a.atom && a.atom.page) && a.box && h.box && a.box[1] <= h.box[3]) { blocks[k] = h; blocks[k + 1] = a; k++; }
    }
    // print page numbers: a page-break marker before the first block that starts on each page (EPUB page-list)
    let pageLabels = null; try { pageLabels = await doc.getPageLabels(); } catch (e) { }
    const pageList = []; let lastPage = 0;
    const pageMark = (b) => {
      const pn = b.kind === 'para' ? b.lines[0].page : (b.atom && b.atom.page) || b.page;
      if (!pn || pn <= lastPage || !cur) return;
      for (let q = lastPage + 1; q <= pn; q++) {
        const label = (pageLabels && pageLabels[q - 1]) || String(q);
        cur.parts.push(`<span epub:type="pagebreak" role="doc-pagebreak" id="pg${q}" aria-label="${esc(label)}"></span>`);
        pageList.push({ id: 'pg' + q, label });
      }
      lastPage = pn;
    };
    let i = 0;
    while (i < blocks.length) {
      const b = blocks[i];
      if (b.attached) { i++; continue; }
      if (!(b.kind === 'para' && b.isHeading)) { if (!cur) newChapter(title); pageMark(b); }
      const anchors = (b.anchorFor || []);
      if (b.kind === 'para' && b.isHeading) {
        if (!cur || (split && b.level <= split && cur.parts.length)) newChapter(b.text);
        const id = 'h' + (++hid);
        pageMark(b);
        cur.parts.push(`<h${b.level} id="${id}">${segsToHtml(b.segs, true)}</h${b.level}>`);
        toc.push({ title: b.outline ? b.outline.title : b.text, level: b.level, chapter: chapters.length - 1, anchor: id });
        for (const o of anchors) { const aid = 'h' + (++hid); cur.parts.push(`<span id="${aid}"></span>`); toc.push({ title: o.title, level: o.depth + 1, chapter: chapters.length - 1, anchor: aid }); }
        i++; continue;
      }
      if (!cur) newChapter(title);
      for (const o of anchors) { const aid = 'h' + (++hid); cur.parts.push(`<span id="${aid}"></span>`); toc.push({ title: o.title, level: o.depth + 1, chapter: chapters.length - 1, anchor: aid }); }
      if (b.kind === 'para' && b.list) {
        const ordered = !BULLET_RE.test(b.text);
        const items = [];
        let start = null;
        while (i < blocks.length && blocks[i].kind === 'para' && blocks[i].list && !blocks[i].isHeading && (!BULLET_RE.test(blocks[i].text)) === ordered) {
          const m = blocks[i].text.match(OL_RE);
          // a number that does not continue the sequence starts a new list (e.g. a theorem's own (1), (2)...)
          if (ordered && items.length && m && m[2] && start != null && +m[2] !== start + items.length) break;
          if (ordered && start == null && m && m[2]) start = +m[2];
          items.push(`<li>${segsToHtml(stripMarker(blocks[i].segs, ordered ? OL_RE : BULLET_RE))}</li>`);
          i++;
        }
        cur.parts.push(ordered ? `<ol${start && start !== 1 ? ` start="${start}"` : ''}>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
        continue;
      }
      if (b.kind === 'para' && b.monoAll) {
        const x0 = Math.min(...b.lines.map(l => l.x0));
        const cw = (() => { const r = b.lines[0].runs.find(r => r.str.length > 2); return r ? r.w / r.str.length : b.fs * 0.6; })();
        const txt = b.lines.map(l => ' '.repeat(Math.max(0, Math.round((l.x0 - x0) / cw))) + l.text.replace(/\s+$/, '')).join('\n');
        cur.parts.push(`<pre><code>${esc(txt)}</code></pre>`); i++; continue;
      }
      if (b.kind === 'para') { cur.parts.push(`<p${b.isCaption ? ' class="caption"' : ''}>${segsToHtml(b.segs)}</p>`); i++; continue; }
      if (b.kind === 'hr') { cur.parts.push('<hr/>'); i++; continue; }
      let h = '';
      try { h = await blockHtml(b); }
      catch (e) {
        console.warn('block', b, e);
        const what = b.kind === 'image' ? 'an image' : 'a figure';
        report.warnings.push(`Page ${b.atom ? b.atom.page : '?'}: skipped ${what} that could not be converted (${e && e.message || e}).`);
      }
      if (h) { cur.parts.push(h); if (h.includes('<svg')) cur.hasSvg = true; }
      i++;
      if (i % 20 === 0) await U.yieldUI();
    }
    if (!chapters.length) newChapter(title);
    // ---- cover from first page
    let cover = null;
    if (opts.coverMode !== 'none' && opts.coverMode !== 'generated') {
      try {
        const p1 = pages[0].page; const vp0 = p1.getViewport({ scale: 1 }); const sc = Math.min(4, 1600 / vp0.height);
        const cv = await S.renderPage(p1, sc);
        cover = { bytes: await U.blobToBytes(await U.canvasToBlob(cv, 'image/jpeg', 0.9)), mediaType: 'image/jpeg', ext: 'jpg' };
      } catch (e) { report.warnings.push('Cover render failed: ' + e.message); }
    }
    S.clearCache();
    try { await doc.destroy(); } catch (e) { }
    return {
      meta: { title, author, lang, description: (meta.Subject || '').trim(), source: fileName },
      chapters: chapters.map(c => ({ title: c.title, body: c.parts.join('\n'), hasSvg: c.hasSvg })),
      toc, resources, cover, pageList,
      hints: { serif: serifRatio >= 0.5, headingSerif: headSerif, cjk: lang.startsWith('zh') || lang.startsWith('ja') },
      report, kind: 'pdf', bodyFs: lay.bodyFs,
    };
  };
})(window);
