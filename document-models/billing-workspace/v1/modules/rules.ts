/**
 * Rules the Billing Workspace modules share. Not a module: no version lists
 * it. It sits under `modules/` so reducer coverage measures it.
 */
import type { SourceOf } from "document-model";
import { fail } from "../errors.js";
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

export const NAME_MAX = 70;
export const CHANGE_NOTE_MAX = 200;
export const REASON_MAX = 1000;
export const DETAIL_MAX = 1000;
export const EVIDENCE_LABEL_MAX = 200;
export const SUMMARY_FIELD_MAX = 200;
export const SUBMISSION_KEY_MAX = 200;
export const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

/** The organization policies, in the order every list shows them. */
export const POLICY_NAMES = [
  "separateApproverAndPayer",
  "adminRoleChangesNeedAnotherAdmin",
  "ownInvoiceNeedsAnotherReviewer",
  "ownInvoiceNeedsAnotherPayer",
] as const;

export type PolicyName = (typeof POLICY_NAMES)[number];

/**
 * What a policy is when the state holds no value for it. Only
 * `ownInvoiceNeedsAnotherReviewer` (ADR 0026) and `ownInvoiceNeedsAnotherPayer`
 * (ADR 0027) can be missing: workspaces created before them have none, and
 * each was the rule before it was a setting.
 */
const POLICY_DEFAULTS: Readonly<Record<PolicyName, boolean>> = {
  separateApproverAndPayer: false,
  adminRoleChangesNeedAnotherAdmin: false,
  ownInvoiceNeedsAnotherReviewer: true,
  ownInvoiceNeedsAnotherPayer: true,
};

/** The policies a state may hold no value for (ADR 0026, 0027). */
export const OPTIONAL_POLICY_NAMES = [
  "ownInvoiceNeedsAnotherReviewer",
  "ownInvoiceNeedsAnotherPayer",
] as const satisfies readonly PolicyName[];

/** Whether a policy is on; always read the policies through this. */
export const policyOn = (
  policies: Partial<Record<PolicyName, boolean | null>>,
  policy: PolicyName,
): boolean => policies[policy] ?? POLICY_DEFAULTS[policy];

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

/** The policy that, while on, keeps each role off its holder's own invoices. */
export const OWN_INVOICE_POLICY = {
  reviewer: "ownInvoiceNeedsAnotherReviewer",
  payments: "ownInvoiceNeedsAnotherPayer",
} as const satisfies Partial<Record<Role, PolicyName>>;

/**
 * May an administrator take a reviewer's (ADR 0026) or a payment operator's
 * (ADR 0027) decision on their own invoice? Only while the organization turned
 * that role's policy off; the role itself is checked apart, and ADR 0002 still
 * keeps the approver from paying.
 */
export const mayActOnOwn = (
  state: {
    members: readonly MemberLike[];
    policies: Partial<Record<PolicyName, boolean | null>>;
  },
  actor: string,
  by: Role | "owner",
): boolean =>
  (by === "reviewer" || by === "payments") &&
  !policyOn(state.policies, OWN_INVOICE_POLICY[by]) &&
  hasRole(state.members, actor, "admin");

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
