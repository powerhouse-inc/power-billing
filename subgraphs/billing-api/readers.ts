/**
 * Who the host lets read each published invoice document (design 07 D4 as
 * amended by A2-A5; ADR 0006, 0007, 0008, 0017), and the plan that brings a
 * document's READ rows there without touching anyone else's rows.
 *
 * The readers of a record are exactly the addresses `canView` admits, so the
 * host serves an invoice (through /graphql/r and /attachments) to the same
 * people billing-api shows it to: the owner, also as a former member;
 * reviewers while it is ISSUED, every version of a chain whose correction
 * waits for review, and what they decided while they keep the role; payment
 * operators in the payment queue, on PAYMENTCLOSED, and what they paid while
 * they keep the role (ADR 0017). The previous version
 * of a correction is a record of its own, so its readers are exactly those
 * `readablePrevious` admits. A claim still PUBLISHING with evidence gets its
 * contributor alone, for the evidence check (D4, 07f). Administrators by
 * role alone, other unpublished and abandoned records, and orphan documents
 * get nobody.
 */
import type { Member } from "../../billing/protocol.js";
import type { WorkspaceState } from "./documents.js";
import {
  canView,
  indexRecords,
  type RecordIndex,
  type SubmissionRecord,
} from "./view.js";

/** `canView` reads no clock; the viewer still needs one. */
const EPOCH = new Date(0);
const NO_ONE: ReadonlySet<string> = new Set();

/** A state's members and submissions, looked up once for all its records. */
export type ReadersContext = {
  readonly members: ReadonlyMap<string, Member>;
  readonly byId: RecordIndex;
};

export function createReadersContext(state: WorkspaceState): ReadersContext {
  return {
    members: new Map(
      state.members.map((member) => [member.address.toLowerCase(), member]),
    ),
    byId: indexRecords(state.submissions),
  };
}

/**
 * The addresses that may read `record`'s invoice document, lowercase and
 * sorted. `withoutDriveRead`: members whose app-drive READ the host refuses
 * (14 L6). billing-api serves them as former members, their own submissions
 * only (ADR 0008), so the host does the same.
 */
export function readersOf(
  state: WorkspaceState,
  record: SubmissionRecord,
  withoutDriveRead: ReadonlySet<string> = NO_ONE,
  { members, byId }: ReadersContext = createReadersContext(state),
): string[] {
  const organization = state.organization;
  if (!organization || organization.retired) return [];
  if (!record.documentId) return [];
  if (record.phase === "PUBLISHING") {
    return evidenceChecker(members, record, withoutDriveRead);
  }
  if (record.phase !== "PUBLISHED") return [];
  const candidates = new Set([
    record.contributor.toLowerCase(),
    ...members.keys(),
  ]);
  return [...candidates]
    .filter((address) =>
      canView(
        {
          address,
          member: withoutDriveRead.has(address)
            ? null
            : (members.get(address) ?? null),
          now: EPOCH,
        },
        state.submissions,
        record,
        byId,
      ),
    )
    .sort();
}

/**
 * D4 "Invoice (record PUBLISHING) → contributor" (07f): the contributor
 * alone, while they hold the contributor role, and only when the claim
 * has evidence, because the evidence check reads it as them (D6 step 4).
 * Nobody else reads a document before PUBLISH. ABANDON or PUBLISH ends it,
 * and so does losing app-drive READ (B11): billing-api treats them as a
 * former member then, who reads only published submissions (ADR 0008).
 */
function evidenceChecker(
  members: ReadonlyMap<string, Member>,
  record: SubmissionRecord,
  withoutDriveRead: ReadonlySet<string>,
): string[] {
  if (record.evidence.length === 0) return [];
  const contributor = record.contributor.toLowerCase();
  if (withoutDriveRead.has(contributor)) return [];
  const member = members.get(contributor);
  return member?.roles.includes("contributor") ? [contributor] : [];
}

/** Every record in `record`'s correction chain: what it replaces and what replaces it. */
export function chainOf(
  records: readonly SubmissionRecord[],
  record: SubmissionRecord,
): SubmissionRecord[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const chain = new Map<string, SubmissionRecord>([[record.id, record]]);
  for (const link of ["replaces", "replacedBy"] as const) {
    let next = record[link] ? byId.get(record[link]) : undefined;
    while (next && !chain.has(next.id)) {
      chain.set(next.id, next);
      next = next[link] ? byId.get(next[link]) : undefined;
    }
  }
  return [...chain.values()];
}

/**
 * Who grants billing-api's rows. `marker` is the `grantedBy` of new rows;
 * `managed` (marker included) are the granters whose READ rows billing-api
 * owns, e.g. a billing key before rotation. Compared lowercase, as the host
 * stores `grantedBy` (reactor-api DocumentPermissionService.grantPermission).
 */
export type ReaderGranter = { marker: string; managed: readonly string[] };

/** One host DocumentPermission row, as `getDocumentPermissions` returns it. */
export type PermissionRow = {
  userAddress: string;
  permission: string;
  grantedBy: string;
};

/**
 * What a reader sync changed. `foreign`: users with another granter's row,
 * left alone. `legacy`: users whose row an earlier billing key granted (moved
 * to the marker or revoked); 07h keeps a did in BILLING_SIGNER_PREVIOUS_DIDS
 * until a sweep reports none (07e review L4).
 */
export type ReaderChange = {
  granted: string[];
  revoked: string[];
  foreign: string[];
  legacy: string[];
};

/**
 * Thrown when billing-api could not remove, or could not check whether to
 * remove, a READ row: a reader may keep access they should not have. The
 * caller must not answer OK (07e review M3).
 */
export class AccessRemovalFailed extends Error {
  constructor(
    readonly documentId: string,
    cause: unknown,
  ) {
    super(
      `Removing READ on ${documentId} did not finish: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "AccessRemovalFailed";
  }
}

/** The host permission calls a reader sync needs (reactor-api DocumentPermissionService). */
export type PermissionRows = {
  getDocumentPermissions(documentId: string): Promise<readonly PermissionRow[]>;
  grantPermission(
    documentId: string,
    userAddress: string,
    permission: "READ",
    grantedBy: string,
  ): Promise<unknown>;
  revokePermission(documentId: string, userAddress: string): Promise<void>;
};

const isManaged = (row: PermissionRow, granter: ReaderGranter) =>
  [granter.marker, ...granter.managed].some(
    (did) => did.toLowerCase() === row.grantedBy.toLowerCase(),
  );

/** `user`'s row on the document as the host holds it now, uncached. */
async function rowOf(
  port: PermissionRows,
  documentId: string,
  user: string,
): Promise<PermissionRow | null> {
  const rows = await port.getDocumentPermissions(documentId);
  return rows.find((row) => row.userAddress.toLowerCase() === user) ?? null;
}

/**
 * Revokes `users`' rows on the document, each only if it is still
 * billing-managed right before the delete (07e review M1). A revoked row an
 * earlier billing key granted is also counted in `legacy` (07e review L4).
 * Any failure is an AccessRemovalFailed.
 */
export async function revokeManaged(
  port: PermissionRows,
  documentId: string,
  users: readonly string[],
  granter: ReaderGranter,
): Promise<ReaderChange> {
  const change: ReaderChange = {
    granted: [],
    revoked: [],
    foreign: [],
    legacy: [],
  };
  for (const user of users.map((u) => u.toLowerCase())) {
    try {
      const row = await rowOf(port, documentId, user);
      if (!row) continue;
      if (!isManaged(row, granter)) {
        change.foreign.push(user);
        continue;
      }
      await port.revokePermission(documentId, user);
      change.revoked.push(user);
      if (row.grantedBy.toLowerCase() !== granter.marker.toLowerCase()) {
        change.legacy.push(user);
      }
    } catch (error) {
      throw new AccessRemovalFailed(documentId, error);
    }
  }
  return change;
}

/** The users holding a billing-managed row on the document. */
export async function managedUsers(
  port: PermissionRows,
  documentId: string,
  granter: ReaderGranter,
): Promise<string[]> {
  try {
    return (await port.getDocumentPermissions(documentId))
      .filter((row) => isManaged(row, granter))
      .map((row) => row.userAddress.toLowerCase())
      .sort();
  } catch (error) {
    throw new AccessRemovalFailed(documentId, error);
  }
}

/**
 * Makes the document's billing-managed READ rows exactly `readers`, revoking
 * before granting, so a change narrows access before it widens it.
 *
 * reactor-api has no conditional grant or revoke: `grantPermission` upserts
 * the (document, user) row and `revokePermission` deletes it whoever granted
 * it. So each write re-reads that user's row right before it and goes ahead
 * only if the row is still as planned: absent or billing-managed (07e review
 * M1). The window that remains is one database round trip, and what can
 * happen in it is bounded: a grant only ever writes READ, under the marker,
 * for a user `readersOf` admits now; a revoke only deletes. So a racing
 * operator grant on the same (document, user) can be replaced by billing's
 * READ or deleted, which narrows access, and never widens anyone's access
 * beyond `readers` or beyond READ. Closing it needs a compare-and-set in
 * reactor-api (07h, 13).
 */
export async function writeReaders(
  port: PermissionRows,
  documentId: string,
  readers: readonly string[],
  granter: ReaderGranter,
): Promise<ReaderChange> {
  let rows: readonly PermissionRow[];
  try {
    rows = await port.getDocumentPermissions(documentId);
  } catch (error) {
    throw new AccessRemovalFailed(documentId, error);
  }
  const plan = planReaders(rows, readers, granter);
  const revoked = await revokeManaged(port, documentId, plan.revoked, granter);
  const change: ReaderChange = {
    granted: [],
    revoked: revoked.revoked,
    foreign: [...plan.foreign, ...revoked.foreign],
    legacy: plan.legacy,
  };
  for (const user of plan.granted) {
    const row = await rowOf(port, documentId, user);
    if (row && !isManaged(row, granter)) {
      change.foreign.push(user);
      continue;
    }
    await port.grantPermission(documentId, user, "READ", granter.marker);
    change.granted.push(user);
  }
  change.foreign.sort();
  return change;
}

/**
 * The grants and revocations that make a document's billing-managed READ rows
 * match `readers`. The host keeps one row per (document, user) and
 * `grantPermission` overwrites it, so a user who holds another granter's row
 * is never granted (they already read through it) and that row is never
 * revoked. Rows of a managed granter other than the marker are re-granted
 * under the marker or revoked.
 */
export function planReaders(
  rows: readonly PermissionRow[],
  readers: readonly string[],
  granter: ReaderGranter,
): ReaderChange {
  const marker = granter.marker.toLowerCase();
  const managed = new Set([
    marker,
    ...granter.managed.map((did) => did.toLowerCase()),
  ]);
  const wanted = new Set(readers.map((address) => address.toLowerCase()));
  const granted: string[] = [];
  const revoked: string[] = [];
  const foreign: string[] = [];
  const legacy: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const user = row.userAddress.toLowerCase();
    seen.add(user);
    if (!managed.has(row.grantedBy.toLowerCase())) {
      foreign.push(user);
      continue;
    }
    if (row.grantedBy.toLowerCase() !== marker) legacy.push(user);
    if (!wanted.has(user)) revoked.push(user);
    else if (
      row.permission !== "READ" ||
      row.grantedBy.toLowerCase() !== marker
    ) {
      granted.push(user);
    }
  }
  for (const user of wanted) if (!seen.has(user)) granted.push(user);
  return {
    granted: granted.sort(),
    revoked: revoked.sort(),
    foreign: foreign.sort(),
    legacy: legacy.sort(),
  };
}
