import type {
  InvoiceLineItem,
  InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import type {
  Evidence,
  EvidenceKind,
  InvoiceSnapshot,
} from "../../../billing/protocol.js";
import type { DraftSubmissionLink } from "../types.js";

const STORAGE_PREFIX = "billing:draft-links:v1";

function storageKey(driveId: string, address: string): string {
  return `${STORAGE_PREFIX}:${driveId}:${address.toLowerCase()}`;
}

function isDraftSubmissionLink(value: unknown): value is DraftSubmissionLink {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.draftId === "string" &&
    typeof v.submissionId === "string" &&
    typeof v.submissionKey === "string" &&
    typeof v.submittedAt === "string" &&
    typeof v.revision === "number"
  );
}

/**
 * Load per-(driveId, address) private links mapping draft ids to published submission ids.
 */
export function loadDraftLinks(
  driveId: string,
  address: string,
): Map<string, DraftSubmissionLink> {
  const result = new Map<string, DraftSubmissionLink>();
  if (typeof window === "undefined" || !driveId || !address) return result;
  try {
    const raw = window.localStorage.getItem(storageKey(driveId, address));
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return result;
    for (const item of parsed) {
      if (isDraftSubmissionLink(item)) {
        result.set(item.draftId, item);
      }
    }
  } catch {
    // Ignore unreadable storage and start clean
  }
  return result;
}

export function saveDraftLink(
  driveId: string,
  address: string,
  link: DraftSubmissionLink,
): Map<string, DraftSubmissionLink> {
  const map = loadDraftLinks(driveId, address);
  map.set(link.draftId, link);
  if (typeof window !== "undefined" && driveId && address) {
    try {
      window.localStorage.setItem(
        storageKey(driveId, address),
        JSON.stringify(Array.from(map.values())),
      );
    } catch {
      // Best-effort local persistence
    }
  }
  return map;
}

export interface CandidateEvidenceItem {
  key: string;
  ref: string;
  kind: EvidenceKind;
  lineItemId?: string;
  label: string;
  defaultSelected: boolean;
}

/**
 * Extract all attachment references present on a draft invoice so the contributor
 * can explicitly review and choose which files to share with finance.
 */
export function extractCandidateEvidence(
  state: InvoiceState,
): CandidateEvidenceItem[] {
  const items: CandidateEvidenceItem[] = [];

  if (state.baseInvoice) {
    items.push({
      key: `base:${state.baseInvoice}`,
      ref: state.baseInvoice,
      kind: "baseInvoice",
      label: "Base invoice PDF",
      defaultSelected: true,
    });
  }

  if (state.timeTrackingReport) {
    items.push({
      key: `time:${state.timeTrackingReport}`,
      ref: state.timeTrackingReport,
      kind: "timeTrackingReport",
      label: "Time tracking report",
      defaultSelected: false,
    });
  }

  for (const [idx, line] of state.lineItems.entries()) {
    for (const [rIdx, receipt] of line.receipts.entries()) {
      items.push({
        key: `receipt:${line.id}:${rIdx}:${receipt}`,
        ref: receipt,
        kind: "receipt",
        lineItemId: line.id,
        label: `Line ${idx + 1} receipt${line.description ? ` (${line.description.slice(0, 32)})` : ""}`,
        defaultSelected: false,
      });
    }
  }

  return items;
}

/**
 * Construct an allow-listed InvoiceSnapshot and Evidence array from a private draft.
 * Strictly strips private notes, exported metadata, draft status, payments,
 * rejections, and any attachment ref the contributor did not explicitly select.
 */
export function buildSubmissionPayload(
  state: InvoiceState,
  selectedEvidence: readonly Evidence[],
): { invoice: InvoiceSnapshot; evidence: Evidence[] } {
  const baseEvidence = selectedEvidence.find((e) => e.kind === "baseInvoice");
  const timeEvidence = selectedEvidence.find(
    (e) => e.kind === "timeTrackingReport",
  );
  const receiptsByLineId = new Map<string, InvoiceLineItem["receipts"]>();
  for (const ev of selectedEvidence) {
    if (
      ev.kind === "receipt" &&
      ev.lineItemId &&
      /^attachment:\/\/v\d+:[0-9a-f]{64}$/.test(ev.ref)
    ) {
      const ref = ev.ref as InvoiceLineItem["receipts"][number];
      const existing = receiptsByLineId.get(ev.lineItemId);
      if (existing) existing.push(ref);
      else receiptsByLineId.set(ev.lineItemId, [ref]);
    }
  }

  const invoice: InvoiceSnapshot = {
    invoiceNo: state.invoiceNo.trim(),
    dateIssued: state.dateIssued ?? new Date().toISOString().slice(0, 10),
    dateDue: state.dateDue ?? null,
    dateDelivered: state.dateDelivered ?? null,
    issuer: state.issuer,
    payer: state.payer,
    currency: (state.currency || "USD").trim().toUpperCase(),
    lineItems: state.lineItems.map((line) => ({
      ...line,
      receipts: receiptsByLineId.get(line.id) ?? [],
    })),
    invoiceTags: state.invoiceTags,
    baseInvoice: baseEvidence ? baseEvidence.ref : null,
    timeTrackingReport: timeEvidence ? timeEvidence.ref : null,
  };

  return {
    invoice,
    evidence: [...selectedEvidence],
  };
}

/**
 * Deterministic, preimage-resistant SHA-256 idempotency key per `(draftId, revision)`.
 * Never embeds private URLs, clear-text draft ids, or private notes.
 * Re-submitting the same draft revision with identical content returns `duplicate: true`,
 * while submitting conflicting content for the same revision triggers `IDEMPOTENCY_CONFLICT`.
 */
export async function computeSubmissionKey(params: {
  draftId: string;
  revision: number;
}): Promise<string> {
  const input = `billing:submission:v1:${params.draftId}:${params.revision}`;
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sub-${hex}`;
}
