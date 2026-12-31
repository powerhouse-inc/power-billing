import { StrictMode, act } from "react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindPHStoreToWindow,
  createPHStore,
  subscribePHStore,
} from "@powerhousedao/reactor-browser";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import {
  ALICE,
  BOB,
  CLAIRE,
  ORG_ENDPOINT,
  findButton,
  lastButton,
  makeDetail,
  mount,
} from "./test-fixtures.js";
import type * as EditorGuards from "../private/editor-guards.js";
import type { InvoiceState } from "../private/index.js";
import type * as InvoicePdfModule from "../lib/invoicePdf.js";

// reactor-browser decides at import time whether it runs in a browser; give it
// a window so its store setters work under Vitest's Node environment.
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  g.window ??= {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    location: { href: "https://connect.example/" },
  };
});

// The real guard (useEditorGuards -> holdPrivateAttachmentService) stands in
// for PublishedInvoice, so the hold/swap ordering is the production one. Only
// the heavy invoice editor it embeds is left out.
vi.mock("../private/index.js", async () => {
  const guards = await vi.importActual<typeof EditorGuards>(
    "../private/editor-guards.js",
  );
  return {
    PublishedInvoice: () => {
      guards.useEditorGuards();
      return <div data-testid="published-invoice" />;
    },
  };
});

// Export PDF (ticket 40): the renderer and the download are stand-ins, so a
// test sees what would be drawn and saved without rendering a real PDF.
const pdfMocks = vi.hoisted(() => {
  const blob = new Blob(["%PDF-1.7 test"], { type: "application/pdf" });
  return {
    blob,
    document: { type: "invoice-pdf-document" },
    pdf: vi.fn((_document: unknown) => ({
      toBlob: () => Promise.resolve(blob),
    })),
    invoicePdfDocument:
      vi.fn<(invoice: InvoiceState, fiatMode: boolean) => unknown>(),
    downloadBlob: vi.fn(),
  };
});
vi.mock("@react-pdf/renderer", () => ({ pdf: pdfMocks.pdf }));
vi.mock("./InvoicePdfDocument.js", () => ({
  invoicePdfDocument: pdfMocks.invoicePdfDocument,
}));
vi.mock("../lib/invoicePdf.js", async (importOriginal) => ({
  ...(await importOriginal<typeof InvoicePdfModule>()),
  downloadBlob: pdfMocks.downloadBlob,
}));

import { SubmissionDetailView } from "./SubmissionDetailView.js";

const FIONA = BOB;
const ROUTING = {
  bank: {
    name: "ING Bank",
    accountNum: "NL91INGB0417164300",
    accountType: null,
    beneficiary: "Alice Consulting BV",
    BIC: "INGBNL2A",
    SWIFT: null,
    ABA: null,
    memo: null,
    intermediaryBank: null,
    address: {
      streetAddress: "Bijlmerdreef 106",
      extendedAddress: null,
      city: "Amsterdam",
      postalCode: null,
      country: "NL",
      stateProvince: null,
    },
  },
  wallet: { chainName: "Base", chainId: "8453", address: CLAIRE },
};

type ViewProps = Partial<ComponentProps<typeof SubmissionDetailView>>;

/** The detail screen as a contributor sees it, unless `props` say otherwise. */
function view(detail: SubmissionDetail, props: ViewProps = {}) {
  return (
    <SubmissionDetailView
      detail={detail}
      organizationName="Powerhouse"
      endpointUrl={ORG_ENDPOINT}
      meAddress={ALICE}
      meRoles={["contributor"]}
      loading={false}
      onBack={vi.fn()}
      onRunCommand={vi.fn(() => Promise.resolve())}
      {...props}
    />
  );
}

/** The finance-side viewer: an address that is not the contributor's. */
function asFinance(
  detail: SubmissionDetail,
  roles: ViewProps["meRoles"],
  props: ViewProps = {},
) {
  return view(detail, { meAddress: FIONA, meRoles: roles, ...props });
}

function historyEntry(
  kind: string,
  status: string,
  extra: Record<string, unknown> = {},
) {
  return {
    at: "2026-12-15T11:00:00.000Z",
    actor: FIONA,
    actorName: "Fiona",
    action: kind,
    kind,
    detail: null,
    status,
    ...extra,
  } as SubmissionDetail["history"][number];
}

describe("SubmissionDetailView (organization attachments scoped to Shared files)", () => {
  const initialService = {
    name: "initial-service",
    reserve: vi.fn(),
    stat: vi.fn(),
    get: vi.fn(),
    getDownloadTarget: vi.fn(),
  };
  let seen: unknown[] = [];
  let unsubscribe: () => void = () => undefined;
  let store: ReturnType<typeof createPHStore>;

  beforeEach(() => {
    store = createPHStore({
      attachmentService: initialService,
    });
    bindPHStoreToWindow(store);
    seen = [store.attachmentService];
    unsubscribe = subscribePHStore(
      store,
      () => seen.push(store.attachmentService),
      "attachmentService",
    );
  });

  afterEach(() => {
    unsubscribe();
  });

  it.each([false, true])(
    "never installs the organization service globally; the private guard holds from mount to unmount (StrictMode %s)",
    async (strict) => {
      const tree = view(makeDetail(), { endpointUrl: ORG_ENDPOINT });
      const mounted = mount(strict ? <StrictMode>{tree}</StrictMode> : tree);

      expect(mounted.container.textContent).toContain("Shared files");
      expect(mounted.container.textContent).toContain("Invoice-099.pdf");
      // Every value the global slot ever held is the original service or the
      // refusing private guard, never an organization service.
      const guard = store.attachmentService;
      expect(guard).not.toBe(initialService);
      expect(new Set(seen.filter((v) => v !== initialService))).toEqual(
        new Set([guard]),
      );
      // The guard still refuses; Shared files got a working scoped client.
      await expect(
        (guard as typeof initialService).reserve({
          clientHash: "a".repeat(64),
          sizeBytes: 1,
          mimeType: "application/pdf",
          fileName: "x.pdf",
        }),
      ).rejects.toThrow(/private drafts/i);
      expect(findButton(mounted, "Download")?.disabled).toBe(false);

      mounted.unmount();
      expect(store.attachmentService).toBe(initialService);
    },
  );

  it("gives Shared files no client at all when the endpoint is untrusted", () => {
    const mounted = mount(
      view(makeDetail(), {
        endpointUrl: "http://untrusted.example/graphql/billing-api",
      }),
    );

    expect(findButton(mounted, "Download")?.disabled).toBe(true);
    expect(mounted.container.textContent).toContain(
      "once this drive is connected to your organization",
    );
    // Not even the global service is used as a fallback.
    expect(store.attachmentService).not.toBe(initialService);
    expect(
      seen.every((v) => v === initialService || v === store.attachmentService),
    ).toBe(true);
  });
});

describe("SubmissionDetailView (payment problems, corrections, former member)", () => {
  beforeEach(() => {
    bindPHStoreToWindow(
      createPHStore({
        attachmentService: {
          reserve: vi.fn(),
          stat: vi.fn(),
          get: vi.fn(),
          getDownloadTarget: vi.fn(),
        },
      }),
    );
  });

  it("lets Finance run Pay again and Close payment (Underpaid/Overpaid/Cancelled) on a payment problem", async () => {
    const onRunCommand = vi.fn(() => Promise.resolve());
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "PAYMENTISSUE",
      problemActions: ["payAgain", "closePayment"],
      payments: [
        {
          id: "pay-1",
          processorRef: "safe-tx-9",
          paymentDate: "2026-12-15T12:00:00.000Z",
          txnRef: "0xabc",
          confirmed: false,
          issue: "Short transfer",
          amount: 1000,
        },
      ],
      history: [
        historyEntry("PAYMENT_REAPPROVED", "ACCEPTED", {
          at: "2026-12-15T13:00:00.000Z",
          action: "ACCEPTED",
        }),
        historyEntry("PAYMENT_CLOSED", "PAYMENTCLOSED", {
          at: "2026-12-15T14:00:00.000Z",
          action: "PAYMENT_ISSUE",
          detail: "UNDERPAID",
        }),
      ],
    };
    const mounted = mount(asFinance(detail, ["payments"], { onRunCommand }));

    // Exact history labels and the formatted closure reason; no "reopen" copy.
    expect(mounted.container.textContent).toContain("Pay again");
    expect(mounted.container.textContent.toLowerCase()).not.toContain("reopen");
    expect(mounted.container.textContent).toContain("Payment closed");
    expect(mounted.container.textContent).toContain("Underpaid");

    act(() => findButton(mounted, "Pay again")?.click());
    await act(async () => {
      lastButton(mounted, "Pay again")?.click();
      await Promise.resolve();
    });
    expect(onRunCommand).toHaveBeenCalledWith(
      { type: "payAgain", submissionId: detail.id },
      expect.stringContaining("Accepted"),
    );

    onRunCommand.mockClear();
    act(() => findButton(mounted, "Close payment")?.click());
    const overpaidRadio = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.type === "radio" &&
        el.value === "OVERPAID",
    );
    expect(overpaidRadio).not.toBeNull();
    act(() => overpaidRadio?.click());
    await act(async () => {
      lastButton(mounted, "Close payment")?.click();
      await Promise.resolve();
    });
    expect(onRunCommand).toHaveBeenCalledWith(
      { type: "closePayment", submissionId: detail.id, reason: "OVERPAID" },
      expect.stringContaining("Overpaid"),
    );
  });

  it("shows Report a problem next to Confirm receipt for a former member once payment is sent", async () => {
    const onRunCommand = vi.fn(() => Promise.resolve());
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "PAYMENTSENT",
      can: ["confirmReceipt"],
      problemActions: ["reportPaymentIssue"],
      payments: [
        {
          id: "pay-sent-1",
          processorRef: "batch-7",
          paymentDate: "2026-12-15T12:00:00.000Z",
          txnRef: "0xtx123",
          confirmed: false,
          issue: null,
          amount: 1000,
        },
      ],
    };
    const mounted = mount(
      view(detail, { organizationName: null, meRoles: [], onRunCommand }),
    );

    // The former-member header has no "Organization · " prefix.
    expect(mounted.container.textContent).not.toContain("Organization ·");
    expect(mounted.container.textContent).not.toContain("Submitted invoice");
    expect(findButton(mounted, "Confirm receipt")).not.toBeNull();

    act(() => findButton(mounted, "Report a problem")?.click());
    const textarea = mounted.container.findOne(
      (el) => el.tagName === "TEXTAREA",
    );
    expect(textarea).not.toBeNull();
    act(() => textarea?.setInputValue("Only $800 arrived instead of $1,000"));
    await act(async () => {
      lastButton(mounted, "Report a problem")?.click();
      await Promise.resolve();
    });

    expect(onRunCommand).toHaveBeenCalledWith(
      {
        type: "reportPaymentIssue",
        submissionId: detail.id,
        paymentId: "pay-sent-1",
        issue: "Only $800 arrived instead of $1,000",
      },
      expect.stringContaining(detail.invoiceNo),
    );
  });

  it("shows correction comparison and opens previous version on reviewer second review", () => {
    const onOpenSubmission = vi.fn();
    const detail: SubmissionDetail = {
      ...makeDetail(),
      round: 2,
      changeNote: "Updated hours to 8",
      returned: { reason: "Hours were too high", byYou: true },
      previous: { submissionId: "sub-prev-1", documentId: "inv-prev-1" },
      changes: {
        fields: [],
        lineItems: { added: [], removed: [], changed: [] },
        total: { before: 1200, after: 1000, currency: "USD" },
        evidence: { added: [], removed: [] },
      },
      can: ["accept", "reject"],
    };
    const mounted = mount(
      asFinance(detail, ["reviewer"], { onOpenSubmission }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Correction · round 2");
    expect(text).toContain("Returned by you");
    expect(text).toContain("Hours were too high");
    expect(text).toContain("Updated hours to 8");
    expect(text).toContain("-$200.00");

    const openPrev = findButton(mounted, "Open previous version");
    expect(openPrev).not.toBeNull();
    act(() => openPrev?.click());
    expect(onOpenSubmission).toHaveBeenCalledWith("sub-prev-1");
  });

  it.each([
    { policy: false, shown: false },
    { policy: null, shown: false },
    { policy: true, shown: true },
  ])(
    "shows the separation-policy notice only when the workspace policy is true (policy $policy)",
    ({ policy, shown }) => {
      const detail: SubmissionDetail = {
        ...makeDetail(),
        status: "ACCEPTED",
        history: [historyEntry("ACCEPTED", "ACCEPTED")],
      };
      const mounted = mount(
        asFinance(detail, ["reviewer", "payments"], {
          separateApproverAndPayer: policy,
        }),
      );
      const text = mounted.container.textContent;
      const notice = "Payment must be made by someone other than the approver";
      if (shown) expect(text).toContain(notice);
      else expect(text).not.toContain(notice);
    },
  );

  it("omits the raw submission id in the replaced-by notice, and hides Open newer version when nothing replaces it", () => {
    const onOpenSubmission = vi.fn();
    const mounted = mount(
      asFinance(
        { ...makeDetail(), replacedBy: "sub-secret-v2" },
        ["reviewer"],
        {
          onOpenSubmission,
        },
      ),
    );

    expect(mounted.container.textContent).toContain(
      "Replaced by a newer correction.",
    );
    expect(mounted.container.textContent).not.toContain("sub-secret-v2");
    expect(findButton(mounted, "Open newer version")).not.toBeNull();

    mounted.rerender(
      asFinance({ ...makeDetail(), replacedBy: null }, ["reviewer"], {
        onOpenSubmission,
      }),
    );
    expect(findButton(mounted, "Open newer version")).toBeNull();
  });

  it("shows unrendered field errors in the alert callout, announces the notice, and moves focus to the heading on success", async () => {
    const onRunCommand = vi
      .fn()
      .mockRejectedValueOnce(
        new BillingCommandError({
          code: "INVALID_INPUT",
          field: "submissionId",
          message: "Submission id is invalid.",
        }),
      )
      .mockResolvedValueOnce(undefined);
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "PAYMENTISSUE",
      problemActions: ["payAgain", "closePayment"],
    };
    const mounted = mount(
      asFinance(detail, ["payments"], {
        notice: "INV-099 returned to Accepted.",
        onRunCommand,
      }),
    );

    const statusRegion = mounted.container.findOne(
      (el) => el.getAttribute("role") === "status",
    );
    expect(statusRegion?.textContent).toContain(
      "INV-099 returned to Accepted.",
    );

    // An error for a field the panel does not render is not swallowed.
    act(() => findButton(mounted, "Pay again")?.click());
    const confirmPayAgain = lastButton(mounted, "Pay again");
    await act(async () => {
      confirmPayAgain?.click();
      await Promise.resolve();
    });
    const alert = mounted.container.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alert?.textContent).toContain("Submission id is invalid.");

    await act(async () => {
      confirmPayAgain?.click();
      await Promise.resolve();
    });
    const h1 = mounted.container.findOne((el) => el.tagName === "H1");
    expect(document.activeElement).toBe(h1);
  });

  it("labels history by the protocol final flag and exposes a radiogroup without aria-invalid on Close payment", () => {
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "PAYMENTISSUE",
      problemActions: ["closePayment"],
      history: [
        historyEntry("REJECTED", "REJECTED", {
          at: "2026-12-14T10:00:00.000Z",
          detail: "Fix dates",
          final: false,
        }),
        historyEntry("REJECTED", "REJECTED", {
          at: "2026-12-15T10:00:00.000Z",
          detail: "Duplicate invoice",
          final: true,
        }),
      ],
    };
    const mounted = mount(asFinance(detail, ["payments"]));

    expect(mounted.container.textContent).toContain("Returned for correction");
    expect(mounted.container.textContent).toContain("Rejected for good");

    act(() => findButton(mounted, "Close payment")?.click());
    const fieldset = mounted.container.findOne(
      (el) => el.tagName === "FIELDSET",
    );
    const radiogroup = mounted.container.findOne(
      (el) => el.getAttribute("role") === "radiogroup",
    );
    expect(fieldset?.getAttribute("aria-invalid")).toBeNull();
    expect(radiogroup).not.toBeNull();
  });

  it("shows Rejected for good (never Returned) and withholds the correction action when the rejection or its history entry is final", () => {
    const onStartCorrectionDraft = vi.fn();
    const finalDetail: SubmissionDetail = {
      ...makeDetail(),
      invoiceNo: "ALI-2026-007",
      status: "REJECTED",
      rejection: {
        reason: "Duplicate of a previously paid invoice.",
        final: true,
      },
      history: [
        historyEntry("REJECTED", "REJECTED", {
          at: "2026-12-16T03:00:00.000Z",
          actorName: "Rosa",
          detail: "Duplicate of a previously paid invoice.",
          final: true,
        }),
      ],
    };
    const props = {
      organizationName: "Acme Operations",
      onStartCorrectionDraft,
    };

    const mounted = mount(view(finalDetail, props));
    const text = mounted.container.textContent;
    expect(text).toContain("Rejected for good");
    expect(text).toContain("cannot be submitted again");
    expect(text).not.toContain("Returned");
    expect(findButton(mounted, "Create corrected draft")).toBeNull();

    // Finality only on the REJECTED history entry.
    mounted.rerender(view({ ...finalDetail, rejection: null }, props));
    const historyOnlyText = mounted.container.textContent;
    expect(historyOnlyText).toContain("Rejected for good");
    expect(historyOnlyText).not.toContain("Returned");
    expect(findButton(mounted, "Create corrected draft")).toBeNull();
  });

  it("offers to reopen the linked private draft for a returned invoice, passing who returned it (ADR 0007 §2)", () => {
    const onStartCorrectionDraft = vi.fn();
    const returnedDetail: SubmissionDetail = {
      ...makeDetail(),
      status: "REJECTED",
      rejection: { reason: "Fix the hours.", final: false },
      history: [
        historyEntry("REJECTED", "REJECTED", {
          at: "2026-12-16T03:00:00.000Z",
          actorName: "Rosa",
          detail: "Fix the hours.",
          final: false,
        }),
      ],
    };
    const render = (hasLinkedDraft: boolean) =>
      view(returnedDetail, {
        organizationName: "Acme Operations",
        onStartCorrectionDraft,
        hasLinkedDraft,
      });

    const mounted = mount(render(true));
    expect(findButton(mounted, "Create corrected draft")).toBeNull();
    act(() => findButton(mounted, "Open draft to correct")?.click());
    expect(onStartCorrectionDraft).toHaveBeenCalledWith(
      returnedDetail.id,
      "Rosa",
    );

    // No private draft for it on this device: a new one is made.
    mounted.rerender(render(false));
    expect(findButton(mounted, "Open draft to correct")).toBeNull();
    expect(findButton(mounted, "Create corrected draft")).not.toBeNull();
  });

  it("formats Activity Pay after timestamps with no raw ISO strings", () => {
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "ACCEPTED",
      payAfter: "2026-12-16T03:01:17.946Z",
      history: [
        historyEntry("ACCEPTED", "ACCEPTED", {
          at: "2026-12-16T03:01:17.946Z",
          actorName: "Rosa",
          detail: "Pay after 2026-12-16T03:01:17.946Z",
        }),
      ],
    };
    const mounted = mount(
      asFinance(detail, ["payments"], { organizationName: "Acme Operations" }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Pay after 16 Dec 2026");
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  });

  it("shows Amount not recorded instead of $0.00 for payments with unknown amount (0 or null) and prefills Confirm receipt with the invoice total", () => {
    const payment = {
      paymentDate: "2026-12-16T00:00:00.000Z",
      confirmed: false,
      issue: null,
    };
    const detail: SubmissionDetail = {
      ...makeDetail(),
      total: 4800,
      status: "PAYMENTSENT",
      can: ["confirmReceipt"],
      payments: [
        {
          ...payment,
          id: "pay-zero",
          processorRef: "WIRE-3001",
          txnRef: "0xabc3",
          amount: 0,
        },
        {
          ...payment,
          id: "pay-null",
          processorRef: "WIRE-3002",
          txnRef: null,
          amount: null,
        },
      ],
    };
    const mounted = mount(
      view(detail, { organizationName: "Acme Operations" }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Amount not recorded");
    expect(text).not.toContain("$0.00");

    act(() => findButton(mounted, "Confirm receipt")?.click());
    const amountInput = mounted.container.findOne(
      (el) => el.tagName === "INPUT" && el.type === "number",
    );
    expect(amountInput?.value).toBe("4800");
  });

  it.each([
    {
      who: "reviewer",
      roles: ["reviewer"] as const,
      detail: { status: "ISSUED", can: ["accept", "reject"] } as const,
      absent: ["Finance can review the published copy", "published copy"],
      present: "Waiting for review",
    },
    {
      who: "payment operator",
      roles: ["payments"] as const,
      detail: { status: "PAYMENTSENT", can: [] } as const,
      absent: ["Check the incoming payment"],
      present: "Waiting for the owner to confirm receipt",
    },
  ])(
    "shows $who status copy without contributor-voiced text",
    ({ roles, detail, absent, present }) => {
      const mounted = mount(
        asFinance(
          { ...makeDetail(), ...detail, can: [...detail.can] },
          [...roles],
          {
            organizationName: "Acme Operations",
          },
        ),
      );
      const text = mounted.container.textContent;
      for (const phrase of absent) expect(text).not.toContain(phrase);
      expect(text).toContain(present);
    },
  );

  it("repeats the payment destination, amount, currency and pay-after date before scheduling or recording a payment", () => {
    const base = makeDetail();
    const routed: SubmissionDetail = {
      ...base,
      currency: "EUR",
      total: 1210,
      status: "ACCEPTED",
      payAfter: "2099-01-31T00:00:00.000Z",
      can: ["schedulePayment"],
      invoice: {
        ...base.invoice,
        currency: "EUR",
        issuer: { ...base.invoice.issuer, paymentRouting: ROUTING },
      },
    };
    const mounted = mount(asFinance(routed, ["payments"]));
    act(() => findButton(mounted, "Schedule external payment")?.click());
    const panel = () =>
      mounted.container.findOne(
        (el) =>
          el.tagName === "SECTION" &&
          (el.getAttribute("aria-label") === "Schedule external payment" ||
            el.getAttribute("aria-label") === "Record external payment"),
      );
    const schedule = panel()?.textContent ?? "";
    for (const fact of [
      "Alice Consulting BV",
      "ING Bank",
      "NL91INGB0417164300",
      "INGBNL2A",
      CLAIRE,
      "Base",
      "€1,210.00",
      "EUR",
      "31 Jan 2099",
      "Not eligible before 31 Jan 2099",
    ]) {
      expect(schedule).toContain(fact);
    }

    // Recording the transfer ("mark paid") repeats the same facts.
    mounted.rerender(
      asFinance(
        {
          ...routed,
          status: "PAYMENTSCHEDULED",
          payAfter: "2026-01-02T00:00:00.000Z",
          can: ["recordPayment"],
          payments: [
            {
              id: "pay-1",
              processorRef: "safe-tx-9",
              paymentDate: null,
              txnRef: null,
              confirmed: false,
              issue: null,
              amount: 1210,
            },
          ],
        },
        ["payments"],
      ),
    );
    act(() => findButton(mounted, "Record external payment")?.click());
    const record = panel()?.textContent ?? "";
    for (const fact of [
      "Alice Consulting BV",
      "NL91INGB0417164300",
      CLAIRE,
      "€1,210.00",
      "EUR",
      "02 Jan 2026",
    ]) {
      expect(record).toContain(fact);
    }
    expect(record).not.toContain("Not eligible");
  });

  it("warns before scheduling when the invoice has no bank account or wallet", () => {
    const mounted = mount(
      asFinance(
        { ...makeDetail(), status: "ACCEPTED", can: ["schedulePayment"] },
        ["payments"],
      ),
    );
    act(() => findButton(mounted, "Schedule external payment")?.click());
    expect(mounted.container.textContent).toContain(
      "No bank account or wallet on this invoice.",
    );
  });
});

describe("SubmissionDetailView (Export PDF, ticket 40)", () => {
  beforeEach(() => {
    pdfMocks.pdf.mockClear();
    pdfMocks.invoicePdfDocument.mockReset();
    pdfMocks.invoicePdfDocument.mockReturnValue(pdfMocks.document);
    pdfMocks.downloadBlob.mockReset();
  });

  const exportButton = (tree: ReturnType<typeof mount>) =>
    findButton(tree, "Export PDF", true);

  const viewers: [
    string,
    (detail: SubmissionDetail) => ReturnType<typeof view>,
  ][] = [
    ["the contributor who submitted it", (d) => view(d)],
    ["a reviewer", (d) => asFinance(d, ["reviewer"])],
    ["a payment operator", (d) => asFinance(d, ["payments"])],
    [
      "a former member viewing their own invoice",
      (d) => view(d, { meRoles: [] }),
    ],
  ];
  const statuses: SubmissionDetail["status"][] = [
    "ISSUED",
    "ACCEPTED",
    "PAYMENTRECEIVED",
    "PAYMENTCLOSED",
  ];

  for (const [who, render] of viewers) {
    it.each(statuses)(`offers Export PDF to ${who} at %s`, (status) => {
      const mounted = mount(render(makeDetail({ status })));
      const button = exportButton(mounted);
      expect(button).not.toBeNull();
      expect(button?.disabled).toBe(false);
    });
  }

  it("draws the PDF in the browser from the published invoice and saves it as invoice-<number>.pdf", async () => {
    const detail = makeDetail({ status: "ACCEPTED" });
    const mounted = mount(asFinance(detail, ["payments"]));

    await act(async () => {
      exportButton(mounted)?.click();
      await vi.waitFor(() => {
        expect(pdfMocks.downloadBlob).toHaveBeenCalledTimes(1);
      });
    });

    expect(pdfMocks.invoicePdfDocument).toHaveBeenCalledTimes(1);
    const [invoice, fiatMode] = pdfMocks.invoicePdfDocument.mock.calls[0];
    expect(invoice).toMatchObject({
      invoiceNo: "INV-099",
      currency: "USD",
      issuer: { name: "Alice Consulting" },
      payer: { name: "Powerhouse" },
      totalPriceTaxIncl: 1000,
      lineItems: [{ id: "line-1", description: "Work" }],
    });
    // USD is fiat: the PDF shows the bank account, as the draft export does.
    expect(fiatMode).toBe(true);
    expect(pdfMocks.pdf).toHaveBeenCalledWith(pdfMocks.document);
    expect(pdfMocks.downloadBlob).toHaveBeenCalledWith(
      pdfMocks.blob,
      "invoice-INV-099.pdf",
    );
    expect(exportButton(mounted)?.disabled).toBe(false);
  });

  it("uses the wallet for a token invoice and invoice-export.pdf when the invoice has no number", async () => {
    const base = makeDetail();
    const detail = makeDetail({
      invoice: { ...base.invoice, invoiceNo: "", currency: "USDS" },
    });
    const mounted = mount(view(detail));

    await act(async () => {
      exportButton(mounted)?.click();
      await vi.waitFor(() => {
        expect(pdfMocks.downloadBlob).toHaveBeenCalledTimes(1);
      });
    });

    expect(pdfMocks.invoicePdfDocument.mock.calls[0][1]).toBe(false);
    expect(pdfMocks.downloadBlob).toHaveBeenCalledWith(
      pdfMocks.blob,
      "invoice-export.pdf",
    );
  });

  it("says so when the PDF cannot be drawn, and saves nothing", async () => {
    pdfMocks.invoicePdfDocument.mockImplementation(() => {
      throw new Error("layout failed");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const mounted = mount(view(makeDetail()));

    await act(async () => {
      exportButton(mounted)?.click();
      await vi.waitFor(() => {
        expect(error).toHaveBeenCalled();
      });
    });

    expect(mounted.container.textContent).toContain(
      "Could not export the PDF. Try again.",
    );
    expect(pdfMocks.downloadBlob).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
