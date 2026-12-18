/**
 * The administrators' directory history (design 07 A11, ticket 07i): who
 * changed which member's name or roles, the organization's name and
 * activation, or a policy, and when.
 *
 * Built from the workspace's own BOOTSTRAP, SAVE_DIRECTORY, SET_POLICIES
 * and (ADR 0013) REQUEST_POLICY_OFF, CONFIRM_POLICY_OFF and
 * CANCEL_POLICY_OFF operations by replaying the applied ones through the
 * Billing Workspace reducer and diffing consecutive states. Only these touch
 * the directory, the policies, the request to turn policies off or
 * `revision`, so the replay must end exactly at the stored state; when it
 * does not, the history is not served.
 */
import type {
  DirectoryChange,
  DirectoryHistoryEntry,
  DirectoryHistoryPage,
  Member,
  PolicyName,
  Role,
} from "../../billing/protocol.js";
import { BillingWorkspace } from "../../document-models/billing-workspace/index.js";
import {
  POLICY_NAMES as MODEL_POLICY_NAMES,
  policyOn,
} from "../../document-models/billing-workspace/v1/modules/rules.js";
import type { DirectoryOperation, WorkspaceState } from "./documents.js";
import { FORMER_MEMBER_NAME } from "./view.js";

/** Directory operations read for one history at most; over it, UNAVAILABLE. */
export const HISTORY_OPERATIONS_MAX = 10_000;
export const HISTORY_LIMIT_DEFAULT = 50;
export const HISTORY_LIMIT_MAX = 200;

const POLICY_NAMES: readonly PolicyName[] = MODEL_POLICY_NAMES;

type Snapshot = Pick<
  WorkspaceState,
  "organization" | "members" | "policies" | "revision"
> & {
  policyRequest: WorkspaceState["policyRequest"];
  billingDetails: WorkspaceState["billingDetails"];
};

const lower = (address: string) => address.toLowerCase();

/** The name an entry gives an actor who was not a member (L6): no wallet. */
export const HOST_OPERATOR_NAME = "Host operator";

const snapshotOf = (state: Snapshot): Snapshot => ({
  organization: state.organization,
  members: state.members,
  policies: state.policies,
  revision: state.revision,
  // Documents stored before ADR 0013 / ADR 0022 lack these optional fields.
  policyRequest: state.policyRequest ?? null,
  billingDetails: state.billingDetails ?? null,
});

type BillingDetailsSnapshot = NonNullable<Snapshot["billingDetails"]>;

const BILLING_DETAIL_FIELDS: readonly {
  key: string;
  read: (d: BillingDetailsSnapshot | null) => string | null;
}[] = [
  { key: "legalName", read: (d) => d?.legalName ?? null },
  { key: "taxId", read: (d) => d?.taxId ?? null },
  { key: "corpRegId", read: (d) => d?.corpRegId ?? null },
  {
    key: "address.streetAddress",
    read: (d) => d?.address?.streetAddress ?? null,
  },
  {
    key: "address.extendedAddress",
    read: (d) => d?.address?.extendedAddress ?? null,
  },
  { key: "address.city", read: (d) => d?.address?.city ?? null },
  {
    key: "address.stateProvince",
    read: (d) => d?.address?.stateProvince ?? null,
  },
  { key: "address.postalCode", read: (d) => d?.address?.postalCode ?? null },
  { key: "address.country", read: (d) => d?.address?.country ?? null },
  { key: "email", read: (d) => d?.email ?? null },
  { key: "tel", read: (d) => d?.tel ?? null },
];

function billingDetailsChanges(
  before: BillingDetailsSnapshot | null | undefined,
  after: BillingDetailsSnapshot | null | undefined,
): DirectoryChange[] {
  const from = before ?? null;
  const to = after ?? null;
  const fields = BILLING_DETAIL_FIELDS.filter(
    (entry) => entry.read(from) !== entry.read(to),
  ).map((entry) => entry.key);
  return fields.length > 0 ? [{ kind: "billingDetailsUpdated", fields }] : [];
}

type Request = NonNullable<Snapshot["policyRequest"]>;

const requestedPolicies = (request: Request): PolicyName[] =>
  POLICY_NAMES.filter((policy) => request.turnOff[policy] === true);

/** A request's policies and its requester, named as the directory had them. */
function requestOf(request: Request, members: readonly Member[]) {
  const requestedBy = lower(request.requestedBy);
  return {
    policies: requestedPolicies(request),
    requestedBy,
    requestedByName:
      members.find((m) => lower(m.address) === requestedBy)?.name ??
      FORMER_MEMBER_NAME,
  };
}

/** ADR 0013: the request asked for, confirmed or cancelled by an operation. */
function requestChanges(
  type: string,
  before: Snapshot,
  after: Snapshot,
): DirectoryChange[] {
  if (type === "REQUEST_POLICY_OFF" && after.policyRequest) {
    return [
      {
        kind: "policyOffRequested",
        policies: requestedPolicies(after.policyRequest),
      },
    ];
  }
  if (type === "CONFIRM_POLICY_OFF" && before.policyRequest) {
    return [
      {
        kind: "policyOffConfirmed",
        ...requestOf(before.policyRequest, before.members),
      },
    ];
  }
  if (type === "CANCEL_POLICY_OFF" && before.policyRequest) {
    return [
      {
        kind: "policyOffCancelled",
        ...requestOf(before.policyRequest, before.members),
      },
    ];
  }
  return [];
}

function memberChanges(
  before: readonly Member[],
  after: readonly Member[],
): DirectoryChange[] {
  const changes: DirectoryChange[] = [];
  const find = (list: readonly Member[], address: string) =>
    list.find((m) => lower(m.address) === lower(address));
  for (const member of after) {
    const old = find(before, member.address);
    if (!old) {
      changes.push({ kind: "memberAdded", member: copy(member) });
      continue;
    }
    if (old.name !== member.name) {
      changes.push({
        kind: "memberRenamed",
        address: lower(member.address),
        before: old.name,
        after: member.name,
      });
    }
    const added = member.roles.filter((r) => !old.roles.includes(r));
    const removed = old.roles.filter((r) => !member.roles.includes(r));
    if (added.length > 0 || removed.length > 0) {
      changes.push({
        kind: "rolesChanged",
        address: lower(member.address),
        name: member.name,
        added,
        removed,
      });
    }
  }
  for (const member of before) {
    if (!find(after, member.address)) {
      changes.push({ kind: "memberRemoved", member: copy(member) });
    }
  }
  return changes;
}

const copy = (member: {
  address: string;
  name: string;
  roles: readonly Role[];
}): Member => ({
  address: lower(member.address),
  name: member.name,
  roles: [...member.roles],
});

function changesOf(
  type: string,
  before: Snapshot,
  after: Snapshot,
): DirectoryChange[] {
  if (type === "BOOTSTRAP") {
    return [
      { kind: "organizationCreated", name: after.organization?.name ?? "" },
      ...after.members.map((member): DirectoryChange => ({
        kind: "memberAdded",
        member: copy(member),
      })),
    ];
  }
  const changes = requestChanges(type, before, after);
  const from = before.organization;
  const to = after.organization;
  if (from && to && from.name !== to.name) {
    changes.push({
      kind: "organizationRenamed",
      before: from.name,
      after: to.name,
    });
  }
  if (from && to && !from.active && to.active) {
    changes.push({ kind: "activated" });
  }
  changes.push(...memberChanges(before.members, after.members));
  // A policy the state has no value for is at its default (ADR 0026), so
  // setting it to that value is no change.
  for (const policy of POLICY_NAMES) {
    const enabled = policyOn(after.policies, policy);
    if (policyOn(before.policies, policy) !== enabled) {
      changes.push({ kind: "policyChanged", policy, enabled });
    }
  }
  changes.push(
    ...billingDetailsChanges(before.billingDetails, after.billingDetails),
  );
  return changes;
}

/** Field by field: the host's stored state need not keep the reducer's key order. */
const sameSnapshot = (a: Snapshot, b: Snapshot) =>
  a.revision === b.revision &&
  a.organization?.name === b.organization?.name &&
  a.organization?.active === b.organization?.active &&
  a.members.length === b.members.length &&
  a.members.every((member, index) => {
    const other = b.members[index];
    return (
      lower(member.address) === lower(other.address) &&
      member.name === other.name &&
      member.roles.join() === other.roles.join()
    );
  }) &&
  POLICY_NAMES.every(
    (policy) => policyOn(a.policies, policy) === policyOn(b.policies, policy),
  ) &&
  (a.policies.updatedAt ?? null) === (b.policies.updatedAt ?? null) &&
  (a.policies.updatedBy ?? null) === (b.policies.updatedBy ?? null) &&
  sameRequest(a.policyRequest ?? null, b.policyRequest ?? null) &&
  sameBillingDetails(a.billingDetails ?? null, b.billingDetails ?? null);

const sameBillingDetails = (
  a: BillingDetailsSnapshot | null,
  b: BillingDetailsSnapshot | null,
) =>
  a === null || b === null
    ? a === b
    : BILLING_DETAIL_FIELDS.every((entry) => entry.read(a) === entry.read(b)) &&
      (a.updatedAt ?? null) === (b.updatedAt ?? null) &&
      (a.updatedBy ? lower(a.updatedBy) : null) ===
        (b.updatedBy ? lower(b.updatedBy) : null);

const sameRequest = (a: Request | null, b: Request | null) =>
  a === null || b === null
    ? a === b
    : a.id === b.id &&
      lower(a.requestedBy) === lower(b.requestedBy) &&
      a.requestedAt === b.requestedAt &&
      POLICY_NAMES.every(
        (policy) =>
          (a.turnOff[policy] ?? false) === (b.turnOff[policy] ?? false),
      );

/**
 * Every change, oldest first, or null when the applied operations do not
 * replay to `current` (a missing, reordered or undone operation). Refused
 * and denied operations, and those that changed nothing, are not changes.
 * A reshuffled operation is stored again under its id: the later copy is the
 * one in effect, and the entry keeps that id.
 *
 * One document is reduced in sequence; the reducer does not change the state
 * it is given, so each step's snapshot stays as it was for the diff.
 */
export function directoryHistory(
  operations: readonly DirectoryOperation[],
  current: WorkspaceState,
): DirectoryHistoryEntry[] | null {
  const latest = new Map<string, DirectoryOperation>();
  for (const operation of operations) {
    latest.set(entryId(operation), operation);
  }
  const ordered = [...latest.values()]
    .filter((operation) => !operation.failed)
    .sort((a, b) => a.index - b.index);
  let document = BillingWorkspace.utils.createDocument();
  let state = snapshotOf(document.state.global);
  const entries: DirectoryHistoryEntry[] = [];
  for (const operation of ordered) {
    try {
      document = BillingWorkspace.reducer(document, operation.action);
    } catch {
      return null;
    }
    if (document.operations.global.at(-1)?.error !== undefined) return null;
    const next = snapshotOf(document.state.global);
    const changes = changesOf(operation.action.type, state, next);
    const input = operation.action.input as { actor: string; at: string };
    if (changes.length > 0) {
      const actor = lower(input.actor);
      const member =
        next.members.find((m) => lower(m.address) === actor) ??
        state.members.find((m) => lower(m.address) === actor);
      entries.push({
        id: entryId(operation),
        at: input.at,
        actor: member ? actor : null,
        actorName: member ? member.name : HOST_OPERATOR_NAME,
        changes,
      });
    }
    state = next;
  }
  return sameSnapshot(state, current) ? entries : null;
}

/** The operation id, which a reshuffle keeps (L4). */
const entryId = (operation: DirectoryOperation) =>
  operation.id || `#${operation.index}`;

/**
 * Newest first: `limit` entries older than the entry `before`, or null when
 * no entry has that id.
 */
export function historyPage(
  entries: readonly DirectoryHistoryEntry[],
  before: string | null,
  limit: number,
): DirectoryHistoryPage | null {
  const end =
    before === null
      ? entries.length
      : entries.findIndex((entry) => entry.id === before);
  if (end < 0) return null;
  const older = entries.slice(0, end).reverse();
  const page = older.slice(0, limit);
  return {
    entries: page,
    nextBefore: older.length > limit ? page[page.length - 1].id : null,
  };
}

/**
 * The computed history per workspace, served again while the workspace
 * document is at the operation revision it was computed for (M2, review 16
 * M1). That revision rises on every operation, so a request followed by a
 * cancel, which leaves the same snapshot, is still a miss; a reshuffle also
 * raises it. Any other write to the workspace is a miss too, which costs a
 * replay, never a stale page. The snapshot is compared as well, so a reply
 * from another source with a reused revision is not served.
 */
export class DirectoryHistoryCache {
  private readonly cached = new Map<
    string,
    { revision: number; snapshot: Snapshot; entries: DirectoryHistoryEntry[] }
  >();

  constructor(private readonly max = 64) {}

  get(
    workspaceId: string,
    revision: number,
    current: WorkspaceState,
  ): DirectoryHistoryEntry[] | null {
    const hit = this.cached.get(workspaceId);
    return hit &&
      hit.revision === revision &&
      sameSnapshot(hit.snapshot, current)
      ? hit.entries
      : null;
  }

  set(
    workspaceId: string,
    revision: number,
    current: WorkspaceState,
    entries: DirectoryHistoryEntry[],
  ): void {
    this.cached.delete(workspaceId);
    if (this.cached.size >= this.max) {
      const oldest = this.cached.keys().next().value;
      if (oldest !== undefined) this.cached.delete(oldest);
    }
    this.cached.set(workspaceId, {
      revision,
      snapshot: structuredClone(snapshotOf(current)),
      entries,
    });
  }
}
