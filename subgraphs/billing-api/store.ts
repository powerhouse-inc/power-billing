/**
 * Durable storage of the billing API: a private namespace in Switchboard's
 * relational read-model database (Postgres or a PGlite folder, both durable).
 * No document, drive or generic GraphQL type exposes these tables; only this
 * subgraph's resolvers read or write them. Every row is keyed by the
 * canonical drive id.
 */
import type { IRelationalDb } from "@powerhousedao/shared/processors";
import type {
  Directory,
  Evidence,
  HistoryAction,
  Member,
  SubmissionStatus,
} from "../../billing/protocol.js";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";

export const NAMESPACE = "billing_api_v1";

type WorkspaceTable = {
  drive_id: string;
  name: string;
  active: boolean;
  revision: number;
  members_json: string;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
};

type DirectoryChangeTable = {
  drive_id: string;
  revision: number;
  actor: string;
  at: string;
  directory_json: string;
};

type SubmissionTable = {
  id: string;
  drive_id: string;
  contributor: string;
  submission_key: string;
  content_hash: string;
  invoice_no_key: string;
  status: string;
  state_json: string;
  evidence_json: string;
  replaces: string | null;
  replaced_by: string | null;
  final_rejected: boolean;
  submitted_at: string;
  updated_at: string;
  version: number;
};

type EventTable = {
  submission_id: string;
  seq: number;
  at: string;
  actor: string;
  action: string;
  detail: string | null;
  status: string;
};

export type BillingDb = {
  workspaces: WorkspaceTable;
  directory_changes: DirectoryChangeTable;
  submissions: SubmissionTable;
  submission_events: EventTable;
};

type Db = IRelationalDb<BillingDb>;

export type StoredWorkspace = {
  driveId: string;
  name: string;
  active: boolean;
  revision: number;
  members: Member[];
};

export type StoredSubmission = {
  id: string;
  driveId: string;
  contributor: string;
  submissionKey: string;
  contentHash: string;
  status: SubmissionStatus;
  state: InvoiceState;
  evidence: Evidence[];
  replaces: string | null;
  replacedBy: string | null;
  finalRejected: boolean;
  submittedAt: string;
  updatedAt: string;
  version: number;
};

export type StoredEvent = {
  seq: number;
  at: string;
  actor: string;
  action: HistoryAction;
  detail: string | null;
  status: SubmissionStatus;
};

const isUniqueViolation = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "23505";

export async function migrate(db: Db): Promise<void> {
  await db.schema
    .createTable("workspaces")
    .ifNotExists()
    .addColumn("drive_id", "text", (c) => c.primaryKey())
    .addColumn("name", "text", (c) => c.notNull())
    .addColumn("active", "boolean", (c) => c.notNull())
    .addColumn("revision", "integer", (c) => c.notNull())
    .addColumn("members_json", "text", (c) => c.notNull())
    .addColumn("created_at", "text", (c) => c.notNull())
    .addColumn("created_by", "text", (c) => c.notNull())
    .addColumn("updated_at", "text", (c) => c.notNull())
    .addColumn("updated_by", "text", (c) => c.notNull())
    .execute();
  await db.schema
    .createTable("directory_changes")
    .ifNotExists()
    .addColumn("drive_id", "text", (c) => c.notNull())
    .addColumn("revision", "integer", (c) => c.notNull())
    .addColumn("actor", "text", (c) => c.notNull())
    .addColumn("at", "text", (c) => c.notNull())
    .addColumn("directory_json", "text", (c) => c.notNull())
    .addPrimaryKeyConstraint("directory_changes_pk", ["drive_id", "revision"])
    .execute();
  await db.schema
    .createTable("submissions")
    .ifNotExists()
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("drive_id", "text", (c) => c.notNull())
    .addColumn("contributor", "text", (c) => c.notNull())
    .addColumn("submission_key", "text", (c) => c.notNull())
    .addColumn("content_hash", "text", (c) => c.notNull())
    .addColumn("invoice_no_key", "text", (c) => c.notNull())
    .addColumn("status", "text", (c) => c.notNull())
    .addColumn("state_json", "text", (c) => c.notNull())
    .addColumn("evidence_json", "text", (c) => c.notNull())
    .addColumn("replaces", "text")
    .addColumn("replaced_by", "text")
    .addColumn("final_rejected", "boolean", (c) => c.notNull())
    .addColumn("submitted_at", "text", (c) => c.notNull())
    .addColumn("updated_at", "text", (c) => c.notNull())
    .addColumn("version", "integer", (c) => c.notNull())
    .addUniqueConstraint("submissions_key_uq", [
      "drive_id",
      "contributor",
      "submission_key",
    ])
    .execute();
  // One live (not rejected) submission per contributor and invoice number.
  await db.schema
    .createIndex("submissions_live_invoice_uq")
    .ifNotExists()
    .on("submissions")
    .columns(["drive_id", "contributor", "invoice_no_key"])
    .unique()
    // Kysely types index predicates over indexed columns only.
    .where("status" as never, "<>", "REJECTED")
    .execute();
  // A rejected submission can be replaced once.
  await db.schema
    .createIndex("submissions_replaces_uq")
    .ifNotExists()
    .on("submissions")
    .columns(["replaces"])
    .unique()
    .where("replaces", "is not", null)
    .execute();
  await db.schema
    .createIndex("submissions_drive_status_ix")
    .ifNotExists()
    .on("submissions")
    .columns(["drive_id", "status"])
    .execute();
  await db.schema
    .createTable("submission_events")
    .ifNotExists()
    .addColumn("submission_id", "text", (c) => c.notNull())
    .addColumn("seq", "integer", (c) => c.notNull())
    .addColumn("at", "text", (c) => c.notNull())
    .addColumn("actor", "text", (c) => c.notNull())
    .addColumn("action", "text", (c) => c.notNull())
    .addColumn("detail", "text")
    .addColumn("status", "text", (c) => c.notNull())
    .addPrimaryKeyConstraint("submission_events_pk", ["submission_id", "seq"])
    .execute();
}

function toWorkspace(row: WorkspaceTable): StoredWorkspace {
  return {
    driveId: row.drive_id,
    name: row.name,
    active: row.active,
    revision: row.revision,
    members: JSON.parse(row.members_json) as Member[],
  };
}

function toSubmission(row: SubmissionTable): StoredSubmission {
  return {
    id: row.id,
    driveId: row.drive_id,
    contributor: row.contributor,
    submissionKey: row.submission_key,
    contentHash: row.content_hash,
    status: row.status as SubmissionStatus,
    state: JSON.parse(row.state_json) as InvoiceState,
    evidence: JSON.parse(row.evidence_json) as Evidence[],
    replaces: row.replaces,
    replacedBy: row.replaced_by,
    finalRejected: row.final_rejected,
    submittedAt: row.submitted_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

export type NewSubmission = Omit<
  StoredSubmission,
  "replacedBy" | "finalRejected" | "version"
> & {
  invoiceNoKey: string;
};

export type InsertResult =
  | "inserted"
  | "duplicate-key"
  | "duplicate-invoice"
  | "replace-conflict";

export class BillingStore {
  constructor(private readonly db: Db) {}

  static async open(relationalDb: IRelationalDb): Promise<BillingStore> {
    const db = await relationalDb.createNamespace<BillingDb>(NAMESPACE);
    await migrate(db);
    return new BillingStore(db);
  }

  async getWorkspace(driveId: string): Promise<StoredWorkspace | null> {
    const row = await this.db
      .selectFrom("workspaces")
      .selectAll()
      .where("drive_id", "=", driveId)
      .executeTakeFirst();
    return row ? toWorkspace(row) : null;
  }

  /** Creates the workspace; false when one already exists. */
  async createWorkspace(
    driveId: string,
    directory: Directory,
    actor: string,
    at: string,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto("workspaces")
        .values({
          drive_id: driveId,
          name: directory.name,
          active: directory.active,
          revision: directory.revision,
          members_json: JSON.stringify(directory.members),
          created_at: at,
          created_by: actor,
          updated_at: at,
          updated_by: actor,
        })
        .onConflict((oc) => oc.column("drive_id").doNothing())
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) !== 1) return false;
      await trx
        .insertInto("directory_changes")
        .values({
          drive_id: driveId,
          revision: directory.revision,
          actor,
          at,
          directory_json: JSON.stringify(directory),
        })
        .execute();
      return true;
    });
  }

  /** Compare-and-set on the revision; false when it is stale. */
  async saveDirectory(
    driveId: string,
    expectedRevision: number,
    next: Directory,
    actor: string,
    at: string,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable("workspaces")
        .set({
          name: next.name,
          active: next.active,
          revision: next.revision,
          members_json: JSON.stringify(next.members),
          updated_at: at,
          updated_by: actor,
        })
        .where("drive_id", "=", driveId)
        .where("revision", "=", expectedRevision)
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) !== 1) return false;
      await trx
        .insertInto("directory_changes")
        .values({
          drive_id: driveId,
          revision: next.revision,
          actor,
          at,
          directory_json: JSON.stringify(next),
        })
        .execute();
      return true;
    });
  }

  async getSubmission(
    driveId: string,
    id: string,
  ): Promise<StoredSubmission | null> {
    const row = await this.db
      .selectFrom("submissions")
      .selectAll()
      .where("drive_id", "=", driveId)
      .where("id", "=", id)
      .executeTakeFirst();
    return row ? toSubmission(row) : null;
  }

  async findByKey(
    driveId: string,
    contributor: string,
    key: string,
  ): Promise<StoredSubmission | null> {
    const row = await this.db
      .selectFrom("submissions")
      .selectAll()
      .where("drive_id", "=", driveId)
      .where("contributor", "=", contributor)
      .where("submission_key", "=", key)
      .executeTakeFirst();
    return row ? toSubmission(row) : null;
  }

  async list(
    driveId: string,
    filter:
      | { contributor: string }
      | { statuses: readonly string[]; excludeContributor: string },
  ): Promise<StoredSubmission[]> {
    let query = this.db
      .selectFrom("submissions")
      .selectAll()
      .where("drive_id", "=", driveId);
    if ("contributor" in filter) {
      query = query.where("contributor", "=", filter.contributor);
    } else {
      if (filter.statuses.length === 0) return [];
      query = query
        .where("status", "in", [...filter.statuses])
        .where("contributor", "<>", filter.excludeContributor);
    }
    // Own submissions newest first; work queues oldest first, so a burst of new
    // submissions can never push waiting work out of the list.
    const order = "contributor" in filter ? "desc" : "asc";
    const rows = await query
      .orderBy("submitted_at", order)
      .orderBy("id")
      .limit(1000)
      .execute();
    return rows.map(toSubmission);
  }

  /** The contributor's rejected submissions with this invoice number. */
  async rejectedWithNumber(
    driveId: string,
    contributor: string,
    invoiceNoKey: string,
  ): Promise<
    { id: string; finalRejected: boolean; replacedBy: string | null }[]
  > {
    const rows = await this.db
      .selectFrom("submissions")
      .select(["id", "final_rejected", "replaced_by"])
      .where("drive_id", "=", driveId)
      .where("contributor", "=", contributor)
      .where("invoice_no_key", "=", invoiceNoKey)
      .where("status", "=", "REJECTED")
      .execute();
    return rows.map((r) => ({
      id: r.id,
      finalRejected: r.final_rejected,
      replacedBy: r.replaced_by,
    }));
  }

  /** How many of the contributor's submissions wait for review. */
  async countIssued(driveId: string, contributor: string): Promise<number> {
    const row = await this.db
      .selectFrom("submissions")
      .select((eb) => eb.fn.countAll<string | number>().as("n"))
      .where("drive_id", "=", driveId)
      .where("contributor", "=", contributor)
      .where("status", "=", "ISSUED")
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  async events(submissionId: string): Promise<StoredEvent[]> {
    const rows = await this.db
      .selectFrom("submission_events")
      .selectAll()
      .where("submission_id", "=", submissionId)
      .orderBy("seq")
      .execute();
    return rows.map((r) => ({
      seq: r.seq,
      at: r.at,
      actor: r.actor,
      action: r.action as HistoryAction,
      detail: r.detail,
      status: r.status as SubmissionStatus,
    }));
  }

  /**
   * Inserts a submission and its first event atomically. With `replaces`,
   * the replaced submission must still be the caller's, rejected, not final
   * and not yet replaced.
   */
  async insertSubmission(
    row: NewSubmission,
    event: Omit<StoredEvent, "seq">,
  ): Promise<InsertResult> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        if (row.replaces) {
          const marked = await trx
            .updateTable("submissions")
            .set({ replaced_by: row.id })
            .where("drive_id", "=", row.driveId)
            .where("id", "=", row.replaces)
            .where("contributor", "=", row.contributor)
            .where("status", "=", "REJECTED")
            .where("final_rejected", "=", false)
            .where("replaced_by", "is", null)
            .executeTakeFirst();
          if (Number(marked.numUpdatedRows) !== 1) throw new ReplaceConflict();
        }
        await trx
          .insertInto("submissions")
          .values({
            id: row.id,
            drive_id: row.driveId,
            contributor: row.contributor,
            submission_key: row.submissionKey,
            content_hash: row.contentHash,
            invoice_no_key: row.invoiceNoKey,
            status: row.status,
            state_json: JSON.stringify(row.state),
            evidence_json: JSON.stringify(row.evidence),
            replaces: row.replaces,
            replaced_by: null,
            final_rejected: false,
            submitted_at: row.submittedAt,
            updated_at: row.updatedAt,
            version: 1,
          })
          .execute();
        await trx
          .insertInto("submission_events")
          .values({ submission_id: row.id, seq: 1, ...event })
          .execute();
        return "inserted" as const;
      });
    } catch (error) {
      if (error instanceof ReplaceConflict) return "replace-conflict";
      if (!isUniqueViolation(error)) throw error;
      const sameKey = await this.findByKey(
        row.driveId,
        row.contributor,
        row.submissionKey,
      );
      return sameKey
        ? "duplicate-key"
        : row.replaces
          ? "replace-conflict"
          : "duplicate-invoice";
    }
  }

  /** Compare-and-set on the version; false when another change won. */
  async updateSubmission(
    current: StoredSubmission,
    next: {
      status: SubmissionStatus;
      state: InvoiceState;
      finalRejected: boolean;
      updatedAt: string;
    },
    event: Omit<StoredEvent, "seq">,
  ): Promise<boolean> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        const updated = await trx
          .updateTable("submissions")
          .set({
            status: next.status,
            state_json: JSON.stringify(next.state),
            final_rejected: next.finalRejected,
            updated_at: next.updatedAt,
            version: current.version + 1,
          })
          .where("drive_id", "=", current.driveId)
          .where("id", "=", current.id)
          .where("version", "=", current.version)
          .executeTakeFirst();
        if (Number(updated.numUpdatedRows) !== 1) return false;
        await trx
          .insertInto("submission_events")
          .values({
            submission_id: current.id,
            seq: current.version + 1,
            ...event,
          })
          .execute();
        return true;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }
}

class ReplaceConflict extends Error {}
