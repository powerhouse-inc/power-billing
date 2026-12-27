import { verifyActionSignature } from "@powerhousedao/reactor";
import {
  deletedDocumentId,
  RelationalDbProcessor,
  type IRelationalDb,
  type IRelationalQueryBuilder,
  type ProcessorFilter,
} from "@powerhousedao/shared/processors";
import {
  actionSigningTarget,
  type Action,
  type OperationWithContext,
} from "document-model";
import { sql } from "kysely";
import { BillingWorkspaceV1 } from "../../document-models/billing-workspace/index.js";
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
   * reactor when it stored the operation. For audit only. A
   * workspace counted only through a re-anchor keeps it if a billing key
   * anchored that BOOTSTRAP; otherwise it ranks at its earliest counted
   * re-anchor (ADR 0019).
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
  | {
      available: true;
      candidates: WorkspaceCandidate[];
      boundWorkspaceId?: string;
    }
  | { available: false; reason: "SIGNER_MISSING" | "INDEX_NOT_READY" };

/** The host key as the index recorded it; `ready: false` before its tables exist. */
export type HostKey = { ready: false } | { ready: true; did: string | null };

/**
 * The operator's key rotation record (ADR 0019, security review 31), from
 * configuration: each earlier key's cutoff, the last operation-index ordinal
 * it anchors, and an optional reinstatement of a rotated-out key. The index
 * never computes, raises or deletes a cutoff.
 */
export type KeyRotation = {
  /** `BILLING_SIGNER_PREVIOUS_DIDS` entries `did@<cutoff>`, by did. */
  cutoffs?: Readonly<Record<string, number>>;
  /** `BILLING_SIGNER_REINSTATE=did@<from>`: trust that key again after `from`. */
  reinstate?: { did: string; from: number };
};

/** A workspace's BOOTSTRAP as the index recorded it, for the operator. */
export type RecordedBootstrap = { signerDid: string; ordinal: number };

/** A rotated-out key's record: its first cutoff and its reinstatements. */
type KeyRecord = {
  /** Null: rotated out without a recorded cutoff, so it anchors nothing. */
  cutoff: number | null;
  /** `until` null: open, the key is current again. */
  windows: { from: number; until: number | null }[];
};

/** The stored trust set, as every lookup reads it. */
type StoredTrust = {
  signers: string[];
  current: string;
  /** Whether `did`'s BOOTSTRAP or re-anchor at `ordinal` counts. */
  anchors(did: string, ordinal: number): boolean;
  /**
   * Whether `did` anchored `ordinal` by the rotation record, whether or not
   * it is listed now: the current key, or an earlier key at or below its
   * cutoff or inside a closed reinstatement. Never counts a row by itself.
   */
  anchoredByRecord(did: string, ordinal: number): boolean;
};

const NAMESPACE = "BillingIndex";
const MAX_ID_LENGTH = 255;
/** The tables a replay rebuilds; `clear()` drops only these. */
const REPLAYED_TABLES = [
  "billing_candidates",
  "billing_retirements",
  "billing_reanchors",
  "billing_deletions",
] as const;
// Postgres: undefined_table, invalid_schema_name.
const MISSING_RELATION_CODES = new Set(["42P01", "3F000"]);

/**
 * The did that signed this operation's action with a valid v2 signature for
 * this document and branch, or null. The v2 preimage binds the document id,
 * so a signature copied onto another document fails here even before
 * admission refuses it. Whether the did is trusted is decided at query time.
 *
 * It never reads `operation.error`. The operation index stores no `error`,
 * so a replay, a rebuild, a new processor's catch-up and the reactor's sweep
 * of missed operations deliver a refused operation without it (security
 * review 31b, H-A). The index records attempts on every path, so
 * it reaches the same rows live and after a replay, and the operator's audit
 * queries see every row a lookup can count. Input validation determines
 * which attempt can configure a workspace (ADR 0019). `deniedReason` is stored in the operation index,
 * so a denial is skipped on every path.
 */
export async function verifiedSignerOf(
  entry: OperationWithContext,
): Promise<string | null> {
  const { operation, context } = entry;
  if (operation.deniedReason !== undefined) return null;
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
 * Records BOOTSTRAP attempts and validly signed RETIRE_WORKSPACE and
 * REANCHOR_WORKSPACE with its signer; only those a trusted billing key
 * signed count, and an earlier key's anchors only up to its cutoff (ADR
 * 0019). The host key signs every generic write, so it is never trusted.
 * Runs in Switchboard only.
 */
export class BillingIndex extends RelationalDbProcessor<DB> {
  private readonly trustedDids: readonly string[];
  private readonly hostDid: string | undefined;
  private readonly rotation: KeyRotation;
  /** The drive whose processor replays the history; undefined: this one. */
  private readonly replayedBy: string | undefined;

  constructor(
    namespace: string,
    filter: ProcessorFilter,
    relationalDb: IRelationalDb<DB>,
    driveId?: string,
    trustedDids: readonly string[] = [],
    hostDid?: string,
    rotation: KeyRotation = {},
    replayedBy?: string,
  ) {
    super(namespace, filter, relationalDb, driveId);
    this.replayedBy = replayedBy;
    this.hostDid = hostDid;
    this.rotation = rotation;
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
        // A denied deletion deleted nothing; `deniedReason` survives a
        // replay, `error` does not, so a deletion counts whatever its
        // `error`. It forgets only the document whose stream holds it, as
        // the reactor stores every deletion. The namespace is shared by
        // every drive, so a deletion never drops it.
        if (
          operation.deniedReason === undefined &&
          deleted === context.documentId &&
          isId(deleted)
        ) {
          await this.relationalDb
            .insertInto("billing_deletions")
            .values({ workspace_document_id: deleted })
            .onConflict((oc) => oc.doNothing())
            .execute();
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
      if (operation.deniedReason !== undefined) continue;
      // Only the global scope runs the workspace reducer; the same action
      // stored on another scope configures, re-anchors and retires nothing.
      if (context.scope !== "global" || operation.action.scope !== "global") {
        continue;
      }
      const signerDid = await verifiedSignerOf(entry);
      if (type === "BOOTSTRAP") {
        const row = candidateRow(entry, signerDid ?? "");
        if (!row) continue;
        await this.relationalDb
          .insertInto("billing_candidates")
          .values(row)
          .onConflict((oc) =>
            oc
              .columns(["workspace_document_id", "ordinal"])
              .doUpdateSet({ configures: row.configures })
              .where("billing_candidates.configures", "is", null),
          )
          .execute();
      } else if (!signerDid) {
        continue;
      } else if (type === "REANCHOR_WORKSPACE") {
        const row = reanchorRow(entry, signerDid);
        if (!row) continue;
        await this.relationalDb
          .insertInto("billing_reanchors")
          .values(row)
          .onConflict((oc) => oc.doNothing())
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
      // Document and global scopes can arrive in either order. Check after
      // insertion so a concurrent delete cannot leave a resurrected row.
      if (
        await this.relationalDb
          .selectFrom("billing_deletions")
          .select("workspace_document_id")
          .where("workspace_document_id", "=", context.documentId)
          .executeTakeFirst()
      ) {
        await this.forget(context.documentId);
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
   * Rebuilds what a replay can rebuild: drops only the rows taken from
   * operations, never the namespace. The trust set and the operator's
   * rotation record stay in place, so a crash or another processor's setup
   * in the middle loses or zeroes nothing (security review 31, L1, L2).
   * Refused, before anything is dropped, where the host might replay only
   * what came after this processor started.
   */
  override async clear(): Promise<void> {
    if (this.replayedBy !== undefined) {
      throw new Error(
        `Only the billing index of drive ${this.replayedBy} replays the history. Rerun that one. If the drive is gone, restart Switchboard first.`,
      );
    }
    for (const table of REPLAYED_TABLES) {
      await this.relationalDb.schema.dropTable(table).ifExists().execute();
    }
    await this.initAndUpgrade();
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
    // Without a usable key this replica changes no trust another replica
    // relies on: billing-api refuses without K anyway (POC-C).
    if (this.trustedDids.length > 0) await this.applyKeyConfiguration();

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
   * ADR 0019, security review 31: records the operator's rotation record,
   * then the trust set, current key first. A configuration whose current key
   * was rotated out, and is not validly reinstated, trusts nothing and
   * changes nothing stored: a stale replica, a restored secret or a rollback
   * can neither reopen that key nor freeze the real current one (H1).
   * Records are only added or lowered, never raised or deleted.
   */
  private async applyKeyConfiguration(): Promise<void> {
    const db = this.relationalDb;
    const [current, ...previous] = this.trustedDids;
    // The trust set before the records: another replica writes its records
    // before its trust set, so a key this boot sees in the trust set has its
    // record seen too, and is never mistaken for one that left unlisted.
    const storedSigners = (
      await db.selectFrom("billing_index_signer").select("did").execute()
    ).map((row) => row.did);
    const storedCurrent = (
      await db
        .selectFrom("billing_index_signer_current")
        .select("did")
        .execute()
    ).map((row) => row.did);
    const records = await this.keyRecords();

    const record = records.get(current);
    if (this.rotation.reinstate && !record) {
      console.warn(
        "[billing-index] SIGNER_ROTATED_OUT: reinstatement requires a saved rotation record.",
      );
      return;
    }
    let reinstateFrom: number | undefined;
    if (record && !record.windows.some((window) => window.until === null)) {
      reinstateFrom = await this.validReinstatement(current, record);
      if (reinstateFrom === undefined) {
        console.warn(
          `[billing-index] SIGNER_ROTATED_OUT: ${current} was rotated out, so this configuration trusts no billing key and changes nothing. Start with the current billing key, or reinstate this one with BILLING_SIGNER_REINSTATE=<did>@<from> (BILLING-OPERATOR.md).`,
        );
        return;
      }
    }

    // 1. The rotation record, before the trust set: a crash in between
    // leaves a stored current key that is rotated out, which every lookup
    // refuses (fails closed).
    const cutoffs = this.rotation.cutoffs ?? {};
    for (const did of previous) {
      const cutoff = Object.hasOwn(cutoffs, did) ? cutoffs[did] : undefined;
      if (cutoff === undefined || !Number.isSafeInteger(cutoff) || cutoff < 0) {
        console.warn(
          `[billing-index] SIGNER_CUTOFF_MISSING: ${did} is listed in BILLING_SIGNER_PREVIOUS_DIDS without a cutoff (did@<ordinal>), so it anchors nothing beyond a cutoff recorded before.`,
        );
        await this.recordRotatedOut(did);
      } else {
        await this.recordCutoff(did, cutoff);
      }
    }
    // A key that leaves without being listed is recorded too, so it can
    // never become current again by mistake.
    for (const did of new Set([...storedSigners, ...storedCurrent])) {
      if (did === current || previous.includes(did)) continue;
      if (!records.has(did)) {
        console.warn(
          `[billing-index] SIGNER_DROPPED: ${did} stopped being the billing key without a cutoff in BILLING_SIGNER_PREVIOUS_DIDS; it anchors nothing until you list it with one.`,
        );
      }
      await this.recordRotatedOut(did);
    }
    if (reinstateFrom !== undefined) {
      // A conflict is only another processor of this boot inserting it.
      await db
        .insertInto("billing_index_signer_reinstated")
        .values({ did: current, from_ordinal: reinstateFrom })
        .onConflict((oc) => oc.columns(["did", "from_ordinal"]).doNothing())
        .execute();
    }

    // 2. The trust set. Add before removing, so a reader never sees an
    // empty list while K exists.
    await db
      .insertInto("billing_index_signer")
      .values(this.trustedDids.map((did) => ({ did })))
      .onConflict((oc) => oc.column("did").doNothing())
      .execute();
    await db
      .insertInto("billing_index_signer_current")
      .values({ did: current })
      .onConflict((oc) => oc.column("did").doNothing())
      .execute();
    await db
      .deleteFrom("billing_index_signer_current")
      .where("did", "!=", current)
      .execute();
    await db
      .deleteFrom("billing_index_signer")
      .where("did", "not in", this.trustedDids)
      .execute();
  }

  /** Every rotated-out key's record, by did. */
  private async keyRecords(): Promise<Map<string, KeyRecord>> {
    const db = this.relationalDb;
    const records = new Map<string, KeyRecord>();
    for (const row of await db
      .selectFrom("billing_index_signer_cutoff")
      .select(["did", "cutoff_ordinal"])
      .execute()) {
      records.set(row.did, {
        cutoff: ordinalOrNull(row.cutoff_ordinal),
        windows: [],
      });
    }
    for (const row of await db
      .selectFrom("billing_index_signer_reinstated")
      .select(["did", "from_ordinal", "until_ordinal"])
      .execute()) {
      records.get(row.did)?.windows.push({
        from: Number(row.from_ordinal),
        until: ordinalOrNull(row.until_ordinal),
      });
    }
    return records;
  }

  /**
   * `BILLING_SIGNER_REINSTATE`'s `from` when it validly reinstates `did`:
   * it names `did`, `from` is at or above every cutoff `did` had, and above
   * every earlier reinstatement's start. So rows between its cutoff and
   * `from` never count (H1), and a configuration that reinstated it before
   * can never reopen it, even after its cutoff was lowered. Also refused
   * when the index already holds a row `did` signed above `from`: a guard
   * against a stale reading of the head, not a defence.
   */
  private async validReinstatement(
    did: string,
    record: KeyRecord,
  ): Promise<number | undefined> {
    const reinstate = this.rotation.reinstate;
    if (
      reinstate?.did !== did ||
      !Number.isSafeInteger(reinstate.from) ||
      reinstate.from < 0
    ) {
      return undefined;
    }
    const reused = record.windows.some(
      (window) =>
        reinstate.from <= window.from || reinstate.from < (window.until ?? 0),
    );
    if (reinstate.from < (record.cutoff ?? 0) || reused) return undefined;
    for (const table of ["billing_candidates", "billing_reanchors"] as const) {
      const later = await this.relationalDb
        .selectFrom(table)
        .select("ordinal")
        .where("signer_did", "=", did)
        .where("ordinal", ">", reinstate.from)
        .executeTakeFirst();
      if (later) return undefined;
    }
    return reinstate.from;
  }

  /**
   * The operator's cutoff for an earlier key: recorded, or lowered, never
   * raised. Closes the key's open reinstatement at it, and lowers earlier
   * reinstatements to it.
   */
  private async recordCutoff(did: string, cutoff: number): Promise<void> {
    await this.relationalDb
      .insertInto("billing_index_signer_cutoff")
      .values({ did, cutoff_ordinal: cutoff })
      .onConflict((oc) =>
        oc.column("did").doUpdateSet((eb) => ({
          // least() skips a null: an unrecorded cutoff takes this one.
          cutoff_ordinal: eb.fn("least", [
            eb.ref("billing_index_signer_cutoff.cutoff_ordinal"),
            eb.ref("excluded.cutoff_ordinal"),
          ]),
        })),
      )
      .execute();
    await this.relationalDb
      .updateTable("billing_index_signer_reinstated")
      .set((eb) => ({
        until_ordinal: eb.fn("least", [
          eb.ref("until_ordinal"),
          eb.val(cutoff),
        ]),
      }))
      .where("did", "=", did)
      .execute();
  }

  /**
   * An earlier key without a cutoff in this configuration: recorded as
   * rotated out (nothing more if it already is), and an open reinstatement
   * closed where it started, so it anchors nothing new.
   */
  private async recordRotatedOut(did: string): Promise<void> {
    await this.relationalDb
      .insertInto("billing_index_signer_cutoff")
      .values({ did, cutoff_ordinal: null })
      .onConflict((oc) => oc.column("did").doNothing())
      .execute();
    await this.relationalDb
      .updateTable("billing_index_signer_reinstated")
      .set({ until_ordinal: sql.ref<number>("from_ordinal") })
      .where("did", "=", did)
      .where("until_ordinal", "is", null)
      .execute();
  }

  /**
   * Every workspace a billing key anchors for an app drive (ADR 0019): its
   * BOOTSTRAP was signed, or a later REANCHOR_WORKSPACE naming the same app
   * drive and ledger was signed, by the current key, or by an earlier key at
   * or below the cutoff the operator recorded for it. No option bypasses a
   * cutoff. Only the first configuring input is eligible, even if an earlier
   * attempt used the same key. billing-api checks the binding and document.
   * Trusted server-side lookup: the caller checks its own access to the app
   * drive. `expectedSigners`: the caller's trust set, current key first.
   */
  static async findWorkspaceCandidates(
    db: IRelationalDb<any>,
    appDriveId: string,
    expectedSigners?: readonly string[],
  ): Promise<WorkspaceCandidates> {
    const query = BillingIndex.query(NAMESPACE, db);
    try {
      const trust = await BillingIndex.storedTrust(query);
      // A processor restart or key rotation can leave an older trust set in
      // storage. Refuse the lookup until the API and processor agree, on
      // the dids and on which one is current.
      if (
        trust === null ||
        (expectedSigners &&
          (trust.signers.length !== expectedSigners.length ||
            trust.signers.some((did) => !expectedSigners.includes(did)) ||
            trust.current !== expectedSigners[0]))
      ) {
        return { available: false, reason: "SIGNER_MISSING" };
      }
      const { signers } = trust;
      const [unvalidated, binding, reanchorRows] = await Promise.all([
        // Pre-31e rows have no input verdict. Never present an upgrade as
        // an empty drive before the required full replay, whichever key
        // signed them: a re-anchored organization's first row may name a
        // key that is no longer listed.
        query
          .selectFrom("billing_candidates")
          .select("ordinal")
          .where("app_drive_id", "=", appDriveId)
          .where("configures", "is", null)
          .limit(1)
          .executeTakeFirst(),
        query
          .selectFrom("billing_workspace_bindings")
          .select("workspace_document_id")
          .where("app_drive_id", "=", appDriveId)
          .executeTakeFirst(),
        query
          .selectFrom("billing_reanchors")
          .select([
            "workspace_document_id as workspaceDocumentId",
            "app_drive_id as appDriveId",
            "ledger_drive_id as ledgerDriveId",
            "signer_did as signerDid",
            "ordinal",
          ])
          .where("app_drive_id", "=", appDriveId)
          .where("signer_did", "in", signers)
          .execute(),
      ]);
      if (unvalidated) {
        return { available: false, reason: "INDEX_NOT_READY" };
      }
      const anchors = (did: string, ordinal: unknown) =>
        trust.anchors(did, Number(ordinal));
      const vouching = reanchorRows.filter((row) =>
        anchors(row.signerDid, row.ordinal),
      );
      const vouchedIds = [
        ...new Set(vouching.map((row) => row.workspaceDocumentId)),
      ];
      const rows = (
        await query
          .selectFrom("billing_candidates")
          .where("configures", "=", true)
          .where("signer_did", "!=", "")
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom("billing_candidates as prior")
                  .select("prior.ordinal")
                  .whereRef(
                    "prior.workspace_document_id",
                    "=",
                    "billing_candidates.workspace_document_id",
                  )
                  .where("prior.configures", "=", true)
                  .whereRef("prior.ordinal", "<", "billing_candidates.ordinal"),
              ),
            ),
          )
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
          .execute()
      )
        .flatMap(({ signerDid, ...row }) => {
          const ordinal = Number(row.ordinal);
          if (anchors(signerDid, ordinal)) return [{ ...row, ordinal }];
          const reanchors = vouching
            .filter((reanchor) => vouches(reanchor, { ...row, appDriveId }))
            .map((reanchor) => Number(reanchor.ordinal));
          if (reanchors.length === 0) return [];
          // A re-anchor keeps the BOOTSTRAP's place only if a billing key
          // anchored that BOOTSTRAP, listed now or not. Otherwise the
          // audit order starts at the first qualifying re-anchor.
          return [
            {
              ...row,
              ordinal: trust.anchoredByRecord(signerDid, ordinal)
                ? ordinal
                : Math.min(...reanchors),
            },
          ];
        })
        // Stable audit order. A lower ordinal cannot override a binding.
        .sort(
          (a, b) =>
            a.ordinal - b.ordinal ||
            (a.workspaceDocumentId < b.workspaceDocumentId ? -1 : 1),
        );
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
      const candidates = rows.map((row) => ({
        ...row,
        retired: retired.has(row.workspaceDocumentId),
      }));
      return {
        available: true,
        candidates,
        ...(binding && { boundWorkspaceId: binding.workspace_document_id }),
      };
    } catch (error) {
      if (isMissingRelation(error)) {
        return { available: false, reason: "INDEX_NOT_READY" };
      }
      throw error;
    }
  }

  /** Only the creator of a successfully bootstrapped document calls this.
   * The unique drive key arbitrates across processes, even before delivery. */
  static async bindWorkspace(
    db: IRelationalDb,
    appDriveId: string,
    workspaceId: string,
  ): Promise<string> {
    const store = await db.createNamespace<DB>(NAMESPACE);
    await store
      .insertInto("billing_workspace_bindings")
      .values({ app_drive_id: appDriveId, workspace_document_id: workspaceId })
      .onConflict((oc) => oc.column("app_drive_id").doNothing())
      .execute();
    const row = await store
      .selectFrom("billing_workspace_bindings")
      .select("workspace_document_id")
      .where("app_drive_id", "=", appDriveId)
      .executeTakeFirstOrThrow();
    return row.workspace_document_id;
  }

  static async indexedAppDrives(db: IRelationalDb): Promise<string[]> {
    try {
      const query = BillingIndex.query(NAMESPACE, db);
      const trust = await BillingIndex.storedTrust(query);
      if (!trust) return [];
      const rows = await query
        .selectFrom("billing_candidates")
        .select(["app_drive_id", "signer_did", "ordinal"])
        .where("signer_did", "in", trust.signers)
        .unionAll(
          query
            .selectFrom("billing_reanchors")
            .select(["app_drive_id", "signer_did", "ordinal"])
            .where("signer_did", "in", trust.signers),
        )
        .orderBy("app_drive_id")
        .execute();
      return [
        ...new Set(
          rows
            .filter((row) => trust.anchors(row.signer_did, Number(row.ordinal)))
            .map((row) => row.app_drive_id),
        ),
      ];
    } catch (error) {
      if (isMissingRelation(error)) return [];
      throw error;
    }
  }

  /**
   * The stored trust set, or null when no key may be trusted: no signer, no
   * single current key, or a current key that was rotated out and is not
   * reinstated (as when two replicas race, H1). An earlier key anchors an
   * ordinal at or below its recorded cutoff, or inside a reinstatement;
   * one without a recorded cutoff anchors nothing.
   */
  private static async storedTrust(
    query: IRelationalQueryBuilder<DB>,
  ): Promise<StoredTrust | null> {
    const [signerRows, currentRows, cutoffRows, windowRows] = await Promise.all(
      [
        query.selectFrom("billing_index_signer").select("did").execute(),
        query
          .selectFrom("billing_index_signer_current")
          .select("did")
          .execute(),
        // Every key's record, listed now or not: a dropped key's record still
        // says where a re-anchored workspace ranks.
        query
          .selectFrom("billing_index_signer_cutoff")
          .select(["did", "cutoff_ordinal"])
          .execute(),
        query
          .selectFrom("billing_index_signer_reinstated")
          .select(["did", "from_ordinal", "until_ordinal"])
          .execute(),
      ],
    );
    const signers = signerRows.map((row) => row.did);
    if (signers.length === 0 || currentRows.length !== 1) return null;
    const current = currentRows[0].did;
    if (!signers.includes(current)) return null;
    const cutoffs = new Map(
      cutoffRows.map(
        (row) => [row.did, ordinalOrNull(row.cutoff_ordinal)] as const,
      ),
    );
    const windows = windowRows.map((row) => ({
      did: row.did,
      from: Number(row.from_ordinal),
      until: ordinalOrNull(row.until_ordinal),
    }));
    // Only the current key may have an open reinstatement.
    const open = (did: string) =>
      windows.some(
        (window) =>
          window.did === did && window.until === null && did === current,
      );
    if (cutoffs.has(current) && !open(current)) return null;
    const anchored = (did: string, ordinal: number) => {
      if (!Number.isSafeInteger(ordinal)) return false;
      if (!cutoffs.has(did)) return did === current;
      const cutoff = cutoffs.get(did);
      if (cutoff !== null && cutoff !== undefined && ordinal <= cutoff) {
        return true;
      }
      return windows.some(
        (window) =>
          window.did === did &&
          ordinal > window.from &&
          (window.until === null ? did === current : ordinal <= window.until),
      );
    };
    return {
      signers,
      current,
      anchors: (did, ordinal) =>
        signers.includes(did) && anchored(did, ordinal),
      anchoredByRecord: anchored,
    };
  }

  /**
   * The BOOTSTRAP rows recorded for a workspace, earliest first, whoever
   * signed them; empty before the index is set up. The operator sees them
   * before confirming a re-anchor (ADR 0019, security review 31 M1).
   */
  static async bootstrapsOf(
    db: IRelationalDb<any>,
    workspaceDocumentId: string,
  ): Promise<RecordedBootstrap[]> {
    try {
      const rows = await BillingIndex.query(NAMESPACE, db)
        .selectFrom("billing_candidates")
        .select(["signer_did", "ordinal"])
        .where("workspace_document_id", "=", workspaceDocumentId)
        .orderBy("ordinal")
        .orderBy("signer_did")
        .execute();
      return rows.map((row) => ({
        signerDid: row.signer_did,
        ordinal: Number(row.ordinal),
      }));
    } catch (error) {
      if (isMissingRelation(error)) return [];
      throw error;
    }
  }

  /**
   * Whether `did` signed this workspace's BOOTSTRAP, or a re-anchor that
   * vouches for one of its BOOTSTRAP rows, as the lookup counts it (ADR
   * 0019). False before the index is set up.
   */
  static async anchoredBy(
    db: IRelationalDb<any>,
    workspaceDocumentId: string,
    did: string,
  ): Promise<boolean> {
    const query = BillingIndex.query(NAMESPACE, db);
    try {
      const trust = await BillingIndex.storedTrust(query);
      if (!trust) return false;
      const bootstrap = await query
        .selectFrom("billing_candidates")
        .select([
          "workspace_document_id as workspaceDocumentId",
          "app_drive_id as appDriveId",
          "ledger_drive_id as ledgerDriveId",
          "signer_did as signerDid",
          "ordinal",
        ])
        .where("workspace_document_id", "=", workspaceDocumentId)
        .where("configures", "=", true)
        .orderBy("ordinal")
        .limit(1)
        .executeTakeFirst();
      if (!bootstrap?.signerDid) return false;
      if (
        bootstrap.signerDid === did &&
        trust.anchors(did, Number(bootstrap.ordinal))
      )
        return true;
      const reanchors = await query
        .selectFrom("billing_reanchors")
        .select([
          "workspace_document_id as workspaceDocumentId",
          "app_drive_id as appDriveId",
          "ledger_drive_id as ledgerDriveId",
          "ordinal",
        ])
        .where("workspace_document_id", "=", workspaceDocumentId)
        .where("signer_did", "=", did)
        .execute();
      return reanchors.some(
        (row) =>
          trust.anchors(did, Number(row.ordinal)) && vouches(row, bootstrap),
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
        .limit(1)
        .executeTakeFirst();
      return { ready: true, did: row?.did ?? null };
    } catch (error) {
      if (isMissingRelation(error)) return { ready: false };
      throw error;
    }
  }
}

/** A recorded BOOTSTRAP or re-anchor, as `vouches` compares them. */
type AnchorRow = {
  workspaceDocumentId: string;
  appDriveId: string;
  ledgerDriveId: string;
  ordinal: unknown;
};

/**
 * Whether a recorded re-anchor vouches for a recorded BOOTSTRAP (ADR 0019):
 * same document, app drive and ledger, and stored after it. The reducer
 * accepts a re-anchor only once the workspace is set up, so a valid one
 * always follows its BOOTSTRAP. One stored before the row vouches for
 * nothing, whatever its `error`: otherwise a re-anchor an earlier key
 * signed before its cutoff could vouch for a BOOTSTRAP anyone signed after
 * it (security review 31b, H-A).
 */
function vouches(reanchor: AnchorRow, bootstrap: AnchorRow): boolean {
  return (
    reanchor.workspaceDocumentId === bootstrap.workspaceDocumentId &&
    reanchor.appDriveId === bootstrap.appDriveId &&
    reanchor.ledgerDriveId === bootstrap.ledgerDriveId &&
    Number(reanchor.ordinal) > Number(bootstrap.ordinal)
  );
}

function ordinalOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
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
    configures: configuresWorkspace(entry.operation.action.input),
    ordinal,
  };
}

// V1 sets organization exactly once. Use only the stored input and the
// resulting organization, never the delivered outcome or latest snapshot.
function configuresWorkspace(input: unknown): boolean {
  try {
    const action = BillingWorkspaceV1.actions.bootstrap(
      input as Parameters<typeof BillingWorkspaceV1.actions.bootstrap>[0],
    );
    return !!BillingWorkspaceV1.reducer(
      BillingWorkspaceV1.utils.createDocument(),
      action,
    ).state.global.organization;
  } catch {
    return false;
  }
}
