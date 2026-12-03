/* pdf2epub - bundled font registry, lazy loader, cmap reader and hb-subset wrapper */
(function (G) {
  'use strict';
  const P2E = G.P2E; const U = P2E.util;
  const F = P2E.fonts = {};
  F.families = {
    literata: { label: 'Literata (serif)', css: 'Literata', kind: 'serif', script: 'latin', license: 'OFL-literata.txt',
      files: { regular: 'Literata-Regular', bold: 'Literata-Bold', italic: 'Literata-Italic', bolditalic: 'Literata-BoldItalic' } },
    inter: { label: 'Inter (sans)', css: 'Inter', kind: 'sans', script: 'latin', license: 'OFL-inter.txt',
      files: { regular: 'Inter-Regular', bold: 'Inter-Bold', italic: 'Inter-Italic', bolditalic: 'Inter-BoldItalic' } },
    jetbrains: { label: 'JetBrains Mono (code)', css: 'JetBrains Mono', kind: 'mono', script: 'latin', license: 'OFL-jetbrainsmono.txt',
      files: { regular: 'JetBrainsMono-Regular' } },
    notoserifsc: { label: 'Noto Serif SC 思源宋体', css: 'Noto Serif SC', kind: 'serif', script: 'cjk', license: 'OFL-notoserifsc.txt',
      files: { regular: 'NotoSerifSC-Regular', bold: 'NotoSerifSC-Bold' } },
    notosanssc: { label: 'Noto Sans SC 思源黑体', css: 'Noto Sans SC', kind: 'sans', script: 'cjk', license: 'OFL-notosanssc.txt',
      files: { regular: 'NotoSansSC-Regular', bold: 'NotoSansSC-Bold' } },
    wenkai: { label: 'LXGW WenKai 霞鹜文楷', css: 'LXGW WenKai', kind: 'kai', script: 'cjk', license: 'OFL-lxgw.txt',
      files: { regular: 'LXGWWenKai-Regular' } },
    // fallback for mathematical symbols, arrows and operators missing from the text fonts (not user-selectable)
    stixmath: { label: 'STIX Two Math (symbols)', css: 'STIX Two Math', kind: 'serif', script: 'symbol', license: 'OFL-stixtwo.txt', fallback: true,
      files: { regular: 'STIXTwoMath-Regular' } },
  };
  F.data = {};        // key -> Uint8Array
  F.cmaps = {};       // key -> Set of code points
  const pending = {};
  P2E.fontLoaded = (key, b64) => { F.data[key] = U.b64ToBytes(b64); if (pending[key]) { pending[key].res(); delete pending[key]; } };
  F.baseUrl = 'fonts/';
  F.load = key => {
    if (F.data[key]) return Promise.resolve(F.data[key]);
    if (!pending[key]) {
      let res, rej; const p = new Promise((a, b) => { res = a; rej = b; });
      pending[key] = { res, rej, p };
      U.loadScript(F.baseUrl + key + '.js').catch(e => { delete pending[key]; rej(e); });
    }
    return pending[key].p.then(() => F.data[key]);
  };
  F.addCustom = (name, bytes) => {
    const id = 'custom-' + U.slug(name);
    const key = id + '-regular';
    F.data[key] = bytes;
    const cps = F.readCmap(bytes);
    let cjk = 0; for (const c of cps) if (c >= 0x4E00 && c <= 0x9FFF) cjk++;
    F.families[id] = { label: name + ' (your font)', css: name.replace(/\.(ttf|otf)$/i, ''), kind: 'custom', script: cjk > 1000 ? 'cjk' : 'latin', license: null, files: { regular: key }, custom: true };
    return id;
  };

  // ---- minimal sfnt cmap reader (formats 4 and 12) for coverage checks
  F.readCmap = bytes => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const set = new Set();
    try {
      const n = dv.getUint16(4); let cmapOff = 0;
      for (let i = 0; i < n; i++) { const r = 12 + i * 16; if (String.fromCharCode(dv.getUint8(r), dv.getUint8(r + 1), dv.getUint8(r + 2), dv.getUint8(r + 3)) === 'cmap') cmapOff = dv.getUint32(r + 8); }
      if (!cmapOff) return set;
      const nt = dv.getUint16(cmapOff + 2); let best = -1, bestFmt = 0;
      for (let i = 0; i < nt; i++) {
        const p = dv.getUint16(cmapOff + 4 + i * 8), e = dv.getUint16(cmapOff + 6 + i * 8), off = dv.getUint32(cmapOff + 8 + i * 8);
        const fmt = dv.getUint16(cmapOff + off);
        if ((p === 3 || p === 0) && (fmt === 12 || (fmt === 4 && bestFmt !== 12))) { best = cmapOff + off; bestFmt = fmt; }
      }
      if (best < 0) return set;
      if (bestFmt === 4) {
        const segX2 = dv.getUint16(best + 6), ends = best + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ro = deltas + segX2;
        for (let s = 0; s < segX2 / 2; s++) {
          const end = dv.getUint16(ends + s * 2), start = dv.getUint16(starts + s * 2), delta = dv.getInt16(deltas + s * 2), rangeOff = dv.getUint16(ro + s * 2);
          for (let c = start; c <= end && c !== 0xFFFF; c++) {
            let g;
            if (rangeOff === 0) g = (c + delta) & 0xFFFF; else { const ga = ro + s * 2 + rangeOff + (c - start) * 2; g = dv.getUint16(ga); if (g) g = (g + delta) & 0xFFFF; }
            if (g) set.add(c);
          }
        }
      } else {
        const ng = dv.getUint32(best + 12);
        for (let i = 0; i < ng; i++) { const r = best + 16 + i * 12; const s = dv.getUint32(r), e = dv.getUint32(r + 4), g = dv.getUint32(r + 8); for (let c = s; c <= e; c++) if (g + (c - s)) set.add(c); }
      }
    } catch (e) { console.warn('cmap read failed', e); }
    return set;
  };
  F.coverage = key => F.cmaps[key] || (F.cmaps[key] = F.readCmap(F.data[key]));

  // ---- hb-subset (HarfBuzz compiled to WASM, from harfbuzzjs)
  let hb = null;
  F.initSubsetter = async () => {
    if (hb) return hb;
    const bytes = U.b64ToBytes(G.P2E_ASSETS.hbSubsetWasm);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    hb = instance.exports; return hb;
  };
  F.subset = async (fontBytes, codepoints) => {
    const ex = await F.initSubsetter();
    const ptr = ex.malloc(fontBytes.byteLength);
    new Uint8Array(ex.memory.buffer).set(fontBytes, ptr);
    const blob = ex.hb_blob_create(ptr, fontBytes.byteLength, 2 /* writable */, 0, 0);
    const face = ex.hb_face_create(blob, 0);
    ex.hb_blob_destroy(blob);
    const input = ex.hb_subset_input_create_or_fail();
    const uset = ex.hb_subset_input_unicode_set(input);
    for (const cp of codepoints) ex.hb_set_add(uset, cp);
    // keep all OpenType layout features (kerning, ligatures, CJK vertical forms...)
    const feat = ex.hb_subset_input_set(input, 6 /* HB_SUBSET_SETS_LAYOUT_FEATURE_TAG */);
    ex.hb_set_clear(feat); ex.hb_set_invert(feat);
    const sub = ex.hb_subset_or_fail(face, input);
    ex.hb_subset_input_destroy(input);
    if (!sub) { ex.hb_face_destroy(face); ex.free(ptr); throw new Error('hb-subset failed'); }
    const rb = ex.hb_face_reference_blob(sub);
    const off = ex.hb_blob_get_data(rb, 0), len = ex.hb_blob_get_length(rb);
    const out = new Uint8Array(ex.memory.buffer).slice(off, off + len);
    ex.hb_blob_destroy(rb); ex.hb_face_destroy(sub); ex.hb_face_destroy(face); ex.free(ptr);
    return out;
  };
})(window);
