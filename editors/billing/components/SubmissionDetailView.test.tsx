import { StrictMode, act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindPHStoreToWindow,
  createPHStore,
  subscribePHStore,
} from "@powerhousedao/reactor-browser";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";
import type * as EditorGuards from "../private/editor-guards.js";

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

import { SubmissionDetailView } from "./SubmissionDetailView.js";

const HASH_A = "a".repeat(64);
const REF_A = `attachment://v1:${HASH_A}`;

function makeDetail(): SubmissionDetail {
  return {
    id: "sub-detail-1",
    documentId: "inv-doc-99",
    contributor: {
      address: "0x1111111111111111111111111111111111111111",
      name: "Alice",
    },
    invoiceNo: "INV-099",
    issuerName: "Alice Consulting",
    currency: "USD",
    total: 1000,
    status: "ISSUED",
    submittedAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    payAfter: null,
    rejection: null,
    replaces: null,
    replacedBy: null,
    can: [],
    invoice: {
      invoiceNo: "INV-099",
      dateIssued: "2026-12-15",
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
      lineItems: [
        {
          id: "line-1",
          description: "Work",
          quantity: 1,
          currency: "USD",
          taxPercent: 0,
          unitPriceTaxExcl: 1000,
          unitPriceTaxIncl: 1000,
          totalPriceTaxExcl: 1000,
          totalPriceTaxIncl: 1000,
          lineItemTag: [],
          receipts: [],
        },
      ],
      totalPriceTaxExcl: 1000,
      totalPriceTaxIncl: 1000,
      baseInvoice: REF_A,
      timeTrackingReport: null,
    },
    evidence: [{ ref: REF_A, kind: "baseInvoice", label: "Invoice-099.pdf" }],
    payments: [],
    history: [],
  };
}

function renderDetail(endpointUrl: string, strict: boolean) {
  const tree = (
    <SubmissionDetailView
      detail={makeDetail()}
      organizationName="Powerhouse"
      endpointUrl={endpointUrl}
      meAddress="0x1111111111111111111111111111111111111111"
      meRoles={["contributor"]}
      loading={false}
      onBack={vi.fn()}
      onRunCommand={vi.fn(() => Promise.resolve())}
    />
  );
  return mountReact(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

function button(tree: MountedTree, text: string) {
  return tree.container.findOne(
    (el) => el.tagName === "BUTTON" && el.textContent.includes(text),
  );
}

describe("SubmissionDetailView (organization attachments scoped to Shared files)", () => {
  let mounted: MountedTree | null = null;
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
    mounted?.unmount();
    mounted = null;
    unsubscribe();
  });

  for (const strict of [false, true]) {
    it(`never installs the organization service globally; the private guard holds from mount to unmount (${strict ? "StrictMode" : "plain"})`, async () => {
      mounted = renderDetail("https://org.example/graphql/billing-api", strict);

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
      expect(button(mounted, "Download")?.disabled).toBe(false);

      mounted.unmount();
      mounted = null;
      expect(store.attachmentService).toBe(initialService);
    });
  }

  it("gives Shared files no client at all when the endpoint is untrusted", () => {
    mounted = renderDetail(
      "http://untrusted.example/graphql/billing-api",
      false,
    );

    expect(button(mounted, "Download")?.disabled).toBe(true);
    expect(mounted.container.textContent).toContain(
      "Connect to the organization Switchboard",
    );
    // Not even the global service is used as a fallback.
    expect(store.attachmentService).not.toBe(initialService);
    expect(
      seen.every((v) => v === initialService || v === store.attachmentService),
    ).toBe(true);
  });
});

describe("SubmissionDetailView (07k payment problems, corrections, former member)", () => {
  let mounted: MountedTree | null = null;
  const ALICE = "0x1111111111111111111111111111111111111111";
  const FIONA = "0x2222222222222222222222222222222222222222";

  beforeEach(() => {
    const store = createPHStore({
      attachmentService: {
        reserve: vi.fn(),
        stat: vi.fn(),
        get: vi.fn(),
        getDownloadTarget: vi.fn(),
      },
    });
    bindPHStoreToWindow(store);
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("lets Finance run Pay again and Close payment (Underpaid/Overpaid/Cancelled) on a payment problem", async () => {
    const onRunCommand = vi.fn(() => Promise.resolve());
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "PAYMENTISSUE",
      can: [],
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
        {
          at: "2026-12-15T13:00:00.000Z",
          actor: FIONA,
          actorName: "Fiona",
          action: "ACCEPTED",
          kind: "PAYMENT_REAPPROVED",
          detail: null,
          status: "ACCEPTED",
        },
        {
          at: "2026-12-15T14:00:00.000Z",
          actor: FIONA,
          actorName: "Fiona",
          action: "PAYMENT_ISSUE",
          kind: "PAYMENT_CLOSED",
          detail: "UNDERPAID",
          status: "PAYMENTCLOSED",
        },
      ],
    };

    mounted = mountReact(
      <SubmissionDetailView
        detail={detail}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["payments"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={onRunCommand}
      />,
    );

    // Exact HistoryKind labels and formatted closure reason (L1: no "reopen" copy)
    expect(mounted.container.textContent).toContain("Pay again");
    expect(mounted.container.textContent.toLowerCase()).not.toContain("reopen");
    expect(mounted.container.textContent).toContain("Payment closed");
    expect(mounted.container.textContent).toContain("Underpaid");

    // Trigger Pay again
    const openPayAgain = button(mounted, "Pay again");
    expect(openPayAgain).not.toBeNull();
    act(() => {
      openPayAgain?.click();
    });
    const confirmPayAgain = mounted.container
      .findAll(
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Pay again"),
      )
      .at(-1);
    await act(async () => {
      confirmPayAgain?.click();
      await Promise.resolve();
    });
    expect(onRunCommand).toHaveBeenCalledWith(
      { type: "payAgain", submissionId: detail.id },
      expect.stringContaining("Accepted"),
    );

    // Trigger Close payment with Overpaid
    onRunCommand.mockClear();
    const openClose = button(mounted, "Close payment");
    expect(openClose).not.toBeNull();
    act(() => {
      openClose?.click();
    });
    const overpaidRadio = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.type === "radio" &&
        el.value === "OVERPAID",
    );
    expect(overpaidRadio).not.toBeNull();
    act(() => {
      overpaidRadio?.click();
    });
    const confirmClose = mounted.container
      .findAll(
        (el) =>
          el.tagName === "BUTTON" && el.textContent.includes("Close payment"),
      )
      .at(-1);
    await act(async () => {
      confirmClose?.click();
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

    mounted = mountReact(
      <SubmissionDetailView
        detail={detail}
        organizationName={null}
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={ALICE}
        meRoles={[]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={onRunCommand}
      />,
    );

    // L8: Former member header omits bogus "Organization · " prefix
    expect(mounted.container.textContent).not.toContain("Organization ·");
    expect(mounted.container.textContent).not.toContain("Submitted invoice");

    expect(button(mounted, "Confirm receipt")).not.toBeNull();
    const reportBtn = button(mounted, "Report a problem");
    expect(reportBtn).not.toBeNull();

    act(() => {
      reportBtn?.click();
    });
    const textarea = mounted.container.findOne(
      (el) => el.tagName === "TEXTAREA",
    );
    expect(textarea).not.toBeNull();
    act(() => {
      textarea?.setInputValue("Only $800 arrived instead of $1,000");
    });
    const submitReport = mounted.container
      .findAll(
        (el) =>
          el.tagName === "BUTTON" &&
          el.textContent.includes("Report a problem"),
      )
      .at(-1);
    await act(async () => {
      submitReport?.click();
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

    mounted = mountReact(
      <SubmissionDetailView
        detail={detail}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["reviewer"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
        onOpenSubmission={onOpenSubmission}
      />,
    );

    expect(mounted.container.textContent).toContain("Correction · round 2");
    expect(mounted.container.textContent).toContain("Returned by you");
    expect(mounted.container.textContent).toContain("Hours were too high");
    expect(mounted.container.textContent).toContain("Updated hours to 8");
    expect(mounted.container.textContent).toContain("-$200.00");

    const openPrev = button(mounted, "Open previous version");
    expect(openPrev).not.toBeNull();
    act(() => {
      openPrev?.click();
    });
    expect(onOpenSubmission).toHaveBeenCalledWith("sub-prev-1");
  });

  it("shows separation-policy notice ONLY when workspace.policies.separateApproverAndPayer is true (H2)", () => {
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "ACCEPTED",
      can: [],
      problemActions: [],
      history: [
        {
          at: "2026-12-15T11:00:00.000Z",
          actor: FIONA,
          actorName: "Fiona",
          action: "ACCEPTED",
          kind: "ACCEPTED",
          detail: null,
          status: "ACCEPTED",
        },
      ],
    };

    // Policy off -> NO separation notice
    mounted = mountReact(
      <SubmissionDetailView
        detail={detail}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["reviewer", "payments"]}
        separateApproverAndPayer={false}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(mounted.container.textContent).not.toContain(
      "Payment must be made by someone other than the approver",
    );

    // Policy unknown (null) -> NO separation notice
    mounted.rerender(
      <SubmissionDetailView
        detail={detail}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["reviewer", "payments"]}
        separateApproverAndPayer={null}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(mounted.container.textContent).not.toContain(
      "Payment must be made by someone other than the approver",
    );

    // Policy on -> shows authoritative separation notice
    mounted.rerender(
      <SubmissionDetailView
        detail={detail}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["reviewer", "payments"]}
        separateApproverAndPayer={true}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(mounted.container.textContent).toContain(
      "Payment must be made by someone other than the approver",
    );
  });

  it("omits raw submission id in replacedBy notice and hides Open newer version when replacedBy is null (H1)", () => {
    const onOpenSubmission = vi.fn();
    mounted = mountReact(
      <SubmissionDetailView
        detail={{ ...makeDetail(), replacedBy: "sub-secret-v2" }}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["reviewer"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
        onOpenSubmission={onOpenSubmission}
      />,
    );

    expect(mounted.container.textContent).toContain(
      "Replaced by a newer correction.",
    );
    expect(mounted.container.textContent).not.toContain("sub-secret-v2");
    expect(button(mounted, "Open newer version")).not.toBeNull();

    mounted.rerender(
      <SubmissionDetailView
        detail={{ ...makeDetail(), replacedBy: null }}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["reviewer"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
        onOpenSubmission={onOpenSubmission}
      />,
    );
    expect(button(mounted, "Open newer version")).toBeNull();
  });

  it("shows unrendered field errors in the alert callout instead of swallowing them (M2) and announces notice + moves focus to h1 (M3)", async () => {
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

    mounted = mountReact(
      <SubmissionDetailView
        detail={detail}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["payments"]}
        notice="INV-099 returned to Accepted."
        loading={false}
        onBack={vi.fn()}
        onRunCommand={onRunCommand}
      />,
    );

    // M3: Notice is rendered inside role="status"
    const statusRegion = mounted.container.findOne(
      (el) => el.getAttribute("role") === "status",
    );
    expect(statusRegion?.textContent).toContain(
      "INV-099 returned to Accepted.",
    );

    // Open Pay again panel and trigger an error with field="submissionId" (unrendered)
    act(() => {
      button(mounted!, "Pay again")?.click();
    });
    const confirmPayAgain = mounted.container
      .findAll(
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Pay again"),
      )
      .at(-1);

    await act(async () => {
      confirmPayAgain?.click();
      await Promise.resolve();
    });

    // M2: Error is displayed in role="alert", not swallowed
    const alert = mounted.container.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alert?.textContent).toContain("Submission id is invalid.");

    // Second submit succeeds and moves focus to <h1>
    await act(async () => {
      confirmPayAgain?.click();
      await Promise.resolve();
    });
    const h1 = mounted.container.findOne((el) => el.tagName === "H1");
    expect(document.activeElement).toBe(h1);
  });

  it("uses protocol HistoryEntry.final on REJECTED entries and exposes radiogroup aria-invalid on Close payment (L5)", () => {
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "PAYMENTISSUE",
      problemActions: ["closePayment"],
      rejection: null,
      history: [
        {
          at: "2026-12-14T10:00:00.000Z",
          actor: FIONA,
          actorName: "Fiona",
          action: "REJECTED",
          kind: "REJECTED",
          detail: "Fix dates",
          status: "REJECTED",
          final: false,
        },
        {
          at: "2026-12-15T10:00:00.000Z",
          actor: FIONA,
          actorName: "Fiona",
          action: "REJECTED",
          kind: "REJECTED",
          detail: "Duplicate invoice",
          status: "REJECTED",
          final: true,
        },
      ],
    };

    mounted = mountReact(
      <SubmissionDetailView
        detail={detail}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["payments"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );

    expect(mounted.container.textContent).toContain("Returned for correction");
    expect(mounted.container.textContent).toContain("Rejected for good");

    // L5: radiogroup role exists and fieldset does not carry aria-invalid
    act(() => {
      button(mounted!, "Close payment")?.click();
    });
    const fieldset = mounted.container.findOne(
      (el) => el.tagName === "FIELDSET",
    );
    const radiogroup = mounted.container.findOne(
      (el) => el.getAttribute("role") === "radiogroup",
    );
    expect(fieldset?.getAttribute("aria-invalid")).toBeNull();
    expect(radiogroup).not.toBeNull();
  });

  it("shows Rejected for good (never Returned) and withholds correction action when rejection.final is true or the REJECTED history entry is final (issue 4)", () => {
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
        {
          at: "2026-12-16T03:00:00.000Z",
          actor: FIONA,
          actorName: "Rosa",
          action: "REJECTED",
          kind: "REJECTED",
          detail: "Duplicate of a previously paid invoice.",
          status: "REJECTED",
          final: true,
        },
      ],
    };

    mounted = mountReact(
      <SubmissionDetailView
        detail={finalDetail}
        organizationName="Acme Operations"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={ALICE}
        meRoles={["contributor"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
        onStartCorrectionDraft={onStartCorrectionDraft}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Rejected for good");
    expect(text).toContain("cannot be submitted again");
    expect(text).not.toContain("Returned");
    expect(button(mounted, "Create corrected draft")).toBeNull();

    // Also when rejection is absent and finality is only on the REJECTED history entry.
    mounted.rerender(
      <SubmissionDetailView
        detail={{ ...finalDetail, rejection: null }}
        organizationName="Acme Operations"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={ALICE}
        meRoles={["contributor"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
        onStartCorrectionDraft={onStartCorrectionDraft}
      />,
    );

    const historyOnlyText = mounted.container.textContent;
    expect(historyOnlyText).toContain("Rejected for good");
    expect(historyOnlyText).not.toContain("Returned");
    expect(button(mounted, "Create corrected draft")).toBeNull();
  });

  it("offers to reopen the linked private draft for a returned invoice, passing who returned it (ADR 0007 §2, ticket 21)", () => {
    const onStartCorrectionDraft = vi.fn();
    const returnedDetail: SubmissionDetail = {
      ...makeDetail(),
      status: "REJECTED",
      rejection: { reason: "Fix the hours.", final: false },
      history: [
        {
          at: "2026-12-16T03:00:00.000Z",
          actor: FIONA,
          actorName: "Rosa",
          action: "REJECTED",
          kind: "REJECTED",
          detail: "Fix the hours.",
          status: "REJECTED",
          final: false,
        },
      ],
    };
    const render = (hasLinkedDraft: boolean) => (
      <SubmissionDetailView
        detail={returnedDetail}
        organizationName="Acme Operations"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={ALICE}
        meRoles={["contributor"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
        onStartCorrectionDraft={onStartCorrectionDraft}
        hasLinkedDraft={hasLinkedDraft}
      />
    );

    mounted = mountReact(render(true));
    expect(button(mounted, "Create corrected draft")).toBeNull();
    act(() => {
      button(mounted as MountedTree, "Open draft to correct")?.click();
    });
    expect(onStartCorrectionDraft).toHaveBeenCalledWith(
      returnedDetail.id,
      "Rosa",
    );

    // No private draft for it on this device: a new one is made.
    mounted.rerender(render(false));
    expect(button(mounted, "Open draft to correct")).toBeNull();
    expect(button(mounted, "Create corrected draft")).not.toBeNull();
  });

  it("formats Activity Pay after timestamps consistently with no raw ISO strings (issue 5)", () => {
    const detail: SubmissionDetail = {
      ...makeDetail(),
      status: "ACCEPTED",
      payAfter: "2026-12-16T03:01:17.946Z",
      history: [
        {
          at: "2026-12-16T03:01:17.946Z",
          actor: FIONA,
          actorName: "Rosa",
          action: "ACCEPTED",
          kind: "ACCEPTED",
          detail: "Pay after 2026-12-16T03:01:17.946Z",
          status: "ACCEPTED",
        },
      ],
    };

    mounted = mountReact(
      <SubmissionDetailView
        detail={detail}
        organizationName="Acme Operations"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["payments"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Pay after 16 Dec 2026");
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  });

  it("shows Amount not recorded instead of $0.00 for payments with unknown amount (0 or null) and prefills Confirm receipt with invoice total (issue 6)", () => {
    const detail: SubmissionDetail = {
      ...makeDetail(),
      total: 4800,
      status: "PAYMENTSENT",
      can: ["confirmReceipt"],
      payments: [
        {
          id: "pay-zero",
          processorRef: "WIRE-3001",
          paymentDate: "2026-12-16T00:00:00.000Z",
          txnRef: "0xabc3",
          confirmed: false,
          issue: null,
          amount: 0,
        },
        {
          id: "pay-null",
          processorRef: "WIRE-3002",
          paymentDate: "2026-12-16T00:00:00.000Z",
          txnRef: null,
          confirmed: false,
          issue: null,
          amount: null,
        },
      ],
    };

    mounted = mountReact(
      <SubmissionDetailView
        detail={detail}
        organizationName="Acme Operations"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={ALICE}
        meRoles={["contributor"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Amount not recorded");
    expect(text).not.toContain("$0.00");

    // Opening Confirm receipt prefills the invoice total instead of 0.
    act(() => {
      button(mounted!, "Confirm receipt")?.click();
    });
    const amountInput = mounted.container.findOne(
      (el) => el.tagName === "INPUT" && el.type === "number",
    );
    expect(amountInput?.value).toBe("4800");
  });

  it("shows role-appropriate status copy for reviewers and payment operators without contributor-voiced text (issue 8)", () => {
    const issuedDetail: SubmissionDetail = {
      ...makeDetail(),
      status: "ISSUED",
      can: ["accept", "reject"],
    };

    mounted = mountReact(
      <SubmissionDetailView
        detail={issuedDetail}
        organizationName="Acme Operations"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["reviewer"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );

    const reviewerText = mounted.container.textContent;
    expect(reviewerText).not.toContain("Finance can review the published copy");
    expect(reviewerText).not.toContain("published copy");
    expect(reviewerText).toContain("Waiting for review");

    // Payment operator viewing a PAYMENTSENT invoice does not see contributor receipt prompt.
    mounted.rerender(
      <SubmissionDetailView
        detail={{ ...makeDetail(), status: "PAYMENTSENT", can: [] }}
        organizationName="Acme Operations"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["payments"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );

    const operatorText = mounted.container.textContent;
    expect(operatorText).not.toContain("Check the incoming payment");
    expect(operatorText).toContain("Waiting for the owner to confirm receipt");
  });

  it("repeats the payment destination, amount, currency and pay-after date before scheduling or recording a payment (ticket 20, D1)", () => {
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
        issuer: {
          ...base.invoice.issuer,
          paymentRouting: {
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
            wallet: {
              chainName: "Base",
              chainId: "8453",
              address: "0x3333333333333333333333333333333333333333",
            },
          },
        },
      },
    };
    const props = {
      organizationName: "Powerhouse",
      endpointUrl: "https://org.example/graphql/billing-api",
      meAddress: FIONA,
      meRoles: ["payments"] as const,
      loading: false,
      onBack: vi.fn(),
      onRunCommand: vi.fn(() => Promise.resolve()),
    };

    mounted = mountReact(<SubmissionDetailView detail={routed} {...props} />);
    act(() => {
      button(mounted!, "Schedule external payment")?.click();
    });
    const panel = () =>
      mounted!.container.findOne(
        (el) =>
          el.tagName === "SECTION" &&
          (el.getAttribute("aria-label") === "Schedule external payment" ||
            el.getAttribute("aria-label") === "Record external payment"),
      );
    const schedule = panel()?.textContent ?? "";
    expect(schedule).toContain("Alice Consulting BV");
    expect(schedule).toContain("ING Bank");
    expect(schedule).toContain("NL91INGB0417164300");
    expect(schedule).toContain("INGBNL2A");
    expect(schedule).toContain("0x3333333333333333333333333333333333333333");
    expect(schedule).toContain("Base");
    expect(schedule).toContain("€1,210.00");
    expect(schedule).toContain("EUR");
    expect(schedule).toContain("31 Jan 2099");
    expect(schedule).toContain("Not eligible before 31 Jan 2099");

    // Recording the transfer ("mark paid") repeats the same facts.
    mounted.rerender(
      <SubmissionDetailView
        detail={{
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
        }}
        {...props}
      />,
    );
    act(() => {
      button(mounted!, "Record external payment")?.click();
    });
    const record = panel()?.textContent ?? "";
    expect(record).toContain("Alice Consulting BV");
    expect(record).toContain("NL91INGB0417164300");
    expect(record).toContain("0x3333333333333333333333333333333333333333");
    expect(record).toContain("€1,210.00");
    expect(record).toContain("EUR");
    expect(record).toContain("02 Jan 2026");
    expect(record).not.toContain("Not eligible");
  });

  it("warns before scheduling when the invoice has no bank account or wallet (ticket 20, D1)", () => {
    mounted = mountReact(
      <SubmissionDetailView
        detail={{
          ...makeDetail(),
          status: "ACCEPTED",
          can: ["schedulePayment"],
        }}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={FIONA}
        meRoles={["payments"]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={vi.fn(() => Promise.resolve())}
      />,
    );
    act(() => {
      button(mounted!, "Schedule external payment")?.click();
    });
    expect(mounted.container.textContent).toContain(
      "No bank account or wallet on this invoice.",
    );
  });
});
