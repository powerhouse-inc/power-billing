/**
 * Every check that keeps the private space on this device isolated (ADR
 * 0021), and the refusal each one names. The registry and the workspace call
 * these right before each write; nothing here writes or repairs.
 *
 * A device-only private document (the private index, a profile, a draft) is a
 * loose document: no drive holds it and nothing links to it. The reactor syncs
 * per drive, and a document joins a drive's sync collection only when that
 * drive adds a relationship to it. So the rule is simple: a loose private
 * document must have no incoming relationship at all, no sync collection
 * membership, and no sync status. A document in the personal drive may have
 * that drive as its only parent.
 */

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
  return `${what} has been added to another drive or document (${parentIds.join(", ")}), so it could sync from there. Billing stopped writing to it. Do not delete the file or drive in Connect — that deletes the document. Stop sync on that drive, download a .phd backup if you can, and ask your operator to remove only the relationship link. Billing checks again when the link is gone.`;
}

/** A private document linked from a drive or collection hidden by read policies. */
export function hiddenParentReason(what: string): string {
  return `${what} is linked to another drive or sync collection that Billing cannot read, so it could sync from there. Billing stopped writing to it. Do not delete the file or drive in Connect — that deletes the document. Stop sync, make a backup, and ask your operator to inspect and remove only the relationship link.`;
}

/** A loose private document that already reports sync status on this device. */
export function syncingLooseDocumentReason(what: string): string {
  return `${what} has a sync status on this device, so it may have been linked to a syncing drive. Billing stopped writing to it. Do not delete the file or drive in Connect — that deletes the document. Stop sync, make a backup, and ask your operator to check its relationships.`;
}

/** How screens name an old device drive: the name of its tile in Connect. */
export const OLD_DEVICE_DRIVE =
  'The old "Billing · private drafts (this device)" drive';

/**
 * Why `documentId` is no longer isolated, or null. Reads both visible incoming
 * relationships and an authoritative unfiltered check (independent of read
 * policies) plus sync status for loose documents. Call it right before each
 * write. `allowedParent` is the personal drive for a document there, or null
 * for a loose document.
 */
export async function isolationProblem(
  port: {
    listParents(documentId: string): Promise<string[]>;
    hasUnexpectedParent(
      documentId: string,
      allowedParent: string | null,
    ): Promise<boolean>;
    hasSyncStatus(documentId: string): boolean;
  },
  {
    documentId,
    what,
    allowedParent = null,
  }: { documentId: string; what: string; allowedParent?: string | null },
): Promise<IsolationProblem | null> {
  const parents = (await port.listParents(documentId)).filter(
    (parent) => parent !== allowedParent,
  );
  if (parents.length > 0) {
    return {
      reason: documentInDriveReason(what, parents),
      recovery: "connect",
    };
  }
  if (await port.hasUnexpectedParent(documentId, allowedParent)) {
    return { reason: hiddenParentReason(what), recovery: "connect" };
  }
  if (allowedParent === null && port.hasSyncStatus(documentId)) {
    return { reason: syncingLooseDocumentReason(what), recovery: "connect" };
  }
  return null;
}
