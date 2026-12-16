import {
  Archive,
  Ban,
  CalendarClock,
  CheckCheck,
  CircleAlert,
  CircleCheck,
  Clock3,
  FilePenLine,
  Send,
  Undo2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Status as InvoiceStatus } from "@powerhousedao/invoice/document-models/invoice";

export type Tone = "slate" | "blue" | "purple" | "red" | "amber" | "green";

export type Stage = InvoiceStatus;

export const stages: Record<
  Stage,
  readonly [string, Tone, LucideIcon, string]
> = {
  DRAFT: ["Draft", "slate", FilePenLine, "Private until submitted."],
  ISSUED: [
    "In review",
    "blue",
    Clock3,
    "Waiting for a reviewer to review this published invoice.",
  ],
  REJECTED: [
    "Returned",
    "amber",
    Undo2,
    "Returned for correction. Review the reason before submitting a correction.",
  ],
  ACCEPTED: [
    "Accepted",
    "purple",
    CircleCheck,
    "Accepted and waiting for a payment operator to schedule.",
  ],
  PAYMENTSCHEDULED: [
    "Scheduled",
    "purple",
    CalendarClock,
    "A payment is scheduled. Funds have yet to move.",
  ],
  PAYMENTSENT: [
    "Sent",
    "blue",
    Send,
    "Payment sent. Waiting for the owner to confirm receipt or report a problem.",
  ],
  PAYMENTRECEIVED: [
    "Received",
    "green",
    CheckCheck,
    "Receipt confirmed by the owner.",
  ],
  PAYMENTISSUE: [
    "Payment problem",
    "red",
    CircleAlert,
    "A payment problem was reported. A payment operator can pay again or close the payment.",
  ],
  PAYMENTCLOSED: [
    "Closed",
    "slate",
    Archive,
    "Payment closed. Receipt is unconfirmed; a payment operator can return it to Accepted with Pay again.",
  ],
  CANCELLED: [
    "Cancelled",
    "slate",
    Ban,
    "The contributor cancelled this draft.",
  ],
};

export const FINAL_REJECTION_STAGE: readonly [
  string,
  Tone,
  LucideIcon,
  string,
] = [
  "Rejected for good",
  "red",
  Ban,
  "Rejected for good. This invoice number is closed and cannot be submitted again.",
];

export interface RejectionLike {
  status: Stage;
  rejection?: { final: boolean } | null;
  history?: readonly {
    kind?: string;
    action: string;
    final?: boolean | null;
  }[];
}

/**
 * True when an invoice/submission was rejected for good (not merely returned
 * for correction). Checks both `rejection.final` and the latest `REJECTED`
 * history entry's `final` flag.
 */
export function isFinalRejection(item: RejectionLike): boolean {
  if (item.status !== "REJECTED") return false;
  if (item.rejection?.final === true) return true;
  if (item.history) {
    for (let i = item.history.length - 1; i >= 0; i -= 1) {
      const entry = item.history[i];
      if ((entry.kind ?? entry.action) === "REJECTED") {
        return entry.final === true;
      }
    }
  }
  return false;
}

/**
 * Resolve badge label, tone, icon, and default description for a stage,
 * keeping "Rejected for good" distinct from "Returned" (CONTEXT.md).
 */
export function getStageMeta(
  status: Stage,
  finalRejection = false,
): readonly [string, Tone, LucideIcon, string] {
  if (status === "REJECTED" && finalRejection) {
    return FINAL_REJECTION_STAGE;
  }
  return stages[status];
}

/**
 * Role-appropriate status description for the submission detail actions bar.
 * Reviewers and payment operators never see contributor-voiced copy.
 */
export function getSubmissionStageMessage(params: {
  status: Stage;
  finalRejection: boolean;
  isOwner: boolean;
  isReviewer: boolean;
  isPayments: boolean;
  replacedBy?: string | null;
}): string {
  const {
    status,
    finalRejection,
    isOwner,
    isReviewer,
    isPayments,
    replacedBy,
  } = params;

  switch (status) {
    case "ISSUED":
      if (isOwner) {
        return "Waiting for a reviewer to review this published invoice.";
      }
      if (isReviewer) {
        return "Waiting for review. Accept, return for correction, or reject this published invoice for good.";
      }
      return "Issued and waiting for a reviewer.";
    case "REJECTED":
      if (finalRejection) {
        return FINAL_REJECTION_STAGE[3];
      }
      if (replacedBy) {
        return "Returned for correction. A newer correction has been submitted.";
      }
      if (isOwner) {
        return "Returned for correction. Review the reason before submitting a correction.";
      }
      return "Returned for correction. Waiting for the contributor to submit a correction.";
    case "ACCEPTED":
      if (!isOwner && isPayments) {
        return "Accepted and ready to schedule an external payment.";
      }
      return stages.ACCEPTED[3];
    case "PAYMENTSCHEDULED":
      if (!isOwner && isPayments) {
        return "Payment scheduled. Record the external transfer reference once funds are sent.";
      }
      return stages.PAYMENTSCHEDULED[3];
    case "PAYMENTSENT":
      if (isOwner) {
        return "Check the incoming payment before confirming receipt or reporting a problem.";
      }
      return "Payment sent. Waiting for the owner to confirm receipt or report a problem.";
    default:
      return getStageMeta(status, finalRejection)[3];
  }
}

/**
 * True only when a payment record carries a known, positive recorded amount.
 * Invoice v2 initializes scheduled/sent payments with `amount: 0` (or `null`)
 * until receipt is confirmed.
 */
export function hasRecordedPaymentAmount(payment: {
  amount: number | null | undefined;
}): payment is { amount: number } {
  return (
    typeof payment.amount === "number" &&
    Number.isFinite(payment.amount) &&
    payment.amount > 0
  );
}

/**
 * Sentence-cased draft storage notice for the draft page header.
 */
export function formatDraftStayNotice(locationLabel: string): string {
  const trimmed = locationLabel.trim();
  if (!trimmed || trimmed.toLowerCase() === "this device") {
    return "Private draft · Stays on this device until you submit it.";
  }
  if (trimmed === "Personal Switchboard") {
    return "Private draft · Stays on your personal Switchboard until you submit it.";
  }
  if (trimmed.startsWith("Personal Switchboard")) {
    const suffix = trimmed
      .slice("Personal Switchboard".length)
      .replace(/^\s*·\s*/, "")
      .trim();
    return suffix
      ? `Private draft · Stays on your personal Switchboard (${suffix}) until you submit it.`
      : "Private draft · Stays on your personal Switchboard until you submit it.";
  }
  return `Private draft · Stays on ${trimmed} until you submit it.`;
}

export const paymentStages: readonly Stage[] = [
  "ACCEPTED",
  "PAYMENTSCHEDULED",
  "PAYMENTSENT",
  "PAYMENTISSUE",
];

export function isPaymentStage(status: Stage): boolean {
  return paymentStages.includes(status);
}

export function isOutstandingStage(status: Stage): boolean {
  return status === "ISSUED" || isPaymentStage(status);
}

export function isValidStage(value: string): value is Stage {
  return value in stages;
}

const ISO_CURRENCIES: ReadonlySet<string> = new Set(
  typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("currency")
    : ["USD", "EUR", "GBP", "CHF", "CAD", "AUD", "JPY"],
);

/**
 * Format a major-unit monetary amount with currency awareness.
 * Uses Intl.NumberFormat for standard ISO 4217 fiat codes and formats
 * crypto tickers (e.g. USDC, DAI, ETH) cleanly with up to 6 decimals.
 */
export function formatMoney(amount: number, currency = "USD"): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const code = (currency || "USD").trim().toUpperCase();

  if (ISO_CURRENCIES.has(code)) {
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: code,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(safeAmount);
    } catch {
      // Fall through to generic currency formatting
    }
  }

  const formatted = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(safeAmount);
  return `${formatted} ${code || "USD"}`;
}

export interface CurrencyTotal {
  currency: string;
  amount: number;
  count: number;
}

/**
 * Aggregate amounts strictly grouped by currency so distinct currencies are never summed together.
 */
export function groupTotalsByCurrency(
  items: readonly { amount: number; currency: string }[],
): CurrencyTotal[] {
  const map = new Map<string, CurrencyTotal>();
  for (const item of items) {
    const code = (item.currency || "USD").trim().toUpperCase();
    const existing = map.get(code);
    const val = Number.isFinite(item.amount) ? item.amount : 0;
    if (existing) {
      existing.amount += val;
      existing.count += 1;
    } else {
      map.set(code, { currency: code, amount: val, count: 1 });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.amount - a.amount);
}

export function formatCurrencyTotals(
  totals: readonly CurrencyTotal[],
  emptyCurrency = "USD",
): string {
  if (totals.length === 0) {
    return formatMoney(0, emptyCurrency);
  }
  return totals.map((t) => formatMoney(t.amount, t.currency)).join(" · ");
}

const ISO_TIMESTAMP_RE =
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/g;
const PAY_AFTER_DETAIL_RE = /^Pay after\s+(.+)$/i;

export function formatDisplayDate(raw: string | null | undefined): string {
  if (!raw) return "—";
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return raw;
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(parsed));
}

/**
 * Format inline timestamps inside Activity detail strings (e.g.
 * `"Pay after 2026-12-16T03:01:17.946Z"` -> `"Pay after 16 Dec 2026"`) so no
 * raw ISO timestamps appear in the submission detail view.
 */
export function formatInlineDates(text: string): string {
  const payAfterMatch = PAY_AFTER_DETAIL_RE.exec(text.trim());
  if (payAfterMatch) {
    return `Pay after ${formatDisplayDate(payAfterMatch[1].trim())}`;
  }
  return text.replace(ISO_TIMESTAMP_RE, (match) => formatDisplayDate(match));
}

export function shortAddress(wallet: string): string {
  if (!wallet || wallet.length <= 14) return wallet;
  return `${wallet.slice(0, 7)}…${wallet.slice(-5)}`;
}
