import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import { CorrectionComparison } from "./CorrectionComparison.js";
import { findButton, makeDetail, mount } from "./test-fixtures.js";

/** A second-round correction with every kind of change: fields, lines, total, files. */
function makeCorrectionDetail(
  overrides?: Partial<SubmissionDetail>,
): SubmissionDetail {
  return makeDetail({
    id: "sub-round-2",
    invoiceNo: "INV-042",
    total: 1100,
    replaces: "sub-round-1",
    can: ["accept", "reject"],
    round: 2,
    changeNote: "Corrected hours from 10 to 8 and attached revised timesheet",
    chainStartedAt: "2026-12-14T09:00:00.000Z",
    returned: { reason: "Hours should match the 8h timesheet.", byYou: true },
    previous: { submissionId: "sub-round-1", documentId: "inv-doc-1" },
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
      total: { before: 1000, after: 1100, currency: "USD" },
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
    evidence: [],
    ...overrides,
  });
}

describe("CorrectionComparison", () => {
  it("renders return reason, change note, total diff, fields, line items, evidence with ARIA table roles, and opens previous version", () => {
    const onOpenPrevious = vi.fn();
    const mounted = mount(
      <CorrectionComparison
        detail={makeCorrectionDetail()}
        onOpenPrevious={onOpenPrevious}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Changes since previous version");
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

    // L6: Explicit ARIA roles preserved for stacked mobile tables
    const tables = mounted.container.findAll(
      (el) => el.tagName === "TABLE" && el.getAttribute("role") === "table",
    );
    expect(tables.length).toBeGreaterThanOrEqual(2);

    const openPrevBtn = findButton(mounted, "Open previous version");
    expect(openPrevBtn).not.toBeNull();
    act(() => {
      openPrevBtn?.click();
    });
    expect(onOpenPrevious).toHaveBeenCalledWith("sub-round-1");
  });

  it("renders nothing for a round-1 first version with no correction metadata", () => {
    const mounted = mount(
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

  it("shows only a compact Change note (no empty diff card) when caller cannot read previous version (M1)", () => {
    const mounted = mount(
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
    expect(text).toContain("Change note:");
    expect(text).toContain("Updated rate");
    expect(text).not.toContain("Changes since previous version");
    expect(text).not.toContain("Open previous version");
    expect(text).not.toContain("Previous total");

    // And when changeNote is also null, renders nothing at all
    mounted.rerender(
      <CorrectionComparison
        detail={makeCorrectionDetail({
          round: 2,
          changeNote: null,
          returned: null,
          previous: null,
          changes: null,
        })}
        onOpenPrevious={vi.fn()}
      />,
    );
    expect(mounted.container.textContent).toBe("");
  });

  it("renders distinct evidence rows when the same attachment ref is attached to two line items (L4)", () => {
    const sharedRef = "attachment://v1:" + "c".repeat(64);
    const mounted = mount(
      <CorrectionComparison
        detail={makeCorrectionDetail({
          changes: {
            fields: [],
            lineItems: { added: [], removed: [], changed: [] },
            total: { before: 1000, after: 1000, currency: "USD" },
            evidence: {
              added: [
                {
                  ref: sharedRef,
                  kind: "receipt",
                  lineItemId: "line-1",
                  label: "Receipt-shared.pdf",
                },
                {
                  ref: sharedRef,
                  kind: "receipt",
                  lineItemId: "line-2",
                  label: "Receipt-shared.pdf",
                },
              ],
              removed: [],
            },
          },
        })}
      />,
    );

    const items = mounted.container.findAll((el) => el.tagName === "LI");
    expect(items).toHaveLength(2);
  });
});
