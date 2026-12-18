import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type {
  PaymentProblemAction,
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
  isFinalRejection,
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
  | "former"
  | "active";

export interface RoleViewModel {
  mode: WorkspaceScreenMode;
  privateOnly: boolean;
  roles: readonly Role[];
  isAdmin: boolean;
  isContributor: boolean;
  isReviewer: boolean;
  isPayments: boolean;
  isMember: boolean;
  isFormerMember: boolean;
  hasFinanceAccess: boolean;
  /** True only when the user holds at least one invoice-reading role (contributor, reviewer, payments) or is a former member with own submissions. Admin alone is false. */
  canViewInvoices: boolean;
  /** True when the user can create private drafts (contributors, or private-only fallback when not admin-only or former member). */
  canCreateDraft: boolean;
  /** True when the user can submit private drafts to the active organization workspace. */
  canSubmitToOrg: boolean;
  /** True when search, Ctrl/⌘+K, sync status, and Ask the agent must be hidden (bootstrap, setup, admin-only). */
  shellLocked: boolean;
  navSections: NavSection[];
  defaultPage: BillingPage;
  allowedPages: BillingPage[];
}

export interface SubmissionActionPermissions {
  /** Authorized standard commands the caller may execute right now (server `can` intersected with client defense-in-depth). */
  actions: SubmissionAction[];
  /** Authorized payment-problem commands the caller may execute right now (server `problemActions` intersected with client defense-in-depth). */
  problemActions: PaymentProblemAction[];
  /** True when the caller holds reviewer/payments roles on their own submission (self-approval / self-payment blocked). */
  selfActionBlocked: boolean;
}

/**
 * Pure role & navigation view model derived from the server `Workspace`.
 * Enforces:
 * - Admin role alone grants NO invoice navigation or invoice access.
 * - Former members get a narrow view of their own submitted invoices only (ADR 0008).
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
  const isFormerMember = !isMember && Boolean(workspace.me.former);
  const hasFinanceAccess = isReviewer || isPayments;
  const hasOwnSubmissions = workspace.mine.some(
    (s) =>
      s.contributor.address.toLowerCase() ===
      workspace.me.address.toLowerCase(),
  );
  const canViewInvoices =
    isContributor ||
    hasFinanceAccess ||
    isFormerMember ||
    (isAdmin && hasOwnSubmissions);

  let mode: WorkspaceScreenMode;
  if (workspace.phase === "unconfigured") {
    mode = workspace.me.canBootstrap ? "bootstrap" : "unconfigured";
  } else if (isFormerMember) {
    mode = "former";
  } else if (workspace.phase === "setup") {
    mode = isAdmin ? "setup" : "pending-setup";
  } else {
    mode = isMember ? "active" : "no-access";
  }

  const privateOnly =
    mode === "no-access" || mode === "pending-setup" || mode === "unconfigured";
  const navSections: NavSection[] = [];
  if (mode === "former") {
    navSections.push({
      title: "Former member",
      items: ["My invoices"],
    });
  } else if (mode === "active") {
    if (isContributor) {
      navSections.push({
        title: hasFinanceAccess ? "My workspace" : undefined,
        items: ["My invoices", "Drafts", "Outstanding", "Receipts"],
      });
    } else if (hasOwnSubmissions) {
      navSections.push({
        title: "My workspace",
        items: ["My invoices"],
      });
    }
    if (hasFinanceAccess) {
      const financeItems: BillingPage[] = [];
      if (isReviewer) financeItems.push("Review");
      if (isPayments) financeItems.push("Payments");
      navSections.push({
        title: isContributor || hasOwnSubmissions ? "Finance" : undefined,
        items: financeItems,
      });
    }
  } else if (mode === "bootstrap" || mode === "setup") {
    // The setup flow is a page of its own, so Settings never hides it.
    navSections.push({ items: ["Set up"] });
  } else if (privateOnly) {
    // Even without org access, users retain access to their own private drafts & storage settings
    navSections.push({
      title: "Private workspace",
      items: ["Drafts"],
    });
  }

  const navPages = navSections.flatMap((s) => s.items);
  const allowedPages: BillingPage[] = [...navPages, "Settings"];

  let defaultPage: BillingPage = "Settings";
  if (mode === "former") {
    defaultPage = "My invoices";
  } else if (mode === "active") {
    if (isContributor) defaultPage = "My invoices";
    else if (isReviewer) defaultPage = "Review";
    else if (isPayments) defaultPage = "Payments";
    else defaultPage = "Settings";
  } else if (privateOnly) {
    defaultPage = "Drafts";
  } else if (mode === "bootstrap" || mode === "setup") {
    defaultPage = "Set up";
  }

  const canCreateDraft = (mode === "active" && isContributor) || privateOnly;

  const canSubmitToOrg = mode === "active" && isContributor;
  const shellLocked =
    mode === "bootstrap" ||
    mode === "setup" ||
    (mode === "active" && !canViewInvoices);

  return {
    mode,
    privateOnly,
    roles,
    isAdmin,
    isContributor,
    isReviewer,
    isPayments,
    isMember,
    isFormerMember,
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

/** The finance commands the server offers an owner only under ADR 0027. */
const OWN_PAYMENT_ACTIONS: readonly SubmissionAction[] = [
  "schedulePayment",
  "recordPayment",
  "reportPaymentIssue",
];

/**
 * Compute authorized actions for a submission, enforcing defense-in-depth
 * on top of the server's `submission.can` and `submission.problemActions` predictions:
 * - Nobody can accept or reject their own submission, except an administrator who is a reviewer
 *   once the organization turned "Only another reviewer can review your invoice" off (ADR 0026).
 * - Nobody can schedule, record payment, report finance issue, pay again, or close payment on their
 *   own submission, except an administrator who is a payment operator once the organization turned
 *   "Only another payment operator can pay your invoice" off (ADR 0027).
 *   In both cases the server says so by offering the actions; nothing here reads the policies.
 * - Admin alone gets zero submission actions.
 * - The invoice owner (including former members and members who lost the contributor role, ADR 0008)
 *   can confirm receipt and report a payment problem once a payment is sent.
 */
export function getSubmissionActions(
  submission: Pick<
    SubmissionSummary,
    "contributor" | "status" | "can" | "problemActions"
  >,
  meAddress: string,
  meRoles: readonly Role[],
): SubmissionActionPermissions {
  const isOwner =
    submission.contributor.address.toLowerCase() === meAddress.toLowerCase();
  const isReviewer = meRoles.includes("reviewer");
  const isPayments = meRoles.includes("payments");
  const isAdmin = meRoles.includes("admin");
  // ADR 0026: the server offers an administrator their own review only when
  // the organization allows it.
  const mayReviewOwn =
    isOwner &&
    isReviewer &&
    isAdmin &&
    submission.status === "ISSUED" &&
    submission.can.includes("accept");
  // ADR 0027: likewise their own payment. On the owner's invoice the server
  // offers these only to an administrator it lets pay it.
  const mayPayOwn =
    isOwner &&
    isPayments &&
    isAdmin &&
    (submission.can.some((action) => OWN_PAYMENT_ACTIONS.includes(action)) ||
      (submission.problemActions ?? []).some(
        (action) => action === "payAgain" || action === "closePayment",
      ));

  const financeActions: readonly SubmissionAction[] = [
    "accept",
    "reject",
    "schedulePayment",
    "recordPayment",
    "reportPaymentIssue",
  ];

  const selfActionBlocked =
    isOwner &&
    ((isReviewer && submission.status === "ISSUED" && !mayReviewOwn) ||
      (isPayments &&
        !mayPayOwn &&
        (isPaymentStage(submission.status) ||
          submission.status === "PAYMENTCLOSED")));

  const actions = submission.can.filter((action) => {
    if (financeActions.includes(action)) {
      const ownAllowed =
        action === "accept" || action === "reject" ? mayReviewOwn : mayPayOwn;
      if (isOwner && !ownAllowed) return false;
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
      return isOwner && submission.status === "PAYMENTSENT";
    }
    return false;
  });

  const problemActions = (submission.problemActions ?? []).filter((action) => {
    if (action === "reportPaymentIssue") {
      return isOwner && submission.status === "PAYMENTSENT";
    }
    if ((isOwner && !mayPayOwn) || !isPayments) return false;
    if (action === "payAgain") {
      return (
        submission.status === "PAYMENTISSUE" ||
        submission.status === "PAYMENTCLOSED"
      );
    }
    return (
      submission.status === "ACCEPTED" ||
      submission.status === "PAYMENTSCHEDULED" ||
      submission.status === "PAYMENTISSUE"
    );
  });

  return { actions, problemActions, selfActionBlocked };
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
  /** Where the draft is kept, when known. */
  location?: DraftLocation;
  /** The contributor's own submissions, to resolve the link (`workspace.mine`). */
  mine?: readonly SubmissionSummary[];
}): DraftBillingEntry {
  const linkedSubmission = params.linkedSubmissionId
    ? (params.mine?.find((s) => s.id === params.linkedSubmissionId) ?? null)
    : null;
  const needsWork =
    params.linkedSubmissionId === null ||
    linkedSubmission === null ||
    (linkedSubmission.status === "REJECTED" &&
      !isFinalRejection(linkedSubmission));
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
    ...(params.location ? { location: params.location } : {}),
    draftDoc: params.doc,
    linkedSubmissionId: params.linkedSubmissionId,
    linkedSubmission,
    needsWork,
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
  decidedEntries: SubmissionBillingEntry[];
  paymentEntries: SubmissionBillingEntry[];
  closedPaymentEntries: SubmissionBillingEntry[];
  /** What this payment operator paid (ADR 0017). */
  paidEntries: SubmissionBillingEntry[];
  /** Deduplicated union of all entries visible to the user (for search and local agent). */
  allVisibleEntries: BillingEntry[];
  counts: Partial<Record<BillingPage, number>>;
}

/** Every private draft, including those already submitted. */
export function isPrivateDraftEntry(
  entry: BillingEntry,
): entry is DraftBillingEntry {
  return entry.kind === "draft" && entry.status === "DRAFT";
}

/**
 * Single rule deciding whether an entry counts as a draft still "to submit".
 * Used identically by the sidebar badge, the Drafts page count and heading,
 * and the My invoices Drafts summary card so all three always agree.
 *
 * A private draft counts only while it needs work: never submitted, or its
 * submission was returned for correction, or the submission is unknown. Once
 * submitted (live or rejected for good) the draft keeps its history in the
 * Drafts "Submitted" group but its invoice is counted under its stage
 * (CONTEXT.md).
 */
export function isDraftEntry(entry: BillingEntry): boolean {
  return isPrivateDraftEntry(entry) && entry.needsWork;
}

/**
 * A private draft whose published submission is known is shown once, as that
 * submission (design-system/README.md "a linked draft and submission as a
 * single visible row"). Its private copy stays in the Drafts page.
 */
export function isShownAsSubmission(entry: BillingEntry): boolean {
  return entry.kind === "draft" && entry.linkedSubmission !== null;
}

/**
 * The returned submission a private draft corrects (ADR 0007 §2): the
 * draft's linked submission while it is returned for correction (not
 * rejected for good, not yet replaced). Null otherwise.
 */
export function findReturnedSubmission(
  linkedSubmissionId: string | null | undefined,
  rejectedSubmissions: readonly SubmissionSummary[],
): SubmissionSummary | null {
  if (!linkedSubmissionId) return null;
  const linked = rejectedSubmissions.find((s) => s.id === linkedSubmissionId);
  if (
    !linked ||
    linked.status !== "REJECTED" ||
    linked.rejection === null ||
    isFinalRejection(linked) ||
    linked.replacedBy
  ) {
    return null;
  }
  return linked;
}

/** Who returned an invoice: their name, else their short address. */
export function formatReturner(
  rejection: SubmissionSummary["rejection"],
): string | null {
  const name = rejection?.byName?.trim();
  if (name) return name;
  return rejection?.by ? shortAddress(rejection.by) : null;
}

/** The private draft on this device that was submitted as `submissionId`. */
export function findDraftForSubmission(
  draftLinks: ReadonlyMap<string, DraftSubmissionLink>,
  submissionId: string,
): string | null {
  for (const [draftId, link] of draftLinks) {
    if (link.submissionId === submissionId) return draftId;
  }
  return null;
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
 * Administrators without other roles see only their own submissions.
 * Former members get strictly their own submitted invoices only (no drafts, no finance queues).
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

  const orgName =
    workspace?.organization?.name ||
    (viewModel?.isFormerMember ? "" : "Organization");
  const normalizedAddress = address.toLowerCase();

  // An admin role alone grants no access.
  if (viewModel && viewModel.mode === "active" && !viewModel.canViewInvoices) {
    return {
      contributorEntries: [],
      reviewEntries: [],
      decidedEntries: [],
      paymentEntries: [],
      closedPaymentEntries: [],
      paidEntries: [],
      allVisibleEntries: [],
      counts: {},
    };
  }

  // Former members get a narrow view of strictly their own submitted invoices only (ADR 0008)
  if (viewModel?.mode === "former") {
    const formerMine: SubmissionBillingEntry[] = (workspace?.mine ?? [])
      .filter((s) => s.contributor.address.toLowerCase() === normalizedAddress)
      .map((s) =>
        submissionToBillingEntry({
          submission: s,
          organizationName: orgName,
          scope: "contributor",
        }),
      );
    return {
      contributorEntries: formerMine,
      reviewEntries: [],
      decidedEntries: [],
      paymentEntries: [],
      closedPaymentEntries: [],
      paidEntries: [],
      allVisibleEntries: formerMine,
      counts: { "My invoices": formerMine.length },
    };
  }

  const includePrivateDrafts = !viewModel || viewModel.canCreateDraft;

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
          location: locations[doc.header.id],
          mine: workspace?.mine,
        }),
      )
    : [];

  const includeMineSubmissions =
    viewModel?.mode === "active" && viewModel.canViewInvoices;

  const mineEntries: SubmissionBillingEntry[] =
    workspace && includeMineSubmissions
      ? workspace.mine
          .filter(
            (s) => s.contributor.address.toLowerCase() === normalizedAddress,
          )
          .map((s) =>
            submissionToBillingEntry({
              submission: s,
              organizationName: orgName,
              scope: "contributor",
            }),
          )
      : [];

  const contributorEntries: BillingEntry[] = [...draftEntries, ...mineEntries];

  const reviewEntries: SubmissionBillingEntry[] =
    workspace && viewModel?.mode === "active" && viewModel.isReviewer
      ? workspace.review.map((s) =>
          submissionToBillingEntry({
            submission: s,
            organizationName: orgName,
            scope: "review",
          }),
        )
      : [];

  const decidedEntries: SubmissionBillingEntry[] =
    workspace && viewModel?.mode === "active" && viewModel.isReviewer
      ? (workspace.decided ?? []).map((s) =>
          submissionToBillingEntry({
            submission: s,
            organizationName: orgName,
            scope: "review",
          }),
        )
      : [];

  const paymentEntries: SubmissionBillingEntry[] =
    workspace && viewModel?.mode === "active" && viewModel.isPayments
      ? workspace.payments.map((s) =>
          submissionToBillingEntry({
            submission: s,
            organizationName: orgName,
            scope: "payments",
          }),
        )
      : [];

  const closedPaymentEntries: SubmissionBillingEntry[] =
    workspace && viewModel?.mode === "active" && viewModel.isPayments
      ? (workspace.closedPayments ?? []).map((s) =>
          submissionToBillingEntry({
            submission: s,
            organizationName: orgName,
            scope: "payments",
          }),
        )
      : [];

  const paidEntries: SubmissionBillingEntry[] =
    workspace && viewModel?.mode === "active" && viewModel.isPayments
      ? (workspace.paid ?? []).map((s) =>
          submissionToBillingEntry({
            submission: s,
            organizationName: orgName,
            scope: "payments",
          }),
        )
      : [];

  // Deduplicate by submission id for global search & agent. A submitted draft
  // is found as its submission, never as a second "Draft" row.
  const seenSubmissionIds = new Set<string>();
  const allVisibleEntries: BillingEntry[] = draftEntries.filter(
    (e) => !isShownAsSubmission(e),
  );
  for (const entry of [
    ...mineEntries,
    ...reviewEntries,
    ...decidedEntries,
    ...paymentEntries,
    ...closedPaymentEntries,
    ...paidEntries,
  ]) {
    if (!seenSubmissionIds.has(entry.id)) {
      seenSubmissionIds.add(entry.id);
      allVisibleEntries.push(entry);
    }
  }

  const counts: Partial<Record<BillingPage, number>> = {};
  if (includePrivateDrafts) {
    counts.Drafts = contributorEntries.filter(isDraftEntry).length;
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
    decidedEntries,
    paymentEntries,
    closedPaymentEntries,
    paidEntries,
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
      return collections.contributorEntries.filter(
        (e) => !isShownAsSubmission(e),
      );
    case "Drafts":
      return collections.contributorEntries.filter(isPrivateDraftEntry);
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
    case "Set up":
    case "Settings":
      return [];
    default: {
      const _exhaustive: never = page;
      return _exhaustive;
    }
  }
}
