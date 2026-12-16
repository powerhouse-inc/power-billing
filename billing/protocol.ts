/**
 * Billing API wire contract, shared by the Connect Drive App (client) and the
 * `billing-api` subgraph (server). Stable: additive changes only.
 *
 * Transport: two GraphQL root fields on the organization Switchboard. Both
 * return a JSON string (encode inputs with `JSON.stringify`, decode results
 * with `JSON.parse`). Every result is a `BillingResult<T>`.
 *
 *   query    billingWorkspace(driveId: String!): String!              -> BillingResult<Workspace>
 *   mutation billingCommand(driveId: String!, command: String!): String! -> BillingResult<CommandOutput>
 *
 * The server never trusts identity or role data from the client: the caller is
 * the authenticated Renown address on the request; roles come from the
 * server-side directory of the canonical drive. Every field below that names
 * a person is informational only.
 */
import type {
  InvoiceLineItem,
  InvoiceTag,
  LegalEntity,
  Status as InvoiceStatus,
} from "@powerhousedao/invoice/document-models/invoice";

export const BILLING_PROTOCOL_VERSION = 1 as const;

// ---------------------------------------------------------------------------
// GraphQL documents
// ---------------------------------------------------------------------------

export const BILLING_WORKSPACE_QUERY = /* GraphQL */ `
  query BillingWorkspace($driveId: String!) {
    billingWorkspace(driveId: $driveId)
  }
`;

export const BILLING_COMMAND_MUTATION = /* GraphQL */ `
  mutation BillingCommand($driveId: String!, $command: String!) {
    billingCommand(driveId: $driveId, command: $command)
  }
`;

// ---------------------------------------------------------------------------
// Roles and directory (mirrors design-system/access.tsx)
// ---------------------------------------------------------------------------

export const ROLES = ["admin", "contributor", "reviewer", "payments"] as const;
export type Role = (typeof ROLES)[number];

/** A wallet address: lowercase `0x` + 40 hex, never the zero address. */
export type Address = string;

export type Member = {
  address: Address;
  /** Display name, 1–70 characters. */
  name: string;
  /** At least one role, no duplicates. */
  roles: Role[];
};

export type Directory = {
  /** Organization name, 1–70 characters. */
  name: string;
  members: Member[];
  active: boolean;
  /**
   * Optimistic-concurrency token. Send back the revision you last read; the
   * server rejects a stale write with `STALE_REVISION` and increments it on
   * every accepted change.
   */
  revision: number;
};

// ---------------------------------------------------------------------------
// Workspace (billingWorkspace)
// ---------------------------------------------------------------------------

/**
 * - `unconfigured`: no organization set up for this drive yet. Only a listed
 *   Switchboard operator (`me.canBootstrap`) can run `bootstrap`.
 * - `setup`: an administrator is adding the team; not yet active.
 * - `active`: contributors can submit.
 */
export type WorkspacePhase = "unconfigured" | "setup" | "active";

export type Me = {
  address: Address;
  /** Display name from the directory, or null when not a member. */
  name: string | null;
  /** Server-side roles in this workspace. Empty when not a member. */
  roles: Role[];
  /** True only for a host-listed operator while the phase is `unconfigured`. */
  canBootstrap: boolean;
  /**
   * Added 2026-12-15 (ADR 0008): true when the caller is not in the directory
   * but owns submissions here. Such a former member is served only `mine`
   * and may only read, confirm receipt and report a payment problem on their
   * own submissions. Absent from older servers.
   */
  former?: boolean;
};

export type Workspace = {
  protocol: typeof BILLING_PROTOCOL_VERSION;
  /** Canonical drive id (a slug argument is resolved). */
  driveId: string;
  phase: WorkspacePhase;
  me: Me;
  /** Organization name and activation; null while `unconfigured`. */
  organization: { name: string; active: boolean } | null;
  /** Full directory: administrators only, null for everyone else. */
  directory: Directory | null;
  /** Caller's own submissions (contributor role), newest first. */
  mine: SubmissionSummary[];
  /** `ISSUED` submissions of other members (reviewer role). */
  review: SubmissionSummary[];
  /**
   * `ACCEPTED`, `PAYMENTSCHEDULED`, `PAYMENTSENT`, `PAYMENTISSUE` submissions
   * of other members (payments role).
   */
  payments: SubmissionSummary[];
  /**
   * Added 2026-12-15 (ADR 0004): `PAYMENTCLOSED` submissions of other members
   * (payments role), oldest first. A closed payment can be reopened with
   * `payAgain`. Absent from older servers.
   */
  closedPayments?: SubmissionSummary[];
  /**
   * Added 2026-12-15 (ADR 0006, "Decided by you"): submissions of other
   * members the caller accepted, returned or finally rejected (reviewer
   * role), most recently changed first. Read-only: commands on them follow
   * the queues above. Absent from older servers.
   */
  decided?: SubmissionSummary[];
  /** Server time, ISO 8601. */
  serverTime: string;
  /**
   * Added 2026-12-16 (07i; ADR 0002, 0003): the organization's two policies,
   * read-only for every member (any role); null for anyone else and while
   * `unconfigured`. Only administrators change them, with `setPolicies`.
   * Absent from older servers.
   */
  policies?: Policies | null;
  /**
   * Added 2026-12-16 (07i): the server's prediction of the workspace-level
   * commands the caller may run now (see `WorkspaceAbility`). The server
   * still checks every command. Absent from older servers.
   */
  can?: WorkspaceAbility[];
};

/**
 * Added 2026-12-16 (07i; ADR 0002, 0003). Both start false. The workspace
 * records who changed them last and when; administrators read that in
 * `directoryHistory`.
 */
export type Policies = {
  /**
   * ADR 0002, "Payment must be made by someone other than the approver".
   * When true, the member who accepted an invoice cannot schedule, record,
   * report a problem with, pay again or close its payment (`SELF_ACTION`).
   */
  separateApproverAndPayer: boolean;
  /**
   * ADR 0003, "Only another admin can change your roles". When true, an
   * administrator's change to their own roles is refused
   * (`SELF_ADMIN_CHANGE`).
   */
  adminRoleChangesNeedAnotherAdmin: boolean;
};

export type PolicyName = keyof Policies;

/**
 * Added 2026-12-16 (07i). `saveDirectory`, `setPolicies`,
 * `directoryHistory`: administrators while the phase is `setup` or `active`.
 * `changeOwnRoles`: an administrator who may change their own non-admin
 * roles in `saveDirectory` (absent while `adminRoleChangesNeedAnotherAdmin`
 * is on; nobody may drop their own administrator role either way).
 */
export type WorkspaceAbility =
  | "saveDirectory"
  | "setPolicies"
  | "directoryHistory"
  | "changeOwnRoles";

/**
 * Added 2026-12-16 (07i, A11): one change in a directory history entry.
 * `member` is the member as listed right before a removal or right after an
 * addition.
 */
export type DirectoryChange =
  | { kind: "organizationCreated"; name: string }
  | { kind: "organizationRenamed"; before: string; after: string }
  | { kind: "activated" }
  | { kind: "memberAdded"; member: Member }
  | { kind: "memberRemoved"; member: Member }
  | {
      kind: "memberRenamed";
      address: Address;
      before: string;
      after: string;
    }
  | {
      kind: "rolesChanged";
      address: Address;
      /** The member's name after the change. */
      name: string;
      added: Role[];
      removed: Role[];
    }
  | { kind: "policyChanged"; policy: PolicyName; enabled: boolean };

/**
 * Added 2026-12-16 (07i, A11): one applied setup, `saveDirectory` or
 * `setPolicies`, with what it changed. Refused commands and saves that
 * changed nothing are not listed.
 */
export type DirectoryHistoryEntry = {
  /**
   * Opaque: the id of the operation that made the change, so it stays the
   * same when the host reshuffles its stream. Pass as `before` to page back.
   */
  id: string;
  /** Server time of the change, ISO 8601. */
  at: string;
  /**
   * Who made it: a member's address, or null when the actor was not a
   * member (the host operator who set Billing up). The operator's wallet is
   * not shown.
   */
  actor: Address | null;
  /**
   * The actor's name in the directory right after the change (right before
   * it when the change removed them), or "Host operator" when `actor` is null.
   */
  actorName: string;
  changes: DirectoryChange[];
};

/** Added 2026-12-16 (07i): newest first. */
export type DirectoryHistoryPage = {
  entries: DirectoryHistoryEntry[];
  /** Pass as `before` for the next (older) page; null when there is none. */
  nextBefore: string | null;
};

// ---------------------------------------------------------------------------
// Submissions
// ---------------------------------------------------------------------------

export type SubmissionStatus = InvoiceStatus;

/**
 * Allow-listed invoice fields a contributor publishes. Anything else on the
 * private invoice (notes, exported data, private tags, payments, rejections,
 * status, unselected attachments, the wallet `rpc` URL) is dropped. Text is
 * NFKC-normalized with zero-width, bidi and control characters removed; a
 * wallet `address`, when given, must be a 0x wallet. Attachment refs inside
 * `lineItems[].receipts`, `baseInvoice` and `timeTrackingReport` are kept
 * only when listed in `evidence`.
 */
export type InvoiceSnapshot = {
  invoiceNo: string;
  /** YYYY-MM-DD or ISO datetime. Defaults to the submission date. */
  dateIssued?: string | null;
  dateDue?: string | null;
  dateDelivered?: string | null;
  issuer: LegalEntity;
  payer: LegalEntity;
  currency: string;
  lineItems: InvoiceLineItem[];
  invoiceTags?: InvoiceTag[];
  baseInvoice?: string | null;
  timeTrackingReport?: string | null;
};

export type EvidenceKind = "baseInvoice" | "timeTrackingReport" | "receipt";

/**
 * One attachment the contributor chose to share. `ref` must be an
 * `attachment://` reference held by the organization Switchboard (upload the
 * bytes there first); private-store refs are not readable by finance.
 */
export type Evidence = {
  ref: string;
  kind: EvidenceKind;
  /** Required for `receipt`: the line item it belongs to. */
  lineItemId?: string;
  /** Display label, e.g. a file name. 1–120 characters. */
  label: string;
};

export type SubmissionSummary = {
  /** Organization submission id (server generated, unrelated to the draft id). */
  id: string;
  contributor: { address: Address; name: string };
  invoiceNo: string;
  issuerName: string | null;
  currency: string;
  /** totalPriceTaxIncl, recomputed by the server from line items. */
  total: number;
  status: SubmissionStatus;
  submittedAt: string;
  updatedAt: string;
  /** ISO datetime set on accept. */
  payAfter: string | null;
  /** Latest rejection, if any. */
  rejection: { reason: string; final: boolean } | null;
  /**
   * Submission this one replaces (a resubmission after a non-final rejection).
   * Null as well when the caller may not open that submission (2026-12-15).
   */
  replaces: string | null;
  /** Submission that replaced this one, if any. Only one in a chain is payable. */
  replacedBy: string | null;
  /** Server prediction of the commands the caller may run now. */
  can: SubmissionAction[];
  /**
   * Added 2026-12-15 (ADR 0004): payment-problem commands the caller may run
   * now, kept apart from `can` so older clients show no new buttons. Finance:
   * `payAgain`, `closePayment`; the owner: `reportPaymentIssue` once the
   * payment was sent (next to `confirmReceipt`).
   */
  problemActions?: PaymentProblemAction[];
  /** Added 2026-12-15 (ADR 0007): 1 for a first version, +1 for each correction. */
  round?: number;
  /** Added 2026-12-15 (ADR 0007): the contributor's one-line note on what a correction changed; null on a first version. */
  changeNote?: string | null;
  /** Added 2026-12-15 (ADR 0007): submission time of the chain's first version; the review queue is ordered by it. */
  chainStartedAt?: string;
  /**
   * Added 2026-12-15 (ADR 0007): on a correction, why the previous version
   * was returned, and whether the caller returned it ("Returned by you").
   * Null on a first version, and when the caller may not open the previous
   * version.
   */
  returned?: { reason: string; byYou: boolean } | null;
  /**
   * Added 2026-12-16 (07k): why finance closed the payment, so the Closed
   * list can show it without opening each invoice. Null unless the status is
   * PAYMENTCLOSED; `payAgain` clears it. Absent from older servers.
   */
  closureReason?: ClosureReason | null;
};

/** Added 2026-12-15 (ADR 0004). */
export type PaymentProblemAction =
  | "payAgain"
  | "closePayment"
  | "reportPaymentIssue";

/** Added 2026-12-15 (ADR 0004): why finance closed a payment (the invoice model's `ClosureReason`). */
export type ClosureReason = "UNDERPAID" | "OVERPAID" | "CANCELLED";

export type SubmissionPayment = {
  id: string;
  processorRef: string | null;
  paymentDate: string | null;
  txnRef: string | null;
  confirmed: boolean;
  issue: string | null;
  amount: number | null;
};

export type HistoryEntry = {
  at: string;
  /** Actor address; the display name is resolved from the directory. */
  actor: Address;
  actorName: string | null;
  action: HistoryAction;
  /** Rejection reason, processor ref, tx ref, issue text, … */
  detail: string | null;
  status: SubmissionStatus;
  /**
   * Added 2026-12-15: the exact event. Equals `action` except for the
   * payment-problem events, which older clients see as their nearest
   * `action`: `PAYMENT_REAPPROVED` as `ACCEPTED`, `PAYMENT_CLOSED` as
   * `PAYMENT_ISSUE` (with the closure reason in `detail`).
   */
  kind?: HistoryKind;
  /**
   * Added 2026-12-16 (07k): on a `REJECTED` entry only, true when it was a
   * final rejection ("Rejected for good"), false when it was returned for
   * correction. Absent on every other entry, and from older servers.
   */
  final?: boolean;
};

/** Added 2026-12-15 (ADR 0004): every history event, including the payment-problem ones. */
export type HistoryKind =
  | HistoryAction
  | "PAYMENT_REAPPROVED"
  | "PAYMENT_CLOSED";

/** Added 2026-12-15 (ADR 0007): one changed field, by dotted path (e.g. "issuer.address.city"). */
export type FieldChange = {
  field: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
};

/**
 * Added 2026-12-15 (ADR 0007): what a correction changed against the version
 * it replaces, computed by the server from the two published invoice
 * documents.
 */
export type SubmissionChanges = {
  /** Invoice fields (dates, currency, parties, invoice tags), old and new. */
  fields: FieldChange[];
  lineItems: {
    added: InvoiceLineItem[];
    removed: InvoiceLineItem[];
    changed: { id: string; description: string; fields: FieldChange[] }[];
  };
  total: { before: number; after: number; currency: string };
  /** Shared attachments added or removed. */
  evidence: { added: Evidence[]; removed: Evidence[] };
};

export type HistoryAction =
  | "SUBMITTED"
  | "ACCEPTED"
  | "REJECTED"
  | "PAYMENT_SCHEDULED"
  | "PAYMENT_RECORDED"
  | "PAYMENT_ISSUE"
  | "RECEIPT_CONFIRMED";

export type SubmissionDetail = SubmissionSummary & {
  /**
   * Added 2026-12-15: published `powerhouse/invoice` document id in the
   * organization's ledger drive, used to download attached evidence; null
   * until submissions are stored on invoice documents.
   */
  documentId: string | null;
  /**
   * Added 2026-12-15 (ADR 0007): on a correction, the version it replaces.
   * Given only to callers who may open that version with getSubmission: the
   * owner, the reviewer who decided it (ADR 0006), and reviewers other than
   * the contributor while the correction waits for review. Null otherwise,
   * and on a first version.
   */
  previous?: { submissionId: string; documentId: string | null } | null;
  /** Added 2026-12-15 (ADR 0007): what a correction changed; null on a first version, or when the caller may not open (or the server cannot read) the previous version. */
  changes?: SubmissionChanges | null;
  /** Added 2026-12-15 (ADR 0004): why finance closed the payment; null unless closed. */
  closureReason?: ClosureReason | null;
  invoice: InvoiceSnapshot & {
    totalPriceTaxExcl: number;
    totalPriceTaxIncl: number;
  };
  evidence: Evidence[];
  payments: SubmissionPayment[];
  history: HistoryEntry[];
};

export type SubmissionAction =
  | "accept"
  | "reject"
  | "schedulePayment"
  | "recordPayment"
  | "reportPaymentIssue"
  | "confirmReceipt";

// ---------------------------------------------------------------------------
// Commands (billingCommand)
// ---------------------------------------------------------------------------

export type Command =
  /** Listed host operator only, phase `unconfigured`. Saves the first administrator atomically. */
  | {
      type: "bootstrap";
      name: string;
      admin: { name: string; address: Address };
    }
  /**
   * Administrator only. Replaces the directory (add, remove, multi-role
   * assignment, rename, activation). `directory.revision` must equal the
   * stored revision. Rejected if it removes the last administrator, if the
   * caller removes or demotes themselves as administrator, or if activation
   * would leave a role unassigned or a contributor without a different
   * reviewer and payment operator. Deactivation is not supported.
   */
  | { type: "saveDirectory"; directory: Directory }
  /**
   * Contributor only, phase `active`. Idempotent on `submissionKey` per
   * contributor: the same key and content returns the existing submission;
   * the same key with different content fails with `IDEMPOTENCY_CONFLICT`.
   * Use one stable key per private draft revision (e.g. a hash of draft id
   * and revision; do not send private URLs). `replaces` must name the
   * caller's own non-final `REJECTED` submission that has not been replaced.
   * An invoice number that was returned comes back only as that replacement;
   * one that was finally rejected never comes back (`DUPLICATE_INVOICE`).
   * At most 50 of a contributor's submissions may wait in review
   * (`LIMIT_REACHED`). A correction keeps the invoice number and needs
   * `changeNote` (added 2026-12-15, ADR 0007): one line, 1–200 characters,
   * on what changed (`INVALID_INPUT` on `changeNote` otherwise; refused
   * without `replaces`). An attachment another contributor already shared is
   * refused (`INVALID_INPUT` on `evidence.N.ref`).
   */
  | {
      type: "submit";
      submissionKey: string;
      invoice: InvoiceSnapshot;
      evidence: Evidence[];
      replaces?: string | null;
      changeNote?: string | null;
    }
  /**
   * Any caller who may read the submission: the owner (also after leaving the
   * organization, ADR 0008); reviewers while it is ISSUED, on what they
   * decided (ADR 0006), and on every version of a chain whose correction is
   * ISSUED (ADR 0007); payments in the payment queue or closed.
   */
  | { type: "getSubmission"; submissionId: string }
  /** Reviewer, not the owner, status ISSUED. `payAfter` defaults to now. */
  | { type: "accept"; submissionId: string; payAfter?: string | null }
  /** Reviewer, not the owner, status ISSUED. Reason 1–1000 characters. */
  | { type: "reject"; submissionId: string; reason: string; final: boolean }
  /**
   * Payment operator, not the owner, status ACCEPTED, payAfter reached.
   * Records an externally arranged payment; moves no money.
   */
  | {
      type: "schedulePayment";
      submissionId: string;
      processorRef: string;
      paymentDate?: string | null;
    }
  /**
   * Payment operator, not the owner, status PAYMENTSCHEDULED. External transfer
   * reference. The stored payment date is the server's time; `timestamp` is
   * kept in the history as the payer's claimed transfer time.
   */
  | {
      type: "recordPayment";
      submissionId: string;
      paymentId: string;
      txRef: string;
      timestamp?: string | null;
    }
  /**
   * Payment operator, not the owner, status PAYMENTSCHEDULED or PAYMENTSENT;
   * or (added 2026-12-15, ADR 0004/0008) the owner, status PAYMENTSENT.
   */
  | {
      type: "reportPaymentIssue";
      submissionId: string;
      paymentId: string;
      issue: string;
    }
  /**
   * Owner only (contributor role), status PAYMENTSENT. `amount` must equal the
   * invoice total (`INVALID_INPUT` on `amount` otherwise); a different amount
   * received is a payment issue to raise with finance.
   */
  | {
      type: "confirmReceipt";
      submissionId: string;
      paymentId: string;
      amount: number;
    }
  /**
   * Added 2026-12-15 (ADR 0004). Payment operator, not the owner, status
   * PAYMENTISSUE or PAYMENTCLOSED: back to ACCEPTED so the payment can be
   * scheduled again.
   */
  | { type: "payAgain"; submissionId: string }
  /**
   * Added 2026-12-15 (ADR 0004). Payment operator, not the owner, status
   * ACCEPTED, PAYMENTSCHEDULED or PAYMENTISSUE: closes the payment with a
   * reason. `payAgain` reopens it.
   */
  | { type: "closePayment"; submissionId: string; reason: ClosureReason }
  /**
   * Added 2026-12-16 (07i; ADR 0002, 0003). Administrator only, phase
   * `setup` or `active`. Sets both policies at once. `revision` is the
   * directory revision you read (`directory.revision`); a stale one gets
   * `STALE_REVISION`, and an accepted change increments it. The server
   * records the caller and its own time.
   */
  | { type: "setPolicies"; revision: number; policies: Policies }
  /**
   * Added 2026-12-16 (07i, A11). Administrator only: the directory's change
   * history, newest first, `limit` entries (default 50, 1–200) older than
   * `before` (an entry id). Returns `directoryHistory`.
   */
  | {
      type: "directoryHistory";
      before?: string | null;
      limit?: number | null;
    };

export type CommandType = Command["type"];

export type CommandOutput = {
  workspace: Workspace;
  /** Present for submission commands. */
  submission?: SubmissionDetail;
  /** `submit` only: true when an earlier identical submission was returned. */
  duplicate?: boolean;
  /** Added 2026-12-16 (07i): `directoryHistory` only. */
  directoryHistory?: DirectoryHistoryPage;
};

// ---------------------------------------------------------------------------
// Results and errors
// ---------------------------------------------------------------------------

export type BillingErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "INVALID_STATE"
  | "STALE_REVISION"
  | "LAST_ADMIN"
  | "SELF_ADMIN_CHANGE"
  | "SETUP_INCOMPLETE"
  | "NOT_ACTIVE"
  | "ALREADY_CONFIGURED"
  | "SELF_ACTION"
  | "IDEMPOTENCY_CONFLICT"
  | "DUPLICATE_INVOICE"
  | "PAY_AFTER_NOT_REACHED"
  | "UNAVAILABLE"
  /** Added 2026-12-15: too many submissions of yours are waiting for review. */
  | "LIMIT_REACHED"
  /** Added 2026-12-15: an attached evidence file is not available yet; retry the same command. */
  | "EVIDENCE_PENDING";

export type BillingError = {
  code: BillingErrorCode;
  /** Human readable, safe to show; never contains other members' data. */
  message: string;
  /** Path of the invalid field for INVALID_INPUT, e.g. "invoice.lineItems.0.quantity". */
  field?: string;
};

export type BillingResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: BillingError };

export function decodeBillingResult<T>(json: string): BillingResult<T> {
  try {
    const value: unknown = JSON.parse(json);
    if (
      typeof value === "object" &&
      value !== null &&
      typeof (value as { ok?: unknown }).ok === "boolean"
    ) {
      return value as BillingResult<T>;
    }
  } catch {
    // fall through
  }
  return {
    ok: false,
    error: {
      code: "UNAVAILABLE",
      message: "Unreadable response from the billing API.",
    },
  };
}

export function encodeBillingCommand(command: Command): string {
  return JSON.stringify(command);
}

/** Client-side validation hint; the server applies the same rule. */
export function isValidAddress(value: string): boolean {
  return /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value);
}
