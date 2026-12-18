import { describe, expect, it } from "vitest";
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { BILLING_PROTOCOL_VERSION } from "../../../billing/protocol.js";
import type {
  Role,
  SubmissionSummary,
  Workspace,
  WorkspacePhase,
} from "../../../billing/protocol.js";
import { answerBillingQuestion } from "../components/BillingAssistant.js";
import type { DraftSubmissionLink } from "../types.js";
import { buildSubmissionPayload, computeSubmissionKey } from "./draftLinks.js";
import {
  buildWorkspaceCollections,
  deriveRoleViewModel,
  draftToBillingEntry,
  findDraftForSubmission,
  findReturnedSubmission,
  formatReturner,
  getEntriesForPage,
  getSubmissionActions,
  isDraftEntry,
} from "./roleViewModel.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const JEROEN = "0x2222222222222222222222222222222222222222";

function makeWorkspace(overrides: {
  phase?: WorkspacePhase;
  roles?: Role[];
  canBootstrap?: boolean;
  former?: boolean;
  address?: string;
  mine?: SubmissionSummary[];
  review?: SubmissionSummary[];
  decided?: SubmissionSummary[];
  payments?: SubmissionSummary[];
  closedPayments?: SubmissionSummary[];
  paid?: SubmissionSummary[];
}): Workspace {
  const phase = overrides.phase ?? "active";
  const roles = overrides.roles ?? [];
  const isFormer = overrides.former === true;
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId: "drive-org-1",
    phase,
    me: {
      address: overrides.address ?? ALICE,
      name: isFormer ? null : "Test User",
      roles,
      canBootstrap: overrides.canBootstrap ?? false,
      ...(isFormer ? { former: true } : {}),
    },
    organization:
      phase === "unconfigured" || isFormer
        ? null
        : { name: "Powerhouse", active: phase === "active" },
    directory: roles.includes("admin")
      ? {
          name: "Powerhouse",
          members: [
            { address: overrides.address ?? ALICE, name: "Admin", roles },
          ],
          active: phase === "active",
          revision: 1,
        }
      : null,
    mine: overrides.mine ?? [],
    review: overrides.review ?? [],
    ...(overrides.decided ? { decided: overrides.decided } : {}),
    payments: overrides.payments ?? [],
    ...(overrides.closedPayments
      ? { closedPayments: overrides.closedPayments }
      : {}),
    ...(overrides.paid ? { paid: overrides.paid } : {}),
    serverTime: "2026-12-15T20:00:00.000Z",
  };
}

function makeSubmission(
  overrides: Partial<SubmissionSummary>,
): SubmissionSummary {
  return {
    id: "sub-1",
    contributor: { address: ALICE, name: "Alice" },
    invoiceNo: "INV-001",
    issuerName: "Alice Consulting",
    currency: "USD",
    total: 3250,
    status: "ISSUED",
    submittedAt: "2026-12-15T12:00:00.000Z",
    updatedAt: "2026-12-15T12:00:00.000Z",
    payAfter: null,
    rejection: null,
    replaces: null,
    replacedBy: null,
    can: [],
    ...overrides,
  };
}

function collect(
  workspace: Workspace,
  options: {
    drafts?: ReturnType<typeof createInvoiceDocument>[];
    locations?: Record<string, "device" | "personal">;
    draftLinks?: Map<string, DraftSubmissionLink>;
    displayName?: string;
    sourceLabel?: string;
  } = {},
) {
  return buildWorkspaceCollections({
    workspace,
    viewModel: deriveRoleViewModel(workspace),
    drafts: options.drafts ?? [],
    locations: options.locations ?? {},
    draftLinks: options.draftLinks ?? new Map(),
    address: ALICE,
    displayName: options.displayName ?? "Alice",
    sourceLabel: options.sourceLabel ?? "This device",
  });
}

describe("deriveRoleViewModel", () => {
  it("routes unconfigured + canBootstrap to bootstrap and non-operator to unconfigured", () => {
    const op = deriveRoleViewModel(
      makeWorkspace({ phase: "unconfigured", canBootstrap: true }),
    );
    expect(op.mode).toBe("bootstrap");
    // Setup is its own page, so landing on Settings never hides it.
    expect(op.defaultPage).toBe("Set up");
    expect(op.navSections).toEqual([{ items: ["Set up"] }]);
    expect(op.allowedPages).toEqual(["Set up", "Settings"]);

    const guest = deriveRoleViewModel(
      makeWorkspace({ phase: "unconfigured", canBootstrap: false }),
    );
    expect(guest.mode).toBe("unconfigured");
    expect(guest.canViewInvoices).toBe(false);
    expect(guest.defaultPage).toBe("Drafts");
    expect(guest.allowedPages).toEqual(["Drafts", "Settings"]);
  });

  it("routes setup phase to setup for admins and pending-setup (with private drafts) for others", () => {
    const adminSetup = deriveRoleViewModel(
      makeWorkspace({ phase: "setup", roles: ["admin"] }),
    );
    expect(adminSetup.mode).toBe("setup");
    expect(adminSetup.defaultPage).toBe("Set up");
    expect(adminSetup.allowedPages).toEqual(["Set up", "Settings"]);

    const waiting = deriveRoleViewModel(
      makeWorkspace({ phase: "setup", roles: ["contributor"] }),
    );
    expect(waiting.mode).toBe("pending-setup");
    expect(waiting.defaultPage).toBe("Drafts");
    expect(waiting.canCreateDraft).toBe(true);
    expect(waiting.canSubmitToOrg).toBe(false);
  });

  it("admin-only sees no invoices and lands on Settings", () => {
    const vm = deriveRoleViewModel(
      makeWorkspace({ phase: "active", roles: ["admin"] }),
    );
    expect(vm.mode).toBe("active");
    expect(vm.isAdmin).toBe(true);
    expect(vm.canViewInvoices).toBe(false);
    expect(vm.canCreateDraft).toBe(false);
    expect(vm.canSubmitToOrg).toBe(false);
    expect(vm.navSections).toEqual([]);
    expect(vm.defaultPage).toBe("Settings");
    expect(vm.allowedPages).toEqual(["Settings"]);
    expect(vm.shellLocked).toBe(true);
  });

  it.each([
    ["bootstrap", { phase: "unconfigured", canBootstrap: true }, true],
    ["setup for an admin", { phase: "setup", roles: ["admin"] }, true],
    ["admin-only", { phase: "active", roles: ["admin"] }, true],
    [
      "unconfigured guest (private drafts)",
      { phase: "unconfigured", canBootstrap: false },
      false,
    ],
    ["contributor", { phase: "active", roles: ["contributor"] }, false],
    ["reviewer", { phase: "active", roles: ["reviewer"] }, false],
  ] as [string, Parameters<typeof makeWorkspace>[0], boolean][])(
    "shell search and agent lock: %s -> %s",
    (_name, overrides, locked) => {
      expect(deriveRoleViewModel(makeWorkspace(overrides)).shellLocked).toBe(
        locked,
      );
    },
  );

  it("gives contributor-only the contributor navigation and draft/submit permissions", () => {
    const vm = deriveRoleViewModel(
      makeWorkspace({ phase: "active", roles: ["contributor"] }),
    );
    expect(vm.defaultPage).toBe("My invoices");
    expect(vm.canViewInvoices).toBe(true);
    expect(vm.canCreateDraft).toBe(true);
    expect(vm.canSubmitToOrg).toBe(true);
    expect(vm.hasFinanceAccess).toBe(false);
    expect(vm.navSections).toEqual([
      {
        title: undefined,
        items: ["My invoices", "Drafts", "Outstanding", "Receipts"],
      },
    ]);
  });

  it("gives reviewer-only Review and payments-only Payments without draft creation", () => {
    const reviewer = deriveRoleViewModel(
      makeWorkspace({ phase: "active", roles: ["reviewer"] }),
    );
    expect(reviewer.defaultPage).toBe("Review");
    expect(reviewer.canCreateDraft).toBe(false);
    expect(reviewer.navSections).toEqual([
      { title: undefined, items: ["Review"] },
    ]);

    const payments = deriveRoleViewModel(
      makeWorkspace({ phase: "active", roles: ["payments"] }),
    );
    expect(payments.defaultPage).toBe("Payments");
    expect(payments.canCreateDraft).toBe(false);
    expect(payments.navSections).toEqual([
      { title: undefined, items: ["Payments"] },
    ]);
  });

  it("separates My workspace and Finance sections for combined contributor + finance roles", () => {
    const combined = deriveRoleViewModel(
      makeWorkspace({
        phase: "active",
        roles: ["admin", "contributor", "reviewer", "payments"],
      }),
    );
    expect(combined.defaultPage).toBe("My invoices");
    expect(combined.navSections).toEqual([
      {
        title: "My workspace",
        items: ["My invoices", "Drafts", "Outstanding", "Receipts"],
      },
      {
        title: "Finance",
        items: ["Review", "Payments"],
      },
    ]);
  });

  it("preserves private Drafts access when organization membership is revoked (no-access)", () => {
    const revoked = deriveRoleViewModel(
      makeWorkspace({ phase: "active", roles: [] }),
    );
    expect(revoked.mode).toBe("no-access");
    expect(revoked.defaultPage).toBe("Drafts");
    expect(revoked.canCreateDraft).toBe(true);
    expect(revoked.canSubmitToOrg).toBe(false);
  });

  it("routes former members to a narrow view of their own submitted invoices only, ignoring non-empty queues (ADR 0008)", () => {
    const foreign = makeSubmission({
      id: "sub-foreign",
      contributor: { address: JEROEN, name: "Jeroen" },
      status: "ISSUED",
    });
    const former = deriveRoleViewModel(
      makeWorkspace({
        phase: "active",
        roles: [],
        former: true,
        mine: [
          makeSubmission({ id: "sub-former-1", status: "PAYMENTSENT" }),
          foreign,
        ],
        review: [foreign],
        decided: [foreign],
        payments: [foreign],
        closedPayments: [{ ...foreign, status: "PAYMENTCLOSED" }],
      }),
    );
    expect(former.mode).toBe("former");
    expect(former.isFormerMember).toBe(true);
    expect(former.canViewInvoices).toBe(true);
    expect(former.canCreateDraft).toBe(false);
    expect(former.canSubmitToOrg).toBe(false);
    expect(former.hasFinanceAccess).toBe(false);
    expect(former.defaultPage).toBe("My invoices");
    expect(former.navSections).toEqual([
      { title: "Former member", items: ["My invoices"] },
    ]);
    expect(former.allowedPages).toEqual(["My invoices", "Settings"]);
  });

  it("gives a finance member who lost the contributor role access to their own submitted invoices without draft creation", () => {
    const reviewerWithMine = deriveRoleViewModel(
      makeWorkspace({
        phase: "active",
        roles: ["reviewer"],
        mine: [makeSubmission({ id: "sub-own", status: "PAYMENTSENT" })],
      }),
    );
    expect(reviewerWithMine.mode).toBe("active");
    expect(reviewerWithMine.canCreateDraft).toBe(false);
    expect(reviewerWithMine.canSubmitToOrg).toBe(false);
    expect(reviewerWithMine.navSections).toEqual([
      { title: "My workspace", items: ["My invoices"] },
      { title: "Finance", items: ["Review"] },
    ]);
  });
});

describe("getSubmissionActions (no self-approval, no self-payment)", () => {
  const sub = (
    status: SubmissionSummary["status"],
    can: SubmissionSummary["can"],
    problemActions?: SubmissionSummary["problemActions"],
  ) =>
    makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status,
      can,
      ...(problemActions ? { problemActions } : {}),
    });
  const result = (
    actions: string[],
    problemActions: string[] = [],
    selfActionBlocked = false,
  ) => ({ actions, problemActions, selfActionBlocked });
  const issued = sub("ISSUED", ["accept", "reject"]);
  const accepted = sub("ACCEPTED", ["schedulePayment"]);
  const sent = sub(
    "PAYMENTSENT",
    ["confirmReceipt", "reportPaymentIssue"],
    ["reportPaymentIssue"],
  );
  const issue = sub("PAYMENTISSUE", [], ["payAgain", "closePayment"]);
  const closed = sub("PAYMENTCLOSED", [], ["payAgain", "closePayment"]);
  const acceptedWithProblems = sub(
    "ACCEPTED",
    ["schedulePayment"],
    ["closePayment", "payAgain"],
  );

  it.each([
    // No self-approval, no self-payment: blocked even if the server `can` lists the action.
    [
      "owner with every finance role cannot accept or reject their own invoice (case-insensitive address)",
      issued,
      ALICE.toUpperCase(),
      ["contributor", "reviewer", "payments"],
      result([], [], true),
    ],
    [
      "owner with payments cannot schedule payment of their own invoice",
      accepted,
      ALICE,
      ["contributor", "payments"],
      result([], [], true),
    ],
    [
      "owner with payments cannot act on their own payment issue",
      issue,
      ALICE,
      ["contributor", "payments"],
      result([], [], true),
    ],
    [
      "owner with payments cannot act on their own closed payment",
      closed,
      ALICE,
      ["payments"],
      result([], [], true),
    ],
    // ADR 0026: an administrator who reviews may review their own invoice
    // once the organization allows it, which the server says by offering it.
    [
      "an owner who is an administrator and reviewer accepts or rejects when the server offers it",
      issued,
      ALICE,
      ["admin", "contributor", "reviewer"],
      result(["accept", "reject"]),
    ],
    [
      "an owner who is an administrator and reviewer gets nothing while the server does not offer it",
      sub("ISSUED", []),
      ALICE,
      ["admin", "contributor", "reviewer", "payments"],
      result([], [], true),
    ],
    [
      "an owner who is a reviewer but not an administrator gets nothing even if the server lists it",
      issued,
      ALICE,
      ["contributor", "reviewer"],
      result([], [], true),
    ],
    // ADR 0027: likewise paying their own invoice.
    [
      "an owner who is an administrator and payment operator schedules or closes when the server offers it",
      acceptedWithProblems,
      ALICE,
      ["admin", "contributor", "payments"],
      result(["schedulePayment"], ["closePayment"]),
    ],
    [
      "an owner who is an administrator and payment operator pays again or closes an issue when offered",
      issue,
      ALICE,
      ["admin", "payments"],
      result([], ["payAgain", "closePayment"]),
    ],
    [
      "an owner who is an administrator and payment operator gets nothing while the server does not offer it",
      sub("ACCEPTED", []),
      ALICE,
      ["admin", "contributor", "reviewer", "payments"],
      result([], [], true),
    ],
    [
      "an owner who is a payment operator but not an administrator gets nothing even if the server lists it",
      accepted,
      ALICE,
      ["contributor", "payments"],
      result([], [], true),
    ],
    // Finance actions only for a non-owner with the matching role.
    [
      "a non-owner reviewer gets accept and reject",
      issued,
      JEROEN,
      ["reviewer"],
      result(["accept", "reject"]),
    ],
    [
      "a non-owner admin alone gets no actions even if the server lists them",
      issued,
      JEROEN,
      ["admin"],
      result([]),
    ],
    // Payment sent: the owner confirms receipt whatever their current roles.
    [
      "an active contributor owner confirms receipt and may report a payment issue",
      sent,
      ALICE,
      ["contributor"],
      result(["confirmReceipt"], ["reportPaymentIssue"]),
    ],
    [
      "a former member owner (no roles) confirms receipt and may report a payment issue",
      sent,
      ALICE,
      [],
      result(["confirmReceipt"], ["reportPaymentIssue"]),
    ],
    [
      "an owner who lost the contributor role (reviewer only) still confirms receipt",
      sent,
      ALICE,
      ["reviewer"],
      result(["confirmReceipt"], ["reportPaymentIssue"]),
    ],
    [
      "a non-owner payment operator reports the issue from `can`, not as an owner problem action",
      sent,
      JEROEN,
      ["payments"],
      result(["reportPaymentIssue"]),
    ],
    // payAgain and closePayment only for non-owner payment operators (ADR 0004).
    [
      "a non-owner payment operator can pay again or close a payment issue",
      issue,
      JEROEN,
      ["payments"],
      result([], ["payAgain", "closePayment"]),
    ],
    [
      "a non-owner reviewer gets nothing on a payment issue",
      issue,
      JEROEN,
      ["reviewer"],
      result([]),
    ],
    [
      "a non-owner payment operator can only pay again after a payment is closed",
      closed,
      JEROEN,
      ["payments"],
      result([], ["payAgain"]),
    ],
    [
      "a non-owner payment operator can schedule or close an accepted invoice but not pay again",
      acceptedWithProblems,
      JEROEN,
      ["payments"],
      result(["schedulePayment"], ["closePayment"]),
    ],
  ] as [
    string,
    SubmissionSummary,
    string,
    Role[],
    ReturnType<typeof result>,
  ][])("%s", (_name, submission, caller, roles, expected) => {
    expect(getSubmissionActions(submission, caller, roles)).toEqual(expected);
  });
});

describe("buildWorkspaceCollections", () => {
  const draftOf = (invoiceNo: string, totalPriceTaxIncl?: number) =>
    createInvoiceDocument({
      global: {
        invoiceNo,
        currency: "USD",
        ...(totalPriceTaxIncl === undefined ? {} : { totalPriceTaxIncl }),
      },
    });

  it("keeps only owner access after a contributor becomes admin-only", () => {
    const draft = draftOf("INV-LOCAL-1");
    const workspace = makeWorkspace({
      phase: "active",
      roles: ["admin"],
      mine: [
        makeSubmission({ id: "sub-mine" }),
        makeSubmission({
          id: "foreign",
          contributor: { address: JEROEN, name: "Other" },
        }),
      ],
      review: [makeSubmission({ id: "sub-review" })],
    });
    const vm = deriveRoleViewModel(workspace);
    const collections = collect(workspace, {
      drafts: [draft],
      locations: { [draft.header.id]: "device" },
      displayName: "Admin",
    });

    expect(vm.allowedPages).toEqual(["My invoices", "Settings"]);
    expect(vm.canSubmitToOrg).toBe(false);
    expect(vm.canCreateDraft).toBe(false);
    expect(collections.contributorEntries).toMatchObject([
      { submission: { id: "sub-mine" } },
    ]);
    expect(collections.reviewEntries).toEqual([]);
    expect(collections.paymentEntries).toEqual([]);
    expect(collections.allVisibleEntries).toHaveLength(1);
  });

  it("labels each draft by where it is stored, so mixed device and personal drafts show accurate storage", () => {
    const deviceDraft = draftOf("INV-DEV-1", 500);
    const personalDraft = draftOf("INV-CLOUD-1", 900);
    const collections = collect(
      makeWorkspace({ phase: "active", roles: ["contributor"] }),
      {
        drafts: [deviceDraft, personalDraft],
        locations: {
          [deviceDraft.header.id]: "device",
          [personalDraft.header.id]: "personal",
        },
        sourceLabel: "Personal Switchboard · alice.example",
      },
    );

    const byNo = new Map(
      collections.contributorEntries.map((e) => [e.invoiceNo, e.locationLabel]),
    );
    expect(byNo.get("INV-DEV-1")).toBe("This device");
    expect(byNo.get("INV-CLOUD-1")).toBe(
      "Personal Switchboard · alice.example",
    );
  });

  it("merges private drafts with own submissions for contributors and routes pages accurately", () => {
    const draft = draftOf("INV-008", 1200);
    const collections = collect(
      makeWorkspace({
        phase: "active",
        roles: ["contributor"],
        mine: [
          makeSubmission({
            id: "sub-issued",
            invoiceNo: "INV-007",
            status: "ISSUED",
          }),
          makeSubmission({
            id: "sub-rec",
            invoiceNo: "INV-004",
            status: "PAYMENTRECEIVED",
          }),
        ],
      }),
      { drafts: [draft], locations: { [draft.header.id]: "personal" } },
    );

    expect(collections.counts).toEqual({
      Drafts: 1,
      Outstanding: 1,
      Receipts: 1,
    });
    expect(getEntriesForPage("My invoices", collections)).toHaveLength(3);
    expect(
      getEntriesForPage("Drafts", collections).map((e) => e.invoiceNo),
    ).toEqual(["INV-008"]);
    expect(
      getEntriesForPage("Outstanding", collections).map((e) => e.id),
    ).toEqual(["sub-issued"]);
    expect(getEntriesForPage("Receipts", collections).map((e) => e.id)).toEqual(
      ["sub-rec"],
    );
  });

  it("filters former members strictly to their own submitted invoices with no drafts or finance queues", () => {
    const draft = draftOf("INV-PRIVATE");
    const ownSub = makeSubmission({
      id: "sub-own",
      contributor: { address: ALICE, name: "Alice (former member)" },
      invoiceNo: "INV-010",
      status: "PAYMENTSENT",
    });
    const foreignSub = makeSubmission({
      id: "sub-foreign",
      contributor: { address: JEROEN, name: "Jeroen" },
      invoiceNo: "INV-999",
      status: "ISSUED",
    });
    const collections = collect(
      makeWorkspace({
        phase: "active",
        roles: [],
        former: true,
        mine: [ownSub, foreignSub],
        review: [foreignSub],
        decided: [foreignSub],
        payments: [foreignSub],
        closedPayments: [foreignSub],
        paid: [foreignSub],
      }),
      { drafts: [draft], locations: { [draft.header.id]: "device" } },
    );

    expect(collections.contributorEntries.map((e) => e.id)).toEqual([
      "sub-own",
    ]);
    expect(collections.reviewEntries).toEqual([]);
    expect(collections.decidedEntries).toEqual([]);
    expect(collections.paymentEntries).toEqual([]);
    expect(collections.closedPaymentEntries).toEqual([]);
    expect(collections.paidEntries).toEqual([]);
    expect(collections.allVisibleEntries.map((e) => e.id)).toEqual(["sub-own"]);
  });

  it("populates decidedEntries for reviewers and closedPaymentEntries for payment operators", () => {
    const collections = collect(
      makeWorkspace({
        phase: "active",
        roles: ["reviewer", "payments"],
        decided: [
          makeSubmission({
            id: "sub-decided",
            contributor: { address: JEROEN, name: "Jeroen" },
            status: "ACCEPTED",
          }),
        ],
        closedPayments: [
          makeSubmission({
            id: "sub-closed",
            contributor: { address: JEROEN, name: "Jeroen" },
            status: "PAYMENTCLOSED",
          }),
        ],
      }),
    );

    expect(collections.decidedEntries.map((e) => e.id)).toEqual([
      "sub-decided",
    ]);
    expect(collections.closedPaymentEntries.map((e) => e.id)).toEqual([
      "sub-closed",
    ]);
    expect(collections.allVisibleEntries.map((e) => e.id)).toEqual([
      "sub-decided",
      "sub-closed",
    ]);
  });

  it("populates paidEntries only for payment operators (ADR 0017)", () => {
    const paidSub = makeSubmission({
      id: "sub-paid",
      contributor: { address: JEROEN, name: "Jeroen" },
      status: "PAYMENTRECEIVED",
      paidAt: "2026-12-10T12:00:00.000Z",
    });
    const collectionsFor = (roles: Role[]) =>
      collect(makeWorkspace({ phase: "active", roles, paid: [paidSub] }));
    const payer = collectionsFor(["payments"]);
    expect(payer.paidEntries.map((e) => [e.id, e.scope])).toEqual([
      ["sub-paid", "payments"],
    ]);
    expect(payer.allVisibleEntries.map((e) => e.id)).toEqual(["sub-paid"]);
    // Contributors, reviewers and an admin alone get no Paid list.
    for (const roles of [
      ["contributor"],
      ["reviewer"],
      ["admin"],
    ] as Role[][]) {
      const other = collectionsFor(roles);
      expect(other.paidEntries, roles.join()).toEqual([]);
      expect(other.allVisibleEntries, roles.join()).toEqual([]);
    }
  });

  it("excludes finally rejected and returned submissions from Drafts so sidebar count, Drafts page, and SummaryCards all agree", () => {
    const privateDraft = draftOf("INV-DRAFT-1", 500);
    const collections = collect(
      makeWorkspace({
        phase: "active",
        roles: ["contributor"],
        mine: [
          makeSubmission({
            id: "sub-final-rej",
            invoiceNo: "ALI-2026-007",
            status: "REJECTED",
            rejection: { reason: "Duplicate", final: true },
          }),
          makeSubmission({
            id: "sub-ret-open",
            invoiceNo: "ALI-2026-008",
            status: "REJECTED",
            rejection: { reason: "Fix dates", final: false },
            replacedBy: null,
          }),
          makeSubmission({
            id: "sub-ret-replaced",
            invoiceNo: "ALI-2026-002",
            status: "REJECTED",
            rejection: { reason: "Fix total", final: false },
            replacedBy: "sub-corr-2",
          }),
        ],
      }),
      {
        drafts: [privateDraft],
        locations: { [privateDraft.header.id]: "device" },
      },
    );

    const draftPageEntries = getEntriesForPage("Drafts", collections);
    const summaryDraftEntries =
      collections.contributorEntries.filter(isDraftEntry);

    expect(collections.counts.Drafts).toBe(1);
    expect(draftPageEntries.map((e) => e.invoiceNo)).toEqual(["INV-DRAFT-1"]);
    expect(summaryDraftEntries.map((e) => e.invoiceNo)).toEqual([
      "INV-DRAFT-1",
    ]);
    // All four entries remain visible in My invoices.
    expect(getEntriesForPage("My invoices", collections)).toHaveLength(4);
  });
});

describe("buildSubmissionPayload and computeSubmissionKey", () => {
  it("strips private notes and unselected attachments and produces opaque SHA-256 keys per draftId:revision", async () => {
    const doc = createInvoiceDocument({
      global: {
        invoiceNo: "INV-010",
        currency: "USD",
        notes: "Private negotiation notes — must never leave device",
        baseInvoice: "attachment://v1:base-pdf",
        timeTrackingReport: "attachment://v1:timesheet-pdf",
      },
    });

    const { invoice, evidence } = buildSubmissionPayload(doc.state.global, [
      {
        ref: "attachment://v1:base-pdf",
        kind: "baseInvoice",
        label: "Base invoice PDF",
      },
    ]);

    expect("notes" in invoice).toBe(false);
    expect(invoice.baseInvoice).toBe("attachment://v1:base-pdf");
    expect(invoice.timeTrackingReport).toBeNull();
    expect(evidence).toHaveLength(1);

    const k1 = await computeSubmissionKey({
      draftId: "draft-abc",
      revision: 4,
    });
    const k2 = await computeSubmissionKey({
      draftId: "draft-abc",
      revision: 4,
    });
    const k3 = await computeSubmissionKey({
      draftId: "draft-abc",
      revision: 5,
    });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toContain("draft-abc");
    expect(k1).toMatch(/^sub-[0-9a-f]{64}$/);
  });
});

describe("computeSubmissionKey for corrections", () => {
  const base = { draftId: "draft-abc", revision: 4 };

  it("a correction with no edits gets its own key, not the original's", async () => {
    const original = await computeSubmissionKey(base);
    const correction = await computeSubmissionKey({
      ...base,
      replaces: "sub-returned-1",
    });
    expect(correction).not.toBe(original);
    expect(correction).toMatch(/^sub-[0-9a-f]{64}$/);
    expect(correction).not.toContain("sub-returned-1");
  });

  it("retrying the same correction reuses its key", async () => {
    const a = await computeSubmissionKey({
      ...base,
      replaces: "sub-returned-1",
    });
    const b = await computeSubmissionKey({
      ...base,
      replaces: " sub-returned-1 ",
    });
    expect(a).toBe(b);
    const other = await computeSubmissionKey({
      ...base,
      replaces: "sub-returned-2",
    });
    expect(other).not.toBe(a);
  });

  it("a normal first submit keeps the original key format", async () => {
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode("billing:submission:v1:draft-abc:4"),
    );
    const expected =
      "sub-" +
      Array.from(new Uint8Array(digest))
        .map((x) => x.toString(16).padStart(2, "0"))
        .join("");
    expect(await computeSubmissionKey(base)).toBe(expected);
    expect(await computeSubmissionKey({ ...base, replaces: null })).toBe(
      expected,
    );
    expect(await computeSubmissionKey({ ...base, replaces: "" })).toBe(
      expected,
    );
  });
});

describe("submitted drafts leave the To submit count", () => {
  const draftDoc = createInvoiceDocument({
    global: { invoiceNo: "INV-D", currency: "USD", totalPriceTaxIncl: 100 },
  });
  const entryFor = (linkedId: string | null, mine: SubmissionSummary[]) =>
    draftToBillingEntry({
      doc: draftDoc,
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
      linkedSubmissionId: linkedId,
      mine,
    });

  it("applies the needs-work rule", () => {
    expect(isDraftEntry(entryFor(null, []))).toBe(true);
    expect(
      isDraftEntry(
        entryFor("s1", [makeSubmission({ id: "s1", status: "ISSUED" })]),
      ),
    ).toBe(false);
    expect(
      isDraftEntry(
        entryFor("s1", [
          makeSubmission({
            id: "s1",
            status: "REJECTED",
            rejection: { reason: "Fix", final: false },
          }),
        ]),
      ),
    ).toBe(true);
    expect(
      isDraftEntry(
        entryFor("s1", [
          makeSubmission({
            id: "s1",
            status: "REJECTED",
            rejection: { reason: "No", final: true },
          }),
        ]),
      ),
    ).toBe(false);
    expect(
      isDraftEntry(
        entryFor("missing", [
          makeSubmission({ id: "other", status: "ISSUED" }),
        ]),
      ),
    ).toBe(true);
  });

  it("keeps badge, Drafts page heading count and summary card in agreement", () => {
    const submitted = createInvoiceDocument({
      global: { invoiceNo: "INV-SENT", currency: "USD" },
    });
    const fresh = createInvoiceDocument({
      global: { invoiceNo: "INV-NEW", currency: "USD" },
    });
    const workspace = makeWorkspace({
      phase: "active",
      roles: ["contributor"],
      mine: [makeSubmission({ id: "sub-live", status: "ISSUED" })],
    });
    const collections = collect(workspace, {
      drafts: [submitted, fresh],
      draftLinks: new Map([
        [
          submitted.header.id,
          {
            draftId: submitted.header.id,
            submissionId: "sub-live",
            submissionKey: "k",
            submittedAt: "2026-12-15T10:00:00.000Z",
            revision: 1,
          },
        ],
      ]),
    });
    const pageEntries = getEntriesForPage("Drafts", collections);
    const toSubmit = pageEntries.filter(isDraftEntry);
    const cardEntries = collections.contributorEntries.filter(isDraftEntry);
    expect(pageEntries).toHaveLength(2);
    expect(collections.counts.Drafts).toBe(1);
    expect(toSubmit).toHaveLength(1);
    expect(cardEntries).toHaveLength(1);
    expect(toSubmit[0].invoiceNo).toBe("INV-NEW");
  });
});

describe("a submitted private draft is shown once, as its submission", () => {
  const link = (
    draftId: string,
    submissionId: string,
  ): DraftSubmissionLink => ({
    draftId,
    submissionId,
    submissionKey: `k-${submissionId}`,
    submittedAt: "2026-12-15T10:00:00.000Z",
    revision: 1,
  });

  function setup() {
    const sent = createInvoiceDocument({
      global: { invoiceNo: "INV-SENT", currency: "USD" },
    });
    const returned = createInvoiceDocument({
      global: { invoiceNo: "INV-RET", currency: "USD" },
    });
    const fresh = createInvoiceDocument({
      global: { invoiceNo: "INV-NEW", currency: "USD" },
    });
    const workspace = makeWorkspace({
      phase: "active",
      roles: ["contributor"],
      mine: [
        makeSubmission({ id: "sub-sent", invoiceNo: "INV-SENT" }),
        makeSubmission({
          id: "sub-ret",
          invoiceNo: "INV-RET",
          status: "REJECTED",
          rejection: { reason: "Fix hours", final: false },
        }),
      ],
    });
    return collect(workspace, {
      drafts: [sent, returned, fresh],
      draftLinks: new Map([
        [sent.header.id, link(sent.header.id, "sub-sent")],
        [returned.header.id, link(returned.header.id, "sub-ret")],
      ]),
    });
  }

  const rows = (entries: readonly { kind: string; invoiceNo: string }[]) =>
    entries.map((e) => `${e.kind}:${e.invoiceNo}`).sort();

  it("lists each invoice once on My invoices and in search", () => {
    const collections = setup();
    const expected = [
      "draft:INV-NEW",
      "submission:INV-RET",
      "submission:INV-SENT",
    ];
    expect(rows(getEntriesForPage("My invoices", collections))).toEqual(
      expected,
    );
    expect(rows(collections.allVisibleEntries)).toEqual(expected);
  });

  it("keeps every private draft on the Drafts page", () => {
    const collections = setup();
    expect(rows(getEntriesForPage("Drafts", collections))).toEqual([
      "draft:INV-NEW",
      "draft:INV-RET",
      "draft:INV-SENT",
    ]);
    // The returned draft still needs work.
    expect(collections.counts.Drafts).toBe(2);
  });

  it("does not count a submitted draft as a draft in the agent", () => {
    const collections = setup();
    const reply = answerBillingQuestion(
      "Which invoices are drafts?",
      collections.allVisibleEntries,
      false,
    );
    expect(reply.entryKeys).toHaveLength(1);
  });
});

describe("returned draft helpers (ADR 0007 §2)", () => {
  const returned = makeSubmission({
    id: "sub-ret",
    status: "REJECTED",
    rejection: {
      reason: "Fix hours",
      final: false,
      by: JEROEN,
      byName: "Rita Reviewer",
    },
  });

  it("finds the returned submission a draft is linked to", () => {
    expect(findReturnedSubmission("sub-ret", [returned])).toBe(returned);
    expect(findReturnedSubmission(null, [returned])).toBeNull();
    expect(findReturnedSubmission("other", [returned])).toBeNull();
    expect(
      findReturnedSubmission("sub-ret", [
        { ...returned, replacedBy: "sub-next" },
      ]),
    ).toBeNull();
    expect(
      findReturnedSubmission("sub-ret", [
        { ...returned, rejection: { reason: "No", final: true } },
      ]),
    ).toBeNull();
  });

  it("names who returned it, else their short address", () => {
    expect(formatReturner(returned.rejection)).toBe("Rita Reviewer");
    expect(
      formatReturner({ reason: "x", final: false, by: JEROEN, byName: null }),
    ).toBe("0x22222…22222");
    expect(formatReturner({ reason: "x", final: false })).toBeNull();
    expect(formatReturner(null)).toBeNull();
  });

  it("finds the private draft a submission came from", () => {
    const links = new Map<string, DraftSubmissionLink>([
      [
        "draft-a",
        {
          draftId: "draft-a",
          submissionId: "sub-ret",
          submissionKey: "k",
          submittedAt: "2026-12-15T10:00:00.000Z",
          revision: 2,
        },
      ],
    ]);
    expect(findDraftForSubmission(links, "sub-ret")).toBe("draft-a");
    expect(findDraftForSubmission(links, "sub-other")).toBeNull();
  });
});
