import type { ColumnType } from "kysely";

export type Generated<T> =
  T extends ColumnType<infer S, infer I, infer U>
    ? ColumnType<S, I | undefined, U>
    : ColumnType<T, T | undefined, T>;

/** The dids this index trusts: the billing signing key K and its predecessors. */
export interface BillingIndexSignerTable {
  did: string;
}

/**
 * ADR 0019, security review 31: a did that stopped being the current
 * billing key, with the cutoff the operator recorded for it: the last
 * operation-index ordinal it anchors. Its BOOTSTRAP and REANCHOR_WORKSPACE
 * rows above that ordinal anchor nothing (outside a reinstatement). Null: no
 * cutoff recorded, so nothing. Never raised or deleted by code.
 */
export interface BillingIndexSignerCutoffTable {
  did: string;
  cutoff_ordinal: ColumnType<
    string | number | bigint | null,
    number | null,
    number | null
  >;
}

/**
 * ADR 0019: a rotated-out key the operator made current again
 * (`BILLING_SIGNER_REINSTATE`). It anchors rows in (from, until]; `until` is
 * null while it is current, and set when it is rotated out again.
 */
export interface BillingIndexSignerReinstatedTable {
  did: string;
  from_ordinal: ColumnType<string | number | bigint, number, number>;
  until_ordinal: ColumnType<
    string | number | bigint | null,
    number | null | undefined,
    number | null
  >;
}

/** ADR 0019: the current billing key, as the last good configuration set it. */
export interface BillingIndexSignerCurrentTable {
  did: string;
}

/** The Switchboard host key's did, as the processor host reports it. */
export interface BillingIndexHostKeyTable {
  did: string;
}

/**
 * One row per BOOTSTRAP attempt. Empty signer_did means unverified. Only rows whose
 * signer is in `billing_index_signer` count; the rest wait for their did to
 * be trusted, so nothing skipped while K was missing is lost (07c SL5).
 */
export interface BillingCandidatesTable {
  /** Would the v1 input configure a fresh document? Null before upgrade replay. */
  configures: boolean | null;
  app_drive_id: string;
  /** The `at` the signer put in the input: informational, never an order. */
  bootstrapped_at: string;
  ledger_drive_id: string;
  /**
   * The operation's ordinal in the host's operation index: assigned by the
   * reactor on write, so no signer can choose it (07c SM1).
   */
  ordinal: ColumnType<string | number | bigint, number, number>;
  /** The did that signed the BOOTSTRAP. */
  signer_did: string;
  workspace_document_id: string;
}

/** One row per validly v2-signed RETIRE_WORKSPACE, by any signer. */
export interface BillingRetirementsTable {
  signer_did: string;
  workspace_document_id: string;
}

/**
 * One row per validly v2-signed REANCHOR_WORKSPACE, by any signer (ADR
 * 0019). It vouches for its document's BOOTSTRAP row when it names the same
 * app drive and ledger and its signer anchors it.
 */
export interface BillingReanchorsTable {
  app_drive_id: string;
  ledger_drive_id: string;
  /** The reactor-assigned ordinal of the REANCHOR_WORKSPACE. */
  ordinal: ColumnType<string | number | bigint, number, number>;
  signer_did: string;
  workspace_document_id: string;
}

export interface DB {
  billing_workspace_bindings: {
    app_drive_id: string;
    workspace_document_id: string;
  };
  billing_deletions: { workspace_document_id: string };
  billing_candidates: BillingCandidatesTable;
  billing_index_host_key: BillingIndexHostKeyTable;
  billing_index_signer: BillingIndexSignerTable;
  billing_index_signer_current: BillingIndexSignerCurrentTable;
  billing_index_signer_cutoff: BillingIndexSignerCutoffTable;
  billing_index_signer_reinstated: BillingIndexSignerReinstatedTable;
  billing_reanchors: BillingReanchorsTable;
  billing_retirements: BillingRetirementsTable;
}
