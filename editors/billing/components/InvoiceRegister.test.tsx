import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubmissionSummary } from "../../../billing/protocol.js";
import { submissionToBillingEntry } from "../lib/roleViewModel.js";
import { InvoiceRegister } from "./InvoiceRegister.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

const ALICE = "0x1111111111111111111111111111111111111111";

function makeSummary(overrides: Partial<SubmissionSummary>): SubmissionSummary {
  return {
    id: "sub-1",
    contributor: { address: ALICE, name: "Alice" },
    invoiceNo: "INV-101",
    issuerName: "Alice Consulting",
    currency: "USD",
    total: 1200,
    status: "ISSUED",
    submittedAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    payAfter: null,
    rejection: null,
    replaces: null,
    replacedBy: null,
    can: [],
    ...overrides,
  };
}

describe("InvoiceRegister (Review, Decided by you, Payments Closed, Former member)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("shows Correction · round N, Returned by you, return reason, and change note in Review and switches to Decided by you", () => {
    const correctionEntry = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-corr-2",
        invoiceNo: "INV-010",
        status: "ISSUED",
        submittedAt: "2026-12-16T10:00:00.000Z",
        chainStartedAt: "2026-12-10T09:00:00.000Z",
        round: 2,
        changeNote: "Adjusted hours from 10 to 8",
        returned: { reason: "Hours did not match timesheet", byYou: true },
      }),
      organizationName: "Powerhouse",
      scope: "review",
    });

    const newerFirstEntry = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-new-1",
        invoiceNo: "INV-011",
        status: "ISSUED",
        submittedAt: "2026-12-12T09:00:00.000Z",
        chainStartedAt: "2026-12-12T09:00:00.000Z",
        round: 1,
      }),
      organizationName: "Powerhouse",
      scope: "review",
    });

    const decidedEntry = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-decided-1",
        invoiceNo: "INV-007",
        status: "ACCEPTED",
      }),
      organizationName: "Powerhouse",
      scope: "review",
    });

    mounted = mountReact(
      <InvoiceRegister
        page="Review"
        headerNote="Powerhouse"
        summaryEntries={[correctionEntry, newerFirstEntry]}
        pageEntries={[correctionEntry, newerFirstEntry]}
        decidedEntries={[decidedEntry]}
        isFinancePage={true}
        showSummary={true}
        notice=""
        canCreateDraft={false}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Correction · round 2");
    expect(text).toContain("Returned by you");
    expect(text).toContain("Hours did not match timesheet");
    expect(text).toContain("Adjusted hours from 10 to 8");
    // Queue order preserved: correction (chainStartedAt Dec 10) stays before INV-011 (Dec 12)
    expect(text.indexOf("INV-010")).toBeLessThan(text.indexOf("INV-011"));

    // Switch to Decided by you
    const decidedTab = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent === "Decided by you",
    );
    expect(decidedTab).not.toBeNull();
    act(() => {
      decidedTab?.click();
    });

    const decidedText = mounted.container.textContent;
    expect(decidedText).toContain("INV-007");
    expect(decidedText).not.toContain("INV-010");

    // L7: Decided by you is not a queue, so "Queue order" is not offered
    const sortSelect = mounted.container.findOne(
      (el) =>
        el.tagName === "SELECT" &&
        el.getAttribute("aria-label") === "Sort invoices",
    );
    const optionTexts = sortSelect?.options.map((o) => o.textContent) ?? [];
    expect(optionTexts).not.toContain("Queue order");
  });

  it("sorts the Review queue by chainStartedAt (the date displayed) when Oldest or Newest is selected (L7)", () => {
    const olderChain = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-older-chain",
        invoiceNo: "INV-OLDER-CHAIN",
        status: "ISSUED",
        submittedAt: "2026-12-16T10:00:00.000Z",
        chainStartedAt: "2026-12-01T09:00:00.000Z",
        round: 2,
      }),
      organizationName: "Powerhouse",
      scope: "review",
    });
    const newerChain = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-newer-chain",
        invoiceNo: "INV-NEWER-CHAIN",
        status: "ISSUED",
        submittedAt: "2026-12-12T09:00:00.000Z",
        chainStartedAt: "2026-12-12T09:00:00.000Z",
        round: 1,
      }),
      organizationName: "Powerhouse",
      scope: "review",
    });

    mounted = mountReact(
      <InvoiceRegister
        page="Review"
        headerNote="Powerhouse"
        summaryEntries={[olderChain, newerChain]}
        pageEntries={[olderChain, newerChain]}
        isFinancePage={true}
        showSummary={true}
        notice=""
        canCreateDraft={false}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );

    const sortSelect = mounted.container.findOne(
      (el) =>
        el.tagName === "SELECT" &&
        el.getAttribute("aria-label") === "Sort invoices",
    );
    act(() => {
      sortSelect?.setInputValue("Newest");
    });

    const text = mounted.container.textContent;
    // By chainStartedAt: Dec 12 (INV-NEWER-CHAIN) comes before Dec 01 (INV-OLDER-CHAIN)
    expect(text.indexOf("INV-NEWER-CHAIN")).toBeLessThan(
      text.indexOf("INV-OLDER-CHAIN"),
    );
  });

  it("shows a Closed list in Payments with closureReason directly on each row (07k §4b)", () => {
    const activePayment = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-pay-1",
        invoiceNo: "INV-201",
        status: "PAYMENTISSUE",
      }),
      organizationName: "Powerhouse",
      scope: "payments",
    });
    const closedPayment = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-closed-1",
        invoiceNo: "INV-199",
        status: "PAYMENTCLOSED",
        closureReason: "UNDERPAID",
      }),
      organizationName: "Powerhouse",
      scope: "payments",
    });

    mounted = mountReact(
      <InvoiceRegister
        page="Payments"
        headerNote="Powerhouse"
        summaryEntries={[activePayment]}
        pageEntries={[activePayment]}
        closedPaymentEntries={[closedPayment]}
        isFinancePage={true}
        showSummary={true}
        notice=""
        canCreateDraft={false}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );

    expect(mounted.container.textContent).toContain("INV-201");
    expect(mounted.container.textContent).toContain("Payment problem");
    expect(mounted.container.textContent).not.toContain("INV-199");

    const closedTab = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent === "Closed",
    );
    expect(closedTab).not.toBeNull();
    act(() => {
      closedTab?.click();
    });

    const closedText = mounted.container.textContent;
    expect(closedText).toContain("INV-199");
    expect(closedText).toContain("Underpaid");
    expect(closedText.toLowerCase()).not.toContain("reopen");
    expect(closedText).not.toContain("INV-201");
  });

  it("shows Issuer column for former members when organization name is absent (L8) and hides New invoice", () => {
    const ownSent = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-former-1",
        invoiceNo: "INV-301",
        issuerName: "Alice Consulting",
        status: "PAYMENTSENT",
      }),
      organizationName: "",
      scope: "contributor",
    });

    mounted = mountReact(
      <InvoiceRegister
        page="My invoices"
        headerNote="Alice · Former member"
        summaryEntries={[ownSent]}
        pageEntries={[ownSent]}
        isFinancePage={false}
        isFormerMember={true}
        showSummary={false}
        notice=""
        canCreateDraft={false}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("You are a former member of this organization");
    expect(text).toContain("Issuer");
    expect(text).toContain("Alice Consulting");
    expect(text).not.toContain("Submitted invoice");
    expect(text).toContain("INV-301");
    expect(text).not.toContain("New invoice");
  });

  it("gives the empty-state New invoice button a pending Creating state while a draft is created", () => {
    mounted = mountReact(
      <InvoiceRegister
        page="Drafts"
        headerNote="Alice · This device"
        summaryEntries={[]}
        pageEntries={[]}
        isFinancePage={false}
        showSummary={false}
        notice=""
        canCreateDraft={true}
        creatingDraft={true}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );

    const createBtn = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Creating"),
    );
    expect(createBtn).not.toBeNull();
    expect(createBtn?.disabled).toBe(true);
    expect(createBtn?.getAttribute("aria-busy")).toBe("true");
  });
});
