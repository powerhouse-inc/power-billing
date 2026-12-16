import { StrictMode, act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindPHStoreToWindow,
  createPHStore,
  subscribePHStore,
} from "@powerhousedao/reactor-browser";
import type { SubmissionDetail } from "../../../billing/protocol.js";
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

    // Exact HistoryKind labels and formatted closure reason
    expect(mounted.container.textContent).toContain("Reopened to pay again");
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
        organizationName="Submitted invoice"
        endpointUrl="https://org.example/graphql/billing-api"
        meAddress={ALICE}
        meRoles={[]}
        loading={false}
        onBack={vi.fn()}
        onRunCommand={onRunCommand}
      />,
    );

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
});
