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
  DRAFT: ["Draft", "slate", FilePenLine, "Private until you submit a copy."],
  ISSUED: [
    "In review",
    "blue",
    Clock3,
    "Finance can review the published copy.",
  ],
  REJECTED: [
    "Returned",
    "amber",
    Undo2,
    "Returned for correction. Check the reason before resubmitting.",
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
    "Check the incoming payment before confirming receipt or reporting a problem.",
  ],
  PAYMENTRECEIVED: [
    "Received",
    "green",
    CheckCheck,
    "The contributor confirmed receipt.",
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

export function shortAddress(wallet: string): string {
  if (!wallet || wallet.length <= 14) return wallet;
  return `${wallet.slice(0, 7)}…${wallet.slice(-5)}`;
}
