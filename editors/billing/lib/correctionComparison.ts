import type { InvoiceLineItem } from "@powerhousedao/invoice/document-models/invoice";
import type {
  ClosureReason,
  EvidenceKind,
  FieldChange,
  SubmissionChanges,
} from "../../../billing/protocol.js";
import { formatDisplayDate, formatMoney } from "../vocabulary.js";
import { evidenceKindLabel } from "./evidence.js";

const CHANGE_NOTE_MAX_LENGTH = 200;

export interface ClosureReasonOption {
  value: ClosureReason;
  label: string;
  description: string;
}

export const CLOSURE_REASON_OPTIONS: readonly ClosureReasonOption[] = [
  {
    value: "UNDERPAID",
    label: "Underpaid",
    description: "Less than the invoice total was sent or received.",
  },
  {
    value: "OVERPAID",
    label: "Overpaid",
    description: "More than the invoice total was sent.",
  },
  {
    value: "CANCELLED",
    label: "Cancelled",
    description: "The payment attempt was stopped and will not settle.",
  },
];

export function formatClosureReason(
  reason: string | null | undefined,
): string | null {
  if (!reason) return null;
  const option = CLOSURE_REASON_OPTIONS.find((o) => o.value === reason);
  return option ? option.label : null;
}

export type ChangeNoteValidation =
  | { ok: true; value: string }
  | { ok: false; message: string };

/**
 * Validate the required one-line Change note for a correction (ADR 0007).
 * Mirrors `subgraphs/billing-api/validation.ts`: trimmed 1-200 chars, no newlines.
 */
export function validateChangeNote(raw: string): ChangeNoteValidation {
  if (/[\r\n]/.test(raw)) {
    return {
      ok: false,
      message: "Describe what the correction changed in one line.",
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      message: "Enter a one-line change note describing what changed.",
    };
  }
  if (trimmed.length > CHANGE_NOTE_MAX_LENGTH) {
    return {
      ok: false,
      message: `Change note must be ${CHANGE_NOTE_MAX_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, value: trimmed };
}

const KNOWN_FIELD_LABELS: Readonly<Record<string, string>> = {
  invoiceNo: "Invoice number",
  dateIssued: "Issue date",
  dateDue: "Due date",
  dateDelivered: "Delivery date",
  currency: "Currency",
  invoiceTags: "Invoice tags",
  "issuer.name": "Issuer name",
  "issuer.country": "Issuer country",
  "issuer.id.corpRegId": "Issuer registration ID",
  "issuer.id.taxId": "Issuer tax ID",
  "issuer.address.street": "Issuer address · Street",
  "issuer.address.street2": "Issuer address · Street 2",
  "issuer.address.city": "Issuer address · City",
  "issuer.address.state": "Issuer address · State",
  "issuer.address.postalCode": "Issuer address · Postal code",
  "issuer.address.country": "Issuer address · Country",
  "issuer.contactInfo.email": "Issuer contact · Email",
  "issuer.contactInfo.phone": "Issuer contact · Phone",
  "issuer.contactInfo.website": "Issuer contact · Website",
  "issuer.paymentRouting.wallet.address": "Wallet address",
  "issuer.paymentRouting.wallet.chainName": "Wallet network",
  "issuer.paymentRouting.wallet.chainId": "Wallet chain ID",
  "issuer.paymentRouting.wallet.token": "Wallet token",
  "issuer.paymentRouting.bank.name": "Bank · Name",
  "issuer.paymentRouting.bank.accountName": "Bank · Account name",
  "issuer.paymentRouting.bank.accountNumber": "Bank · Account number",
  "issuer.paymentRouting.bank.routingNumber": "Bank · Routing number",
  "issuer.paymentRouting.bank.iban": "Bank · IBAN",
  "issuer.paymentRouting.bank.bic": "Bank · BIC",
  "issuer.paymentRouting.bank.swift": "Bank · SWIFT",
  "payer.name": "Payer name",
  "payer.country": "Payer country",
  "payer.id.corpRegId": "Payer registration ID",
  "payer.id.taxId": "Payer tax ID",
  "payer.address.street": "Payer address · Street",
  "payer.address.street2": "Payer address · Street 2",
  "payer.address.city": "Payer address · City",
  "payer.address.state": "Payer address · State",
  "payer.address.postalCode": "Payer address · Postal code",
  "payer.address.country": "Payer address · Country",
  "payer.contactInfo.email": "Payer contact · Email",
  "payer.contactInfo.phone": "Payer contact · Phone",
  "payer.contactInfo.website": "Payer contact · Website",
  description: "Description",
  quantity: "Quantity",
  taxPercent: "Tax %",
  unitPriceTaxExcl: "Unit price (excl. tax)",
  unitPriceTaxIncl: "Unit price (incl. tax)",
  totalPriceTaxExcl: "Total (excl. tax)",
  totalPriceTaxIncl: "Total (incl. tax)",
  lineItemTag: "Line item tags",
  receipts: "Receipts",
};

const DATE_FIELDS: ReadonlySet<string> = new Set([
  "dateIssued",
  "dateDue",
  "dateDelivered",
]);

const MONEY_FIELDS: ReadonlySet<string> = new Set([
  "unitPriceTaxExcl",
  "unitPriceTaxIncl",
  "totalPriceTaxExcl",
  "totalPriceTaxIncl",
]);

function humanizeSegment(segment: string): string {
  const spaced = segment
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return segment;
  const upperAcronyms = spaced.replace(
    /\b(id|iban|bic|swift|url|vat)\b/gi,
    (m) => m.toUpperCase(),
  );
  return (
    upperAcronyms.charAt(0).toUpperCase() +
    upperAcronyms
      .slice(1)
      .toLowerCase()
      .replace(/\b(id|iban|bic|swift|url|vat)\b/gi, (m) => m.toUpperCase())
  );
}

/**
 * Convert a dotted `FieldChange.field` path into a readable label.
 */
export function formatFieldPath(path: string): string {
  const exact = KNOWN_FIELD_LABELS[path];
  if (exact) return exact;
  return path.split(".").filter(Boolean).map(humanizeSegment).join(" · ");
}

function tryFormatJsonArray(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return null;
    if (parsed.length === 0) return "—";
    const labels = parsed.map((item) => {
      if (typeof item === "string") return item;
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.name === "string" && rec.name.trim())
          return rec.name.trim();
        if (typeof rec.label === "string" && rec.label.trim())
          return rec.label.trim();
        if (typeof rec.id === "string" && rec.id.trim()) return rec.id.trim();
      }
      return String(item);
    });
    return labels.join(", ");
  } catch {
    return null;
  }
}

export function formatFieldValue(
  field: string,
  value: FieldChange["before"],
  currency?: string,
): string {
  if (value === null) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") {
    if (currency && MONEY_FIELDS.has(field)) {
      return formatMoney(value, currency);
    }
    if (field === "taxPercent") {
      return `${value}%`;
    }
    return String(value);
  }
  const trimmed = value.trim();
  if (!trimmed) return "—";
  if (DATE_FIELDS.has(field)) {
    return formatDisplayDate(trimmed);
  }
  const formattedArray = tryFormatJsonArray(trimmed);
  if (formattedArray !== null) return formattedArray;
  return trimmed;
}

export interface ComparisonFieldRow {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface ComparisonLineItemRow {
  kind: "added" | "removed" | "changed";
  id: string;
  description: string;
  meta: string;
  amountFormatted: string | null;
  fieldRows: ComparisonFieldRow[];
}

export interface ComparisonEvidenceRow {
  kind: "added" | "removed";
  evidenceKind: EvidenceKind;
  lineItemId?: string;
  ref: string;
  label: string;
  kindLabel: string;
}

export interface ComparisonTotalSummary {
  beforeFormatted: string;
  afterFormatted: string;
  deltaFormatted: string | null;
  direction: "up" | "down" | "same" | "currency-changed";
  changed: boolean;
}

export interface CorrectionComparisonModel {
  total: ComparisonTotalSummary;
  fieldRows: ComparisonFieldRow[];
  lineItemRows: ComparisonLineItemRow[];
  evidenceRows: ComparisonEvidenceRow[];
  hasAnyChange: boolean;
}

/**
 * Transform server-computed `SubmissionChanges` into presentation-ready rows.
 */
export function buildCorrectionComparison(
  changes: SubmissionChanges,
  currentLineItems?: readonly InvoiceLineItem[],
): CorrectionComparisonModel {
  const currencyChange = changes.fields.find((f) => f.field === "currency");
  const afterCurrency = changes.total.currency || "USD";
  const beforeCurrency =
    typeof currencyChange?.before === "string" && currencyChange.before.trim()
      ? currencyChange.before.trim().toUpperCase()
      : afterCurrency;
  const currencyChanged =
    beforeCurrency.toUpperCase() !== afterCurrency.toUpperCase();

  const beforeFormatted = formatMoney(changes.total.before, beforeCurrency);
  const afterFormatted = formatMoney(changes.total.after, afterCurrency);
  const diffAmount = changes.total.after - changes.total.before;

  let direction: ComparisonTotalSummary["direction"];
  let deltaFormatted: string | null = null;
  if (currencyChanged) {
    direction = "currency-changed";
  } else if (Math.abs(diffAmount) < 1e-9) {
    direction = "same";
  } else if (diffAmount > 0) {
    direction = "up";
    deltaFormatted = `+${formatMoney(diffAmount, afterCurrency)}`;
  } else {
    direction = "down";
    deltaFormatted = `-${formatMoney(Math.abs(diffAmount), afterCurrency)}`;
  }

  const total: ComparisonTotalSummary = {
    beforeFormatted,
    afterFormatted,
    deltaFormatted,
    direction,
    changed: currencyChanged || Math.abs(diffAmount) >= 1e-9,
  };

  const fieldRows: ComparisonFieldRow[] = changes.fields.map((change) => ({
    field: change.field,
    label: formatFieldPath(change.field),
    before: formatFieldValue(change.field, change.before),
    after: formatFieldValue(change.field, change.after),
  }));

  const lineItemsById = new Map(
    (currentLineItems ?? []).map((item) => [item.id, item]),
  );

  const lineItemRows: ComparisonLineItemRow[] = [
    ...changes.lineItems.added.map((item) => ({
      kind: "added" as const,
      id: item.id,
      description: item.description.trim() || "Untitled line item",
      meta: `${item.quantity} × ${formatMoney(item.unitPriceTaxIncl, item.currency || afterCurrency)}`,
      amountFormatted: formatMoney(
        item.totalPriceTaxIncl,
        item.currency || afterCurrency,
      ),
      fieldRows: [],
    })),
    ...changes.lineItems.removed.map((item) => ({
      kind: "removed" as const,
      id: item.id,
      description: item.description.trim() || "Untitled line item",
      meta: `${item.quantity} × ${formatMoney(item.unitPriceTaxIncl, item.currency || beforeCurrency)}`,
      amountFormatted: formatMoney(
        item.totalPriceTaxIncl,
        item.currency || beforeCurrency,
      ),
      fieldRows: [],
    })),
    ...changes.lineItems.changed.map((item) => {
      const itemCurrencyChange = item.fields.find(
        (f) => f.field === "currency",
      );
      const currentLineCurrency = lineItemsById
        .get(item.id)
        ?.currency.trim()
        .toUpperCase();
      const itemAfterCurrency =
        (typeof itemCurrencyChange?.after === "string" &&
        itemCurrencyChange.after.trim()
          ? itemCurrencyChange.after.trim().toUpperCase()
          : currentLineCurrency) || afterCurrency;
      const itemBeforeCurrency =
        (typeof itemCurrencyChange?.before === "string" &&
        itemCurrencyChange.before.trim()
          ? itemCurrencyChange.before.trim().toUpperCase()
          : itemCurrencyChange
            ? beforeCurrency
            : currentLineCurrency) || beforeCurrency;

      return {
        kind: "changed" as const,
        id: item.id,
        description: item.description.trim() || "Line item",
        meta: `${item.fields.length} ${item.fields.length === 1 ? "field" : "fields"} updated`,
        amountFormatted: null,
        fieldRows: item.fields.map((f) => ({
          field: f.field,
          label: formatFieldPath(f.field),
          before: formatFieldValue(f.field, f.before, itemBeforeCurrency),
          after: formatFieldValue(f.field, f.after, itemAfterCurrency),
        })),
      };
    }),
  ];

  const evidenceRows: ComparisonEvidenceRow[] = [
    ...changes.evidence.added.map((ev) => ({
      kind: "added" as const,
      evidenceKind: ev.kind,
      ...(ev.lineItemId ? { lineItemId: ev.lineItemId } : {}),
      ref: ev.ref,
      label: ev.label,
      kindLabel: evidenceKindLabel(ev.kind),
    })),
    ...changes.evidence.removed.map((ev) => ({
      kind: "removed" as const,
      evidenceKind: ev.kind,
      ...(ev.lineItemId ? { lineItemId: ev.lineItemId } : {}),
      ref: ev.ref,
      label: ev.label,
      kindLabel: evidenceKindLabel(ev.kind),
    })),
  ];

  const hasAnyChange =
    total.changed ||
    fieldRows.length > 0 ||
    lineItemRows.length > 0 ||
    evidenceRows.length > 0;

  return {
    total,
    fieldRows,
    lineItemRows,
    evidenceRows,
    hasAnyChange,
  };
}
