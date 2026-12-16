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
 * A workspace whose BOOTSTRAP a trusted billing key (K or a predecessor)
 * signed. A candidate only: billing-api accepts it after checking the
 * document (design 07 A12).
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
 * Records every validly signed BOOTSTRAP and RETIRE_WORKSPACE with its
 * signer; only those signed by a trusted billing key count. The host key
 * signs every generic write, so it is never trusted. Runs in Switchboard only.
 */
export class BillingIndex extends RelationalDbProcessor<DB> {
  private readonly trustedDids: readonly string[];
  private readonly hostDid: string | undefined;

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
    // Never the host key, whatever the loader says (design 07 A12).
    this.trustedDids = [...new Set(trustedDids)].filter(
      (did) => did !== hostDid,
    );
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
      if (type !== "BOOTSTRAP" && type !== "RETIRE_WORKSPACE") continue;
      const signerDid = await verifiedSignerOf(entry);
      if (signerDid === null) continue;

      if (type === "BOOTSTRAP") {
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
    // Add before removing, so a reader never sees an empty list while K exists.
    if (dids.length > 0) {
      await this.relationalDb
        .insertInto("billing_index_signer")
        .values(dids.map((did) => ({ did })))
        .onConflict((oc) => oc.column("did").doNothing())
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
   * Every workspace a trusted billing key signed a BOOTSTRAP for, for an app
   * drive: retired ones and ones the reducer refused included, earliest
   * ordinal first. billing-api decides against the documents. Trusted
   * server-side lookup: the caller checks its own access to the app drive.
   */
  static async findWorkspaceCandidates(
    db: IRelationalDb<any>,
    appDriveId: string,
    expectedSigners?: readonly string[],
  ): Promise<WorkspaceCandidates> {
    const query = BillingIndex.query(NAMESPACE, db);
    try {
      const signers = (
        await query.selectFrom("billing_index_signer").select("did").execute()
      ).map((row) => row.did);
      // A processor restart or key rotation can leave an older trust set in
      // storage. Refuse the lookup until the API and processor agree.
      if (
        signers.length === 0 ||
        (expectedSigners &&
          (signers.length !== expectedSigners.length ||
            signers.some((did) => !expectedSigners.includes(did))))
      ) {
        return { available: false, reason: "SIGNER_MISSING" };
      }
      const rows = await query
        .selectFrom("billing_candidates")
        .select([
          "workspace_document_id as workspaceDocumentId",
          "ledger_drive_id as ledgerDriveId",
          "bootstrapped_at as bootstrappedAt",
          "ordinal",
        ])
        .where("app_drive_id", "=", appDriveId)
        // A did no longer (or not yet) trusted doesn't count.
        .where("signer_did", "in", signers)
        .orderBy("ordinal")
        .orderBy("workspace_document_id")
        .execute();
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
