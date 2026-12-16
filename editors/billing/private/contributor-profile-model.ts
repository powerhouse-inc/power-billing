/**
 * The Contributor Profile model as the private workspace uses it: one
 * document per contributor's private workspace holding the legal entity and
 * payment routing details that prefill new private drafts (ADR 0016).
 */
import type { ActionOf, GlobalStateOf } from "document-model";
import { ContributorProfile } from "../../../document-models/contributor-profile/index.js";

export { ContributorProfile };

export const PROFILE_DOCUMENT_TYPE = "billing/contributor-profile";

export type ContributorProfileState = GlobalStateOf<typeof ContributorProfile>;
export type ContributorProfileAction = ActionOf<typeof ContributorProfile>;

/** One Contributor Profile document: loose on this device, or in the personal drive. */
export interface ContributorProfileEntry {
  /** The personal drive holding it; null for a loose document (ADR 0021). */
  driveId: string | null;
  documentId: string;
  state: ContributorProfileState;
}

/** The model refused a profile action (for example `INVALID_INPUT`). */
export class ContributorProfileRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContributorProfileRefusedError";
  }
}
