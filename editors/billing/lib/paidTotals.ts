/**
 * Monthly totals for the Payments "Paid" list (ADR 0017): what this payment
 * operator paid, per month and currency, by when the payment was recorded as
 * sent. Only sent payments count: a payment still scheduled, with a problem,
 * or closed is left out of the totals.
 */
import type { SubmissionBillingEntry } from "../types.js";
import { groupTotalsByCurrency, type CurrencyTotal } from "../vocabulary.js";

export type PaidMonth = {
  /** `YYYY-MM`, local time. */
  key: string;
  label: string;
  current: boolean;
  totals: CurrencyTotal[];
};

const sent = (entry: SubmissionBillingEntry) =>
  entry.status === "PAYMENTSENT" || entry.status === "PAYMENTRECEIVED";

const monthKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;

const monthLabel = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
});

/** This month first (even with nothing paid), then earlier months, newest first. */
export function paidMonthlyTotals(
  entries: readonly SubmissionBillingEntry[],
  now: Date,
): PaidMonth[] {
  const current = monthKey(now);
  const byMonth = new Map<
    string,
    { date: Date; items: SubmissionBillingEntry[] }
  >([[current, { date: now, items: [] }]]);
  for (const entry of entries) {
    const paidAt = entry.submission.paidAt;
    if (!paidAt || !sent(entry)) continue;
    const date = new Date(paidAt);
    if (Number.isNaN(date.getTime())) continue;
    const key = monthKey(date);
    const month = byMonth.get(key) ?? { date, items: [] };
    month.items.push(entry);
    byMonth.set(key, month);
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) =>
      a === current ? -1 : b === current ? 1 : b < a ? -1 : 1,
    )
    .map(([key, { date, items }]) => ({
      key,
      label: key === current ? "Paid this month" : monthLabel.format(date),
      current: key === current,
      totals: groupTotalsByCurrency(items),
    }));
}
