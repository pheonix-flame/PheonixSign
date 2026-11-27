import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildEnvelopeOriginalPdfKey,
  buildEnvelopeThumbnailKey,
  buildTemplatePdfKey,
  isPendingUploadKey,
  pendingUploadKindOf,
} from "./storage-keys.ts";

const envelopeId = "0b7f6f0e-2f6a-4d0c-9a53-3f0e7c1f9a11";

test("the picture sits beside the original", () => {
  const sourcePdfKey = buildEnvelopeOriginalPdfKey({
    envelopeId,
    userId: "sender",
  });

  assert.equal(
    buildEnvelopeThumbnailKey({ envelopeId, sourcePdfKey, userId: "sender" }),
    `users/sender/envelopes/${envelopeId}/thumbnail.jpg`,
  );
});

test("the picture stays where the files are when the envelope changes hands", () => {
  const sourcePdfKey = buildEnvelopeOriginalPdfKey({
    envelopeId,
    userId: "sender",
  });

  assert.equal(
    buildEnvelopeThumbnailKey({ envelopeId, sourcePdfKey, userId: "keeper" }),
    `users/sender/envelopes/${envelopeId}/thumbnail.jpg`,
  );
});

test("an original in a shared folder does not share its picture", () => {
  assert.equal(
    buildEnvelopeThumbnailKey({
      envelopeId,
      sourcePdfKey: "imports/batch-7/contract.pdf",
      userId: "sender",
    }),
    `users/sender/envelopes/${envelopeId}/thumbnail.jpg`,
  );
  assert.equal(
    buildEnvelopeThumbnailKey({
      envelopeId,
      sourcePdfKey: "contract.pdf",
      userId: "sender",
    }),
    `users/sender/envelopes/${envelopeId}/thumbnail.jpg`,
  );
});

test("a template's document is kept apart from every envelope's", () => {
  const templateKey = buildTemplatePdfKey({
    templateId: envelopeId,
    userId: "sender",
  });

  assert.equal(
    templateKey,
    `users/sender/templates/${envelopeId}/original.pdf`,
  );
  assert.notEqual(
    templateKey,
    buildEnvelopeOriginalPdfKey({ envelopeId, userId: "sender" }),
  );
});

test("a Word document waiting to be converted never passes for a PDF upload", () => {
  const id = "3f0e9a2c-5b7d-4e1f-8a6b-0c9d8e7f6a5b";
  const docx = `uploads/user_1/${id}.docx`;
  const pdf = `uploads/user_1/${id}.pdf`;

  assert.equal(isPendingUploadKey(docx, "user_1", "docx"), true);
  // Envelopes are only ever made from a PDF.
  assert.equal(isPendingUploadKey(docx, "user_1"), false);
  assert.equal(isPendingUploadKey(pdf, "user_1", "docx"), false);
  assert.equal(pendingUploadKindOf(docx, "user_1"), "docx");
  assert.equal(pendingUploadKindOf(pdf, "user_1"), "pdf");
  assert.equal(
    pendingUploadKindOf(`uploads/user_2/${id}.docx`, "user_1"),
    null,
  );
  assert.equal(pendingUploadKindOf(`uploads/user_1/${id}.doc`, "user_1"), null);
});
