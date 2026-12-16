import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { SubmissionSummary } from "../../../billing/protocol.js";
import {
  draftToBillingEntry,
  submissionToBillingEntry,
} from "../lib/roleViewModel.js";
import { getStageMeta } from "../vocabulary.js";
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

  it("shows a Paid tab in Payments with this month's and earlier months' totals per currency (ADR 0017)", () => {
    const now = new Date();
    const thisMonth = new Date(
      now.getFullYear(),
      now.getMonth(),
      10,
      12,
    ).toISOString();
    const earlier = new Date(now.getFullYear() - 1, 2, 10, 12);
    const queued = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-queued",
        invoiceNo: "INV-QUEUED",
        status: "ACCEPTED",
      }),
      organizationName: "Powerhouse",
      scope: "payments",
    });
    const paid = (id: string, total: number, currency: string, at: string) =>
      submissionToBillingEntry({
        submission: makeSummary({
          id,
          invoiceNo: id.toUpperCase(),
          status: "PAYMENTRECEIVED",
          total,
          currency,
          paidAt: at,
          updatedAt: at,
        }),
        organizationName: "Powerhouse",
        scope: "payments",
      });
    const paidEntries = [
      paid("inv-p1", 1200, "USD", thisMonth),
      paid("inv-p2", 300, "USD", thisMonth),
      paid("inv-p3", 80, "EUR", thisMonth),
      paid("inv-p4", 500, "USD", earlier.toISOString()),
    ];
    const onTab = vi.fn();
    mounted = mountReact(
      <InvoiceRegister
        page="Payments"
        headerNote="Powerhouse"
        summaryEntries={[queued]}
        pageEntries={[queued]}
        paidEntries={paidEntries}
        onPaymentsTabChange={onTab}
        paymentsTab="Paid"
        isFinancePage={true}
        showSummary={false}
        notice=""
        canCreateDraft={false}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );
    const text = mounted.container.textContent;
    expect(text).toContain("INV-P1");
    expect(text).toContain("INV-P4");
    expect(text).not.toContain("INV-QUEUED");
    expect(text).toContain("4 paid by you");
    const totals = mounted.container.findOne(
      (el) =>
        el.tagName === "SECTION" &&
        el.getAttribute("aria-labelledby") === "bl-paid-totals-title",
    );
    expect(totals).not.toBeNull();
    const totalsText = totals!.textContent;
    expect(totalsText).toContain("Paid this month");
    expect(totalsText).toContain("$1,500.00");
    expect(totalsText).toContain("€80.00");
    expect(totalsText).toContain("3 invoices");
    const earlierLabel = new Intl.DateTimeFormat("en-GB", {
      month: "long",
      year: "numeric",
    }).format(earlier);
    expect(totalsText).toContain(earlierLabel);
    expect(totalsText).toContain("$500.00");
    expect(totalsText.indexOf("Paid this month")).toBeLessThan(
      totalsText.indexOf(earlierLabel),
    );

    // The Paid tab is one of the Payments lists, and switching reports it.
    const queueTab = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent === "Payment queue",
    );
    act(() => {
      queueTab?.click();
    });
    expect(onTab).toHaveBeenCalledWith("Payment queue");
  });

  it("shows an empty Paid tab with no totals for months that have none", () => {
    mounted = mountReact(
      <InvoiceRegister
        page="Payments"
        headerNote="Powerhouse"
        summaryEntries={[]}
        pageEntries={[]}
        paidEntries={[]}
        paymentsTab="Paid"
        isFinancePage={true}
        showSummary={false}
        notice=""
        canCreateDraft={false}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );
    const text = mounted.container.textContent;
    expect(text).toContain("No paid invoices yet");
    expect(text).toContain("Paid this month");
    expect(text).toContain("Nothing paid yet");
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

  it("labels finally rejected invoices 'Rejected for good' (never Returned), separates them in the status filter, and agrees on Drafts summary totals (issues 4 & 7)", () => {
    const privateDraft = draftToBillingEntry({
      doc: createInvoiceDocument({
        global: {
          invoiceNo: "ALI-DRAFT-1",
          currency: "USD",
          totalPriceTaxIncl: 500,
        },
      }),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
      linkedSubmissionId: null,
    });
    const returnedEntry = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-ret-1",
        invoiceNo: "ALI-2026-002",
        status: "REJECTED",
        total: 4500,
        rejection: { reason: "Missing hours", final: false },
      }),
      organizationName: "Acme Operations",
      scope: "contributor",
    });
    const finalRejectedEntry = submissionToBillingEntry({
      submission: makeSummary({
        id: "sub-final-1",
        invoiceNo: "ALI-2026-007",
        status: "REJECTED",
        total: 4200,
        rejection: { reason: "Duplicate invoice", final: true },
      }),
      organizationName: "Acme Operations",
      scope: "contributor",
    });

    const entries = [privateDraft, returnedEntry, finalRejectedEntry];

    mounted = mountReact(
      <InvoiceRegister
        page="My invoices"
        headerNote="Alice · This device"
        summaryEntries={entries}
        pageEntries={entries}
        isFinancePage={false}
        showSummary={true}
        notice=""
        canCreateDraft={true}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Rejected for good");
    expect(text).toContain("Returned");
    // Summary card counts only the 1 private draft ($500.00), matching counts.Drafts.
    expect(text).toContain("$500.00");
    expect(text).toContain("1 invoice");

    // Status filter separates "Rejected for good" from "Returned".
    const statusSelect = mounted.container.findOne(
      (el) =>
        el.tagName === "SELECT" &&
        el.getAttribute("aria-label") === "Filter by status",
    );
    const filterLabels = statusSelect?.options.map((o) => o.textContent) ?? [];
    expect(filterLabels).toContain("Returned");
    expect(filterLabels).toContain("Rejected for good");

    act(() => {
      statusSelect?.setInputValue("REJECTED_FINAL");
    });
    expect(mounted.container.textContent).toContain("ALI-2026-007");
    expect(mounted.container.textContent).not.toContain("ALI-2026-002");

    // Drafts page uses "Private drafts" subtitle (never "Private drafts & returns").
    mounted.rerender(
      <InvoiceRegister
        page="Drafts"
        headerNote="Alice · This device"
        summaryEntries={entries}
        pageEntries={[privateDraft]}
        isFinancePage={false}
        showSummary={false}
        notice=""
        canCreateDraft={true}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );
    expect(mounted.container.textContent).toContain("To submit");
    expect(mounted.container.textContent).not.toContain(
      "Private drafts & returns",
    );
  });
});

describe("InvoiceRegister Drafts groups", () => {
  let mounted: MountedTree | null = null;
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("lists To submit and Submitted groups and opens the submission", () => {
    const mkDraft = (no: string, linked: SubmissionSummary | null) =>
      draftToBillingEntry({
        doc: createInvoiceDocument({
          global: { invoiceNo: no, currency: "USD" },
        }),
        address: ALICE,
        displayName: "Alice",
        sourceLabel: "This device",
        linkedSubmissionId: linked?.id ?? null,
        mine: linked ? [linked] : [],
      });
    const live = makeSummary({ id: "sub-live", status: "ISSUED" });
    const fresh = mkDraft("INV-NEW", null);
    const sent = mkDraft("INV-SENT", live);
    const onOpenSubmission = vi.fn();

    mounted = mountReact(
      <InvoiceRegister
        page="Drafts"
        headerNote="Alice"
        summaryEntries={[fresh, sent]}
        pageEntries={[fresh, sent]}
        isFinancePage={false}
        showSummary={false}
        notice=""
        canCreateDraft={true}
        onOpen={vi.fn()}
        onOpenSubmission={onOpenSubmission}
        onCreateDraft={vi.fn()}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("To submit 1");
    expect(text).toContain("Submitted 1");
    expect(text).toContain("INV-SENT");
    expect(text).toContain(getStageMeta("ISSUED", false)[0]);
    const view = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent === "View submission",
    );
    expect(view).not.toBeNull();
    act(() => {
      view?.click();
    });
    expect(onOpenSubmission).toHaveBeenCalledWith("sub-live");
  });

  it("opens the private draft from the Submitted group and shows a returned draft as Returned (D11, ticket 21)", () => {
    const mkDraft = (no: string, linked: SubmissionSummary | null) =>
      draftToBillingEntry({
        doc: createInvoiceDocument({
          global: { invoiceNo: no, currency: "USD" },
        }),
        address: ALICE,
        displayName: "Alice",
        sourceLabel: "This device",
        linkedSubmissionId: linked?.id ?? null,
        mine: linked ? [linked] : [],
      });
    const sent = mkDraft(
      "INV-SENT",
      makeSummary({ id: "sub-live", status: "ISSUED" }),
    );
    const returned = mkDraft(
      "INV-RET",
      makeSummary({
        id: "sub-ret",
        invoiceNo: "INV-RET",
        status: "REJECTED",
        rejection: { reason: "Fix hours", final: false },
      }),
    );
    const onOpen = vi.fn();

    mounted = mountReact(
      <InvoiceRegister
        page="Drafts"
        headerNote="Alice"
        summaryEntries={[sent, returned]}
        pageEntries={[sent, returned]}
        isFinancePage={false}
        showSummary={false}
        notice=""
        canCreateDraft={true}
        onOpen={onOpen}
        onOpenSubmission={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );

    const openDraft = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.getAttribute("aria-label") === "Open draft INV-SENT",
    );
    expect(openDraft?.textContent).toBe("Open draft");
    act(() => {
      openDraft?.click();
    });
    expect(onOpen).toHaveBeenCalledWith(sent);

    const returnedRow = mounted.container.findOne(
      (el) => el.tagName === "TR" && el.textContent.includes("INV-RET"),
    );
    expect(returnedRow?.textContent).toContain(
      getStageMeta("REJECTED", false)[0],
    );
    expect(returnedRow?.textContent).not.toContain(
      getStageMeta("DRAFT", false)[0],
    );
  });

  it("marks both Drafts group headings with bl-group-heading when the Submitted group is shown", () => {
    const fresh = draftToBillingEntry({
      doc: createInvoiceDocument({ global: { invoiceNo: "INV-NEW" } }),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
      linkedSubmissionId: null,
    });
    const sent = draftToBillingEntry({
      doc: createInvoiceDocument({ global: { invoiceNo: "INV-SENT" } }),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
      linkedSubmissionId: "sub-live",
      mine: [makeSummary({ id: "sub-live", status: "ISSUED" })],
    });

    mounted = mountReact(
      <InvoiceRegister
        page="Drafts"
        headerNote="Alice"
        summaryEntries={[fresh, sent]}
        pageEntries={[fresh, sent]}
        isFinancePage={false}
        showSummary={false}
        notice=""
        canCreateDraft={true}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );

    const toSubmitHeading = mounted.container.findOne(
      (el) => el.tagName === "H3" && el.textContent.includes("To submit"),
    );
    const submittedHeading = mounted.container.findOne(
      (el) => el.tagName === "H3" && el.id === "bl-submitted-title",
    );
    expect(toSubmitHeading?.className.split(" ")).toContain("bl-group-heading");
    expect(submittedHeading?.className.split(" ")).toContain(
      "bl-group-heading",
    );
  });

  it("hides the Submitted group when empty", () => {
    const fresh = draftToBillingEntry({
      doc: createInvoiceDocument({ global: { invoiceNo: "INV-NEW" } }),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
      linkedSubmissionId: null,
    });
    mounted = mountReact(
      <InvoiceRegister
        page="Drafts"
        headerNote="Alice"
        summaryEntries={[fresh]}
        pageEntries={[fresh]}
        isFinancePage={false}
        showSummary={false}
        notice=""
        canCreateDraft={true}
        onOpen={vi.fn()}
        onCreateDraft={vi.fn()}
      />,
    );
    expect(mounted.container.textContent).not.toContain("Submitted");
  });
});
