/* pdf2epub - UI controller. Also exposes P2E.convertFile() for headless testing. */
(function (G) {
  'use strict';
  const P2E = G.P2E; const U = P2E.util; const F = P2E.fonts;
  const $ = id => document.getElementById(id);
  const state = { files: new Map(), jobs: [], results: [], coverFile: null };
  const BOOK_RE = /\.(pdf|md|markdown|mdown|txt)$/i;

  // ---------- core API
  P2E.convertFile = async (file, files, opts, progress) => {
    progress = progress || (() => { });
    const t0 = performance.now();
    let book;
    if (/\.pdf$/i.test(file.name)) book = await P2E.pdfConvert.convert(new Uint8Array(await U.readFile(file)), file.name, opts, progress);
    else book = await P2E.mdConvert.convert(await U.readFile(file, 'text'), file.relPath || file.name, files || new Map(), opts, progress);
    if (opts.coverMode === 'auto' && book.kind === 'md' && !book.cover) opts = Object.assign({}, opts, { coverMode: 'generated' });
    const blob = await P2E.epub.build(book, opts, progress);
    book.report.ms = Math.round(performance.now() - t0);
    progress(1, 'Done');
    return { book, blob, name: U.slug(book.meta.title).slice(0, 60) + '.epub' };
  };

  // ---------- options
  function fillFontSelects() {
    const fam = F.families;
    const opts = (filter, extra) => [['auto', 'Auto'], ...extra, ...Object.entries(fam).filter(([k, f]) => !f.fallback && filter(f)).map(([k, f]) => [k, f.label]), ['none', "Reader's default (don't embed)"]];
    const set = (id, list, val) => { const s = $(id); const v = s.value || val; s.innerHTML = list.map(([k, l]) => `<option value="${k}">${U.esc(l)}</option>`).join(''); s.value = list.some(x => x[0] === v) ? v : 'auto'; };
    set('optBody', opts(f => f.kind !== 'mono', []), 'auto');
    set('optHeading', opts(f => f.kind !== 'mono', []), 'auto');
    set('optCjk', opts(f => f.script === 'cjk', []), 'auto');
    set('optCjkHeading', opts(f => f.script === 'cjk', []), 'auto');
    set('optMono', opts(f => f.kind === 'mono' || f.custom, []), 'auto');
  }
  function readOpts(single) {
    return {
      title: single ? $('optTitle').value : '', author: single ? $('optAuthor').value : '', lang: $('optLang').value,
      fonts: { body: $('optBody').value, heading: $('optHeading').value, cjk: $('optCjk').value, cjkHeading: $('optCjkHeading').value, mono: $('optMono').value, embed: $('optEmbed').checked, subset: $('optSubset').checked },
      imageMode: $('optImageMode').value, rasterScale: +$('optScale').value, jpegQuality: +$('optJpegQ').value, passJpeg: $('optPassJpeg').checked,
      splitLevel: $('optSplit').value, removeHeaders: $('optHeaders').checked, paraStyle: $('optPara').value,
      coverMode: $('optCover').value === 'custom' ? 'auto' : $('optCover').value, coverFile: $('optCover').value === 'custom' ? state.coverFile : null,
    };
  }

  // ---------- file intake
  function addFiles(list) {
    for (const f of list) {
      const rel = (f.webkitRelativePath || f.relPath || f.name).replace(/^\/+/, '');
      f.relPath = rel;
      state.files.set(rel, f);
    }
    refreshQueue();
  }
  async function readEntry(entry, path, out) {
    if (entry.isFile) { const f = await new Promise((res, rej) => entry.file(res, rej)); f.relPath = path + f.name; out.push(f); }
    else if (entry.isDirectory) {
      const rd = entry.createReader();
      let batch; do { batch = await new Promise((res, rej) => rd.readEntries(res, rej)); for (const e of batch) await readEntry(e, path + entry.name + '/', out); } while (batch.length);
    }
  }
  function refreshQueue() {
    state.jobs = [...state.files.values()].filter(f => BOOK_RE.test(f.name));
    const q = $('queue');
    if (!state.jobs.length) q.innerHTML = '<li class="empty">No PDF or Markdown files yet.</li>';
    else q.innerHTML = state.jobs.map((f, i) => `<li data-i="${i}"><span class="kind ${/\.pdf$/i.test(f.name) ? '' : 'md'}">${/\.pdf$/i.test(f.name) ? 'PDF' : 'MD'}</span><span class="name" title="${U.esc(f.relPath)}">${U.esc(f.relPath)}</span><span class="st" id="st${i}">${(f.size / 1024).toFixed(0)} KB</span></li>`).join('');
    const assets = [...state.files.values()].filter(f => !BOOK_RE.test(f.name)).length;
    $('assets').textContent = assets ? `${assets} supporting file(s) (images) available for Markdown.` : '';
    $('btnConvert').disabled = !state.jobs.length;
  }
  function setProgress(p, msg) { $('bar').style.width = Math.round(p * 100) + '%'; if (msg) $('status').textContent = msg; }

  // ---------- convert
  async function convertAll() {
    $('btnConvert').disabled = true; $('btnAll').disabled = true;
    state.results = [];
    const jobs = state.jobs.slice(); const n = jobs.length;
    for (let i = 0; i < n; i++) {
      const f = jobs[i]; const st = $('st' + i); st.className = 'st'; st.textContent = 'converting…';
      try {
        const r = await P2E.convertFile(f, state.files, readOpts(n === 1), (p, m) => setProgress((i + p) / n, `[${i + 1}/${n}] ${f.name}: ${m}`));
        r.url = URL.createObjectURL(r.blob);
        await attachFontBlobs(r);
        state.results.push(r);
        st.className = 'st ok'; st.innerHTML = `${(r.blob.size / 1024).toFixed(0)} KB · <a class="dl" href="${r.url}" download="${U.esc(r.name)}">Download</a>`;
      } catch (e) {
        console.warn(e); st.className = 'st err'; st.textContent = 'failed: ' + (e.message || e);
        state.results.push({ error: String(e.message || e), file: f.name });
      }
    }
    setProgress(1, `Finished ${state.results.filter(r => r.blob).length} of ${n} book(s).`);
    $('btnConvert').disabled = false; $('btnAll').disabled = !state.results.some(r => r.blob);
    const ok = state.results.filter(r => r.blob);
    const sel = $('previewBook');
    sel.innerHTML = ok.map((r, i) => `<option value="${i}">${U.esc(r.book.meta.title)}</option>`).join(''); sel.hidden = ok.length < 2;
    if (ok.length) showResult(ok[0]);
    G.P2E_LAST = state.results; // for automation
  }

  // ---------- result + preview
  function showResult(r) {
    const b = r.book, rep = b.report;
    $('statsCard').hidden = false;
    const kb = rep.fonts ? rep.fonts.reduce((s, f) => s + f.kb, 0) : 0;
    const rows = [['Title', U.esc(b.meta.title)], ['Language', b.meta.lang], ['Chapters', b.chapters.length], ['TOC entries', b.toc.length],
      b.kind === 'pdf' ? ['Pages', rep.pages] : ['Source', 'Markdown'], ['Images', rep.images + (rep.jpegPassthrough ? ` (${rep.jpegPassthrough} original JPEG)` : '')],
      ['Vector → SVG', rep.svgFigures || 0], ['Raster figures', rep.rasterFigures || 0], ...(rep.equations ? [['Display equations', `${rep.equations} (as images)`]] : []), ['Fonts embedded', `${(rep.fonts || []).length} (${kb} KB)`], ['EPUB size', `${(r.blob.size / 1024).toFixed(0)} KB`], ['Time', `${(rep.ms / 1000).toFixed(1)} s`]];
    $('stats').innerHTML = rows.map(([k, v]) => `<div><span>${k}</span><br>${v}</div>`).join('');
    $('warnings').innerHTML = (rep.warnings || []).slice(0, 30).map(w => `<li>${U.esc(w)}</li>`).join('');
    // TOC
    const toc = b.toc.length ? b.toc : b.chapters.map((c, i) => ({ title: c.title, level: 1, chapter: i }));
    const minL = Math.min(...toc.map(t => t.level));
    $('tocPane').innerHTML = '<ol>' + toc.map((t, i) => `<li style="padding-left:${(t.level - minL) * 12}px"><a data-ch="${t.chapter}" data-anchor="${t.anchor || ''}">${U.esc(t.title)}</a></li>`).join('') + '</ol>';
    for (const a of $('tocPane').querySelectorAll('a')) a.onclick = () => { $('tocPane').querySelectorAll('a').forEach(x => x.classList.remove('active')); a.classList.add('active'); preview(r, +a.dataset.ch, a.dataset.anchor); };
    preview(r, 0);
  }
  const blobUrls = [];
  function preview(r, ci, anchor) {
    const b = r.book; const ch = b.chapters[ci]; if (!ch) return;
    while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop());
    const urlFor = new Map();
    for (const res of b.resources) { const u = URL.createObjectURL(new Blob([res.bytes], { type: res.mediaType })); blobUrls.push(u); urlFor.set('../' + res.name, u); }
    let css = b.css || '';
    for (const f of b.faces || []) { /* fonts are re-read from the zip-less model: rebuild blobs */ }
    const fontUrls = (r.fontBlobs || []);
    css = css.replace(/url\("\.\.\/(Fonts\/[^"]+)"\)/g, (m, p) => { const fb = fontUrls.find(x => x.path === p); return fb ? `url("${fb.url}")` : 'local("none")'; });
    let body = (ch.xhtml || '').replace(/^[\s\S]*?<body>/, '').replace(/<\/body>[\s\S]*$/, '');
    body = body.replace(/src="(\.\.\/Images\/[^"]+)"/g, (m, p) => urlFor.has(p) ? `src="${urlFor.get(p)}"` : m);
    const html = `<!DOCTYPE html><html lang="${U.esc(b.meta.lang)}"><head><meta charset="utf-8"><style>${css}</style><style>body{max-width:42em;margin:1.5em auto;padding:0 1.2em;}</style></head><body>${body}</body></html>`;
    const fr = $('frame'); fr.srcdoc = html;
    if (anchor) fr.onload = () => { try { const el = fr.contentDocument.getElementById(anchor); if (el) el.scrollIntoView(); } catch (e) { } };
  }
  async function attachFontBlobs(r) {
    // fonts live inside the EPUB zip; extract them for the live preview
    try {
      const z = await G.JSZip.loadAsync(r.blob);
      r.fontBlobs = [];
      for (const f of r.book.faces || []) { const e = z.file('OEBPS/' + f.path); if (!e) continue; const u = URL.createObjectURL(new Blob([await e.async('uint8array')], { type: 'font/ttf' })); r.fontBlobs.push({ path: f.path, url: u }); }
    } catch (e) { }
  }

  async function downloadAll() {
    const ok = state.results.filter(r => r.blob); if (!ok.length) return;
    if (ok.length === 1) { const a = document.createElement('a'); a.href = ok[0].url; a.download = ok[0].name; a.click(); return; }
    const z = new G.JSZip(); const used = new Set();
    for (const r of ok) { let n = r.name; while (used.has(n)) n = n.replace(/\.epub$/, '-1.epub'); used.add(n); z.file(n, r.blob); }
    const blob = await z.generateAsync({ type: 'blob', compression: 'STORE' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'epubs.zip'; a.click();
  }

  function licences() {
    const fam = F.families;
    const rows = Object.values(fam).filter(f => !f.custom).map(f => `<tr><td>${U.esc(f.label)}</td><td>SIL OFL 1.1</td><td>licenses/${f.license}</td></tr>`).join('');
    $('licBody').innerHTML = `<table><tr><th>Font</th><th>Licence</th><th>File</th></tr>${rows}</table>
    <table><tr><th>Library</th><th>Licence</th></tr><tr><td>pdf.js 3.11.174</td><td>Apache-2.0</td></tr><tr><td>markdown-it 13 + markdown-it-footnote</td><td>MIT</td></tr><tr><td>highlight.js 11</td><td>BSD-3-Clause</td></tr><tr><td>JSZip 3.10</td><td>MIT (or GPLv3)</td></tr><tr><td>harfbuzzjs (HarfBuzz hb-subset WASM)</td><td>MIT / Old MIT</td></tr></table>
    <p class="hint">This converter is MIT licensed. Fonts and libraries above keep their own licences. Chinese fonts are pre-trimmed to GB2312 + Big5 level-1 (≈9,500 hanzi) to keep the app small; add a full font with "Add your own font" for rare characters.</p>`;
    $('licDlg').showModal();
  }

  // ---------- wire up
  document.addEventListener('DOMContentLoaded', () => {
    fillFontSelects();
    const drop = $('drop');
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', async e => {
      const items = [...(e.dataTransfer.items || [])]; const out = [];
      const entries = items.map(it => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
      if (entries.length) { for (const en of entries) await readEntry(en, '', out); addFiles(out); }
      else addFiles([...e.dataTransfer.files]);
    });
    document.addEventListener('dragover', e => e.preventDefault()); document.addEventListener('drop', e => e.preventDefault());
    $('fileInput').addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
    $('dirInput').addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
    $('btnClear').onclick = () => { state.files.clear(); refreshQueue(); };
    $('btnConvert').onclick = convertAll;
    $('btnAll').onclick = downloadAll;
    $('previewBook').onchange = e => showResult(state.results.filter(r => r.blob)[+e.target.value]);
    $('optCover').onchange = e => { $('coverPick').hidden = e.target.value !== 'custom'; };
    $('coverInput').onchange = e => { state.coverFile = e.target.files[0] || null; $('coverName').textContent = state.coverFile ? state.coverFile.name : ''; };
    $('fontInput').onchange = async e => { const f = e.target.files[0]; if (!f) return; const id = F.addCustom(f.name, new Uint8Array(await U.readFile(f))); fillFontSelects(); $('status').textContent = `Added font ${f.name} (${F.families[id].script === 'cjk' ? 'CJK' : 'Latin'}). Pick it in the font menus.`; };
    $('btnLicenses').onclick = licences;
    $('status').textContent = 'Ready. Everything runs offline in this page.';
  });
})(window);
