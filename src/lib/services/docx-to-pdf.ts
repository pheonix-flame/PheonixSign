import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { PDFDocument } from "pdf-lib";
import type { Browser } from "puppeteer-core";

import { type EnvSource } from "../utils/env.ts";

// Turns a Word file (.docx) into a PDF, inside this app, with no outside
// service: a headless Chromium draws the document with docx-preview and
// prints it. On Vercel the browser is @sparticuz/chromium, made to run in a
// Function; elsewhere CHROMIUM_EXECUTABLE_PATH can name a Chrome to use.
//
// The file comes from a signed-in sender, but is still treated as hostile:
// it is checked as a zip before it is opened, the page it is drawn in may
// run only this app's own scripts and load nothing from the network, and
// embedded HTML is not drawn at all.
//
// The PDF is close to what Word shows, not identical: free fonts drawn to
// Word's widths stand in for Word's own, and pages break where Word last
// saved them. The sender sees every page before anything is sent.

export const MAX_DOCX_BYTES = 20 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5_000;
const CONVERSION_TIMEOUT_MS = 50_000;

export type DocxConversionFailure =
  "failed" | "legacy_doc" | "not_docx" | "too_large" | "unavailable";

const FAILURE_MESSAGES: Record<DocxConversionFailure, string> = {
  failed:
    "This Word file could not be turned into a PDF. Save it as a PDF in Word or Google Docs and upload that instead.",
  legacy_doc:
    "This is an older Word file (.doc) or a password-protected one. Open it in Word and save it as .docx without a password, or as a PDF, and upload that.",
  not_docx: "This is not a Word document (.docx).",
  too_large: "This Word file is too large to convert. The limit is 20 MB.",
  unavailable:
    "Word files cannot be converted on this site. Save it as a PDF in Word or Google Docs and upload that instead.",
};

export class DocxConversionError extends Error {
  readonly reason: DocxConversionFailure;

  constructor(reason: DocxConversionFailure, options?: { cause?: unknown }) {
    super(FAILURE_MESSAGES[reason], options);
    this.name = "DocxConversionError";
    this.reason = reason;
  }
}

export type DocxConversionResult = {
  /**
   * True when a page holds more than fits on it, so the PDF may break
   * pages where Word does not. The sender is asked to check.
   */
  mayDifferFromWord: boolean;
  pageCount: number;
  pdf: Uint8Array;
};

const ZIP_LOCAL_HEADER = 0x04034b50;
const ZIP_END_OF_DIRECTORY = 0x06054b50;
const ZIP_DIRECTORY_ENTRY = 0x02014b50;
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/**
 * Checks that the bytes are a Word document before anything opens them:
 * a zip, not too many files in it, not too large once unpacked (a small
 * file can unpack to gigabytes), with the parts every .docx has.
 */
export function inspectDocx(bytes: Uint8Array): void {
  if (bytes.byteLength > MAX_DOCX_BYTES) {
    throw new DocxConversionError("too_large");
  }

  if (OLE_SIGNATURE.every((value, index) => bytes[index] === value)) {
    throw new DocxConversionError("legacy_doc");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (bytes.byteLength < 22 || view.getUint32(0, true) !== ZIP_LOCAL_HEADER) {
    throw new DocxConversionError("not_docx");
  }

  // The central directory, found from its end record at the very end of
  // the file (after a comment of up to 64 KB).
  let end = -1;

  for (
    let offset = bytes.byteLength - 22;
    offset >= Math.max(0, bytes.byteLength - 22 - 0xffff);
    offset -= 1
  ) {
    if (view.getUint32(offset, true) === ZIP_END_OF_DIRECTORY) {
      end = offset;
      break;
    }
  }

  if (end < 0) {
    throw new DocxConversionError("not_docx");
  }

  const entries = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  let unpacked = 0;
  const names = new Set<string>();

  if (entries > MAX_ZIP_ENTRIES || cursor >= end) {
    throw new DocxConversionError(
      entries > MAX_ZIP_ENTRIES ? "too_large" : "not_docx",
    );
  }

  for (let index = 0; index < entries; index += 1) {
    if (
      cursor + 46 > end ||
      view.getUint32(cursor, true) !== ZIP_DIRECTORY_ENTRY
    ) {
      throw new DocxConversionError("not_docx");
    }

    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);

    // 0xffffffff means the real size is elsewhere (zip64): far too big here.
    if (size === 0xffffffff) {
      throw new DocxConversionError("too_large");
    }

    unpacked += size;

    if (unpacked > MAX_UNCOMPRESSED_BYTES) {
      throw new DocxConversionError("too_large");
    }

    names.add(
      new TextDecoder().decode(
        bytes.subarray(cursor + 46, cursor + 46 + nameLength),
      ),
    );
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  if (!names.has("word/document.xml") || !names.has("[Content_Types].xml")) {
    throw new DocxConversionError("not_docx");
  }
}

// The free fonts stand in for Word's, by family name (see render-docx.js).
const FONT_PACKAGES = ["carlito", "caladea", "arimo", "tinos", "cousine"];
const FONT_STYLES = ["400.css", "400-italic.css", "700.css", "700-italic.css"];

function fromProjectRoot(...segments: string[]): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), ...segments);
}

/** The package's @font-face rules, with each font file inlined. */
async function inlineFontPackage(name: string): Promise<string> {
  const directory = fromProjectRoot("node_modules", "@fontsource", name);
  const rules: string[] = [];

  for (const file of FONT_STYLES) {
    const css = await fs.readFile(
      /*turbopackIgnore: true*/ path.join(
        /*turbopackIgnore: true*/ directory,
        file,
      ),
      "utf8",
    );
    const files = new Map<string, string>();

    for (const match of css.matchAll(/url\(\.\/files\/([\w.-]+\.woff2)\)/g)) {
      const fileName = match[1]!;

      if (!files.has(fileName)) {
        const font = await fs.readFile(
          /*turbopackIgnore: true*/ path.join(
            /*turbopackIgnore: true*/ directory,
            "files",
            fileName,
          ),
        );

        files.set(
          fileName,
          `data:font/woff2;base64,${font.toString("base64")}`,
        );
      }
    }

    rules.push(
      css
        // Only the woff2 files are inlined: every Chromium reads them.
        .replace(/,\s*url\(\.\/files\/[\w.-]+\.woff\) format\('woff'\)/g, "")
        .replace(
          /url\(\.\/files\/([\w.-]+\.woff2)\)/g,
          (_, fileName: string) => `url(${files.get(fileName) ?? ""})`,
        ),
    );
  }

  return rules.join("\n");
}

async function inlineNotoSans(): Promise<string> {
  const rules: string[] = [];

  for (const [file, weight] of [
    ["NotoSans-Regular.ttf", 400],
    ["NotoSans-Bold.ttf", 700],
  ] as const) {
    const font = await fs.readFile(
      /*turbopackIgnore: true*/
      fromProjectRoot("src", "assets", "fonts", file),
    );

    rules.push(
      `@font-face { font-family: "Noto Sans"; font-weight: ${String(weight)}; src: url(data:font/ttf;base64,${font.toString("base64")}) format("truetype"); }`,
    );
  }

  return rules.join("\n");
}

type RenderAssets = { fonts: string; scripts: string[] };

let assetsPromise: Promise<RenderAssets> | null = null;

/** The scripts and fonts the page needs, read once per instance. */
function loadRenderAssets(): Promise<RenderAssets> {
  assetsPromise ??= (async () => {
    const scripts = await Promise.all(
      [
        ["node_modules", "jszip", "dist", "jszip.min.js"],
        ["node_modules", "docx-preview", "dist", "docx-preview.min.js"],
        ["src", "assets", "docx", "render-docx.js"],
      ].map((segments) =>
        fs.readFile(
          /*turbopackIgnore: true*/ fromProjectRoot(...segments),
          "utf8",
        ),
      ),
    );
    const fonts = [
      ...(await Promise.all(FONT_PACKAGES.map(inlineFontPackage))),
      await inlineNotoSans(),
    ].join("\n");

    return { fonts, scripts };
  })().catch((error: unknown) => {
    assetsPromise = null;
    throw error;
  });

  return assetsPromise;
}

/** A script cannot end the element it is inlined in. */
function inlineScript(source: string, nonce: string): string {
  return `<script nonce="${nonce}">${source.replace(/<\/script/gi, "<\\/script")}</script>`;
}

export function buildRenderPage(assets: RenderAssets, nonce: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<style>
${assets.fonts}
html, body { margin: 0; padding: 0; background: #fff; }
.docx-wrapper { background: #fff !important; padding: 0 !important; display: block !important; }
.docx-wrapper > section.docx { box-shadow: none !important; margin: 0 !important; break-after: page; overflow: hidden; }
.docx-wrapper > section.docx:last-of-type { break-after: auto; }
section.docx { font-family: "Carlito", "Noto Sans", sans-serif; }
</style>
${assets.scripts.map((script) => inlineScript(script, nonce)).join("\n")}
</head>
<body><div id="out"></div></body>
</html>`;
}

export type LaunchBrowser = () => Promise<Browser>;

/**
 * The browser that does the drawing: the one named by
 * CHROMIUM_EXECUTABLE_PATH, or the one made to run in a Vercel Function.
 */
export function browserLauncher(env: EnvSource = process.env): LaunchBrowser {
  return async () => {
    const { default: puppeteer } = await import("puppeteer-core");
    const localPath = env.CHROMIUM_EXECUTABLE_PATH?.trim();

    if (localPath) {
      return puppeteer.launch({
        args: [
          "--disable-gpu",
          "--no-first-run",
          // Chromium will not start its sandbox as root, as in a container.
          ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
        ],
        executablePath: localPath,
        headless: true,
      });
    }

    if (process.platform !== "linux") {
      throw new DocxConversionError("unavailable");
    }

    const { default: chromium } = await import("@sparticuz/chromium");

    return puppeteer.launch({
      args: chromium.args,
      executablePath: await chromium.executablePath(),
      headless: true,
    });
  };
}

function withTimeout<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new DocxConversionError("failed")),
        milliseconds,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function convertDocxToPdf(
  docx: Uint8Array,
  {
    env = process.env,
    launchBrowser = browserLauncher(env),
    timeoutMs = CONVERSION_TIMEOUT_MS,
  }: {
    env?: EnvSource;
    launchBrowser?: LaunchBrowser;
    timeoutMs?: number;
  } = {},
): Promise<DocxConversionResult> {
  inspectDocx(docx);

  const assets = await loadRenderAssets();
  let browser: Browser;

  try {
    browser = await launchBrowser();
  } catch (error) {
    throw error instanceof DocxConversionError
      ? error
      : new DocxConversionError("unavailable", { cause: error });
  }

  try {
    return await withTimeout(
      (async () => {
        const page = await browser.newPage();

        // Nothing leaves the page: the document is drawn from what it
        // holds, and fonts and pictures are inlined as data.
        await page.setRequestInterception(true);
        page.on("request", (request) => {
          if (request.url().startsWith("data:")) {
            void request.continue();
          } else {
            void request.abort();
          }
        });

        await page.setContent(
          buildRenderPage(assets, randomBytes(16).toString("base64url")),
          { waitUntil: "load" },
        );

        const rendered = await page.evaluate(
          (base64: string) =>
            (
              window as unknown as {
                __renderDocx: (
                  value: string,
                ) => Promise<{ overflow: boolean; pages: number }>;
              }
            ).__renderDocx(base64),
          Buffer.from(docx).toString("base64"),
        );

        if (rendered.pages === 0) {
          throw new DocxConversionError("failed");
        }

        const pdf = await page.pdf({
          preferCSSPageSize: true,
          printBackground: true,
        });
        const pageCount = (
          await PDFDocument.load(pdf, { updateMetadata: false })
        ).getPageCount();

        return {
          mayDifferFromWord: rendered.overflow || pageCount !== rendered.pages,
          pageCount,
          pdf: new Uint8Array(pdf),
        };
      })(),
      timeoutMs,
    );
  } catch (error) {
    throw error instanceof DocxConversionError
      ? error
      : new DocxConversionError("failed", { cause: error });
  } finally {
    await browser.close().catch(() => undefined);
  }
}
