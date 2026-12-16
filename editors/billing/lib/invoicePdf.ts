/**
 * Helpers for exporting a submitted invoice to PDF in the browser (ticket 40).
 *
 * They follow the invoice package's own draft export
 * (@powerhousedao/invoice 2.0.1, `usePdfReview` and `InvoicePDF` in the invoice
 * editor). Those pieces are not in the package's public exports, so Billing
 * keeps its own copy of the behaviour: the same file name, currency rounding
 * and date format. Nothing here sends anything anywhere.
 */

/** The package's currency list: these tickers are fiat, the rest are tokens. */
const FIAT_CURRENCIES: ReadonlySet<string> = new Set([
  "USD",
  "EUR",
  "DKK",
  "GBP",
  "JPY",
  "CNY",
  "CHF",
]);

/** Whether the PDF shows the bank account (fiat) or the wallet (token). */
export function isFiatCurrency(currency: string): boolean {
  return FIAT_CURRENCIES.has(currency);
}

/** The draft export's file name: `invoice-<number>.pdf`, else `invoice-export.pdf`. */
export function invoicePdfFileName(invoiceNo: string | null | undefined) {
  return `invoice-${invoiceNo || "export"}.pdf`;
}

/** Rounds half away from zero to `decimals` places, ignoring binary noise. */
export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const sign = value < 0 ? -1 : 1;
  const magnitude = Number(Math.abs(value).toPrecision(15));
  const digits = String(magnitude);
  const scaled = digits.includes("e")
    ? Math.round(magnitude * 10 ** decimals)
    : Math.round(Number(`${digits}e${decimals}`));
  const rounded = sign * Number(`${scaled}e-${decimals}`);
  return rounded === 0 ? 0 : rounded;
}

function isIsoCurrency(code: string): boolean {
  try {
    return Intl.supportedValuesOf("currency").includes(code);
  } catch {
    return isFiatCurrency(code);
  }
}

/** ISO minor units for fiat (0 for JPY), 6 for USDS and DAI, else 2. */
export function currencyDecimals(currency: string): number {
  const code = currency.trim().toUpperCase();
  if (isIsoCurrency(code)) {
    try {
      return (
        new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: code,
        }).resolvedOptions().maximumFractionDigits ?? 2
      );
    } catch {
      return 2;
    }
  }
  return code === "USDS" || code === "DAI" ? 6 : 2;
}

/** `value` in en-US notation at the currency's precision ("1,234.50"). */
export function formatPdfMoney(value: number, currency: string): string {
  const decimals = currencyDecimals(currency);
  return roundTo(value, decimals).toLocaleString("en-US", {
    minimumFractionDigits: Math.min(2, decimals),
    maximumFractionDigits: decimals,
  });
}

/** `amount` followed by the currency code. */
export function formatPdfCurrency(amount: number, currency: string): string {
  return `${formatPdfMoney(amount, currency)} ${currency}`;
}

/** A unit price: up to four decimals when the price has them. */
export function formatPdfUnitPrice(amount: number, currency: string): string {
  const decimals = Math.max(currencyDecimals(currency), 4);
  return `${roundTo(amount, decimals).toLocaleString("en-US", {
    minimumFractionDigits: Math.min(2, currencyDecimals(currency)),
    maximumFractionDigits: decimals,
  })} ${currency}`;
}

export function formatPdfQuantity(quantity: number): string {
  return roundTo(quantity, 4).toLocaleString("en-US", {
    maximumFractionDigits: 4,
  });
}

/** A plain decimal with at most `maxDecimals` decimals and no trailing zeros. */
export function formatPdfDecimal(value: number, maxDecimals: number): string {
  const fixed = roundTo(value, maxDecimals).toFixed(maxDecimals);
  const [whole, fraction = ""] = fixed.split(".");
  const kept = fraction.replace(/0+$/, "");
  return kept ? `${whole}.${kept}` : whole;
}

const MONTHS = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
];

/** A stored invoice date as `01/MAR/2025`, read as written (no time zone shift), or "". */
export function formatPdfDate(value: string | null | undefined): string {
  if (!value) return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  let date: string | null = null;
  if (match) {
    date = `${match[1]}-${match[2]}-${match[3]}`;
  } else {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      date = parsed.toISOString().slice(0, 10);
    }
  }
  if (!date) return "";
  const [year, month, day] = date.split("-");
  return `${day}/${MONTHS[Number(month) - 1] ?? month}/${year}`;
}

let regionNames: Intl.DisplayNames | null = null;

/** The English name of an ISO 3166 country code ("PL" → "Poland"), else the value. */
export function countryName(countryCode: string | null | undefined): string {
  const code = countryCode?.trim();
  if (!code) return "";
  if (!/^[A-Za-z]{2}$/.test(code)) return code;
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
    return regionNames.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** The non-empty parts, comma separated. */
export function joinParts(parts: readonly (string | null | undefined)[]) {
  return parts
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ");
}

/** Subtotal, tax and total at the currency's precision; subtotal + tax = total. */
export function invoicePdfTotals(invoice: {
  currency: string;
  lineItems: readonly {
    quantity: number;
    unitPriceTaxExcl: number;
    unitPriceTaxIncl: number;
  }[];
}) {
  const decimals = currencyDecimals(invoice.currency);
  const subtotal = roundTo(
    invoice.lineItems.reduce(
      (sum, item) => sum + item.quantity * item.unitPriceTaxExcl,
      0,
    ),
    decimals,
  );
  const total = roundTo(
    invoice.lineItems.reduce(
      (sum, item) => sum + item.quantity * item.unitPriceTaxIncl,
      0,
    ),
    decimals,
  );
  return { subtotal, tax: roundTo(total - subtotal, decimals), total };
}

/** Saves `blob` as `fileName` through a temporary link. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = fileName;
  window.document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
