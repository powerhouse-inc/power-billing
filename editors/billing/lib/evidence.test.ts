import { describe, expect, it } from "vitest";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import type { Evidence } from "../../../billing/protocol.js";
import { buildSubmissionPayload } from "./draftLinks.js";
import {
  ATTACHMENT_UNAVAILABLE_MESSAGE,
  buildEvidenceUploadPlan,
  applyDraftFileReads,
  buildInitialEvidenceItems,
  createInitialSubmitFlowState,
  downloadFileName,
  evidenceKindLabel,
  formatFileSize,
  getEvidenceDownloadEligibility,
  getPreviewMode,
  isAttachmentRef,
  lockedSubmissionId,
  mapAttachmentReadError,
  normalizeUploadFile,
  reduceSubmitFlowState,
} from "./evidence.js";
import type { DraftEvidenceItem } from "./evidence.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const REF_A = `attachment://v1:${HASH_A}` as const;
const REF_B = `attachment://v1:${HASH_B}` as const;

function makeLegalEntity(name: string): InvoiceState["issuer"] {
  return {
    id: null,
    name,
    address: null,
    contactInfo: null,
    paymentRouting: null,
    country: null,
  };
}

function makeInvoiceState(overrides?: Partial<InvoiceState>): InvoiceState {
  return {
    status: "DRAFT",
    invoiceNo: "INV-07G-1",
    dateIssued: "2026-12-15",
    dateDue: null,
    dateDelivered: null,
    issuer: makeLegalEntity("Alice Consulting"),
    payer: makeLegalEntity("Powerhouse"),
    currency: "USD",
    lineItems: [
      {
        id: "line-1",
        description: "Design systems work",
        quantity: 10,
        currency: "USD",
        taxPercent: 0,
        unitPriceTaxExcl: 200,
        unitPriceTaxIncl: 200,
        totalPriceTaxExcl: 2000,
        totalPriceTaxIncl: 2000,
        lineItemTag: [],
        receipts: [],
      },
      {
        id: "line-2",
        description: "Travel expenses",
        quantity: 1,
        currency: "USD",
        taxPercent: 0,
        unitPriceTaxExcl: 350,
        unitPriceTaxIncl: 350,
        totalPriceTaxExcl: 350,
        totalPriceTaxIncl: 350,
        lineItemTag: [],
        receipts: [],
      },
    ],
    totalPriceTaxExcl: 2350,
    totalPriceTaxIncl: 2350,
    notes: "Private contributor note",
    rejections: [],
    payments: [],
    payAfter: null,
    invoiceTags: [],
    exported: { timestamp: null, exportedLineItems: [] },
    closureReason: null,
    baseInvoice: null,
    timeTrackingReport: null,
    ...overrides,
  };
}

function makeFile(name: string, content: string, type: string): File {
  return new File([content], name, { type });
}

describe("evidence helpers", () => {
  it("validates attachment://v1:<64-hex> refs strictly (23 B6)", () => {
    expect(isAttachmentRef(REF_A)).toBe(true);
    expect(isAttachmentRef(`attachment://v2:${HASH_B}`)).toBe(false);
    expect(isAttachmentRef(`attachment://v0:${HASH_B}`)).toBe(false);
    expect(isAttachmentRef(`attachment://v10:${HASH_B}`)).toBe(false);
    expect(isAttachmentRef("attachment://v1:short")).toBe(false);
    expect(isAttachmentRef(`attachment://v1:${"G".repeat(64)}`)).toBe(false);
    expect(isAttachmentRef("https://example.com/file.pdf")).toBe(false);
    expect(isAttachmentRef("")).toBe(false);
  });

  it("normalizes files without a MIME type to application/octet-stream", () => {
    const unknown = makeFile("receipt.bin", "bytes", "");
    const normalized = normalizeUploadFile(unknown);
    expect(normalized.type).toBe("application/octet-stream");
    expect(normalized.name).toBe("receipt.bin");

    const pdf = makeFile("invoice.pdf", "%PDF-1.7", "application/pdf");
    expect(normalizeUploadFile(pdf)).toBe(pdf);
  });

  it("formats evidence kind labels and file sizes in plain language", () => {
    expect(evidenceKindLabel("baseInvoice")).toBe("Base invoice");
    expect(evidenceKindLabel("timeTrackingReport")).toBe(
      "Time tracking report",
    );
    expect(evidenceKindLabel("receipt")).toBe("Line item receipt");

    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(2 * 1024 * 1024)).toBe("2.0 MB");
  });

  it("classifies previewable MIME types safely (never inline-renders HTML or SVG)", () => {
    expect(getPreviewMode("application/pdf")).toBe("pdf");
    expect(getPreviewMode("image/png")).toBe("image");
    expect(getPreviewMode("image/jpeg")).toBe("image");
    expect(getPreviewMode("image/webp")).toBe("image");
    expect(getPreviewMode("image/svg+xml")).toBe("unsupported");
    expect(getPreviewMode("text/html")).toBe("unsupported");
    expect(getPreviewMode("application/octet-stream")).toBe("unsupported");
    expect(getPreviewMode(undefined)).toBe("unsupported");
  });
});

describe("buildInitialEvidenceItems and buildEvidenceUploadPlan", () => {
  it("builds initial evidence items from existing draft candidate refs", () => {
    const state = makeInvoiceState({
      baseInvoice: REF_A,
      timeTrackingReport: REF_B,
    });
    const items = buildInitialEvidenceItems(state);
    expect(items).toHaveLength(2);
    // Every file attached to the invoice is checked by default (ADR 0020);
    // its bytes are read from the draft's private store next.
    expect(items[0]).toMatchObject({
      kind: "baseInvoice",
      existingRef: REF_A,
      selected: true,
      loading: true,
      file: null,
    });
    expect(items[1]).toMatchObject({
      kind: "timeTrackingReport",
      existingRef: REF_B,
      selected: true,
      loading: true,
      file: null,
    });
  });

  it("keeps found draft files checked with their bytes and unchecks missing ones (ADR 0020)", () => {
    const state = makeInvoiceState({
      baseInvoice: REF_A,
      timeTrackingReport: REF_B,
    });
    const items = buildInitialEvidenceItems(state);
    const pdf = makeFile("Invoice-07G.pdf", "%PDF-1.7", "application/pdf");
    const read = applyDraftFileReads(
      items,
      new Map([
        [items[0].id, { kind: "found" as const, file: pdf }],
        [
          items[1].id,
          {
            kind: "missing" as const,
            reason: "File not on this device. Attach it again.",
          },
        ],
      ]),
    );
    expect(read[0]).toMatchObject({
      selected: true,
      loading: false,
      file: pdf,
      label: "Invoice-07G.pdf",
    });
    expect(read[1]).toMatchObject({
      selected: false,
      loading: false,
      file: null,
      missingReason: "File not on this device. Attach it again.",
    });
    const plan = buildEvidenceUploadPlan(read);
    expect(plan.uploads.map((u) => u.itemId)).toEqual([items[0].id]);
    expect(plan.missingFileItems).toEqual([]);
    expect(plan.skippedCount).toBe(1);
    // Items already resolved, or without a read, are left as they are.
    expect(applyDraftFileReads(read, new Map())).toEqual(read);
  });

  it("builds the upload list strictly from selected items with files and excludes unselected items", () => {
    const pdf = makeFile("Invoice-07G.pdf", "%PDF-1.7", "application/pdf");
    const csv = makeFile("hours.csv", "day,hours\nMon,8", "");
    const receipt = makeFile("flight.png", "png-bytes", "image/png");

    const items: DraftEvidenceItem[] = [
      {
        id: "slot-base",
        kind: "baseInvoice",
        label: "Invoice-07G.pdf",
        selected: true,
        file: pdf,
      },
      {
        id: "slot-time",
        kind: "timeTrackingReport",
        label: "hours.csv",
        selected: false,
        file: csv,
      },
      {
        id: "slot-receipt-1",
        kind: "receipt",
        lineItemId: "line-2",
        label: "flight.png",
        selected: true,
        file: receipt,
      },
    ];

    const plan = buildEvidenceUploadPlan(items);
    expect(plan.uploads).toHaveLength(2);
    expect(plan.uploads[0]).toMatchObject({
      itemId: "slot-base",
      kind: "baseInvoice",
      label: "Invoice-07G.pdf",
      mimeType: "application/pdf",
    });
    expect(plan.uploads[1]).toMatchObject({
      itemId: "slot-receipt-1",
      kind: "receipt",
      lineItemId: "line-2",
      label: "flight.png",
      mimeType: "image/png",
    });
    expect(plan.ready).toEqual([]);
    expect(plan.missingFileItems).toEqual([]);
    expect(plan.skippedCount).toBe(1);
  });

  it("reuses already-uploaded refs and refs inherited from the replaced submission, never a bare draft ref", () => {
    const items: DraftEvidenceItem[] = [
      {
        id: "cand-1",
        kind: "baseInvoice",
        label: "Base invoice PDF",
        selected: true,
        existingRef: REF_A,
        inherited: true,
        file: null,
      },
      {
        id: "bare-draft-ref",
        kind: "timeTrackingReport",
        label: "Time tracking report",
        selected: true,
        existingRef: REF_B,
        file: null,
      },
      {
        id: "cand-2",
        kind: "receipt",
        lineItemId: "line-1",
        label: "Uploaded receipt",
        selected: true,
        file: makeFile("r.pdf", "pdf", "application/pdf"),
        uploadedRef: REF_B,
      },
    ];

    const plan = buildEvidenceUploadPlan(items);
    expect(plan.uploads).toEqual([]);
    expect(plan.ready).toEqual([
      { ref: REF_A, kind: "baseInvoice", label: "Base invoice PDF" },
      {
        ref: REF_B,
        kind: "receipt",
        lineItemId: "line-1",
        label: "Uploaded receipt",
      },
    ]);
    expect(plan.missingFileItems.map((i) => i.id)).toEqual(["bare-draft-ref"]);
  });

  it("flags selected items that have neither a picked file nor a valid attachment ref", () => {
    const items: DraftEvidenceItem[] = [
      {
        id: "bad-1",
        kind: "baseInvoice",
        label: "Broken ref",
        selected: true,
        existingRef: "https://not-an-attachment.example/a.pdf",
        file: null,
      },
      {
        id: "empty-1",
        kind: "timeTrackingReport",
        label: "Time tracking report",
        selected: true,
        file: null,
      },
    ];

    const plan = buildEvidenceUploadPlan(items);
    expect(plan.uploads).toEqual([]);
    expect(plan.ready).toEqual([]);
    expect(plan.missingFileItems).toHaveLength(2);
  });

  it("truncates overly long file labels to the 120-character protocol limit", () => {
    const longName = `${"a".repeat(140)}.pdf`;
    const items: DraftEvidenceItem[] = [
      {
        id: "long-1",
        kind: "baseInvoice",
        label: longName,
        selected: true,
        file: makeFile(longName, "pdf", "application/pdf"),
      },
    ];

    const plan = buildEvidenceUploadPlan(items);
    expect(plan.uploads[0]?.label.length).toBeLessThanOrEqual(120);
  });
});

describe("buildSubmissionPayload with newly uploaded evidence", () => {
  it("populates snapshot attachment refs from uploaded evidence even when draft had none", () => {
    const state = makeInvoiceState();
    const evidence: Evidence[] = [
      { ref: REF_A, kind: "baseInvoice", label: "Invoice.pdf" },
      {
        ref: REF_B,
        kind: "receipt",
        lineItemId: "line-2",
        label: "Flight.png",
      },
    ];

    const payload = buildSubmissionPayload(state, evidence);
    expect(payload.invoice.baseInvoice).toBe(REF_A);
    expect(payload.invoice.timeTrackingReport).toBeNull();
    expect(payload.invoice.lineItems[0]?.receipts).toEqual([]);
    expect(payload.invoice.lineItems[1]?.receipts).toEqual([REF_B]);
    expect(payload.evidence).toEqual(evidence);
  });
});

describe("reduceSubmitFlowState (uploads, submit, and EVIDENCE_PENDING retry)", () => {
  it("tracks per-file upload progress, dedup, and errors", () => {
    let flow = createInitialSubmitFlowState();

    flow = reduceSubmitFlowState(flow, {
      type: "start-upload",
      itemIds: ["a", "b"],
    });
    expect(flow.phase).toBe("uploading");
    expect(flow.items.a.stage).toBe("queued");
    expect(flow.items.b.stage).toBe("queued");

    flow = reduceSubmitFlowState(flow, {
      type: "item-progress",
      itemId: "a",
      stage: "uploading",
      percent: 45,
      indeterminate: false,
    });
    expect(flow.items.a).toMatchObject({
      stage: "uploading",
      percent: 45,
      indeterminate: false,
    });

    flow = reduceSubmitFlowState(flow, {
      type: "item-done",
      itemId: "a",
      ref: REF_A,
      deduped: true,
    });
    expect(flow.items.a).toMatchObject({
      stage: "done",
      percent: 100,
      ref: REF_A,
      deduped: true,
    });

    flow = reduceSubmitFlowState(flow, {
      type: "item-error",
      itemId: "b",
      message: "Upload exceeded maximum size.",
    });
    expect(flow.items.b).toMatchObject({
      stage: "error",
      error: "Upload exceeded maximum size.",
    });

    flow = reduceSubmitFlowState(flow, {
      type: "upload-failed",
      message: "One or more evidence files could not be uploaded.",
    });
    expect(flow.phase).toBe("upload-error");
    expect(flow.error).toContain("could not be uploaded");
  });

  it("keeps the dialog open on EVIDENCE_PENDING and preserves the exact same submissionKey across retries", () => {
    let flow = createInitialSubmitFlowState();
    const key = "sub-deadbeef1234";

    flow = reduceSubmitFlowState(flow, {
      type: "start-submit",
      submissionKey: key,
    });
    expect(flow.phase).toBe("submitting");
    expect(flow.submissionKey).toBe(key);
    expect(flow.pendingAttempt).toBe(0);

    // Attempt 1 -> EVIDENCE_PENDING: schedules auto retry #1 with the same key
    flow = reduceSubmitFlowState(flow, {
      type: "submit-evidence-pending",
      message: "Evidence file is still finishing on the server.",
      maxAutoRetries: 2,
    });
    expect(flow.phase).toBe("evidence-pending");
    expect(flow.submissionKey).toBe(key);
    expect(flow.pendingAttempt).toBe(1);
    expect(flow.canAutoRetry).toBe(true);

    // Retry with same key
    flow = reduceSubmitFlowState(flow, {
      type: "start-submit",
      submissionKey: key,
    });
    expect(flow.phase).toBe("submitting");
    expect(flow.submissionKey).toBe(key);

    // Attempt 2 -> EVIDENCE_PENDING again: auto retries exhausted, stays open for manual retry with same key
    flow = reduceSubmitFlowState(flow, {
      type: "submit-evidence-pending",
      message: "Evidence file is still finishing on the server.",
      maxAutoRetries: 2,
    });
    expect(flow.phase).toBe("evidence-pending-manual");
    expect(flow.submissionKey).toBe(key);
    expect(flow.pendingAttempt).toBe(2);
    expect(flow.canAutoRetry).toBe(false);

    // Final retry succeeds
    flow = reduceSubmitFlowState(flow, { type: "submit-success" });
    expect(flow.phase).toBe("done");
    expect(flow.error).toBeNull();
  });

  it("maps non-pending submit errors cleanly with optional field path", () => {
    let flow = createInitialSubmitFlowState();
    flow = reduceSubmitFlowState(flow, {
      type: "start-submit",
      submissionKey: "sub-abc",
    });
    flow = reduceSubmitFlowState(flow, {
      type: "submit-error",
      code: "INVALID_INPUT",
      message: "Evidence reference is already used by another contributor.",
      field: "evidence.0.ref",
    });
    expect(flow.phase).toBe("submit-error");
    expect(flow.error).toBe(
      "Evidence reference is already used by another contributor. (evidence.0.ref)",
    );
    expect(flow.errorCode).toBe("INVALID_INPUT");
  });
});

describe("getEvidenceDownloadEligibility", () => {
  it("allows download when documentId, valid attachment ref, and attachment client are present", () => {
    expect(
      getEvidenceDownloadEligibility({
        documentId: "inv-doc-42",
        ref: REF_A,
        hasAttachmentClient: true,
      }),
    ).toEqual({
      eligible: true,
      documentId: "inv-doc-42",
      ref: REF_A,
    });
  });

  it("refuses download when detail.documentId is null or blank", () => {
    const resNull = getEvidenceDownloadEligibility({
      documentId: null,
      ref: REF_A,
      hasAttachmentClient: true,
    });
    expect(resNull.eligible).toBe(false);
    if (!resNull.eligible) {
      expect(resNull.reason).toBe("missing-document-id");
    }

    const resBlank = getEvidenceDownloadEligibility({
      documentId: "   ",
      ref: REF_A,
      hasAttachmentClient: true,
    });
    expect(resBlank.eligible).toBe(false);
    if (!resBlank.eligible) {
      expect(resBlank.reason).toBe("missing-document-id");
    }
  });

  it("refuses download when attachment client is unavailable or ref is invalid", () => {
    const noClient = getEvidenceDownloadEligibility({
      documentId: "inv-doc-42",
      ref: REF_A,
      hasAttachmentClient: false,
    });
    expect(noClient.eligible).toBe(false);
    if (!noClient.eligible) {
      expect(noClient.reason).toBe("no-client");
    }

    const badRef = getEvidenceDownloadEligibility({
      documentId: "inv-doc-42",
      ref: "not-a-ref",
      hasAttachmentClient: true,
    });
    expect(badRef.eligible).toBe(false);
    if (!badRef.eligible) {
      expect(badRef.reason).toBe("invalid-ref");
    }
  });
});

describe("mapAttachmentReadError", () => {
  it('shows "not available to you" for AttachmentNotFound, AttachmentPending, and HTTP 401/403/404 without revealing existence', () => {
    const notFound = Object.assign(new Error("Attachment not found: abc"), {
      name: "AttachmentNotFound",
    });
    expect(mapAttachmentReadError(notFound)).toBe(
      ATTACHMENT_UNAVAILABLE_MESSAGE,
    );
    expect(mapAttachmentReadError(notFound)).toMatch(/not available to you/i);
    expect(mapAttachmentReadError(notFound)).not.toMatch(/not found|exist/i);

    const pending = Object.assign(new Error("Attachment pending"), {
      name: "AttachmentPending",
    });
    expect(mapAttachmentReadError(pending)).toBe(
      ATTACHMENT_UNAVAILABLE_MESSAGE,
    );

    const status403 = Object.assign(new Error("transfer failed"), {
      name: "AttachmentTransferError",
      status: 403,
    });
    expect(mapAttachmentReadError(status403)).toBe(
      ATTACHMENT_UNAVAILABLE_MESSAGE,
    );

    const status404 = Object.assign(new Error("transfer failed"), {
      name: "AttachmentTransferError",
      status: 404,
    });
    expect(mapAttachmentReadError(status404)).toBe(
      ATTACHMENT_UNAVAILABLE_MESSAGE,
    );

    const status401 = Object.assign(new Error("transfer failed"), {
      name: "AttachmentTransferError",
      status: 401,
    });
    expect(mapAttachmentReadError(status401)).toBe(
      ATTACHMENT_UNAVAILABLE_MESSAGE,
    );
  });

  it("maps transient transport failures to a safe retry message without leaking URLs or tokens", () => {
    const status503 = Object.assign(new Error("transfer failed"), {
      name: "AttachmentTransferError",
      status: 503,
    });
    expect(mapAttachmentReadError(status503)).not.toContain("503");
    expect(mapAttachmentReadError(status503)).toMatch(/try again/i);

    const network = new TypeError("Failed to fetch https://secret.example");
    expect(mapAttachmentReadError(network)).not.toContain("secret.example");
  });
});

describe("evidence lock helpers", () => {
  it("keys a locked submission per draft revision", () => {
    expect(lockedSubmissionId("d1", 3)).toBe("d1:3");
    expect(lockedSubmissionId("d1", 3)).not.toBe(lockedSubmissionId("d1", 4));
  });

  it("offers a download name only when the label has an extension", () => {
    expect(downloadFileName("Invoice.pdf")).toBe("Invoice.pdf");
    expect(downloadFileName("Base invoice PDF")).toBeUndefined();
  });
});
