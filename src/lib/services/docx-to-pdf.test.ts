import assert from "node:assert/strict";
import { test } from "node:test";

import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";

import {
  buildRenderPage,
  convertDocxToPdf,
  DocxConversionError,
  inspectDocx,
} from "./docx-to-pdf.ts";

// Word files turned into PDFs by a headless Chromium. The first tests look
// at the checks made before a file is opened; the last converts a real
// document, so it needs the browser (CHROMIUM_EXECUTABLE_PATH, or the one
// made for Vercel on Linux).

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/**
 * A small Word document: two portrait pages of text with no page breaks
 * saved in it (as Google Docs writes them), then a landscape section. The
 * footer's page number field has Word's saved result, "1", in it.
 */
async function buildDocx(): Promise<Uint8Array> {
  const zip = new JSZip();
  const clauses = Array.from(
    { length: 60 },
    (_, index) =>
      `<w:p><w:r><w:t>Clause ${String(index + 1)}. The supplier delivers goods of merchantable quality, free from defects, as agreed in writing.</w:t></w:r></w:p>`,
  ).join("");
  const footerRef = `<w:footerReference w:type="default" r:id="rIdFooter"/>`;

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/footer1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="${W}" xmlns:r="${R}"><w:p>
<w:r><w:t xml:space="preserve">Page </w:t></w:r>
<w:r><w:fldChar w:fldCharType="begin"/></w:r>
<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:t>1</w:t></w:r>
<w:r><w:fldChar w:fldCharType="end"/></w:r>
<w:r><w:t xml:space="preserve"> of </w:t></w:r>
<w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>1</w:t></w:r></w:fldSimple>
</w:p></w:ftr>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>
<w:p><w:r><w:t>Supply agreement — naïve café, Ελληνικά, Кириллица, ₦5,000</w:t></w:r></w:p>
${clauses}
<w:p><w:pPr><w:sectPr>${footerRef}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708"/></w:sectPr></w:pPr></w:p>
<w:p><w:r><w:t>Annex A</w:t></w:r></w:p>
<w:sectPr>${footerRef}<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708"/></w:sectPr>
</w:body></w:document>`,
  );

  return zip.generateAsync({ type: "uint8array" });
}

function rejectsWith(reason: string) {
  return (error: unknown) =>
    error instanceof DocxConversionError && error.reason === reason;
}

test("a Word document passes the checks", async () => {
  const docx = await buildDocx();

  assert.doesNotThrow(() => inspectDocx(docx));
});

test("an old .doc, or a password-protected file, is turned away with what to do", () => {
  const ole = new Uint8Array(1024);

  ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  assert.throws(() => inspectDocx(ole), rejectsWith("legacy_doc"));
  assert.throws(() => inspectDocx(ole), /save it as \.docx/);
});

test("anything that is not a Word document is turned away", async () => {
  assert.throws(
    () => inspectDocx(new TextEncoder().encode("%PDF-1.7 not a docx")),
    rejectsWith("not_docx"),
  );

  // A zip, but not a Word document.
  const zip = new JSZip();

  zip.file("hello.txt", "hello");

  const notWord = await zip.generateAsync({ type: "uint8array" });

  assert.throws(() => inspectDocx(notWord), rejectsWith("not_docx"));

  // A zip cut short.
  const docx = await buildDocx();

  assert.throws(
    () => inspectDocx(docx.subarray(0, docx.byteLength - 30)),
    rejectsWith("not_docx"),
  );
});

test("a file that would unpack to far more than it weighs is not opened", async () => {
  const docx = await buildDocx();
  const view = new DataView(docx.buffer, docx.byteOffset, docx.byteLength);
  let end = docx.byteLength - 22;

  while (view.getUint32(end, true) !== 0x06054b50) {
    end -= 1;
  }

  // Claim that the first file in it unpacks to 4 GB.
  const directory = view.getUint32(end + 16, true);
  const forged = docx.slice();

  new DataView(forged.buffer).setUint32(directory + 24, 0xfffffff0, true);
  assert.throws(() => inspectDocx(forged), rejectsWith("too_large"));
  assert.throws(
    () => inspectDocx(new Uint8Array(21 * 1024 * 1024)),
    rejectsWith("too_large"),
  );
});

test("the page may run only its own scripts and load nothing", () => {
  const html = buildRenderPage(
    {
      fonts: "",
      scripts: ["window.a = '</script><script>alert(1)</script>';"],
    },
    "abc123",
  );

  assert.match(
    html,
    /Content-Security-Policy" content="default-src 'none'; script-src 'nonce-abc123'; style-src 'unsafe-inline'; img-src data:; font-src data:"/,
  );
  // A script cannot close its own element and start another.
  assert.equal(html.match(/<\/script>/g)?.length, 1);
  assert.match(html, /<\\\/script>/);
});

test(
  "a Word document becomes a PDF with its pages, sizes and page numbers",
  {
    timeout: 120_000,
  },
  async () => {
    const result = await convertDocxToPdf(await buildDocx());
    const pdf = await PDFDocument.load(result.pdf);
    const pages = pdf.getPages().map((page) => page.getSize());

    assert.ok(result.pageCount >= 3, `${String(result.pageCount)} pages`);
    assert.equal(pages.length, result.pageCount);
    assert.equal(result.mayDifferFromWord, false);

    // The text pages are A4 portrait; the annex keeps its landscape page.
    for (const size of pages.slice(0, -1)) {
      assert.ok(size.height > size.width);
    }

    const last = pages.at(-1)!;

    assert.ok(last.width > last.height, "the annex is landscape");
    assert.ok(Math.abs(last.width - 841.9) < 1);

    // Every page is numbered as it is, out of the total; not "Page 1 of 1".
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const document = await getDocument({
      data: result.pdf.slice(),
      isEvalSupported: false,
    }).promise;
    const footers: string[] = [];
    let allText = "";

    for (let number = 1; number <= document.numPages; number += 1) {
      const content = await (await document.getPage(number)).getTextContent();
      const text = content.items
        .map((item: unknown) =>
          typeof item === "object" && item !== null && "str" in item
            ? String((item as { str: unknown }).str)
            : "",
        )
        .join(" ");

      allText += text;
      footers.push(
        /Page\s+(\d+)\s+of\s+(\d+)/.exec(text)?.slice(1).join("/") ?? "",
      );
    }

    const total = String(document.numPages);

    assert.deepEqual(
      footers,
      Array.from(
        { length: document.numPages },
        (_, index) => `${String(index + 1)}/${total}`,
      ),
    );
    // pdf.js puts spaces of its own between pieces of text.
    const compact = allText.replace(/\s+/g, "");

    assert.match(compact, /naïvecafé,Ελληνικά,Кириллица,₦5,000/);
    assert.match(compact, /Clause60\./);
    assert.match(compact, /AnnexA/);
  },
);
