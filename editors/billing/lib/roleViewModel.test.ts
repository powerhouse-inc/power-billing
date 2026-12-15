import { describe, expect, it } from "vitest";
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { BILLING_PROTOCOL_VERSION } from "../../../billing/protocol.js";
import type {
  Role,
  SubmissionSummary,
  Workspace,
  WorkspacePhase,
} from "../../../billing/protocol.js";
import { buildSubmissionPayload, computeSubmissionKey } from "./draftLinks.js";
import {
  buildWorkspaceCollections,
  deriveRoleViewModel,
  getEntriesForPage,
  getSubmissionActions,
} from "./roleViewModel.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const JEROEN = "0x2222222222222222222222222222222222222222";

function makeWorkspace(overrides: {
  phase?: WorkspacePhase;
  roles?: Role[];
  canBootstrap?: boolean;
  address?: string;
  mine?: SubmissionSummary[];
  review?: SubmissionSummary[];
  payments?: SubmissionSummary[];
}): Workspace {
  const phase = overrides.phase ?? "active";
  const roles = overrides.roles ?? [];
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId: "drive-org-1",
    phase,
    me: {
      address: overrides.address ?? ALICE,
      name: "Test User",
      roles,
      canBootstrap: overrides.canBootstrap ?? false,
    },
    organization:
      phase === "unconfigured"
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
    payments: overrides.payments ?? [],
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
    expect(op.defaultPage).toBe("Settings");
    expect(op.navSections).toEqual([]);

    const guest = deriveRoleViewModel(
      makeWorkspace({ phase: "unconfigured", canBootstrap: false }),
    );
    expect(guest.mode).toBe("unconfigured");
    expect(guest.canViewInvoices).toBe(false);
  });

  it("routes setup phase to setup for admins and pending-setup (with private drafts) for others", () => {
    const adminSetup = deriveRoleViewModel(
      makeWorkspace({ phase: "setup", roles: ["admin"] }),
    );
    expect(adminSetup.mode).toBe("setup");
    expect(adminSetup.defaultPage).toBe("Settings");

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

  it("locks shell search and agent during bootstrap, setup, unconfigured, and admin-only; unlocks when invoices or private drafts are available (D3)", () => {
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
    ).toBe(true);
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
      selfActionBlocked: false,
    });

    // Admin alone gets zero actions even if server list were permissive
    expect(getSubmissionActions(issued, JEROEN, ["admin"])).toEqual({
      actions: [],
      selfActionBlocked: false,
    });
  });

  it("allows confirmReceipt only for the contributor owner when PAYMENTSENT", () => {
    const sent = makeSubmission({
      contributor: { address: ALICE, name: "Alice" },
      status: "PAYMENTSENT",
      can: ["confirmReceipt", "reportPaymentIssue"],
    });

    expect(getSubmissionActions(sent, ALICE, ["contributor"])).toEqual({
      actions: ["confirmReceipt"],
      selfActionBlocked: false,
    });

    expect(getSubmissionActions(sent, JEROEN, ["payments"])).toEqual({
      actions: ["reportPaymentIssue"],
      selfActionBlocked: false,
    });
  });
});

describe("buildWorkspaceCollections", () => {
  it("hides all invoices and drafts for admin-only active accounts", () => {
    const draft = createInvoiceDocument({
      global: { invoiceNo: "INV-LOCAL-1", currency: "USD" },
    });
    const workspace = makeWorkspace({
      phase: "active",
      roles: ["admin"],
      mine: [makeSubmission({ id: "sub-mine" })],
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

    expect(collections.contributorEntries).toEqual([]);
    expect(collections.reviewEntries).toEqual([]);
    expect(collections.paymentEntries).toEqual([]);
    expect(collections.allVisibleEntries).toEqual([]);
    expect(collections.counts).toEqual({});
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
