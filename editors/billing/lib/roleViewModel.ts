import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type {
  Role,
  SubmissionAction,
  SubmissionSummary,
  Workspace,
} from "../../../billing/protocol.js";
import type { NavSection } from "../components/BillingShell.js";
import type { DraftLocation } from "../private/index.js";
import type {
  BillingEntry,
  BillingPage,
  DraftBillingEntry,
  DraftSubmissionLink,
  SubmissionBillingEntry,
} from "../types.js";
import {
  isOutstandingStage,
  isPaymentStage,
  shortAddress,
} from "../vocabulary.js";

export type WorkspaceScreenMode =
  | "bootstrap"
  | "setup"
  | "unconfigured"
  | "pending-setup"
  | "no-access"
  | "active";

export interface RoleViewModel {
  mode: WorkspaceScreenMode;
  roles: readonly Role[];
  isAdmin: boolean;
  isContributor: boolean;
  isReviewer: boolean;
  isPayments: boolean;
  isMember: boolean;
  hasFinanceAccess: boolean;
  /** True only when the user holds at least one invoice-reading role (contributor, reviewer, or payments). Admin alone is false. */
  canViewInvoices: boolean;
  /** True when the user can create private drafts (contributors, or private-only fallback when not admin-only). */
  canCreateDraft: boolean;
  /** True when the user can submit private drafts to the active organization workspace. */
  canSubmitToOrg: boolean;
  /** True when search, Ctrl/⌘+K, sync status, and Ask the agent must be hidden (bootstrap, setup, unconfigured, admin-only). */
  shellLocked: boolean;
  navSections: NavSection[];
  defaultPage: BillingPage;
  allowedPages: BillingPage[];
}

export interface SubmissionActionPermissions {
  /** Authorized commands the caller may execute right now (server `can` intersected with client defense-in-depth). */
  actions: SubmissionAction[];
  /** True when the caller holds reviewer/payments roles on their own submission (self-approval / self-payment blocked). */
  selfActionBlocked: boolean;
}

/**
 * Pure role & navigation view model derived from the server `Workspace`.
 * Enforces:
 * - Admin role alone grants NO invoice navigation or invoice access.
 * - Contributors see My invoices, Drafts, Outstanding, Receipts.
 * - Reviewers see Review; Payment operators see Payments.
 * - Combined roles get both sections clearly separated.
 */
export function deriveRoleViewModel(workspace: Workspace): RoleViewModel {
  const roles = workspace.me.roles;
  const isAdmin = roles.includes("admin");
  const isContributor = roles.includes("contributor");
  const isReviewer = roles.includes("reviewer");
  const isPayments = roles.includes("payments");
  const isMember = roles.length > 0;
  const hasFinanceAccess = isReviewer || isPayments;
  const canViewInvoices = isContributor || hasFinanceAccess;

  let mode: WorkspaceScreenMode;
  if (workspace.phase === "unconfigured") {
    mode = workspace.me.canBootstrap ? "bootstrap" : "unconfigured";
  } else if (workspace.phase === "setup") {
    mode = isAdmin ? "setup" : "pending-setup";
  } else {
    mode = isMember ? "active" : "no-access";
  }

  const navSections: NavSection[] = [];
  if (mode === "active") {
    if (isContributor) {
      navSections.push({
        title: hasFinanceAccess ? "My workspace" : undefined,
        items: ["My invoices", "Drafts", "Outstanding", "Receipts"],
      });
    }
    if (hasFinanceAccess) {
      const financeItems: BillingPage[] = [];
      if (isReviewer) financeItems.push("Review");
      if (isPayments) financeItems.push("Payments");
      navSections.push({
        title: isContributor ? "Finance" : undefined,
        items: financeItems,
      });
    }
  } else if (mode === "no-access" || mode === "pending-setup") {
    // Even without org access, users retain access to their own private drafts & storage settings
    navSections.push({
      title: "Private workspace",
      items: ["Drafts"],
    });
  }

  const navPages = navSections.flatMap((s) => s.items);
  const allowedPages: BillingPage[] = [...navPages, "Settings"];

  let defaultPage: BillingPage = "Settings";
  if (mode === "active") {
    if (isContributor) defaultPage = "My invoices";
    else if (isReviewer) defaultPage = "Review";
    else if (isPayments) defaultPage = "Payments";
    else defaultPage = "Settings";
  } else if (mode === "no-access" || mode === "pending-setup") {
    defaultPage = "Drafts";
  }

  const canCreateDraft =
    (mode === "active" && isContributor) ||
    mode === "no-access" ||
    mode === "pending-setup";

  const canSubmitToOrg = mode === "active" && isContributor;
  const shellLocked =
    mode === "bootstrap" ||
    mode === "setup" ||
    mode === "unconfigured" ||
    (mode === "active" && !canViewInvoices);

  return {
    mode,
    roles,
    isAdmin,
    isContributor,
    isReviewer,
    isPayments,
    isMember,
    hasFinanceAccess,
    canViewInvoices,
    canCreateDraft,
    canSubmitToOrg,
    shellLocked,
    navSections,
    defaultPage,
    allowedPages,
  };
}

/**
 * Compute authorized actions for a submission, enforcing defense-in-depth
 * on top of the server's `submission.can` prediction:
 * - Nobody can accept, reject, schedule, record payment, or report payment issue on their own submission.
 * - Admin alone gets zero submission actions.
 * - Only the owner with `contributor` role can confirm receipt.
 */
export function getSubmissionActions(
  submission: Pick<SubmissionSummary, "contributor" | "status" | "can">,
  meAddress: string,
  meRoles: readonly Role[],
): SubmissionActionPermissions {
  const isOwner =
    submission.contributor.address.toLowerCase() === meAddress.toLowerCase();
  const isContributor = meRoles.includes("contributor");
  const isReviewer = meRoles.includes("reviewer");
  const isPayments = meRoles.includes("payments");

  const financeActions: readonly SubmissionAction[] = [
    "accept",
    "reject",
    "schedulePayment",
    "recordPayment",
    "reportPaymentIssue",
  ];

  const selfActionBlocked =
    isOwner &&
    ((isReviewer && submission.status === "ISSUED") ||
      (isPayments && isPaymentStage(submission.status)));

  const actions = submission.can.filter((action) => {
    if (financeActions.includes(action)) {
      if (isOwner) return false;
      if (action === "accept" || action === "reject") {
        return isReviewer && submission.status === "ISSUED";
      }
      if (action === "schedulePayment") {
        return isPayments && submission.status === "ACCEPTED";
      }
      if (action === "recordPayment") {
        return isPayments && submission.status === "PAYMENTSCHEDULED";
      }
      if (action === "reportPaymentIssue") {
        return (
          isPayments &&
          (submission.status === "PAYMENTSCHEDULED" ||
            submission.status === "PAYMENTSENT")
        );
      }
    }
    if (action === "confirmReceipt") {
      return isOwner && isContributor && submission.status === "PAYMENTSENT";
    }
    return false;
  });

  return { actions, selfActionBlocked };
}

/**
 * Convert a private InvoiceDocument into a DraftBillingEntry.
 */
export function draftToBillingEntry(params: {
  doc: InvoiceDocument;
  address: string;
  displayName: string;
  sourceLabel: string;
  linkedSubmissionId: string | null;
}): DraftBillingEntry {
  const g = params.doc.state.global;
  const firstDesc =
    g.lineItems[0]?.description.trim() ||
    params.doc.header.name.trim() ||
    "Private draft";
  const invoiceNo = g.invoiceNo.trim() || "Untitled draft";
  const orgName = g.payer.name?.trim() || "Unassigned recipient";
  const dateIso =
    g.dateIssued ||
    params.doc.header.lastModifiedAtUtcIso ||
    params.doc.header.createdAtUtcIso;

  return {
    key: `draft:${params.doc.header.id}`,
    kind: "draft",
    id: params.doc.header.id,
    invoiceNo,
    contributorName: params.displayName || shortAddress(params.address),
    contributorAddress: params.address.toLowerCase(),
    organizationName: orgName,
    description: firstDesc,
    amount: Number.isFinite(g.totalPriceTaxIncl) ? g.totalPriceTaxIncl : 0,
    currency: (g.currency || "USD").trim().toUpperCase(),
    dateIso,
    status: "DRAFT",
    locationLabel: params.sourceLabel,
    isPrivate: true,
    rejection: null,
    scope: "contributor",
    draftDoc: params.doc,
    linkedSubmissionId: params.linkedSubmissionId,
  };
}

/**
 * Convert an organization SubmissionSummary into a SubmissionBillingEntry.
 */
export function submissionToBillingEntry(params: {
  submission: SubmissionSummary;
  organizationName: string;
  scope: "contributor" | "review" | "payments";
}): SubmissionBillingEntry {
  const s = params.submission;
  return {
    key: `sub:${params.scope}:${s.id}`,
    kind: "submission",
    id: s.id,
    invoiceNo: s.invoiceNo || s.id,
    contributorName: s.contributor.name || shortAddress(s.contributor.address),
    contributorAddress: s.contributor.address.toLowerCase(),
    organizationName: params.organizationName,
    description: s.issuerName
      ? `From ${s.issuerName}`
      : params.organizationName,
    amount: Number.isFinite(s.total) ? s.total : 0,
    currency: (s.currency || "USD").trim().toUpperCase(),
    dateIso: s.submittedAt || s.updatedAt,
    status: s.status,
    locationLabel: params.organizationName,
    isPrivate: false,
    rejection: s.rejection,
    scope: params.scope,
    submission: s,
    can: s.can,
  };
}

export interface WorkspaceCollections {
  contributorEntries: BillingEntry[];
  reviewEntries: SubmissionBillingEntry[];
  paymentEntries: SubmissionBillingEntry[];
  /** Deduplicated union of all entries visible to the user (for search and local agent). */
  allVisibleEntries: BillingEntry[];
  counts: Partial<Record<BillingPage, number>>;
}

/**
 * Format a single draft's true storage location from `privateWs.locations`.
 */
export function formatDraftLocation(
  location: DraftLocation | undefined,
  sourceLabel: string,
): string {
  if (location === "device") return "This device";
  if (location === "personal") {
    return sourceLabel.startsWith("Personal Switchboard")
      ? sourceLabel
      : "Personal Switchboard";
  }
  return sourceLabel;
}

/**
 * Build all register collections and sidebar counts strictly respecting the user's roles.
 * Admin-only users get zero invoice entries.
 */
export function buildWorkspaceCollections(params: {
  workspace: Workspace | null;
  viewModel: RoleViewModel | null;
  drafts: readonly InvoiceDocument[];
  locations: Readonly<Record<string, DraftLocation>>;
  draftLinks: ReadonlyMap<string, DraftSubmissionLink>;
  address: string;
  displayName: string;
  sourceLabel: string;
}): WorkspaceCollections {
  const {
    workspace,
    viewModel,
    drafts,
    locations,
    draftLinks,
    address,
    displayName,
    sourceLabel,
  } = params;

  const orgName = workspace?.organization?.name || "Organization";

  // Admin-only in active mode sees NO invoices at all
  if (viewModel && viewModel.mode === "active" && !viewModel.canViewInvoices) {
    return {
      contributorEntries: [],
      reviewEntries: [],
      paymentEntries: [],
      allVisibleEntries: [],
      counts: {},
    };
  }

  const includePrivateDrafts =
    !viewModel ||
    viewModel.isContributor ||
    viewModel.mode === "no-access" ||
    viewModel.mode === "pending-setup";

  const draftEntries: DraftBillingEntry[] = includePrivateDrafts
    ? drafts.map((doc) =>
        draftToBillingEntry({
          doc,
          address,
          displayName: workspace?.me.name || displayName,
          sourceLabel: formatDraftLocation(
            locations[doc.header.id],
            sourceLabel,
          ),
          linkedSubmissionId:
            draftLinks.get(doc.header.id)?.submissionId ?? null,
        }),
      )
    : [];

  const mineEntries: SubmissionBillingEntry[] =
    workspace && viewModel?.isContributor
      ? workspace.mine.map((s) =>
          submissionToBillingEntry({
            submission: s,
            organizationName: orgName,
            scope: "contributor",
          }),
        )
      : [];

  const contributorEntries: BillingEntry[] = [...draftEntries, ...mineEntries];

  const reviewEntries: SubmissionBillingEntry[] =
    workspace && viewModel?.isReviewer
      ? workspace.review.map((s) =>
          submissionToBillingEntry({
            submission: s,
            organizationName: orgName,
            scope: "review",
          }),
        )
      : [];

  const paymentEntries: SubmissionBillingEntry[] =
    workspace && viewModel?.isPayments
      ? workspace.payments.map((s) =>
          submissionToBillingEntry({
            submission: s,
            organizationName: orgName,
            scope: "payments",
          }),
        )
      : [];

  // Deduplicate by submission id for global search & agent while keeping all drafts
  const seenSubmissionIds = new Set<string>();
  const allVisibleEntries: BillingEntry[] = [...draftEntries];
  for (const entry of [...mineEntries, ...reviewEntries, ...paymentEntries]) {
    if (!seenSubmissionIds.has(entry.id)) {
      seenSubmissionIds.add(entry.id);
      allVisibleEntries.push(entry);
    }
  }

  const counts: Partial<Record<BillingPage, number>> = {};
  if (includePrivateDrafts) {
    counts.Drafts = contributorEntries.filter(
      (e) => e.status === "DRAFT" || e.status === "REJECTED",
    ).length;
  }
  if (viewModel?.mode === "active" && viewModel.isContributor) {
    counts.Outstanding = contributorEntries.filter((e) =>
      isOutstandingStage(e.status),
    ).length;
    counts.Receipts = contributorEntries.filter(
      (e) => e.status === "PAYMENTRECEIVED",
    ).length;
  }
  if (viewModel?.mode === "active" && viewModel.isReviewer) {
    counts.Review = reviewEntries.filter((e) => e.status === "ISSUED").length;
  }
  if (viewModel?.mode === "active" && viewModel.isPayments) {
    counts.Payments = paymentEntries.filter((e) =>
      isPaymentStage(e.status),
    ).length;
  }

  return {
    contributorEntries,
    reviewEntries,
    paymentEntries,
    allVisibleEntries,
    counts,
  };
}

/**
 * Return the entries belonging to a specific Billing page.
 */
export function getEntriesForPage(
  page: BillingPage,
  collections: WorkspaceCollections,
): BillingEntry[] {
  switch (page) {
    case "My invoices":
      return collections.contributorEntries;
    case "Drafts":
      return collections.contributorEntries.filter(
        (e) => e.status === "DRAFT" || e.status === "REJECTED",
      );
    case "Outstanding":
      return collections.contributorEntries.filter((e) =>
        isOutstandingStage(e.status),
      );
    case "Receipts":
      return collections.contributorEntries.filter(
        (e) => e.status === "PAYMENTRECEIVED",
      );
    case "Review":
      return collections.reviewEntries;
    case "Payments":
      return collections.paymentEntries;
    case "Settings":
      return [];
    default: {
      const _exhaustive: never = page;
      return _exhaustive;
    }
  }
}
