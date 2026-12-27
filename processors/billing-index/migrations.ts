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

  // The result of a successful setup mutation is not derivable from replay.
  await db.schema
    .createTable("billing_workspace_bindings")
    .addColumn("app_drive_id", "varchar(255)", (col) => col.primaryKey())
    .addColumn("workspace_document_id", "varchar(255)", (col) =>
      col.notNull().unique(),
    )
    .ifNotExists()
    .execute();
  await db.schema
    .createTable("billing_deletions")
    .addColumn("workspace_document_id", "varchar(255)", (col) =>
      col.primaryKey(),
    )
    .ifNotExists()
    .execute();

  // All BOOTSTRAP attempts, including those with no verifiable signer.
  await db.schema
    .createTable("billing_candidates")
    .addColumn("workspace_document_id", "varchar(255)", (col) => col.notNull())
    .addColumn("signer_did", "varchar(512)", (col) => col.notNull())
    .addColumn("app_drive_id", "varchar(255)", (col) => col.notNull())
    .addColumn("ledger_drive_id", "varchar(255)", (col) => col.notNull())
    .addColumn("bootstrapped_at", "varchar(32)", (col) => col.notNull())
    .addColumn("ordinal", "bigint", (col) => col.notNull())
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
    .ifNotExists()
    .execute();

  await db.schema
    .createIndex("billing_reanchors_app_drive_idx")
    .on("billing_reanchors")
    .columns(["app_drive_id", "ordinal", "workspace_document_id"])
    .ifNotExists()
    .execute();

  // Upgrade in place. Old rows lack input validation until a full replay.
  await db.schema
    .alterTable("billing_candidates")
    .addColumn("configures", "boolean", (col) => col.ifNotExists())
    .execute();
  for (const table of ["billing_candidates", "billing_reanchors"]) {
    await db.schema
      .createIndex(table + "_operation")
      .unique()
      .on(table)
      .columns(["workspace_document_id", "ordinal"])
      .ifNotExists()
      .execute();
    await db.schema
      .alterTable(table)
      .dropConstraint(table + "_pk")
      .ifExists()
      .execute();
  }

  // ADR 0019, security review 31: the operator's rotation record. A row:
  // the did stopped being the current key, and anchors nothing above
  // cutoff_ordinal (null: no cutoff recorded, so nothing). Written from
  // configuration only, never raised or deleted; clear() keeps it.
  await db.schema
    .createTable("billing_index_signer_cutoff")
    .addColumn("did", "varchar(512)", (col) => col.primaryKey())
    .addColumn("cutoff_ordinal", "bigint")
    .ifNotExists()
    .execute();
  // Ticket 31's unreleased version required a cutoff.
  await db.schema
    .alterTable("billing_index_signer_cutoff")
    .alterColumn("cutoff_ordinal", (col) => col.dropNotNull())
    .execute();

  // ADR 0019: a rotated-out key made current again. It anchors rows above
  // from_ordinal, up to until_ordinal once it is rotated out again (null
  // while it is current). Rows between its cutoff and from never count.
  await db.schema
    .createTable("billing_index_signer_reinstated")
    .addColumn("did", "varchar(512)", (col) => col.notNull())
    .addColumn("from_ordinal", "bigint", (col) => col.notNull())
    .addColumn("until_ordinal", "bigint")
    .addPrimaryKeyConstraint("billing_index_signer_reinstated_pk", [
      "did",
      "from_ordinal",
    ])
    .ifNotExists()
    .execute();

  // ADR 0019: the current billing key, one row. Lookups refuse unless it is
  // one of the trusted dids and was not rotated out.
  await db.schema
    .createTable("billing_index_signer_current")
    .addColumn("did", "varchar(512)", (col) => col.primaryKey())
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
  await db.schema.dropTable("billing_workspace_bindings").ifExists().execute();
  await db.schema.dropTable("billing_deletions").ifExists().execute();
  await db.schema.dropTable("billing_index_host_key").ifExists().execute();
  await db.schema
    .dropTable("billing_index_signer_current")
    .ifExists()
    .execute();
  await db.schema
    .dropTable("billing_index_signer_reinstated")
    .ifExists()
    .execute();
  await db.schema.dropTable("billing_index_signer_cutoff").ifExists().execute();
  await db.schema.dropTable("billing_reanchors").ifExists().execute();
  await db.schema.dropTable("billing_index_signer").ifExists().execute();
  await db.schema.dropTable("billing_retirements").ifExists().execute();
  await db.schema.dropTable("billing_candidates").ifExists().execute();
}
