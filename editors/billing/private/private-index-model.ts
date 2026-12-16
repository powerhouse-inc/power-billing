/**
 * The Billing Private Index model as the private space uses it: one loose
 * document per device and account (ADR 0021) with this device's private-space
 * settings, the ids of its private drafts and profiles, and the
 * draft-to-submission links.
 */
import type { ActionOf, GlobalStateOf } from "document-model";
import { BillingPrivateIndex } from "../../../document-models/billing-private-index/index.js";

export { BillingPrivateIndex };

export const PRIVATE_INDEX_DOCUMENT_TYPE = "billing/private-index";

export type PrivateIndexState = GlobalStateOf<typeof BillingPrivateIndex>;
export type PrivateIndexAction = ActionOf<typeof BillingPrivateIndex>;

/** One private index on this device. */
export interface PrivateIndexEntry {
  documentId: string;
  state: PrivateIndexState;
}

/**
 * The model refused an action (a reducer error, such as `INVALID_INPUT`), as
 * opposed to a write that failed on the way. Sending the same input again
 * fails again, so a caller may drop that input instead of retrying it.
 */
export class PrivateIndexRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrivateIndexRefusedError";
  }
}
