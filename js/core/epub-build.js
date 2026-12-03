/* pdf2epub - EPUB 3 packager: XHTML chapters, nav + NCX, OPF, CSS, per-book font subsets, cover */
(function (G) {
  'use strict';
  const P2E = G.P2E; const U = P2E.util; const F = P2E.fonts;
  const E = P2E.epub = {};
  const esc = U.esc;

  // ---- collect text by typographic role so each font face is subset to what it renders
  function roleChars(chapters, extra) {
    const R = { regular: new Set(), bold: new Set(), italic: new Set(), bolditalic: new Set(), mono: new Set(), all: new Set() };
    const add = (set, s) => { for (const ch of s) { const c = ch.codePointAt(0); if (c > 32) set.add(c); } };
    const walk = (node, b, i, m) => {
      if (node.nodeType === 3) {
        const t = node.nodeValue; if (!t.trim()) return;
        add(R.all, t);
        if (m) add(R.mono, t);
        add(b && i ? R.bolditalic : b ? R.bold : i ? R.italic : R.regular, t);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.localName.toLowerCase();
      let nb = b || /^(h[1-6]|strong|b|th|dt)$/.test(tag) || (node.getAttribute('font-weight') === 'bold');
      let ni = i || /^(em|i|cite|var|dfn)$/.test(tag) || (node.getAttribute('font-style') === 'italic');
      let nm = m || /^(code|pre|kbd|samp|tt)$/.test(tag);
      for (const c of node.childNodes) walk(c, nb, ni, nm);
    };
    for (const ch of chapters) {
      const d = new DOMParser().parseFromString(`<div xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">${ch.body}</div>`, 'application/xhtml+xml');
      walk(d.documentElement, false, false, false);
    }
    for (const s of extra) { add(R.all, s); add(R.regular, s); add(R.bold, s); }
    return R;
  }

  E.planFonts = (book, fo) => {
    const fam = F.families;
    const cjk = book.hints.cjk || U.cjkRatio(book.chapters.map(c => c.body.replace(/<[^>]+>/g, '')).join('').slice(0, 20000)) > 0.1;
    const pick = (v, def) => (!v || v === 'auto') ? def : v;
    const plan = {
      body: pick(fo.body, book.hints.serif ? 'literata' : 'inter'),
      heading: pick(fo.heading, book.kind === 'md' ? 'inter' : (book.hints.headingSerif ? 'literata' : 'inter')),
      cjk: pick(fo.cjk, book.hints.serif === false ? 'notosanssc' : 'notoserifsc'),
      cjkHeading: pick(fo.cjkHeading, fo.cjk && fo.cjk !== 'auto' ? fo.cjk : (book.kind === 'md' ? 'notosanssc' : (book.hints.headingSerif ? 'notoserifsc' : 'notosanssc'))),
      mono: pick(fo.mono, 'jetbrains'), embed: fo.embed !== false, subset: fo.subset !== false, cjkUsed: cjk,
    };
    // a Latin family slot may hold a CJK family (e.g. body = WenKai): then it covers both
    for (const k of ['body', 'heading']) if (plan[k] !== 'none' && fam[plan[k]] && fam[plan[k]].script === 'cjk') { plan[k === 'body' ? 'cjk' : 'cjkHeading'] = plan[k]; }
    return plan;
  };

  function generic(kind) { return kind === 'sans' ? 'sans-serif' : kind === 'mono' ? 'monospace' : 'serif'; }
  function stack(plan, latinKey, cjkKey) {
    const fam = F.families; const parts = [];
    if (latinKey !== 'none' && fam[latinKey]) parts.push(`"${fam[latinKey].css}"`);
    if (plan.cjkUsed && cjkKey !== 'none' && fam[cjkKey] && cjkKey !== latinKey) parts.push(`"${fam[cjkKey].css}"`);
    if (plan.mathUsed) parts.push(`"${fam.stixmath.css}"`);
    const k = fam[latinKey] ? fam[latinKey].kind : 'serif';
    parts.push(generic(k === 'kai' ? 'serif' : k));
    return parts.join(', ');
  }

  function bookCss(book, plan, faces) {
    const zh = book.meta.lang.startsWith('zh') || book.meta.lang.startsWith('ja');
    const bodyStack = stack(plan, plan.body, plan.cjk), headStack = stack(plan, plan.heading, plan.cjkHeading);
    const monoStack = (plan.mono !== 'none' && F.families[plan.mono] ? `"${F.families[plan.mono].css}", ` : '') + (plan.cjkUsed && plan.cjk !== 'none' && F.families[plan.cjk] ? `"${F.families[plan.cjk].css}", ` : '') + (plan.mathUsed ? `"${F.families.stixmath.css}", ` : '') + 'monospace';
    const ff = faces.map(f => `@font-face { font-family: "${f.css}"; src: url("../${f.path}"); font-weight: ${f.weight}; font-style: ${f.style}; }`).join('\n');
    const indent = (book.opts && book.opts.paraStyle) || 'indent';
    return `${ff}
html { }
body { font-family: ${bodyStack}; line-height: ${zh ? 1.75 : 1.45}; margin: 0 4%; text-rendering: optimizeLegibility; font-kerning: normal; widows: 2; orphans: 2; }
h1, h2, h3, h4, h5, h6 { font-family: ${headStack}; line-height: 1.25; text-align: left; page-break-after: avoid; break-after: avoid; hyphens: manual; -epub-hyphens: manual; font-weight: 700; }
h1 { font-size: 1.75em; margin: 1.2em 0 0.8em; } h2 { font-size: 1.4em; margin: 1.3em 0 0.6em; } h3 { font-size: 1.18em; margin: 1.2em 0 0.5em; }
h4, h5, h6 { font-size: 1em; margin: 1.1em 0 0.4em; }
p { margin: ${indent === 'indent' ? '0' : '0 0 0.8em'}; text-indent: ${indent === 'indent' ? (zh ? '2em' : '1.3em') : '0'}; text-align: justify; ${zh ? '' : 'hyphens: auto; -epub-hyphens: auto; -webkit-hyphens: auto;'} }
h1 + p, h2 + p, h3 + p, h4 + p, h5 + p, h6 + p, figure + p, ul + p, ol + p, pre + p, table + p, blockquote + p, hr + p { text-indent: 0; }
${indent === 'indent' ? 'p + p { margin-top: 0; }' : ''}
p.caption, figcaption { text-indent: 0; text-align: center; font-size: 0.88em; margin: 0.4em 0 1em; ${zh ? '' : 'font-style: normal;'} }
figure { margin: 1em auto; text-align: center; page-break-inside: avoid; break-inside: avoid; max-width: 100%; }
figure img, figure svg { max-width: 100%; height: auto; }
img { max-width: 100%; height: auto; }
svg.p2e-vector { display: block; margin: 0 auto; width: 100%; height: auto; }
figure.p2e-img img { display: block; margin: 0 auto; }
div.p2e-eq { text-align: center; margin: 0.5em 0; text-indent: 0; page-break-inside: avoid; break-inside: avoid; }
div.p2e-eq img { display: inline-block; max-width: 100%; height: auto; vertical-align: middle; }
div.p2e-eq + p, p.p2e-cont { text-indent: 0; }
ul, ol { margin: 0.5em 0 0.8em; padding-left: 1.6em; } li { margin: 0.2em 0; text-align: left; }
li > p { text-indent: 0; margin: 0; }
pre { font-family: ${monoStack}; font-size: 0.82em; line-height: 1.4; white-space: pre-wrap; word-wrap: break-word; background: #f6f8fa; border: 1px solid #e1e4e8; border-radius: 4px; padding: 0.7em 0.9em; margin: 0.8em 0; text-align: left; }
code, kbd, samp { font-family: ${monoStack}; font-size: 0.9em; }
pre code { font-size: 1em; background: none; padding: 0; }
p code, li code, td code { background: #f3f4f6; padding: 0.05em 0.3em; border-radius: 3px; }
blockquote { margin: 1em 1.5em; padding-left: 0.8em; border-left: 3px solid #bbb; color: #333; }
blockquote p { text-indent: 0; }
table { border-collapse: collapse; margin: 1em auto; font-size: 0.9em; max-width: 100%; }
th, td { border: 1px solid #999; padding: 0.3em 0.6em; text-align: left; vertical-align: top; }
th { background: #eee; font-weight: 700; }
hr { border: 0; border-top: 1px solid #999; margin: 1.5em 20%; }
a { color: #1a5fb4; text-decoration: none; }
sup, sub { font-size: 0.72em; line-height: 0; }
section.footnotes { font-size: 0.86em; margin-top: 2em; border-top: 1px solid #aaa; padding-top: 0.5em; }
section.footnotes p { text-indent: 0; }
.missing-image { color: #a00; font-style: italic; }
.cover { margin: 0; padding: 0; text-align: center; } .cover img { height: 97vh; max-width: 100%; object-fit: contain; }
nav ol { list-style: none; padding-left: 1.2em; } nav > ol { padding-left: 0; }
${(G.P2E_ASSETS && G.P2E_ASSETS.hljsCss) || ''}
`;
  }

  const xhtml = (title, lang, body, extraNs) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(lang)}" lang="${esc(lang)}">
<head>
<meta charset="UTF-8"/>
<title>${esc(title)}</title>
<link rel="stylesheet" type="text/css" href="../Styles/book.css"/>
</head>
<body>
${body}
</body>
</html>
`;
  function wellFormed(s) {
    const d = new DOMParser().parseFromString(s, 'application/xhtml+xml');
    return !d.getElementsByTagName('parsererror').length;
  }

  function navTree(toc, hrefOf) {
    // nested <ol> from a flat list of {title, level}
    let html = '', depth = 0; const stackL = [];
    for (const t of toc) {
      const lvl = t.level;
      if (!stackL.length) { html += '<ol>'; stackL.push(lvl); }
      else if (lvl > stackL[stackL.length - 1]) { html += '<ol>'; stackL.push(lvl); }
      else {
        html += '</li>';
        while (stackL.length > 1 && lvl < stackL[stackL.length - 1]) { html += '</ol></li>'; stackL.pop(); }
        if (lvl < stackL[stackL.length - 1]) stackL[stackL.length - 1] = lvl;
      }
      html += `<li><a href="${hrefOf(t)}">${esc(t.title || 'Untitled')}</a>`;
    }
    if (stackL.length) { html += '</li>'; while (stackL.length > 1) { html += '</ol></li>'; stackL.pop(); } html += '</ol>'; }
    return html || '<ol><li><a href="Text/ch001.xhtml">Start</a></li></ol>';
  }
  function ncxPoints(toc, hrefOf) {
    let html = '', order = 0; const stackL = [];
    for (const t of toc) {
      const lvl = t.level;
      if (stackL.length && lvl > stackL[stackL.length - 1]) stackL.push(lvl);
      else { while (stackL.length && lvl <= stackL[stackL.length - 1]) { html += '</navPoint>'; stackL.pop(); if (stackL.length && lvl > stackL[stackL.length - 1]) break; } stackL.push(lvl); }
      order++;
      html += `<navPoint id="np${order}" playOrder="${order}"><navLabel><text>${esc(t.title || 'Untitled')}</text></navLabel><content src="${hrefOf(t)}"/>`;
    }
    while (stackL.length) { html += '</navPoint>'; stackL.pop(); }
    return html;
  }

  async function generatedCover(book, plan) {
    const cv = document.createElement('canvas'); cv.width = 1600; cv.height = 2400;
    const cx = cv.getContext('2d');
    const g = cx.createLinearGradient(0, 0, 0, 2400); g.addColorStop(0, '#1d2b45'); g.addColorStop(1, '#3d5a80');
    cx.fillStyle = g; cx.fillRect(0, 0, 1600, 2400);
    cx.fillStyle = '#e0c48c'; cx.fillRect(160, 700, 1280, 6); cx.fillRect(160, 1500, 1280, 6);
    let famName = 'serif';
    try {
      const key = plan.cjkUsed ? F.families[plan.cjkHeading] && F.families[plan.cjkHeading].files.bold || F.families[plan.cjk].files.regular : F.families[plan.heading].files.bold;
      const bytes = await F.load(key); const ff = new FontFace('P2ECover', bytes); await ff.load(); document.fonts.add(ff); famName = 'P2ECover';
    } catch (e) { }
    cx.fillStyle = '#fff'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
    const wrap = (text, size, maxW) => {
      cx.font = `700 ${size}px "${famName}", serif`;
      const cjk = U.cjkRatio(text) > 0.3; const words = cjk ? Array.from(text) : text.split(/\s+/);
      const lines = []; let line = '';
      for (const w of words) { const t = line ? line + (cjk ? '' : ' ') + w : w; if (cx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; }
      if (line) lines.push(line); return lines;
    };
    let size = 140, lines = wrap(book.meta.title, size, 1200);
    while (lines.length > 5 && size > 60) { size -= 10; lines = wrap(book.meta.title, size, 1200); }
    lines.forEach((l, i) => cx.fillText(l, 800, 1100 + (i - (lines.length - 1) / 2) * size * 1.25));
    if (book.meta.author) { cx.font = `400 70px "${famName}", serif`; cx.fillStyle = '#e0c48c'; cx.fillText(book.meta.author, 800, 1700); }
    return { bytes: await U.blobToBytes(await U.canvasToBlob(cv, 'image/jpeg', 0.9)), mediaType: 'image/jpeg', ext: 'jpg' };
  }

  // book: from pdfConvert / mdConvert. opts: {fonts:{...}, coverFile, coverMode, paraStyle}
  E.build = async (book, opts, progress) => {
    opts = opts || {}; progress = progress || (() => { });
    book.opts = opts;
    const report = book.report; report.fonts = []; report.uncovered = [];
    const lang = book.meta.lang || 'en';
    const id = 'urn:uuid:' + U.uuid();
    const zip = new G.JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`);
    // ---- chapters: fix cross-chapter fragment links
    const chFile = i => `ch${String(i + 1).padStart(3, '0')}.xhtml`;
    const idToCh = new Map();
    book.chapters.forEach((c, i) => { for (const m of c.body.matchAll(/\sid="([^"]+)"/g)) idToCh.set(m[1], i); });
    book.chapters.forEach((c, i) => {
      c.body = c.body.replace(/href="#([^"]+)"/g, (all, frag) => { const ci = idToCh.get(frag); if (ci === undefined) return 'href="#"'; return ci === i ? all : `href="${chFile(ci)}#${frag}"`; });
    });
    // ---- fonts
    progress(0.86, 'Subsetting fonts');
    const plan = E.planFonts(book, opts.fonts || {});
    const faces = [];
    {
      const q = st => st.replace(/"/g, "'");
      const monoSt = (plan.mono !== 'none' && F.families[plan.mono] ? `'${F.families[plan.mono].css}', ` : '') + 'monospace';
      for (const c of book.chapters) c.body = c.body.replace(/__P2E_BODY__/g, q(stack(plan, plan.body, plan.cjk))).replace(/__P2E_MONO__/g, monoSt);
    }
    const R = roleChars(book.chapters, [book.meta.title, book.meta.author || '', ...book.toc.map(t => t.title)]);
    const usedBold = R.bold.size > 0, usedItalic = R.italic.size > 0, usedBI = R.bolditalic.size > 0;
    const want = []; // [familyKey, faceName, weight, style, charset]
    const addFam = (key, roles) => {
      const f = F.families[key]; if (!f || key === 'none') return;
      for (const [face, weight, style, set] of roles) {
        const fileKey = f.files[face] || (face === 'bolditalic' ? f.files.bold : null) || (face === 'italic' ? null : null);
        if (!fileKey || !set.size) continue;
        if (want.some(w => w.fileKey === fileKey)) { const w = want.find(w => w.fileKey === fileKey); for (const c of set) w.set.add(c); continue; }
        want.push({ key, fileKey, css: f.css, weight, style, set: new Set(set) });
      }
    };
    if (plan.embed) {
      const union = (...s) => { const o = new Set(); for (const x of s) for (const c of x) o.add(c); return o; };
      const allNonMono = union(R.regular, R.bold, R.italic, R.bolditalic);
      // body family: regular for everything (fallback for synthetic styles), plus real bold/italic faces
      addFam(plan.body, [['regular', 400, 'normal', R.regular], ['bold', 700, 'normal', usedBold ? R.bold : new Set()], ['italic', 400, 'italic', R.italic], ['bolditalic', 700, 'italic', R.bolditalic]]);
      if (plan.heading !== plan.body) addFam(plan.heading, [['bold', 700, 'normal', R.bold]]);
      if (plan.cjkUsed) {
        addFam(plan.cjk, [['regular', 400, 'normal', union(R.regular, R.italic)], ['bold', 700, 'normal', union(R.bold, R.bolditalic)]]);
        if (plan.cjkHeading !== plan.cjk) addFam(plan.cjkHeading, [['bold', 700, 'normal', R.bold]]);
      }
      if (R.mono.size) addFam(plan.mono, [['regular', 400, 'normal', R.mono]]);
      // CJK families without a bold face: map bold text to regular so glyphs exist
      for (const w of want) {
        const f = F.families[w.key];
        if (w.weight === 400 && w.style === 'normal' && !f.files.bold && f.script === 'cjk') for (const c of union(R.bold, R.bolditalic)) w.set.add(c);
        if (w.weight === 400 && w.style === 'normal' && !f.files.italic) for (const c of R.italic) w.set.add(c);
      }
      for (const w of want) {
        progress(0.86 + 0.08 * (want.indexOf(w) / want.length), `Subsetting ${w.fileKey}`);
        const full = await F.load(w.fileKey);
        const cov = F.coverage(w.fileKey);
        const set = new Set([...w.set].filter(c => cov.has(c)));
        if (!set.size) continue;
        for (const c of [32, 160, 0x2014, 0x2019, 0x201C, 0x201D]) if (cov.has(c)) set.add(c);
        const bytes = plan.subset ? await F.subset(full, set) : full;
        const path = `Fonts/${w.fileKey}${plan.subset ? '-subset' : ''}.ttf`;
        zip.file('OEBPS/' + path, bytes);
        faces.push({ css: w.css, path, weight: w.weight, style: w.style, bytes: bytes.length, glyphs: set.size, fileKey: w.fileKey, license: F.families[w.key].license, set, mono: w.key === plan.mono });
        report.fonts.push({ face: w.fileKey, css: w.css, weight: w.weight, style: w.style, chars: set.size, kb: Math.round(bytes.length / 1024) });
      }
      // symbols the text fonts lack (maths, arrows, operators): one subset of the STIX Two Math fallback
      {
        // a character is only safe when the face that its style actually selects has it (a glyph present in
        // the bold face does not help an upright ∈); otherwise the reader falls through to STIX
        const roles = [[R.regular, 400, 'normal', false], [R.bold, 700, 'normal', false], [R.italic, 400, 'italic', false], [R.bolditalic, 700, 'italic', false], [R.mono, 400, 'normal', true]];
        const missSet = new Set();
        for (const [set, wt, st, mono] of roles) {
          let cand = faces.filter(f => !!f.mono === mono && f.weight === wt && f.style === st);
          if (!cand.length) cand = faces.filter(f => !!f.mono === mono && f.style === st);
          if (!cand.length) cand = faces.filter(f => !!f.mono === mono);
          for (const c of set) if (!cand.some(f => f.set.has(c))) missSet.add(c);
        }
        const miss = [...missSet].filter(c => c > 0x2F && !(c >= 0xE000 && c <= 0xF8FF));
        if (miss.length) {
          try {
            const mk = F.families.stixmath.files.regular;
            const full = await F.load(mk); const cov = F.coverage(mk);
            const set = new Set(miss.filter(c => cov.has(c)));
            if (set.size) {
              set.add(32);
              const bytes = plan.subset ? await F.subset(full, set) : full;
              const path = `Fonts/${mk}${plan.subset ? '-subset' : ''}.ttf`;
              zip.file('OEBPS/' + path, bytes);
              faces.push({ css: F.families.stixmath.css, path, weight: 400, style: 'normal', bytes: bytes.length, glyphs: set.size, fileKey: mk, license: F.families.stixmath.license, set, fallback: true });
              report.fonts.push({ face: mk, css: F.families.stixmath.css, weight: 400, style: 'normal', chars: set.size, kb: Math.round(bytes.length / 1024) });
              plan.mathUsed = true;
            }
          } catch (e) { report.warnings.push('Symbol fallback font could not be embedded: ' + (e.message || e)); }
        }
      }
      // coverage check over all text
      const covered = new Set(); for (const f of faces) for (const c of (f.set || F.coverage(f.fileKey))) covered.add(c);
      for (const c of R.all) if (!covered.has(c) && !(c >= 0xE000 && c <= 0xF8FF) && c !== 0xFEFF && c !== 0x200B) report.uncovered.push(String.fromCodePoint(c));
      if (report.uncovered.length) report.warnings.push(`${report.uncovered.length} character(s) are not in the embedded fonts and will use the reader's fallback font: ${report.uncovered.slice(0, 40).join(' ')}`);
    }
    // ---- cover
    progress(0.95, 'Packaging EPUB');
    let cover = null;
    if (opts.coverFile) {
      const ext = opts.coverFile.name.split('.').pop().toLowerCase().replace('jpeg', 'jpg');
      cover = { bytes: new Uint8Array(await U.readFile(opts.coverFile)), mediaType: ext === 'png' ? 'image/png' : 'image/jpeg', ext: ext === 'png' ? 'png' : 'jpg' };
    } else if (opts.coverMode === 'none') cover = null;
    else if (book.cover && opts.coverMode !== 'generated') cover = book.cover;
    else cover = await generatedCover(book, plan);
    // ---- write files
    const manifest = [], spine = [];
    manifest.push(`<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`);
    manifest.push(`<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`);
    manifest.push(`<item id="css" href="Styles/book.css" media-type="text/css"/>`);
    if (cover) {
      zip.file(`OEBPS/Images/cover.${cover.ext}`, cover.bytes);
      manifest.push(`<item id="cover-image" href="Images/cover.${cover.ext}" media-type="${cover.mediaType}" properties="cover-image"/>`);
      zip.file('OEBPS/Text/cover.xhtml', xhtml(book.meta.title, lang, `<section class="cover" epub:type="cover"><img src="../Images/cover.${cover.ext}" alt="${esc(book.meta.title)}"/></section>`));
      manifest.push(`<item id="cover" href="Text/cover.xhtml" media-type="application/xhtml+xml"/>`);
      spine.push(`<itemref idref="cover"/>`);
    }
    book.chapters.forEach((c, i) => {
      let doc = xhtml(c.title, lang, `<section epub:type="chapter" role="doc-chapter">\n${c.body}\n</section>`);
      if (!wellFormed(doc)) {
        report.warnings.push(`Chapter ${i + 1} had markup problems; fell back to plain text.`);
        const tmp = document.createElement('div'); tmp.innerHTML = c.body;
        doc = xhtml(c.title, lang, `<section epub:type="chapter">${tmp.textContent.split(/\n{2,}/).map(t => `<p>${esc(t)}</p>`).join('\n')}</section>`);
        c.hasSvg = false;
      }
      c.xhtml = doc;
      zip.file(`OEBPS/Text/${chFile(i)}`, doc);
      manifest.push(`<item id="ch${i + 1}" href="Text/${chFile(i)}" media-type="application/xhtml+xml"${c.hasSvg ? ' properties="svg"' : ''}/>`);
      spine.push(`<itemref idref="ch${i + 1}"/>`);
    });
    book.resources.forEach((r, i) => { zip.file('OEBPS/' + r.name, r.bytes); manifest.push(`<item id="res${i + 1}" href="${r.name}" media-type="${r.mediaType}"/>`); });
    faces.forEach((f, i) => manifest.push(`<item id="font${i + 1}" href="${f.path}" media-type="font/ttf"/>`));
    const css = bookCss(book, plan, faces);
    zip.file('OEBPS/Styles/book.css', css);
    // ---- navigation
    const toc = book.toc.length ? book.toc : book.chapters.map((c, i) => ({ title: c.title, level: 1, chapter: i, anchor: null }));
    const minLevel = Math.min(...toc.map(t => t.level));
    const tocN = toc.map(t => Object.assign({}, t, { level: t.level - minLevel + 1 }));
    const hrefOf = t => `Text/${chFile(t.chapter)}${t.anchor ? '#' + t.anchor : ''}`;
    const pl = (book.pageList || []).filter(p => idToCh.has(p.id));
    const pageListNav = pl.length ? `<nav epub:type="page-list" id="page-list" hidden="hidden"><ol>${pl.map(p => `<li><a href="Text/${chFile(idToCh.get(p.id))}#${p.id}">${esc(p.label)}</a></li>`).join('')}</ol></nav>\n` : '';
    const nav = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(lang)}" lang="${esc(lang)}">
<head><meta charset="UTF-8"/><title>${esc(book.meta.title)}</title><link rel="stylesheet" type="text/css" href="Styles/book.css"/></head>
<body>
<nav epub:type="toc" id="toc" role="doc-toc"><h1>${lang.startsWith('zh') ? '目录' : 'Contents'}</h1>
${navTree(tocN, hrefOf)}
</nav>
${pageListNav}<nav epub:type="landmarks" id="landmarks" hidden="hidden"><ol>${cover ? '<li><a epub:type="cover" href="Text/cover.xhtml">Cover</a></li>' : ''}<li><a epub:type="bodymatter" href="Text/${chFile(0)}">Start</a></li></ol></nav>
</body>
</html>
`;
    zip.file('OEBPS/nav.xhtml', nav);
    const depth = Math.max(1, ...tocN.map(t => t.level));
    zip.file('OEBPS/toc.ncx', `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${esc(lang)}">
<head><meta name="dtb:uid" content="${id}"/><meta name="dtb:depth" content="${depth}"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${esc(book.meta.title)}</text></docTitle>
${book.meta.author ? `<docAuthor><text>${esc(book.meta.author)}</text></docAuthor>` : ''}
<navMap>${ncxPoints(tocN, hrefOf)}</navMap>
</ncx>
`);
    const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const m = book.meta;
    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${esc(lang)}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">${id}</dc:identifier>
<dc:title>${esc(m.title)}</dc:title>
${m.author ? m.author.split(/\s*[;,&]\s*|\s+and\s+/).filter(Boolean).map((a, i) => `<dc:creator id="creator${i + 1}">${esc(a)}</dc:creator>`).join('\n') : ''}
<dc:language>${esc(lang)}</dc:language>
${m.description ? `<dc:description>${esc(m.description)}</dc:description>` : ''}
${m.publisher ? `<dc:publisher>${esc(m.publisher)}</dc:publisher>` : ''}
${/^\d{4}(-\d\d(-\d\d)?)?$/.test(m.date || '') ? `<dc:date>${m.date}</dc:date>` : ''}
<dc:source>${esc(m.source || '')}</dc:source>
<meta property="dcterms:modified">${modified}</meta>
<meta name="generator" content="pdf2epub offline converter"/>
${cover ? '<meta name="cover" content="cover-image"/>' : ''}
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine toc="ncx">
${spine.join('\n')}
</spine>
</package>
`;
    zip.file('OEBPS/content.opf', opf);
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip', compression: 'DEFLATE', compressionOptions: { level: 9 } });
    book.css = css; book.faces = faces; book.navHtml = nav; book.plan = plan;
    report.epubBytes = blob.size;
    return blob;
  };
})(window);
