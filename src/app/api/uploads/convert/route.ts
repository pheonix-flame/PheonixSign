import { NextResponse } from "next/server";
import { z } from "zod";

import { requireVerifiedSenderSession } from "@/lib/auth/route-session";
import { logRouteError } from "@/lib/security/logging";
import {
  applyRateLimit,
  buildRateLimitKey,
} from "@/lib/security/route-controls";
import { getClientIpAddress, getRequestPathname } from "@/lib/security/request";
import { DocumentImportError } from "@/lib/services/document-import";
import {
  convertDocxToPdf,
  DocxConversionError,
  MAX_DOCX_BYTES,
} from "@/lib/services/docx-to-pdf";
import {
  discardPendingUpload,
  PendingUploadError,
  readPendingUpload,
} from "@/lib/services/pending-uploads";
import {
  createStorageService,
  supportsDirectUploads,
} from "@/lib/services/storage";
import { isPendingUploadKey } from "@/lib/services/storage-keys";
import { readLimitedBody } from "@/lib/utils/limited-body";

// Turns a Word document into a PDF for the upload page, which then uploads
// that PDF like any other: nothing becomes an envelope here. On Vercel the
// browser first puts the .docx in Blob storage (a request to a Function is
// capped at 4.5 MB) and names it; elsewhere the file is the request body.
// The PDF is streamed back, and the Word file is deleted either way.

export const runtime = "nodejs";
// Starting the browser takes a few seconds the first time.
export const maxDuration = 60;

const uploadReferenceSchema = z.object({ uploadKey: z.string().max(300) });

const privateNoStore = { "cache-control": "private, no-store" };

/** Sent in pieces, so a large PDF is not held up by a response size cap. */
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  const chunkSize = 512 * 1024;
  let offset = 0;

  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }

      controller.enqueue(bytes.subarray(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

export async function POST(request: Request) {
  const sessionResult = await requireVerifiedSenderSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  const userId = sessionResult.user.id;
  const rateLimitResponse = await applyRateLimit({
    category: "docx_conversion",
    key: buildRateLimitKey(["docx-conversion", userId]),
    limit: 20,
    request,
    userId,
    windowMs: 10 * 60 * 1000,
  });

  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const storageService = supportsDirectUploads()
    ? createStorageService()
    : null;
  let uploadKey: string | null = null;

  try {
    let docx: Uint8Array | null;

    if (storageService) {
      const parsed = uploadReferenceSchema.safeParse(
        await request.json().catch(() => null),
      );

      if (
        !parsed.success ||
        !isPendingUploadKey(parsed.data.uploadKey, userId, "docx")
      ) {
        return NextResponse.json(
          { error: "Invalid upload reference." },
          { headers: privateNoStore, status: 400 },
        );
      }

      uploadKey = parsed.data.uploadKey;
      docx = await readPendingUpload({
        key: uploadKey,
        kind: "docx",
        maxBytes: MAX_DOCX_BYTES,
        storageService,
        userId,
      });
    } else {
      docx = await readLimitedBody(request, MAX_DOCX_BYTES);

      if (!docx) {
        throw new DocxConversionError("too_large");
      }
    }

    const result = await convertDocxToPdf(docx);

    return new Response(streamOf(result.pdf), {
      headers: {
        ...privateNoStore,
        "content-length": String(result.pdf.byteLength),
        "content-type": "application/pdf",
        "x-content-type-options": "nosniff",
        "x-may-differ-from-word": result.mayDifferFromWord ? "1" : "0",
        "x-page-count": String(result.pageCount),
      },
      status: 200,
    });
  } catch (error) {
    if (error instanceof DocxConversionError) {
      if (error.reason === "failed" || error.reason === "unavailable") {
        logRouteError(error.cause ?? error, {
          category: "docx_conversion_failure",
          ipAddress: getClientIpAddress(request.headers),
          message: `A Word document could not be converted (${error.reason}).`,
          path: getRequestPathname(request),
          userId,
        });
      }

      return NextResponse.json(
        { error: error.message, reason: error.reason },
        {
          headers: privateNoStore,
          status: error.reason === "unavailable" ? 503 : 422,
        },
      );
    }

    // Storage said the file is larger than allowed.
    if (error instanceof DocumentImportError && error.code === "too_large") {
      const tooLarge = new DocxConversionError("too_large");

      return NextResponse.json(
        { error: tooLarge.message, reason: tooLarge.reason },
        { headers: privateNoStore, status: 422 },
      );
    }

    if (error instanceof PendingUploadError) {
      return NextResponse.json(
        { error: error.message },
        { headers: privateNoStore, status: 400 },
      );
    }

    logRouteError(error, {
      category: "docx_conversion_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while converting a Word document.",
      path: getRequestPathname(request),
      userId,
    });

    return NextResponse.json(
      { error: "The Word document could not be converted. Please try again." },
      { headers: privateNoStore, status: 500 },
    );
  } finally {
    // The Word file is never kept: only the PDF made from it is uploaded.
    if (storageService && uploadKey) {
      await discardPendingUpload({ key: uploadKey, storageService });
    }
  }
}
