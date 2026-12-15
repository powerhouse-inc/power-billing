import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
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
  const selectedRefs = new Set(selectedEvidence.map((e) => e.ref));
  const hasBase = selectedEvidence.some((e) => e.kind === "baseInvoice");
  const hasTime = selectedEvidence.some((e) => e.kind === "timeTrackingReport");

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
      receipts: line.receipts.filter((ref) => selectedRefs.has(ref)),
    })),
    invoiceTags: state.invoiceTags,
    baseInvoice:
      hasBase && state.baseInvoice && selectedRefs.has(state.baseInvoice)
        ? state.baseInvoice
        : null,
    timeTrackingReport:
      hasTime &&
      state.timeTrackingReport &&
      selectedRefs.has(state.timeTrackingReport)
        ? state.timeTrackingReport
        : null,
  };

  return {
    invoice,
    evidence: [...selectedEvidence],
  };
}

/**
 * Deterministic, stable opaque idempotency key for a draft revision + content payload.
 * Never embeds private URLs, private draft ids in clear text, or private notes.
 */
export function computeSubmissionKey(params: {
  draftId: string;
  invoice: InvoiceSnapshot;
  evidence: readonly Evidence[];
  replaces?: string | null;
}): string {
  const canonical = JSON.stringify({
    d: params.draftId,
    r: params.replaces ?? null,
    i: params.invoice,
    e: params.evidence,
  });
  // Four independent 32-bit FNV-1a lanes -> 128-bit opaque hex key (no clear-text draftId)
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + (i & 0xff)), 0x01000193);
    h3 = Math.imul(h3 ^ (ch ^ ((i * 7) & 0xff)), 0x01000193);
    h4 = Math.imul(h4 ^ (ch + ((i * 13) & 0xff)), 0x01000193);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `sub-${hex(h1)}${hex(h2)}${hex(h3)}${hex(h4)}`;
}
