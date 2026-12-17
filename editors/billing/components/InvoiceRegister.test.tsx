import { act } from "react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { SubmissionSummary } from "../../../billing/protocol.js";
import {
  draftToBillingEntry,
  submissionToBillingEntry,
} from "../lib/roleViewModel.js";
import { getStageMeta } from "../vocabulary.js";
import { InvoiceRegister } from "./InvoiceRegister.js";
import {
  ALICE,
  findButton,
  findByLabel,
  lastButton,
  makeSummary,
  mount,
} from "./test-fixtures.js";

type Entry = ComponentProps<typeof InvoiceRegister>["pageEntries"][number];
type Scope = Parameters<typeof submissionToBillingEntry>[0]["scope"];

/** A row of a queue or list, from a submission summary. */
function row(
  scope: Scope,
  overrides: Partial<SubmissionSummary>,
  organizationName = "Powerhouse",
): ReturnType<typeof submissionToBillingEntry> {
  return submissionToBillingEntry({
    submission: makeSummary(overrides),
    organizationName,
    scope,
  });
}

/** A private draft, optionally linked to a submission. */
function draft(invoiceNo: string, linked: SubmissionSummary | null = null) {
  return draftToBillingEntry({
    doc: createInvoiceDocument({ global: { invoiceNo } }),
    address: ALICE,
    displayName: "Alice",
    sourceLabel: "This device",
    linkedSubmissionId: linked?.id ?? null,
    mine: linked ? [linked] : [],
  });
}

/** `entries` fills both the summary and the page; other props override. */
function register(
  props: Partial<ComponentProps<typeof InvoiceRegister>> & {
    entries?: Entry[];
  },
) {
  const { entries = [], ...rest } = props;
  return (
    <InvoiceRegister
      page="Review"
      headerNote="Powerhouse"
      summaryEntries={entries}
      pageEntries={entries}
      isFinancePage={false}
      showSummary={false}
      notice=""
      canCreateDraft={false}
      onOpen={vi.fn()}
      onCreateDraft={vi.fn()}
      {...rest}
    />
  );
}

describe("InvoiceRegister (Review, Decided by you, Payments Closed, Former member)", () => {
  it("offers no Export PDF on list rows: only the opened invoice's detail view has it (ticket 40)", () => {
    for (const page of ["My invoices", "Review", "Payments"] as const) {
      const mounted = mount(
        register({
          page,
          entries: [
            row(
              page === "My invoices"
                ? "contributor"
                : page === "Review"
                  ? "review"
                  : "payments",
              {
                id: `sub-${page}`,
                invoiceNo: "INV-301",
                status: page === "Payments" ? "ACCEPTED" : "ISSUED",
              },
            ),
          ],
          isFinancePage: page !== "My invoices",
        }),
      );
      expect(mounted.container.textContent).toContain("INV-301");
      expect(mounted.container.textContent).not.toContain("Export PDF");
      mounted.unmount();
    }
  });

  it("shows Correction · round N, Returned by you, return reason, and change note in Review and switches to Decided by you", () => {
    const correction = row("review", {
      id: "sub-corr-2",
      invoiceNo: "INV-010",
      submittedAt: "2026-12-16T10:00:00.000Z",
      chainStartedAt: "2026-12-10T09:00:00.000Z",
      round: 2,
      changeNote: "Adjusted hours from 10 to 8",
      returned: { reason: "Hours did not match timesheet", byYou: true },
    });
    const newerFirst = row("review", {
      id: "sub-new-1",
      invoiceNo: "INV-011",
      submittedAt: "2026-12-12T09:00:00.000Z",
      chainStartedAt: "2026-12-12T09:00:00.000Z",
      round: 1,
    });
    const decided = row("review", {
      id: "sub-decided-1",
      invoiceNo: "INV-007",
      status: "ACCEPTED",
    });
    const decidedOlder = row("review", {
      id: "sub-decided-0",
      invoiceNo: "INV-006",
      status: "ACCEPTED",
      submittedAt: "2026-12-02T10:00:00.000Z",
      updatedAt: "2026-12-02T10:00:00.000Z",
    });
    const mounted = mount(
      register({
        entries: [correction, newerFirst],
        decidedEntries: [decidedOlder, decided],
        isFinancePage: true,
        showSummary: true,
      }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Correction · round 2");
    expect(text).toContain("Returned by you");
    expect(text).toContain("Hours did not match timesheet");
    expect(text).toContain("Adjusted hours from 10 to 8");
    // Queue order preserved: the correction (chain started Dec 10) stays before INV-011 (Dec 12).
    expect(text.indexOf("INV-010")).toBeLessThan(text.indexOf("INV-011"));

    act(() => findButton(mounted, "Decided by you", true)?.click());
    const decidedText = mounted.container.textContent;
    expect(decidedText).toContain("INV-007");
    expect(decidedText).not.toContain("INV-010");
    // Decided by you opens newest first, not in queue order.
    expect(decidedText.indexOf("INV-007")).toBeLessThan(
      decidedText.indexOf("INV-006"),
    );

    // Decided by you is not a queue, so "Queue order" is not offered.
    const sortSelect = findByLabel(mounted, "Sort invoices");
    expect(sortSelect?.tagName).toBe("SELECT");
    const optionTexts = sortSelect?.options.map((o) => o.textContent) ?? [];
    expect(optionTexts).not.toContain("Queue order");
  });

  it("sorts the Review queue by chainStartedAt (the date displayed) when Newest is selected", () => {
    const olderChain = row("review", {
      id: "sub-older-chain",
      invoiceNo: "INV-OLDER-CHAIN",
      submittedAt: "2026-12-16T10:00:00.000Z",
      chainStartedAt: "2026-12-01T09:00:00.000Z",
      round: 2,
    });
    const newerChain = row("review", {
      id: "sub-newer-chain",
      invoiceNo: "INV-NEWER-CHAIN",
      submittedAt: "2026-12-12T09:00:00.000Z",
      chainStartedAt: "2026-12-12T09:00:00.000Z",
      round: 1,
    });
    const mounted = mount(
      register({
        entries: [olderChain, newerChain],
        isFinancePage: true,
        showSummary: true,
      }),
    );

    act(() => findByLabel(mounted, "Sort invoices")?.setInputValue("Newest"));

    const text = mounted.container.textContent;
    // By chainStartedAt: Dec 12 (INV-NEWER-CHAIN) comes before Dec 01 (INV-OLDER-CHAIN).
    expect(text.indexOf("INV-NEWER-CHAIN")).toBeLessThan(
      text.indexOf("INV-OLDER-CHAIN"),
    );
  });

  it("shows a Closed list in Payments with the closure reason directly on each row", () => {
    const active = row("payments", {
      id: "sub-pay-1",
      invoiceNo: "INV-201",
      status: "PAYMENTISSUE",
    });
    const closed = row("payments", {
      id: "sub-closed-1",
      invoiceNo: "INV-199",
      status: "PAYMENTCLOSED",
      closureReason: "UNDERPAID",
    });
    const mounted = mount(
      register({
        page: "Payments",
        entries: [active],
        closedPaymentEntries: [closed],
        isFinancePage: true,
        showSummary: true,
      }),
    );

    expect(mounted.container.textContent).toContain("INV-201");
    expect(mounted.container.textContent).toContain("Payment problem");
    expect(mounted.container.textContent).not.toContain("INV-199");

    const closedTab = findButton(mounted, "Closed", true);
    expect(closedTab).not.toBeNull();
    act(() => closedTab?.click());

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
    const queued = row("payments", {
      id: "sub-queued",
      invoiceNo: "INV-QUEUED",
      status: "ACCEPTED",
    });
    const paid = (id: string, total: number, currency: string, at: string) =>
      row("payments", {
        id,
        invoiceNo: id.toUpperCase(),
        status: "PAYMENTRECEIVED",
        total,
        currency,
        paidAt: at,
        updatedAt: at,
      });
    const onTab = vi.fn();
    const mounted = mount(
      register({
        page: "Payments",
        entries: [queued],
        paidEntries: [
          paid("inv-p1", 1200, "USD", thisMonth),
          paid("inv-p2", 300, "USD", thisMonth),
          paid("inv-p3", 80, "EUR", thisMonth),
          paid("inv-p4", 500, "USD", earlier.toISOString()),
        ],
        onPaymentsTabChange: onTab,
        paymentsTab: "Paid",
        isFinancePage: true,
      }),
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
    act(() => findButton(mounted, "Payment queue", true)?.click());
    expect(onTab).toHaveBeenCalledWith("Payment queue");
  });

  it("shows an empty Paid tab with no totals for months that have none", () => {
    const mounted = mount(
      register({
        page: "Payments",
        paidEntries: [],
        paymentsTab: "Paid",
        isFinancePage: true,
      }),
    );
    const text = mounted.container.textContent;
    expect(text).toContain("No paid invoices yet");
    expect(text).toContain("Paid this month");
    expect(text).toContain("Nothing paid yet");
  });

  it("shows Issuer column for former members when organization name is absent and hides New invoice", () => {
    const ownSent = row(
      "contributor",
      {
        id: "sub-former-1",
        invoiceNo: "INV-301",
        status: "PAYMENTSENT",
      },
      "",
    );
    const mounted = mount(
      register({
        page: "My invoices",
        headerNote: "Alice · Former member",
        entries: [ownSent],
        isFormerMember: true,
      }),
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
    const mounted = mount(
      register({
        page: "Drafts",
        headerNote: "Alice · This device",
        canCreateDraft: true,
        creatingDraft: true,
      }),
    );

    const createBtn = findButton(mounted, "Creating");
    expect(createBtn).not.toBeNull();
    expect(createBtn?.disabled).toBe(true);
    expect(createBtn?.getAttribute("aria-busy")).toBe("true");
  });

  it("labels finally rejected invoices 'Rejected for good' (never Returned), separates them in the status filter, and agrees on Drafts summary totals", () => {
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
    const returned = row(
      "contributor",
      {
        id: "sub-ret-1",
        invoiceNo: "ALI-2026-002",
        status: "REJECTED",
        total: 4500,
        rejection: { reason: "Missing hours", final: false },
      },
      "Acme Operations",
    );
    const finalRejected = row(
      "contributor",
      {
        id: "sub-final-1",
        invoiceNo: "ALI-2026-007",
        status: "REJECTED",
        total: 4200,
        rejection: { reason: "Duplicate invoice", final: true },
      },
      "Acme Operations",
    );
    const entries = [privateDraft, returned, finalRejected];
    const mounted = mount(
      register({
        page: "My invoices",
        headerNote: "Alice · This device",
        entries,
        showSummary: true,
        canCreateDraft: true,
      }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Rejected for good");
    expect(text).toContain("Returned");
    // The summary card counts only the one private draft ($500.00).
    expect(text).toContain("$500.00");
    expect(text).toContain("1 invoice");

    // The status filter separates "Rejected for good" from "Returned".
    const statusSelect = findByLabel(mounted, "Filter by status");
    const filterLabels = statusSelect?.options.map((o) => o.textContent) ?? [];
    expect(filterLabels).toContain("Returned");
    expect(filterLabels).toContain("Rejected for good");

    act(() => statusSelect?.setInputValue("REJECTED_FINAL"));
    expect(mounted.container.textContent).toContain("ALI-2026-007");
    expect(mounted.container.textContent).not.toContain("ALI-2026-002");

    // The Drafts page says "Private drafts", never "Private drafts & returns".
    mounted.rerender(
      register({
        page: "Drafts",
        headerNote: "Alice · This device",
        summaryEntries: entries,
        pageEntries: [privateDraft],
        canCreateDraft: true,
      }),
    );
    expect(mounted.container.textContent).toContain("To submit");
    expect(mounted.container.textContent).not.toContain(
      "Private drafts & returns",
    );
  });
});

describe("InvoiceRegister Drafts groups", () => {
  const drafts = (entries: Entry[], props = {}) =>
    register({
      page: "Drafts",
      headerNote: "Alice",
      entries,
      canCreateDraft: true,
      ...props,
    });

  it("lists To submit and Submitted groups and opens the submission", () => {
    const fresh = draft("INV-NEW");
    const sent = draft("INV-SENT", makeSummary({ id: "sub-live" }));
    const onOpenSubmission = vi.fn();
    const mounted = mount(drafts([fresh, sent], { onOpenSubmission }));

    const text = mounted.container.textContent;
    expect(text).toContain("To submit 1");
    expect(text).toContain("Submitted 1");
    expect(text).toContain("INV-SENT");
    expect(text).toContain(getStageMeta("ISSUED", false)[0]);
    const view = findButton(mounted, "View submission", true);
    expect(view).not.toBeNull();
    act(() => view?.click());
    expect(onOpenSubmission).toHaveBeenCalledWith("sub-live");
  });

  it("marks both Drafts group headings with bl-group-heading, and offers no View submission when the page cannot open submissions", () => {
    const mounted = mount(
      drafts([
        draft("INV-NEW"),
        draft("INV-SENT", makeSummary({ id: "sub-live" })),
      ]),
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
    expect(findButton(mounted, "View submission", true)).toBeNull();
  });

  it("opens the private draft from the Submitted group and shows a returned draft as Returned", () => {
    const sent = draft("INV-SENT", makeSummary({ id: "sub-live" }));
    const returned = draft(
      "INV-RET",
      makeSummary({
        id: "sub-ret",
        invoiceNo: "INV-RET",
        status: "REJECTED",
        rejection: { reason: "Fix hours", final: false },
      }),
    );
    const onOpen = vi.fn();
    const mounted = mount(
      drafts([sent, returned], { onOpen, onOpenSubmission: vi.fn() }),
    );

    const openDraft = findByLabel(mounted, "Open draft INV-SENT");
    expect(openDraft?.textContent).toBe("Open draft");
    act(() => openDraft?.click());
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

  it("hides the Submitted group when empty", () => {
    const mounted = mount(drafts([draft("INV-NEW")]));
    expect(mounted.container.textContent).not.toContain("Submitted");
  });
});

describe("deleting a private draft from the lists (ticket 41)", () => {
  function located(
    invoiceNo: string,
    location: "device" | "personal",
    linked: SubmissionSummary | null = null,
  ) {
    return draftToBillingEntry({
      doc: createInvoiceDocument({ global: { invoiceNo } }),
      address: ALICE,
      displayName: "Alice",
      sourceLabel:
        location === "device" ? "This device" : "Personal Switchboard",
      linkedSubmissionId: linked?.id ?? null,
      location,
      mine: linked ? [linked] : [],
    });
  }

  function dialogOf(mounted: ReturnType<typeof mount>) {
    return mounted.container.findOne((el) => el.tagName === "DIALOG");
  }

  it("gives each private draft row, and no submission row, a keyboard-reachable delete control with its own name", () => {
    const mine = located("ALI-DRAFT-1", "device");
    const submitted = row("contributor", { id: "sub-1", invoiceNo: "INV-1" });
    const mounted = mount(
      register({
        page: "My invoices",
        entries: [mine, submitted],
        onDeleteDraft: vi.fn(),
      }),
    );
    const control = findByLabel(mounted, "Delete draft ALI-DRAFT-1");
    expect(control?.tagName).toBe("BUTTON");
    expect(control?.getAttribute("type")).toBe("button");
    expect(control?.disabled).toBe(false);
    expect(findByLabel(mounted, "Delete draft INV-1")).toBeNull();
    expect(
      mounted.container.findAll((el) =>
        (el.getAttribute("aria-label") ?? "").startsWith("Delete draft"),
      ),
    ).toHaveLength(1);
  });

  it("has no delete control when the page offers no delete", () => {
    const mounted = mount(
      register({
        page: "My invoices",
        entries: [located("ALI-DRAFT-1", "device")],
      }),
    );
    expect(findByLabel(mounted, "Delete draft ALI-DRAFT-1")).toBeNull();
  });

  it("asks first without opening the draft; Cancel and Escape change nothing", () => {
    const onOpen = vi.fn();
    const onDeleteDraft = vi.fn(() => Promise.resolve());
    const mounted = mount(
      register({
        page: "Drafts",
        entries: [located("ALI-DRAFT-1", "device")],
        onOpen,
        onDeleteDraft,
      }),
    );
    act(() => findByLabel(mounted, "Delete draft ALI-DRAFT-1")?.click());
    expect(onOpen).not.toHaveBeenCalled();
    const dialog = dialogOf(mounted);
    expect(dialog?.textContent).toContain("Delete this draft?");
    expect(dialog?.textContent).toContain(
      '"ALI-DRAFT-1" and its files will be removed from this device. This cannot be undone.',
    );
    expect(findButton(mounted, "Cancel", true)).not.toBeNull();
    expect(lastButton(mounted, "Delete draft")).not.toBeNull();

    act(() => findButton(mounted, "Cancel", true)?.click());
    expect(dialogOf(mounted)).toBeNull();

    act(() => findByLabel(mounted, "Delete draft ALI-DRAFT-1")?.click());
    const escape = new Event("cancel", { cancelable: true });
    act(() => {
      dialogOf(mounted)?.dispatchEvent(escape as never);
    });
    expect(dialogOf(mounted)).toBeNull();
    expect(onDeleteDraft).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("deletes the confirmed draft and closes the dialog", async () => {
    const entry = located("ALI-DRAFT-1", "device");
    const onDeleteDraft = vi.fn(() => Promise.resolve());
    const mounted = mount(
      register({ page: "My invoices", entries: [entry], onDeleteDraft }),
    );
    act(() => findByLabel(mounted, "Delete draft ALI-DRAFT-1")?.click());
    await act(async () => {
      lastButton(mounted, "Delete draft")?.click();
      await Promise.resolve();
    });
    expect(onDeleteDraft).toHaveBeenCalledWith(entry);
    expect(dialogOf(mounted)).toBeNull();
  });

  it("shows a failure in the dialog and keeps the draft", async () => {
    const onDeleteDraft = vi.fn(() =>
      Promise.reject(new Error("Your private draft is in another drive.")),
    );
    const mounted = mount(
      register({
        page: "My invoices",
        entries: [located("ALI-DRAFT-1", "device")],
        onDeleteDraft,
      }),
    );
    act(() => findByLabel(mounted, "Delete draft ALI-DRAFT-1")?.click());
    await act(async () => {
      lastButton(mounted, "Delete draft")?.click();
      await Promise.resolve();
    });
    const alert = dialogOf(mounted)?.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alert?.textContent).toBe("Your private draft is in another drive.");
    expect(lastButton(mounted, "Delete draft")?.disabled).toBe(false);
    expect(mounted.container.textContent).toContain("ALI-DRAFT-1");
  });

  it("says where a personal draft goes, and that a submitted invoice stays with the organization", () => {
    const linked = makeSummary({ id: "sub-9", status: "ISSUED" });
    const mounted = mount(
      register({
        page: "Drafts",
        entries: [located("ALI-SENT-1", "personal", linked)],
        onDeleteDraft: vi.fn(),
      }),
    );
    // The submitted draft sits in the "Submitted" group, still deletable.
    act(() => findByLabel(mounted, "Delete draft ALI-SENT-1")?.click());
    const text = dialogOf(mounted)?.textContent ?? "";
    expect(text).toContain("removed from your personal Switchboard");
    expect(text).toContain("Billing cannot delete them there");
    expect(text).toContain(
      "The invoice you submitted from it stays with your organization.",
    );
  });
});
