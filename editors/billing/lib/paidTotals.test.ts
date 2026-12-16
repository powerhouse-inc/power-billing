import { describe, expect, it } from "vitest";
import type { SubmissionSummary } from "../../../billing/protocol.js";
import { paidMonthlyTotals } from "./paidTotals.js";
import { submissionToBillingEntry } from "./roleViewModel.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const NOW = new Date("2026-12-16T12:00:00.000Z");

function paid(overrides: Partial<SubmissionSummary>) {
  return submissionToBillingEntry({
    submission: {
      id: "sub-1",
      contributor: { address: ALICE, name: "Alice" },
      invoiceNo: "INV-1",
      issuerName: null,
      currency: "USD",
      total: 100,
      status: "PAYMENTRECEIVED",
      submittedAt: "2026-11-01T12:00:00.000Z",
      updatedAt: "2026-12-14T12:00:00.000Z",
      payAfter: null,
      rejection: null,
      replaces: null,
      replacedBy: null,
      can: [],
      paidAt: "2026-12-14T12:00:00.000Z",
      ...overrides,
    },
    organizationName: "Powerhouse",
    scope: "payments",
  });
}

describe("paidMonthlyTotals (ADR 0017)", () => {
  it("totals sent payments per month and currency, this month first, then earlier months newest first", () => {
    const months = paidMonthlyTotals(
      [
        paid({ id: "a", total: 100 }),
        paid({ id: "b", total: 50, status: "PAYMENTSENT" }),
        paid({ id: "c", total: 30, currency: "eur" }),
        paid({ id: "d", total: 70, paidAt: "2026-11-15T12:00:00.000Z" }),
        paid({ id: "e", total: 10, paidAt: "2026-09-15T12:00:00.000Z" }),
      ],
      NOW,
    );
    expect(months).toEqual([
      {
        key: "2026-12",
        label: "Paid this month",
        current: true,
        totals: [
          { currency: "USD", amount: 150, count: 2 },
          { currency: "EUR", amount: 30, count: 1 },
        ],
      },
      {
        key: "2026-11",
        label: "November 2026",
        current: false,
        totals: [{ currency: "USD", amount: 70, count: 1 }],
      },
      {
        key: "2026-09",
        label: "September 2026",
        current: false,
        totals: [{ currency: "USD", amount: 10, count: 1 }],
      },
    ]);
  });

  it("leaves out payments not sent yet, with a problem, or closed; this month is shown even when empty", () => {
    expect(
      paidMonthlyTotals(
        [
          paid({ id: "a", status: "PAYMENTSCHEDULED", paidAt: null }),
          paid({ id: "b", status: "PAYMENTISSUE" }),
          paid({ id: "c", status: "PAYMENTCLOSED" }),
          paid({ id: "d", status: "PAYMENTRECEIVED", paidAt: undefined }),
        ],
        NOW,
      ),
    ).toEqual([
      { key: "2026-12", label: "Paid this month", current: true, totals: [] },
    ]);
  });
});
