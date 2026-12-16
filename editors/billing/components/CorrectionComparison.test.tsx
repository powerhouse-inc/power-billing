import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import { CorrectionComparison } from "./CorrectionComparison.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

function makeCorrectionDetail(
  overrides?: Partial<SubmissionDetail>,
): SubmissionDetail {
  return {
    id: "sub-round-2",
    documentId: "inv-doc-2",
    contributor: {
      address: "0x1111111111111111111111111111111111111111",
      name: "Alice",
    },
    invoiceNo: "INV-042",
    issuerName: "Alice Consulting",
    currency: "USD",
    total: 1100,
    status: "ISSUED",
    submittedAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
    payAfter: null,
    rejection: null,
    replaces: "sub-round-1",
    replacedBy: null,
    can: ["accept", "reject"],
    round: 2,
    changeNote: "Corrected hours from 10 to 8 and attached revised timesheet",
    chainStartedAt: "2026-12-14T09:00:00.000Z",
    returned: {
      reason: "Hours should match the 8h timesheet.",
      byYou: true,
    },
    previous: {
      submissionId: "sub-round-1",
      documentId: "inv-doc-1",
    },
    changes: {
      fields: [
        {
          field: "dateDue",
          before: "2026-12-20T00:00:00.000Z",
          after: "2027-01-05T00:00:00.000Z",
        },
      ],
      lineItems: {
        added: [
          {
            id: "line-2",
            description: "Documentation update",
            quantity: 1,
            currency: "USD",
            taxPercent: 0,
            unitPriceTaxExcl: 300,
            unitPriceTaxIncl: 300,
            totalPriceTaxExcl: 300,
            totalPriceTaxIncl: 300,
            lineItemTag: [],
            receipts: [],
          },
        ],
        removed: [],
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
        before: 1000,
        after: 1100,
        currency: "USD",
      },
      evidence: {
        added: [
          {
            ref: "attachment://v1:" + "a".repeat(64),
            kind: "timeTrackingReport",
            label: "Timesheet-revised.pdf",
          },
        ],
        removed: [
          {
            ref: "attachment://v1:" + "b".repeat(64),
            kind: "timeTrackingReport",
            label: "Timesheet-old.pdf",
          },
        ],
      },
    },
    invoice: {
      invoiceNo: "INV-042",
      dateIssued: "2026-12-16",
      issuer: {
        id: null,
        name: "Alice Consulting",
        address: null,
        contactInfo: null,
        paymentRouting: null,
        country: null,
      },
      payer: {
        id: null,
        name: "Powerhouse",
        address: null,
        contactInfo: null,
        paymentRouting: null,
        country: null,
      },
      currency: "USD",
      lineItems: [],
      totalPriceTaxExcl: 1100,
      totalPriceTaxIncl: 1100,
      baseInvoice: null,
      timeTrackingReport: null,
    },
    evidence: [],
    payments: [],
    history: [],
    ...overrides,
  };
}

describe("CorrectionComparison", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("renders round badge, Returned by you, return reason, change note, total diff, fields, line items, evidence, and opens previous version", () => {
    const onOpenPrevious = vi.fn();
    mounted = mountReact(
      <CorrectionComparison
        detail={makeCorrectionDetail()}
        onOpenPrevious={onOpenPrevious}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Correction · round 2");
    expect(text).toContain("Returned by you");
    expect(text).toContain("Hours should match the 8h timesheet.");
    expect(text).toContain(
      "Corrected hours from 10 to 8 and attached revised timesheet",
    );
    expect(text).toContain("$1,000.00");
    expect(text).toContain("$1,100.00");
    expect(text).toContain("+$100.00");
    expect(text).toContain("Due date");
    expect(text).toContain("20 Dec 2026");
    expect(text).toContain("05 Jan 2027");
    expect(text).toContain("Documentation update");
    expect(text).toContain("Design sprint");
    expect(text).toContain("Timesheet-revised.pdf");
    expect(text).toContain("Timesheet-old.pdf");

    const openPrevBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Open previous version"),
    );
    expect(openPrevBtn).not.toBeNull();
    act(() => {
      openPrevBtn?.click();
    });
    expect(onOpenPrevious).toHaveBeenCalledWith("sub-round-1");
  });

  it("renders nothing for a round-1 first version with no correction metadata", () => {
    mounted = mountReact(
      <CorrectionComparison
        detail={makeCorrectionDetail({
          round: 1,
          changeNote: null,
          returned: null,
          previous: null,
          changes: null,
          replaces: null,
        })}
      />,
    );
    expect(mounted.container.textContent).toBe("");
  });

  it("omits previous version button and diff when caller may not read previous version (changes/previous null)", () => {
    mounted = mountReact(
      <CorrectionComparison
        detail={makeCorrectionDetail({
          round: 2,
          changeNote: "Updated rate",
          returned: null,
          previous: null,
          changes: null,
        })}
        onOpenPrevious={vi.fn()}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Correction · round 2");
    expect(text).toContain("Updated rate");
    expect(text).not.toContain("Open previous version");
    expect(text).not.toContain("Previous total");
  });
});
