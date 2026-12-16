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

  it("enforces admin-only sees NO invoices and lands on Settings", () => {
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

  it("locks shell search and agent during bootstrap, setup, and admin-only; unlocks when invoices or private drafts are available (D3)", () => {
    expect(
      deriveRoleViewModel(
        makeWorkspace({ phase: "unconfigured", canBootstrap: true }),
      ).shellLocked,
    ).toBe(true);
    expect(
      deriveRoleViewModel(makeWorkspace({ phase: "setup", roles: ["admin"] }))
        .shellLocked,
    ).toBe(true);
    expect(
      deriveRoleViewModel(
        makeWorkspace({ phase: "unconfigured", canBootstrap: false }),
      ).shellLocked,
    ).toBe(false);
    expect(
      deriveRoleViewModel(
        makeWorkspace({ phase: "active", roles: ["contributor"] }),
      ).shellLocked,
    ).toBe(false);
    expect(
      deriveRoleViewModel(
        makeWorkspace({ phase: "active", roles: ["reviewer"] }),
      ).shellLocked,
    ).toBe(false);
  });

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

  it("routes former members to a narrow view of their own submitted invoices only, ignoring non-empty queues (ADR 0008, M5)", () => {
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

describe("getSubmissionActions (no self-approval / no self-payment)", () => {
  it("blocks reviewer and payments actions on the caller's own submission even if server can lists them", () => {
    const ownIssued = makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status: "ISSUED",
      can: ["accept", "reject"],
    });
    const reviewPerm = getSubmissionActions(ownIssued, ALICE.toUpperCase(), [
      "contributor",
      "reviewer",
      "payments",
    ]);
    expect(reviewPerm.actions).toEqual([]);
    expect(reviewPerm.selfActionBlocked).toBe(true);

    const ownAccepted = makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status: "ACCEPTED",
      can: ["schedulePayment"],
    });
    const payPerm = getSubmissionActions(ownAccepted, ALICE, [
      "contributor",
      "payments",
    ]);
    expect(payPerm.actions).toEqual([]);
    expect(payPerm.selfActionBlocked).toBe(true);
  });

  it("allows finance actions only for non-owner with the matching role", () => {
    const issued = makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status: "ISSUED",
      can: ["accept", "reject"],
    });
    expect(getSubmissionActions(issued, JEROEN, ["reviewer"])).toEqual({
      actions: ["accept", "reject"],
      problemActions: [],
      selfActionBlocked: false,
    });

    // Admin alone gets zero actions even if server list were permissive
    expect(getSubmissionActions(issued, JEROEN, ["admin"])).toEqual({
      actions: [],
      problemActions: [],
      selfActionBlocked: false,
    });
  });

  it("allows confirmReceipt and owner reportPaymentIssue when PAYMENTSENT for contributor, former member, and non-contributor owner", () => {
    const sent = makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status: "PAYMENTSENT",
      can: ["confirmReceipt", "reportPaymentIssue"],
      problemActions: ["reportPaymentIssue"],
    });

    // Active contributor owner
    expect(getSubmissionActions(sent, ALICE, ["contributor"])).toEqual({
      actions: ["confirmReceipt"],
      problemActions: ["reportPaymentIssue"],
      selfActionBlocked: false,
    });

    // Former member owner (roles: [])
    expect(getSubmissionActions(sent, ALICE, [])).toEqual({
      actions: ["confirmReceipt"],
      problemActions: ["reportPaymentIssue"],
      selfActionBlocked: false,
    });

    // Member who lost contributor role (now reviewer only)
    expect(getSubmissionActions(sent, ALICE, ["reviewer"])).toEqual({
      actions: ["confirmReceipt"],
      problemActions: ["reportPaymentIssue"],
      selfActionBlocked: false,
    });

    // Payment operator (non-owner) gets finance reportPaymentIssue from `can`, not owner problemActions
    expect(getSubmissionActions(sent, JEROEN, ["payments"])).toEqual({
      actions: ["reportPaymentIssue"],
      problemActions: [],
      selfActionBlocked: false,
    });
  });

  it("exposes payAgain and closePayment only to non-owner payment operators for eligible statuses (ADR 0004)", () => {
    const issue = makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status: "PAYMENTISSUE",
      can: [],
      problemActions: ["payAgain", "closePayment"],
    });
    expect(getSubmissionActions(issue, JEROEN, ["payments"])).toEqual({
      actions: [],
      problemActions: ["payAgain", "closePayment"],
      selfActionBlocked: false,
    });
    // Owner with payments role is blocked from acting on own payment issue
    expect(
      getSubmissionActions(issue, ALICE, ["contributor", "payments"]),
    ).toEqual({
      actions: [],
      problemActions: [],
      selfActionBlocked: true,
    });
    // Reviewer without payments role gets none
    expect(getSubmissionActions(issue, JEROEN, ["reviewer"])).toEqual({
      actions: [],
      problemActions: [],
      selfActionBlocked: false,
    });

    const closed = makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status: "PAYMENTCLOSED",
      can: [],
      problemActions: ["payAgain", "closePayment"],
    });
    expect(getSubmissionActions(closed, JEROEN, ["payments"])).toEqual({
      actions: [],
      problemActions: ["payAgain"],
      selfActionBlocked: false,
    });
    expect(getSubmissionActions(closed, ALICE, ["payments"])).toEqual({
      actions: [],
      problemActions: [],
      selfActionBlocked: true,
    });

    const accepted = makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status: "ACCEPTED",
      can: ["schedulePayment"],
      problemActions: ["closePayment", "payAgain"],
    });
    expect(getSubmissionActions(accepted, JEROEN, ["payments"])).toEqual({
      actions: ["schedulePayment"],
      problemActions: ["closePayment"],
      selfActionBlocked: false,
    });
  });
});

describe("buildWorkspaceCollections", () => {
  it("keeps only owner access after a contributor becomes admin-only", () => {
    const draft = createInvoiceDocument({
      global: { invoiceNo: "INV-LOCAL-1", currency: "USD" },
    });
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
    const collections = buildWorkspaceCollections({
      workspace,
      viewModel: vm,
      drafts: [draft],
      locations: { [draft.header.id]: "device" },
      draftLinks: new Map(),
      address: ALICE,
      displayName: "Admin",
      sourceLabel: "This device",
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

  it("labels each draft using privateWs.locations so mixed device and personal drafts show accurate storage (M2)", () => {
    const deviceDraft = createInvoiceDocument({
      global: {
        invoiceNo: "INV-DEV-1",
        currency: "USD",
        totalPriceTaxIncl: 500,
      },
    });
    const personalDraft = createInvoiceDocument({
      global: {
        invoiceNo: "INV-CLOUD-1",
        currency: "USD",
        totalPriceTaxIncl: 900,
      },
    });
    const workspace = makeWorkspace({
      phase: "active",
      roles: ["contributor"],
    });
    const vm = deriveRoleViewModel(workspace);
    const collections = buildWorkspaceCollections({
      workspace,
      viewModel: vm,
      drafts: [deviceDraft, personalDraft],
      locations: {
        [deviceDraft.header.id]: "device",
        [personalDraft.header.id]: "personal",
      },
      draftLinks: new Map(),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "Personal Switchboard · alice.example",
    });

    const byNo = new Map(
      collections.contributorEntries.map((e) => [e.invoiceNo, e.locationLabel]),
    );
    expect(byNo.get("INV-DEV-1")).toBe("This device");
    expect(byNo.get("INV-CLOUD-1")).toBe(
      "Personal Switchboard · alice.example",
    );
  });

  it("merges private drafts with own submissions for contributors and routes pages accurately", () => {
    const draft = createInvoiceDocument({
      global: {
        invoiceNo: "INV-008",
        currency: "EUR",
        totalPriceTaxIncl: 1200,
      },
    });
    const mineIssued = makeSubmission({
      id: "sub-issued",
      invoiceNo: "INV-007",
      status: "ISSUED",
    });
    const mineReceived = makeSubmission({
      id: "sub-rec",
      invoiceNo: "INV-004",
      status: "PAYMENTRECEIVED",
    });
    const workspace = makeWorkspace({
      phase: "active",
      roles: ["contributor"],
      mine: [mineIssued, mineReceived],
    });
    const vm = deriveRoleViewModel(workspace);
    const collections = buildWorkspaceCollections({
      workspace,
      viewModel: vm,
      drafts: [draft],
      locations: { [draft.header.id]: "personal" },
      draftLinks: new Map(),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "Personal Switchboard",
    });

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
    const draft = createInvoiceDocument({
      global: { invoiceNo: "INV-PRIVATE", currency: "USD" },
    });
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
    const workspace = makeWorkspace({
      phase: "active",
      roles: [],
      former: true,
      address: ALICE,
      mine: [ownSub, foreignSub],
      review: [foreignSub],
      decided: [foreignSub],
      payments: [foreignSub],
      closedPayments: [foreignSub],
      paid: [foreignSub],
    });
    const vm = deriveRoleViewModel(workspace);
    const collections = buildWorkspaceCollections({
      workspace,
      viewModel: vm,
      drafts: [draft],
      locations: { [draft.header.id]: "device" },
      draftLinks: new Map(),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
    });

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
    const decidedSub = makeSubmission({
      id: "sub-decided",
      contributor: { address: JEROEN, name: "Jeroen" },
      status: "ACCEPTED",
    });
    const closedSub = makeSubmission({
      id: "sub-closed",
      contributor: { address: JEROEN, name: "Jeroen" },
      status: "PAYMENTCLOSED",
    });
    const workspace = makeWorkspace({
      phase: "active",
      roles: ["reviewer", "payments"],
      decided: [decidedSub],
      closedPayments: [closedSub],
    });
    const vm = deriveRoleViewModel(workspace);
    const collections = buildWorkspaceCollections({
      workspace,
      viewModel: vm,
      drafts: [],
      locations: {},
      draftLinks: new Map(),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
    });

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
    const collectionsFor = (roles: Role[]) => {
      const workspace = makeWorkspace({
        phase: "active",
        roles,
        paid: [paidSub],
      });
      return buildWorkspaceCollections({
        workspace,
        viewModel: deriveRoleViewModel(workspace),
        drafts: [],
        locations: {},
        draftLinks: new Map(),
        address: ALICE,
        displayName: "Alice",
        sourceLabel: "This device",
      });
    };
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

  it("excludes finally rejected and returned submissions from Drafts so sidebar count, Drafts page, and SummaryCards all agree (issues 4 & 7)", () => {
    const privateDraft = createInvoiceDocument({
      global: {
        invoiceNo: "INV-DRAFT-1",
        currency: "USD",
        totalPriceTaxIncl: 500,
      },
    });
    const finalRejected = makeSubmission({
      id: "sub-final-rej",
      invoiceNo: "ALI-2026-007",
      status: "REJECTED",
      rejection: { reason: "Duplicate", final: true },
    });
    const returnedOpen = makeSubmission({
      id: "sub-ret-open",
      invoiceNo: "ALI-2026-008",
      status: "REJECTED",
      rejection: { reason: "Fix dates", final: false },
      replacedBy: null,
    });
    const returnedReplaced = makeSubmission({
      id: "sub-ret-replaced",
      invoiceNo: "ALI-2026-002",
      status: "REJECTED",
      rejection: { reason: "Fix total", final: false },
      replacedBy: "sub-corr-2",
    });

    const workspace = makeWorkspace({
      phase: "active",
      roles: ["contributor"],
      mine: [finalRejected, returnedOpen, returnedReplaced],
    });
    const vm = deriveRoleViewModel(workspace);
    const collections = buildWorkspaceCollections({
      workspace,
      viewModel: vm,
      drafts: [privateDraft],
      locations: { [privateDraft.header.id]: "device" },
      draftLinks: new Map(),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
    });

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
  it("strips private notes and unselected attachments and produces opaque SHA-256 keys per draftId:revision (L3)", async () => {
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

describe("computeSubmissionKey for corrections (ticket 21b)", () => {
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
    const collections = buildWorkspaceCollections({
      workspace,
      viewModel: deriveRoleViewModel(workspace),
      drafts: [submitted, fresh],
      locations: {},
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
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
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

describe("a submitted private draft is shown once, as its submission (C5, D3, ticket 21)", () => {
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
    return buildWorkspaceCollections({
      workspace,
      viewModel: deriveRoleViewModel(workspace),
      drafts: [sent, returned, fresh],
      locations: {},
      draftLinks: new Map([
        [sent.header.id, link(sent.header.id, "sub-sent")],
        [returned.header.id, link(returned.header.id, "sub-ret")],
      ]),
      address: ALICE,
      displayName: "Alice",
      sourceLabel: "This device",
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

describe("returned draft helpers (ADR 0007 §2, ticket 21)", () => {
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
