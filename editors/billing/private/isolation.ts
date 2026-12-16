/**
 * Every check that keeps the private space on this device isolated (ADR
 * 0021), and the refusal each one names. The registry and the workspace call
 * these right before each write; nothing here writes or repairs.
 *
 * A device-only private document (the private index, a profile, a draft) is a
 * loose document: no drive holds it and nothing links to it. The reactor syncs
 * per drive, and a document joins a drive's sync collection only when that
 * drive adds a relationship to it. So the rule is simple: a loose private
 * document must have no incoming relationship at all. A document in the
 * personal drive may have that drive as its only parent.
 *
 * A device drive Billing folded in (before ADR 0021 the private space was a
 * drive) is deleted, but the reactor keeps the history of its former members
 * in its collection. A sync remote on one of those drive ids would carry that
 * history, so any remote on one closes the space.
 */
import type { RemoteRegistration } from "./personal-endpoint.js";

function lower(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** What a refusal can be ended by; the same values as `RefusalRecovery`. */
export interface IsolationProblem {
  reason: string;
  recovery: "connect" | "reset" | "none";
}

/** A private document someone added to a drive (or linked from another document). */
export function documentInDriveReason(
  what: string,
  parentIds: readonly string[],
): string {
  return `${what} has been added to another drive or document (${parentIds.join(", ")}), so it could sync from there. Billing stopped writing to it. Remove it from there in Connect; Billing checks again when it is gone.`;
}

export const FOLDED_DRIVE_SYNCING_REASON =
  "A drive Billing folded into your private space on this device has a sync remote again. The drafts it held could reach that host. Billing stopped. Remove that sync in Connect's settings; Billing checks again when it is gone.";

/**
 * Why `documentId` is no longer isolated, or null. Reads its incoming
 * relationships now; call it right before each write. `allowedParent` is the
 * personal drive for a document there, or null for a loose document.
 */
export async function isolationProblem(
  port: { listParents(documentId: string): Promise<string[]> },
  {
    documentId,
    what,
    allowedParent = null,
  }: { documentId: string; what: string; allowedParent?: string | null },
): Promise<IsolationProblem | null> {
  const parents = (await port.listParents(documentId)).filter(
    (parent) => parent !== allowedParent,
  );
  return parents.length > 0
    ? { reason: documentInDriveReason(what, parents), recovery: "connect" }
    : null;
}

/** Why the space must close because a folded drive id syncs again, or null. */
export function foldedDriveSyncProblem({
  remotes,
  foldedDriveIds,
}: {
  remotes: readonly RemoteRegistration[];
  foldedDriveIds: readonly string[];
}): IsolationProblem | null {
  return remotes.some((remote) => foldedDriveIds.includes(remote.driveId))
    ? { reason: FOLDED_DRIVE_SYNCING_REASON, recovery: "connect" }
    : null;
}

/** How screens name an old device drive: the name of its tile in Connect. */
export const OLD_DEVICE_DRIVE =
  'The old "Billing · private drafts (this device)" drive';

/** The document types an old device drive may hold to be folded in. */
export const FOLDABLE_TYPES = {
  invoice: "powerhouse/invoice",
  profile: "billing/contributor-profile",
  index: "billing/private-index",
} as const;

export const FOLD_UNEXPECTED_CONTENT_REASON = `${OLD_DEVICE_DRIVE} holds something Billing did not put there, so Billing leaves it as it is. Reset this device's private space in Settings to start a new one; that drive and its drafts stay in Connect.`;

export const FOLD_PENDING_REASON = `Billing has not finished moving your drafts out of ${lower(OLD_DEVICE_DRIVE)}. Reload Billing to finish; no draft is deleted.`;

export const FOLD_FAILED_REASON = `Billing could not finish moving your drafts out of ${lower(OLD_DEVICE_DRIVE)}. No draft was deleted. Reload Billing to try again.`;

/** A node of an old device drive, as `listDriveNodes` reads it. */
export interface FoldNode {
  id: string;
  kind: string;
  documentType: string | null;
}

/**
 * Why an old device drive's content is not exactly what Billing put there,
 * or null: only file nodes of drafts, profiles and its own index, no folder,
 * and no relationship to anything that is not one of those nodes.
 */
export function foldContentProblem({
  nodes,
  children,
  indexId,
}: {
  nodes: readonly FoldNode[];
  children: readonly string[];
  indexId: string;
}): string | null {
  const ids = new Set<string>();
  for (const node of nodes) {
    ids.add(node.id);
    if (node.kind !== "file") return FOLD_UNEXPECTED_CONTENT_REASON;
    if (
      node.documentType === FOLDABLE_TYPES.invoice ||
      node.documentType === FOLDABLE_TYPES.profile
    ) {
      continue;
    }
    if (node.documentType === FOLDABLE_TYPES.index && node.id === indexId) {
      continue;
    }
    return FOLD_UNEXPECTED_CONTENT_REASON;
  }
  return children.every((child) => ids.has(child))
    ? null
    : FOLD_UNEXPECTED_CONTENT_REASON;
}
