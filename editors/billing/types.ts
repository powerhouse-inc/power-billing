import type {
  InvoiceDocument,
  InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import type {
  Party,
  Role,
  SubmissionAction,
  SubmissionDetail,
  SubmissionSummary,
} from "../../billing/protocol.js";
import type { Stage } from "./vocabulary.js";
import type { DraftLocation } from "./private/workspace.js";

export type BillingPage =
  | "My invoices"
  | "Drafts"
  | "Outstanding"
  | "Receipts"
  | "Review"
  | "Payments"
  | "Set up"
  | "Settings";

export type EntryScope = "contributor" | "review" | "payments";

interface BillingEntryBase {
  /** Stable React/lookup key scoped by origin and id, e.g. `draft:<id>` or `sub:<id>`. */
  key: string;
  /** Draft document id or organization submission id. */
  id: string;
  /** Display invoice number (e.g. "INV-008" or "Untitled draft"). */
  invoiceNo: string;
  /** Contributor display name (from org submission or current user). */
  contributorName: string;
  /** Contributor address (lowercase 0x...). */
  contributorAddress: string;
  /** Organization / payer display name. */
  organizationName: string;
  /** Primary work description (first line item description or document title). */
  description: string;
  /** Total amount including tax in major currency units. */
  amount: number;
  /** Currency code (e.g. USD, EUR, USDC). */
  currency: string;
  /** ISO date string for sorting and display. */
  dateIso: string;
  status: Stage;
  /** Explicit storage location label (e.g. "This device", "Personal Switchboard", or org name). */
  locationLabel: string;
  /** Rejection details if returned. */
  rejection: { reason: string; final: boolean } | null;
}

export interface DraftBillingEntry extends BillingEntryBase {
  kind: "draft";
  isPrivate: true;
  scope: "contributor";
  draftDoc: InvoiceDocument;
  /** Where the private draft is kept; absent when not known. */
  location?: DraftLocation;
  linkedSubmissionId: string | null;
  /** The linked submission when it is in the contributor's own list, else null. */
  linkedSubmission: SubmissionSummary | null;
  /**
   * True while the draft still has work to do: never submitted, or its
   * submission was returned for correction (not rejected for good), or the
   * submission is unknown. False once it is submitted and live or decided.
   */
  needsWork: boolean;
}

export interface SubmissionBillingEntry extends BillingEntryBase {
  kind: "submission";
  isPrivate: false;
  scope: EntryScope;
  submission: SubmissionSummary;
  can: SubmissionAction[];
}

/**
 * Discriminated union representing either a private draft or an organization submission.
 */
export type BillingEntry = DraftBillingEntry | SubmissionBillingEntry;

/**
 * Local binding stored per (driveId, address) linking a private draft id
 * to the organization submission id created from it.
 */
export interface DraftSubmissionLink {
  draftId: string;
  submissionId: string;
  submissionKey: string;
  submittedAt: string;
  revision: number;
}

/** A published party as the invoice model types it: no wallet `rpc` (14 M3). */
function asInvoiceParty(party: Party): InvoiceState["issuer"] {
  const routing = party.paymentRouting;
  return {
    ...party,
    paymentRouting: routing
      ? {
          ...routing,
          wallet: routing.wallet ? { ...routing.wallet, rpc: null } : null,
        }
      : null,
  };
}

/**
 * Build a complete InvoiceState from a server SubmissionDetail so it can be
 * rendered with `<PublishedInvoice state={state} />`.
 */
export function submissionDetailToInvoiceState(
  detail: SubmissionDetail,
): InvoiceState {
  return {
    status: detail.status,
    invoiceNo: detail.invoice.invoiceNo,
    dateIssued: detail.invoice.dateIssued ?? detail.submittedAt,
    dateDue: detail.invoice.dateDue ?? null,
    dateDelivered: detail.invoice.dateDelivered ?? null,
    issuer: asInvoiceParty(detail.invoice.issuer),
    payer: asInvoiceParty(detail.invoice.payer),
    currency: detail.invoice.currency,
    lineItems: detail.invoice.lineItems,
    totalPriceTaxExcl: detail.invoice.totalPriceTaxExcl,
    totalPriceTaxIncl: detail.invoice.totalPriceTaxIncl,
    notes: null,
    rejections: detail.rejection
      ? [
          {
            id: `${detail.id}-rejection`,
            reason: detail.rejection.reason,
            final: detail.rejection.final,
          },
        ]
      : [],
    payments: detail.payments.map((p) => ({
      id: p.id,
      processorRef: p.processorRef,
      paymentDate: p.paymentDate,
      txnRef: p.txnRef,
      confirmed: p.confirmed,
      issue: p.issue,
      amount: p.amount,
    })),
    payAfter: detail.payAfter,
    invoiceTags: detail.invoice.invoiceTags ?? [],
    exported: {
      timestamp: null,
      exportedLineItems: [],
    },
    closureReason: detail.closureReason ?? null,
    baseInvoice: (detail.invoice.baseInvoice ??
      null) as InvoiceState["baseInvoice"],
    timeTrackingReport: (detail.invoice.timeTrackingReport ??
      null) as InvoiceState["timeTrackingReport"],
  };
}

export function hasRole(roles: readonly Role[], role: Role): boolean {
  return roles.includes(role);
}
