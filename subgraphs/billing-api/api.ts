/**
 * The billing API behind the `billingWorkspace` query and the `billing<Command>`
 * resolvers. Every call: authenticated caller → host read access to the drive
 * → canonical drive id → server-side directory roles. Nothing the client
 * says about identity or roles is trusted.
 */
import {
  ROLES,
  type BillingChangeEvent,
  type BillingErrorCode,
  type Command,
  type CommandOutput,
  type Directory,
  type DirectoryHistoryEntry,
  type Evidence,
  type Member,
  type Role,
  type SubmissionDetail,
  type SubmissionStatus,
  type Workspace,
} from "../../billing/protocol.js";
import { BillingWorkspace } from "../../document-models/billing-workspace/index.js";
import { policyOn } from "../../document-models/billing-workspace/v1/modules/rules.js";
import type { BillingSigner } from "../../processors/billing-index/signer.js";
import { actionSignerIdentity, actionSigningTarget } from "document-model";
import { createHash, randomUUID } from "node:crypto";
import { invoiceChanges } from "./changes.js";
import {
  DirectoryHistoryCache,
  directoryHistory,
  historyPage,
  HISTORY_OPERATIONS_MAX,
} from "./directory-history.js";
import {
  InvoiceJobFailed,
  judgeCandidate,
  type ActionOutcome,
  type BillingDocuments,
  type BillingRequest,
  type WorkspaceAction,
  type WorkspaceLookup,
  type WorkspaceRead,
  type WorkspaceRef,
  type WorkspaceState,
} from "./documents.js";
import {
  assertActionsApplied,
  BillingFailure,
  fail,
  notFound,
  asGraphQL,
} from "./errors.js";
import {
  decisionAction,
  dryRunDecision,
  dryRunIssue,
  invoiceActionIdOf,
  invoiceActions,
  issuedAsExpected,
  refusal,
  untouched,
  type Decision,
  type InvoiceAction,
  type InvoiceState,
} from "./invoice.js";
import {
  evidence,
  invoiceSnapshot,
  receiptAmount,
  sameAmount,
  displayAmount,
  parseCommand,
  type SanitizedInvoice,
} from "./validation.js";
import { createLiveChangeHub } from "./live.js";
import {
  AccessRemovalFailed,
  chainOf,
  createReadersContext,
  readersOf,
  type ReaderGranter,
} from "./readers.js";
import {
  canAct,
  canView,
  detail,
  evidenceOf,
  has,
  indexMemberNames,
  indexRecords,
  mayActOnOwn,
  readablePrevious,
  sharedSummary,
  workspaceView,
  type DetailSources,
  type SharedSummary,
  type SubmissionRecord,
  type Viewer,
} from "./view.js";

export type { BillingRequest } from "./documents.js";

/** JSON with sorted keys, so equal content hashes equally. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Why a team cannot be activated yet, or null when it can (mirrors access.tsx). */
export function activationGap(members: readonly Member[]): string | null {
  const missing = ROLES.filter(
    (r) => !members.some((m) => m.roles.includes(r)),
  );
  if (missing.length)
    return `Assign ${missing.join(", ")} to complete the workflow.`;
  const conflicts = members.filter(
    (m) =>
      m.roles.includes("contributor") &&
      (["reviewer", "payments"] as const).some(
        (r) =>
          !members.some((o) => o.address !== m.address && o.roles.includes(r)),
      ),
  );
  if (conflicts.length) {
    return `Assign a different reviewer and payment operator for ${conflicts.map((m) => m.name).join(", ")} to avoid self-approval.`;
  }
  return null;
}

/** The registry id of a submission: content-addressed, so retries collide (design 07 D1). */
export function submissionRecordId(
  contributor: string,
  submissionKey: string,
): string {
  const digest = createHash("sha256")
    .update(`${contributor.toLowerCase()}:${submissionKey}`)
    .digest("hex");
  return `sub_${digest.slice(0, 32)}`;
}

const findRecord = (
  records: readonly SubmissionRecord[],
  id: string | null,
): SubmissionRecord | null =>
  id === null ? null : (records.find((r) => r.id === id) ?? null);

type TransitionAction = Parameters<
  typeof BillingWorkspace.actions.beginTransition
>[0]["action"];

/**
 * Who takes each decision from which status, and the status the invoice
 * model's action reaches. Mirrors the workspace's BEGIN_TRANSITION rules,
 * which stay the arbiter; this table only orders the API's answers.
 */
const TRANSITIONS: Readonly<
  Record<
    TransitionAction,
    {
      by: "reviewer" | "payments" | "owner";
      from: readonly SubmissionStatus[];
      to: SubmissionStatus;
    }
  >
> = {
  ACCEPT: { by: "reviewer", from: ["ISSUED"], to: "ACCEPTED" },
  REJECT: { by: "reviewer", from: ["ISSUED"], to: "REJECTED" },
  SCHEDULE: { by: "payments", from: ["ACCEPTED"], to: "PAYMENTSCHEDULED" },
  RECORD: { by: "payments", from: ["PAYMENTSCHEDULED"], to: "PAYMENTSENT" },
  ISSUE: {
    by: "payments",
    from: ["PAYMENTSCHEDULED", "PAYMENTSENT"],
    to: "PAYMENTISSUE",
  },
  PAY_AGAIN: {
    by: "payments",
    from: ["PAYMENTISSUE", "PAYMENTCLOSED"],
    to: "ACCEPTED",
  },
  CLOSE: {
    by: "payments",
    from: ["ACCEPTED", "PAYMENTSCHEDULED", "PAYMENTISSUE"],
    to: "PAYMENTCLOSED",
  },
  CONFIRM: { by: "owner", from: ["PAYMENTSENT"], to: "PAYMENTRECEIVED" },
  REPORT_ISSUE: { by: "owner", from: ["PAYMENTSENT"], to: "PAYMENTISSUE" },
};

/**
 * Runs workspace actions in order through the reducer on a copy of `state`
 * and fails with the first reducer error, so a refusal leaves no operation
 * behind.
 */
function dryRunWorkspace(
  state: WorkspaceState,
  ...actions: WorkspaceAction[]
): WorkspaceState {
  let document = BillingWorkspace.utils.createDocument(
    BillingWorkspace.utils.createState({ global: structuredClone(state) }),
  );
  for (const action of actions) {
    document = BillingWorkspace.reducer(document, action);
    dryRunFailure(document.operations.global.at(-1));
  }
  return document.state.global;
}

function dryRunFailure(
  operation: { error?: string; errorCode?: string } | undefined,
): void {
  if (operation?.error !== undefined) {
    assertActionsApplied(
      [
        {
          kind: "reducer-error",
          message: operation.error,
          ...(operation.errorCode !== undefined
            ? { code: operation.errorCode }
            : {}),
        },
      ],
      1,
    );
  }
}

/**
 * Runs BOOTSTRAP through the reducer on an empty document and fails with the
 * reducer's error, so bad input never leaves an orphan ledger behind.
 */
function dryRunBootstrap(
  input: Parameters<typeof BillingWorkspace.actions.bootstrap>[0],
): void {
  let action;
  try {
    action = BillingWorkspace.actions.bootstrap(input);
  } catch {
    return fail(
      "INVALID_INPUT",
      "Check the organization and administrator details.",
    );
  }
  const result = BillingWorkspace.reducer(
    BillingWorkspace.utils.createDocument(),
    action,
  );
  const operation = result.operations.global.at(-1);
  if (operation?.error !== undefined) {
    assertActionsApplied(
      [
        {
          kind: "reducer-error",
          message: operation.error,
          ...(operation.errorCode !== undefined
            ? { code: operation.errorCode }
            : {}),
        },
      ],
      1,
    );
  }
}

/** Where the claim reducer's `summary.*` fields came from in the submit command (07d review L1). */
const SUMMARY_FIELDS: Readonly<Record<string, string>> = {
  "summary.invoiceNo": "invoice.invoiceNo",
  "summary.issuerName": "invoice.issuer.name",
  "summary.currency": "invoice.currency",
  "summary.total": "invoice.lineItems",
};

/** Runs a claim step, naming the client's field instead of the registry's. */
async function asSubmitted<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const field =
      error instanceof BillingFailure && error.field !== undefined
        ? SUMMARY_FIELDS[error.field]
        : undefined;
    if (field)
      fail(
        (error as BillingFailure).code,
        (error as BillingFailure).message,
        field,
      );
    throw error;
  }
}

/** A refusal by the host's permission check, as opposed to an outage (07d review L4). */
const isDenial = (error: unknown) =>
  (error as { extensions?: { code?: unknown } } | null)?.extensions?.code ===
  "FORBIDDEN";

const STILL_PUBLISHING =
  "This submission is still being published. Try again shortly.";

/** 07f: an evidence file is not readable through the new invoice yet. */
const EVIDENCE_NOT_READY =
  "An evidence file has not reached the organization yet. Submit again to finish; your submission is kept.";

/** 07f: the host could not decide whether the evidence is readable. */
const EVIDENCE_UNCHECKED =
  "The evidence files could not be checked right now. Submit again shortly; your submission is kept.";

/**
 * The evidence window and its step (07f). Sized from V4, the lag between an
 * invoice job being readable and the host serving its refs. On the e2e
 * Switchboard (2026-12-16, 50 samples) the first read after the job
 * returned was already served every time (one round trip, 10-22 ms). The
 * window allows about 100 times that for a slower read model, and stays
 * short enough for one request; the client retries EVIDENCE_PENDING itself.
 */
const EVIDENCE_WINDOW_MS = 2_000;
const EVIDENCE_RETRY_MS = 200;

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const RELEASED_BY_REPAIR =
  "Released by repair: its invoice was not published and nobody retried.";

/** A revocation that a state change needs could not be written first (07e review M3). */
const ACCESS_NOT_REMOVED =
  "Access could not be updated, so nothing was changed in the workspace. Try again shortly.";

/** A revocation after the write failed: the change stands, the access removal is pending. */
const ACCESS_REMOVAL_PENDING =
  "The change was saved, but removing access did not finish. Billing will retry automatically. Reload before changing more.";

/** Refusals of the policies and their command, shown as they are (07i). */
export const POLICY_MESSAGES = {
  separateApproverAndPayer:
    "Payment must be made by someone other than the approver. You accepted this invoice, so another payment operator has to do this.",
  adminRoleChangesNeedAnotherAdmin:
    "Only another administrator can change your roles. Ask another administrator to do it.",
  notAdmin: "Only an administrator can change these settings.",
  stale:
    "Settings or access changed since you loaded them. Reload and try again.",
  historyNotAdmin: "Only an administrator can see the change history.",
  historyUnavailable:
    "The change history cannot be shown right now. Try again later, or ask whoever looks after your workspace.",
  historyTooLong:
    "The change history is too long to show here. Ask whoever looks after your workspace for it.",
} as const;

const sameRoles = (a: readonly Role[], b: readonly Role[]) =>
  a.length === b.length && a.every((role) => b.includes(role));

/** The host permission service the resolvers rely on (the subgraph in production). */
export type BillingHost = {
  /** Switchboard authorization policy, e.g. "OPEN", "ADMIN_ONLY", "DOCUMENT_PERMISSIONS". */
  policy: string;
  /** True when the host provides a live DocumentPermissionService. */
  hasPermissionService: boolean;
  assertCanRead(identifier: string, request: BillingRequest): Promise<unknown>;
  resolveCanonicalDocumentId(
    identifier: string,
    request: BillingRequest,
  ): Promise<string>;
  isListedAdmin(request: BillingRequest): boolean;
  /** Document type of a canonical id, or null when it cannot be read. */
  documentType(
    canonicalId: string,
    request: BillingRequest,
  ): Promise<string | null>;
};

export type BillingApiOptions = {
  now?: () => Date;
  /** Accept an OPEN host policy (development only). Default false: fail closed. */
  allowOpenPolicy?: boolean;
  /** Submissions one contributor may have waiting for review (default 50). */
  maxIssuedPerContributor?: number;
  /**
   * The billing signing key K (design 07 A12). Without it, or when it fails,
   * bootstrap answers UNAVAILABLE.
   */
  loadSigner?: () => Promise<BillingSigner>;
  /**
   * The Switchboard host key's did, as BillingIndex recorded it. When given,
   * K is used only if this answers a did and K differs from it (07c SL2).
   * `ready: false`: the index is not set up yet or is being rebuilt, which
   * answers "not ready", not "no signing key" (C12).
   */
  hostKey?: () => Promise<
    { ready: false } | { ready: true; did: string | null }
  >;
  /**
   * How long a workspace this process just bootstrapped is served from its
   * write-through entry while the index has not listed it (default 2 min).
   * After that the index decides (07c SL6).
   */
  indexLagWindowMs?: number;
  /** How long a drive access change, or a submit of the same key, waits for the one before it (default 30 s). */
  bootstrapLockTimeoutMs?: number;
  /**
   * How long an invoice job may stay unanswered before the next command on
   * that record treats it as lost (default 10 min): a decision in flight is
   * then completed FAILED, a half-built publishing claim abandoned. Before
   * that, the command answers UNAVAILABLE (07d review M2, M3).
   */
  staleAfterMs?: number;
  /**
   * How long a stale PUBLISHING claim whose document is ISSUED but does not
   * match the claim, or whose evidence is pending or cannot be checked, may
   * wait for a same-key retry before repair abandons it (default 24 h, the
   * attachment reservation lifetime; 07d comment item 3, 07f review M1).
   */
  attachmentReservationMs?: number;
  /**
   * How long a submit waits for its evidence to be readable through the new
   * invoice before answering EVIDENCE_PENDING (07f). The host indexes an
   * operation's `AttachmentRef` inputs shortly after the operation is
   * applied; the default covers that lag (V4, measured in 07f) with margin.
   */
  evidenceWindowMs?: number;
  /** The pause between two evidence checks inside the window (07f). */
  evidenceRetryMs?: number;
  /** Waits between evidence checks; tests replace it. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Earlier billing keys' dids (BILLING_SIGNER_PREVIOUS_DIDS): READ rows they
   * granted are billing-api's too, so a key rotation moves them to K (07e).
   * Receives `hostDid` already read from `hostKey()` when available.
   */
  managedGranters?: (hostDid?: string | null) => Promise<readonly string[]>;
  /**
   * Records repaired before one command at most (default 5, oldest first);
   * the rest wait for the next command (07e review M4). The background
   * repair takes as many per workspace per sweep (ADR 0018).
   */
  repairsPerCommand?: number;
  /**
   * How long a record whose repair left it as it was, or failed, is skipped
   * by later commands' repair in this process (default 10 min), so stuck
   * records cannot take every command's `repairsPerCommand` (07f review M1).
   */
  repairBackoffMs?: number;
  /**
   * Host permission reads, and invoice reads for drift, one sweep makes at
   * most (default 500). What is left over is checked first by the next
   * sweep and counted in its report as `deferred` (07e review M4).
   */
  sweepBudget?: number;
  /**
   * How long a document whose READ rows this process found or made right is
   * skipped by the sweep while its readers stay the same (default 1 h).
   */
  sweepRecheckMs?: number;
  /**
   * When the process that runs the reactor started, in ms since the epoch
   * (default `performance.timeOrigin`; billing-api runs in the reactor's
   * process). The reactor's job queue and tracker are in memory (reactor
   * dist/index.js:15760-15761), so a job sent before this was lost with the
   * earlier process and never runs (14 V1). Tests replace it.
   */
  processStartedAt?: () => number;
  /** Coalescing window in ms for `billingChanged` bursts (default 300 ms). */
  coalesceMs?: number;
  /** Max concurrent `billingChanged` subscriptions per caller (default 5). */
  maxSubscriptionsPerCaller?: number;
  onUnexpected?: (error: unknown) => void;
};

/** SIGNER_MISSING: BillingIndex logs what is wrong with the key. */
const SIGNER_UNAVAILABLE =
  "Billing isn't fully set up here. Ask whoever looks after your workspace.";

/** INDEX_NOT_READY: no processor has set the index up yet, or it is rebuilding (C12). */
const INDEX_NOT_READY = "Billing is still getting ready. Try again shortly.";

/**
 * 23b M1: host READ is inherited down `child` edges, so every member reads
 * whatever the app drive holds. Billing starts and adds members only while
 * the drive is empty. INVALID_STATE (no new protocol code).
 */
const DRIVE_NOT_EMPTY_SETUP =
  "This drive holds documents, and every Billing member could read them. Move the documents out of this drive, then start setup again.";
const DRIVE_NOT_EMPTY_ADD =
  "This drive holds documents, and every member could read them, so Billing cannot add anyone. Ask whoever looks after your workspace to move the documents out of this drive, then try again.";
const DRIVE_UNCHECKED =
  "Billing cannot check this drive right now. Try again shortly.";
/** 23b L4: a command does not wait behind the reader sweep. */
const SWEEP_RUNNING =
  "Billing is checking access to this drive right now. Try again in a minute.";

const isIndexNotReady = (error: unknown) =>
  error instanceof BillingFailure && error.message === INDEX_NOT_READY;

/**
 * Review 16 H1/H2: the host records prove the workspace was tampered with or
 * its ledger is gone. Kept as UNAVAILABLE (no new protocol code) with a
 * message that says it will not pass by itself. The log says which check
 * failed (WORKSPACE_UNSAFE); BILLING-OPERATOR.md says what to do.
 */
const WORKSPACE_UNSAFE =
  "Billing stopped here because a safety check failed. This will not fix itself. Ask whoever looks after your workspace.";

/** What the sweep found due and repaired in one workspace (ADR 0018). */
export type WorkspaceRepairs = {
  appDriveId: string;
  workspaceId: string;
  due: number;
  repaired: number;
};

type LoadedWorkspace = WorkspaceRead & {
  ref: WorkspaceRef;
  /** Served from this process's write-through entry, not the index (23b L2). */
  fromCache: boolean;
};

/**
 * `canWrite`: the request is a mutation. Query-bound host clients refuse
 * writes, so a query never writes (07c SM2). `restricted`: admitted without
 * drive READ, only as the owner of submissions here (ADR 0008).
 */
type Caller = {
  address: string;
  driveId: string;
  hostAdmin: boolean;
  canWrite: boolean;
  restricted?: boolean;
};

type SharedDetail = SharedSummary &
  Pick<
    SubmissionDetail,
    "invoice" | "evidence" | "payments" | "history" | "changes"
  >;

/** Billing as several people have it in common (`shared`). */
export type SharedBilling = {
  organization: string;
  submissions: SharedSummary[];
  /** One of `submissions` as it opens for all of them; null for any other. */
  detail(id: string): Promise<SharedDetail | null>;
  /** Null unless all of them are members. */
  rules: Pick<Workspace, "policies" | "policyRequest"> | null;
  /** Null unless all of them are administrators, as is the next one. */
  members: readonly Member[] | null;
  settingsHistory:
    | ((limit: number) => Promise<readonly DirectoryHistoryEntry[]>)
    | null;
};

/** A write-through entry; `graceUntil` is 0 once the index has listed it. */
type KnownWorkspace = { ref: WorkspaceRef; graceUntil: number };

export function createBillingApi(
  documents: BillingDocuments,
  options: BillingApiOptions = {},
) {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? realSleep;
  const live = createLiveChangeHub({
    now,
    coalesceMs: options.coalesceMs,
    maxSubscriptionsPerCaller: options.maxSubscriptionsPerCaller,
    onUnexpected: options.onUnexpected,
  });
  // Write-through entries that cover processor lag (design D5), by app drive.
  const knownWorkspaces = new Map<string, KnownWorkspace>();
  const lagWindowMs = options.indexLagWindowMs ?? 120_000;
  // Workspaces this process created: the only ones it may retire with K.
  const createdHere = new Set<string>();
  const lockTimeoutMs = options.bootstrapLockTimeoutMs ?? 30_000;
  // A sweep must not restore a revoked drive grant between removal and SAVE_DIRECTORY.
  const driveLocks = new Map<string, Promise<void>>();
  // Sweeps holding or waiting for each app drive's lock (23b L4).
  const sweeping = new Map<string, number>();
  // One submit per record id at a time in this process; across replicas the
  // workspace reducers arbitrate (ATTACH_INVOICE keeps the first document).
  const submitLocks = new Map<string, Promise<void>>();
  // Directory histories by workspace, until its directory changes (07i M2).
  const histories = new DirectoryHistoryCache();
  const staleAfterMs = options.staleAfterMs ?? 600_000;
  const isStale = (at: string) =>
    now().getTime() - Date.parse(at) > staleAfterMs;
  const processStartedAt =
    options.processStartedAt ?? (() => performance.timeOrigin);
  /**
   * The reactor job ids this process sent for each invoice action id of a
   * decision (14 V1), so repair can ask the reactor whether a job whose
   * answer was lost failed. Process memory, as the reactor's own tracker is.
   */
  const sentJobs = new Map<string, string[]>();

  /**
   * One access change per app drive at a time in this process. A command
   * that finds the sweep holding or waiting for the lock fails at once with
   * "try again" (23b L4) instead of waiting out the sweep's pass; it has
   * written nothing yet, so revoke-before-dispatch and restore-on-failure
   * (ticket 23) are untouched.
   */
  async function withDriveLock<T>(
    appDriveId: string,
    run: () => Promise<T>,
    holder: "command" | "sweep" = "command",
  ): Promise<T> {
    if (holder === "command") {
      if (sweeping.has(appDriveId)) fail("UNAVAILABLE", SWEEP_RUNNING);
      return withLock(driveLocks, appDriveId, run);
    }
    sweeping.set(appDriveId, (sweeping.get(appDriveId) ?? 0) + 1);
    try {
      return await withLock(driveLocks, appDriveId, run);
    } finally {
      const left = (sweeping.get(appDriveId) ?? 1) - 1;
      if (left > 0) sweeping.set(appDriveId, left);
      else sweeping.delete(appDriveId);
    }
  }

  /** Whether the app drive holds anything (23b M1); UNAVAILABLE when the host cannot say. */
  async function driveHoldsDocuments(appDriveId: string): Promise<boolean> {
    try {
      return await documents.hasChildren(appDriveId);
    } catch (error) {
      options.onUnexpected?.(error);
      return fail("UNAVAILABLE", DRIVE_UNCHECKED);
    }
  }

  async function withLock<T>(
    locks: Map<string, Promise<void>>,
    key: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    locks.set(key, tail);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = await Promise.race([
        previous.then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), lockTimeoutMs);
        }),
      ]);
      if (timedOut) {
        fail(
          "UNAVAILABLE",
          locks === driveLocks
            ? "Another access change for this drive is still running. Try again shortly."
            : "This submission is still being published. Try again shortly.",
        );
      }
      return await run();
    } finally {
      clearTimeout(timer);
      release();
      // A timed-out waiter may finish before the current holder.
      void tail.then(() => {
        if (locks.get(key) === tail) locks.delete(key);
      });
    }
  }

  async function authorize(
    driveId: unknown,
    request: BillingRequest,
    host: BillingHost,
    canWrite: boolean,
  ): Promise<Caller> {
    const address = request.user?.address;
    if (typeof address !== "string" || address === "") {
      fail("UNAUTHENTICATED", "Sign in with Renown to use Billing.");
    }
    const policyAllowed =
      (host.policy === "DOCUMENT_PERMISSIONS" && host.hasPermissionService) ||
      (host.policy === "OPEN" && options.allowOpenPolicy === true);
    if (!policyAllowed) {
      options.onUnexpected?.(
        new Error(
          "Billing needs a Switchboard with document permissions enabled.",
        ),
      );
      fail(
        "UNAVAILABLE",
        "Billing isn't set up here yet. Ask whoever looks after your workspace.",
      );
    }
    if (
      typeof driveId !== "string" ||
      driveId.length === 0 ||
      driveId.length > 200
    ) {
      fail("FORBIDDEN", "You do not have access to this drive.");
    }
    let canonical: string;
    try {
      await host.assertCanRead(driveId, request);
      canonical = await host.resolveCanonicalDocumentId(driveId, request);
    } catch (error) {
      // Only a denial may fall back to the former-member view; an outage of
      // the permission service must not turn members into former members.
      if (!isDenial(error)) {
        options.onUnexpected?.(error);
        fail(
          "UNAVAILABLE",
          "Billing cannot check your access right now. Try again shortly.",
        );
      }
      return admitFormerMember(driveId, address, request, canWrite);
    }
    if (
      (await host.documentType(canonical, request).catch(() => null)) !==
      "powerhouse/document-drive"
    ) {
      fail("FORBIDDEN", "You do not have access to this drive.");
    }
    return {
      address: address.toLowerCase(),
      driveId: canonical,
      hostAdmin: host.isListedAdmin(request),
      canWrite,
    };
  }

  /**
   * ADR 0008: without drive READ, a caller is admitted only when the trusted
   * workspace of that exact drive id holds a published submission they own.
   * Everyone else gets the same FORBIDDEN as any caller without access.
   */
  async function admitFormerMember(
    driveId: string,
    address: string,
    request: BillingRequest,
    canWrite: boolean,
  ): Promise<Caller> {
    const caller: Caller = {
      address: address.toLowerCase(),
      driveId,
      hostAdmin: false,
      canWrite,
      restricted: true,
    };
    let owner = false;
    try {
      const loaded = await loadWorkspace(
        { ...caller, canWrite: false },
        request,
      );
      owner =
        !!loaded &&
        loaded.state.submissions.some(
          (s) =>
            s.phase === "PUBLISHED" &&
            s.contributor.toLowerCase() === caller.address,
        );
    } catch {
      owner = false;
    }
    if (!owner) fail("FORBIDDEN", "You do not have access to this drive.");
    return caller;
  }

  async function billingSignerWithHost(): Promise<{
    signer: BillingSigner;
    hostDid?: string | null;
  }> {
    if (!options.loadSigner) return fail("UNAVAILABLE", SIGNER_UNAVAILABLE);
    let signer: BillingSigner;
    let hostDid: string | null | undefined;
    let notReady = false;
    try {
      signer = await options.loadSigner();
      if (options.hostKey) {
        // K must differ from the host key, which signs every generic write.
        const hostKey = await options.hostKey();
        if (!hostKey.ready) {
          // Not a missing K: the index has not recorded the host key yet.
          notReady = true;
          throw new Error("index not ready");
        }
        if (!hostKey.did || hostKey.did === signer.did) {
          throw new Error("host key");
        }
        hostDid = hostKey.did;
      }
    } catch {
      if (notReady) return fail("UNAVAILABLE", INDEX_NOT_READY);
      // Never pass the loader's error on: it may describe the key.
      return fail("UNAVAILABLE", SIGNER_UNAVAILABLE);
    }
    return { signer, hostDid };
  }

  async function billingSigner(): Promise<BillingSigner> {
    return (await billingSignerWithHost()).signer;
  }

  /**
   * `action` signed with K for `documentId` (design 07 A12). Only BOOTSTRAP,
   * RETIRE_WORKSPACE and REANCHOR_WORKSPACE (ADR 0019), and only for a
   * workspace this process created or the lookup accepted; never for an id
   * taken from input.
   */
  async function signWithK<A extends WorkspaceAction>(
    action: A,
    documentId: string,
  ): Promise<A> {
    const { signer } = await billingSigner();
    const signature = await signer.signAction(
      action,
      actionSigningTarget(action, documentId, "main"),
    );
    return {
      ...action,
      context: {
        ...action.context,
        signer: { ...actionSignerIdentity(signer), signatures: [signature] },
      },
    };
  }

  /**
   * K-signs RETIRE_WORKSPACE on a duplicate this process created. Mutations
   * only (07c SM2). True once it is retired; never throws.
   */
  async function retireDuplicate(
    duplicate: WorkspaceRef,
    winnerId: string,
    actor: string,
    request: BillingRequest,
  ): Promise<boolean> {
    try {
      const action = await signWithK(
        BillingWorkspace.actions.retireWorkspace({
          reason: `Duplicate bootstrap; superseded by ${winnerId}.`,
          actor,
          at: now().toISOString(),
        }),
        duplicate.workspaceId,
      );
      const outcomes = await documents.dispatchWorkspace(
        duplicate.workspaceId,
        [action],
        request,
      );
      assertActionsApplied(outcomes, 1);
      createdHere.delete(duplicate.workspaceId);
      return true;
    } catch (error) {
      options.onUnexpected?.(error);
      return false;
    }
  }

  async function lookupWorkspaceRef(
    caller: Caller,
    request: BillingRequest,
  ): Promise<{
    ref: WorkspaceRef;
    fromCache: boolean;
    read?: WorkspaceRead;
  } | null> {
    const appDriveId = caller.driveId;
    // Persisted processor rows can outlive the process that loaded K. An
    // index without tables is not ready (C12): the lag entry may still serve.
    let managed: readonly string[] | null = null;
    try {
      managed = (await granter()).managed;
    } catch (error) {
      if (!isIndexNotReady(error)) throw error;
    }
    const lookup: WorkspaceLookup =
      managed === null
        ? { kind: "unavailable", reason: "INDEX_NOT_READY" }
        : await documents.findWorkspace(appDriveId, managed);
    const cached = knownWorkspaces.get(appDriveId);
    // The entry covers processor lag only for a while after bootstrap (SL6).
    const lagging = !!cached && now().getTime() < cached.graceUntil;
    switch (lookup.kind) {
      case "found": {
        const { workspace: winner, read } = lookup;
        // Another replica won the binding race (07c review M3).
        // The duplicate is ignored here; only a mutation retires it, and the
        // entry moves to the winner once it has (07c SM2).
        if (
          cached &&
          cached.ref.workspaceId !== winner.workspaceId &&
          createdHere.has(cached.ref.workspaceId) &&
          !(
            caller.canWrite &&
            (await retireDuplicate(
              cached.ref,
              winner.workspaceId,
              caller.address,
              request,
            ))
          )
        ) {
          return { ref: winner, fromCache: false, read };
        }
        knownWorkspaces.set(appDriveId, { ref: winner, graceUntil: 0 });
        return { ref: winner, fromCache: false, read };
      }
      case "none":
        knownWorkspaces.delete(appDriveId);
        return null;
      case "unavailable": {
        if (
          cached &&
          lagging &&
          (lookup.reason === "INDEX_NOT_READY" ||
            (lookup.reason === "INDEX_CATCHING_UP" &&
              lookup.missingBindingTarget === cached.ref.workspaceId))
        ) {
          return { ref: cached.ref, fromCache: true };
        }
        failUnlessNotReady(lookup, appDriveId);
        fail("UNAVAILABLE", INDEX_NOT_READY);
      }
    }
  }

  /** Fails for every unavailable lookup but INDEX_NOT_READY, which callers decide. */
  function failUnlessNotReady(
    lookup: Extract<WorkspaceLookup, { kind: "unavailable" }>,
    appDriveId: string,
  ): void {
    if (lookup.reason === "SIGNER_MISSING") {
      fail("UNAVAILABLE", SIGNER_UNAVAILABLE);
    }
    if (lookup.reason === "WORKSPACE_UNSAFE") {
      options.onUnexpected?.(
        new Error(
          `WORKSPACE_UNSAFE: workspace ${lookup.workspaceId} of drive ${appDriveId}: ${lookup.detail}.`,
        ),
      );
      fail("UNAVAILABLE", WORKSPACE_UNSAFE);
    }
    if (lookup.reason === "INDEX_CATCHING_UP") {
      fail("UNAVAILABLE", "Billing is catching up. Try again shortly.");
    }
  }

  async function loadWorkspace(
    caller: Caller,
    request: BillingRequest,
  ): Promise<LoadedWorkspace | null> {
    const appDriveId = caller.driveId;
    const lookup = await lookupWorkspaceRef(caller, request);
    if (!lookup) return null;
    const { ref, fromCache } = lookup;
    const { state, revision } =
      lookup.read ??
      (await documents.readWorkspaceRevision(ref.workspaceId, request));
    assertWorkspaceBelongs(appDriveId, ref, state);
    if (fromCache) {
      const evidence = await documents.inspectWorkspace(ref);
      if (!evidence.readable && evidence.unsafe) {
        options.onUnexpected?.(
          new Error(
            `WORKSPACE_UNSAFE: workspace ${ref.workspaceId} of drive ${appDriveId}: ${evidence.unsafe}.`,
          ),
        );
        fail("UNAVAILABLE", WORKSPACE_UNSAFE);
      }
      if (
        !judgeCandidate(appDriveId, { ...ref, retired: false }, evidence).accept
      ) {
        fail(
          "UNAVAILABLE",
          "Billing is still checking your new organization. Try again shortly.",
        );
      }
    }
    return { ref, state, revision, fromCache };
  }

  function assertWorkspaceBelongs(
    appDriveId: string,
    ref: WorkspaceRef,
    state: WorkspaceState,
  ): void {
    const organization = state.organization;
    // The document must belong to this drive and ledger (07c review M4).
    const belongs =
      !!organization &&
      organization.appDriveId === appDriveId &&
      organization.ledgerDriveId === ref.ledgerDriveId;
    if (!organization || !belongs || organization.retired) {
      if (organization && !belongs) {
        options.onUnexpected?.(
          new Error(
            `Workspace ${ref.workspaceId} does not belong to drive ${appDriveId}.`,
          ),
        );
      }
      if (
        knownWorkspaces.get(appDriveId)?.ref.workspaceId === ref.workspaceId
      ) {
        knownWorkspaces.delete(appDriveId);
      }
      fail(
        "UNAVAILABLE",
        "Billing cannot check your organization right now. Try again shortly.",
      );
    }
  }

  async function readVerifiedWorkspace(
    caller: Caller,
    ref: WorkspaceRef,
    request: BillingRequest,
  ): Promise<WorkspaceState> {
    const state = await documents.readWorkspace(ref.workspaceId, request);
    assertWorkspaceBelongs(caller.driveId, ref, state);
    return state;
  }

  function viewerOf(caller: Caller, ws: WorkspaceState | null): Viewer {
    const live = ws?.organization && !ws.organization.retired ? ws : null;
    const members = live?.members ?? [];
    return {
      address: caller.address,
      // A caller admitted only as a former member (ADR 0008) has no roles here.
      member: caller.restricted
        ? null
        : (members.find((m) => m.address.toLowerCase() === caller.address) ??
          null),
      now: now(),
      separateApproverAndPayer:
        live?.policies.separateApproverAndPayer ?? false,
      ownInvoiceNeedsAnotherReviewer: live
        ? policyOn(live.policies, "ownInvoiceNeedsAnotherReviewer")
        : true,
      ownInvoiceNeedsAnotherPayer: live
        ? policyOn(live.policies, "ownInvoiceNeedsAnotherPayer")
        : true,
    };
  }

  async function workspaceFor(
    caller: Caller,
    request: BillingRequest,
    knownRef?: WorkspaceRef,
  ): Promise<Workspace> {
    const ws = knownRef
      ? await readVerifiedWorkspace(caller, knownRef, request)
      : ((await loadWorkspace(caller, request))?.state ?? null);
    return workspaceView(
      caller.driveId,
      ws,
      viewerOf(caller, ws),
      caller.hostAdmin,
    );
  }

  /**
   * Billing as every one of `readers` sees it, for an answer that all of them
   * read (assistant.ts). Each is held to the rules of `workspace` and
   * `getSubmission` by themselves; what they have in common is left. Null
   * while Billing isn't in use. It reads as the host and writes nothing:
   * the caller has checked who may ask.
   */
  async function shared(
    driveId: string,
    readers: readonly string[],
  ): Promise<SharedBilling | null> {
    // Everything would be open to all of nobody.
    if (readers.length === 0) throw new Error("Nobody to read Billing for");
    const request: BillingRequest = {};
    const readable = await documents.canReadDrive(driveId, readers);
    const callers: Caller[] = readers.map((reader, index) => ({
      address: reader.toLowerCase(),
      driveId,
      hostAdmin: false,
      canWrite: false,
      // As `authorize` admits them.
      restricted: !readable[index],
    }));
    const state = (await loadWorkspace(callers[0], request))?.state;
    if (!state?.organization?.active) return null;
    const viewers = callers.map((caller) => viewerOf(caller, state));
    const { submissions } = state;
    const byId = indexRecords(submissions);
    const memberNames = indexMemberNames(state.members);
    const open = submissions.filter((s) =>
      viewers.every((viewer) => canView(viewer, submissions, s, byId)),
    );
    const { policies, policyRequest } = workspaceView(
      driveId,
      state,
      viewers[0],
      false,
    );
    const isForAdmins = viewers.every((viewer) => has(viewer, "admin"));
    return {
      organization: state.organization.name,
      submissions: open.map((s) =>
        sharedSummary(viewers, state, s, byId, memberNames),
      ),
      async detail(id) {
        const record = findRecord(open, id);
        if (!record) return null;
        // What changed is for those who may open the version before.
        const least =
          viewers.find(
            (viewer) => !readablePrevious(viewer, submissions, record, byId),
          ) ?? viewers[0];
        const { status, invoice, evidence, payments, history, changes } =
          await detailOf(least, state, record, request);
        return {
          ...sharedSummary(viewers, state, record, byId, memberNames),
          ...{ status, invoice, evidence, payments, history, changes },
        };
      },
      rules: viewers.every(({ member }) => member !== null)
        ? { policies, policyRequest }
        : null,
      members: isForAdmins ? state.members : null,
      settingsHistory: isForAdmins
        ? async (limit) => {
            const { directoryHistory } = await history(
              callers[0],
              { type: "directoryHistory", limit },
              request,
            );
            return directoryHistory?.entries ?? [];
          }
        : null,
    };
  }

  /** Commands a former member may still run on their own submissions (ADR 0008). */
  const FORMER_MEMBER_COMMANDS: readonly Command["type"][] = [
    "getSubmission",
    "confirmReceipt",
    "reportPaymentIssue",
  ];

  async function run(
    caller: Caller,
    command: Command,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    if (caller.restricted && !FORMER_MEMBER_COMMANDS.includes(command.type)) {
      fail("FORBIDDEN", "You do not have access to this drive.");
    }
    switch (command.type) {
      case "bootstrap":
        return bootstrap(caller, command, request);
      case "reanchorWorkspace":
        return reanchorWorkspace(caller, command, request);
      case "saveDirectory":
        return withDriveLock(caller.driveId, () =>
          saveDirectory(caller, command.directory, request),
        );
      case "setPolicies":
        return setPolicies(caller, command, request);
      case "setBillingDetails":
        return setBillingDetails(caller, command, request);
      case "directoryHistory":
        return history(caller, command, request);
      case "requestPolicyOff":
        return policyOff(caller, request, (actor, at) =>
          BillingWorkspace.actions.requestPolicyOff({
            id: randomUUID(),
            separateApproverAndPayer: command.turnOff.separateApproverAndPayer,
            adminRoleChangesNeedAnotherAdmin:
              command.turnOff.adminRoleChangesNeedAnotherAdmin,
            ownInvoiceNeedsAnotherReviewer:
              command.turnOff.ownInvoiceNeedsAnotherReviewer ?? false,
            ownInvoiceNeedsAnotherPayer:
              command.turnOff.ownInvoiceNeedsAnotherPayer ?? false,
            actor,
            at,
          }),
        );
      case "confirmPolicyOff":
        return policyOff(caller, request, (actor, at) =>
          BillingWorkspace.actions.confirmPolicyOff({
            id: command.requestId,
            actor,
            at,
          }),
        );
      case "cancelPolicyOff":
        return policyOff(caller, request, (actor, at) =>
          BillingWorkspace.actions.cancelPolicyOff({
            id: command.requestId,
            actor,
            at,
          }),
        );
      case "submit":
        return submit(caller, command, request);
      case "getSubmission": {
        const loaded = await loadWorkspace(caller, request);
        const ws = loaded?.state ?? null;
        const viewer = viewerOf(caller, ws);
        const found = ws
          ? findRecord(ws.submissions, command.submissionId)
          : null;
        if (!ws || !found || !canView(viewer, ws.submissions, found)) {
          return notFound();
        }
        return {
          workspace: workspaceView(
            caller.driveId,
            ws,
            viewer,
            caller.hostAdmin,
          ),
          submission: await detailOf(viewer, ws, found, request),
        };
      }
      case "accept":
        return decide(caller, request, command.submissionId, {
          action: () => "ACCEPT",
          build: (_record, _invoice, at) => {
            const payAfter = command.payAfter ?? at;
            return {
              change: { type: "accept", payAfter },
              complete: { payAfter, detail: `Pay after ${payAfter}` },
            };
          },
        });
      case "reject":
        return decide(caller, request, command.submissionId, {
          action: () => "REJECT",
          build: () => ({
            change: {
              type: "reject",
              id: randomUUID(),
              reason: command.reason,
              final: command.final,
            },
            complete: {
              rejection: { reason: command.reason, final: command.final },
              detail: command.reason,
            },
          }),
        });
      case "schedulePayment":
        return decide(caller, request, command.submissionId, {
          action: () => "SCHEDULE",
          build: () => ({
            change: {
              type: "schedulePayment",
              // The payment id is chosen here and travels in the input.
              id: randomUUID(),
              processorRef: command.processorRef,
              paymentDate: command.paymentDate ?? null,
            },
            complete: { detail: command.processorRef },
          }),
        });
      case "recordPayment":
        return decide(caller, request, command.submissionId, {
          action: () => "RECORD",
          build: (_record, invoice, at) => ({
            change: {
              type: "registerPaymentTx",
              id: currentPayment(invoice, command.paymentId),
              txRef: command.txRef,
              // Stored payment time is the server's; a payer-supplied time is only a claim.
              timestamp: at,
            },
            complete: {
              detail: command.timestamp
                ? `${command.txRef} (transfer time claimed: ${command.timestamp})`
                : command.txRef,
            },
          }),
        });
      case "reportPaymentIssue":
        return decide(caller, request, command.submissionId, {
          // Finance reports on a scheduled or sent payment; the owner on a
          // sent one (ADR 0004, 0008).
          action: (own) => (own ? "REPORT_ISSUE" : "ISSUE"),
          build: (_record, invoice) => ({
            change: {
              type: "reportPaymentIssue",
              id: currentPayment(invoice, command.paymentId),
              issue: command.issue,
            },
            complete: { detail: command.issue },
          }),
        });
      case "confirmReceipt":
        return decide(caller, request, command.submissionId, {
          action: () => "CONFIRM",
          build: (_record, invoice) => {
            // The contributor confirms the full invoice total. A different amount
            // is a payment issue for finance, not a receipt.
            // Compared within the invoice's float precision (sameAmount): v1
            // invoices store unrounded totals such as 110.00000000000001.
            const total = invoice.totalPriceTaxIncl;
            if (!sameAmount(command.amount, total)) {
              fail(
                "INVALID_INPUT",
                `Confirm the invoice total (${displayAmount(total)} ${invoice.currency}). If you received a different amount, tell finance.`,
                "amount",
              );
            }
            return {
              change: {
                type: "confirmPayment",
                id: currentPayment(invoice, command.paymentId),
                amount: command.amount,
              },
              complete: { detail: String(command.amount) },
            };
          },
        });
      case "payAgain":
        return decide(caller, request, command.submissionId, {
          action: () => "PAY_AGAIN",
          build: () => ({
            change: { type: "reapprovePayment" },
            complete: { detail: null },
          }),
        });
      case "closePayment":
        return decide(caller, request, command.submissionId, {
          action: () => "CLOSE",
          build: () => ({
            change: { type: "closePayment", reason: command.reason },
            complete: { detail: command.reason },
          }),
        });
    }
  }

  async function bootstrap(
    caller: Caller,
    command: Extract<Command, { type: "bootstrap" }>,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    if (!caller.hostAdmin) {
      fail("FORBIDDEN", "Only whoever runs your workspace can start setup.");
    }
    return withDriveLock(caller.driveId, async () => {
      const at = now().toISOString();
      const bootstrapInput = (ledgerDriveId: string) => ({
        appDriveId: caller.driveId,
        ledgerDriveId,
        name: command.name,
        admin: { address: command.admin.address, name: command.admin.name },
        actor: caller.address,
        at,
      });
      // Refuse bad input before anything exists (07c review L2).
      dryRunBootstrap(bootstrapInput(caller.driveId));
      await granter();

      const existing = await loadWorkspace(caller, request);
      if (existing) {
        fail("ALREADY_CONFIGURED", "Billing is already set up for this drive.");
      }
      // 23b M1: the administrator's READ would cover what the drive holds.
      if (await driveHoldsDocuments(caller.driveId)) {
        fail("INVALID_STATE", DRIVE_NOT_EMPTY_SETUP);
      }
      const created = await documents.createLedger(
        caller.driveId,
        command.name,
        request,
      );
      const outcomes = await documents.dispatchWorkspace(
        created.workspaceId,
        [
          await signWithK(
            BillingWorkspace.actions.bootstrap(
              bootstrapInput(created.ledgerDriveId),
            ),
            created.workspaceId,
          ),
        ],
        request,
      );
      assertActionsApplied(outcomes, 1);
      // Never publish a process-local winner. The shared unique insert
      // arbitrates even when neither BOOTSTRAP has reached the processor.
      const winnerId = await documents.bindWorkspace(
        caller.driveId,
        created.workspaceId,
      );
      createdHere.add(created.workspaceId);
      if (winnerId !== created.workspaceId) {
        // A failed retirement is retried on a mutation, never served via cache.
        if (
          !(await retireDuplicate(created, winnerId, caller.address, request))
        ) {
          knownWorkspaces.set(caller.driveId, { ref: created, graceUntil: 0 });
        }
        fail("ALREADY_CONFIGURED", "Billing is already set up for this drive.");
      }
      knownWorkspaces.set(caller.driveId, {
        ref: created,
        graceUntil: now().getTime() + lagWindowMs,
      });
      // Retry a failed read once after committing the binding. Never
      // retry a negative verdict or the setup mutation itself.
      const loaded = await loadWorkspace(caller, request).catch(
        (error: unknown) => {
          if (error instanceof BillingFailure) throw error;
          options.onUnexpected?.(error);
          return loadWorkspace(caller, request);
        },
      );
      if (!loaded) {
        fail(
          "UNAVAILABLE",
          "Billing is still checking your new organization. Try again shortly.",
        );
      }
      if (loaded.ref.workspaceId !== created.workspaceId) {
        fail("ALREADY_CONFIGURED", "Billing is already set up for this drive.");
      }
      // 23b L2: while the index lags, `loaded` is this process's own entry,
      // which has not passed the index checks yet. Grant only
      // once the index confirms this workspace. Otherwise the reader
      // sweep grants the administrator from the winner.
      if (!loaded.fromCache) {
        await syncAfter(loaded.ref, [], request, caller.driveId);
      }
      return {
        workspace: workspaceView(
          caller.driveId,
          loaded.state,
          viewerOf(caller, loaded.state),
          caller.hostAdmin,
        ),
      };
    });
  }

  /**
   * ADR 0019: anchors the drive's organization to the current billing key K
   * with a K-signed REANCHOR_WORKSPACE, so an earlier key can be dropped.
   * Listed host operators only. Only the workspace the normal lookup trusts:
   * no lookup bypasses an earlier key's cutoff, so an organization a key set
   * up after its cutoff is never adopted (security review 31, M1). The
   * operator confirms that workspace's id, after seeing who signed its
   * BOOTSTRAP and at which ordinal; the name is a typo guard only (L4).
   */
  async function reanchorWorkspace(
    caller: Caller,
    command: Extract<Command, { type: "reanchorWorkspace" }>,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    if (!caller.hostAdmin) {
      fail("FORBIDDEN", "Only whoever runs your workspace can do this.");
    }
    return withDriveLock(caller.driveId, async () => {
      const { marker, managed } = await granter();
      const lookup = await documents.findWorkspace(caller.driveId, managed);
      if (lookup.kind === "unavailable") {
        failUnlessNotReady(lookup, caller.driveId);
        fail("UNAVAILABLE", INDEX_NOT_READY);
      }
      if (lookup.kind === "none") {
        fail("INVALID_STATE", "Billing is not set up for this drive yet.");
      }
      const ref = lookup.workspace;
      if (command.workspaceId !== ref.workspaceId) {
        const signed = (await documents.bootstrapsOf(ref.workspaceId))
          .map(
            (row) =>
              `${row.signerDid || "unverified"} at ordinal ${row.ordinal}`,
          )
          .join("; ");
        fail(
          "INVALID_INPUT",
          `This drive is bound to workspace ${ref.workspaceId}. Recorded BOOTSTRAP attempts (including refusals): ${signed || "none"}. Verify the original workspace id independently before confirming. A signer and ordinal alone prove no setup.`,
          "workspaceId",
        );
      }
      const state = await documents.readWorkspace(ref.workspaceId, request);
      // The lookup checked the document: live, this drive's, this ledger's.
      if (state.organization?.name !== command.name) {
        fail(
          "INVALID_INPUT",
          "Enter the organization's name exactly as Billing shows it.",
          "name",
        );
      }
      if (!(await documents.anchoredBy(ref.workspaceId, marker))) {
        const action = await signWithK(
          BillingWorkspace.actions.reanchorWorkspace({
            appDriveId: caller.driveId,
            ledgerDriveId: ref.ledgerDriveId,
            actor: caller.address,
            at: now().toISOString(),
          }),
          ref.workspaceId,
        );
        assertActionsApplied(
          await documents.dispatchWorkspace(ref.workspaceId, [action], request),
          1,
        );
      }
      return {
        workspace: workspaceView(
          caller.driveId,
          state,
          viewerOf(caller, state),
          caller.hostAdmin,
        ),
      };
    });
  }

  async function saveDirectory(
    caller: Caller,
    next: Directory,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    const loaded = await loadWorkspace(caller, request);
    if (!loaded) {
      return fail("INVALID_STATE", "Billing is not set up for this drive yet.");
    }
    const { ref, state } = loaded;
    const organization = state.organization!;
    const viewer = viewerOf(caller, state);
    if (!has(viewer, "admin")) {
      fail("FORBIDDEN", "Only an administrator can change access.");
    }
    if (next.revision !== state.revision) {
      fail(
        "STALE_REVISION",
        "Access changed since you loaded it. Reload and try again.",
      );
    }
    if (!next.members.some((m) => m.roles.includes("admin"))) {
      fail("LAST_ADMIN", "Keep at least one administrator.");
    }
    const after = next.members.find((m) => m.address === caller.address);
    if (!after?.roles.includes("admin")) {
      fail(
        "SELF_ADMIN_CHANGE",
        "Another administrator must change your administrator access.",
      );
    }
    if (
      state.policies.adminRoleChangesNeedAnotherAdmin &&
      viewer.member &&
      !sameRoles(viewer.member.roles, after.roles)
    ) {
      fail(
        "SELF_ADMIN_CHANGE",
        POLICY_MESSAGES.adminRoleChangesNeedAnotherAdmin,
      );
    }
    if (organization.active && !next.active) {
      fail(
        "INVALID_INPUT",
        "An active workspace cannot be deactivated.",
        "directory.active",
      );
    }
    if (!organization.active && next.active) {
      const gap = activationGap(next.members);
      if (gap) fail("SETUP_INCOMPLETE", gap);
    }
    const save = BillingWorkspace.actions.saveDirectory({
      expectedRevision: next.revision,
      name: next.name,
      members: next.members.map((m) => ({
        address: m.address,
        name: m.name,
        roles: [...m.roles],
      })),
      active: next.active,
      actor: caller.address,
      at: now().toISOString(),
    });
    // Check the reducer before removing access. Even unrelated repair can
    // write operations, so revoke departing members' drive rows first.
    const preview = dryRunWorkspace(state, save);
    const remaining = new Set(
      preview.members.map((m) => m.address.toLowerCase()),
    );
    // 23b M1: a new member would be granted READ on what the drive holds.
    const current = new Set(state.members.map((m) => m.address.toLowerCase()));
    if (
      [...remaining].some((address) => !current.has(address)) &&
      (await driveHoldsDocuments(caller.driveId))
    ) {
      fail("INVALID_STATE", DRIVE_NOT_EMPTY_ADD);
    }
    const removed = state.members
      .map((m) => m.address.toLowerCase())
      .filter((address) => !remaining.has(address));
    // What was taken away before the write: drive rows only, every record
    // while narrowBefore runs (it may stop part way), then `changed`.
    let narrowed: readonly string[] | null = [];
    let repaired: WorkspaceState;
    let changed: string[];
    try {
      if (removed.length) {
        verified.delete(caller.driveId);
        try {
          await documents.revokeReaders(
            caller.driveId,
            removed,
            await granter(),
          );
        } catch (error) {
          options.onUnexpected?.(error);
          fail("UNAVAILABLE", ACCESS_NOT_REMOVED);
        }
      }
      repaired = await repairDue(caller, ref, state, request);
      // Roles and membership decide every reader (design 07 D4): who loses
      // access loses it before the directory changes (07e review M3), and
      // only the records whose readers change are written (M4).
      narrowed = null;
      changed = await narrowBefore(
        ref,
        repaired,
        [save],
        null,
        repaired === state ? preview : undefined,
      );
      narrowed = changed;
      assertActionsApplied(
        await documents.dispatchWorkspace(ref.workspaceId, [save], request),
        1,
      );
    } catch (error) {
      // C13: the save did not happen (or its answer was lost). Give back
      // what was taken away first, from a fresh read either way.
      if (removed.length || narrowed === null || narrowed.length) {
        await syncReaders(ref, narrowed, request, {
          appDriveId: caller.driveId,
        });
      }
      throw error;
    }
    // C4: a submit or decision that landed after `repaired` was read and
    // synced its readers under the old directory is synced again too.
    await syncAfter(ref, changed, request, caller.driveId, repaired);
    return { workspace: await workspaceFor(caller, request, ref) };
  }

  /**
   * Both policies at once (07i; design 07 A1): administrators only, against
   * the directory revision they read. The workspace records the caller and
   * the server's time. Readers do not depend on the policies, so nothing
   * else is written.
   */
  async function setPolicies(
    caller: Caller,
    command: Extract<Command, { type: "setPolicies" }>,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    const loaded = await loadWorkspace(caller, request);
    if (!loaded) {
      return fail("INVALID_STATE", "Billing is not set up for this drive yet.");
    }
    const { ref, state } = loaded;
    if (!has(viewerOf(caller, state), "admin")) {
      fail("FORBIDDEN", POLICY_MESSAGES.notAdmin);
    }
    if (command.revision !== state.revision) {
      fail("STALE_REVISION", POLICY_MESSAGES.stale);
    }
    const action = BillingWorkspace.actions.setPolicies({
      expectedRevision: command.revision,
      separateApproverAndPayer: command.policies.separateApproverAndPayer,
      adminRoleChangesNeedAnotherAdmin:
        command.policies.adminRoleChangesNeedAnotherAdmin,
      // Left out by a client older than ADR 0026 or 0027: stays as it is.
      ...(command.policies.ownInvoiceNeedsAnotherReviewer === undefined
        ? {}
        : {
            ownInvoiceNeedsAnotherReviewer:
              command.policies.ownInvoiceNeedsAnotherReviewer,
          }),
      ...(command.policies.ownInvoiceNeedsAnotherPayer === undefined
        ? {}
        : {
            ownInvoiceNeedsAnotherPayer:
              command.policies.ownInvoiceNeedsAnotherPayer,
          }),
      actor: caller.address,
      at: now().toISOString(),
    });
    // A refusal leaves no operation behind; a race is the reducer's to refuse.
    dryRunWorkspace(state, action);
    assertActionsApplied(
      await documents.dispatchWorkspace(ref.workspaceId, [action], request),
      1,
    );
    return { workspace: await workspaceFor(caller, request, ref) };
  }

  /**
   * ADR 0022: set the organization's shared billing details. Administrators
   * only, against the directory revision they read. Dry-run before dispatch
   * so a refusal leaves no operation behind.
   */
  async function setBillingDetails(
    caller: Caller,
    command: Extract<Command, { type: "setBillingDetails" }>,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    const loaded = await loadWorkspace(caller, request);
    if (!loaded) {
      return fail("INVALID_STATE", "Billing is not set up for this drive yet.");
    }
    const { ref, state } = loaded;
    if (!has(viewerOf(caller, state), "admin")) {
      fail("FORBIDDEN", POLICY_MESSAGES.notAdmin);
    }
    if (command.revision !== state.revision) {
      fail("STALE_REVISION", POLICY_MESSAGES.stale);
    }
    const details = command.billingDetails;
    const action = BillingWorkspace.actions.setBillingDetails({
      expectedRevision: command.revision,
      legalName: details.legalName,
      taxId: details.taxId,
      corpRegId: details.corpRegId,
      address: details.address,
      email: details.email,
      tel: details.tel,
      actor: caller.address,
      at: now().toISOString(),
    });
    dryRunWorkspace(state, action);
    assertActionsApplied(
      await documents.dispatchWorkspace(ref.workspaceId, [action], request),
      1,
    );
    return { workspace: await workspaceFor(caller, request, ref) };
  }

  /**
   * ADR 0013: ask to turn policies off, confirm or cancel the open request.
   * Administrators only; every other rule (the requester cannot confirm,
   * one open request, the request id) is the reducer's, checked on a dry
   * run so a refusal leaves no operation, with the caller and the server's
   * time. Readers do not depend on the policies, so nothing else is written.
   */
  async function policyOff(
    caller: Caller,
    request: BillingRequest,
    actionOf: (actor: string, at: string) => WorkspaceAction,
  ): Promise<CommandOutput> {
    const loaded = await loadWorkspace(caller, request);
    if (!loaded) {
      return fail("INVALID_STATE", "Billing is not set up for this drive yet.");
    }
    const { ref, state } = loaded;
    if (!has(viewerOf(caller, state), "admin")) {
      fail("FORBIDDEN", POLICY_MESSAGES.notAdmin);
    }
    const action = actionOf(caller.address, now().toISOString());
    dryRunWorkspace(state, action);
    assertActionsApplied(
      await documents.dispatchWorkspace(ref.workspaceId, [action], request),
      1,
    );
    return { workspace: await workspaceFor(caller, request, ref) };
  }

  /**
   * The directory's change history (07i; design 07 A11), administrators
   * only: the workspace's own operations, replayed and diffed, then kept
   * until the directory changes. A change landing between reading the state
   * and reading the operations makes the replay end past that state, so the
   * read is tried once more before UNAVAILABLE (L2).
   */
  async function history(
    caller: Caller,
    command: Extract<Command, { type: "directoryHistory" }>,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    for (let attempt = 1; ; attempt++) {
      const loaded = await loadWorkspace(caller, request);
      if (!loaded) {
        return fail(
          "INVALID_STATE",
          "Billing is not set up for this drive yet.",
        );
      }
      const { ref, state, revision } = loaded;
      const viewer = viewerOf(caller, state);
      if (!has(viewer, "admin")) {
        fail("FORBIDDEN", POLICY_MESSAGES.historyNotAdmin);
      }
      let entries = histories.get(ref.workspaceId, revision, state);
      if (entries === null) {
        const read = await documents.readDirectoryOperations(
          ref.workspaceId,
          request,
          HISTORY_OPERATIONS_MAX,
        );
        if (!read.complete) {
          options.onUnexpected?.(
            new Error(
              `Directory history of ${ref.workspaceId} has more than ${HISTORY_OPERATIONS_MAX} operations.`,
            ),
          );
          fail("UNAVAILABLE", POLICY_MESSAGES.historyTooLong);
        }
        entries = directoryHistory(read.operations, state);
        if (entries === null) {
          if (attempt < 2) continue;
          options.onUnexpected?.(
            new Error(
              `Directory history of ${ref.workspaceId} does not replay to its state.`,
            ),
          );
          fail("UNAVAILABLE", POLICY_MESSAGES.historyUnavailable);
        }
        histories.set(ref.workspaceId, revision, state, entries);
      }
      const page = historyPage(
        entries,
        command.before ?? null,
        command.limit ?? 50,
      );
      if (page === null) {
        fail(
          "INVALID_INPUT",
          "before must be an entry id from this history.",
          "before",
        );
      }
      return {
        workspace: workspaceView(
          caller.driveId,
          state,
          viewer,
          caller.hostAdmin,
        ),
        directoryHistory: page,
      };
    }
  }

  /**
   * 14 L1: a payment command names the invoice's current payment, the
   * newest (Pay again adds one; the invoice model would accept any id it
   * holds), and only while it is unconfirmed. Answers the id.
   */
  function currentPayment(invoice: InvoiceState, paymentId: string): string {
    const current = invoice.payments.at(-1);
    if (!current || current.id !== paymentId || current.confirmed) {
      fail(
        "INVALID_STATE",
        "This is not the invoice's current payment. Refresh and try again.",
      );
    }
    return paymentId;
  }

  type CompleteFields = {
    payAfter?: string;
    rejection?: { reason: string; final: boolean };
    detail: string | null;
  };

  type DecisionStep = {
    /** The gate's action; `own`: the caller owns the submission. */
    action: (own: boolean) => TransitionAction;
    /** Ids and server times are chosen here and travel in the inputs. */
    build: (
      record: SubmissionRecord,
      invoice: InvoiceState,
      at: string,
    ) => { change: Decision; complete: CompleteFields };
  };

  /**
   * `applied: false` with `refused`: the invoice model refused the action,
   * so its job can never apply and the record keeps nothing in `failed`
   * (14 M1). Without it the job may still apply.
   */
  type CompleteOutcome =
    | { applied: true; fields: CompleteFields }
    | { applied: false; refused?: boolean };

  function completeAction(
    id: string,
    transitionId: string,
    outcome: CompleteOutcome,
    actor: string,
    at: string,
  ): WorkspaceAction {
    return BillingWorkspace.actions.completeTransition({
      id,
      transitionId,
      ...(outcome.applied
        ? { ...outcome.fields, outcome: "APPLIED" as const }
        : {
            outcome: "FAILED" as const,
            detail: null,
            ...(outcome.refused ? { refused: true } : {}),
          }),
      actor,
      at,
    });
  }

  /**
   * COMPLETE_TRANSITION for a decision. A refusal because someone already
   * settled this transition (the next command on the record, below) is
   * fine when the record ended where `settledTo` says; anything else fails.
   */
  async function completeTransition(
    ref: WorkspaceRef,
    id: string,
    transitionId: string,
    outcome: CompleteOutcome,
    settledTo: SubmissionStatus | null,
    caller: Caller,
    request: BillingRequest,
  ): Promise<void> {
    const outcomes = await documents.dispatchWorkspace(
      ref.workspaceId,
      [
        completeAction(
          id,
          transitionId,
          outcome,
          caller.address,
          now().toISOString(),
        ),
      ],
      request,
    );
    if (outcomes.length === 1 && outcomes[0].kind === "applied") return;
    const after = findRecord(
      (await documents.readWorkspace(ref.workspaceId, request)).submissions,
      id,
    );
    const settled =
      !!after &&
      after.pending?.transitionId !== transitionId &&
      (settledTo === null || after.status === settledTo);
    if (!settled) assertActionsApplied(outcomes, 1);
  }

  /**
   * What an APPLIED COMPLETE records when the decision is settled from the
   * invoice document because its own answer was lost: the invoice holds the
   * pay-after date, the rejection and the closure reason; other details
   * were lost with the command.
   */
  function settledFields(
    action: TransitionAction,
    invoice: InvoiceState,
    at: string,
  ): CompleteFields {
    switch (action) {
      case "ACCEPT": {
        const payAfter = invoice.payAfter ?? at;
        return { payAfter, detail: `Pay after ${payAfter}` };
      }
      case "REJECT": {
        const last = invoice.rejections.at(-1);
        const rejection = {
          reason: last?.reason ?? "",
          final: last?.final ?? false,
        };
        return { rejection, detail: rejection.reason };
      }
      case "CLOSE":
        return { detail: invoice.closureReason ?? null };
      default:
        return { detail: null };
    }
  }

  type Held = NonNullable<SubmissionRecord["failed"]>;

  /**
   * What can still become of a failed decision's jobs (14 M1, V1):
   * `applied` when the invoice's operations hold one of its actions
   * applied; `dead` when none can apply any more, because each action is
   * stored refused, or its jobs ran in a process that has since stopped
   * (the reactor's queue is in memory), or the reactor reports each job this
   * process sent for it FAILED; otherwise `live`: a job may still run, and
   * the hold stays.
   */
  async function heldVerdict(
    documentId: string | null | undefined,
    held: Held,
    request: BillingRequest,
  ): Promise<"applied" | "dead" | "live"> {
    const ids = [...new Set(held.invoiceActionIds ?? [])];
    const outcomes =
      documentId && ids.length > 0
        ? await documents.invoiceActionOutcomes(documentId, ids, request)
        : new Map<string, "applied" | "refused">();
    if ([...outcomes.values()].includes("applied")) return "applied";
    const missing = ids.filter((id) => !outcomes.has(id));
    if (ids.length > 0 && missing.length === 0) return "dead";
    // Every job was sent after its BEGIN, by the process that ran it.
    if (processStartedAt() > Date.parse(held.retriedAt ?? held.at)) {
      return "dead";
    }
    if (missing.length === 0) return "live";
    for (const actionId of missing) {
      const jobs = sentJobs.get(actionId) ?? [];
      // No job id: the reactor never accepted one here, or this process
      // cannot tell; either way it is not proof.
      if (jobs.length === 0) return "live";
      for (const jobId of jobs) {
        if ((await documents.invoiceJobStatus(jobId)) !== "failed") {
          return "live";
        }
      }
    }
    return "dead";
  }

  /** Transitions already logged as holding their record, so each is logged once. */
  const reportedHolds = new Set<string>();

  /**
   * One operator-visible line per held decision (14 V1): its jobs may still
   * apply, so nobody else may decide on the record until it is settled or
   * an operator dismisses it.
   */
  function reportHeld(id: string, held: Held) {
    if (reportedHolds.has(held.transitionId)) return;
    reportedHolds.add(held.transitionId);
    const minutes = Math.max(
      0,
      Math.round((now().getTime() - Date.parse(held.at)) / 60_000),
    );
    options.onUnexpected?.(
      new Error(
        `HELD_DECISION: submission ${id} is held by failed decision ${held.transitionId} (${held.action} by ${held.actor}, ${minutes} min ago): its invoice job may still apply, so other members cannot decide on it. Billing clears it once the job is shown refused, failed or lost; otherwise see the runbook.`,
      ),
    );
  }

  /**
   * Brings the record in line with its invoice (design 07 D5, D7; 07d review
   * M2, M3). A decision in flight is completed APPLIED once the invoice
   * reached its status; FAILED only once its job is stale, because a job
   * that failed to answer may still apply. Then a mirror that differs from
   * the invoice (a job that applied after a FAILED) is repaired with
   * SYNC_STATUS.
   *
   * `command`: before a decision on this record; a decision still in flight
   * or a mirror SYNC_STATUS refuses answers UNAVAILABLE. `repair`: the 07e
   * background repair of a record nobody touches; it settles a decision only
   * once it is stale, so it never races a command that is still running, and
   * skips what it cannot repair.
   */
  async function reconcile(
    caller: Caller,
    ref: WorkspaceRef,
    state: WorkspaceState,
    record: SubmissionRecord,
    invoice: InvoiceState,
    request: BillingRequest,
    mode: "command" | "repair" = "command",
  ): Promise<{ state: WorkspaceState; record: SubmissionRecord }> {
    let current = { state, record };
    const reread = async () => {
      const fresh = await documents.readWorkspace(ref.workspaceId, request);
      const found = findRecord(fresh.submissions, record.id);
      if (!found) return notFound();
      current = { state: fresh, record: found };
    };
    const chain = chainIds(state, record.id);
    const pending = record.pending;
    if (pending) {
      const target = TRANSITIONS[pending.action].to;
      const stale = isStale(pending.at);
      if (mode === "repair" && !stale) return current;
      if (invoice.status === target) {
        const fields = settledFields(
          pending.action,
          invoice,
          now().toISOString(),
        );
        await narrowBefore(
          ref,
          state,
          [
            completeAction(
              record.id,
              pending.transitionId,
              { applied: true, fields },
              caller.address,
              now().toISOString(),
            ),
          ],
          chain,
        );
        await restoringOnFailure(ref, record.id, request, () =>
          completeTransition(
            ref,
            record.id,
            pending.transitionId,
            { applied: true, fields },
            target,
            caller,
            request,
          ),
        );
      } else if (stale) {
        await completeTransition(
          ref,
          record.id,
          pending.transitionId,
          { applied: false },
          null,
          caller,
          request,
        );
      } else {
        fail(
          "UNAVAILABLE",
          "A decision on this invoice is still being completed. Try again shortly.",
        );
      }
      await reread();
    }
    // 14 M1, V1: a failed decision holds the record until its jobs are
    // accounted for. When none can apply any more (refused, failed or lost),
    // it is dismissed, whoever's command or repair this is. A job that may
    // still run keeps it, and the operator is told once.
    const held = current.record.failed;
    let verdict: "applied" | "dead" | "live" | null = null;
    if (
      held &&
      current.record.pending === null &&
      current.record.phase === "PUBLISHED"
    ) {
      verdict = await heldVerdict(record.documentId, held, request);
      if (verdict === "live") reportHeld(record.id, held);
    }
    if (
      held &&
      verdict === "dead" &&
      !(
        TRANSITIONS[held.action].to === invoice.status &&
        current.record.status !== invoice.status
      )
    ) {
      const dismiss = BillingWorkspace.actions.dismissFailedTransition({
        id: record.id,
        transitionId: held.transitionId,
        actor: caller.address,
        at: now().toISOString(),
      });
      dryRunWorkspace(current.state, dismiss);
      assertActionsApplied(
        await documents.dispatchWorkspace(ref.workspaceId, [dismiss], request),
        1,
      );
      for (const actionId of held.invoiceActionIds ?? []) {
        sentJobs.delete(actionId);
      }
      await reread();
    }
    const mirror = current.record;
    if (
      mirror.pending === null &&
      mirror.phase === "PUBLISHED" &&
      mirror.status !== invoice.status
    ) {
      // A job that applied after its decision completed FAILED is recorded
      // as that decision, with its actor, pay-after and rejection (07e review
      // H1, M5); any other drift is a plain status sync, which the reducer
      // refuses while a failed decision is held and for ACCEPTED and
      // REJECTED, which only a decision records (14 M1).
      // 14 V3: only a job of the decision itself is settled as it: when its
      // action ids are known, one of them must show applied.
      const late = mirror.failed;
      const at = now().toISOString();
      const own =
        late != null &&
        ((late.invoiceActionIds ?? []).length === 0 || verdict === "applied");
      const reached =
        late != null && TRANSITIONS[late.action].to === invoice.status;
      if (reached && !own && verdict === "live") {
        // The invoice reached the decision's status but its operation is not
        // readable yet: wait rather than call it someone else's.
        if (mode === "repair") return current;
        fail(
          "UNAVAILABLE",
          "A change to this invoice is not confirmed yet. Try again shortly.",
        );
      }
      const repair =
        late && own && reached
          ? BillingWorkspace.actions.settleLateTransition({
              id: record.id,
              transitionId: late.transitionId,
              ...settledFields(late.action, invoice, at),
              actor: caller.address,
              at,
            })
          : BillingWorkspace.actions.syncStatus({
              id: record.id,
              status: invoice.status,
              actor: caller.address,
              at,
            });
      let refused = false;
      try {
        dryRunWorkspace(current.state, repair);
      } catch (error) {
        // E.g. an ACCEPTED or REJECTED invoice no decision of the record
        // accounts for, or drift while a failed decision's job is unknown.
        refused = true;
        reportNeedsRepair(record.id, invoice.status, error);
      }
      if (refused) {
        if (mode === "command") {
          fail(
            "UNAVAILABLE",
            "This invoice needs repair before it can change. Ask whoever looks after your workspace.",
          );
        }
      } else {
        await narrowBefore(ref, current.state, [repair], chain);
        await restoringOnFailure(ref, record.id, request, async () =>
          assertActionsApplied(
            await documents.dispatchWorkspace(
              ref.workspaceId,
              [repair],
              request,
            ),
            1,
          ),
        );
        await reread();
      }
    }
    // Something was written: the readers follow the new status (07e).
    if (current.record !== record) {
      await syncAfter(ref, chainIds(current.state, record.id), request);
    }
    return current;
  }

  /**
   * A decision on a published invoice (design 07 D7): fresh read →
   * BEGIN_TRANSITION (the race arbiter: one pending decision per record and
   * the status the caller saw) → the invoice model's action → COMPLETE_TRANSITION
   * with APPLIED or FAILED. When the invoice's answer is lost and its status
   * has not moved, the decision stays pending (outcome unknown) and is
   * settled by a later command (`reconcile`) or by 07e's repair.
   */
  async function decide(
    caller: Caller,
    request: BillingRequest,
    id: string,
    step: DecisionStep,
  ): Promise<CommandOutput> {
    const loaded = await loadWorkspace(caller, request);
    if (!loaded) return notFound();
    const { ref } = loaded;
    // Only a caller who may act on this record triggers repair of others
    // (07e review L1); repair never changes this record, so the check holds.
    const named = findRecord(loaded.state.submissions, id);
    if (!named || !canAct(viewerOf(caller, loaded.state), named)) {
      return notFound();
    }
    const repaired = await repairDue(caller, ref, loaded.state, request, id);
    const viewer = viewerOf(caller, repaired);
    const found = findRecord(repaired.submissions, id);
    if (!found || !canAct(viewer, found) || !found.documentId) {
      return notFound();
    }
    const documentId = found.documentId;
    const own = found.contributor.toLowerCase() === caller.address;
    // ADR 0027: an administrator paying their own invoice reports a problem
    // with a scheduled payment as finance does; the owner's report needs a
    // sent one.
    const action = step.action(
      own &&
        !(mayActOnOwn(viewer, "payments") && found.status !== "PAYMENTSENT"),
    );
    const rule = TRANSITIONS[action];
    if (rule.by === "owner" ? !own : !has(viewer, rule.by)) {
      fail("FORBIDDEN", "Your role does not allow this.");
    }
    // ADR 0026, 0027: an administrator may review or pay their own invoice
    // once the organization allows it.
    if (rule.by !== "owner" && own && !mayActOnOwn(viewer, rule.by)) {
      fail("SELF_ACTION", "Nobody can approve or pay their own invoice.");
    }
    // ADR 0002, from this record's ACCEPTED events: refused before the
    // invoice is read or this record is written (`repairDue` above may
    // already have repaired other records). An ACCEPT still pending here,
    // which `reconcile` settles below, and a race, are refused by
    // BEGIN_TRANSITION's dry run instead, with the reducer's shorter message.
    if (
      rule.by === "payments" &&
      repaired.policies.separateApproverAndPayer &&
      found.events.some(
        (event) =>
          event.action === "ACCEPTED" &&
          event.actor.toLowerCase() === caller.address,
      )
    ) {
      fail("SELF_ACTION", POLICY_MESSAGES.separateApproverAndPayer);
    }
    const invoice = await documents.readInvoice(documentId, request);
    const { state, record } = await reconcile(
      caller,
      ref,
      repaired,
      found,
      invoice,
      request,
    );
    if (!rule.from.includes(record.status) || record.replacedBy !== null) {
      fail(
        "INVALID_STATE",
        "This invoice cannot be changed that way any more. Reload to see where it stands.",
      );
    }
    // 14 M1: an earlier decision's job may still apply; only its actor may
    // take the same decision again (BEGIN_TRANSITION refuses anyone else).
    // `reconcile` above already cleared it if no job of it can apply (V1).
    const held = record.failed;
    if (held && (held.action !== action || held.actor !== caller.address)) {
      fail(
        "UNAVAILABLE",
        "Another member's earlier decision on this invoice may still be applied, so nobody else can decide on it yet. Billing clears it once that change is shown to have failed; if it stays, ask whoever looks after your workspace.",
      );
    }

    const at = now().toISOString();
    const { change, complete } = step.build(record, invoice, at);
    const transitionId = randomUUID();
    // 14 V2: the invoice action id comes from the transition, and a retry of
    // a held decision sends that decision's id again, so the reactor applies
    // at most one of its jobs whatever order they run in.
    const invoiceAction: InvoiceAction = {
      ...decisionAction(change),
      id:
        held?.invoiceActionIds?.[0] ??
        invoiceActionIdOf(held?.transitionId ?? transitionId),
    };
    const begin = BillingWorkspace.actions.beginTransition({
      id,
      transitionId,
      action,
      expectStatus: record.status,
      actor: caller.address,
      at,
      // Repair finds this action in the invoice's operations (14 M1).
      invoiceActionId: invoiceAction.id,
    });
    // BEGIN, an APPLIED COMPLETE and the invoice action are checked on copies
    // first, so a refused decision leaves no operation behind and an applied
    // invoice action is never followed by a refused COMPLETE (07d review L8);
    // the dispatched BEGIN still decides races.
    const applied = completeAction(
      id,
      transitionId,
      { applied: true, fields: complete },
      caller.address,
      at,
    );
    const preview = dryRunWorkspace(state, begin, applied);
    dryRunDecision(invoice, invoiceAction);
    // Who loses READ when the decision applies loses it before BEGIN (07e
    // review M3); a FAILED or refused decision gets it back with the sync below.
    await narrowBefore(
      ref,
      state,
      [begin, applied],
      chainIds(state, id),
      preview,
    );
    try {
      assertActionsApplied(
        await documents.dispatchWorkspace(ref.workspaceId, [begin], request),
        1,
      );
    } catch (error) {
      // BEGIN lost a race: whoever won syncs its readers; restore ours too.
      await syncChain(ref, id, request);
      throw error;
    }

    const outcome = await applyDecision(
      documentId,
      invoiceAction,
      rule.to,
      request,
    );
    // 14 review V4: when the answer was lost but the invoice reached the
    // status, the job that applied may be an earlier one of this decision:
    // record what the invoice holds, as `reconcile` does.
    const fields =
      outcome.kind === "applied" &&
      outcome.invoice &&
      (action === "ACCEPT" || action === "REJECT")
        ? settledFields(action, outcome.invoice, at)
        : complete;
    if (outcome.kind === "applied") sentJobs.delete(invoiceAction.id);
    if (outcome.kind === "unknown") {
      // Not FAILED: the job may still apply. `pending` stays; the next
      // command on this record, or 07e's repair, settles it.
      fail(
        "UNAVAILABLE",
        "The change was sent to the invoice but not confirmed yet. Try again shortly.",
      );
    }
    await completeTransition(
      ref,
      id,
      transitionId,
      outcome.kind === "applied"
        ? { applied: true, fields }
        : { applied: false, refused: true },
      outcome.kind === "applied" ? rule.to : null,
      caller,
      request,
    );
    // Status decides who reads it, in the same command (design 07 D4).
    await syncAfter(ref, chainIds(state, id), request);
    if (outcome.kind === "refused") fail(outcome.code, outcome.message);
    return output(caller, request, id, {}, true, ref);
  }

  /**
   * Dispatches one decision to the invoice document. A refusal is definite.
   * When the call fails without an answer, only a status that reached the
   * target is definite (applied); otherwise the outcome is unknown.
   */
  async function applyDecision(
    documentId: string,
    action: InvoiceAction,
    target: SubmissionStatus,
    request: BillingRequest,
  ): Promise<
    | { kind: "applied"; invoice?: InvoiceState }
    | { kind: "unknown" }
    | { kind: "refused"; code: BillingErrorCode; message: string }
  > {
    let outcomes: ActionOutcome[];
    try {
      outcomes = await documents.dispatchInvoice(
        documentId,
        [action],
        request,
        (jobId) => {
          // For repair's job status check (14 V1).
          sentJobs.set(action.id, [...(sentJobs.get(action.id) ?? []), jobId]);
        },
      );
    } catch (error) {
      // 14 V1: a FAILED job is final and stored nothing; with the same id
      // as an earlier job of this decision (V2), that one may have applied,
      // which `reconcile` settles.
      if (error instanceof InvoiceJobFailed) {
        return {
          kind: "refused",
          code: "UNAVAILABLE",
          message: "The invoice did not take the change. Try again.",
        };
      }
      options.onUnexpected?.(error);
      const state = await documents
        .readInvoice(documentId, request)
        .catch(() => null);
      return state?.status === target
        ? { kind: "applied", invoice: state }
        : { kind: "unknown" };
    }
    const refused = outcomes.find((outcome) => outcome.kind !== "applied");
    if (refused) {
      return {
        kind: "refused",
        code: "INVALID_STATE",
        message:
          refused.kind === "reducer-error"
            ? refusal(refused.message)
            : "This invoice cannot be changed that way. Reload to see where it stands.",
      };
    }
    return outcomes.length === 1 ? { kind: "applied" } : { kind: "unknown" };
  }

  /** The detail view: the record, its invoice document and, for a correction, the version it replaces. */
  async function detailOf(
    viewer: Viewer,
    ws: WorkspaceState,
    record: SubmissionRecord,
    request: BillingRequest,
  ): Promise<SubmissionDetail> {
    if (!record.documentId) return notFound();
    const invoice = await documents.readInvoice(record.documentId, request);
    // Only a caller who may open the previous version sees it (07d review H1).
    const previousRecord = readablePrevious(viewer, ws.submissions, record);
    let previous: DetailSources["previous"] = null;
    if (previousRecord) {
      const previousInvoice = previousRecord.documentId
        ? await documents
            .readInvoice(previousRecord.documentId, request)
            .catch((error: unknown) => {
              options.onUnexpected?.(error);
              return null;
            })
        : null;
      previous = {
        record: previousRecord,
        changes: previousInvoice
          ? invoiceChanges(
              {
                invoice: previousInvoice,
                evidence: evidenceOf(previousRecord),
              },
              { invoice, evidence: evidenceOf(record) },
            )
          : null,
      };
    }
    return detail(viewer, ws, record, { invoice, previous });
  }

  /**
   * The workspace plus the submission, when the caller may read it, or when
   * `actedOn`: the state the caller's own accepted change just produced.
   */
  async function output(
    caller: Caller,
    request: BillingRequest,
    id: string,
    extra: Partial<CommandOutput> = {},
    actedOn = false,
    knownRef?: WorkspaceRef,
  ): Promise<CommandOutput> {
    const ws = knownRef
      ? await readVerifiedWorkspace(caller, knownRef, request)
      : ((await loadWorkspace(caller, request))?.state ?? null);
    const viewer = viewerOf(caller, ws);
    const workspace = workspaceView(
      caller.driveId,
      ws,
      viewer,
      caller.hostAdmin,
    );
    const found = ws ? findRecord(ws.submissions, id) : null;
    if (
      !ws ||
      !found ||
      found.phase !== "PUBLISHED" ||
      !(actedOn || canView(viewer, ws.submissions, found))
    ) {
      return { ...extra, workspace };
    }
    return {
      ...extra,
      workspace,
      submission: await detailOf(viewer, ws, found, request),
    };
  }

  /**
   * Submit (design 07 D7): dry run → CLAIM_SUBMISSION (content-addressed id)
   * → create the protected invoice → ATTACH_INVOICE → the invoice actions in
   * one job, ISSUE last → PUBLISH_SUBMISSION. The same key and content
   * resumes a PUBLISHING record; other content is IDEMPOTENCY_CONFLICT.
   */
  async function submit(
    caller: Caller,
    command: Extract<Command, { type: "submit" }>,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    const loaded = await loadWorkspace(caller, request);
    const ws = loaded?.state ?? null;
    const viewer = viewerOf(caller, ws);
    const organization = ws?.organization;
    if (!loaded || !organization || organization.retired || !viewer.member)
      fail("FORBIDDEN", "You are not a member of this organization.");
    if (!has(viewer, "contributor"))
      fail("FORBIDDEN", "Only contributors can submit invoices.");
    if (!organization.active) fail("NOT_ACTIVE", "Billing is not active yet.");

    const invoice = invoiceSnapshot(command.invoice);
    const chosen = evidence(
      command.evidence,
      invoice.lineItems.map((l) => l.id),
    );
    const replaces = command.replaces ?? null;
    const changeNote = command.changeNote ?? null;
    const contentHash = createHash("sha256")
      .update(
        stableJson({
          invoice,
          evidence: chosen,
          replaces,
          changeNote: changeNote ?? undefined,
        }),
      )
      .digest("hex");
    // An unissuable invoice claims nothing.
    const expected = dryRunIssue(
      invoiceActions(invoice, chosen, now().toISOString().slice(0, 10)),
    );
    // Check the model-computed total, not a client-supplied price.
    receiptAmount(expected.totalPriceTaxIncl, "invoice.lineItems");
    const id = submissionRecordId(caller.address, command.submissionKey);
    const { ref } = loaded;
    await repairDue(caller, ref, loaded.state, request, id);

    return withLock(submitLocks, id, async () => {
      const fresh = await documents.readWorkspace(ref.workspaceId, request);
      const previous = findRecord(fresh.submissions, id);
      if (previous && previous.phase !== "ABANDONED") {
        if (previous.contentHash !== contentHash) {
          fail(
            "IDEMPOTENCY_CONFLICT",
            "This draft revision was already submitted with different content.",
          );
        }
        if (previous.phase === "PUBLISHED") {
          await syncChain(ref, id, request);
          return output(caller, request, id, { duplicate: true }, false, ref);
        }
      } else {
        // An own claim on this number whose publish stopped: while its job
        // may still land, say so; once stale, release it (07d review M3).
        let current = fresh;
        for (const other of fresh.submissions) {
          if (
            other.id === id ||
            other.phase !== "PUBLISHING" ||
            other.contributor.toLowerCase() !== caller.address ||
            other.invoiceNoKey !== invoice.invoiceNo.toLowerCase()
          ) {
            continue;
          }
          if (!isStale(other.updatedAt)) {
            fail(
              "UNAVAILABLE",
              "An earlier submission of this invoice is still being published. Try again shortly.",
            );
          }
          await abandon(
            caller,
            ref,
            other.id,
            request,
            "Released: its invoice job was lost and a new revision was submitted.",
          );
          current = await documents.readWorkspace(ref.workspaceId, request);
        }
        const claim = BillingWorkspace.actions.claimSubmission({
          id,
          submissionKey: command.submissionKey,
          contentHash,
          summary: {
            invoiceNo: invoice.invoiceNo,
            issuerName: invoice.issuer.name ?? null,
            currency: invoice.currency,
            total: expected.totalPriceTaxIncl,
          },
          evidence: chosen.map((e) => ({
            ref: e.ref,
            kind: e.kind,
            lineItemId: e.lineItemId ?? null,
            label: e.label,
          })),
          replaces,
          changeNote,
          maxIssued: options.maxIssuedPerContributor ?? 50,
          actor: caller.address,
          at: now().toISOString(),
        });
        // The reducer's refusal, without a refused operation in the history,
        // at the field the client sent (07d review L1).
        await asSubmitted(() => dryRunWorkspace(current, claim));
        const outcomes = await documents.dispatchWorkspace(
          ref.workspaceId,
          [claim],
          request,
        );
        await asSubmitted(() => assertActionsApplied(outcomes, 1));
      }
      const claimed = findRecord(
        (await documents.readWorkspace(ref.workspaceId, request)).submissions,
        id,
      );
      if (!claimed || claimed.contentHash !== contentHash) {
        return fail(
          "IDEMPOTENCY_CONFLICT",
          "This draft revision was already submitted with different content.",
        );
      }
      await publish(caller, ref, claimed, invoice, chosen, request);
      // The new version, and for a correction every earlier one (ADR 0007).
      await syncChain(ref, id, request);
      return output(caller, request, id, { duplicate: false }, false, ref);
    });
  }

  /**
   * Takes a PUBLISHING record to PUBLISHED, from wherever it stopped. Only
   * definite evidence abandons it (07d review M1, M3): a refused action in
   * the invoice job, whatever the document then shows, or a document that
   * is half built and stale. An outcome that is not known yet leaves the
   * record PUBLISHING with UNAVAILABLE, and the same key resumes it. An
   * abandoned record releases its number and replacement; its document
   * stays hidden (no grants, not in any list), and the same key starts over.
   */
  async function publish(
    caller: Caller,
    ref: WorkspaceRef,
    record: SubmissionRecord,
    invoice: SanitizedInvoice,
    chosen: Evidence[],
    request: BillingRequest,
  ): Promise<void> {
    if (record.phase === "PUBLISHED") return;
    // The issue date is the claim's, so a resumed publish builds the same list.
    const actions = invoiceActions(
      invoice,
      chosen,
      record.submittedAt.slice(0, 10),
    );
    const expected = dryRunIssue(actions);
    let documentId = record.documentId ?? null;
    // True when another replica's document won ATTACH: its job is theirs to send.
    let theirs = false;
    if (documentId === null) {
      // Named after the record, so 07e repair can find orphans (07d review L3).
      const created = await documents.createInvoice(
        ref.ledgerDriveId,
        `Invoice ${invoice.invoiceNo} · ${record.id}`,
        request,
      );
      const outcomes = await documents.dispatchWorkspace(
        ref.workspaceId,
        [
          BillingWorkspace.actions.attachInvoice({
            id: record.id,
            documentId: created,
            actor: caller.address,
            at: now().toISOString(),
          }),
        ],
        request,
      );
      documentId = created;
      if (outcomes.length !== 1 || outcomes[0].kind !== "applied") {
        // Another replica attached its own document first (07d review L2).
        const winner = findRecord(
          (await documents.readWorkspace(ref.workspaceId, request)).submissions,
          record.id,
        );
        if (!winner?.documentId || winner.documentId === created) {
          assertActionsApplied(outcomes, 1);
        }
        if (winner!.phase === "PUBLISHED") return;
        documentId = winner!.documentId!;
        theirs = true;
      }
    }

    const current = await documents.readInvoice(documentId, request);
    if (!issuedAsExpected(current, expected)) {
      if (untouched(current) && !theirs) {
        await sendInvoiceJob(
          caller,
          ref,
          record,
          documentId,
          actions,
          expected,
          request,
        );
      } else if (!untouched(current) && isStale(record.updatedAt)) {
        await abandon(caller, ref, record.id, request);
        fail(
          "UNAVAILABLE",
          "The invoice could not be published. Submit it again.",
        );
      } else {
        fail("UNAVAILABLE", STILL_PUBLISHING);
      }
    }

    // 07f: into review only once every file is readable through this invoice.
    const evidence = await checkEvidence(
      ref,
      record,
      request,
      (evidenceRef, signal) =>
        documents.statAttachment(documentId, evidenceRef, request, signal),
      { wait: true },
    );
    if (evidence === "pending") fail("EVIDENCE_PENDING", EVIDENCE_NOT_READY);
    if (evidence === "unavailable") fail("UNAVAILABLE", EVIDENCE_UNCHECKED);

    assertActionsApplied(
      await documents.dispatchWorkspace(
        ref.workspaceId,
        [
          BillingWorkspace.actions.publishSubmission({
            id: record.id,
            actor: caller.address,
            at: now().toISOString(),
          }),
        ],
        request,
      ),
      1,
    );
  }

  /** The invoice job of a publish; returns once the document is issued as dry-run. */
  async function sendInvoiceJob(
    caller: Caller,
    ref: WorkspaceRef,
    record: SubmissionRecord,
    documentId: string,
    actions: InvoiceAction[],
    expected: InvoiceState,
    request: BillingRequest,
  ): Promise<void> {
    let outcomes: ActionOutcome[] | null = null;
    try {
      outcomes = await documents.dispatchInvoice(documentId, actions, request);
    } catch (error) {
      options.onUnexpected?.(error);
    }
    if (outcomes) {
      const refused = outcomes.find((o) => o.kind !== "applied");
      if (!refused && outcomes.length === actions.length) return;
      // Every outcome must be `applied`; otherwise abandon, whatever the
      // document shows (07d review M1).
      const after = await documents
        .readInvoice(documentId, request)
        .catch(() => null);
      await abandon(caller, ref, record.id, request);
      if (
        refused?.kind === "reducer-error" &&
        !(after && issuedAsExpected(after, expected))
      ) {
        fail("INVALID_STATE", refusal(refused.message));
      }
      // Refused because an earlier, late job had already issued it.
      fail(
        "UNAVAILABLE",
        "The invoice could not be published. Submit it again.",
      );
    }
    // The answer was lost. Only a document issued exactly as dry-run is
    // definite; anything else may still be the job applying.
    const after = await documents
      .readInvoice(documentId, request)
      .catch(() => null);
    if (after && issuedAsExpected(after, expected)) return;
    fail(
      "UNAVAILABLE",
      "The invoice could not be published yet. Submit it again to finish.",
    );
  }

  /**
   * The evidence check (07f; design 07 D6 step 4). Grants the contributor
   * READ on the PUBLISHING document (D4, `readersOf`), then stats every ref
   * through it with `stat`, as the contributor, until all are `available`.
   * `pending`, AttachmentNotFound and AttachmentPending (bytes not sent yet,
   * or the reference index behind the invoice job, V4) are retried within
   * `evidenceWindowMs` when `wait` is set, then answer `pending`. Any other
   * failure answers `unavailable` at once: AttachmentAccessUnavailable and
   * AttachmentAccessFailed by name, as the docs ask (09-attachments/04), a
   * reader row that could not be written, or anything unknown. Only
   * `available` may lead to PUBLISH. No evidence: nothing is checked.
   * The window ends after `ceil(window / step) + 1` passes even if the clock
   * stands still, and no host call outlives what is left of it (07f review
   * L3); a call cut off that way counts as `pending`.
   */
  async function checkEvidence(
    ref: WorkspaceRef,
    record: SubmissionRecord,
    request: BillingRequest,
    stat: (ref: string, signal: AbortSignal) => Promise<{ status: string }>,
    { wait }: { wait: boolean },
  ): Promise<"available" | "pending" | "unavailable"> {
    const waiting = new Set(record.evidence.map((e) => e.ref));
    if (waiting.size === 0) return "available";
    const totals = await syncReaders(ref, [record.id], request);
    if (totals.errors > 0) return "unavailable";
    const fullWindow = options.evidenceWindowMs ?? EVIDENCE_WINDOW_MS;
    const step = Math.max(1, options.evidenceRetryMs ?? EVIDENCE_RETRY_MS);
    const window = wait ? fullWindow : 0;
    const deadline = now().getTime() + window;
    const passes = Math.ceil(window / step) + 1;
    for (let pass = 1; ; pass++) {
      // Without a wait (repair) one pass still gets the full window per call.
      const left = wait ? deadline - now().getTime() : fullWindow;
      const signal = AbortSignal.timeout(Math.max(1, left));
      for (const evidenceRef of [...waiting]) {
        let status: string;
        try {
          ({ status } = await stat(evidenceRef, signal));
        } catch (error) {
          const name = (error as { name?: unknown } | null)?.name;
          if (name === "AttachmentNotFound" || name === "AttachmentPending") {
            continue;
          }
          if (signal.aborted) return "pending";
          options.onUnexpected?.(error);
          return "unavailable";
        }
        if (status === "available") waiting.delete(evidenceRef);
      }
      if (waiting.size === 0) return "available";
      const remaining = deadline - now().getTime();
      if (remaining <= 0 || pass >= passes) return "pending";
      await sleep(Math.min(step, remaining));
    }
  }

  /**
   * Best effort: a record left PUBLISHING is hidden and resolved by a retry
   * or by repair (07e). The contributor's PUBLISHING row (07f) is revoked
   * before ABANDON_SUBMISSION, as every change that ends access (B10). When
   * it cannot be, the claim is not abandoned: it stays PUBLISHING, where the
   * row is still the contributor's, for a retry or repair to settle.
   */
  async function abandon(
    caller: Caller,
    ref: WorkspaceRef,
    id: string,
    request: BillingRequest,
    reason = "The invoice document could not be issued.",
  ): Promise<void> {
    const action = BillingWorkspace.actions.abandonSubmission({
      id,
      reason,
      actor: caller.address,
      at: now().toISOString(),
    });
    try {
      const state = await documents.readWorkspace(ref.workspaceId, request);
      await narrowBefore(ref, state, [action], [id]);
    } catch (error) {
      // narrowBefore reported its own cause.
      if (!(error instanceof BillingFailure)) options.onUnexpected?.(error);
      return;
    }
    try {
      assertActionsApplied(
        await documents.dispatchWorkspace(ref.workspaceId, [action], request),
        1,
      );
    } catch (error) {
      options.onUnexpected?.(error);
    }
    // An ABANDONED record has no readers (07e review L5); never throws.
    await syncReaders(ref, [id], request);
  }

  // -------------------------------------------------------------------------
  // 07e: host readers and repair.

  /** billing-api's rows: granted by K, and by earlier billing keys (rotation). */
  async function granter(): Promise<ReaderGranter> {
    const { signer, hostDid } = await billingSignerWithHost();
    const managed = (await options.managedGranters?.(hostDid)) ?? [];
    return { marker: signer.did, managed: [signer.did, ...managed] };
  }

  /** Ids of every record in the correction chain of `id`. */
  function chainIds(state: WorkspaceState, id: string): string[] {
    const record = findRecord(state.submissions, id);
    return record ? chainOf(state.submissions, record).map((r) => r.id) : [];
  }

  /** Record ids already reported as needing an operator, so each is logged once. */
  const reportedRepairs = new Set<string>();

  function reportNeedsRepair(id: string, status: string, cause: unknown) {
    if (reportedRepairs.has(id)) return;
    reportedRepairs.add(id);
    options.onUnexpected?.(
      new Error(
        `Submission ${id} needs an operator: its invoice is ${status} and the registry refuses to record that (${cause instanceof Error ? cause.message : String(cause)}).`,
      ),
    );
  }

  type ReaderTotals = {
    documents: number;
    granted: number;
    revoked: number;
    foreign: number;
    /** Rows an earlier billing key granted, moved or revoked (07e review L4). */
    legacy: number;
    errors: number;
    /** Failures that may have left a READ row that should be gone (M3). */
    removalErrors: number;
    /** App drives that hold documents: READ only revoked there, never granted (23b M1). */
    notEmpty: number;
  };

  const noTotals = (): ReaderTotals => ({
    documents: 0,
    granted: 0,
    revoked: 0,
    foreign: 0,
    legacy: 0,
    errors: 0,
    removalErrors: 0,
    notEmpty: 0,
  });

  /**
   * One sweep's work bound (07e review M4): host reads left, and what was
   * left over for the next sweep.
   */
  type SweepPass = { budget: number; deferred: number };

  /**
   * Documents whose READ rows this process last found or made right, with
   * the readers they had and when (and `orphan:`/`drift:` checks). The sweep
   * skips them while nothing changed and the check is younger than
   * `sweepRecheckMs`. Per process, like `driftFlags` and `reportedRepairs`:
   * another replica or a restart checks again, which is safe because every
   * check is idempotent; reports repeat once per process (07e review L7).
   */
  const verified = new Map<string, { key: string; at: number }>();

  function checkedRecently(id: string, key: string): boolean {
    const entry = verified.get(id);
    return (
      entry?.key === key &&
      now().getTime() - entry.at < (options.sweepRecheckMs ?? 3_600_000)
    );
  }

  /** Takes one unit of the sweep's budget; false (and counted) when none is left. */
  function spend(pass: SweepPass | undefined): boolean {
    if (!pass) return true;
    if (pass.budget <= 0) {
      pass.deferred += 1;
      return false;
    }
    pass.budget -= 1;
    return true;
  }

  /**
   * The members the host refuses app-drive READ (14 L6): billing-api serves
   * them only their own submissions (ADR 0008), so `readersOf` drops them
   * from everything else. Throws when the host cannot answer.
   */
  async function withoutDriveRead(
    state: WorkspaceState,
  ): Promise<ReadonlySet<string>> {
    const appDriveId = state.organization?.appDriveId;
    if (!appDriveId) return new Set();
    const addresses = state.members.map((m) => m.address.toLowerCase());
    const allowed = await documents.canReadDrive(appDriveId, addresses);
    return new Set(addresses.filter((_, index) => !allowed[index]));
  }

  /**
   * Makes the host READ rows of the given records' invoice documents (all
   * when `ids` is null) match `readersOf` on a fresh workspace read. Then it
   * reads again and redoes the documents whose readers moved meanwhile, so a
   * sync computed from an older state (another command, replica or the
   * sweep) does not stand. Never throws: failures are counted, and
   * `removalErrors` tells the caller a revocation may not have happened.
   * With `pass` (the sweep), documents checked recently with the same
   * readers are skipped and the rest spend the pass's budget.
   */
  async function syncReaders(
    ref: WorkspaceRef,
    ids: readonly string[] | null,
    request: BillingRequest,
    optionsForSync: {
      pass?: SweepPass;
      appDriveId?: string;
      since?: WorkspaceState;
      granter?: ReaderGranter;
    } = {},
  ): Promise<ReaderTotals> {
    const { pass, appDriveId, since } = optionsForSync;
    // Records as `since` held them: any other record (new or changed since)
    // is synced as well (C4).
    const seenBefore = since
      ? new Map(since.submissions.map((s) => [s.id, JSON.stringify(s)]))
      : null;
    const totals = noTotals();
    let by: ReaderGranter;
    let state: WorkspaceState;
    try {
      by = optionsForSync.granter ?? (await granter());
      state = await documents.readWorkspace(ref.workspaceId, request);
    } catch (error) {
      options.onUnexpected?.(error);
      totals.errors += 1;
      totals.removalErrors += 1;
      return totals;
    }
    const applyRows = async (
      documentId: string,
      readers: string[],
      key: string,
      budgeted = true,
    ) => {
      if (pass && checkedRecently(documentId, key)) return;
      if (budgeted && !spend(pass)) return;
      try {
        const change = await documents.setReaders(documentId, readers, by);
        totals.documents += 1;
        totals.granted += change.granted.length;
        totals.revoked += change.revoked.length;
        totals.foreign += change.foreign.length;
        totals.legacy += change.legacy.length;
        verified.set(documentId, { key, at: now().getTime() });
      } catch (error) {
        verified.delete(documentId);
        options.onUnexpected?.(error);
        totals.errors += 1;
        if (error instanceof AccessRemovalFailed) totals.removalErrors += 1;
      }
    };
    // Only bootstrap, directory saves and the sweep manage the drive.
    // Grant before asking the host who can read invoices. Repeat on the
    // second read if a directory save on another replica raced this pass.
    // The drive is outside the sweep's budget, so that repeat, which revokes
    // a member removed meanwhile, always runs (23b L1).
    let driveKey: string | undefined;
    const syncDrive = async () => {
      if (!appDriveId) return;
      const org = state.organization;
      if (
        !org ||
        org.appDriveId !== appDriveId ||
        org.ledgerDriveId !== ref.ledgerDriveId ||
        org.retired
      ) {
        throw new Error("Cannot verify the app drive for this workspace.");
      }
      const members = state.members.map((m) => m.address.toLowerCase()).sort();
      const key = members.join(",");
      if (key === driveKey) return;
      driveKey = key;
      if (await documents.hasChildren(appDriveId)) {
        await revokeOnly(appDriveId, members);
        return;
      }
      await applyRows(appDriveId, members, key, false);
    };
    /**
     * 23b M1: READ on a drive that holds documents is READ on all of them,
     * so grant nobody there; still revoke managed rows of non-members.
     * Reported (once per sync) for the operator to move the documents out.
     */
    const revokeOnly = async (appDriveId: string, members: string[]) => {
      verified.delete(appDriveId);
      if (totals.notEmpty === 0) {
        totals.notEmpty = 1;
        options.onUnexpected?.(
          new Error(
            `APP_DRIVE_NOT_EMPTY: app drive ${appDriveId} holds documents. Billing grants no app-drive READ until they are moved out.`,
          ),
        );
      }
      try {
        const gone = (await documents.managedReaders(appDriveId, by)).filter(
          (address) => !members.includes(address),
        );
        if (gone.length === 0) return;
        const change = await documents.revokeReaders(appDriveId, gone, by);
        totals.documents += 1;
        totals.revoked += change.revoked.length;
        totals.foreign += change.foreign.length;
        totals.legacy += change.legacy.length;
      } catch (error) {
        options.onUnexpected?.(error);
        totals.errors += 1;
        totals.removalErrors += 1;
      }
    };
    let lacking: ReadonlySet<string>;
    try {
      await syncDrive();
      lacking = await withoutDriveRead(state);
    } catch (error) {
      options.onUnexpected?.(error);
      totals.errors += 1;
      totals.removalErrors += 1;
      return totals;
    }
    const idSet = ids === null ? null : new Set(ids);
    const inScope = (s: SubmissionRecord) =>
      s.documentId != null &&
      (idSet === null ||
        idSet.has(s.id) ||
        (seenBefore !== null && seenBefore.get(s.id) !== JSON.stringify(s)));
    /** The readers each record had when it was considered. */
    const considered = new Map<string, string>();
    const apply = async (records: readonly SubmissionRecord[]) => {
      const ctx = createReadersContext(state);
      for (const record of records) {
        const documentId = record.documentId!;
        const readers = readersOf(state, record, lacking, ctx);
        const key = readers.join(",");
        considered.set(record.id, key);
        await applyRows(documentId, readers, key);
      }
    };
    await apply(state.submissions.filter(inScope));
    // During an idle background sweep where pass 1 wrote nothing and had no
    // errors, no stale grant could have been written, so skip the redundant
    // second workspace read, drive-read check, and full submission scan.
    if (pass && totals.documents === 0 && totals.errors === 0) {
      return totals;
    }
    try {
      state = await documents.readWorkspace(ref.workspaceId, request);
      await syncDrive();
      lacking = await withoutDriveRead(state);
    } catch (error) {
      options.onUnexpected?.(error);
      totals.errors += 1;
      totals.removalErrors += 1;
      return totals;
    }
    const secondCtx = createReadersContext(state);
    await apply(
      state.submissions.filter(
        (s) =>
          inScope(s) &&
          considered.get(s.id) !==
            readersOf(state, s, lacking, secondCtx).join(","),
      ),
    );
    return totals;
  }

  /**
   * Revokes, before `actions` change the workspace, every READ that the state
   * after them takes away (07e review M3): each changing record's rows
   * become the readers both states admit, and grants wait for the sync after
   * the write. Returns the ids whose readers change (all records when `ids`
   * is null), so the sync after the write touches only those (M4). A failed
   * revocation refuses the command before anything is written. Actions the
   * reducer refuses on this state change nothing here; their dispatch is
   * refused too.
   */
  async function narrowBefore(
    ref: WorkspaceRef,
    state: WorkspaceState,
    actions: WorkspaceAction[],
    ids: readonly string[] | null,
    preview?: WorkspaceState,
  ): Promise<string[]> {
    let next: WorkspaceState;
    if (preview) {
      next = preview;
    } else {
      try {
        next = dryRunWorkspace(state, ...actions);
      } catch {
        return [];
      }
    }
    const changed: string[] = [];
    let by: ReaderGranter | null = null;
    let lacking: ReadonlySet<string>;
    try {
      lacking = await withoutDriveRead(state);
    } catch (error) {
      options.onUnexpected?.(error);
      return fail("UNAVAILABLE", ACCESS_NOT_REMOVED);
    }
    const idSet = ids === null ? null : new Set(ids);
    const beforeCtx = createReadersContext(state);
    const afterCtx = createReadersContext(next);
    for (const record of state.submissions) {
      if (!record.documentId || (idSet !== null && !idSet.has(record.id))) {
        continue;
      }
      // Direct grants made before an app-drive revocation can still exist.
      const before = readersOf(state, record, undefined, beforeCtx);
      const later = afterCtx.byId.get(record.id) ?? null;
      const after = later ? readersOf(next, later, lacking, afterCtx) : [];
      if (before.join(",") === after.join(",")) continue;
      changed.push(record.id);
      const keep = before.filter((address) => after.includes(address));
      if (keep.length === before.length) continue;
      try {
        by ??= await granter();
        await documents.setReaders(record.documentId, keep, by);
        verified.delete(record.documentId);
      } catch (error) {
        options.onUnexpected?.(error);
        fail("UNAVAILABLE", ACCESS_NOT_REMOVED);
      }
    }
    return changed;
  }

  /**
   * The readers of `ids` after a write, and of every record that is not as
   * `since` held it (C4); a revocation that did not finish is not OK (M3).
   */
  async function syncAfter(
    ref: WorkspaceRef,
    ids: readonly string[],
    request: BillingRequest,
    appDriveId?: string,
    since?: WorkspaceState,
  ): Promise<void> {
    if (ids.length === 0 && !appDriveId && !since) return;
    const totals = await syncReaders(ref, ids, request, { appDriveId, since });
    if (totals.removalErrors > 0) fail("UNAVAILABLE", ACCESS_REMOVAL_PENDING);
  }

  /**
   * The registry fields a published document must show to be the one this
   * claim built (07d comment item 3): number, issuer, currency, total and
   * exactly the claimed evidence. Repair has no submitted content to dry-run,
   * so tags and party details beyond the issuer name are not compared.
   */
  function matchesClaim(record: SubmissionRecord, invoice: InvoiceState) {
    const key = (kind: string, lineItemId: string | null, ref: string) =>
      `${kind}|${lineItemId ?? ""}|${ref}`;
    const shown = [
      ...(invoice.baseInvoice
        ? [key("baseInvoice", null, invoice.baseInvoice)]
        : []),
      ...(invoice.timeTrackingReport
        ? [key("timeTrackingReport", null, invoice.timeTrackingReport)]
        : []),
      ...invoice.lineItems.flatMap((item) =>
        item.receipts.map((receipt) => key("receipt", item.id, receipt)),
      ),
    ].sort();
    const claimed = record.evidence
      .map((e) => key(e.kind, e.lineItemId ?? null, e.ref))
      .sort();
    return (
      invoice.status === "ISSUED" &&
      invoice.invoiceNo === record.summary.invoiceNo &&
      (invoice.issuer.name ?? null) === (record.summary.issuerName ?? null) &&
      invoice.currency === record.summary.currency &&
      invoice.totalPriceTaxIncl === record.summary.total &&
      shown.join("\n") === claimed.join("\n")
    );
  }

  /**
   * A PUBLISHING claim nobody retried, once stale (07d comment item 3): no
   * document, an untouched or half-built one → ABANDON; ISSUED and matching
   * the claim with its evidence readable as the contributor (07f) →
   * PUBLISH; ISSUED but not verifiable, its evidence still pending, or the
   * host unable to decide on it → ABANDON only after the attachment
   * reservation lifetime (design 07 D7; 07f review M1). A same-key submit in
   * this process holds the record's lock and is left alone; across replicas
   * the reducers decide (PUBLISH and ABANDON each refuse the other's
   * result). Answers `waiting` when the claim was left as it was, so
   * `repairDue` backs it off.
   */
  async function repairPublishing(
    caller: Caller,
    ref: WorkspaceRef,
    id: string,
    request: BillingRequest,
  ): Promise<"done" | "waiting" | "busy"> {
    if (submitLocks.has(id)) return "busy";
    return withLock(submitLocks, id, async () => {
      const record = findRecord(
        (await documents.readWorkspace(ref.workspaceId, request)).submissions,
        id,
      );
      if (record?.phase !== "PUBLISHING" || !isStale(record.updatedAt)) {
        return "done";
      }
      if (record.documentId == null) {
        await abandon(caller, ref, id, request, RELEASED_BY_REPAIR);
        return "done";
      }
      const documentId = record.documentId;
      const invoice = await documents.readInvoice(documentId, request);
      if (invoice.status !== "ISSUED") {
        await abandon(caller, ref, id, request, RELEASED_BY_REPAIR);
        return "done";
      }
      // A failed evidence check never publishes (07f). Repair checks once,
      // as the contributor whose files they are: the same host rule as
      // their own retry, which this command's caller cannot stand in for.
      // The subject is the contributor's address alone (memberSubject).
      const evidence = matchesClaim(record, invoice)
        ? await checkEvidence(
            ref,
            record,
            request,
            (evidenceRef, signal) =>
              documents.statAttachmentAs(
                documentId,
                evidenceRef,
                record.contributor,
                signal,
              ),
            { wait: false },
          )
        : "mismatch";
      if (evidence === "available") {
        assertActionsApplied(
          await documents.dispatchWorkspace(
            ref.workspaceId,
            [
              BillingWorkspace.actions.publishSubmission({
                id,
                actor: caller.address,
                at: now().toISOString(),
              }),
            ],
            request,
          ),
          1,
        );
        return "done";
      }
      const reservationMs = options.attachmentReservationMs ?? 86_400_000;
      if (now().getTime() - Date.parse(record.updatedAt) > reservationMs) {
        await abandon(caller, ref, id, request, RELEASED_BY_REPAIR);
        return "done";
      }
      return "waiting";
    });
  }

  /**
   * Records whose last repair left them as they were (or threw), by
   * `workspaceId/id`, with the time they are due again (07f review M1).
   * Per process; a record backing off takes no `repairsPerCommand` slot.
   */
  const repairBackoff = new Map<string, number>();
  const backoffKey = (ref: WorkspaceRef, id: string) =>
    `${ref.workspaceId}/${id}`;
  const backingOff = (ref: WorkspaceRef, id: string) => {
    const until = repairBackoff.get(backoffKey(ref, id));
    if (until === undefined) return false;
    if (now().getTime() < until) return true;
    repairBackoff.delete(backoffKey(ref, id));
    return false;
  };

  /** Records the sweep found drifting from their invoice, by workspace, for the next command. */
  const driftFlags = new Map<string, Set<string>>();

  /**
   * The 07e repair before a command (07d comment items 1-3): records of the
   * workspace with a stale decision in flight, a stale PUBLISHING claim, or
   * a mirror the sweep found drifting are resolved from their invoice
   * document, whichever record the command touches (but `except`, the
   * record the command resolves itself). At most `repairsPerCommand`
   * (default 5), oldest first; the rest wait for the next command (07e
   * review M4). Runs only for a current member whose command already passed
   * its role check (L1), and the repair's operations name that member as
   * `actor`: the member whose command triggered it, while each event keeps
   * the decision's own actor. Mutations only; never throws. Returns the
   * workspace as it is afterwards.
   */
  async function repairDue(
    caller: Caller,
    ref: WorkspaceRef,
    state: WorkspaceState,
    request: BillingRequest,
    except: string | null = null,
  ): Promise<WorkspaceState> {
    if (!caller.canWrite || !viewerOf(caller, state).member) return state;
    return (await repairRecords(() => caller, ref, state, request, except))
      .state;
  }

  /**
   * The repair `repairDue` runs (07e), for any `actorOf`: the member whose
   * command triggered it, or, in the background sweep of an idle
   * organization (ADR 0018), the member who started each step. Returns the
   * workspace afterwards and the ids of the records a repair changed.
   * Never throws.
   */
  async function repairRecords(
    actorOf: (record: SubmissionRecord) => Caller,
    ref: WorkspaceRef,
    state: WorkspaceState,
    request: BillingRequest,
    except: string | null = null,
  ): Promise<{ state: WorkspaceState; repaired: string[] }> {
    const flagged = driftFlags.get(ref.workspaceId);
    const since = (s: SubmissionRecord) =>
      Date.parse(s.pending?.at ?? s.updatedAt);
    // The command's own record is resolved by the command itself, as in 07d.
    const due = state.submissions
      .filter(
        (s) =>
          s.id !== except &&
          ((s.pending != null && isStale(s.pending.at)) ||
            (s.phase === "PUBLISHING" && isStale(s.updatedAt)) ||
            flagged?.has(s.id)) &&
          !backingOff(ref, s.id),
      )
      .sort((a, b) => since(a) - since(b))
      .slice(0, Math.max(0, options.repairsPerCommand ?? 5));
    if (due.length === 0) return { state, repaired: [] };
    const published: string[] = [];
    const backoffMs = options.repairBackoffMs ?? 600_000;
    for (const record of due) {
      flagged?.delete(record.id);
      const caller = actorOf(record);
      try {
        if (record.phase === "PUBLISHING") {
          const outcome = await repairPublishing(
            caller,
            ref,
            record.id,
            request,
          );
          if (outcome === "waiting") {
            repairBackoff.set(
              backoffKey(ref, record.id),
              now().getTime() + backoffMs,
            );
          } else if (outcome === "done") {
            repairBackoff.delete(backoffKey(ref, record.id));
          }
          published.push(record.id);
        } else if (record.phase === "PUBLISHED" && record.documentId) {
          // Fresh, as an earlier repair or another replica may have moved it.
          const current = await documents.readWorkspace(
            ref.workspaceId,
            request,
          );
          const latest = findRecord(current.submissions, record.id);
          if (latest) {
            const invoice = await documents.readInvoice(
              record.documentId,
              request,
            );
            // Syncs the chain's readers itself when it writes.
            await reconcile(
              caller,
              ref,
              current,
              latest,
              invoice,
              request,
              "repair",
            );
          }
        }
      } catch (error) {
        // A repair that keeps failing backs off too (07f review M1).
        repairBackoff.set(
          backoffKey(ref, record.id),
          now().getTime() + backoffMs,
        );
        options.onUnexpected?.(error);
      }
    }
    if (flagged?.size === 0) driftFlags.delete(ref.workspaceId);
    try {
      const fresh = await documents.readWorkspace(ref.workspaceId, request);
      // A claim repair published gains its readers (ABANDON leaves none).
      const chains = new Set(published.flatMap((id) => chainIds(fresh, id)));
      if (chains.size > 0) await syncReaders(ref, [...chains], request);
      // Repaired: the record is no longer as the repair found it.
      const repaired = due
        .filter(
          (record) =>
            stableJson(findRecord(fresh.submissions, record.id)) !==
            stableJson(record),
        )
        .map((record) => record.id);
      if (repaired.length > 0 && fresh.organization?.appDriveId) {
        live.notifyDrive(fresh.organization.appDriveId);
      }
      return { state: fresh, repaired };
    } catch (error) {
      options.onUnexpected?.(error);
      return { state, repaired: [] };
    }
  }

  /**
   * The member who started a record's interrupted step, as the actor of its
   * background repair (ADR 0018): the decision's own actor for a decision
   * in flight or a failed one, else the contributor of a publishing claim.
   * Only the repair operation names them; it decides nothing for them.
   */
  function startedBy(appDriveId: string, record: SubmissionRecord): Caller {
    return {
      address:
        record.pending?.actor ?? record.failed?.actor ?? record.contributor,
      driveId: appDriveId,
      hostAdmin: false,
      canWrite: true,
    };
  }

  /** The readers of every version in `id`'s correction chain (07e), from a fresh read. */
  /**
   * Runs the workspace write that follows a `narrowBefore`; when it fails,
   * gives the chain of `id` back the readers a fresh read admits, then
   * rethrows (C13), as `decide` does for a lost BEGIN.
   */
  async function restoringOnFailure(
    ref: WorkspaceRef,
    id: string,
    request: BillingRequest,
    write: () => Promise<void>,
  ): Promise<void> {
    try {
      await write();
    } catch (error) {
      await syncChain(ref, id, request);
      throw error;
    }
  }

  async function syncChain(
    ref: WorkspaceRef,
    id: string,
    request: BillingRequest,
  ): Promise<void> {
    try {
      const state = await documents.readWorkspace(ref.workspaceId, request);
      await syncReaders(ref, chainIds(state, id), request);
    } catch (error) {
      options.onUnexpected?.(error);
    }
  }

  type SweepReport = Omit<ReaderTotals, "removalErrors"> & {
    workspaces: number;
    /** Records with an interrupted step this sweep found (07d comment items 1-3). */
    due: number;
    /** Of those, records the sweep's own repair changed (ADR 0018). */
    repaired: number;
    /** Checks left for the next sweep by `sweepBudget` (07e review M4). */
    deferred: number;
    /** `due` and `repaired` for each workspace where either is not zero. */
    repairs: WorkspaceRepairs[];
  };

  /**
   * The background sweep (design 07 D4 "once in onSetup", D7; 07e). Runs
   * outside any request, as the host. A subgraph has no document write
   * client there (06-subgraphs/03 "Share code between resolvers and setup";
   * 07e fix pass M6), so it writes documents only through `repair`, the
   * processor's dispatch (ADR 0018). For each trusted workspace it makes
   * every record's readers match, strips billing-api rows from ledger
   * documents no record references (orphans) and from the ledger and
   * workspace, and flags records whose last decision FAILED but whose
   * invoice moved after all. With `repair` it then repairs the records it
   * found due, as the next command on that workspace would; without it they
   * wait for that command. Bounded by `sweepBudget`;
   * documents checked within `sweepRecheckMs` with the same readers are
   * skipped (07e review M4).
   */
  async function sweep(
    sweepOptions: {
      /**
       * A request whose clients can write documents outside any caller's
       * command: the Switchboard's processor dispatch (ADR 0018). With it,
       * the sweep also repairs every record it finds due, as `repairDue`
       * would before a member's command; without it, it only reports them.
       */
      repair?: BillingRequest;
    } = {},
  ): Promise<SweepReport> {
    const request: BillingRequest = {};
    const pass: SweepPass = {
      budget: Math.max(0, options.sweepBudget ?? 500),
      deferred: 0,
    };
    const report: SweepReport = {
      workspaces: 0,
      due: 0,
      documents: 0,
      granted: 0,
      revoked: 0,
      foreign: 0,
      legacy: 0,
      errors: 0,
      notEmpty: 0,
      repaired: 0,
      deferred: 0,
      repairs: [],
    };
    const add = (totals: ReaderTotals) => {
      report.documents += totals.documents;
      report.granted += totals.granted;
      report.revoked += totals.revoked;
      report.foreign += totals.foreign;
      report.legacy += totals.legacy;
      report.errors += totals.errors;
      report.notEmpty += totals.notEmpty;
    };
    let by: ReaderGranter;
    let drives: string[];
    try {
      by = await granter();
      drives = await documents.listAppDrives();
    } catch (error) {
      options.onUnexpected?.(error);
      report.errors += 1;
      return report;
    }
    const referencedBy = (state: WorkspaceState) =>
      new Set(
        state.submissions
          .map((s) => s.documentId)
          .filter((id): id is string => id != null),
      );
    for (const appDriveId of drives) {
      try {
        const lookup = await documents.findWorkspace(appDriveId, by.managed);
        if (
          lookup.kind === "unavailable" &&
          lookup.reason === "WORKSPACE_UNSAFE"
        ) {
          // Not swept, and not a lag: counted so the operator looks (16 H1).
          report.errors += 1;
          options.onUnexpected?.(
            new Error(
              `WORKSPACE_UNSAFE: workspace ${lookup.workspaceId} of drive ${appDriveId}: ${lookup.detail}.`,
            ),
          );
        }
        if (lookup.kind !== "found") continue;
        const ref = lookup.workspace;
        report.workspaces += 1;
        add(
          await withDriveLock(
            appDriveId,
            () =>
              syncReaders(ref, null, request, {
                pass,
                appDriveId,
                granter: by,
              }),
            "sweep",
          ),
        );

        // Orphans (07e review M2): the workspace is read after the ledger
        // list, and again after the rows, before anything is revoked. A grant
        // on a document comes only after its record's ATTACH, so a document
        // that held a billing row when its rows were read and is still
        // unreferenced on the later read is no record's document; only the
        // users seen on that first read are revoked, each if still managed.
        const listed = [
          ref.ledgerDriveId,
          ref.workspaceId,
          ...(await documents.listLedger(ref.ledgerDriveId)),
        ];
        let state = await documents.readWorkspace(ref.workspaceId, request);
        const referenced = referencedBy(state);
        const candidates: { id: string; users: string[] }[] = [];
        for (const id of listed) {
          if (referenced.has(id) || checkedRecently(`orphan:${id}`, "")) {
            continue;
          }
          if (!spend(pass)) continue;
          try {
            const users = await documents.managedReaders(id, by);
            if (users.length > 0) candidates.push({ id, users });
            else verified.set(`orphan:${id}`, { key: "", at: now().getTime() });
          } catch (error) {
            options.onUnexpected?.(error);
            report.errors += 1;
          }
        }
        if (candidates.length > 0) {
          state = await documents.readWorkspace(ref.workspaceId, request);
          const still = referencedBy(state);
          for (const { id, users } of candidates) {
            if (still.has(id)) continue;
            try {
              const change = await documents.revokeReaders(id, users, by);
              report.documents += 1;
              report.revoked += change.revoked.length;
              report.foreign += change.foreign.length;
              report.legacy += change.legacy.length;
              verified.set(`orphan:${id}`, { key: "", at: now().getTime() });
            } catch (error) {
              options.onUnexpected?.(error);
              report.errors += 1;
            }
          }
        }

        // Drift: only a decision that completed FAILED can see its invoice
        // job apply afterwards (07e review H1), so only those are read; a
        // held one whose jobs can no longer apply is flagged too (14 V1).
        const flags = driftFlags.get(ref.workspaceId) ?? new Set<string>();
        let due = 0;
        for (const record of state.submissions) {
          if (
            (record.pending != null && isStale(record.pending.at)) ||
            (record.phase === "PUBLISHING" && isStale(record.updatedAt))
          ) {
            due += 1;
            continue;
          }
          const late = record.failed;
          if (
            !late ||
            record.phase !== "PUBLISHED" ||
            record.pending != null ||
            record.documentId == null
          ) {
            flags.delete(record.id);
            continue;
          }
          const key = `${late.transitionId}|${record.status}`;
          if (checkedRecently(`drift:${record.id}`, key)) continue;
          if (!spend(pass)) continue;
          try {
            const invoice = await documents.readInvoice(
              record.documentId,
              request,
            );
            if (invoice.status !== record.status) {
              flags.add(record.id);
            } else {
              // 14 V1: a hold no job can end any more is cleared by the
              // next member command's repair; one that may still end is
              // logged and checked again by the next sweep.
              const verdict = await heldVerdict(
                record.documentId,
                late,
                request,
              );
              if (verdict === "dead") {
                flags.add(record.id);
              } else {
                flags.delete(record.id);
                if (verdict === "live") {
                  reportHeld(record.id, late);
                } else {
                  verified.set(`drift:${record.id}`, {
                    key,
                    at: now().getTime(),
                  });
                }
              }
            }
          } catch (error) {
            options.onUnexpected?.(error);
            report.errors += 1;
          }
        }
        due += flags.size;
        if (flags.size > 0) driftFlags.set(ref.workspaceId, flags);
        else driftFlags.delete(ref.workspaceId);
        report.due += due;
        let repaired = 0;
        if (due > 0 && sweepOptions.repair) {
          // ADR 0018: an idle organization is repaired here, as a member's
          // command would repair it, holding the drive as the sweep does
          // (ticket 23) so no access change runs between its steps.
          const write = sweepOptions.repair;
          const found = state;
          try {
            repaired = (
              await withDriveLock(
                appDriveId,
                () =>
                  repairRecords(
                    (record) => startedBy(appDriveId, record),
                    ref,
                    found,
                    write,
                  ),
                "sweep",
              )
            ).repaired.length;
          } catch (error) {
            // The drive stayed busy past the lock timeout: the next sweep.
            options.onUnexpected?.(error);
            report.errors += 1;
          }
          report.repaired += repaired;
        }
        if (due > 0 || repaired > 0) {
          report.repairs.push({
            appDriveId,
            workspaceId: ref.workspaceId,
            due,
            repaired,
          });
        }
      } catch (error) {
        options.onUnexpected?.(error);
        report.errors += 1;
      }
    }
    report.deferred = pass.deferred;
    return report;
  }
  const ownPublishedSubmissions = (ws: WorkspaceState, address: string) =>
    ws.submissions.filter(
      (s) =>
        s.phase === "PUBLISHED" &&
        s.contributor.toLowerCase() === address.toLowerCase(),
    );

  return {
    /** `billingWorkspace`; throws a GraphQLError on failure. */
    workspace: (
      args: { driveId: string },
      request: BillingRequest,
      host: BillingHost,
    ): Promise<Workspace> =>
      asGraphQL(
        async () =>
          workspaceFor(
            await authorize(args.driveId, request, host, false),
            request,
          ),
        options.onUnexpected,
      ),
    /**
     * A `billing<Command>` mutation; `command` is `{ type, ...input }`, still
     * validated here (GraphQL checks only its shape). Throws a GraphQLError
     * on failure.
     */
    command: (
      args: { driveId: string; command: unknown },
      request: BillingRequest,
      host: BillingHost,
    ): Promise<CommandOutput> =>
      asGraphQL(async () => {
        const caller = await authorize(args.driveId, request, host, true);
        const parsed = parseCommand(args.command);
        const output = await run(caller, parsed, request);
        if (
          parsed.type !== "getSubmission" &&
          parsed.type !== "directoryHistory" &&
          !(parsed.type === "submit" && output.duplicate === true)
        ) {
          live.notifyDrive(caller.driveId);
        }
        return output;
      }, options.onUnexpected),
    /**
     * `billingChanged`: opens a data-free live change stream for a current
     * member (any role) or former member (ADR 0008, ADR 0023). Re-checks
     * membership before every event and ends the stream on removal.
     */
    subscribe: (
      args: { driveId: string },
      request: BillingRequest,
      host: BillingHost,
    ): Promise<AsyncIterable<BillingChangeEvent>> =>
      asGraphQL(async () => {
        const caller = await authorize(args.driveId, request, host, false);
        const loaded = await loadWorkspace(caller, request);
        const ws = loaded?.state ?? null;
        const liveOrg =
          ws?.organization && !ws.organization.retired ? ws : null;
        const isMember =
          liveOrg !== null && viewerOf(caller, liveOrg).member !== null;
        const isFormer =
          liveOrg !== null &&
          !isMember &&
          ownPublishedSubmissions(liveOrg, caller.address).length > 0;
        if (!loaded || !liveOrg || (!isMember && !isFormer)) {
          fail("FORBIDDEN", "You do not have access to this drive.");
        }
        let lastFormerDigest = isFormer
          ? stableJson(ownPublishedSubmissions(liveOrg, caller.address))
          : null;
        return live.open({
          driveId: caller.driveId,
          callerAddress: caller.address,
          workspaceId: loaded.ref.workspaceId,
          ledgerDriveId: loaded.ref.ledgerDriveId,
          checkBeforeEmit: async (once) => {
            if (isMember) {
              try {
                await host.assertCanRead(caller.driveId, request);
              } catch (error) {
                if (isDenial(error)) return { allowed: false };
                options.onUnexpected?.(error);
                return { allowed: true, emit: false };
              }
            }
            let fresh: Awaited<ReturnType<typeof loadWorkspace>>;
            try {
              fresh = await once(() =>
                loadWorkspace(
                  {
                    address: caller.address,
                    driveId: caller.driveId,
                    hostAdmin: false,
                    canWrite: false,
                  },
                  request,
                ),
              );
            } catch (error) {
              if (
                error instanceof BillingFailure &&
                error.code === "FORBIDDEN"
              ) {
                return { allowed: false };
              }
              options.onUnexpected?.(error);
              return { allowed: true, emit: false };
            }
            const freshWs = fresh?.state ?? null;
            const freshOrg =
              freshWs?.organization && !freshWs.organization.retired
                ? freshWs
                : null;
            if (!freshOrg) return { allowed: false };
            if (isMember) {
              return viewerOf(caller, freshOrg).member !== null
                ? { allowed: true, emit: true }
                : { allowed: false };
            }
            const own = ownPublishedSubmissions(freshOrg, caller.address);
            if (own.length === 0) return { allowed: false };
            const nextDigest = stableJson(own);
            if (nextDigest === lastFormerDigest) {
              return { allowed: true, emit: false };
            }
            lastFormerDigest = nextDigest;
            return { allowed: true, emit: true };
          },
        });
      }, options.onUnexpected),
    shared,
    notifyWorkspaceDocument: live.notifyWorkspaceDocument,
    notifyLedgerDocument: live.notifyLedgerDocument,
    hasTrackedLedgers: live.hasTrackedLedgers,
    dispose: live.dispose,
    sweep,
    now,
  };
}
