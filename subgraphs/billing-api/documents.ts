/**
 * The BillingDocuments port (design 07 D9) and its Switchboard adapter.
 *
 * Hides Switchboard's reactor clients, DocumentPermissionService and the
 * BillingIndex processor behind a small domain interface so `api.ts` stays
 * decoupled from host plumbing and testable against an in-memory fake running
 * the real reducers.
 *
 * Trust (design 07 A12): BillingIndex lists the workspaces the billing
 * signing key K bootstrapped for an app drive. They are candidates only.
 * `selectWorkspace` accepts the earliest one, by the ordinal the reactor
 * gave its BOOTSTRAP, that passes the check on the document itself; both
 * adapters call it, so tests exercise the production rule.
 */
import type {
  IReactorReadClient,
  IReactorWriteClient,
} from "@powerhousedao/reactor";
import type { DocumentPermissionService } from "@powerhousedao/reactor-api";
import type { IRelationalDb } from "@powerhousedao/shared/processors";
import type { ActionOf, GlobalStateOf, PHDocument } from "document-model";
import { BillingWorkspace } from "../../document-models/billing-workspace/index.js";
import { Invoice } from "../../document-models/invoice/index.js";
import type { InvoiceAction, InvoiceState } from "./invoice.js";
import {
  managedUsers,
  revokeManaged,
  writeReaders,
  type ReaderChange,
  type ReaderGranter,
} from "./readers.js";
import {
  BillingIndex,
  type RecordedBootstrap,
  type WorkspaceCandidate,
  type WorkspaceCandidates,
} from "../../processors/billing-index/index.js";

export type BillingRequest = { user?: { address?: string | null } | null };

export type WorkspaceState = GlobalStateOf<typeof BillingWorkspace>;
export type WorkspaceAction = ActionOf<typeof BillingWorkspace>;

export type WorkspaceRef = {
  workspaceId: string;
  ledgerDriveId: string;
};

/**
 * `none` lists the candidates the document check refused, so a cached entry
 * among them is dropped. `INDEX_CATCHING_UP`: a candidate is retired in its
 * document but not yet in the index, or could not be read; answering `none`
 * then would invite a second bootstrap. `WORKSPACE_UNSAFE` (review 16 H1/H2):
 * the earliest candidate's host records prove tampering or absence (an extra
 * relationship, a header that names another document, a ledger that is not a
 * drive or no longer exists). That does not pass with time: an operator must
 * repair it, so it is not reported as catching up.
 */
export type WorkspaceLookup =
  | { kind: "found"; workspace: WorkspaceRef }
  | { kind: "none"; rejected: readonly string[] }
  | {
      kind: "unavailable";
      reason: "SIGNER_MISSING" | "INDEX_NOT_READY" | "INDEX_CATCHING_UP";
    }
  | {
      kind: "unavailable";
      reason: "WORKSPACE_UNSAFE";
      workspaceId: string;
      /** What the host records prove, for the operator's log. */
      detail: string;
    };

/**
 * One stored workspace operation of the directory's types (07i). `failed`:
 * the reducer refused it or authorization denied it, so it changed nothing.
 * `index` orders the stream on this host.
 */
export type DirectoryOperation = {
  id: string;
  index: number;
  action: WorkspaceAction;
  failed: boolean;
};

/** `complete` is false when the stream holds more than the cap asked for. */
export type DirectoryOperationsRead = {
  operations: DirectoryOperation[];
  complete: boolean;
};

/**
 * The action types the directory history is built from (A11), BOOTSTRAP as
 * its start; ADR 0013 adds the request to turn policies off and its end.
 */
export const DIRECTORY_ACTION_TYPES = [
  "BOOTSTRAP",
  "SAVE_DIRECTORY",
  "SET_POLICIES",
  "REQUEST_POLICY_OFF",
  "CONFIRM_POLICY_OFF",
  "CANCEL_POLICY_OFF",
] as const;

export type ActionOutcome =
  | { kind: "applied" }
  | { kind: "reducer-error"; message: string; code?: string }
  | { kind: "denied"; reason: string };

/**
 * The invoice job reached the reactor's final FAILED status (14 V1): its
 * stage promise rejected with `JobFailedError` (reactor
 * dist/write-handles-LC_uFoyy.js:132-139, :287). The executor marks a job
 * FAILED only once it will not retry it (dist/index.js:3084-3150), and a
 * failed job stored no operation, so it can never apply. A repeated action
 * id ends this way too: DUPLICATE_ACTION (dist/drive-container-types-
 * D-SvM6nM.js:2203-2208), enforced in the default `enforce` mode (:2317-2319,
 * :2619).
 */
export class InvoiceJobFailed extends Error {
  constructor(
    readonly jobId: string,
    message: string,
  ) {
    super(message);
    this.name = "InvoiceJobFailed";
  }
}

/**
 * The reactor's status of an invoice job by id (14 V1): `queued` while it
 * may still run (PENDING, RUNNING), `stored` once its operations are written
 * (WRITE_READY, READ_READY), `failed` when it is FAILED, which is final, or
 * unknown to the reactor: its job tracker and queue are in memory and made
 * together (dist/index.js:15760-15761), so a job it does not know was lost
 * with an earlier process and never runs (`getJobStatus`, dist/index.js:
 * 15180-15207, answers FAILED with JobNotFoundError).
 */
export type InvoiceJobStatus = "queued" | "stored" | "failed";

/**
 * Port over the Billing Workspace documents and their ledger drives.
 * Writes run as the host signer after `api.ts` has verified the caller;
 * `api.ts` pre-signs BOOTSTRAP, RETIRE_WORKSPACE and REANCHOR_WORKSPACE with K.
 */
export interface BillingDocuments {
  /**
   * The trusted workspace of a canonical app drive id (design 07 A12).
   * `expectedSigners`: the trusted dids, current billing key first. No
   * lookup bypasses an earlier key's cutoff (ADR 0019).
   */
  findWorkspace(
    appDriveId: string,
    expectedSigners?: readonly string[],
  ): Promise<WorkspaceLookup>;
  /** Whether `did` anchors the workspace, by BOOTSTRAP or re-anchor (ADR 0019). */
  anchoredBy(workspaceId: string, did: string): Promise<boolean>;
  /**
   * Who signed the workspace's BOOTSTRAP, at which ordinal, earliest first:
   * the operator checks them before confirming a re-anchor (ADR 0019).
   */
  bootstrapsOf(workspaceId: string): Promise<RecordedBootstrap[]>;
  /** Check even a locally bootstrapped workspace while the index catches up. */
  inspectWorkspace(ref: WorkspaceRef): Promise<CandidateEvidence>;

  /**
   * Creates an organization's ledger drive and empty Billing Workspace
   * document inside it. Both are protected before they exist, have no owner
   * and no grants, and have no relationship to the app drive.
   */
  createLedger(
    appDriveId: string,
    orgName: string,
    request: BillingRequest,
  ): Promise<WorkspaceRef>;

  /** Reads the Billing Workspace document's global state. */
  readWorkspace(
    workspaceId: string,
    request: BillingRequest,
  ): Promise<WorkspaceState>;

  /**
   * The global state with the document's global operation revision, from one
   * read. The revision rises on every global operation (request and cancel
   * included, and a reshuffle), so it keys what is derived from the state.
   */
  readWorkspaceRevision(
    workspaceId: string,
    request: BillingRequest,
  ): Promise<{ state: WorkspaceState; revision: number }>;

  /**
   * The workspace's DIRECTORY_ACTION_TYPES operations on branch `main`,
   * oldest first, read as `readWorkspace` reads (07i). Stops
   * after `max` operations with `complete: false`.
   */
  readDirectoryOperations(
    workspaceId: string,
    request: BillingRequest,
    max: number,
  ): Promise<DirectoryOperationsRead>;

  /**
   * Dispatches actions to a Billing Workspace document on branch `main`,
   * waits until they are readable, and returns one outcome per action.
   */
  dispatchWorkspace(
    workspaceId: string,
    actions: readonly WorkspaceAction[],
    request: BillingRequest,
  ): Promise<ActionOutcome[]>;

  /**
   * Creates an empty `powerhouse/invoice` document in the ledger drive (07d).
   * It is protected before it exists, has no owner and no grants; only the
   * host and listed operators can read or write it until 07e grants READ.
   * Returns the new document's id.
   */
  createInvoice(
    ledgerDriveId: string,
    name: string,
    request: BillingRequest,
  ): Promise<string>;

  /**
   * Dispatches invoice actions on branch `main` in one job (host-signed),
   * waits until they are readable, and returns one outcome per action.
   */
  dispatchInvoice(
    documentId: string,
    actions: readonly InvoiceAction[],
    request: BillingRequest,
    /** Called with the job id once the reactor accepted the job (14 V1). */
    onJob?: (jobId: string) => void,
  ): Promise<ActionOutcome[]>;

  /** The reactor's status of an invoice job this process sent (14 V1). */
  invoiceJobStatus(jobId: string): Promise<InvoiceJobStatus>;

  /** Reads an invoice document's global state; throws when it is not an invoice. */
  readInvoice(
    documentId: string,
    request: BillingRequest,
  ): Promise<InvoiceState>;

  /**
   * What became of these invoice actions, by action id, read from the
   * invoice's stored operations on branch `main` (14 M1): `applied`, or
   * `refused` when the operation was stored with a reducer error or an
   * authorization denial. An action id with no operation is left out: its
   * job has not run, and may still.
   */
  invoiceActionOutcomes(
    documentId: string,
    actionIds: readonly string[],
    request: BillingRequest,
  ): Promise<Map<string, "applied" | "refused">>;

  /**
   * Makes the document's billing-managed READ rows (`grantedBy` in
   * `granter.managed`) exactly `readers` (07e), revoking first. Never grants
   * WRITE or ADMIN and leaves another granter's row as it finds it right
   * before each write (`writeReaders`, readers.ts). A host permission write,
   * so it also runs outside a request (the setup sweep). Throws
   * AccessRemovalFailed when a revocation, or the read that decides it,
   * fails.
   */
  setReaders(
    documentId: string,
    readers: readonly string[],
    granter: ReaderGranter,
  ): Promise<ReaderChange>;

  /** The users holding a billing-managed row on the document (the orphan check). */
  managedReaders(documentId: string, granter: ReaderGranter): Promise<string[]>;

  /** Revokes these users' rows, each only if still billing-managed (the orphan strip). */
  revokeReaders(
    documentId: string,
    users: readonly string[],
    granter: ReaderGranter,
  ): Promise<ReaderChange>;

  /**
   * The evidence check of a submit (07f; design 07 D6 step 4): the header of
   * `ref` read through `documentId` with `subgraph.attachmentsFor(request)`,
   * as the request's caller. The host serves it only when that caller may read the document
   * and an operation of it carries `ref` in an `AttachmentRef` input
   * (reactor-api AttachmentAccessService.canReadAttachment). Answers the
   * header's `status` (`pending` or `available`); the host's errors pass
   * through unchanged, and callers tell them apart by `name`.
   */
  statAttachment(
    documentId: string,
    ref: string,
    request: BillingRequest,
    signal?: AbortSignal,
  ): Promise<{ status: string }>;

  /**
   * `statAttachment` as the member `address` rather than a request's caller:
   * repair's check of a stale claim, as its contributor (07f review M2). The
   * subject comes from `memberSubject` alone, so it is a member's address
   * with no app key, never the host or K; a refused one throws
   * BillingSubjectRefused before the host is asked.
   */
  statAttachmentAs(
    documentId: string,
    ref: string,
    address: string,
    signal?: AbortSignal,
  ): Promise<{ status: string }>;

  /**
   * Whether `address` may read the app drive by the host's own rules (its
   * policy, protection, grants and listed admins), as `assertCanRead` decides
   * for a caller. A host read, so it also runs outside a request (the
   * sweep). Host READ on invoices follows it (14 L6).
   */
  canReadDrive(appDriveId: string, address: string): Promise<boolean>;

  /** Ids of the documents under a ledger drive (`child` edges), for the orphan check (07e). */
  listLedger(ledgerDriveId: string): Promise<string[]>;

  /**
   * Whether the drive holds anything: any outgoing `child` edge, which is
   * what host READ is inherited down (ADR 0014, 23b M1). One host read of at
   * most two edges.
   */
  hasChildren(driveId: string): Promise<boolean>;

  /** The app drives K bootstrapped a workspace for, per the index (the 07e sweep). */
  listAppDrives(): Promise<string[]>;
}

/**
 * App drives with a BOOTSTRAP or a re-anchor signed by a key the index
 * trusts now. A re-anchored organization stays listed after its earlier key
 * is dropped (security review 31b, M-B). Only a list to sweep: each drive's
 * workspace is still chosen by `findWorkspace`, and the sweep changes
 * nothing on a drive without one. Only a trusted key's signature adds a
 * drive.
 */
export async function indexedAppDrives(db: IRelationalDb): Promise<string[]> {
  const query = BillingIndex.query(BillingIndex.getNamespace(""), db);
  let signers: string[];
  try {
    signers = (
      await query.selectFrom("billing_index_signer").select("did").execute()
    ).map((row) => row.did);
  } catch {
    // Not migrated yet: nothing to sweep.
    return [];
  }
  if (signers.length === 0) return [];
  // `union` removes duplicates.
  const rows = await query
    .selectFrom("billing_candidates")
    .select("app_drive_id")
    .where("signer_did", "in", signers)
    .union(
      query
        .selectFrom("billing_reanchors")
        .select("app_drive_id")
        .where("signer_did", "in", signers),
    )
    .orderBy("app_drive_id")
    .execute();
  return rows.map((row) => row.app_drive_id);
}

// ---------------------------------------------------------------------------
// The candidate rule (design 07 A12 rule 4), shared by both adapters.

export type HostProtection = {
  protected: boolean;
  ownerAddress: string | null;
};

/** What the host says about a candidate and its ledger. */
export type CandidateEvidence =
  /** `unsafe`: a permanent proof of tampering or absence, not a read failure. */
  | { readable: false; unsafe?: string }
  | {
      readable: true;
      documentType: string;
      organization: {
        appDriveId: string;
        ledgerDriveId: string;
        retired: boolean;
        bootstrappedAt: string;
      } | null;
      /** null only on the OPEN development path, without a permission service. */
      workspaceProtection: HostProtection | null;
      ledgerProtection: HostProtection | null;
      /** Document plus operation grants on each (07c SL1); 0 without a permission service. */
      workspaceGrants: number;
      ledgerGrants: number;
      /** Sources of incoming `child` edges. */
      workspaceParents: readonly string[];
      ledgerParents: readonly string[];
    };

export type CandidateVerdict =
  | { accept: true }
  | { accept: false; catchingUp: boolean; reason: string };

const WORKSPACE_DOCUMENT_TYPE = BillingWorkspace.documentModel.global.id;
const INVOICE_DOCUMENT_TYPE = Invoice.documentModel.global.id;
const DRIVE_DOCUMENT_TYPE = "powerhouse/document-drive";
const LEDGER_NAME = "Billing Ledger";

const reject = (reason: string, catchingUp = false): CandidateVerdict => ({
  accept: false,
  catchingUp,
  reason,
});

const ownerlessAndProtected = (protection: HostProtection | null) =>
  protection === null ||
  (protection.protected && protection.ownerAddress === null);

/** Accepts a K-indexed candidate only when its document agrees (A12 rule 4). */
export function judgeCandidate(
  appDriveId: string,
  candidate: Pick<WorkspaceCandidate, "retired" | "ledgerDriveId">,
  evidence: CandidateEvidence,
): CandidateVerdict {
  if (candidate.retired) return reject("retired in the index");
  if (!evidence.readable) {
    return evidence.unsafe
      ? reject(evidence.unsafe)
      : reject("unreadable", true);
  }
  if (evidence.documentType !== WORKSPACE_DOCUMENT_TYPE) {
    return reject("not a billing/workspace");
  }
  const organization = evidence.organization;
  // A BOOTSTRAP the reducer refused leaves no organization.
  if (!organization) return reject("not bootstrapped");
  if (organization.appDriveId !== appDriveId) {
    return reject("another app drive");
  }
  if (organization.ledgerDriveId !== candidate.ledgerDriveId) {
    return reject("another ledger");
  }
  if (
    !ownerlessAndProtected(evidence.workspaceProtection) ||
    !ownerlessAndProtected(evidence.ledgerProtection)
  ) {
    return reject("owned or unprotected");
  }
  // A12 rule 4: nobody holds a grant on either (07c SL1).
  if (evidence.workspaceGrants !== 0 || evidence.ledgerGrants !== 0) {
    return reject("has grants");
  }
  // Grants flow down `child` edges: the ledger must be the only parent, and
  // have none itself (07c review H1).
  if (
    evidence.workspaceParents.length !== 1 ||
    evidence.workspaceParents[0] !== candidate.ledgerDriveId ||
    evidence.ledgerParents.length !== 0
  ) {
    return reject("unexpected parent");
  }
  // Retired in the document but not yet in the index: the index lags.
  if (organization.retired) return reject("retired in the document", true);
  return { accept: true };
}

/**
 * The trusted workspace among the index's candidates: the first accepted one
 * in the index's order, which is the reactor-assigned ordinal of each
 * BOOTSTRAP, then document id. Never the signed `at` (07c SM1). Pure: a
 * duplicate is ignored here and retired only by a mutation (07c SM2).
 */
export async function selectWorkspace(
  appDriveId: string,
  lookup: WorkspaceCandidates,
  inspect: (candidate: WorkspaceCandidate) => Promise<CandidateEvidence>,
): Promise<WorkspaceLookup> {
  if (!lookup.available) return { kind: "unavailable", reason: lookup.reason };

  const rejected: string[] = [];
  let catchingUp = false;
  const ordered = [...lookup.candidates].sort(
    (a, b) =>
      a.ordinal - b.ordinal ||
      (a.workspaceDocumentId < b.workspaceDocumentId ? -1 : 1),
  );
  for (const candidate of ordered) {
    const evidence: CandidateEvidence = candidate.retired
      ? { readable: false }
      : await inspect(candidate).catch(() => ({ readable: false }) as const);
    // A read failure is not proof that the earlier workspace is invalid.
    // Proof of tampering or absence stops selection too, but says so.
    if (!candidate.retired && !evidence.readable) {
      return evidence.unsafe
        ? {
            kind: "unavailable",
            reason: "WORKSPACE_UNSAFE",
            workspaceId: candidate.workspaceDocumentId,
            detail: evidence.unsafe,
          }
        : { kind: "unavailable", reason: "INDEX_CATCHING_UP" };
    }
    const verdict = judgeCandidate(appDriveId, candidate, evidence);
    if (verdict.accept) {
      return {
        kind: "found",
        workspace: {
          workspaceId: candidate.workspaceDocumentId,
          ledgerDriveId: candidate.ledgerDriveId,
        },
      };
    } else {
      rejected.push(candidate.workspaceDocumentId);
      catchingUp ||= verdict.catchingUp;
    }
  }
  if (catchingUp) return { kind: "unavailable", reason: "INDEX_CATCHING_UP" };
  return { kind: "none", rejected };
}

/** The organization fields the candidate rule reads, from any document. */
export function organizationOf(
  document: PHDocument,
): Extract<CandidateEvidence, { readable: true }>["organization"] {
  if (!BillingWorkspace.utils.isDocumentOfType(document)) return null;
  const organization = document.state.global.organization;
  return organization
    ? {
        appDriveId: organization.appDriveId,
        ledgerDriveId: organization.ledgerDriveId,
        retired: organization.retired,
        bootstrappedAt: organization.bootstrappedAt,
      }
    : null;
}

// ---------------------------------------------------------------------------
// The Switchboard adapter.

type PermissionService = Pick<
  DocumentPermissionService,
  | "setDocumentProtection"
  | "getDocumentProtection"
  | "loadPermissionSnapshots"
  | "getDocumentPermissions"
  | "grantPermission"
  | "revokePermission"
>;

/** Document and operation grants on each id, read past the permission cache. */
async function grantCounts(
  permissions: PermissionService | undefined,
  ids: readonly string[],
): Promise<number[]> {
  if (!permissions) return ids.map(() => 0);
  const snapshots = await permissions.loadPermissionSnapshots([...ids]);
  return ids.map((id) => {
    const snapshot = snapshots.get(id);
    if (!snapshot) return 0;
    let operationGrants = 0;
    for (const users of snapshot.operationGrants.values()) {
      operationGrants += users.size;
    }
    return snapshot.grants.size + operationGrants;
  });
}

/** The part of the host's IAttachmentClient the evidence check uses (07f). */
export type AttachmentReader = {
  download(input: {
    ref: `attachment://v${number}:${string}`;
    documentId: string;
    signal?: AbortSignal;
  }): Promise<{
    header: { status: string };
    body: { cancel(): Promise<void> };
  }>;
};

/** A member's address as an attachment subject: no app key (07f review M2). */
export type MemberSubject = { readonly address: string };

const MEMBER_ADDRESS = /^0x[0-9a-f]{40}$/;

function subjectRefused(reason: string): Error {
  return Object.assign(new Error(`billing-api: ${reason}`), {
    name: "BillingSubjectRefused",
  });
}

/**
 * The only way billing-api builds an attachment subject that is not a
 * request's caller (07f review M2): the lowercased wallet address of a
 * member and nothing else. No app key, so grants keyed by one never apply.
 * An empty or malformed address throws, as it would read as the anonymous
 * subject; so does any entry of `refused` (the host's and K's addresses and
 * dids), whatever its case.
 */
export function memberSubject(
  address: unknown,
  refused: readonly (string | null | undefined)[],
): MemberSubject {
  const lowered = typeof address === "string" ? address.toLowerCase() : "";
  if (!MEMBER_ADDRESS.test(lowered)) {
    throw subjectRefused("not a member's wallet address");
  }
  if (refused.some((entry) => entry?.toLowerCase() === lowered)) {
    throw subjectRefused("the host's or the billing key's address");
  }
  return Object.freeze({ address: lowered });
}

/**
 * The header of `ref` read through `documentId`. The subgraph client
 * (IAttachmentClient, reactor-attachments client.d.ts:281) declares no
 * `stat`. `download` runs the same read decision (reactor-api
 * AuthorizedAttachmentService.decideRead, index.mjs:11168-11211) and answers
 * the header; the body is cancelled unread. On Switchboard each call also
 * refreshes the file's last-access time and opens, then releases, a read
 * stream (reactor-attachments index.js:317-330, :279-282; 07f review L1). A
 * pending upload throws AttachmentPending instead of answering `pending`.
 * validation.ts admits only v1 refs.
 */
async function headerOf(
  client: AttachmentReader,
  documentId: string,
  ref: string,
  signal?: AbortSignal,
): Promise<{ status: string }> {
  const { header, body } = await client.download({
    ref: ref as `attachment://v1:${string}`,
    documentId,
    ...(signal ? { signal } : {}),
  });
  await body.cancel().catch(() => undefined);
  return { status: header.status };
}

type WriteReceipt = Awaited<
  Awaited<ReturnType<IReactorWriteClient["execute"]>>["readable"]
>;

/**
 * What `execute` reads of a write handle: the job id, and the job once its
 * operations are readable. The host's write client returns more; the
 * background repair's processor dispatch (ADR 0018) returns this.
 */
export type ExecuteHandle = {
  readonly jobId: string;
  readonly readable: Promise<{
    readonly job: Pick<WriteReceipt["job"], "result">;
  }>;
};

export type SwitchboardDocumentsDeps = {
  relationalDb: IRelationalDb;
  getPermissionService: () => PermissionService | undefined;
  /** The host's own read client, for lookups outside a request. */
  hostRead: () => Pick<
    IReactorReadClient,
    | "get"
    | "getIncomingRelationshipEdges"
    | "getOutgoingRelationshipEdges"
    | "getJobStatus"
  >;
  clientsOf: (request: BillingRequest) => {
    readonly read: Pick<
      IReactorReadClient,
      "get" | "newDocument" | "getOperations"
    >;
    readonly write: {
      create: IReactorWriteClient["create"];
      execute: (
        ...args: Parameters<IReactorWriteClient["execute"]>
      ) => Promise<ExecuteHandle>;
      readonly drives: Pick<IReactorWriteClient["drives"], "addFile">;
    };
  };
  /** The subgraph's attachment client bound to the request's caller (`attachmentsFor`). */
  attachmentsFor: (request: BillingRequest) => AttachmentReader;
  /**
   * The host's attachment client for a subject (the subgraph constructor's
   * `attachments.forSubject`). Only `statAttachmentAs` calls it, with a
   * subject `memberSubject` built.
   */
  attachmentsForSubject: (subject: MemberSubject) => AttachmentReader;
  /**
   * Addresses and dids `memberSubject` refuses: the host key's and K's,
   * and K's Renown address when it has one. A rejection fails the check.
   */
  refusedSubjects: () => Promise<readonly (string | null | undefined)[]>;
  /**
   * False only on the OPEN development path: then a missing permission
   * service skips protection instead of failing closed (07c review M1).
   */
  requireProtection: boolean;
  /**
   * The host's read decision for `address` on the app drive
   * (IAuthorizationService.canRead), outside any request (14 L6).
   */
  canReadDrive: (appDriveId: string, address: string) => Promise<boolean>;
};

const NO_CHANGE = (): ReaderChange => ({
  granted: [],
  revoked: [],
  foreign: [],
  legacy: [],
});

/**
 * The reactor's names for a document that is not there: DocumentNotFoundError,
 * its DocumentPurgedError subclass, and DocumentDeletedError
 * (reactor dist/load-spec-Bdah4e1H.js:9-15,182-212). Only the name crosses
 * the job queue, so match by name.
 */
const ABSENT_ERRORS = new Set([
  "DocumentNotFoundError",
  "DocumentPurgedError",
  "DocumentDeletedError",
]);
const ABSENT = Symbol("absent");

/** The value, or ABSENT when the reactor says the document is not there. */
function orAbsent<T>(read: Promise<T>): Promise<T | typeof ABSENT> {
  return read.catch((error: unknown) => {
    if (error instanceof Error && ABSENT_ERRORS.has(error.name)) return ABSENT;
    throw error;
  });
}

/** Production BillingDocuments adapter backed by Switchboard's reactor and BillingIndex. */
export function createSwitchboardDocuments(
  deps: SwitchboardDocumentsDeps,
): BillingDocuments {
  function permissionsOrThrow(): PermissionService | undefined {
    const permissions = deps.getPermissionService();
    if (!permissions && deps.requireProtection) {
      throw new Error("Billing needs Switchboard's document permissions.");
    }
    return permissions;
  }

  /** null: an edge that is not `child`, or more than one page of them. */
  async function parentsOf(
    read: ReturnType<SwitchboardDocumentsDeps["hostRead"]>,
    id: string,
  ): Promise<string[] | null> {
    // Any edge from a drive includes its target in that drive's sync collection.
    // The only permitted incoming edge is a single child link from the ledger.
    const page = await read.getIncomingRelationshipEdges(id);
    if (
      page.nextCursor ||
      page.results.some((edge) => edge.relationshipType !== "child")
    ) {
      return null;
    }
    return page.results.map((edge) => edge.sourceId);
  }

  return {
    async findWorkspace(appDriveId, expectedSigners) {
      permissionsOrThrow();
      const lookup = await BillingIndex.findWorkspaceCandidates(
        deps.relationalDb,
        appDriveId,
        expectedSigners,
      );
      return selectWorkspace(appDriveId, lookup, (candidate) =>
        this.inspectWorkspace({
          workspaceId: candidate.workspaceDocumentId,
          ledgerDriveId: candidate.ledgerDriveId,
        }),
      );
    },

    anchoredBy(workspaceId, did) {
      return BillingIndex.anchoredBy(deps.relationalDb, workspaceId, did);
    },

    bootstrapsOf(workspaceId) {
      return BillingIndex.bootstrapsOf(deps.relationalDb, workspaceId);
    },

    async inspectWorkspace({ workspaceId: id, ledgerDriveId: ledgerId }) {
      const permissions = permissionsOrThrow();
      const read = deps.hostRead();
      const [
        document,
        ledger,
        workspaceProtection,
        ledgerProtection,
        wsParents,
        ledgerParents,
        [workspaceGrants, ledgerGrants],
      ] = await Promise.all([
        read.get(id),
        // Only the ledger's header and `document` scope: its global state
        // lists a node per invoice. IReactorReadClient.get with
        // ViewFilter.scopes (reactor dist/index-lyCdMyla.d.ts:354-363) reads
        // only the header, `document` and the named scopes
        // (dist/document-indexer-Dvatvj56.js:1562-1596).
        orAbsent(read.get(ledgerId, { scopes: ["document"] })),
        permissions?.getDocumentProtection(id) ?? null,
        permissions?.getDocumentProtection(ledgerId) ?? null,
        parentsOf(read, id),
        orAbsent(parentsOf(read, ledgerId)),
        grantCounts(permissions, [id, ledgerId]),
      ]);
      // The index only follows billing/workspace documents, so a deleted
      // ledger never leaves the candidate list: permanent, not a lag.
      if (ledger === ABSENT || ledger.state.document.isDeleted) {
        return { readable: false, unsafe: "the ledger drive no longer exists" };
      }
      if (document.header.id !== id || ledger.header.id !== ledgerId) {
        return { readable: false, unsafe: "a header names another document" };
      }
      if (ledger.header.documentType !== DRIVE_DOCUMENT_TYPE) {
        return { readable: false, unsafe: "the ledger is not a drive" };
      }
      if (wsParents === null || ledgerParents === null) {
        return {
          readable: false,
          unsafe: "an unexpected relationship links the workspace or ledger",
        };
      }
      if (ledgerParents === ABSENT) {
        return { readable: false, unsafe: "the ledger drive no longer exists" };
      }
      return {
        readable: true,
        documentType: document.header.documentType,
        organization: organizationOf(document),
        workspaceProtection,
        ledgerProtection,
        workspaceParents: wsParents,
        ledgerParents,
        workspaceGrants,
        ledgerGrants,
      };
    },

    async createLedger(_appDriveId, _orgName, request) {
      const permissions = permissionsOrThrow();
      const clients = deps.clientsOf(request);

      // Ids first: both documents are built locally, so their ids are known
      // before anything exists on the host.
      const ledger = await clients.read.newDocument(DRIVE_DOCUMENT_TYPE, {
        name: LEDGER_NAME,
      });
      const workspace = await clients.read.newDocument(
        WORKSPACE_DOCUMENT_TYPE,
        { name: "workspace" },
      );
      const ledgerDriveId = ledger.header.id;
      const workspaceId = workspace.header.id;

      // Protection before existence (07c review H1): with
      // DEFAULT_PROTECTION=false a document without a row is open to anyone.
      if (permissions) {
        await permissions.setDocumentProtection(ledgerDriveId, true);
        await permissions.setDocumentProtection(workspaceId, true);
      }

      const created = await clients.write.create(ledger);
      await created.readable;
      if (created.documentId !== ledgerDriveId) {
        throw new Error("The ledger drive was created under another id.");
      }
      const added = await clients.write.drives.addFile(
        ledgerDriveId,
        workspace,
      );
      await added.readable;
      if (added.documentId !== workspaceId) {
        throw new Error("The workspace was created under another id.");
      }
      return { workspaceId, ledgerDriveId };
    },

    async readWorkspace(workspaceId, request) {
      return (await this.readWorkspaceRevision(workspaceId, request)).state;
    },

    async readWorkspaceRevision(workspaceId, request) {
      const clients = deps.clientsOf(request);
      const document = await clients.read.get(workspaceId);
      if (!BillingWorkspace.utils.isDocumentOfType(document)) {
        throw new Error(
          `Document ${workspaceId} is not a ${WORKSPACE_DOCUMENT_TYPE}.`,
        );
      }
      // PHDocumentHeader.revision: per scope, updated on every operation
      // (@powerhousedao/shared dist/types-6Us02E_e.d.ts:518-524).
      return {
        state: document.state.global,
        revision: document.header.revision.global,
      };
    },

    async readDirectoryOperations(workspaceId, request, max) {
      // IReactorReadClient.getOperations (reactor dist/index-lyCdMyla.d.ts:6245;
      // client gate and paging dist/index.js:1722-1741): the request's read
      // client, gated as `get` is; one scope, so a plain cursor. The filter
      // is OperationFilter.actionTypes (index-lyCdMyla.d.ts:1259-1268).
      // Every page re-resolves the id and re-reads the whole document for
      // that gate (index.js:1724-1726), so ask for the cap plus one in one
      // page: the store sets no ceiling on `limit` (Reactor.getOperations,
      // index.js:14752-14774, into operationStore.getSince,
      // forwarding-logger-B7Su3_NT.js:2589-2610, LIMIT limit + 1, paged by
      // paginateRows :2295-2314). The loop stays for a host that pages less.
      const read = deps.clientsOf(request).read;
      const view = { branch: "main", scopes: ["global"] };
      const filter = { actionTypes: [...DIRECTORY_ACTION_TYPES] };
      const operations: DirectoryOperation[] = [];
      let paging = { cursor: "0", limit: max + 1 };
      for (;;) {
        const page = await read.getOperations(
          workspaceId,
          view,
          filter,
          paging,
        );
        for (const operation of page.results) {
          if (operations.length >= max) {
            return { operations, complete: false };
          }
          operations.push({
            id: operation.id,
            index: operation.index,
            action: operation.action as WorkspaceAction,
            failed:
              operation.error !== undefined ||
              operation.deniedReason !== undefined,
          });
        }
        if (!page.nextCursor) return { operations, complete: true };
        paging = { cursor: page.nextCursor, limit: page.options.limit };
      }
    },

    dispatchWorkspace(workspaceId, actions, request) {
      // A pre-signed action (K) is kept as signed; the rest are host-signed.
      return execute(deps.clientsOf(request), workspaceId, actions);
    },

    async createInvoice(ledgerDriveId, name, request) {
      const permissions = permissionsOrThrow();
      const clients = deps.clientsOf(request);
      const invoice = await clients.read.newDocument(INVOICE_DOCUMENT_TYPE, {
        name,
      });
      const documentId = invoice.header.id;
      // Protection before existence, as for the ledger (07c review H1).
      if (permissions) {
        await permissions.setDocumentProtection(documentId, true);
      }
      const added = await clients.write.drives.addFile(ledgerDriveId, invoice);
      await added.readable;
      if (added.documentId !== documentId) {
        throw new Error("The invoice was created under another id.");
      }
      return documentId;
    },

    async dispatchInvoice(documentId, actions, request, onJob) {
      // Unsigned: the shared write client signs as the host (design 07 D3).
      let jobId = "";
      try {
        return await execute(
          deps.clientsOf(request),
          documentId,
          actions,
          (id) => {
            jobId = id;
            onJob?.(id);
          },
        );
      } catch (error) {
        if (
          jobId &&
          error instanceof Error &&
          error.name === "JobFailedError"
        ) {
          throw new InvoiceJobFailed(jobId, error.message);
        }
        throw error;
      }
    },

    async invoiceJobStatus(jobId) {
      const job = await deps.hostRead().getJobStatus(jobId);
      // JobStatus values (reactor index-lyCdMyla.d.ts:338-349).
      const status: string = job.status;
      switch (status) {
        case "PENDING":
        case "RUNNING":
          return "queued";
        case "WRITE_READY":
        case "READ_READY":
          return "stored";
        default:
          return "failed";
      }
    },

    async readInvoice(documentId, request) {
      const document = await deps.clientsOf(request).read.get(documentId);
      if (!Invoice.utils.isDocumentOfType(document)) {
        throw new Error(
          `Document ${documentId} is not a ${INVOICE_DOCUMENT_TYPE}.`,
        );
      }
      return document.state.global;
    },

    async invoiceActionOutcomes(documentId, actionIds, request) {
      // IReactorReadClient.getOperations, as readDirectoryOperations reads:
      // an operation keeps its action, id included (reactor signAction keeps
      // `action.id`), and a refused one is stored with `error` or
      // `deniedReason` (ph-cli docs 03-documents-and-drives/01, "Job stages").
      const wanted = new Set(actionIds);
      const found = new Map<string, "applied" | "refused">();
      if (wanted.size === 0) return found;
      const read = deps.clientsOf(request).read;
      const view = { branch: "main", scopes: ["global"] };
      let paging = { cursor: "0", limit: 500 };
      for (;;) {
        const page = await read.getOperations(
          documentId,
          view,
          undefined,
          paging,
        );
        for (const operation of page.results) {
          if (!wanted.has(operation.action.id)) continue;
          const refused =
            operation.error !== undefined ||
            operation.deniedReason !== undefined;
          // A refused copy never undoes an applied one.
          if (found.get(operation.action.id) !== "applied") {
            found.set(operation.action.id, refused ? "refused" : "applied");
          }
        }
        if (!page.nextCursor) return found;
        paging = { cursor: page.nextCursor, limit: page.options.limit };
      }
    },

    async setReaders(documentId, readers, granter) {
      const permissions = permissionsOrThrow();
      if (!permissions) return NO_CHANGE();
      return writeReaders(permissions, documentId, readers, granter);
    },

    async managedReaders(documentId, granter) {
      const permissions = permissionsOrThrow();
      return permissions ? managedUsers(permissions, documentId, granter) : [];
    },

    async revokeReaders(documentId, users, granter) {
      const permissions = permissionsOrThrow();
      if (!permissions) return NO_CHANGE();
      return revokeManaged(permissions, documentId, users, granter);
    },

    statAttachment(documentId, ref, request, signal) {
      return headerOf(deps.attachmentsFor(request), documentId, ref, signal);
    },

    async statAttachmentAs(documentId, ref, address, signal) {
      const subject = memberSubject(address, await deps.refusedSubjects());
      return headerOf(
        deps.attachmentsForSubject(subject),
        documentId,
        ref,
        signal,
      );
    },

    async listLedger(ledgerDriveId) {
      const read = deps.hostRead();
      const ids: string[] = [];
      let page = await read.getOutgoingRelationshipEdges(
        ledgerDriveId,
        "child",
      );
      for (;;) {
        ids.push(...page.results.map((edge) => edge.targetId));
        if (!page.nextCursor) return ids;
        page = await read.getOutgoingRelationshipEdges(
          ledgerDriveId,
          "child",
          undefined,
          { cursor: page.nextCursor, limit: page.options.limit },
        );
      }
    },

    async hasChildren(driveId) {
      // reactor dist/index.js:1783 (client, gated by the host key's read
      // gate) over dist/index.js:14742 and document-indexer-Dvatvj56.js:1901
      // (one indexed query, LIMIT limit + 1). A gated page can be shorter
      // than it was (index.js:1572-1577), so a next cursor counts too.
      const page = await deps
        .hostRead()
        .getOutgoingRelationshipEdges(driveId, "child", undefined, {
          cursor: "0",
          limit: 1,
        });
      return page.results.length > 0 || !!page.nextCursor;
    },

    listAppDrives() {
      return indexedAppDrives(deps.relationalDb);
    },

    canReadDrive(appDriveId, address) {
      return deps.canReadDrive(appDriveId, address);
    },
  };
}

/** One `execute` job; one outcome per action, as the reactor reports it. */
async function execute(
  clients: ReturnType<SwitchboardDocumentsDeps["clientsOf"]>,
  documentId: string,
  actions: readonly (WorkspaceAction | InvoiceAction)[],
  onJob?: (jobId: string) => void,
): Promise<ActionOutcome[]> {
  const write = await clients.write.execute(documentId, "main", [...actions]);
  onJob?.(write.jobId);
  const { job } = await write.readable;
  const results = job.result?.actions ?? [];
  return results.map((action): ActionOutcome => {
    switch (action.kind) {
      case "applied":
        return { kind: "applied" };
      case "reducer-error":
        return {
          kind: "reducer-error",
          message: action.message,
          ...(action.code !== undefined ? { code: action.code } : {}),
        };
      case "denied":
        return { kind: "denied", reason: action.reason };
    }
  });
}
