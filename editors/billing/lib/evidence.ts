import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import type {
  BillingErrorCode,
  Evidence,
  EvidenceKind,
  InvoiceSnapshot,
} from "../../../billing/protocol.js";
import { extractCandidateEvidence } from "./draftLinks.js";

/** Only v1 refs: `attachment://v1:<sha256>` (architecture; billing-api refuses others). */
const ATTACHMENT_REF_RE = /^attachment:\/\/v1:([0-9a-f]{64})$/;
const MAX_LABEL_LENGTH = 120;

export const ATTACHMENT_UNAVAILABLE_MESSAGE =
  "This file is not available to you.";

export const ATTACHMENT_TRANSIENT_ERROR_MESSAGE =
  "We couldn't load this file. Please try again in a moment.";

export type AttachmentRefString = `attachment://v1:${string}`;

export function isAttachmentRef(value: string): value is AttachmentRefString {
  return ATTACHMENT_REF_RE.test(value.trim());
}

/**
 * Switchboard refuses uploads with an empty MIME type (`file.type === ""`).
 * Per Powerhouse attachment docs (09-attachments/03), wrap unknown types
 * as `application/octet-stream` while preserving bytes and file name.
 */
export function normalizeUploadFile(file: File): File {
  if (file.type.trim().length > 0) return file;
  return new File([file], file.name || "attachment.bin", {
    type: "application/octet-stream",
    lastModified: file.lastModified,
  });
}

export function sanitizeEvidenceLabel(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  const label = cleaned.length > 0 ? cleaned : fallback;
  if (label.length <= MAX_LABEL_LENGTH) return label;
  const dot = label.lastIndexOf(".");
  if (dot > 0 && label.length - dot <= 12) {
    const ext = label.slice(dot);
    return `${label.slice(0, MAX_LABEL_LENGTH - ext.length - 1)}…${ext}`;
  }
  return `${label.slice(0, MAX_LABEL_LENGTH - 1)}…`;
}

export function evidenceKindLabel(kind: EvidenceKind): string {
  switch (kind) {
    case "baseInvoice":
      return "Base invoice";
    case "timeTrackingReport":
      return "Time tracking report";
    case "receipt":
      return "Line item receipt";
  }
}

export function formatFileSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

export type PreviewMode = "image" | "pdf" | "unsupported";

const SAFE_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

/**
 * Determine whether an attachment MIME type can be safely previewed inline.
 * Never inline-renders active document types such as `text/html` or `image/svg+xml`.
 */
export function getPreviewMode(mimeType: string | undefined): PreviewMode {
  if (!mimeType) return "unsupported";
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "application/pdf") return "pdf";
  if (SAFE_IMAGE_MIME_TYPES.has(base)) return "image";
  return "unsupported";
}

// ---------------------------------------------------------------------------
// Submit dialog evidence selection and upload plan
// ---------------------------------------------------------------------------

export interface DraftEvidenceItem {
  id: string;
  kind: EvidenceKind;
  lineItemId?: string;
  label: string;
  selected: boolean;
  /** Existing attachment reference on the draft, if any. Its bytes are read
   * from the draft's private store (ADR 0020) and uploaded on Submit. */
  existingRef?: string;
  /** The bytes behind `existingRef` are still being read from private storage. */
  loading?: boolean;
  /** Why the bytes behind `existingRef` are not available here, e.g. "File not on this device. Attach it again." */
  missingReason?: string;
  /** The ref comes from the submission this one replaces, so the organization
   * host already holds the bytes and no file is needed. */
  inherited?: boolean;
  /** Local file picked by the contributor at Submit time. */
  file: File | null;
  /** Ref returned once `file` was uploaded to the organization Switchboard in this dialog session. */
  uploadedRef?: AttachmentRefString;
}

export interface EvidenceUploadTask {
  itemId: string;
  kind: EvidenceKind;
  lineItemId?: string;
  label: string;
  file: File;
  fileName: string;
  mimeType: string;
}

export interface EvidenceUploadPlan {
  uploads: EvidenceUploadTask[];
  ready: Evidence[];
  missingFileItems: DraftEvidenceItem[];
  skippedCount: number;
}

/**
 * Every file attached to the draft, checked: by default everything on the
 * invoice is published (ADR 0020). The bytes are read from the draft's
 * private store next (`applyDraftFileReads`); until then each is loading.
 */
export function buildInitialEvidenceItems(
  state: InvoiceState,
): DraftEvidenceItem[] {
  return extractCandidateEvidence(state).map((candidate) => ({
    id: candidate.key,
    kind: candidate.kind,
    ...(candidate.lineItemId ? { lineItemId: candidate.lineItemId } : {}),
    label: candidate.label,
    selected: true,
    existingRef: candidate.ref,
    loading: true,
    file: null,
  }));
}

/** A draft file read back from private storage, or why it is missing. */
export type DraftFileReadResult =
  | { kind: "found"; file: File }
  | { kind: "missing"; reason: string };

/**
 * Applies what private storage returned for each draft file: found files stay
 * checked with their bytes; missing ones are unchecked and say why, so they
 * never block the others.
 */
export function applyDraftFileReads(
  items: readonly DraftEvidenceItem[],
  reads: ReadonlyMap<string, DraftFileReadResult>,
): DraftEvidenceItem[] {
  return items.map((item) => {
    const read = reads.get(item.id);
    if (!item.loading || !read) return item;
    if (read.kind === "found") {
      return {
        ...item,
        loading: false,
        selected: true,
        file: read.file,
        label: sanitizeEvidenceLabel(read.file.name, item.label),
      };
    }
    return {
      ...item,
      loading: false,
      selected: false,
      missingReason: read.reason,
    };
  });
}

/**
 * Partition the contributor's evidence list into:
 * - `uploads`: selected items with a picked file that still need hashing and upload;
 * - `ready`: selected items already uploaded in this dialog, or inherited from the replaced submission;
 * - `missingFileItems`: selected items with no picked file (a bare draft ref has no bytes on the organization host);
 * - `skippedCount`: unselected items that will never be uploaded or shared.
 */
export function buildEvidenceUploadPlan(
  items: readonly DraftEvidenceItem[],
): EvidenceUploadPlan {
  const uploads: EvidenceUploadTask[] = [];
  const ready: Evidence[] = [];
  const missingFileItems: DraftEvidenceItem[] = [];
  let skippedCount = 0;

  for (const item of items) {
    if (!item.selected) {
      skippedCount += 1;
      continue;
    }

    const fallbackLabel = evidenceKindLabel(item.kind);
    const label = sanitizeEvidenceLabel(
      item.label.trim() || item.file?.name || "",
      fallbackLabel,
    );

    if (item.uploadedRef && isAttachmentRef(item.uploadedRef)) {
      ready.push({
        ref: item.uploadedRef,
        kind: item.kind,
        ...(item.lineItemId ? { lineItemId: item.lineItemId } : {}),
        label,
      });
      continue;
    }

    if (item.file) {
      const normalized = normalizeUploadFile(item.file);
      uploads.push({
        itemId: item.id,
        kind: item.kind,
        ...(item.lineItemId ? { lineItemId: item.lineItemId } : {}),
        label,
        file: normalized,
        fileName: normalized.name,
        mimeType: normalized.type,
      });
      continue;
    }

    if (
      item.inherited &&
      item.existingRef &&
      isAttachmentRef(item.existingRef)
    ) {
      ready.push({
        ref: item.existingRef,
        kind: item.kind,
        ...(item.lineItemId ? { lineItemId: item.lineItemId } : {}),
        label,
      });
      continue;
    }

    missingFileItems.push(item);
  }

  return { uploads, ready, missingFileItems, skippedCount };
}

// ---------------------------------------------------------------------------
// Submit flow state machine (uploads + submit + EVIDENCE_PENDING retries)
// ---------------------------------------------------------------------------

export type UploadItemStage =
  | "queued"
  | "hashing"
  | "reserving"
  | "uploading"
  | "done"
  | "error";

export interface UploadItemProgress {
  stage: UploadItemStage;
  percent: number;
  indeterminate: boolean;
  deduped?: boolean;
  ref?: AttachmentRefString;
  error?: string;
}

export type SubmitFlowPhase =
  | "idle"
  | "uploading"
  | "upload-error"
  | "submitting"
  | "evidence-pending"
  | "evidence-pending-manual"
  | "submit-error"
  | "done";

export interface SubmitFlowState {
  phase: SubmitFlowPhase;
  items: Record<string, UploadItemProgress>;
  /** Locked once the first `submit` call runs so `EVIDENCE_PENDING` retries reuse the exact same key. */
  submissionKey: string | null;
  pendingAttempt: number;
  canAutoRetry: boolean;
  error: string | null;
  errorCode: BillingErrorCode | null;
}

/**
 * What the first `submit` call for a draft revision sent. The server holds a
 * claim for its key, so the evidence, invoice and replaced submission are
 * fixed for that revision; changing them needs a new draft revision.
 */
export interface LockedSubmission {
  submissionKey: string;
  revision: number;
  invoice: InvoiceSnapshot;
  evidence: Evidence[];
  replaces: string | null;
  changeNote?: string | null;
}

export const EVIDENCE_LOCKED_MESSAGE =
  "These files were already sent with this submission and can't be changed here. To share different files, edit the draft to create a new revision, then submit again.";

/** Key for remembering a locked submission per `(draft, revision)`. */
export function lockedSubmissionId(draftId: string, revision: number): string {
  return `${draftId}:${revision}`;
}

/** The file name to offer for a download: the label only when it carries an extension. */
export function downloadFileName(label: string): string | undefined {
  return /\.[A-Za-z0-9]{1,8}$/.test(label.trim()) ? label.trim() : undefined;
}

export type SubmitFlowEvent =
  | { type: "reset" }
  | { type: "start-upload"; itemIds: readonly string[] }
  | {
      type: "item-progress";
      itemId: string;
      stage: "hashing" | "reserving" | "uploading";
      percent: number;
      indeterminate: boolean;
    }
  | {
      type: "item-done";
      itemId: string;
      ref: AttachmentRefString;
      deduped?: boolean;
    }
  | { type: "item-error"; itemId: string; message: string }
  | { type: "upload-failed"; message: string }
  | { type: "start-submit"; submissionKey: string }
  | {
      type: "submit-evidence-pending";
      message: string;
      maxAutoRetries: number;
    }
  | {
      type: "submit-error";
      code: BillingErrorCode | null;
      message: string;
      field?: string;
    }
  | { type: "submit-success" };

export function createInitialSubmitFlowState(): SubmitFlowState {
  return {
    phase: "idle",
    items: {},
    submissionKey: null,
    pendingAttempt: 0,
    canAutoRetry: false,
    error: null,
    errorCode: null,
  };
}

export function reduceSubmitFlowState(
  state: SubmitFlowState,
  event: SubmitFlowEvent,
): SubmitFlowState {
  switch (event.type) {
    case "reset":
      return createInitialSubmitFlowState();

    case "start-upload": {
      const items: Record<string, UploadItemProgress> = { ...state.items };
      for (const id of event.itemIds) {
        items[id] = {
          stage: "queued",
          percent: 0,
          indeterminate: true,
        };
      }
      return {
        ...state,
        phase: "uploading",
        items,
        error: null,
        errorCode: null,
      };
    }

    case "item-progress":
      return {
        ...state,
        items: {
          ...state.items,
          [event.itemId]: {
            stage: event.stage,
            percent: Math.max(0, Math.min(100, Math.round(event.percent))),
            indeterminate: event.indeterminate,
          },
        },
      };

    case "item-done":
      return {
        ...state,
        items: {
          ...state.items,
          [event.itemId]: {
            stage: "done",
            percent: 100,
            indeterminate: false,
            deduped: event.deduped,
            ref: event.ref,
          },
        },
      };

    case "item-error":
      return {
        ...state,
        items: {
          ...state.items,
          [event.itemId]: {
            stage: "error",
            percent:
              (state.items[event.itemId] as UploadItemProgress | undefined)
                ?.percent ?? 0,
            indeterminate: false,
            error: event.message,
          },
        },
      };

    case "upload-failed":
      return {
        ...state,
        phase: "upload-error",
        error: event.message,
        errorCode: null,
      };

    case "start-submit":
      return {
        ...state,
        phase: "submitting",
        submissionKey: state.submissionKey ?? event.submissionKey,
        error: null,
        errorCode: null,
      };

    case "submit-evidence-pending": {
      const nextAttempt = state.pendingAttempt + 1;
      const canAutoRetry = nextAttempt < event.maxAutoRetries;
      return {
        ...state,
        phase: canAutoRetry ? "evidence-pending" : "evidence-pending-manual",
        pendingAttempt: nextAttempt,
        canAutoRetry,
        error: event.message,
        errorCode: "EVIDENCE_PENDING",
      };
    }

    case "submit-error":
      return {
        ...state,
        phase: "submit-error",
        canAutoRetry: false,
        error: event.field
          ? `${event.message} (${event.field})`
          : event.message,
        errorCode: event.code,
      };

    case "submit-success":
      return {
        ...state,
        phase: "done",
        canAutoRetry: false,
        error: null,
        errorCode: null,
      };
  }
}

// ---------------------------------------------------------------------------
// Submission detail: download eligibility & refusal error mapping
// ---------------------------------------------------------------------------

export type DownloadEligibility =
  | {
      eligible: true;
      documentId: string;
      ref: AttachmentRefString;
    }
  | {
      eligible: false;
      reason: "missing-document-id" | "no-client" | "invalid-ref";
      message: string;
    };

export function getEvidenceDownloadEligibility(input: {
  documentId: string | null | undefined;
  ref: string;
  hasAttachmentClient: boolean;
}): DownloadEligibility {
  const docId = input.documentId?.trim() ?? "";
  if (!docId) {
    return {
      eligible: false,
      reason: "missing-document-id",
      message: "You can download the files once this invoice is published.",
    };
  }
  if (!isAttachmentRef(input.ref)) {
    return {
      eligible: false,
      reason: "invalid-ref",
      message: "This file reference cannot be opened.",
    };
  }
  if (!input.hasAttachmentClient) {
    return {
      eligible: false,
      reason: "no-client",
      message:
        "You can download or preview shared files once this drive is connected to your organization.",
    };
  }
  return {
    eligible: true,
    documentId: docId,
    ref: input.ref.trim() as AttachmentRefString,
  };
}

/**
 * Map any attachment download or preview error to a safe user-facing message.
 * Per Powerhouse attachment docs (09-attachments/04), check errors by `name`
 * rather than `instanceof`. Every refusal, missing ref, pending ref, or auth
 * denial renders the exact same "not available to you" copy without revealing
 * whether the file exists.
 */
export function mapAttachmentReadError(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const err = error as { name?: unknown; status?: unknown };
    const name = typeof err.name === "string" ? err.name : "";
    const status = typeof err.status === "number" ? err.status : undefined;

    if (
      name === "AttachmentNotFound" ||
      name === "AttachmentPending" ||
      name === "InvalidAttachmentRef" ||
      name === "AttachmentAccessUnavailable"
    ) {
      return ATTACHMENT_UNAVAILABLE_MESSAGE;
    }

    if (
      name === "AttachmentTransferError" &&
      (status === 401 || status === 403 || status === 404)
    ) {
      return ATTACHMENT_UNAVAILABLE_MESSAGE;
    }

    if (status === 401 || status === 403 || status === 404) {
      return ATTACHMENT_UNAVAILABLE_MESSAGE;
    }
  }

  console.error("Couldn't load a file:", error);
  return ATTACHMENT_TRANSIENT_ERROR_MESSAGE;
}
