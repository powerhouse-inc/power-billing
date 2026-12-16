import {
  ArrowDownLeft,
  ArrowUpRight,
  ClipboardCheck,
  Clock3,
  FilePenLine,
  Send,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { isDraftEntry } from "../lib/roleViewModel.js";
import type { BillingEntry } from "../types.js";
import {
  formatMoney,
  groupTotalsByCurrency,
  isOutstandingStage,
} from "../vocabulary.js";
import type { Tone } from "../vocabulary.js";

const WAVE_PATHS = Array.from({ length: 42 }, (_, i) => (
  <path
    key={i}
    d={`M0 ${155 + i * 2} C 170 ${190 - i * 2}, 260 ${25 + i * 5}, 390 ${106 + i * 2} S 554 ${140 - i * 5}, 650 ${18 + i * 3}`}
  />
));

const SUMMARY_WAVE_SVG = (
  <svg
    className="bl-lines"
    viewBox="0 0 640 160"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    {WAVE_PATHS}
  </svg>
);

interface StatTile {
  name: string;
  list: BillingEntry[];
  Icon: LucideIcon;
  tone: Tone;
}

export function SummaryCards({
  entries,
  mode,
  financeQueues = { review: true, payments: true },
}: {
  entries: readonly BillingEntry[];
  mode: "contributor" | "finance";
  /** The finance queues this user holds a role for; others get no tile (D13). */
  financeQueues?: { review: boolean; payments: boolean };
}) {
  const stats: StatTile[] =
    mode === "finance"
      ? [
          ...(financeQueues.review
            ? [
                {
                  name: "In review",
                  list: entries.filter((e) => e.status === "ISSUED"),
                  Icon: ClipboardCheck,
                  tone: "blue" as const,
                },
              ]
            : []),
          ...(financeQueues.payments
            ? [
                {
                  name: "To schedule",
                  list: entries.filter((e) => e.status === "ACCEPTED"),
                  Icon: Clock3,
                  tone: "purple" as const,
                },
                {
                  name: "In transit",
                  list: entries.filter(
                    (e) =>
                      e.status === "PAYMENTSCHEDULED" ||
                      e.status === "PAYMENTSENT",
                  ),
                  Icon: Send,
                  tone: "green" as const,
                },
              ]
            : []),
        ]
      : [
          {
            name: "Outstanding",
            list: entries.filter((e) => isOutstandingStage(e.status)),
            Icon: ArrowUpRight,
            tone: "blue",
          },
          {
            name: "Received",
            list: entries.filter((e) => e.status === "PAYMENTRECEIVED"),
            Icon: ArrowDownLeft,
            tone: "green",
          },
          {
            name: "Drafts",
            list: entries.filter(isDraftEntry),
            Icon: FilePenLine,
            tone: "purple",
          },
        ];

  return (
    <section
      className="bl-summary"
      data-tiles={stats.length}
      aria-label={
        mode === "finance"
          ? "Finance queue totals grouped by currency"
          : "Invoice totals grouped by currency"
      }
    >
      {SUMMARY_WAVE_SVG}
      {stats.map(({ name, list, Icon, tone }) => {
        const totals = groupTotalsByCurrency(list);
        return (
          <div key={name}>
            <div className="bl-row">
              <span data-tone={tone}>
                <Icon aria-hidden="true" />
              </span>
              {name}
            </div>
            {totals.length <= 1 ? (
              <div className="bl-money">
                {totals.length === 1
                  ? formatMoney(totals[0].amount, totals[0].currency)
                  : formatMoney(0, "USD")}
              </div>
            ) : (
              <div className="bl-summary-multi">
                {totals.map((t) => (
                  <div className="bl-money" key={t.currency}>
                    {formatMoney(t.amount, t.currency)}
                  </div>
                ))}
              </div>
            )}
            <span className="bl-note">
              {list.length} {list.length === 1 ? "invoice" : "invoices"}
            </span>
          </div>
        );
      })}
    </section>
  );
}
