"use client";

import { FileTextIcon, UploadIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  startTransition,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";

import { FieldShell, ShellButton } from "@/components/shared/form-shell";
import { PageHeader } from "@/components/shared/page-header";
import { StepIndicator } from "@/components/shared/step-indicator";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  ACCEPTED_FILE_TYPES,
  classifyFile,
  ConversionError,
  docxToPdf,
  imagesToPdf,
  MAX_SOURCE_FILE_BYTES,
} from "@/lib/document-conversion-client";
import { cacheDraftPdfBlob } from "@/lib/draft-pdf-cache";
import {
  renderPdfThumbnail,
  uploadEnvelopeThumbnail,
} from "@/lib/pdf-thumbnail";
import {
  describePdfPreviewFailure,
  PREVIEW_UNAVAILABLE_MESSAGE,
} from "@/lib/pdf-preview-error";
import { assertPdfPreviewRenderable } from "@/lib/pdfjs-client";
import { type CreateEnvelopeResponse } from "@/lib/schemas/envelope";

const envelopeSteps = ["Upload", "Signers", "Place fields", "Review"];
const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

type UploadErrorCode =
  "invalid-type" | "legacy-doc" | "mixed" | "preview-unavailable" | "too-large";

type UploadSummary = {
  file: File;
  fileName: string;
  /** Set when the file was made into a PDF here: what it was made from. */
  note?: string;
  sizeLabel: string;
};

/** What the page is doing while it turns a file into a PDF. */
type Conversion = "images" | "word" | null;

const errorMessageMap: Record<UploadErrorCode, string> = {
  "invalid-type":
    "Upload a PDF, a Word document (.docx) or pictures (JPG, PNG or WebP).",
  "legacy-doc":
    "Older Word files (.doc), .odt and .rtf cannot be converted here. Open it and save it as .docx or as a PDF, then upload that.",
  mixed: "Choose one PDF or Word document, or one or more pictures, not a mix.",
  "preview-unavailable": PREVIEW_UNAVAILABLE_MESSAGE,
  "too-large": "This file exceeds the 20 MB limit.",
};

const knownTitleSuggestions: Record<string, string> = {
  "nda-clientbravo-2026.pdf": "NDA - Client Bravo",
  "nda-client-bravo-2026.pdf": "NDA - Client Bravo",
  "vendor-agreement-two-signer.pdf": "Vendor agreement - two signer flow",
};

function formatFileSize(sizeInBytes: number) {
  const sizeInMegabytes = sizeInBytes / (1024 * 1024);

  if (sizeInMegabytes >= 1) {
    return `${sizeInMegabytes.toFixed(1)} MB`;
  }

  return `${Math.max(1, Math.round(sizeInBytes / 1024))} KB`;
}

function makeTitleSuggestion(fileName: string) {
  return fileName
    .replace(/\.pdf$/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getTitleSuggestion(fileName: string): string {
  const normalizedName = fileName.toLowerCase();
  const knownTitleSuggestion = knownTitleSuggestions[normalizedName];

  if (knownTitleSuggestion) {
    return knownTitleSuggestion;
  }

  return makeTitleSuggestion(fileName);
}

function UploadShellLayout({
  canContinue,
  conversion = null,
  errorMessage,
  isBusy,
  isDragActive,
  isSubmitting = false,
  onDropzoneKeyDown,
  onOpenFilePicker,
  onRemoveFile,
  onTitleChange,
  onContinue,
  previewUrl,
  summary,
  title,
}: {
  canContinue: boolean;
  conversion?: Conversion;
  errorMessage: string | null;
  isBusy: boolean;
  isDragActive: boolean;
  isSubmitting?: boolean;
  onContinue?: () => void;
  onDropzoneKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onOpenFilePicker: () => void;
  onRemoveFile: () => void;
  onTitleChange: (event: ChangeEvent<HTMLInputElement>) => void;
  previewUrl: string | null;
  summary: UploadSummary | null;
  title: string;
}) {
  const dropzoneClasses = isBusy
    ? "border-(--accent) bg-(--accent-softer)"
    : errorMessage
      ? "border-[rgba(180,35,24,0.4)] bg-(--danger-soft)"
      : isDragActive
        ? "border-(--accent) bg-(--accent-softer)"
        : "border-(--border-strong) bg-(--surface) hover:border-(--accent) hover:bg-(--accent-softer)";

  return (
    <div className="space-y-5">
      <PageHeader
        action={
          <Link className="btn-quiet min-h-11 px-4" href="/templates">
            Start from a template
          </Link>
        }
        description="Step 1 of 4 - Upload document"
        title="New envelope"
      />

      <StepIndicator current={1} steps={envelopeSteps} />

      <section
        className="panel p-5 sm:p-8"
        data-animate="enter"
        data-animate-delay="2"
      >
        <div className="space-y-6">
          <FieldShell
            label="Envelope title"
            onChange={onTitleChange}
            placeholder="e.g., NDA - Client Bravo"
            readOnly={false}
            value={title}
          />

          <div
            aria-busy={isBusy}
            aria-label="Document upload dropzone"
            className={cn(
              "cursor-pointer rounded-[1.25rem] border-2 border-dashed px-6 py-10 text-center transition sm:px-10 sm:py-12",
              dropzoneClasses,
            )}
            onClick={onOpenFilePicker}
            onDragLeave={isBusy ? undefined : () => undefined}
            onDragOver={undefined}
            onDrop={undefined}
            onKeyDown={onDropzoneKeyDown}
            role="button"
            tabIndex={0}
          >
            <div className="mx-auto flex max-w-xl flex-col items-center gap-4">
              {isBusy ? (
                <>
                  <div
                    aria-label="Upload progress"
                    className="h-2 w-full max-w-sm overflow-hidden rounded-full bg-white"
                    role="progressbar"
                  >
                    <div className="h-full w-2/3 animate-pulse rounded-full bg-(--accent)" />
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-lg font-bold tracking-[-0.02em] text-(--fg)">
                      {conversion === "word"
                        ? "Converting to PDF..."
                        : conversion === "images"
                          ? "Making a PDF..."
                          : "Uploading..."}
                    </p>
                    <p className="text-sm leading-6 text-(--secondary)">
                      {conversion === "word"
                        ? "Turning your Word document into a PDF. This takes a few seconds."
                        : conversion === "images"
                          ? "Putting your pictures on PDF pages, one each."
                          : "Validating the PDF before you continue to signer setup."}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <span className="inline-flex size-12 items-center justify-center rounded-2xl bg-(--accent-soft) text-(--accent)">
                    <UploadIcon
                      aria-hidden="true"
                      className="size-5"
                      strokeWidth={2.2}
                    />
                  </span>
                  <div className="space-y-1.5">
                    <p className="text-lg font-bold tracking-[-0.02em] text-(--fg)">
                      Drag and drop your document here
                    </p>
                    <p className="text-sm text-(--secondary)">
                      or{" "}
                      <span className="font-bold text-(--accent-ink) underline decoration-[rgb(var(--accent-rgb)/0.35)] underline-offset-4">
                        click to browse
                      </span>
                    </p>
                  </div>
                  <p className="text-[0.8125rem] font-medium text-(--tertiary)">
                    PDF, Word (.docx) or pictures (JPG, PNG) - 20 MB max
                  </p>
                  <p className="text-[0.8125rem] text-(--tertiary)">
                    Word files and pictures are made into a PDF first, which is
                    what gets signed.
                  </p>
                </>
              )}
            </div>
          </div>

          {errorMessage ? (
            <div
              className="rounded-2xl bg-(--danger-soft) px-5 py-4"
              role="alert"
            >
              <p className="text-sm font-semibold text-(--danger)">
                {errorMessage}
              </p>
            </div>
          ) : null}

          {summary ? (
            <section className="well flex items-center gap-4 p-3.5 pr-4">
              <span className="flex h-[4.5rem] w-14 shrink-0 items-center justify-center">
                {previewUrl ? (
                  // A blob: URL drawn in this browser from the chosen file.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    alt=""
                    className="max-h-full max-w-full rounded-[0.375rem] bg-white shadow-[0_1px_2px_rgba(28,29,43,0.08),0_4px_10px_rgba(28,29,43,0.10)] ring-1 ring-[rgba(28,29,43,0.06)]"
                    src={previewUrl}
                  />
                ) : (
                  <span className="inline-flex size-11 items-center justify-center rounded-xl bg-white text-(--accent)">
                    <FileTextIcon aria-hidden="true" className="size-5" />
                  </span>
                )}
              </span>
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="truncate text-sm font-bold text-(--fg)">
                  {summary.fileName}
                </p>
                <p className="text-[0.8125rem] text-(--tertiary)">
                  {summary.sizeLabel}
                </p>
                {summary.note ? (
                  <p
                    className="text-[0.8125rem] leading-5 text-(--secondary)"
                    data-testid="conversion-note"
                  >
                    {summary.note}
                  </p>
                ) : null}
              </div>
              <Button
                onClick={onRemoveFile}
                size="sm"
                type="button"
                variant="outline"
              >
                Remove
              </Button>
            </section>
          ) : null}

          <div className="flex justify-end">
            <ShellButton
              disabled={!canContinue}
              loading={isSubmitting}
              onClick={onContinue}
            >
              Next -&gt;
            </ShellButton>
          </div>
        </div>
      </section>
    </div>
  );
}

// Sends the PDF straight to Vercel Blob with a signed URL from /api/uploads,
// then tells the app where it is. The Blob SDK is loaded only when used.
async function createDraftFromDirectUpload(input: {
  file: File;
  title: string;
  uploadPrefix: string;
}) {
  const { uploadPresigned } = await import("@vercel/blob/client");
  const uploadKey = `${input.uploadPrefix}${crypto.randomUUID()}.pdf`;

  await uploadPresigned(uploadKey, input.file, {
    access: "private",
    contentType: "application/pdf",
    handleUploadUrl: "/api/uploads",
  });

  return fetch("/api/envelopes", {
    body: JSON.stringify({
      filename: input.file.name,
      title: input.title,
      uploadKey,
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

async function createDraftFromForm(input: { file: File; title: string }) {
  const formData = new FormData();

  formData.append("file", input.file);
  formData.append("title", input.title);

  return fetch("/api/envelopes", {
    body: formData,
    method: "POST",
  });
}

type UploadShellProps = {
  /**
   * Where this user's browser may upload directly, ending in a slash, or
   * null when uploads go through the app.
   */
  directUploadPrefix?: string | null;
};

export function UploadShell({ directUploadPrefix = null }: UploadShellProps) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState<UploadSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isCreatingDraft, setIsCreatingDraft] = useState(false);
  const [conversion, setConversion] = useState<Conversion>(null);
  const [autoFilledTitle, setAutoFilledTitle] = useState<string | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // The first page of the chosen file as a small picture: shown beside the
  // file name here, then saved as the envelope's dashboard thumbnail.
  const thumbnailRef = useRef<Promise<Blob | null> | null>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  function startThumbnail(file: File | null) {
    setPreviewUrl(null);

    if (!file) {
      thumbnailRef.current = null;
      return;
    }

    const thumbnail = file
      .arrayBuffer()
      .then((buffer) => renderPdfThumbnail(new Uint8Array(buffer)))
      .catch(() => null);

    thumbnailRef.current = thumbnail;

    void thumbnail.then((blob) => {
      if (blob && thumbnailRef.current === thumbnail) {
        setPreviewUrl(URL.createObjectURL(blob));
      }
    });
  }

  function resetSelection(clearTitle: boolean) {
    startThumbnail(null);
    setSummary(null);
    setErrorMessage(null);
    setIsCreatingDraft(false);

    if (clearTitle) {
      setTitle((currentTitle) =>
        autoFilledTitle && currentTitle === autoFilledTitle ? "" : currentTitle,
      );
    }

    setAutoFilledTitle(null);
  }

  async function parseResponse<T>(
    response: Response,
  ): Promise<{ data: T | null; error: string | null }> {
    const payload = (await response.json().catch(() => null)) as
      { error?: string } | T | null;

    if (!response.ok) {
      return {
        data: null,
        error:
          payload && typeof payload === "object" && "error" in payload
            ? (payload.error ?? "Something went wrong. Please try again.")
            : "Something went wrong. Please try again.",
      };
    }

    return {
      data: payload as T,
      error: null,
    };
  }

  function showError(code: UploadErrorCode | null, message?: string) {
    setErrorMessage(message ?? (code ? errorMessageMap[code] : null));
    setSummary(null);
    startThumbnail(null);
  }

  /** A PDF, ready to go: shown with its first page, its title suggested. */
  function acceptPdf(file: File, note?: string) {
    if (file.size > MAX_FILE_SIZE_BYTES) {
      showError("too-large");
      return;
    }

    startThumbnail(file);

    const titleSuggestion = getTitleSuggestion(file.name);

    setSummary({
      file,
      fileName: file.name,
      note,
      sizeLabel: formatFileSize(file.size),
    });
    setErrorMessage(null);

    if (title.trim().length === 0) {
      setTitle(titleSuggestion);
      setAutoFilledTitle(titleSuggestion);
    }
  }

  async function beginUpload(files: File[]) {
    const kinds = files.map(classifyFile);

    if (kinds.includes("legacy-doc")) {
      showError("legacy-doc");
      return;
    }

    if (kinds.includes("unsupported")) {
      showError("invalid-type");
      return;
    }

    if (files.length > 1 && !kinds.every((kind) => kind === "image")) {
      showError("mixed");
      return;
    }

    if (files.some((file) => file.size > MAX_SOURCE_FILE_BYTES)) {
      showError("too-large");
      return;
    }

    if (kinds[0] === "pdf") {
      acceptPdf(files[0]!);
      return;
    }

    const mode: Conversion = kinds[0] === "docx" ? "word" : "images";

    setConversion(mode);
    setErrorMessage(null);
    setSummary(null);
    startThumbnail(null);

    try {
      const converted =
        mode === "word"
          ? await docxToPdf(files[0]!, directUploadPrefix)
          : await imagesToPdf(files);

      acceptPdf(converted.file, converted.note);
    } catch (error) {
      console.error("Failed to make a PDF from the chosen file.", error);
      showError(
        null,
        error instanceof ConversionError
          ? error.message
          : "The file could not be made into a PDF. Please try again.",
      );
    } finally {
      setConversion(null);
    }
  }

  function handleFileSelection(files: File[]) {
    setIsDragActive(false);

    if (files.length === 0 || conversion) {
      return;
    }

    void beginUpload(files);
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    handleFileSelection(Array.from(event.target.files ?? []));
    event.target.value = "";
  }

  function handleRemoveFile() {
    resetSelection(true);
  }

  function handleTitleChange(event: ChangeEvent<HTMLInputElement>) {
    const nextTitle = event.target.value;
    setTitle(nextTitle);

    if (autoFilledTitle && nextTitle !== autoFilledTitle) {
      setAutoFilledTitle(null);
    }
  }

  function openFilePicker() {
    if (isCreatingDraft || conversion) {
      return;
    }

    fileInputRef.current?.click();
  }

  function handleDropzoneKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openFilePicker();
    }
  }

  async function handleContinue() {
    if (isCreatingDraft || !summary || title.trim().length === 0) {
      return;
    }

    setIsCreatingDraft(true);
    setErrorMessage(null);

    // Taken now, with the file. The file can still be removed and another
    // chosen while the draft is being created, and that one's picture must
    // not end up on this draft.
    const thumbnailForDraft = thumbnailRef.current;

    try {
      try {
        await assertPdfPreviewRenderable(summary.file);
      } catch (error) {
        console.error(
          "Failed to validate the PDF preview before draft creation.",
          error,
        );
        setErrorMessage(describePdfPreviewFailure(error));
        setIsCreatingDraft(false);
        return;
      }

      const draftInput = { file: summary.file, title: title.trim() };
      const response = directUploadPrefix
        ? await createDraftFromDirectUpload({
            ...draftInput,
            uploadPrefix: directUploadPrefix,
          })
        : await createDraftFromForm(draftInput);
      const payload = await parseResponse<CreateEnvelopeResponse>(response);

      if (!payload.data || payload.error) {
        setErrorMessage(
          payload.error ?? "Something went wrong. Please try again.",
        );

        if (response.status === 400) {
          setSummary(null);
          startThumbnail(null);
        }

        setIsCreatingDraft(false);
        return;
      }

      try {
        await cacheDraftPdfBlob(payload.data.envelopeId, summary.file);
      } catch (error) {
        console.error(
          "Failed to cache the uploaded PDF for local preview.",
          error,
        );
      }

      // Not waited for: the dashboard draws one later if this is lost.
      const createdEnvelopeId = payload.data.envelopeId;

      void thumbnailForDraft?.then((thumbnail) =>
        thumbnail
          ? uploadEnvelopeThumbnail(createdEnvelopeId, thumbnail)
          : false,
      );

      const redirectPath = payload.data.redirectPath;

      startTransition(() => {
        router.push(redirectPath);
      });
    } catch {
      setErrorMessage("Something went wrong. Please try again.");
      setIsCreatingDraft(false);
    }
  }

  const canContinue =
    !isCreatingDraft && summary != null && title.trim().length > 0;

  return (
    <div
      onDragLeave={() => setIsDragActive(false)}
      onDragOver={(event) => {
        event.preventDefault();
        if (!isCreatingDraft) {
          setIsDragActive(true);
        }
      }}
      onDrop={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();

        if (isCreatingDraft || conversion) {
          return;
        }

        handleFileSelection(Array.from(event.dataTransfer.files ?? []));
      }}
    >
      <input
        accept={ACCEPTED_FILE_TYPES}
        aria-label="Upload document"
        className="sr-only"
        multiple
        onChange={handleInputChange}
        ref={fileInputRef}
        type="file"
      />
      <UploadShellLayout
        canContinue={canContinue}
        conversion={conversion}
        errorMessage={errorMessage}
        isBusy={isCreatingDraft || conversion !== null}
        isDragActive={isDragActive}
        isSubmitting={isCreatingDraft}
        onContinue={handleContinue}
        onDropzoneKeyDown={handleDropzoneKeyDown}
        onOpenFilePicker={openFilePicker}
        onRemoveFile={handleRemoveFile}
        onTitleChange={handleTitleChange}
        previewUrl={previewUrl}
        summary={summary}
        title={title}
      />
    </div>
  );
}
