// Turning what a sender chose into the one PDF an envelope is made from,
// in the browser, before anything is uploaded:
//
// - photos and scans (JPG, PNG, WebP) become a PDF here, one page each,
//   and never leave the browser until that PDF is uploaded;
// - a Word document (.docx) goes to this site's own converter
//   (/api/uploads/convert) and comes back as a PDF. On Vercel it is put in
//   Blob storage first, as a PDF would be, because a request to a Function
//   is capped at 4.5 MB.
//
// Either way, what follows is the same as for a PDF the sender chose.

export const MAX_SOURCE_FILE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGES = 30;
const MAX_IMAGE_EDGE_PX = 2400;
const JPEG_QUALITY = 0.86;

const DOCX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** What the upload's file picker accepts. */
export const ACCEPTED_FILE_TYPES = [
  ".pdf",
  ".docx",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  "application/pdf",
  DOCX_CONTENT_TYPE,
  ...IMAGE_TYPES,
].join(",");

export type SourceKind =
  "docx" | "image" | "legacy-doc" | "pdf" | "unsupported";

export class ConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConversionError";
  }
}

export function classifyFile(file: File): SourceKind {
  const name = file.name.toLowerCase();

  if (
    name.endsWith(".pdf") &&
    (file.type === "" || file.type === "application/pdf")
  ) {
    return "pdf";
  }

  if (name.endsWith(".docx")) {
    return "docx";
  }

  if (name.endsWith(".doc") || name.endsWith(".odt") || name.endsWith(".rtf")) {
    return "legacy-doc";
  }

  if (IMAGE_TYPES.includes(file.type) || /\.(jpe?g|png|webp)$/.test(name)) {
    return "image";
  }

  return "unsupported";
}

export function baseName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "") || "Document";
}

export type ConvertedDocument = {
  file: File;
  /** Shown beside the file, so the sender knows to check the pages. */
  note: string;
  pageCount: number;
};

type DecodedImage = { height: number; jpeg: Uint8Array; width: number };

/**
 * Draws a photo the right way up (as the camera recorded it), no larger
 * than it needs to be, and on white where it was see-through.
 */
async function decodeImage(file: File): Promise<DecodedImage> {
  let bitmap: ImageBitmap;

  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new ConversionError(
      `${file.name} could not be read as a picture. Use a JPG or PNG.`,
    );
  }

  const scale = Math.min(
    1,
    MAX_IMAGE_EDGE_PX / Math.max(bitmap.width, bitmap.height),
  );
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");

  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");

  if (!context) {
    bitmap.close();
    throw new ConversionError("This browser cannot turn pictures into a PDF.");
  }

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
  );

  if (!blob) {
    throw new ConversionError("This browser cannot turn pictures into a PDF.");
  }

  return { height, jpeg: new Uint8Array(await blob.arrayBuffer()), width };
}

// A4, in points. A wide picture gets a landscape page.
const A4_SHORT = 595.28;
const A4_LONG = 841.89;
const PAGE_MARGIN = 24;

/** One PDF page per picture, each fitted to an A4 page, in the order chosen. */
export async function imagesToPdf(files: File[]): Promise<ConvertedDocument> {
  if (files.length > MAX_IMAGES) {
    throw new ConversionError(
      `Choose up to ${String(MAX_IMAGES)} pictures at a time.`,
    );
  }

  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();

  for (const file of files) {
    const image = await decodeImage(file);
    const embedded = await pdf.embedJpg(image.jpeg);
    const landscape = image.width > image.height;
    const pageWidth = landscape ? A4_LONG : A4_SHORT;
    const pageHeight = landscape ? A4_SHORT : A4_LONG;
    const scale = Math.min(
      (pageWidth - PAGE_MARGIN * 2) / image.width,
      (pageHeight - PAGE_MARGIN * 2) / image.height,
    );
    const width = image.width * scale;
    const height = image.height * scale;
    const page = pdf.addPage([pageWidth, pageHeight]);

    page.drawImage(embedded, {
      height,
      width,
      x: (pageWidth - width) / 2,
      y: (pageHeight - height) / 2,
    });
  }

  const bytes = await pdf.save();
  const name =
    files.length === 1 ? `${baseName(files[0]!.name)}.pdf` : "Pictures.pdf";

  return {
    file: new File([bytes.slice().buffer as ArrayBuffer], name, {
      type: "application/pdf",
    }),
    note:
      files.length === 1
        ? `Made into a PDF from ${files[0]!.name}.`
        : `Made into a PDF from ${String(files.length)} pictures, one page each, in the order chosen.`,
    pageCount: files.length,
  };
}

/** Sends a Word document to this site's converter and gets its PDF back. */
export async function docxToPdf(
  file: File,
  directUploadPrefix: string | null,
): Promise<ConvertedDocument> {
  let response: Response;

  if (directUploadPrefix) {
    const { uploadPresigned } = await import("@vercel/blob/client");
    const uploadKey = `${directUploadPrefix}${crypto.randomUUID()}.docx`;

    await uploadPresigned(uploadKey, file, {
      access: "private",
      contentType: DOCX_CONTENT_TYPE,
      handleUploadUrl: "/api/uploads",
    });
    response = await fetch("/api/uploads/convert", {
      body: JSON.stringify({ uploadKey }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  } else {
    response = await fetch("/api/uploads/convert", {
      body: file,
      headers: { "content-type": DOCX_CONTENT_TYPE },
      method: "POST",
    });
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;

    throw new ConversionError(
      payload?.error ??
        "The Word document could not be converted. Please try again.",
    );
  }

  const pdf = await response.blob();
  const pageCount = Number(response.headers.get("x-page-count")) || 0;
  const mayDiffer = response.headers.get("x-may-differ-from-word") === "1";

  return {
    file: new File([pdf], `${baseName(file.name)}.pdf`, {
      type: "application/pdf",
    }),
    note: [
      `Made into a PDF from ${file.name}.`,
      mayDiffer
        ? "Some pages may break differently from Word: check every page before you send."
        : "Check the pages on the next steps before you send.",
    ].join(" "),
    pageCount,
  };
}
