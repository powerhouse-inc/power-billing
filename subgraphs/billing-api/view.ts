/**
 * What each caller may see. Every response is built here from the Billing
 * Workspace registry (lists) plus the published invoice document (detail),
 * filtered by the caller's server-side roles; nothing else leaves the API.
 */
import {
  BILLING_PROTOCOL_VERSION,
  type ClosureReason,
  type Evidence,
  type HistoryAction,
  type HistoryEntry,
  type HistoryKind,
  type Member,
  type OrganizationBillingDetails,
  type PaymentProblemAction,
  type PolicyRequest,
  type Role,
  type SubmissionAction,
  type SubmissionChanges,
  type SubmissionDetail,
  type SubmissionStatus,
  type SubmissionSummary,
  type Workspace,
  type WorkspaceAbility,
} from "../../billing/protocol.js";
import {
  POLICY_NAMES,
  policyOn,
} from "../../document-models/billing-workspace/v1/modules/rules.js";
import type { WorkspaceState } from "./documents.js";
import type { InvoiceState } from "./invoice.js";

export type SubmissionRecord = WorkspaceState["submissions"][number];
type TransitionAction = NonNullable<SubmissionRecord["pending"]>["action"];

export const PAYMENT_QUEUE: readonly SubmissionStatus[] = [
  "ACCEPTED",
  "PAYMENTSCHEDULED",
  "PAYMENTSENT",
  "PAYMENTISSUE",
];

/**
 * `member` is null for a non-member, including a former member (ADR 0008),
 * who then sees only their own submissions. `separateApproverAndPayer` is the
 * workspace policy (ADR 0002), used only to predict actions.
 * `ownInvoiceNeedsAnotherReviewer` (ADR 0026) and `ownInvoiceNeedsAnotherPayer`
 * (ADR 0027) are on unless they are false.
 */
export type Viewer = {
  address: string;
  member: Member | null;
  now: Date;
  separateApproverAndPayer?: boolean;
  ownInvoiceNeedsAnotherReviewer?: boolean;
  ownInvoiceNeedsAnotherPayer?: boolean;
};

export const has = (viewer: Viewer, role: Role) =>
  viewer.member?.roles.includes(role) ?? false;

/**
 * May this viewer take `by`'s decisions on their own invoice? An
 * administrator who holds the role, while the organization turned off "Only
 * another reviewer can review your invoice" (ADR 0026) or "Only another
 * payment operator can pay your invoice" (ADR 0027). The workspace's
 * BEGIN_TRANSITION stays the arbiter.
 */
export function mayActOnOwn(viewer: Viewer, by: Role | "owner"): boolean {
  const allowed =
    by === "reviewer"
      ? viewer.ownInvoiceNeedsAnotherReviewer === false
      : by === "payments" && viewer.ownInvoiceNeedsAnotherPayer === false;
  return allowed && has(viewer, "admin") && has(viewer, by as Role);
}

const own = (viewer: Viewer, s: SubmissionRecord) =>
  s.contributor.toLowerCase() === viewer.address;

const published = (s: SubmissionRecord) => s.phase === "PUBLISHED";

export type RecordIndex = ReadonlyMap<string, SubmissionRecord>;

/** By a key, the first of each as `find` would give it. */
function firstBy<T, V>(
  rows: readonly T[],
  key: (row: T) => string,
  value: (row: T) => V,
): Map<string, V> {
  const out = new Map<string, V>();
  for (const row of rows) if (!out.has(key(row))) out.set(key(row), value(row));
  return out;
}

/** The records by id, so that following a chain searches no list. */
export const indexRecords = (
  records: readonly SubmissionRecord[],
): RecordIndex =>
  firstBy(
    records,
    (r) => r.id,
    (r) => r,
  );

export const indexMemberNames = (
  members: readonly Member[],
): ReadonlyMap<string, string> =>
  firstBy(
    members,
    (m) => m.address.toLowerCase(),
    (m) => m.name,
  );

const findRecord = (
  records: readonly SubmissionRecord[],
  id: string | null | undefined,
  byId?: RecordIndex,
) =>
  id == null
    ? null
    : byId
      ? (byId.get(id) ?? null)
      : (records.find((r) => r.id === id) ?? null);

/**
 * Who may act on a submission, and so who finds it with a command: the owner
 * (whatever their roles now, ADR 0008), reviewers while it is ISSUED, payment
 * operators in the payment queue or closed (ADR 0004). Anyone else gets the
 * same NOT_FOUND as for an id that does not exist.
 */
export function canAct(viewer: Viewer, s: SubmissionRecord): boolean {
  if (!published(s)) return false;
  if (own(viewer, s)) return true;
  if (has(viewer, "reviewer") && s.status === "ISSUED") return true;
  return (
    has(viewer, "payments") &&
    (PAYMENT_QUEUE.includes(s.status) || s.status === "PAYMENTCLOSED")
  );
}

/** An APPLIED ACCEPT or REJECT by this address (ADR 0006). */
export const decidedBy = (s: SubmissionRecord, address: string) =>
  s.events.some(
    (event) =>
      (event.action === "ACCEPTED" || event.action === "REJECTED") &&
      event.actor.toLowerCase() === address,
  );

/**
 * An APPLIED SCHEDULE or RECORD by this address: they paid it (ADR 0017).
 * Reporting an issue, closing or paying again is not paying.
 */
export const paidBy = (s: SubmissionRecord, address: string) =>
  s.events.some(
    (event) =>
      (event.action === "PAYMENT_SCHEDULED" ||
        event.action === "PAYMENT_RECORDED") &&
      event.actor.toLowerCase() === address,
  );

/** When the latest payment was recorded as sent; null before (ADR 0017). */
const paidAtOf = (s: SubmissionRecord) =>
  s.events.findLast((event) => event.action === "PAYMENT_RECORDED")?.at ?? null;

/** The newest published version of the chain `s` belongs to. */
export function chainHead(
  records: readonly SubmissionRecord[],
  s: SubmissionRecord,
  byId?: RecordIndex,
): SubmissionRecord {
  let head = s;
  const seen = new Set<string>([s.id]);
  for (;;) {
    const next = findRecord(records, head.replacedBy, byId);
    if (!next || !published(next) || seen.has(next.id)) return head;
    seen.add(next.id);
    head = next;
  }
}

/**
 * Who may read a submission: everyone who may act on it, plus payment
 * operators (not the owner) on what they paid (ADR 0017), and reviewers (not
 * the owner) on what they decided (ADR 0006) and on every version of a chain
 * whose correction waits for review (ADR 0007).
 */
export function canView(
  viewer: Viewer,
  records: readonly SubmissionRecord[],
  s: SubmissionRecord,
  byId?: RecordIndex,
): boolean {
  if (canAct(viewer, s)) return true;
  if (!published(s) || own(viewer, s)) return false;
  if (has(viewer, "payments") && paidBy(s, viewer.address)) return true;
  if (!has(viewer, "reviewer")) return false;
  if (decidedBy(s, viewer.address)) return true;
  const head = chainHead(records, s, byId);
  return head.status === "ISSUED" && head.round > 1 && !own(viewer, head);
}

/** The version `s` corrects, when this viewer may read it (same check as opening it). */
export function readablePrevious(
  viewer: Viewer,
  records: readonly SubmissionRecord[],
  s: SubmissionRecord,
  byId?: RecordIndex,
): SubmissionRecord | null {
  const previous = findRecord(records, s.replaces, byId);
  return previous && canView(viewer, records, previous, byId) ? previous : null;
}

/**
 * The version that replaced `s`, when it is published and this viewer may
 * read it: the same check as `readablePrevious`, the other way along the
 * chain (07k review H1). A reviewer who returned `s` loses the link once
 * another reviewer decided the correction.
 */
export function readableReplacement(
  viewer: Viewer,
  records: readonly SubmissionRecord[],
  s: SubmissionRecord,
  byId?: RecordIndex,
): SubmissionRecord | null {
  const replacement = findRecord(records, s.replacedBy, byId);
  return replacement && canView(viewer, records, replacement, byId)
    ? replacement
    : null;
}

/** True when the approver-payer separation (ADR 0002) bars this viewer from paying. */
const approvedByViewer = (viewer: Viewer, s: SubmissionRecord) =>
  viewer.separateApproverAndPayer === true &&
  s.events.some(
    (event) =>
      event.action === "ACCEPTED" &&
      event.actor.toLowerCase() === viewer.address,
  );

/** The command that takes each decision (TRANSITION_RULES, both lists). */
const COMMAND_OF: Readonly<
  Record<TransitionAction, SubmissionAction | PaymentProblemAction>
> = {
  ACCEPT: "accept",
  REJECT: "reject",
  SCHEDULE: "schedulePayment",
  RECORD: "recordPayment",
  ISSUE: "reportPaymentIssue",
  PAY_AGAIN: "payAgain",
  CLOSE: "closePayment",
  CONFIRM: "confirmReceipt",
  REPORT_ISSUE: "reportPaymentIssue",
};

/**
 * While a failed decision is unsettled, BEGIN_TRANSITION admits only its
 * actor taking the same decision again (14 M1): everyone else is offered
 * nothing on the record.
 */
function whileFailed<T extends SubmissionAction | PaymentProblemAction>(
  viewer: Viewer,
  s: SubmissionRecord,
  offered: T[],
): T[] {
  const held = s.failed;
  if (!held) return offered;
  if (held.actor.toLowerCase() !== viewer.address) return [];
  return offered.filter((command) => command === COMMAND_OF[held.action]);
}

export function actions(
  viewer: Viewer,
  s: SubmissionRecord,
): SubmissionAction[] {
  const mine = own(viewer, s);
  const out: SubmissionAction[] = [];
  if (!published(s) || s.replacedBy !== null || s.pending !== null) return out;
  if (
    (!mine || mayActOnOwn(viewer, "reviewer")) &&
    has(viewer, "reviewer") &&
    s.status === "ISSUED"
  )
    out.push("accept", "reject");
  if (
    (!mine || mayActOnOwn(viewer, "payments")) &&
    has(viewer, "payments") &&
    !approvedByViewer(viewer, s)
  ) {
    const payAfter = s.payAfter ? Date.parse(s.payAfter) : 0;
    if (s.status === "ACCEPTED" && payAfter <= viewer.now.getTime())
      out.push("schedulePayment");
    if (s.status === "PAYMENTSCHEDULED") out.push("recordPayment");
    // On a sent payment the owner reports it as the owner (problemActions).
    if (
      s.status === "PAYMENTSCHEDULED" ||
      (s.status === "PAYMENTSENT" && !mine)
    )
      out.push("reportPaymentIssue");
  }
  if (mine && s.status === "PAYMENTSENT") out.push("confirmReceipt");
  return whileFailed(viewer, s, out);
}

/** The payment-problem commands (ADR 0004), listed apart from `can`. */
export function problemActions(
  viewer: Viewer,
  s: SubmissionRecord,
): PaymentProblemAction[] {
  const out: PaymentProblemAction[] = [];
  if (!published(s) || s.replacedBy !== null || s.pending !== null) return out;
  if (own(viewer, s)) {
    if (s.status === "PAYMENTSENT") out.push("reportPaymentIssue");
    // ADR 0027: an administrator paying their own invoice also has finance's.
    if (!mayActOnOwn(viewer, "payments")) return whileFailed(viewer, s, out);
  }
  if (!has(viewer, "payments") || approvedByViewer(viewer, s))
    return whileFailed(viewer, s, out);
  if (s.status === "PAYMENTISSUE" || s.status === "PAYMENTCLOSED")
    out.push("payAgain");
  if (
    s.status === "ACCEPTED" ||
    s.status === "PAYMENTSCHEDULED" ||
    s.status === "PAYMENTISSUE"
  )
    out.push("closePayment");
  return whileFailed(viewer, s, out);
}

const nameOf = (
  members: readonly Member[],
  address: string,
  memberNames?: ReadonlyMap<string, string>,
) =>
  memberNames
    ? (memberNames.get(address.toLowerCase()) ?? null)
    : (members.find((m) => m.address.toLowerCase() === address.toLowerCase())
        ?.name ?? null);

const LEGACY_ACTION: Record<HistoryKind, HistoryAction> = {
  SUBMITTED: "SUBMITTED",
  ACCEPTED: "ACCEPTED",
  REJECTED: "REJECTED",
  PAYMENT_SCHEDULED: "PAYMENT_SCHEDULED",
  PAYMENT_RECORDED: "PAYMENT_RECORDED",
  PAYMENT_ISSUE: "PAYMENT_ISSUE",
  RECEIPT_CONFIRMED: "RECEIPT_CONFIRMED",
  PAYMENT_REAPPROVED: "ACCEPTED",
  PAYMENT_CLOSED: "PAYMENT_ISSUE",
};

export function evidenceOf(s: SubmissionRecord): Evidence[] {
  return s.evidence.map((e) =>
    e.lineItemId
      ? { ref: e.ref, kind: e.kind, lineItemId: e.lineItemId, label: e.label }
      : { ref: e.ref, kind: e.kind, label: e.label },
  );
}

const CLOSURE_REASONS: readonly string[] = [
  "UNDERPAID",
  "OVERPAID",
  "CANCELLED",
] satisfies readonly ClosureReason[];

/**
 * Why finance closed the payment, from the PAYMENT_CLOSED event that closed
 * it (its detail is the invoice's closure reason); null unless closed.
 */
function closureReasonOf(s: SubmissionRecord): ClosureReason | null {
  if (s.status !== "PAYMENTCLOSED") return null;
  const detail = s.events.findLast(
    (e) => e.action === "PAYMENT_CLOSED",
  )?.detail;
  return detail && CLOSURE_REASONS.includes(detail)
    ? (detail as ClosureReason)
    : null;
}

export function summary(
  viewer: Viewer,
  ws: WorkspaceState,
  s: SubmissionRecord,
  byId?: RecordIndex,
  memberNames?: ReadonlyMap<string, string>,
): SubmissionSummary {
  // Each end of a correction chain is shown only to that version's readers;
  // to anyone else a version looks like it replaces, or was replaced by,
  // nothing. canView admits only published records.
  const replacement = readableReplacement(viewer, ws.submissions, s, byId);
  const previous = readablePrevious(viewer, ws.submissions, s, byId);
  const returned = previous?.rejection ?? null;
  return {
    id: s.id,
    contributor: {
      address: s.contributor,
      name:
        nameOf(ws.members, s.contributor, memberNames) ??
        `${s.contributorName} (former member)`,
    },
    invoiceNo: s.summary.invoiceNo,
    issuerName: s.summary.issuerName ?? null,
    currency: s.summary.currency,
    total: s.summary.total,
    status: s.status,
    submittedAt: s.submittedAt,
    updatedAt: s.updatedAt,
    payAfter: s.payAfter ?? null,
    rejection: s.rejection
      ? {
          reason: s.rejection.reason,
          final: s.rejection.final,
          // Who returned or rejected it (ADR 0007 §2).
          by: s.rejection.by,
          byName: nameOf(ws.members, s.rejection.by, memberNames),
        }
      : null,
    replaces: previous?.id ?? null,
    // A correction still being published is not shown yet.
    replacedBy: replacement?.id ?? null,
    can: actions(viewer, s),
    problemActions: problemActions(viewer, s),
    round: s.round,
    changeNote: s.changeNote ?? null,
    chainStartedAt: s.chainStartedAt,
    returned: returned
      ? {
          reason: returned.reason,
          byYou: returned.by.toLowerCase() === viewer.address,
        }
      : null,
    closureReason: closureReasonOf(s),
    paidAt: paidAtOf(s),
  };
}

/** What of a summary depends on who looks at it. */
type OwnToViewer =
  | "can"
  | "problemActions"
  | "replaces"
  | "replacedBy"
  | "returned";
export type SharedSummary = Omit<SubmissionSummary, OwnToViewer> &
  Partial<Pick<SubmissionSummary, OwnToViewer>>;

/**
 * What several viewers of one submission have in common. Where their
 * summaries differ, the field is left out: it is somebody's own.
 */
export function sharedSummary(
  viewers: readonly Viewer[],
  ws: WorkspaceState,
  s: SubmissionRecord,
  byId?: RecordIndex,
  memberNames?: ReadonlyMap<string, string>,
): SharedSummary {
  const [first, ...others] = viewers.map((viewer) =>
    summary(viewer, ws, s, byId, memberNames),
  );
  const same = Object.entries(first).filter(([field, value]) =>
    others.every(
      (other) =>
        JSON.stringify(other[field as keyof SubmissionSummary]) ===
        JSON.stringify(value),
    ),
  );
  return Object.fromEntries(same) as SharedSummary;
}

function history(
  members: readonly Member[],
  s: SubmissionRecord,
  memberNames?: ReadonlyMap<string, string>,
): HistoryEntry[] {
  // A submission is rejected at most once (REJECT only leaves ISSUED), so
  // its rejection says whether that event was final.
  return s.events.map((e) => ({
    at: e.at,
    actor: e.actor,
    actorName: nameOf(members, e.actor, memberNames),
    action: LEGACY_ACTION[e.action],
    kind: e.action,
    detail: e.detail ?? null,
    status: e.status,
    ...(e.action === "REJECTED" ? { final: s.rejection?.final ?? false } : {}),
  }));
}

export type DetailSources = {
  invoice: InvoiceState;
  previous: {
    record: SubmissionRecord;
    changes: SubmissionChanges | null;
  } | null;
};

export function detail(
  viewer: Viewer,
  ws: WorkspaceState,
  s: SubmissionRecord,
  sources: DetailSources,
): SubmissionDetail {
  const state = sources.invoice;
  const byId = indexRecords(ws.submissions);
  const memberNames = indexMemberNames(ws.members);
  const base = summary(viewer, ws, s, byId, memberNames);
  return {
    ...base,
    // The invoice document is the authority on its status (design 07 D5).
    status: state.status,
    documentId: s.documentId ?? null,
    previous: sources.previous
      ? {
          submissionId: sources.previous.record.id,
          documentId: sources.previous.record.documentId ?? null,
        }
      : null,
    changes: sources.previous?.changes ?? null,
    closureReason: state.closureReason ?? null,
    invoice: {
      invoiceNo: state.invoiceNo,
      dateIssued: state.dateIssued ?? null,
      dateDue: state.dateDue ?? null,
      dateDelivered: state.dateDelivered ?? null,
      issuer: state.issuer,
      payer: state.payer,
      currency: state.currency,
      lineItems: state.lineItems,
      invoiceTags: state.invoiceTags,
      baseInvoice: state.baseInvoice ?? null,
      timeTrackingReport: state.timeTrackingReport ?? null,
      totalPriceTaxExcl: state.totalPriceTaxExcl,
      totalPriceTaxIncl: state.totalPriceTaxIncl,
    },
    evidence: evidenceOf(s),
    payments: state.payments.map((p) => ({
      id: p.id,
      processorRef: p.processorRef ?? null,
      paymentDate: p.paymentDate ?? null,
      txnRef: p.txnRef || null,
      confirmed: p.confirmed,
      issue: p.issue || null,
      amount: p.amount ?? null,
    })),
    history: history(ws.members, s, memberNames),
  };
}

const oldestFirst = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const byKey =
  (key: (s: SubmissionRecord) => string, direction: 1 | -1) =>
  (a: SubmissionRecord, b: SubmissionRecord) =>
    direction * oldestFirst(key(a), key(b)) || oldestFirst(a.id, b.id);

export function workspaceView(
  driveId: string,
  ws: WorkspaceState | null,
  viewer: Viewer,
  hostAdmin: boolean,
): Workspace {
  const organization =
    ws?.organization && !ws.organization.retired ? ws.organization : null;
  const member = organization ? viewer.member : null;
  const records = organization && ws ? ws.submissions.filter(published) : [];
  const byId = organization && ws ? indexRecords(ws.submissions) : undefined;
  const memberNames =
    organization && ws ? indexMemberNames(ws.members) : undefined;
  const others = records.filter((s) => !own(viewer, s));
  const list = (rows: SubmissionRecord[]) =>
    ws ? rows.map((s) => summary(viewer, ws, s, byId, memberNames)) : [];
  const mine = records
    .filter((s) => own(viewer, s))
    .sort(byKey((s) => s.submittedAt, -1));
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId,
    phase:
      organization === null
        ? "unconfigured"
        : organization.active
          ? "active"
          : "setup",
    me: {
      address: viewer.address,
      name: member?.name ?? null,
      roles: member?.roles ?? [],
      canBootstrap: organization === null && hostAdmin,
      ...(member === null && mine.length > 0 ? { former: true } : {}),
    },
    organization:
      organization && member
        ? { name: organization.name, active: organization.active }
        : null,
    directory:
      organization && ws && has(viewer, "admin")
        ? {
            name: organization.name,
            members: ws.members,
            active: organization.active,
            revision: ws.revision,
          }
        : null,
    // ADR 0008: the owner always sees their own submissions.
    mine: list(mine),
    // Corrections keep their place by the chain's first submission (ADR 0007).
    // ADR 0026: an administrator who may review their own invoices finds
    // them here too.
    review: has(viewer, "reviewer")
      ? list(
          (mayActOnOwn(viewer, "reviewer") ? records : others)
            .filter((s) => s.status === "ISSUED")
            .sort(byKey((s) => s.chainStartedAt, 1)),
        )
      : [],
    // ADR 0027: likewise an administrator who may pay their own invoices.
    payments: has(viewer, "payments")
      ? list(
          (mayActOnOwn(viewer, "payments") ? records : others)
            .filter((s) => PAYMENT_QUEUE.includes(s.status))
            .sort(byKey((s) => s.submittedAt, 1)),
        )
      : [],
    closedPayments: has(viewer, "payments")
      ? list(
          (mayActOnOwn(viewer, "payments") ? records : others)
            .filter((s) => s.status === "PAYMENTCLOSED")
            .sort(byKey((s) => s.submittedAt, 1)),
        )
      : [],
    decided: has(viewer, "reviewer")
      ? list(
          others
            .filter((s) => decidedBy(s, viewer.address))
            .sort(byKey((s) => s.updatedAt, -1)),
        )
      : [],
    paid: has(viewer, "payments")
      ? list(
          others
            .filter((s) => paidBy(s, viewer.address))
            .sort(byKey((s) => s.updatedAt, -1)),
        )
      : [],
    serverTime: viewer.now.toISOString(),
    // 07i: every member reads the policies; nobody else (ADR 0002, 0003).
    policies:
      organization && ws && member
        ? {
            separateApproverAndPayer: ws.policies.separateApproverAndPayer,
            adminRoleChangesNeedAnotherAdmin:
              ws.policies.adminRoleChangesNeedAnotherAdmin,
            ownInvoiceNeedsAnotherReviewer: policyOn(
              ws.policies,
              "ownInvoiceNeedsAnotherReviewer",
            ),
            ownInvoiceNeedsAnotherPayer: policyOn(
              ws.policies,
              "ownInvoiceNeedsAnotherPayer",
            ),
          }
        : null,
    // ADR 0013: whoever reads the policies reads the request to turn some off.
    policyRequest: organization && ws && member ? policyRequestView(ws) : null,
    // ADR 0022: every current member reads the organization's billing details;
    // former members and non-members receive null.
    billingDetails:
      organization && ws && member ? billingDetailsView(ws) : null,
    can: organization && ws ? workspaceAbilities(viewer, ws) : [],
  };
}

/** The organization's shared billing details (ADR 0022), or null. */
function billingDetailsView(
  ws: WorkspaceState,
): OrganizationBillingDetails | null {
  const details = ws.billingDetails ?? null;
  if (!details) return null;
  return {
    legalName: details.legalName,
    taxId: details.taxId ?? null,
    corpRegId: details.corpRegId ?? null,
    address: details.address
      ? {
          streetAddress: details.address.streetAddress ?? null,
          extendedAddress: details.address.extendedAddress ?? null,
          city: details.address.city ?? null,
          stateProvince: details.address.stateProvince ?? null,
          postalCode: details.address.postalCode ?? null,
          country: details.address.country ?? null,
        }
      : null,
    email: details.email ?? null,
    tel: details.tel ?? null,
  };
}

/** The name the view gives a requester no longer in the directory. */
export const FORMER_MEMBER_NAME = "Former member";

/** The open request to turn policies off (ADR 0013), or null. */
function policyRequestView(ws: WorkspaceState): PolicyRequest | null {
  const request = ws.policyRequest ?? null;
  if (!request) return null;
  const requester = ws.members.find(
    (m) => m.address.toLowerCase() === request.requestedBy.toLowerCase(),
  );
  return {
    id: request.id,
    turnOff: {
      separateApproverAndPayer: request.turnOff.separateApproverAndPayer,
      adminRoleChangesNeedAnotherAdmin:
        request.turnOff.adminRoleChangesNeedAnotherAdmin,
      ownInvoiceNeedsAnotherReviewer:
        request.turnOff.ownInvoiceNeedsAnotherReviewer ?? false,
      ownInvoiceNeedsAnotherPayer:
        request.turnOff.ownInvoiceNeedsAnotherPayer ?? false,
    },
    requestedBy: request.requestedBy.toLowerCase(),
    requestedByName: requester?.name ?? FORMER_MEMBER_NAME,
    requestedAt: request.requestedAt,
  };
}

/** What an administrator may do to the workspace itself (07i). */
function workspaceAbilities(
  viewer: Viewer,
  ws: WorkspaceState,
): WorkspaceAbility[] {
  if (!has(viewer, "admin")) return [];
  const out: WorkspaceAbility[] = [
    "saveDirectory",
    "setPolicies",
    "setBillingDetails",
    "directoryHistory",
  ];
  if (!ws.policies.adminRoleChangesNeedAnotherAdmin) out.push("changeOwnRoles");
  // ADR 0013: turning a policy off takes a second administrator.
  const request = ws.policyRequest ?? null;
  if (request) {
    if (request.requestedBy.toLowerCase() !== viewer.address.toLowerCase()) {
      out.push("confirmPolicyOff");
    }
    out.push("cancelPolicyOff");
  } else if (
    POLICY_NAMES.some((policy) => policyOn(ws.policies, policy)) &&
    ws.members.some(
      (m) =>
        m.roles.includes("admin") &&
        m.address.toLowerCase() !== viewer.address.toLowerCase(),
    )
  ) {
    out.push("requestPolicyOff");
  }
  return out;
}
