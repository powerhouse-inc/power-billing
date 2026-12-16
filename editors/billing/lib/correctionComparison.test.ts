import { describe, expect, it } from "vitest";
import type { SubmissionChanges } from "../../../billing/protocol.js";
import {
  CLOSURE_REASON_OPTIONS,
  buildCorrectionComparison,
  formatClosureReason,
  formatFieldPath,
  formatFieldValue,
  validateChangeNote,
} from "./correctionComparison.js";

function makeLineItem(
  overrides?: Partial<{
    id: string;
    description: string;
    quantity: number;
    currency: string;
    taxPercent: number;
    unitPriceTaxExcl: number;
    unitPriceTaxIncl: number;
    totalPriceTaxExcl: number;
    totalPriceTaxIncl: number;
  }>,
) {
  return {
    id: overrides?.id ?? "line-1",
    description: overrides?.description ?? "Design sprint",
    quantity: overrides?.quantity ?? 10,
    currency: overrides?.currency ?? "USD",
    taxPercent: overrides?.taxPercent ?? 0,
    unitPriceTaxExcl: overrides?.unitPriceTaxExcl ?? 100,
    unitPriceTaxIncl: overrides?.unitPriceTaxIncl ?? 100,
    totalPriceTaxExcl: overrides?.totalPriceTaxExcl ?? 1000,
    totalPriceTaxIncl: overrides?.totalPriceTaxIncl ?? 1000,
    lineItemTag: [],
    receipts: [],
  };
}

describe("formatFieldPath", () => {
  it("maps known invoice, party, payment routing, and line-item paths to human labels", () => {
    expect(formatFieldPath("invoiceNo")).toBe("Invoice number");
    expect(formatFieldPath("dateIssued")).toBe("Issue date");
    expect(formatFieldPath("dateDue")).toBe("Due date");
    expect(formatFieldPath("dateDelivered")).toBe("Delivery date");
    expect(formatFieldPath("currency")).toBe("Currency");
    expect(formatFieldPath("issuer.name")).toBe("Issuer name");
    expect(formatFieldPath("issuer.address.city")).toBe(
      "Issuer address · City",
    );
    expect(formatFieldPath("issuer.paymentRouting.wallet.address")).toBe(
      "Wallet address",
    );
    expect(formatFieldPath("issuer.paymentRouting.bank.iban")).toBe(
      "Bank · IBAN",
    );
    expect(formatFieldPath("payer.id.taxId")).toBe("Payer tax ID");
    expect(formatFieldPath("invoiceTags")).toBe("Invoice tags");
    expect(formatFieldPath("quantity")).toBe("Quantity");
    expect(formatFieldPath("unitPriceTaxExcl")).toBe("Unit price (excl. tax)");
    expect(formatFieldPath("totalPriceTaxIncl")).toBe("Total (incl. tax)");
  });

  it("formats unknown dotted paths cleanly without raw camelCase", () => {
    expect(formatFieldPath("issuer.customGroup.postalCode")).toBe(
      "Issuer · Custom group · Postal code",
    );
  });
});

describe("formatFieldValue", () => {
  it("formats nulls, booleans, ISO dates, tag arrays, and plain scalars", () => {
    expect(formatFieldValue("dateDue", null)).toBe("—");
    expect(formatFieldValue("dateDue", "")).toBe("—");
    expect(formatFieldValue("dateDue", "2027-01-05T00:00:00.000Z")).toBe(
      "05 Jan 2027",
    );
    expect(formatFieldValue("active", true)).toBe("Yes");
    expect(formatFieldValue("active", false)).toBe("No");
    expect(
      formatFieldValue(
        "invoiceTags",
        JSON.stringify([{ name: "Q4" }, { name: "Engineering" }]),
      ),
    ).toBe("Q4, Engineering");
    expect(formatFieldValue("invoiceTags", "[]")).toBe("—");
    expect(formatFieldValue("quantity", 8)).toBe("8");
  });
});

describe("buildCorrectionComparison", () => {
  it("builds field rows, line item rows (added, removed, changed), total delta, and evidence rows", () => {
    const changes: SubmissionChanges = {
      fields: [
        {
          field: "dateDue",
          before: "2026-12-20T00:00:00.000Z",
          after: "2027-01-05T00:00:00.000Z",
        },
        {
          field: "issuer.address.city",
          before: "Berlin",
          after: "Munich",
        },
      ],
      lineItems: {
        added: [
          makeLineItem({
            id: "line-add",
            description: "Workshop facilitation",
            quantity: 2,
            unitPriceTaxIncl: 150,
            totalPriceTaxIncl: 300,
          }),
        ],
        removed: [
          makeLineItem({
            id: "line-rem",
            description: "Travel reimbursement",
            quantity: 1,
            unitPriceTaxIncl: 500,
            totalPriceTaxIncl: 500,
          }),
        ],
        changed: [
          {
            id: "line-1",
            description: "Design sprint",
            fields: [
              { field: "quantity", before: 10, after: 8 },
              { field: "totalPriceTaxIncl", before: 1000, after: 800 },
            ],
          },
        ],
      },
      total: {
        before: 1500,
        after: 1100,
        currency: "USD",
      },
      evidence: {
        added: [
          {
            ref: "attachment://v1:" + "a".repeat(64),
            kind: "timeTrackingReport",
            label: "Timesheet-v2.pdf",
          },
        ],
        removed: [
          {
            ref: "attachment://v1:" + "b".repeat(64),
            kind: "receipt",
            lineItemId: "line-rem",
            label: "Train-ticket.pdf",
          },
        ],
      },
    };

    const result = buildCorrectionComparison(changes);

    expect(result.hasAnyChange).toBe(true);
    expect(result.total.changed).toBe(true);
    expect(result.total.beforeFormatted).toBe("$1,500.00");
    expect(result.total.afterFormatted).toBe("$1,100.00");
    expect(result.total.deltaFormatted).toBe("-$400.00");
    expect(result.total.direction).toBe("down");

    expect(result.fieldRows).toEqual([
      {
        field: "dateDue",
        label: "Due date",
        before: "20 Dec 2026",
        after: "05 Jan 2027",
      },
      {
        field: "issuer.address.city",
        label: "Issuer address · City",
        before: "Berlin",
        after: "Munich",
      },
    ]);

    expect(result.lineItemRows).toHaveLength(3);
    expect(result.lineItemRows[0]).toMatchObject({
      kind: "added",
      id: "line-add",
      description: "Workshop facilitation",
      amountFormatted: "$300.00",
    });
    expect(result.lineItemRows[1]).toMatchObject({
      kind: "removed",
      id: "line-rem",
      description: "Travel reimbursement",
      amountFormatted: "$500.00",
    });
    expect(result.lineItemRows[2]).toMatchObject({
      kind: "changed",
      id: "line-1",
      description: "Design sprint",
      fieldRows: [
        { field: "quantity", label: "Quantity", before: "10", after: "8" },
        {
          field: "totalPriceTaxIncl",
          label: "Total (incl. tax)",
          before: "$1,000.00",
          after: "$800.00",
        },
      ],
    });

    expect(result.evidenceRows).toEqual([
      {
        kind: "added",
        evidenceKind: "timeTrackingReport",
        ref: "attachment://v1:" + "a".repeat(64),
        label: "Timesheet-v2.pdf",
        kindLabel: "Time tracking report",
      },
      {
        kind: "removed",
        evidenceKind: "receipt",
        lineItemId: "line-rem",
        ref: "attachment://v1:" + "b".repeat(64),
        label: "Train-ticket.pdf",
        kindLabel: "Line item receipt",
      },
    ]);
  });

  it("uses each changed line item's own currency rather than the invoice currency (L3)", () => {
    const changes: SubmissionChanges = {
      fields: [],
      lineItems: {
        added: [],
        removed: [],
        changed: [
          {
            id: "line-eur",
            description: "EU retainer",
            fields: [
              { field: "unitPriceTaxIncl", before: 500, after: 450 },
              { field: "totalPriceTaxIncl", before: 500, after: 450 },
            ],
          },
          {
            id: "line-switched",
            description: "Switched currency item",
            fields: [
              { field: "currency", before: "GBP", after: "EUR" },
              { field: "totalPriceTaxIncl", before: 200, after: 230 },
            ],
          },
        ],
      },
      total: { before: 700, after: 680, currency: "USD" },
      evidence: { added: [], removed: [] },
    };

    const result = buildCorrectionComparison(changes, [
      makeLineItem({ id: "line-eur", currency: "EUR" }),
      makeLineItem({ id: "line-switched", currency: "EUR" }),
    ]);

    expect(result.lineItemRows[0]?.fieldRows).toEqual([
      {
        field: "unitPriceTaxIncl",
        label: "Unit price (incl. tax)",
        before: "€500.00",
        after: "€450.00",
      },
      {
        field: "totalPriceTaxIncl",
        label: "Total (incl. tax)",
        before: "€500.00",
        after: "€450.00",
      },
    ]);
    expect(result.lineItemRows[1]?.fieldRows[1]).toEqual({
      field: "totalPriceTaxIncl",
      label: "Total (incl. tax)",
      before: "£200.00",
      after: "€230.00",
    });
  });

  it("handles currency change without computing a misleading mixed-currency delta", () => {
    const changes: SubmissionChanges = {
      fields: [{ field: "currency", before: "EUR", after: "USD" }],
      lineItems: { added: [], removed: [], changed: [] },
      total: { before: 1000, after: 1100, currency: "USD" },
      evidence: { added: [], removed: [] },
    };

    const result = buildCorrectionComparison(changes);
    expect(result.total.beforeFormatted).toBe("€1,000.00");
    expect(result.total.afterFormatted).toBe("$1,100.00");
    expect(result.total.direction).toBe("currency-changed");
    expect(result.total.deltaFormatted).toBeNull();
  });

  it("reports hasAnyChange false when all diff buckets are empty and total is unchanged", () => {
    const changes: SubmissionChanges = {
      fields: [],
      lineItems: { added: [], removed: [], changed: [] },
      total: { before: 500, after: 500, currency: "USD" },
      evidence: { added: [], removed: [] },
    };

    const result = buildCorrectionComparison(changes);
    expect(result.hasAnyChange).toBe(false);
    expect(result.total.changed).toBe(false);
    expect(result.total.direction).toBe("same");
  });
});

describe("validateChangeNote", () => {
  it("requires a non-empty single-line note up to 200 characters", () => {
    expect(validateChangeNote("")).toEqual({
      ok: false,
      message: "Enter a one-line change note describing what changed.",
    });
    expect(validateChangeNote("   ")).toEqual({
      ok: false,
      message: "Enter a one-line change note describing what changed.",
    });
    expect(validateChangeNote("Line 1\nLine 2")).toEqual({
      ok: false,
      message: "Describe what the correction changed in one line.",
    });
    expect(validateChangeNote("a".repeat(201))).toEqual({
      ok: false,
      message: "Change note must be 200 characters or fewer.",
    });
    expect(validateChangeNote("  Fixed hours from 10 to 8  ")).toEqual({
      ok: true,
      value: "Fixed hours from 10 to 8",
    });
  });
});

describe("closure reasons", () => {
  it("exposes Underpaid, Overpaid, and Cancelled options and labels", () => {
    expect(CLOSURE_REASON_OPTIONS.map((o) => o.value)).toEqual([
      "UNDERPAID",
      "OVERPAID",
      "CANCELLED",
    ]);
    expect(formatClosureReason("UNDERPAID")).toBe("Underpaid");
    expect(formatClosureReason("OVERPAID")).toBe("Overpaid");
    expect(formatClosureReason("CANCELLED")).toBe("Cancelled");
    expect(formatClosureReason(null)).toBeNull();
  });
});
