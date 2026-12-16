/**
 * Pure helpers for submitting a private draft: the evidence it can share, the
 * allow-listed payload, and its submission key. The links from drafts to
 * submissions live in the private index document (editors/billing/private,
 * ticket 10), not here.
 */
import type {
  InvoiceLineItem,
  InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import type {
  Evidence,
  EvidenceKind,
  InvoiceSnapshot,
} from "../../../billing/protocol.js";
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
 * A party as it is submitted: the wallet without its `rpc` URL, which often
 * carries the contributor's API key and which the organization never needs
 * (14 M3). The draft itself is not changed.
 */
function publishedParty(
  party: InvoiceState["issuer"],
): InvoiceSnapshot["issuer"] {
  const routing = party.paymentRouting;
  if (!routing?.wallet) return party;
  const { rpc: _rpc, ...wallet } = routing.wallet;
  return { ...party, paymentRouting: { ...routing, wallet } };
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
    issuer: publishedParty(state.issuer),
    payer: publishedParty(state.payer),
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
 * A correction (`replaces` = the returned submission id, ADR 0007) is a different
 * submission from the original, so the id it replaces is part of its key; a retry
 * of the same correction still gets the same key. Without `replaces` the key is
 * the original format, so existing keys keep matching.
 */
export async function computeSubmissionKey(params: {
  draftId: string;
  revision: number;
  replaces?: string | null;
}): Promise<string> {
  const replaces = params.replaces?.trim();
  const input =
    `billing:submission:v1:${params.draftId}:${params.revision}` +
    (replaces ? `:replaces:${replaces}` : "");
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sub-${hex}`;
}
