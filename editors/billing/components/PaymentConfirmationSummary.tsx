/**
 * Repeats where the money goes before a payment operator commits (ticket 20,
 * D1; design-system COGNITIVE-AUDIT "Before scheduling, repeat beneficiary and
 * eligibility"): beneficiary, bank account and/or wallet, amount, currency and
 * the pay-after date. Shows only what billing-api returned for this invoice.
 */
import { AlertTriangle } from "lucide-react";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import {
  hasPaymentDestination,
  paymentDestination,
} from "../lib/invoiceDetails.js";
import type { DetailRow } from "../lib/invoiceDetails.js";
import { formatDisplayDate, formatMoney } from "../vocabulary.js";

/** The pay-after date has not come yet (compared by calendar day, UTC). */
export function isBeforePayAfter(
  payAfter: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!payAfter) return false;
  const due = Date.parse(payAfter);
  if (Number.isNaN(due)) return false;
  return (
    now.toISOString().slice(0, 10) < new Date(due).toISOString().slice(0, 10)
  );
}

function Row({ row }: { row: DetailRow }) {
  return (
    <div>
      <dt>{row.label}</dt>
      <dd className={row.mono ? "bl-mono" : undefined}>{row.value}</dd>
    </div>
  );
}

export function PaymentConfirmationSummary({
  detail,
  checkEligibility = false,
}: {
  detail: SubmissionDetail;
  /** Warn when scheduling before the pay-after date (schedule panel only). */
  checkEligibility?: boolean;
}) {
  const dest = paymentDestination(detail.invoice.issuer);
  const destinationRows: DetailRow[] = [
    ...(dest.bank ?? []).filter((row) => row.label !== "Beneficiary"),
    ...(dest.intermediaryBank ?? []).map((row) => ({
      ...row,
      label: `Intermediary ${row.label.toLowerCase()}`,
    })),
    ...(dest.wallet ?? []),
  ];
  const early = checkEligibility && isBeforePayAfter(detail.payAfter);

  return (
    <>
      <dl className="bl-properties" aria-label="Payment details">
        <Row row={{ label: "Beneficiary", value: dest.beneficiary || "—" }} />
        {destinationRows.map((row) => (
          <Row key={row.label} row={row} />
        ))}
        <Row
          row={{
            label: "Amount",
            value: formatMoney(detail.total, detail.currency),
          }}
        />
        <Row row={{ label: "Currency", value: detail.currency || "—" }} />
        <Row
          row={{
            label: "Pay after",
            value: detail.payAfter ? formatDisplayDate(detail.payAfter) : "—",
          }}
        />
      </dl>
      {hasPaymentDestination(dest) ? null : (
        <p role="alert" className="bl-callout" data-tone="red">
          <AlertTriangle aria-hidden="true" />
          No bank account or wallet on this invoice.
        </p>
      )}
      {early ? (
        <p className="bl-callout" data-tone="amber">
          <AlertTriangle aria-hidden="true" />
          Not eligible before {formatDisplayDate(detail.payAfter)}. Billing
          refuses to schedule it earlier.
        </p>
      ) : null}
    </>
  );
}
