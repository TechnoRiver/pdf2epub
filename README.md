# PDF to EPub Converter

An offline, browser-based converter that turns **PDF** and **Markdown** files into EPUB 3 books. Open `index.html` (including over `file://`) — nothing is uploaded, and there are no network requests.

Produced using Grok Bot through multiple iterations of testing and debugging.

![The converter after a successful PDF conversion, showing the queue, result stats, settings, and a chapter preview.](docs/screenshot.png)

## Features

- **PDF to EPUB 3** for text-based PDFs (no OCR). Reading order is reconstructed across columns; headings, paragraphs, lists, bold/italic, and CJK line joining are preserved. Running headers, footers and page numbers can be removed. The table of contents comes from the PDF outline or from detected headings, and a page list maps to the printed page numbers.
- **Markdown to EPUB 3**, including GFM tables, fenced code with syntax highlighting, footnotes, and YAML front matter (`title`, `author`, `lang`, `date`, `description`, `publisher`). Drop a folder or add image files alongside the `.md` so referenced pictures are bundled.
- **Vector graphics** become SVG (text labels kept). Figures that cannot be expressed in SVG are rasterised at 3×, with 4× or 6× available.
- **Image fidelity.** Images are extracted at native resolution. Original JPEG bytes are kept when they decode to the same pixels; PNG is used for alpha or lossless content.
- **Mathematics.** Inline maths stays as text (sub/superscripts, negated relations, glyphs recovered from font names). Display equations, including numbered ones, become compact greyscale PNG images, with the equation text as alt text.
- **Font subsetting** with HarfBuzz `hb-subset` (WebAssembly). Each book embeds only the characters it uses.
- **Bundled fonts** (SIL Open Font License 1.1):
  - Latin: Literata (serif), Inter (sans), JetBrains Mono (code)
  - Chinese: Noto Serif SC, Noto Sans SC, LXGW WenKai
  - Maths symbols: STIX Two Math (used as a fallback when the text fonts lack a character)
- **EPUB 3 output** with `nav.xhtml` and `toc.ncx` for older readers. Built-in checks with [epubcheck](https://github.com/w3c/epubcheck) on the test suite reported 0 fatal errors, 0 errors and 0 warnings.
- **Works offline via `file://`.** All libraries and fonts ship inside the folder. Several files can be converted at once; “Download all” makes one zip of the EPUBs.
- A page, image or figure that fails to convert is rasterised or skipped, with a warning in the UI, instead of failing the whole book.

The Chinese fonts are trimmed to GB2312 plus Big5 level-1 (about 8,800 hanzi, simplified and traditional) plus punctuation, to keep the app small. Use “Add your own font” if a book needs rarer characters.

## Usage

1. Open `index.html` in Chrome, Edge, Firefox or Safari (double-click; `file://` works).
2. Drop PDF or Markdown files, or use **Choose files** / **Choose folder**.
3. Adjust title, author, language, fonts, figure mode and chapter splitting if you want to. Defaults are usually enough.
4. Click **Convert to EPUB**, then download the book (or **Download all** for a batch).

Settings apply when one book is converted; a batch uses each file’s own metadata.

## Quality and testing

Quality is checked with a reverse-engineering (REA) harness that drives the real app headless in Chromium over `file://`, then unpacks each EPUB and compares it with its source:

- **Text fidelity** — character recall / precision and ordered similarity against PyMuPDF text (or the Markdown source), after Unicode NFKC normalisation and with running heads removed.
- **Images** — counts against `pdfimages`, PyMuPDF and `mutool`; native size; JPEG byte identity.
- **Figures** — SSIM (structural similarity) of each SVG or raster figure rendered in Chromium versus the same region of the PDF rendered by MuPDF, at 3×.
- **Fonts** — every non-space character used in the book is covered by an embedded face.
- **epubcheck** — EPUB 3 validity (fatal / error / warning).

Results on the built-in sample set (five PDFs and two Markdown files), converted through the packaged app:

| Sample | Ordered text similarity | Char recall / precision | Figure SSIM | epubcheck (fatal/err/warn) |
| --- | ---: | ---: | ---: | ---: |
| English multi-column PDF | 99.95% | 99.97% / 99.98% | — | 0/0/0 |
| Chinese text PDF | 100% | 100% / 100% | — | 0/0/0 |
| Vector charts PDF | 99.85% | 100% / 99.85% | 0.933–0.973 | 0/0/0 |
| Photographs PDF | 99.89% | 100% / 99.89% | — | 0/0/0 |
| Matplotlib-native PDF | 100% | (all body text is in the figure) | 0.96 | 0/0/0 |
| English Markdown | 100% | 100% / 100% | — | 0/0/0 |
| Chinese Markdown | 100% | 100% / 100% | — | 0/0/0 |

On two full-length mathematics textbooks converted the same way (258 and 246 pages):

| Book | Body-zone recall / precision | Ordered similarity | Images | Figures (SSIM mean / min) | Display equations (sampled SSIM) | Font coverage | epubcheck | EPUB size |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| *Geometric Algebra for Computer Graphics* | 98.9% / 99.5% | 0.955 | 123/123 native; 108 JPEG-identical | 17 SVG, 0.966 / 0.919 | 1,291 (0.948) | 100% | 0/0/0 | 5.4 MB |
| *Commutative Algebra* | 98.0% / 99.5% | 0.956 | 1/1 | 12 SVG + 3 raster, 0.927 / 0.783 | 722 (0.896) | 100% | 0/0/0 | 2.8 MB |

“Body-zone” excludes running headers and footers. Console and network logs for these runs were empty: no errors, no requests.

## Known limitations

- The converter assumes a **text-based PDF**. Scanned pages are not OCRed, so there will be little or no text in the EPUB.
- **Display equations are images**, so they are not selectable or searchable except through their alt text. A few crops or splits can still occur on dense pages.
- **Complex diagrams** (for example commutative diagrams or exact-sequence arrows drawn with specialised fonts) may be rasterised or fall back to nearby text, which is lower fidelity than the original.
- The bundled **Chinese fonts do not cover every hanzi**. On the Chinese sample PDF, two rare characters (偸, 弶) were missing from the trimmed set and would use the reader’s fallback font.
- The PDF’s own embedded fonts are usually partial subsets with remapped glyphs, so they are not reused; text is re-typeset in the bundled families (or a font you add).
- Conversion is done entirely in the browser and can take a few tens of seconds for a 250-page book with many figures or equations.

## Libraries and licences

All of the following are shipped under `licenses/`.

| Component | Licence | Notes |
| --- | --- | --- |
| [pdf.js](https://github.com/mozilla/pdf.js) 3.11.174 | Apache-2.0 | Two local patches: the worker exposes `/ActualText` in `getTextContent`, and replaces `U+FFFD` ToUnicode entries with the glyph-name mapping; the main library clamps degenerate mesh-shading sizes to 1 px. Standard fonts include Foxit and Liberation licences. |
| Adobe Glyph List (via pdf.js) | BSD-3-Clause | Used to recover unmapped glyphs from font glyph names. |
| [markdown-it](https://github.com/markdown-it/markdown-it) and [markdown-it-footnote](https://github.com/markdown-it/markdown-it-footnote) | MIT | Markdown parsing. |
| [highlight.js](https://github.com/highlightjs/highlight.js) | BSD-3-Clause | Fenced-code highlighting. |
| [JSZip](https://github.com/Stuk/jszip) | MIT | EPUB (ZIP) packaging. |
| [harfbuzzjs](https://github.com/harfbuzz/harfbuzzjs) `hb-subset` | MIT | Font subsetting in WebAssembly. |
| Literata, Inter, JetBrains Mono, Noto Serif SC, Noto Sans SC, LXGW WenKai, STIX Two Math | SIL Open Font License 1.1 | See the matching `licenses/OFL-*.txt` files. |

This converter itself is free to use in the browser; it does not require a server or an account.

## Project structure

```
pdf2epub/
  index.html          App page (classic scripts; works over file://)
  README.md           This file
  README.txt          Short in-folder instructions
  css/app.css
  docs/screenshot.png App screenshot used above and as the Open Graph image
  fonts/              Bundled fonts, encoded for the page
  licenses/           Third-party and font licences
  js/
    app.js            UI
    core/             PDF extraction, layout, Markdown, EPUB build, fonts
    lib/              pdf.js, markdown-it, JSZip, highlight.js, hb-subset, glyph list
```

Open `index.html` to run the app. There is no build step and no `npm install`.
