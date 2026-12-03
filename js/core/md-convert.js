/* pdf2epub - Markdown -> book model (markdown-it + footnotes + highlight.js, GFM tables) */
(function (G) {
  'use strict';
  const P2E = G.P2E; const U = P2E.util;
  const M = P2E.mdConvert = {};
  const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

  M.frontMatter = src => {
    const m = src.match(/^\uFEFF?---\s*\r?\n([\s\S]*?)\r?\n(---|\.\.\.)\s*(\r?\n|$)/);
    if (!m) return { meta: {}, body: src };
    const meta = {};
    let key = null;
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
      if (kv) { key = kv[1].toLowerCase(); let v = kv[2].trim(); if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).join(', '); meta[key] = v.replace(/^["']|["']$/g, ''); }
      else { const li = line.match(/^\s*-\s+(.*)$/); if (li && key) meta[key] = (meta[key] ? meta[key] + ', ' : '') + li[1].trim().replace(/^["']|["']$/g, ''); }
    }
    return { meta, body: src.slice(m[0].length) };
  };

  M.convert = async (text, fileName, files, opts, progress) => {
    opts = opts || {}; progress = progress || (() => { });
    const report = { images: 0, warnings: [], missingImages: [] };
    const { meta, body } = M.frontMatter(text);
    const md = G.markdownit({
      html: true, linkify: true, typographer: false, xhtmlOut: true,
      highlight: (str, lang) => {
        try {
          if (lang && G.hljs.getLanguage(lang)) return `<pre class="hljs"><code class="language-${U.esc(lang)}">${G.hljs.highlight(str, { language: lang, ignoreIllegals: true }).value}</code></pre>`;
          return `<pre class="hljs"><code>${G.hljs.highlightAuto(str).value}</code></pre>`;
        } catch (e) { return ''; }
      }
    }).use(G.markdownitFootnote);
    // footnote back-links: use an arrow every bundled font has (the default ↩︎ needs an emoji font)
    md.renderer.rules.footnote_anchor = (tokens, idx, options, env, slf) => {
      let id = slf.rules.footnote_anchor_name(tokens, idx, options, env, slf);
      if (tokens[idx].meta.subId > 0) id += ':' + tokens[idx].meta.subId;
      return ` <a href="#fnref${id}" class="footnote-backref" role="doc-backlink">↑</a>`;
    };
    progress(0.2, 'Parsing Markdown');
    const html = md.render(body);
    const dom = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${html}</body></html>`, 'text/html');
    const bodyEl = dom.body;
    // ---- images: resolve against the selected files / dropped folder
    const resources = []; const used = new Map(); let n = 0;
    const baseDir = (fileName.includes('/') ? fileName.slice(0, fileName.lastIndexOf('/') + 1) : '');
    const findFile = src => {
      let p = decodeURIComponent(src.split('#')[0].split('?')[0]).replace(/^\.\//, '');
      const cands = [baseDir + p, p];
      // normalise ../
      const normPath = s => { const out = []; for (const seg of s.split('/')) { if (seg === '..') out.pop(); else if (seg && seg !== '.') out.push(seg); } return out.join('/'); };
      for (const c of cands) { const k = normPath(c); if (files.has(k)) return files.get(k); }
      const base = p.split('/').pop();
      for (const [k, f] of files) if (k.split('/').pop() === base) return f;
      return null;
    };
    for (const img of [...bodyEl.querySelectorAll('img')]) {
      const src = img.getAttribute('src') || '';
      if (/^data:image\/(png|jpe?g|gif|svg\+xml|webp);base64,/.test(src)) {
        const mt = src.slice(5, src.indexOf(';')); const ext = mt.split('/')[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg');
        const name = `Images/img${String(++n).padStart(3, '0')}.${ext}`;
        resources.push({ name, bytes: U.b64ToBytes(src.slice(src.indexOf(',') + 1)), mediaType: mt });
        img.setAttribute('src', '../' + name); report.images++; continue;
      }
      if (/^[a-z]+:/i.test(src)) {
        report.warnings.push(`Remote image not embedded (offline converter): ${src}`);
        const a = dom.createElement('a'); a.setAttribute('href', src); a.textContent = img.getAttribute('alt') || src; img.replaceWith(a); continue;
      }
      const f = findFile(src);
      if (!f) { report.missingImages.push(src); report.warnings.push(`Image not found among selected files: ${src}`); const sp = dom.createElement('span'); sp.className = 'missing-image'; sp.textContent = `[${img.getAttribute('alt') || src}]`; img.replaceWith(sp); continue; }
      let name = used.get(f);
      if (!name) {
        const ext = (f.name.split('.').pop() || '').toLowerCase();
        const mt = MIME[ext];
        if (!mt) { report.warnings.push(`Unsupported image type: ${f.name}`); img.remove(); continue; }
        name = `Images/img${String(++n).padStart(3, '0')}.${ext === 'jpeg' ? 'jpg' : ext}`;
        resources.push({ name, bytes: new Uint8Array(await U.readFile(f)), mediaType: mt });
        used.set(f, name); report.images++;
      }
      img.setAttribute('src', '../' + name);
      if (!img.hasAttribute('alt')) img.setAttribute('alt', '');
    }
    // single image paragraphs become figures (alt or title as caption)
    for (const p of [...bodyEl.querySelectorAll('p')]) {
      if (p.childNodes.length === 1 && p.firstElementChild && p.firstElementChild.tagName === 'IMG') {
        const img = p.firstElementChild; const fig = dom.createElement('figure');
        fig.appendChild(img);
        const t = img.getAttribute('title') || img.getAttribute('alt');
        if (t) { const fc = dom.createElement('figcaption'); fc.textContent = t; fig.appendChild(fc); }
        p.replaceWith(fig);
      }
    }
    // remove things not allowed / unsafe in EPUB XHTML
    for (const el of [...bodyEl.querySelectorAll('script,iframe,object,embed,form,input,button,style,link,meta')]) el.remove();
    for (const el of bodyEl.querySelectorAll('*')) for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name)) el.removeAttribute(a.name);
      else if (!/^[a-zA-Z_][\w.:-]*$/.test(a.name)) el.removeAttribute(a.name);
    }
    for (const el of bodyEl.querySelectorAll('[align]')) { const v = el.getAttribute('align'); el.removeAttribute('align'); el.setAttribute('style', (el.getAttribute('style') || '') + `;text-align:${v}`); }
    for (const el of bodyEl.querySelectorAll('table')) { el.removeAttribute('border'); el.removeAttribute('cellpadding'); el.removeAttribute('cellspacing'); }
    for (const hr of bodyEl.querySelectorAll('hr.footnotes-sep')) hr.remove();
    for (const s of bodyEl.querySelectorAll('section.footnotes')) { s.setAttribute('epub:type', 'footnotes'); s.setAttribute('role', 'doc-endnotes'); }
    for (const a of bodyEl.querySelectorAll('sup.footnote-ref a')) { a.setAttribute('epub:type', 'noteref'); a.setAttribute('role', 'doc-noteref'); }
    // ---- ids + headings
    let hid = 0;
    const seenIds = new Set();
    for (const el of bodyEl.querySelectorAll('[id]')) { let id = el.id.replace(/[^\w.-]/g, '-'); if (!/^[A-Za-z_]/.test(id)) id = 'x' + id; while (seenIds.has(id)) id += '-'; seenIds.add(id); if (id !== el.id) { for (const a of bodyEl.querySelectorAll(`a[href="#${CSS.escape(el.id)}"]`)) a.setAttribute('href', '#' + id); el.id = id; } }
    const heads = [...bodyEl.querySelectorAll('h1,h2,h3,h4,h5,h6')];
    for (const h of heads) if (!h.id) { let id = 'h' + (++hid); while (seenIds.has(id)) id = 'h' + (++hid); h.id = id; seenIds.add(id); }
    const level = h => +h.tagName[1];
    const lv = heads.map(level);
    let title = (opts.title || '').trim() || meta.title || '';
    const author = (opts.author || '').trim() || meta.author || meta.creator || '';
    const cnt = l => lv.filter(x => x === l).length;
    const minL = lv.length ? Math.min(...lv) : 0;
    if (!title) { const h1 = heads.find(h => level(h) === minL); title = h1 ? h1.textContent.trim() : fileName.replace(/\.(md|markdown|txt)$/i, '').split('/').pop(); }
    let split = opts.splitLevel === undefined ? 'auto' : opts.splitLevel;
    if (split === 'auto') split = !minL ? 0 : (cnt(minL) === 1 && cnt(minL + 1) >= 2 ? minL + 1 : minL);
    split = +split || 0;
    // ---- split into chapters at top-level children
    const chapters = []; const toc = [];
    let cur = null;
    const ser = new XMLSerializer();
    const flush = () => { };
    for (const node of [...bodyEl.childNodes]) {
      const isH = node.nodeType === 1 && /^H[1-6]$/.test(node.tagName);
      if (isH && split && level(node) <= split && cur && cur.nodes.length) cur = null;
      if (!cur) { cur = { title: isH ? node.textContent.trim() : title, nodes: [] }; chapters.push(cur); }
      cur.nodes.push(node);
    }
    if (!chapters.length) chapters.push({ title, nodes: [] });
    chapters.forEach((c, ci) => {
      for (const nd of c.nodes) {
        if (nd.nodeType === 1) {
          const hs = /^H[1-6]$/.test(nd.tagName) ? [nd] : [...nd.querySelectorAll('h1,h2,h3,h4,h5,h6')];
          for (const h of hs) toc.push({ title: h.textContent.trim(), level: level(h), chapter: ci, anchor: h.id });
        }
      }
      c.body = c.nodes.map(nd => nd.nodeType === 3 ? U.esc(nd.textContent) : nd.nodeType === 1 ? ser.serializeToString(nd) : '').join('')
        .replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, '');
      c.hasSvg = /<svg[\s>]/.test(c.body);
    });
    const allText = bodyEl.textContent;
    const lang = opts.lang && opts.lang !== 'auto' ? opts.lang : (meta.lang || meta.language || (U.cjkRatio(allText) > 0.25 ? 'zh' : 'en'));
    let cover = null;
    if (meta.cover) { const f = findFile(meta.cover); if (f) { const ext = f.name.split('.').pop().toLowerCase(); if (MIME[ext] && ext !== 'svg') cover = { bytes: new Uint8Array(await U.readFile(f)), mediaType: MIME[ext], ext: ext === 'jpeg' ? 'jpg' : ext }; } }
    return {
      meta: { title, author, lang, description: meta.description || meta.subtitle || '', date: meta.date || '', publisher: meta.publisher || '', source: fileName },
      chapters: chapters.map(c => ({ title: c.title, body: c.body, hasSvg: c.hasSvg })), toc, resources, cover,
      hints: { serif: true, headingSerif: false, cjk: lang.startsWith('zh') }, report, kind: 'md',
    };
  };
})(window);
