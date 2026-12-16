import type {
  DirectoryChange,
  DirectoryHistoryEntry,
  Policies,
  PolicyName,
  Role,
  Workspace,
  WorkspaceAbility,
} from "../../../billing/protocol.js";
import { shortAddress } from "../vocabulary.js";

export interface PolicyMeta {
  key: PolicyName;
  label: string;
  description: string;
}

export const POLICY_LIST: readonly PolicyMeta[] = [
  {
    key: "separateApproverAndPayer",
    label: "Payment must be made by someone other than the approver",
    description:
      "When on, the member who accepted an invoice cannot schedule, record, report a problem with, pay again, or close its payment.",
  },
  {
    key: "adminRoleChangesNeedAnotherAdmin",
    label: "Only another admin can change your roles",
    description:
      "When on, an administrator cannot change their own roles; another administrator must make the change.",
  },
] as const;

export const POLICY_META: Readonly<Record<PolicyName, PolicyMeta>> = {
  separateApproverAndPayer: POLICY_LIST[0],
  adminRoleChangesNeedAnotherAdmin: POLICY_LIST[1],
};

const ROLE_LABELS: Readonly<Record<Role, string>> = {
  admin: "Administrator",
  contributor: "Contributor",
  reviewer: "Reviewer",
  payments: "Payment operator",
};

export function formatRoleList(roles: readonly Role[]): string {
  return roles.map((role) => ROLE_LABELS[role]).join(", ");
}

/**
 * Check a workspace-level server ability strictly from `workspace.can`.
 * Never infers permissions from roles or policies.
 */
export function hasWorkspaceAbility(
  workspace: Pick<Workspace, "can"> | null | undefined,
  ability: WorkspaceAbility,
): boolean {
  return Boolean(workspace?.can?.includes(ability));
}

/**
 * Whether the administrator may edit their own non-admin roles.
 * Reads `workspace.can` directly when present; defaults to true only for
 * older servers that omit `workspace.can` altogether.
 */
export function canAdminChangeOwnRoles(
  can: readonly WorkspaceAbility[] | undefined,
): boolean {
  if (can === undefined) return true;
  return can.includes("changeOwnRoles");
}

/**
 * Build the next `Policies` object for `setPolicies` with both keys always sent.
 */
export function togglePolicyValue(
  current: Policies,
  policy: PolicyName,
  enabled: boolean,
): Policies {
  return {
    separateApproverAndPayer:
      policy === "separateApproverAndPayer"
        ? enabled
        : current.separateApproverAndPayer,
    adminRoleChangesNeedAnotherAdmin:
      policy === "adminRoleChangesNeedAnotherAdmin"
        ? enabled
        : current.adminRoleChangesNeedAnotherAdmin,
  };
}

export function formatPolicyToggleNotice(
  policy: PolicyName,
  enabled: boolean,
): string {
  const label = POLICY_META[policy].label;
  return enabled ? `Turned on "${label}".` : `Turned off "${label}".`;
}

export interface FormattedDirectoryChange {
  text: string;
  badge?: { label: string; tone: "green" | "amber" | "blue" | "slate" | "red" };
}

export interface FormattedDirectoryHistoryEntry {
  id: string;
  at: string;
  atFormatted: string;
  actorLabel: string;
  actorAddressShort: string | null;
  isHostOperator: boolean;
  changes: FormattedDirectoryChange[];
}

export function formatHistoryDateTime(raw: string): string {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return raw;
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(parsed));
}

export function formatDirectoryChange(
  change: DirectoryChange,
  actorAddress: string | null,
): FormattedDirectoryChange {
  switch (change.kind) {
    case "organizationCreated":
      return {
        text: `Created organization ${change.name}`,
        badge: { label: "Setup", tone: "blue" },
      };
    case "organizationRenamed":
      return {
        text: `Renamed organization from ${change.before} to ${change.after}`,
        badge: { label: "Organization", tone: "slate" },
      };
    case "activated":
      return {
        text: "Activated Billing for the organization",
        badge: { label: "Activated", tone: "green" },
      };
    case "memberAdded":
      return {
        text: `Added ${change.member.name} (${shortAddress(change.member.address)}) with ${formatRoleList(change.member.roles)}`,
        badge: { label: "Member added", tone: "green" },
      };
    case "memberRemoved":
      return {
        text: `Removed ${change.member.name} (${shortAddress(change.member.address)})`,
        badge: { label: "Member removed", tone: "red" },
      };
    case "memberRenamed":
      return {
        text: `Renamed ${change.before} to ${change.after} (${shortAddress(change.address)})`,
        badge: { label: "Name changed", tone: "slate" },
      };
    case "rolesChanged": {
      const parts: string[] = [];
      if (change.added.length > 0) {
        parts.push(`added ${formatRoleList(change.added)}`);
      }
      if (change.removed.length > 0) {
        parts.push(`removed ${formatRoleList(change.removed)}`);
      }
      const isSelfChange =
        actorAddress !== null &&
        change.address.toLowerCase() === actorAddress.toLowerCase();
      return {
        text: `Updated roles for ${change.name}: ${parts.join("; ") || "no role changes"}`,
        badge: isSelfChange
          ? { label: "Own roles", tone: "amber" }
          : { label: "Roles", tone: "blue" },
      };
    }
    case "policyChanged": {
      const label = POLICY_META[change.policy].label;
      return {
        text: change.enabled ? `Turned on "${label}"` : `Turned off "${label}"`,
        badge: change.enabled
          ? { label: "Policy on", tone: "green" }
          : { label: "Policy off", tone: "amber" },
      };
    }
    // ADR 0013 (ticket 15): plain text until the UI half of the ticket.
    case "policyOffRequested":
      return {
        text: `Asked to turn off ${policyLabels(change.policies)}`,
        badge: { label: "Policy off asked", tone: "amber" },
      };
    case "policyOffConfirmed":
      return {
        text: `Confirmed ${change.requestedByName}'s request to turn off ${policyLabels(change.policies)}`,
        badge: { label: "Policy off confirmed", tone: "amber" },
      };
    case "policyOffCancelled":
      return {
        text:
          actorAddress !== null &&
          change.requestedBy.toLowerCase() === actorAddress.toLowerCase()
            ? `Withdrew the request to turn off ${policyLabels(change.policies)}`
            : `Declined ${change.requestedByName}'s request to turn off ${policyLabels(change.policies)}`,
        badge: { label: "Request cancelled", tone: "slate" },
      };
  }
}

const policyLabels = (policies: readonly PolicyName[]) =>
  policies.map((policy) => `"${POLICY_META[policy].label}"`).join(" and ");

export function formatDirectoryHistoryEntry(
  entry: DirectoryHistoryEntry,
): FormattedDirectoryHistoryEntry {
  const isHostOperator = entry.actor === null;
  const actorLabel = isHostOperator
    ? "Host operator"
    : entry.actorName.trim() || shortAddress(entry.actor!);
  const actorAddressShort = isHostOperator ? null : shortAddress(entry.actor!);

  return {
    id: entry.id,
    at: entry.at,
    atFormatted: formatHistoryDateTime(entry.at),
    actorLabel,
    actorAddressShort,
    isHostOperator,
    changes: entry.changes.map((c) => formatDirectoryChange(c, entry.actor)),
  };
}

export interface DirectoryHistoryErrorInfo {
  message: string;
  isTooLong: boolean;
  canRetry: boolean;
}

/**
 * Classify a `directoryHistory` error response so the UI shows server copy verbatim
 * and distinguishes the permanent "too long" refusal from transient errors.
 */
export function classifyDirectoryHistoryError(error: {
  code: string;
  message?: string;
}): DirectoryHistoryErrorInfo {
  const rawMessage = error.message?.trim() ?? "";
  if (error.code === "FORBIDDEN") {
    return {
      message:
        rawMessage || "Only an administrator can see the change history.",
      isTooLong: false,
      canRetry: false,
    };
  }
  const isTooLong = /too long/i.test(rawMessage);
  if (isTooLong) {
    return {
      message:
        rawMessage ||
        "The change history is too long to show here. Ask the operator for it.",
      isTooLong: true,
      canRetry: false,
    };
  }
  return {
    message:
      rawMessage ||
      "The change history cannot be shown right now. Try again later, or ask the operator.",
    isTooLong: false,
    canRetry: true,
  };
}

/**
 * Resolve the draft page header title without flashing "Untitled draft" when
 * the private space closes or the draft is unavailable.
 */
export function resolveDraftHeaderTitle(params: {
  invoiceNo: string | null | undefined;
  hasDraftDoc: boolean;
  lastKnownTitle: string | null | undefined;
  privateClosed: boolean;
}): string {
  const current = params.invoiceNo?.trim() ?? "";
  if (params.hasDraftDoc) {
    return current || "Untitled draft";
  }
  const remembered = params.lastKnownTitle?.trim() ?? "";
  if (remembered) {
    return remembered;
  }
  if (params.privateClosed) {
    return "Draft unavailable";
  }
  return "Draft unavailable";
}
