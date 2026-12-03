PDF & Markdown -> EPUB 3 converter (offline, single page)
==========================================================

Open index.html in Chrome, Edge, Firefox or Safari (double-click; file:// works).
Produced using Grok Bot through multiple iterations of testing and debugging.
Nothing is uploaded: there are no network requests. All libraries and fonts are inside this folder.

Input
  * PDF (text-based; no OCR): reading order across columns, headings, paragraphs, lists,
    bold/italic, CJK line joining, headers/footers/page numbers removed, TOC from the PDF
    outline or detected headings. Images are extracted at native resolution (original JPEG
    bytes are kept when possible, PNG for alpha/lossless). Vector figures become SVG (text
    labels kept); figures that cannot be expressed in SVG are rasterised at 3x (4x or 6x selectable).
  * Mathematics (TeX, MathTime and similar fonts): inline maths stays as text with real
    sub/superscripts, negated relations (≠ ∉ ⊄) and glyphs recovered from font glyph names
    (TeX/AMS/MathTime names included). Display equations, including numbered ones, are
    turned into compact greyscale PNG images at 3x or more, with the equation's text as alt text.
    Symbols the text fonts lack come from a per-book subset of STIX Two Math.
  * Robustness: a page, image or figure that fails to convert is rasterised or skipped with
    a warning shown under the file, instead of failing the whole book. Text hidden by clip
    paths (e.g. InDesign "placed PDF" pages) is ignored.
  * Markdown (.md): GFM tables, fenced code with highlighting, footnotes, YAML front matter
    (title, author, lang, date, description, publisher). Add the images with the .md file,
    or use "Choose folder" / drop a folder.

Output: EPUB 3 (with nav.xhtml and toc.ncx for older readers, and a page list that maps to the
printed page numbers of the PDF), embedded fonts subset to the characters used in each book
(HarfBuzz hb-subset, WebAssembly).

Several files can be converted at once ("Download all" makes one zip of the EPUBs).

This converter is released under the MIT License (see LICENSE). Bundled fonts and
libraries keep their own licences.

Fonts bundled (SIL Open Font License 1.1, see licenses/):
  Literata, Inter, JetBrains Mono, Noto Serif SC, Noto Sans SC, LXGW WenKai, STIX Two Math (symbol fallback).
  The Chinese fonts are trimmed to GB2312 + Big5 level-1 (about 8,800 hanzi, simplified and traditional) plus punctuation to keep the app
  small; add a full font with "Add your own font" if a book uses rarer characters.

Libraries (see licenses/): pdf.js 3.11.174 (Apache-2.0; local patches: the worker exposes /ActualText
and replaces U+FFFD ToUnicode entries with the glyph-name mapping; the main library clamps degenerate
mesh-shading sizes to 1 px, which fixes "createImageData ... source height is zero"),
Adobe Glyph List (BSD-3-Clause, via pdf.js) for glyph-name recovery,
markdown-it + markdown-it-footnote (MIT), highlight.js (BSD-3-Clause), JSZip (MIT),
harfbuzzjs hb-subset (MIT).
