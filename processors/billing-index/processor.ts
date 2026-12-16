import { verifyActionSignature } from "@powerhousedao/reactor";
import {
  deletedDocumentId,
  RelationalDbProcessor,
  type IRelationalDb,
  type ProcessorFilter,
} from "@powerhousedao/shared/processors";
import {
  actionSigningTarget,
  type Action,
  type OperationWithContext,
} from "document-model";
import { up } from "./migrations.js";
import type { DB } from "./schema.js";

/**
 * A workspace a billing key anchors (design 07 A12, ADR 0019): the current
 * key K signed its BOOTSTRAP or a REANCHOR_WORKSPACE, or an earlier key
 * signed one of them before it stopped being current. A candidate only:
 * billing-api accepts it after checking the document.
 */
export type WorkspaceCandidate = {
  workspaceDocumentId: string;
  ledgerDriveId: string;
  /** The `at` in the signed input. Informational: the signer chose it. */
  bootstrappedAt: string;
  /**
   * The BOOTSTRAP's ordinal in the host's operation index, assigned by the
   * reactor when it stored the operation. Earliest wins (07c SM1).
   */
  ordinal: number;
  retired: boolean;
};

/**
 * Every candidate for an app drive, retired ones included, by ordinal then
 * document id. `available: false`: no billing key (`SIGNER_MISSING`), or no
 * processor has set the index up yet (`INDEX_NOT_READY`).
 */
export type WorkspaceCandidates =
  | { available: true; candidates: WorkspaceCandidate[] }
  | { available: false; reason: "SIGNER_MISSING" | "INDEX_NOT_READY" };

/** The host key as the index recorded it; `ready: false` before its tables exist. */
export type HostKey = { ready: false } | { ready: true; did: string | null };

export type CandidateOptions = {
  /**
   * ADR 0019, for the operator's re-anchor only: an earlier key's rows count
   * whenever they were stored, so an organization whose rotation cutoff was
   * lost (a read model rebuilt from nothing) can be found and re-anchored.
   */
  includeRotated?: boolean;
};

type Cutoff = { did: string; cutoff_ordinal: number };

const NAMESPACE = "BillingIndex";
const MAX_ID_LENGTH = 255;
// Postgres: undefined_table, invalid_schema_name.
const MISSING_RELATION_CODES = new Set(["42P01", "3F000"]);

/**
 * The did that signed this operation's action with a valid v2 signature for
 * this document and branch, or null. The v2 preimage binds the document id,
 * so a signature copied onto another document fails here even before
 * admission refuses it. Whether the did is trusted is decided at query time.
 */
export async function verifiedSignerOf(
  entry: OperationWithContext,
): Promise<string | null> {
  const { operation, context } = entry;
  if (operation.error !== undefined || operation.deniedReason !== undefined) {
    return null;
  }
  // Stored actions are untyped data: don't trust the signer's shape.
  const action: Action = operation.action;
  const key: unknown = (
    action.context?.signer as { app?: { key?: unknown } } | undefined
  )?.app?.key;
  if (!isId(key, 512) || !key.startsWith("did:key:")) return null;
  try {
    const verdict = await verifyActionSignature(
      action,
      actionSigningTarget(action, context.documentId, context.branch),
      "mutation",
    );
    return verdict.ok && verdict.scheme === "v2" ? key : null;
  } catch {
    return null;
  }
}

/**
 * Candidate index from an app drive to its Billing Workspace documents.
 * Records every validly signed BOOTSTRAP, RETIRE_WORKSPACE and
 * REANCHOR_WORKSPACE with its signer; only those a trusted billing key
 * signed count, and an earlier key's anchors only up to its cutoff (ADR
 * 0019). The host key signs every generic write, so it is never trusted.
 * Runs in Switchboard only.
 */
export class BillingIndex extends RelationalDbProcessor<DB> {
  private readonly trustedDids: readonly string[];
  private readonly hostDid: string | undefined;
  /** The rotation cutoffs `clear()` keeps across the rebuild (ADR 0019). */
  private carriedCutoffs: readonly Cutoff[] | undefined;

  constructor(
    namespace: string,
    filter: ProcessorFilter,
    relationalDb: IRelationalDb<DB>,
    driveId?: string,
    trustedDids: readonly string[] = [],
    hostDid?: string,
  ) {
    super(namespace, filter, relationalDb, driveId);
    this.hostDid = hostDid;
    // Never the host key, whatever the loader says (design 07 A12). The
    // first did is the current key: if it is the host key, trust nothing,
    // rather than promote an earlier key past its cutoff (ADR 0019).
    this.trustedDids =
      trustedDids[0] === hostDid
        ? []
        : [...new Set(trustedDids)].filter((did) => did !== hostDid);
  }

  async onOperations(operations: OperationWithContext[]): Promise<void> {
    for (const entry of operations) {
      const { operation, context } = entry;
      const deleted = deletedDocumentId(entry);
      if (deleted !== undefined) {
        // A refused deletion deleted nothing. The namespace is shared by
        // every drive, so a deletion never drops it.
        if (
          operation.error === undefined &&
          operation.deniedReason === undefined
        ) {
          await this.forget(deleted);
        }
        continue;
      }
      const type = operation.action.type;
      if (
        type !== "BOOTSTRAP" &&
        type !== "RETIRE_WORKSPACE" &&
        type !== "REANCHOR_WORKSPACE"
      ) {
        continue;
      }
      const signerDid = await verifiedSignerOf(entry);
      if (signerDid === null) continue;

      if (type === "REANCHOR_WORKSPACE") {
        const row = reanchorRow(entry, signerDid);
        if (!row) continue;
        // A repeat or a later replay changes nothing: the first ordinal stays.
        await this.relationalDb
          .insertInto("billing_reanchors")
          .values(row)
          .onConflict((oc) =>
            oc.columns(["workspace_document_id", "signer_did"]).doNothing(),
          )
          .execute();
      } else if (type === "BOOTSTRAP") {
        const row = candidateRow(entry, signerDid);
        if (!row) continue;
        // A repeat changes nothing: the first ordinal stays.
        await this.relationalDb
          .insertInto("billing_candidates")
          .values(row)
          .onConflict((oc) =>
            oc.columns(["workspace_document_id", "signer_did"]).doNothing(),
          )
          .execute();
      } else if (isId(context.documentId)) {
        await this.relationalDb
          .insertInto("billing_retirements")
          .values({
            workspace_document_id: context.documentId,
            signer_did: signerDid,
          })
          .onConflict((oc) =>
            oc.columns(["workspace_document_id", "signer_did"]).doNothing(),
          )
          .execute();
      }
    }
  }

  private async forget(documentId: string): Promise<void> {
    await this.relationalDb
      .deleteFrom("billing_candidates")
      .where("workspace_document_id", "=", documentId)
      .execute();
    await this.relationalDb
      .deleteFrom("billing_retirements")
      .where("workspace_document_id", "=", documentId)
      .execute();
    await this.relationalDb
      .deleteFrom("billing_reanchors")
      .where("workspace_document_id", "=", documentId)
      .execute();
  }

  /**
   * Drops and rebuilds the namespace, keeping the rotation cutoffs: they
   * record when each earlier key stopped being current, which a replay of
   * the operations cannot tell (ADR 0019).
   */
  override async clear(): Promise<void> {
    let kept: Cutoff[] = [];
    try {
      kept = (
        await this.relationalDb
          .selectFrom("billing_index_signer_cutoff")
          .select(["did", "cutoff_ordinal"])
          .execute()
      ).map((row) => ({
        did: row.did,
        cutoff_ordinal: Number(row.cutoff_ordinal),
      }));
    } catch (error) {
      if (!isMissingRelation(error)) throw error;
    }
    this.carriedCutoffs = kept;
    try {
      await super.clear();
    } finally {
      this.carriedCutoffs = undefined;
    }
  }

  /** The last ordinal `did` anchored at: its latest BOOTSTRAP or re-anchor row. */
  private async lastAnchorOrdinal(did: string): Promise<number> {
    const [bootstrap, reanchor] = await Promise.all([
      this.relationalDb
        .selectFrom("billing_candidates")
        .select((eb) => eb.fn.max("ordinal").as("last"))
        .where("signer_did", "=", did)
        .executeTakeFirst(),
      this.relationalDb
        .selectFrom("billing_reanchors")
        .select((eb) => eb.fn.max("ordinal").as("last"))
        .where("signer_did", "=", did)
        .executeTakeFirst(),
    ]);
    return Math.max(
      0,
      Number(bootstrap?.last ?? 0),
      Number(reanchor?.last ?? 0),
    );
  }

  onDisconnect(): Promise<void> {
    return Promise.resolve();
  }

  // One namespace for every drive: each drive's processor sees every drive's
  // documents, so one copy of the rows is enough.
  static override getNamespace(_driveId: string): string {
    return NAMESPACE;
  }

  // Also runs after clear(), so a rebuilt index knows the dids it trusts.
  override async initAndUpgrade(): Promise<void> {
    await up(this.relationalDb);
    const dids = this.trustedDids;
    await this.freezeRotatedKeys(dids);
    // Add before removing, so a reader never sees an empty list while K exists.
    if (dids.length > 0) {
      await this.relationalDb
        .insertInto("billing_index_signer")
        .values(dids.map((did) => ({ did })))
        .onConflict((oc) => oc.column("did").doNothing())
        .execute();
    }
    // The current key anchors without limit, also after a rollback to it.
    if (dids.length > 0) {
      await this.relationalDb
        .deleteFrom("billing_index_signer_cutoff")
        .where("did", "=", dids[0])
        .execute();
    }
    let stale = this.relationalDb.deleteFrom("billing_index_signer");
    if (dids.length > 0) stale = stale.where("did", "not in", dids);
    await stale.execute();

    if (this.hostDid !== undefined) {
      await this.relationalDb
        .insertInto("billing_index_host_key")
        .values({ did: this.hostDid })
        .onConflict((oc) => oc.column("did").doNothing())
        .execute();
      await this.relationalDb
        .deleteFrom("billing_index_host_key")
        .where("did", "!=", this.hostDid)
        .execute();
    }
  }

  /**
   * ADR 0019: before trusting `dids` (current key first), gives every key
   * that stops being current, or is listed as earlier, a cutoff: the last
   * ordinal it anchored by now. Rows it adds later anchor nothing, so a
   * rotated or leaked key never sets up a new organization. A cutoff, once
   * set, stays until its key is current again; `clear()` keeps them.
   */
  private async freezeRotatedKeys(dids: readonly string[]): Promise<void> {
    const db = this.relationalDb;
    const carried = this.carriedCutoffs ?? [];
    if (carried.length > 0) {
      await db
        .insertInto("billing_index_signer_cutoff")
        .values([...carried])
        .onConflict((oc) => oc.column("did").doNothing())
        .execute();
    }
    const [current, ...previous] = dids;
    const frozen = new Set(
      (
        await db
          .selectFrom("billing_index_signer_cutoff")
          .select("did")
          .execute()
      ).map((row) => row.did),
    );
    // The keys the stored trust set treats as current.
    const wasCurrent = (
      await db.selectFrom("billing_index_signer").select("did").execute()
    )
      .map((row) => row.did)
      .filter((did) => !frozen.has(did));
    for (const did of new Set([...wasCurrent, ...previous])) {
      if (did === current || frozen.has(did)) continue;
      await db
        .insertInto("billing_index_signer_cutoff")
        .values({ did, cutoff_ordinal: await this.lastAnchorOrdinal(did) })
        .onConflict((oc) => oc.column("did").doNothing())
        .execute();
    }
  }

  /**
   * Every workspace a billing key anchors for an app drive (ADR 0019): its
   * BOOTSTRAP was signed, or a REANCHOR_WORKSPACE naming the same app drive
   * and ledger was signed, by the current key, or by an earlier key at or
   * before its cutoff. Retired ones and ones the reducer refused included,
   * earliest BOOTSTRAP ordinal first. billing-api decides against the
   * documents. Trusted server-side lookup: the caller checks its own access
   * to the app drive. `expectedSigners`: the caller's trust set, current
   * key first.
   */
  static async findWorkspaceCandidates(
    db: IRelationalDb<any>,
    appDriveId: string,
    expectedSigners?: readonly string[],
    options: CandidateOptions = {},
  ): Promise<WorkspaceCandidates> {
    const query = BillingIndex.query(NAMESPACE, db);
    try {
      const signers = (
        await query.selectFrom("billing_index_signer").select("did").execute()
      ).map((row) => row.did);
      const cutoffs = new Map(
        signers.length === 0
          ? []
          : (
              await query
                .selectFrom("billing_index_signer_cutoff")
                .select(["did", "cutoff_ordinal"])
                .where("did", "in", signers)
                .execute()
            ).map((row) => [row.did, Number(row.cutoff_ordinal)] as const),
      );
      const current = signers.filter((did) => !cutoffs.has(did));
      // A processor restart or key rotation can leave an older trust set in
      // storage. Refuse the lookup until the API and processor agree, on
      // the dids and on which one is current.
      if (
        signers.length === 0 ||
        (expectedSigners &&
          (signers.length !== expectedSigners.length ||
            signers.some((did) => !expectedSigners.includes(did)) ||
            current.length !== 1 ||
            current[0] !== expectedSigners[0]))
      ) {
        return { available: false, reason: "SIGNER_MISSING" };
      }
      // A did no longer (or not yet) trusted doesn't count; an earlier key
      // counts only up to its cutoff.
      const anchors = (did: string, ordinal: unknown) => {
        if (!signers.includes(did)) return false;
        const cutoff = cutoffs.get(did);
        return (
          cutoff === undefined ||
          options.includeRotated === true ||
          Number(ordinal) <= cutoff
        );
      };
      const vouching = (
        await query
          .selectFrom("billing_reanchors")
          .select(["workspace_document_id", "ledger_drive_id", "signer_did"])
          .select("ordinal")
          .where("app_drive_id", "=", appDriveId)
          .where("signer_did", "in", signers)
          .execute()
      ).filter((row) => anchors(row.signer_did, row.ordinal));
      const vouchedIds = [
        ...new Set(vouching.map((row) => row.workspace_document_id)),
      ];
      const rows = (
        await query
          .selectFrom("billing_candidates")
          .select([
            "workspace_document_id as workspaceDocumentId",
            "ledger_drive_id as ledgerDriveId",
            "bootstrapped_at as bootstrappedAt",
            "ordinal",
            "signer_did as signerDid",
          ])
          .where("app_drive_id", "=", appDriveId)
          .where((eb) =>
            vouchedIds.length === 0
              ? eb("signer_did", "in", signers)
              : eb.or([
                  eb("signer_did", "in", signers),
                  eb("workspace_document_id", "in", vouchedIds),
                ]),
          )
          .orderBy("ordinal")
          .orderBy("workspace_document_id")
          .execute()
      )
        .filter(
          (row) =>
            anchors(row.signerDid, row.ordinal) ||
            vouching.some(
              (reanchor) =>
                reanchor.workspace_document_id === row.workspaceDocumentId &&
                reanchor.ledger_drive_id === row.ledgerDriveId,
            ),
        )
        .map(({ signerDid: _signer, ...row }) => row);
      const retired = new Set(
        rows.length === 0
          ? []
          : (
              await query
                .selectFrom("billing_retirements")
                .select("workspace_document_id")
                .where(
                  "workspace_document_id",
                  "in",
                  rows.map((row) => row.workspaceDocumentId),
                )
                .where("signer_did", "in", signers)
                .execute()
            ).map((row) => row.workspace_document_id),
      );
      // Two trusted signers on one document: its earliest row stands.
      const seen = new Set<string>();
      const candidates: WorkspaceCandidate[] = [];
      for (const row of rows) {
        if (seen.has(row.workspaceDocumentId)) continue;
        seen.add(row.workspaceDocumentId);
        candidates.push({
          ...row,
          ordinal: Number(row.ordinal),
          retired: retired.has(row.workspaceDocumentId),
        });
      }
      return { available: true, candidates };
    } catch (error) {
      if (isMissingRelation(error)) {
        return { available: false, reason: "INDEX_NOT_READY" };
      }
      throw error;
    }
  }

  /**
   * Whether `did` signed this workspace's BOOTSTRAP, or a re-anchor naming
   * its BOOTSTRAP's app drive and ledger (ADR 0019). False before the index
   * is set up.
   */
  static async anchoredBy(
    db: IRelationalDb<any>,
    workspaceDocumentId: string,
    did: string,
  ): Promise<boolean> {
    const query = BillingIndex.query(NAMESPACE, db);
    try {
      const bootstraps = await query
        .selectFrom("billing_candidates")
        .select(["signer_did", "app_drive_id", "ledger_drive_id"])
        .where("workspace_document_id", "=", workspaceDocumentId)
        .execute();
      if (bootstraps.some((row) => row.signer_did === did)) return true;
      const reanchors = await query
        .selectFrom("billing_reanchors")
        .select(["app_drive_id", "ledger_drive_id"])
        .where("workspace_document_id", "=", workspaceDocumentId)
        .where("signer_did", "=", did)
        .execute();
      return reanchors.some((reanchor) =>
        bootstraps.some(
          (row) =>
            row.app_drive_id === reanchor.app_drive_id &&
            row.ledger_drive_id === reanchor.ledger_drive_id,
        ),
      );
    } catch (error) {
      if (isMissingRelation(error)) return false;
      throw error;
    }
  }

  /**
   * The Switchboard host key's did as the processor host reported it, or
   * null before any processor has run. billing-api refuses a K equal to it.
   */
  static async hostKeyDid(db: IRelationalDb<any>): Promise<string | null> {
    const hostKey = await BillingIndex.hostKey(db);
    return hostKey.ready ? hostKey.did : null;
  }

  /**
   * The host key's did, told apart from an index that is not set up yet or
   * is being rebuilt (its tables are missing): `ready: false` then, which
   * billing-api answers as "not ready", not as a missing billing key (C12).
   * `did: null` once set up: the host reported no key.
   */
  static async hostKey(db: IRelationalDb<any>): Promise<HostKey> {
    try {
      const row = await BillingIndex.query(NAMESPACE, db)
        .selectFrom("billing_index_host_key")
        .select("did")
        .executeTakeFirst();
      return { ready: true, did: row?.did ?? null };
    } catch (error) {
      if (isMissingRelation(error)) return { ready: false };
      throw error;
    }
  }
}

function isMissingRelation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && MISSING_RELATION_CODES.has(code);
}

function isId(value: unknown, max = MAX_ID_LENGTH): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

/** The row a REANCHOR_WORKSPACE gives, or null when its input is malformed. */
function reanchorRow(entry: OperationWithContext, signerDid: string) {
  const workspaceDocumentId = entry.context.documentId;
  const ordinal = entry.context.ordinal;
  if (!isId(workspaceDocumentId)) return null;
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return null;
  const { appDriveId, ledgerDriveId } = (entry.operation.action.input ??
    {}) as Record<string, unknown>;
  if (!isId(appDriveId) || !isId(ledgerDriveId)) return null;
  return {
    workspace_document_id: workspaceDocumentId,
    signer_did: signerDid,
    app_drive_id: appDriveId,
    ledger_drive_id: ledgerDriveId,
    ordinal,
  };
}

/** The row a BOOTSTRAP gives, or null when its input is malformed. */
function candidateRow(entry: OperationWithContext, signerDid: string) {
  const workspaceDocumentId = entry.context.documentId;
  const ordinal = entry.context.ordinal;
  if (!isId(workspaceDocumentId)) return null;
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return null;
  const { appDriveId, ledgerDriveId, at } = (entry.operation.action.input ??
    {}) as Record<string, unknown>;
  if (!isId(appDriveId) || !isId(ledgerDriveId) || typeof at !== "string") {
    return null;
  }
  const time = Date.parse(at);
  if (Number.isNaN(time)) return null;
  return {
    workspace_document_id: workspaceDocumentId,
    signer_did: signerDid,
    app_drive_id: appDriveId,
    ledger_drive_id: ledgerDriveId,
    bootstrapped_at: new Date(time).toISOString(),
    ordinal,
  };
}
