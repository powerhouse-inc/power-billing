/**
 * Rules the Billing Workspace modules share. Not a module: no version lists
 * it. It sits under `modules/` so reducer coverage measures it.
 */
import type { SourceOf } from "document-model";
import {
  fail,
  WORKSPACE_ERROR_CLASSES,
  type WorkspaceErrorKey,
} from "../errors.js";
import type { Role as RoleType } from "../definition.js";

export type Role = SourceOf<typeof RoleType>;
/** A directory member as the state stores it. */
export type Member = { address: string; name: string; roles: Role[] };
type MemberLike = { address: string; name: string; roles: readonly Role[] };

export const ROLES: readonly Role[] = [
  "admin",
  "contributor",
  "reviewer",
  "payments",
];

/** The classes of the named errors, for an operation's `errors`. */
export function errorsOf<const K extends readonly WorkspaceErrorKey[]>(
  ...keys: K
): { [I in keyof K]: (typeof WORKSPACE_ERROR_CLASSES)[K[I]] } {
  // A mapped array is typed by its union; the keys' order is the tuple's.
  return keys.map((key) => WORKSPACE_ERROR_CLASSES[key]) as unknown as {
    [I in keyof K]: (typeof WORKSPACE_ERROR_CLASSES)[K[I]];
  };
}

export const NAME_MAX = 70;
export const CHANGE_NOTE_MAX = 200;
export const REASON_MAX = 1000;
export const DETAIL_MAX = 1000;
export const EVIDENCE_LABEL_MAX = 200;
export const SUMMARY_FIELD_MAX = 200;
export const SUBMISSION_KEY_MAX = 200;
export const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

export const sameAddress = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

export const memberOf = <T extends MemberLike>(
  members: readonly T[],
  address: string,
): T | null =>
  members.find((member) => sameAddress(member.address, address)) ?? null;

export const hasRole = (
  members: readonly MemberLike[],
  address: string,
  role: Role,
) => memberOf(members, address)?.roles.includes(role) ?? false;

export const findRecord = <T extends { id: string }>(
  records: T[],
  id: string,
): T | null => records.find((record) => record.id === id) ?? null;

/** A trimmed name of 1 to NAME_MAX characters, or null when it breaks the rule. */
export function validName(value: string): string | null {
  const name = value.trim();
  return name.length > 0 && name.length <= NAME_MAX ? name : null;
}

type Organization = {
  retired: boolean;
};

type ErrorClass = new (message?: string) => Error & {
  readonly errorCode: string;
};

/** The workspace must be bootstrapped and not retired. */
export function assertLive<T extends Organization>(
  organization: T | null | undefined,
  InvalidState: ErrorClass,
): T {
  if (!organization) {
    return fail(InvalidState, "Billing is not set up for this drive yet.");
  }
  if (organization.retired) {
    fail(InvalidState, "This billing workspace was retired.");
  }
  return organization;
}

/** Why a team cannot be activated yet, or null when it can (from billing-api activationGap). */
export function activationGap(members: readonly MemberLike[]): string | null {
  const missing = ROLES.filter(
    (role) => !members.some((member) => member.roles.includes(role)),
  );
  if (missing.length > 0) {
    return `Assign ${missing.join(", ")} to complete the workflow.`;
  }
  const conflicts = members.filter(
    (member) =>
      member.roles.includes("contributor") &&
      (["reviewer", "payments"] as const).some(
        (role) =>
          !members.some(
            (other) =>
              !sameAddress(other.address, member.address) &&
              other.roles.includes(role),
          ),
      ),
  );
  if (conflicts.length > 0) {
    return `Assign a different reviewer and payment operator for ${conflicts
      .map((member) => member.name)
      .join(", ")} to avoid self-approval.`;
  }
  return null;
}
