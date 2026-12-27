/**
 * In-memory BillingDocuments fake for resolver tests.
 *
 * Runs the real `BillingWorkspace.reducer` and serializes jobs per document
 * like the reactor. Trust is production's, not a copy: operations are signed
 * for real (unsigned ones with a fake host key, as the shared write client
 * does), pre-signed ones pass the reactor's `verifyActionSignature` on
 * admission, every operation feeds the real `BillingIndex` processor in the
 * test database, and `findWorkspace` runs the production `selectWorkspace`.
 *
 * The index sees every operation without its reducer error, as a replay does
 * (the operation index stores no `error`; design 07 A12), with an ordinal
 * assigned in write order, as the reactor's operation index does. Writes
 * made for a query request are refused, as Switchboard's query-bound
 * clients refuse them (07c SM2). It also tracks
 * host protection, ownership and `child` parents so tests can model the
 * attack paths of A12 and assert what the host would serve.
 */
import { verifyActionSignature } from "@powerhousedao/reactor";
import type { IRelationalDb } from "@powerhousedao/shared/processors";
import { testOperation } from "@powerhousedao/shared/processors/testing";
import type { RenownCryptoSigner } from "@renown/sdk/node";
import {
  actionSigningTarget,
  type Action,
  type DocumentOf,
} from "document-model";
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import { Invoice } from "../../../document-models/invoice/index.js";
import {
  BillingIndex,
  type KeyRotation,
  type WorkspaceCandidates,
} from "../../../processors/billing-index/index.js";
import type { DB } from "../../../processors/billing-index/schema.js";
import {
  makeSigner,
  signFor,
} from "../../../processors/billing-index/test-signers.js";
import {
  indexedAppDrives,
  memberSubject,
  organizationOf,
  selectWorkspace,
  DIRECTORY_ACTION_TYPES,
  InvoiceJobFailed,
  type ActionOutcome,
  type InvoiceJobStatus,
  type BillingDocuments,
  type WorkspaceAction,
  type WorkspaceRef,
  type WorkspaceState,
} from "../documents.js";
import type { InvoiceAction, InvoiceState } from "../invoice.js";
import {
  managedUsers,
  revokeManaged,
  writeReaders,
  type PermissionRows,
} from "../readers.js";
import { testBillingSigner } from "./billing-signer.js";

type WorkspaceDocument = DocumentOf<typeof BillingWorkspace>;
type InvoiceDocument = ReturnType<typeof Invoice.utils.createDocument>;

/**
 * One injected failure of the next `dispatchInvoice`: `throw` fails before
 * anything is applied (a lost request), `throw-after-apply` applies and then
 * fails (a lost answer), `refuse` makes the first action a reducer error,
 * `{ refuseAt }` makes action N a reducer error (negative counts from the
 * end) while the rest of the job still runs, as the reactor does, and
 * `apply-later` fails at once but holds the job until
 * `releaseHeldInvoiceJobs()` applies it (a late apply), and `refuse-later`
 * holds it the same way but the invoice model then refuses its first action.
 * `fail` is a job the reactor marks FAILED (14 V1). As the reactor does, a
 * job carrying an action id already stored on the invoice fails whole
 * (DUPLICATE_ACTION, 14 V2).
 */
export type InvoiceFault =
  | "throw"
  | "throw-after-apply"
  | "refuse"
  | "apply-later"
  | "refuse-later"
  | "fail"
  | { refuseAt: number };

export type FakeGrant = {
  address: string;
  permission: "READ" | "WRITE" | "ADMIN";
  grantedBy: string;
};

export type FakeDocumentHostView = {
  id: string;
  documentType: string;
  /** Source of the incoming `child` edge, if any. */
  parentId: string | null;
  protected: boolean;
  owner: string | null;
  grants: FakeGrant[];
};

/**
 * The organization Switchboard's copy of an evidence file (07f), by ref:
 * `available` (the default), `pending` (reserved, bytes not sent:
 * AttachmentPending),
 * `missing` (never uploaded: AttachmentNotFound), or the access failure
 * the host would throw, by name.
 */
export type FakeEvidenceBytes =
  | "available"
  | "pending"
  | "missing"
  | "AttachmentAccessUnavailable"
  | "AttachmentAccessFailed";

/** A stored operation: the action as admitted, with its signer did. */
export type FakeLoggedOperation = {
  action: WorkspaceAction | InvoiceAction;
  signerDid: string | null;
  outcome: ActionOutcome;
};

type HostRecord = FakeDocumentHostView & { extraParents: string[] };

export type FakeBillingDocuments = BillingDocuments & {
  /** When false, `findWorkspace` reports INDEX_NOT_READY. */
  indexReady: boolean;
  /** When true, operations are held back from the index until `flushIndex()`. */
  indexLag: boolean;
  /** Optional hook called inside `createLedger` (e.g. to order a race). */
  onCreateLedger?: (appDriveId: string) => Promise<void>;
  /**
   * Optional hook awaited before a workspace dispatch joins the document's
   * queue, e.g. to land a SAVE_DIRECTORY between a fresh read and BEGIN.
   */
  beforeWorkspaceDispatch?: (
    actions: readonly WorkspaceAction[],
  ) => Promise<void>;
  /** The next `dispatchInvoice` fails this way once (then resets to null). */
  invoiceFault: InvoiceFault | null;
  /**
   * The host's app-drive READ decision behind `canReadDrive` (14 L6); the
   * harness points it at the fake host's drive readers. Default: everyone.
   */
  driveReaders: (appDriveId: string, address: string) => boolean;
  /** Existing operator rows when the app drive first enters the fake store. */
  initialDriveGrants: (appDriveId: string) => FakeGrant[];
  /** Host permission writes made by `setReaders`, in order ("+addr@doc", "-addr@doc"). */
  permissionWrites: string[];
  /** Host permission row reads, by document id (the sweep's work bound). */
  permissionReads: string[];
  /**
   * Optional hook awaited after each permission row read, e.g. to land an
   * operator's grant between billing-api's read and its write (07e M1).
   */
  afterPermissionRead?: (documentId: string) => void | Promise<void>;
  /** When set, permission writes on this document throw (07e M3). */
  failPermissionWrites: string | null;
  /** Evidence bytes on the host by ref; a ref not listed is `available` (07f). */
  evidence: Map<string, FakeEvidenceBytes>;
  /**
   * Answers of the reference index still to come for a ref: while above
   * zero, a stat of that ref is AttachmentNotFound and counts one down (V4).
   */
  referenceLag: Map<string, number>;
  /** Every `statAttachment` and `statAttachmentAs` call, as `address ref@documentId`. */
  statCalls: string[];
  /** The `statAttachmentAs` calls alone, in the same form (07f review M2). */
  subjectCalls: string[];
  /**
   * Runs the jobs held back by `apply-later`, in order; one with an action
   * id already stored fails (DUPLICATE_ACTION) and changes nothing.
   */
  releaseHeldInvoiceJobs(): Promise<void>;
  /** The reactor marks the held jobs FAILED without running them (14 V1). */
  failHeldInvoiceJobs(): void;
  /** A host restart: the held jobs are lost, and the reactor forgets every job id. */
  loseInvoiceJobs(): void;
  /** The name an invoice document was created with. */
  documentName(documentId: string): string | null;
  /** An invoice document's state, read directly. */
  invoiceState(documentId: string): InvoiceState | null;
  /**
   * The dids the index trusts, current key first; null means no billing key
   * (SIGNER_MISSING). `rotation`: the operator's cutoffs (ADR 0019).
   */
  setTrustedDids(dids: string[] | null, rotation?: KeyRotation): Promise<void>;
  /** The operation index's last ordinal, as an operator reads it. */
  headOrdinal(): number;
  /** Feeds held-back operations to the index. */
  flushIndex(): Promise<void>;
  /** The index's raw answer for an app drive. */
  candidates(appDriveId: string): Promise<WorkspaceCandidates>;
  /** Host protection, ownership and grants of a document. */
  hostView(documentId: string): FakeDocumentHostView | null;
  /** All documents of the given type (or all if omitted). */
  documentsOfType(documentType?: string): FakeDocumentHostView[];
  /**
   * Simulates Switchboard's DOCUMENT_PERMISSIONS read check (ignoring listed
   * admins): unprotected passes; owner passes; direct or ancestor grant
   * passes; otherwise denied.
   */
  canHostRead(documentId: string, address: string): boolean;
  /** Accepted, live workspaces for an app drive, as `findWorkspace` decides. */
  liveWorkspaces(appDriveId: string): Promise<WorkspaceRef[]>;
  /** A workspace document's state, read directly. */
  workspaceState(workspaceId: string): WorkspaceState | null;
  /** Every operation stored for a document, in order. */
  operationLog(documentId: string): FakeLoggedOperation[];
  /** The fake Switchboard key that signs every unsigned write. */
  hostDid(): Promise<string>;

  // Generic paths a member can use (design 07 A12 "Why a member can't defeat it").
  /**
   * `createDocument` through /graphql/r, a per-model subgraph or MCP: any
   * signed-in user may create a document and becomes its owner.
   */
  genericCreate(input: {
    owner: string;
    documentType?: string;
    /** Protection row; undefined means none (DEFAULT_PROTECTION applies). */
    protected?: boolean;
    parentId?: string;
  }): string;
  /**
   * `mutateDocument` through the shared write client: an unsigned action is
   * signed with the host key; a pre-signed one must verify on admission.
   */
  genericMutate(
    documentId: string,
    actions: readonly Action[],
  ): Promise<ActionOutcome[]>;
  /** `pushSyncEnvelopes`: the operation is admitted only if its signature verifies. */
  pushSync(documentId: string, action: Action): Promise<ActionOutcome>;
  /** Overwrites host rows (owner, protection, parents) to model tampering. */
  setHostRow(
    documentId: string,
    patch: Partial<
      Pick<FakeDocumentHostView, "owner" | "protected" | "grants">
    > & {
      extraParents?: string[];
    },
  ): void;
  /** Marks a request as a GraphQL query: writes for it throw (07c SM2). */
  markQuery(request: object): void;
  /** Writes attempted for query requests, all refused. */
  refusedQueryWrites: number;
  /**
   * Rewrites an invoice document's global state, bypassing every check. Models
   * an invoice reduced by an older model version (v1 stores unrounded totals).
   */
  tamperInvoice(
    documentId: string,
    change: (state: InvoiceState) => void,
  ): void;
  /** Rewrites a workspace document's state, bypassing every check. */
  tamperState(
    workspaceId: string,
    change: (state: WorkspaceState) => void,
  ): void;
  /**
   * Writes an index row directly, as if K had signed a BOOTSTRAP whose
   * document now disagrees with it (misrouted, replaced, or wrong type).
   */
  injectCandidate(row: {
    workspaceId: string;
    appDriveId: string;
    ledgerDriveId: string;
    bootstrappedAt: string;
    ordinal?: number;
  }): Promise<void>;
};

const WORKSPACE_TYPE = BillingWorkspace.documentModel.global.id;
const DRIVE_TYPE = "powerhouse/document-drive";
const INVOICE_TYPE = Invoice.documentModel.global.id;
const NAMESPACE = BillingIndex.getNamespace("fake");

export function createFakeBillingDocuments(
  relationalDb: IRelationalDb,
): FakeBillingDocuments {
  const hosts = new Map<string, HostRecord>();
  const workspaces = new Map<string, WorkspaceDocument>();
  const invoices = new Map<string, InvoiceDocument>();
  const names = new Map<string, string>();
  const held: Array<{ jobId: string; run: () => Promise<unknown> }> = [];
  // The reactor's job tracker: an id it does not know reads as FAILED.
  const jobs = new Map<string, InvoiceJobStatus>();
  let jobSeq = 0;
  const logs = new Map<string, FakeLoggedOperation[]>();
  const queues = new Map<string, Promise<unknown>>();
  const pendingIndex: Array<() => Promise<void>> = [];
  const queryRequests = new WeakSet<object>();
  let seq = 0;
  // The operation index's ordinal: one counter for every stored operation.
  let ordinal = 0;

  function assertWritable(request: unknown) {
    if (typeof request === "object" && request && queryRequests.has(request)) {
      fake.refusedQueryWrites += 1;
      throw new Error("WriteClientUnavailableError: queries cannot write.");
    }
  }

  let hostSigner: Promise<RenownCryptoSigner> | undefined;
  const host = () => (hostSigner ??= makeSigner("switchboard"));

  // The real processor, in the test database. Rebuilt when the trusted dids change.
  let processor: Promise<BillingIndex> | undefined;
  let trusted: Promise<string[]> | undefined;
  let rotation: KeyRotation = {};
  const trustedDids = () =>
    (trusted ??= testBillingSigner().then(({ did }) => [did]));
  async function buildIndex(dids: string[]): Promise<BillingIndex> {
    const store = await relationalDb.createNamespace<DB>(NAMESPACE);
    const index = new BillingIndex(
      NAMESPACE,
      {},
      store,
      "fake-drive",
      dids,
      undefined,
      rotation,
    );
    await index.initAndUpgrade();
    return index;
  }
  const index = () => (processor ??= trustedDids().then(buildIndex));

  const nextId = (prefix: string) =>
    `${prefix}-${String(++seq).padStart(4, "0")}`;

  function serialize<T>(documentId: string, job: () => Promise<T>): Promise<T> {
    const prev = queues.get(documentId) ?? Promise.resolve();
    const run = prev.then(job, job);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(documentId, tail);
    void tail.finally(() => {
      if (queues.get(documentId) === tail) queues.delete(documentId);
    });
    return run;
  }

  function addHost(record: Omit<HostRecord, "extraParents">) {
    hosts.set(record.id, { ...record, extraParents: [] });
  }

  const parentsOf = (id: string): string[] => {
    const record = hosts.get(id);
    if (!record) return [];
    return [
      ...(record.parentId ? [record.parentId] : []),
      ...record.extraParents,
    ];
  };

  /** Feeds one stored operation to the index, as a replay delivers it. */
  function feedIndex(documentId: string, action: Action, position: number) {
    const stored = ++ordinal;
    const feed = async () => {
      const entry = testOperation({
        documentId,
        documentType: WORKSPACE_TYPE,
        type: action.type,
        input: action.input,
        index: position,
      });
      entry.operation.action = action;
      entry.context.ordinal = stored;
      await (await index()).onOperations([entry]);
    };
    if (fake.indexLag) pendingIndex.push(feed);
    else return feed();
    return Promise.resolve();
  }

  /** The reactor's write path: sign unsigned actions as the host, verify signed ones. */
  async function admit(
    documentId: string,
    action: Action,
  ): Promise<{ action: Action } | { refused: string }> {
    const key = action.context?.signer?.app.key;
    if (!key)
      return { action: await signFor(action, documentId, await host()) };
    const verdict = await verifyActionSignature(
      action,
      actionSigningTarget(action, documentId, "main"),
      "mutation",
    );
    return verdict.ok ? { action } : { refused: verdict.code };
  }

  /** The reactor's job over one invoice document: host-signed, reducer outcomes. */
  async function applyInvoice(
    documentId: string,
    actions: readonly Action[],
    refuseAt: number | null,
  ): Promise<ActionOutcome[]> {
    const refused =
      refuseAt === null
        ? -1
        : refuseAt < 0
          ? actions.length + refuseAt
          : refuseAt;
    const outcomes: ActionOutcome[] = [];
    // The reactor refuses the whole job when an action id is already in the
    // stream (DUPLICATE_ACTION in `enforce` mode): nothing is stored.
    const stored = new Set(
      (logs.get(documentId) ?? []).map((entry) => entry.action.id),
    );
    if (actions.some((action) => stored.has(action.id))) {
      throw new InvoiceJobFailed("", "DUPLICATE_ACTION: already in the stream");
    }
    for (const [index, raw] of actions.entries()) {
      const admitted = await admit(documentId, raw);
      if ("refused" in admitted) {
        outcomes.push({ kind: "denied", reason: admitted.refused });
        continue;
      }
      const doc = invoices.get(documentId);
      if (!doc) throw new Error(`Invoice ${documentId} not found.`);
      let outcome: ActionOutcome;
      if (index === refused) {
        outcome = { kind: "reducer-error", message: "Injected refusal" };
      } else {
        const next = Invoice.reducer(doc, admitted.action);
        const op = next.operations.global.at(-1);
        outcome =
          op?.error !== undefined
            ? { kind: "reducer-error", message: op.error }
            : { kind: "applied" };
        invoices.set(documentId, next);
      }
      const log = logs.get(documentId) ?? [];
      log.push({
        action: admitted.action,
        signerDid: admitted.action.context?.signer?.app.key ?? null,
        outcome,
      });
      logs.set(documentId, log);
      outcomes.push(outcome);
    }
    return outcomes;
  }

  async function apply(
    documentId: string,
    actions: readonly Action[],
  ): Promise<ActionOutcome[]> {
    const outcomes: ActionOutcome[] = [];
    for (const raw of actions) {
      const admitted = await admit(documentId, raw);
      if ("refused" in admitted) {
        outcomes.push({ kind: "denied", reason: admitted.refused });
        continue;
      }
      const doc = workspaces.get(documentId);
      if (!doc) throw new Error(`Workspace ${documentId} not found.`);
      const next = BillingWorkspace.reducer(doc, admitted.action);
      const op = next.operations.global.at(-1);
      let outcome: ActionOutcome;
      if (op?.deniedReason !== undefined) {
        outcome = { kind: "denied", reason: op.deniedReason };
      } else if (op?.error !== undefined) {
        outcome = {
          kind: "reducer-error",
          message: op.error,
          ...(op.errorCode !== undefined ? { code: op.errorCode } : {}),
        };
      } else {
        outcome = { kind: "applied" };
      }
      workspaces.set(documentId, next);
      const log = logs.get(documentId) ?? [];
      log.push({
        action: admitted.action,
        signerDid: admitted.action.context?.signer?.app.key ?? null,
        outcome,
      });
      logs.set(documentId, log);
      outcomes.push(outcome);
      await feedIndex(documentId, admitted.action, log.length - 1);
    }
    return outcomes;
  }

  async function findWorkspace(
    appDriveId: string,
    _expectedSigners?: readonly string[],
  ) {
    if (!fake.indexReady) {
      return {
        kind: "unavailable",
        reason: "INDEX_NOT_READY",
      } as const;
    }
    await index();
    return selectWorkspace(
      appDriveId,
      await BillingIndex.findWorkspaceCandidates(relationalDb, appDriveId),
      (candidate) =>
        fake.inspectWorkspace({
          workspaceId: candidate.workspaceDocumentId,
          ledgerDriveId: candidate.ledgerDriveId,
        }),
    );
  }

  // As reactor-api's DocumentPermissionService: one row per (document,
  // user); grant upserts it (taking it over), revoke deletes it. The reader
  // sync runs the same code as the Switchboard adapter over these rows.
  const hostRecord = (documentId: string) => {
    const record = hosts.get(documentId);
    if (!record) throw new Error(`No host row for ${documentId}.`);
    return record;
  };
  const failWrite = (documentId: string) => {
    if (fake.failPermissionWrites === documentId) {
      throw new Error(`Injected: permission write on ${documentId} failed.`);
    }
  };
  const permissionRows: PermissionRows = {
    async getDocumentPermissions(documentId) {
      await Promise.resolve();
      fake.permissionReads.push(documentId);
      const rows = hostRecord(documentId).grants.map((g) => ({
        userAddress: g.address,
        permission: g.permission,
        grantedBy: g.grantedBy,
      }));
      await fake.afterPermissionRead?.(documentId);
      return rows;
    },
    async grantPermission(documentId, user, permission, grantedBy) {
      await Promise.resolve();
      failWrite(documentId);
      const record = hostRecord(documentId);
      record.grants = [
        ...record.grants.filter((g) => g.address.toLowerCase() !== user),
        { address: user, permission, grantedBy: grantedBy.toLowerCase() },
      ];
      fake.permissionWrites.push(`+${user}@${documentId}`);
    },
    async revokePermission(documentId, user) {
      await Promise.resolve();
      failWrite(documentId);
      const record = hostRecord(documentId);
      record.grants = record.grants.filter(
        (g) => g.address.toLowerCase() !== user,
      );
      fake.permissionWrites.push(`-${user}@${documentId}`);
    },
  };

  /** As reactor-api's AuthorizedAttachmentService would answer `address` (07f). */
  async function statAs(
    documentId: string,
    ref: string,
    address: string,
  ): Promise<{ status: string }> {
    await Promise.resolve();
    fake.statCalls.push(`${address} ${ref}@${documentId}`);
    const named = (name: string) =>
      Object.assign(new Error(`${name}: ${ref}`), { name });
    // As reactor-api's AuthorizedAttachmentService.decideRead: the index
    // first, then the caller's read, then an operation carrying the ref.
    const bytes = fake.evidence.get(ref) ?? "available";
    if (
      bytes === "AttachmentAccessUnavailable" ||
      bytes === "AttachmentAccessFailed"
    ) {
      throw named(bytes);
    }
    const carried = (logs.get(documentId) ?? []).some(
      (entry) =>
        entry.outcome.kind === "applied" &&
        JSON.stringify(entry.action.input).includes(ref),
    );
    if (!address || !carried || !fake.canHostRead(documentId, address)) {
      throw named("AttachmentNotFound");
    }
    const lag = fake.referenceLag.get(ref) ?? 0;
    if (lag > 0) {
      fake.referenceLag.set(ref, lag - 1);
      throw named("AttachmentNotFound");
    }
    if (bytes === "missing") throw named("AttachmentNotFound");
    // The adapter reads the header with `download`, which throws for an
    // upload that has not finished instead of answering `pending`.
    if (bytes === "pending") throw named("AttachmentPending");
    return { status: bytes };
  }

  const fake: FakeBillingDocuments = {
    indexReady: true,
    indexLag: false,
    refusedQueryWrites: 0,
    invoiceFault: null,
    driveReaders: () => true,
    initialDriveGrants: () => [],
    permissionWrites: [],
    permissionReads: [],
    failPermissionWrites: null,
    evidence: new Map(),
    referenceLag: new Map(),
    statCalls: [],
    subjectCalls: [],

    markQuery(request) {
      queryRequests.add(request);
    },

    async setTrustedDids(dids, nextRotation = {}) {
      rotation = nextRotation;
      trusted = Promise.resolve(dids ?? []);
      processor = trusted.then(buildIndex);
      await processor;
    },

    headOrdinal() {
      return ordinal;
    },

    async flushIndex() {
      const queued = pendingIndex.splice(0, pendingIndex.length);
      for (const step of queued) await step();
    },

    async candidates(appDriveId) {
      await index();
      return BillingIndex.findWorkspaceCandidates(relationalDb, appDriveId);
    },

    findWorkspace,
    bindWorkspace: (drive, id) =>
      BillingIndex.bindWorkspace(relationalDb, drive, id),
    async anchoredBy(workspaceId, did) {
      await index();
      return BillingIndex.anchoredBy(relationalDb, workspaceId, did);
    },
    async bootstrapsOf(workspaceId) {
      await index();
      return BillingIndex.bootstrapsOf(relationalDb, workspaceId);
    },
    inspectWorkspace({ workspaceId: id, ledgerDriveId }) {
      const record = hosts.get(id);
      const ledger = hosts.get(ledgerDriveId);
      if (!record) return Promise.resolve({ readable: false });
      const doc = workspaces.get(id);
      return Promise.resolve({
        readable: true,
        documentType: record.documentType,
        organization: doc ? organizationOf(doc) : null,
        ...(doc
          ? {
              read: {
                state: structuredClone(doc.state.global),
                revision: doc.header.revision.global,
              },
            }
          : {}),
        workspaceProtection: {
          protected: record.protected,
          ownerAddress: record.owner,
        },
        ledgerProtection: ledger
          ? { protected: ledger.protected, ownerAddress: ledger.owner }
          : { protected: false, ownerAddress: null },
        workspaceParents: parentsOf(id),
        ledgerParents: parentsOf(ledgerDriveId),
        workspaceGrants: record.grants.length,
        ledgerGrants: ledger?.grants.length ?? 0,
      });
    },

    async createLedger(appDriveId, _orgName, request) {
      assertWritable(request);
      if (fake.onCreateLedger) await fake.onCreateLedger(appDriveId);
      if (!hosts.has(appDriveId)) {
        addHost({
          id: appDriveId,
          documentType: DRIVE_TYPE,
          parentId: null,
          protected: true,
          owner: null,
          grants: fake.initialDriveGrants(appDriveId),
        });
      }
      const ledgerDriveId = nextId("ledger");
      const workspaceId = nextId("ws");
      addHost({
        id: ledgerDriveId,
        documentType: DRIVE_TYPE,
        parentId: null,
        protected: true,
        owner: null,
        grants: [],
      });
      addHost({
        id: workspaceId,
        documentType: WORKSPACE_TYPE,
        parentId: ledgerDriveId,
        protected: true,
        owner: null,
        grants: [],
      });
      workspaces.set(workspaceId, BillingWorkspace.utils.createDocument());
      return { workspaceId, ledgerDriveId };
    },

    readWorkspace(workspaceId) {
      const doc = workspaces.get(workspaceId);
      if (!doc) {
        return Promise.reject(new Error(`Workspace ${workspaceId} not found.`));
      }
      return Promise.resolve(structuredClone(doc.state.global));
    },

    readWorkspaceRevision(workspaceId) {
      const doc = workspaces.get(workspaceId);
      if (!doc) {
        return Promise.reject(new Error(`Workspace ${workspaceId} not found.`));
      }
      return Promise.resolve({
        state: structuredClone(doc.state.global),
        revision: doc.header.revision.global,
      });
    },

    readDirectoryOperations(workspaceId, _request, max) {
      const doc = workspaces.get(workspaceId);
      if (!doc) {
        return Promise.reject(new Error(`Workspace ${workspaceId} not found.`));
      }
      const types: readonly string[] = DIRECTORY_ACTION_TYPES;
      const all = doc.operations.global
        .filter((op) => types.includes(op.action.type))
        .map((op) => ({
          id: op.id,
          index: op.index,
          action: structuredClone(op.action) as WorkspaceAction,
          failed: op.error !== undefined || op.deniedReason !== undefined,
        }));
      return Promise.resolve({
        operations: all.slice(0, max),
        complete: all.length <= max,
      });
    },

    async dispatchWorkspace(workspaceId, actions, request) {
      assertWritable(request);
      if (fake.beforeWorkspaceDispatch) {
        await fake.beforeWorkspaceDispatch(actions);
      }
      return serialize(workspaceId, () => apply(workspaceId, actions));
    },

    async createInvoice(ledgerDriveId, name, request) {
      assertWritable(request);
      await Promise.resolve();
      if (!hosts.has(ledgerDriveId)) {
        throw new Error(`Ledger ${ledgerDriveId} not found.`);
      }
      const documentId = nextId("inv");
      addHost({
        id: documentId,
        documentType: INVOICE_TYPE,
        parentId: ledgerDriveId,
        protected: true,
        owner: null,
        grants: [],
      });
      invoices.set(documentId, Invoice.utils.createDocument());
      names.set(documentId, name);
      return documentId;
    },

    async dispatchInvoice(documentId, actions, request, onJob) {
      assertWritable(request);
      const fault = fake.invoiceFault;
      fake.invoiceFault = null;
      if (fault === "throw") {
        throw new Error("Injected: the invoice job was lost.");
      }
      const jobId = `job-${++jobSeq}`;
      jobs.set(jobId, "queued");
      onJob?.(jobId);
      if (fault === "fail") {
        jobs.set(jobId, "failed");
        throw new InvoiceJobFailed(jobId, "Injected: the invoice job failed.");
      }
      if (fault === "apply-later" || fault === "refuse-later") {
        const refuseLater = fault === "refuse-later" ? 0 : null;
        held.push({
          jobId,
          run: () =>
            serialize(documentId, () =>
              applyInvoice(documentId, actions, refuseLater),
            ),
        });
        throw new Error("Injected: the invoice job is late.");
      }
      const refuseAt =
        fault === "refuse"
          ? 0
          : typeof fault === "object" && fault
            ? fault.refuseAt
            : null;
      let outcomes: ActionOutcome[];
      try {
        outcomes = await serialize(documentId, () =>
          applyInvoice(documentId, actions, refuseAt),
        );
      } catch (error) {
        jobs.set(jobId, "failed");
        throw error instanceof InvoiceJobFailed
          ? new InvoiceJobFailed(jobId, error.message)
          : error;
      }
      jobs.set(jobId, "stored");
      if (fault === "throw-after-apply") {
        throw new Error("Injected: the invoice job's answer was lost.");
      }
      return outcomes;
    },

    invoiceActionOutcomes(documentId, actionIds) {
      const found = new Map<string, "applied" | "refused">();
      for (const entry of logs.get(documentId) ?? []) {
        if (!actionIds.includes(entry.action.id)) continue;
        if (found.get(entry.action.id) === "applied") continue;
        found.set(
          entry.action.id,
          entry.outcome.kind === "applied" ? "applied" : "refused",
        );
      }
      return Promise.resolve(found);
    },

    canReadDrive(appDriveId, addresses) {
      return Promise.resolve(
        addresses.map((address) => fake.driveReaders(appDriveId, address)),
      );
    },

    readInvoice(documentId) {
      const doc = invoices.get(documentId);
      if (!doc) {
        return Promise.reject(new Error(`Invoice ${documentId} not found.`));
      }
      return Promise.resolve(structuredClone(doc.state.global));
    },

    setReaders(documentId, readers, granter) {
      return writeReaders(permissionRows, documentId, readers, granter);
    },

    managedReaders(documentId, granter) {
      return managedUsers(permissionRows, documentId, granter);
    },

    revokeReaders(documentId, users, granter) {
      return revokeManaged(permissionRows, documentId, users, granter);
    },

    statAttachment(documentId, ref, request) {
      return statAs(
        documentId,
        ref,
        request.user?.address?.toLowerCase() ?? "",
      );
    },

    async statAttachmentAs(documentId, ref, address) {
      // The adapter's own subject rule, with no host or K address to refuse.
      const subject = memberSubject(address, []);
      fake.subjectCalls.push(`${subject.address} ${ref}@${documentId}`);
      return statAs(documentId, ref, subject.address);
    },

    listLedger(ledgerDriveId) {
      return Promise.resolve(
        [...hosts.values()]
          .filter((record) => parentsOf(record.id).includes(ledgerDriveId))
          .map((record) => record.id),
      );
    },

    hasChildren(driveId) {
      return Promise.resolve(
        [...hosts.values()].some((record) =>
          parentsOf(record.id).includes(driveId),
        ),
      );
    },

    async listAppDrives() {
      await index();
      return indexedAppDrives(relationalDb);
    },

    async releaseHeldInvoiceJobs() {
      for (const job of held.splice(0)) {
        try {
          await job.run();
          jobs.set(job.jobId, "stored");
        } catch (error) {
          if (!(error instanceof InvoiceJobFailed)) throw error;
          jobs.set(job.jobId, "failed");
        }
      }
    },

    failHeldInvoiceJobs() {
      for (const job of held.splice(0)) jobs.set(job.jobId, "failed");
    },

    loseInvoiceJobs() {
      held.splice(0);
      jobs.clear();
    },

    invoiceJobStatus(jobId) {
      return Promise.resolve(jobs.get(jobId) ?? "failed");
    },

    documentName(documentId) {
      return names.get(documentId) ?? null;
    },

    invoiceState(documentId) {
      const doc = invoices.get(documentId);
      return doc ? structuredClone(doc.state.global) : null;
    },

    hostView(documentId) {
      const record = hosts.get(documentId);
      if (!record) return null;
      const { extraParents: _extra, ...view } = record;
      return structuredClone(view);
    },

    documentsOfType(documentType) {
      return [...hosts.keys()]
        .map((id) => fake.hostView(id)!)
        .filter((v) => !documentType || v.documentType === documentType);
    },

    canHostRead(documentId, address) {
      const normalized = address.toLowerCase();
      const chain: HostRecord[] = [];
      const seen = new Set<string>();
      const visit = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        const record = hosts.get(id);
        if (!record) return;
        chain.push(record);
        for (const parent of parentsOf(id)) visit(parent);
      };
      visit(documentId);
      if (chain.length === 0) return false;
      if (!chain.some((v) => v.protected)) return true;
      // The owner of the document itself, then a grant anywhere up the
      // `child` edges (reactor-api #canAccess; 07e review L2).
      return (
        chain[0].owner?.toLowerCase() === normalized ||
        chain.some((v) =>
          v.grants.some((g) => g.address.toLowerCase() === normalized),
        )
      );
    },

    async liveWorkspaces(appDriveId) {
      const lookup = await findWorkspace(appDriveId);
      return lookup.kind === "found" ? [lookup.workspace] : [];
    },

    workspaceState(workspaceId) {
      const doc = workspaces.get(workspaceId);
      return doc ? structuredClone(doc.state.global) : null;
    },

    operationLog(documentId) {
      return structuredClone(logs.get(documentId) ?? []);
    },

    async hostDid() {
      return (await host()).app.key;
    },

    genericCreate(input) {
      const documentType = input.documentType ?? WORKSPACE_TYPE;
      const id = nextId("generic");
      addHost({
        id,
        documentType,
        parentId: input.parentId ?? null,
        protected: input.protected ?? false,
        owner: input.owner.toLowerCase(),
        grants: [],
      });
      if (documentType === WORKSPACE_TYPE) {
        workspaces.set(id, BillingWorkspace.utils.createDocument());
      }
      return id;
    },

    genericMutate(documentId, actions) {
      return serialize(documentId, () => apply(documentId, actions));
    },

    async pushSync(documentId, action) {
      if (!action.context?.signer?.app.key) {
        return { kind: "denied", reason: "UNSIGNED" };
      }
      const [outcome] = await fake.genericMutate(documentId, [action]);
      return outcome;
    },

    setHostRow(documentId, patch) {
      const record = hosts.get(documentId);
      if (!record) throw new Error(`No host row for ${documentId}.`);
      if (patch.owner !== undefined) record.owner = patch.owner;
      if (patch.protected !== undefined) record.protected = patch.protected;
      if (patch.grants) record.grants = structuredClone(patch.grants);
      if (patch.extraParents) record.extraParents = [...patch.extraParents];
    },

    tamperInvoice(documentId, change) {
      const doc = invoices.get(documentId);
      if (!doc) throw new Error(`Invoice ${documentId} not found.`);
      const state = structuredClone(doc.state.global);
      change(state);
      invoices.set(documentId, {
        ...doc,
        state: { ...doc.state, global: state },
      });
    },

    tamperState(workspaceId, change) {
      const doc = workspaces.get(workspaceId);
      if (!doc) throw new Error(`Workspace ${workspaceId} not found.`);
      const state = structuredClone(doc.state.global);
      change(state);
      workspaces.set(workspaceId, {
        ...doc,
        state: { ...doc.state, global: state },
      });
    },

    async injectCandidate(row) {
      const [did] = await trustedDids();
      const store = await relationalDb.createNamespace<DB>(NAMESPACE);
      await index();
      await store
        .insertInto("billing_candidates")
        .values({
          workspace_document_id: row.workspaceId,
          app_drive_id: row.appDriveId,
          ledger_drive_id: row.ledgerDriveId,
          bootstrapped_at: row.bootstrappedAt,
          signer_did: did,
          configures: true,
          ordinal: row.ordinal ?? ++ordinal,
        })
        .execute();
    },
  };

  return fake;
}
