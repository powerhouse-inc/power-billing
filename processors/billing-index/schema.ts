import type { ColumnType } from "kysely";

export type Generated<T> =
  T extends ColumnType<infer S, infer I, infer U>
    ? ColumnType<S, I | undefined, U>
    : ColumnType<T, T | undefined, T>;

/** The dids this index trusts: the billing signing key K and its predecessors. */
export interface BillingIndexSignerTable {
  did: string;
}

/** The Switchboard host key's did, as the processor host reports it. */
export interface BillingIndexHostKeyTable {
  did: string;
}

/**
 * One row per validly v2-signed BOOTSTRAP, by any signer. Only rows whose
 * signer is in `billing_index_signer` count; the rest wait for their did to
 * be trusted, so nothing skipped while K was missing is lost (07c SL5).
 */
export interface BillingCandidatesTable {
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

export interface DB {
  billing_candidates: BillingCandidatesTable;
  billing_index_host_key: BillingIndexHostKeyTable;
  billing_index_signer: BillingIndexSignerTable;
  billing_retirements: BillingRetirementsTable;
}
