# Third-Party Notices

PheonixSign includes bundled third-party assets that remain under their own
licenses. The project license applies to PheonixSign's code, but it does not
replace the licenses for redistributed third-party files.

## Bundled third-party assets

### 1. Great Vibes font

- **Bundled path:** `src/assets/fonts/GreatVibes-Regular.ttf`
- **Used by:** `src/lib/services/pdf-fonts.ts` (typed signatures)
- **License:** SIL Open Font License 1.1
- **Full license text:** `src/assets/fonts/LICENSE-GreatVibes-OFL.txt`

### 2. Noto Sans fonts

- **Bundled paths:** `src/assets/fonts/NotoSans-Regular.ttf`, `src/assets/fonts/NotoSans-Bold.ttf`
- **Source project:** https://github.com/notofonts/latin-greek-cyrillic (version 2.015, unhinted)
- **Used by:** `src/lib/services/pdf-fonts.ts` (text on signed PDFs and audit certificates)
- **License:** SIL Open Font License 1.1
- **Full license text:** `src/assets/fonts/LICENSE-NotoSans-OFL.txt`

### 3. Noto Sans CJK JP font (modified)

- **Bundled path:** `src/assets/fonts/NotoSansCJKjp-Regular.ttf`
- **Source project:** https://github.com/notofonts/noto-cjk (`Sans/Variable/TTF/NotoSansCJKjp-VF.ttf`)
- **Used by:** `src/lib/services/pdf-fonts.ts` (Chinese, Japanese and Korean text)
- **License:** SIL Open Font License 1.1
- **Full license text:** `src/assets/fonts/LICENSE-NotoSansCJK-OFL.txt`
- **Notes:** This is a modified version: fixed at weight 400, with only the default glyph of each character kept. The license file records how it was made.

### 4. Mozilla PDF.js legacy worker asset

- **Bundled path:** `public/pdfjs/5.5.207/legacy/build/pdf.worker.min.mjs`
- **Source project:** Mozilla PDF.js
- **License:** Apache License 2.0
- **Full license text:** `LICENSES/Apache-2.0.txt`

### 5. PDF.js standard fonts - PDFium-derived Foxit font files

- **Bundled path:** `public/pdfjs/5.5.207/standard_fonts/Foxit*.pfb`
- **Source project:** Mozilla PDF.js standard font assets
- **License text already bundled at:** `public/pdfjs/5.5.207/standard_fonts/LICENSE_FOXIT`
- **Notes:** The bundled notice identifies these files under the PDFium Authors copyright and license terms distributed with PDF.js.

### 6. PDF.js standard fonts - Liberation Sans

- **Bundled path:** `public/pdfjs/5.5.207/standard_fonts/LiberationSans-*.ttf`
- **Source project:** Mozilla PDF.js standard font assets
- **License:** SIL Open Font License 1.1
- **License text already bundled at:** `public/pdfjs/5.5.207/standard_fonts/LICENSE_LIBERATION`

### 7. Word to PDF conversion (not stored in this repository)

Turning Word documents into PDFs (`src/lib/services/docx-to-pdf.ts`) uses these packages from npm. They are installed with the others and deployed with the conversion route; they are not copied into this repository.

- **docx-preview** (draws the Word document): Apache License 2.0, https://github.com/VolodymyrBaydalka/docxjs
- **JSZip** (opens the .docx file): MIT License, or GPL version 3, at the user's choice; used here under the MIT License. https://github.com/Stuk/jszip
- **@sparticuz/chromium** (a Chromium built to run in a serverless function): MIT License for the package; Chromium itself is under the BSD 3-Clause License and the licenses of its components. https://github.com/Sparticuz/chromium
- **puppeteer-core** (drives that Chromium): Apache License 2.0, https://github.com/puppeteer/puppeteer
- **Fonts drawn into converted PDFs**, through the `@fontsource` packages: Carlito, Caladea, Arimo, Tinos and Cousine, each under the SIL Open Font License 1.1. They stand in for Calibri, Cambria, Arial, Times New Roman and Courier New, which are not free to redistribute. The parts of them a document uses are embedded in its PDF, as the license allows.

## Notes

- Include this file and the referenced license texts in release archives and other redistributions of the repository contents.
- If additional third-party assets are vendored into the repository later, add them here alongside their license texts.
