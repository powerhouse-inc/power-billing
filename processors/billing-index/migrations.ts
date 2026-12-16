import type { IRelationalDb } from "@powerhousedao/reactor-browser";

export async function up(db: IRelationalDb<any>): Promise<void> {
  // Earlier versions trusted the host key, then ordered by the signed `at`
  // (design 07 A12, 07c SM1). Nothing was deployed, so their tables are
  // dropped, not migrated: rerun the processor with clear to rebuild.
  await db.schema.dropTable("billing_index_host").ifExists().execute();
  await db.schema.dropTable("billing_workspaces").ifExists().execute();
  await db.schema
    .dropTable("billing_workspace_candidates")
    .ifExists()
    .execute();

  // Every validly signed BOOTSTRAP; only trusted signers' rows count.
  await db.schema
    .createTable("billing_candidates")
    .addColumn("workspace_document_id", "varchar(255)", (col) => col.notNull())
    .addColumn("signer_did", "varchar(512)", (col) => col.notNull())
    .addColumn("app_drive_id", "varchar(255)", (col) => col.notNull())
    .addColumn("ledger_drive_id", "varchar(255)", (col) => col.notNull())
    .addColumn("bootstrapped_at", "varchar(32)", (col) => col.notNull())
    .addColumn("ordinal", "bigint", (col) => col.notNull())
    .addPrimaryKeyConstraint("billing_candidates_pk", [
      "workspace_document_id",
      "signer_did",
    ])
    .ifNotExists()
    .execute();

  await db.schema
    .createIndex("billing_candidates_app_drive_idx")
    .on("billing_candidates")
    .columns(["app_drive_id", "ordinal", "workspace_document_id"])
    .ifNotExists()
    .execute();

  // Every validly signed RETIRE_WORKSPACE; only trusted signers' rows count.
  await db.schema
    .createTable("billing_retirements")
    .addColumn("workspace_document_id", "varchar(255)", (col) => col.notNull())
    .addColumn("signer_did", "varchar(512)", (col) => col.notNull())
    .addPrimaryKeyConstraint("billing_retirements_pk", [
      "workspace_document_id",
      "signer_did",
    ])
    .ifNotExists()
    .execute();

  // The dids this index trusts. Empty: no billing key, so nothing counts.
  await db.schema
    .createTable("billing_index_signer")
    .addColumn("did", "varchar(512)", (col) => col.primaryKey())
    .ifNotExists()
    .execute();

  // Every validly signed REANCHOR_WORKSPACE (ADR 0019); only rows an
  // anchoring signer wrote count.
  await db.schema
    .createTable("billing_reanchors")
    .addColumn("workspace_document_id", "varchar(255)", (col) => col.notNull())
    .addColumn("signer_did", "varchar(512)", (col) => col.notNull())
    .addColumn("app_drive_id", "varchar(255)", (col) => col.notNull())
    .addColumn("ledger_drive_id", "varchar(255)", (col) => col.notNull())
    .addColumn("ordinal", "bigint", (col) => col.notNull())
    .addPrimaryKeyConstraint("billing_reanchors_pk", [
      "workspace_document_id",
      "signer_did",
    ])
    .ifNotExists()
    .execute();

  // ADR 0019: the last ordinal each earlier billing key anchored.
  await db.schema
    .createTable("billing_index_signer_cutoff")
    .addColumn("did", "varchar(512)", (col) => col.primaryKey())
    .addColumn("cutoff_ordinal", "bigint", (col) => col.notNull())
    .ifNotExists()
    .execute();

  // The host key's did, so billing-api can refuse a K equal to it (07c SL2).
  await db.schema
    .createTable("billing_index_host_key")
    .addColumn("did", "varchar(512)", (col) => col.primaryKey())
    .ifNotExists()
    .execute();
}

export async function down(db: IRelationalDb<any>): Promise<void> {
  await db.schema.dropTable("billing_index_host_key").ifExists().execute();
  await db.schema.dropTable("billing_index_signer_cutoff").ifExists().execute();
  await db.schema.dropTable("billing_reanchors").ifExists().execute();
  await db.schema.dropTable("billing_index_signer").ifExists().execute();
  await db.schema.dropTable("billing_retirements").ifExists().execute();
  await db.schema.dropTable("billing_candidates").ifExists().execute();
}
