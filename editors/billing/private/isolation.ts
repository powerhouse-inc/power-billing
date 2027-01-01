/**
 * Every check that keeps the private space on this device isolated (ADR
 * 0021), and the refusal each one names. The registry and the workspace call
 * these right before each write; nothing here writes or repairs.
 *
 * A device-only private document (the private index, a profile, a draft) is a
 * loose document: no drive holds it and nothing links to it. Since ADR 0029 it
 * is kept in this browser's own storage, where nothing can link to it; the
 * checks still matter for the copies that older versions made in Connect, and
 * for the personal drive. The reactor syncs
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
export function documentInDriveReason(what: string): string {
  return `${what} has been added to another drive or document, so it could be copied elsewhere from there. Billing stopped saving to it. Do not delete the file or drive in Connect — that deletes the original. Disconnect that drive, download a .phd backup if you can, and ask whoever looks after your workspace to remove only the link. Billing checks again when the link is gone.`;
}

/** A private document linked from a drive or collection hidden by read policies. */
export function hiddenParentReason(what: string): string {
  return `${what} is linked to a drive or another place that Billing has no access to, so it could be copied elsewhere from there. Billing stopped saving to it. Do not delete the file or drive in Connect — that deletes the original. Disconnect the drive, make a backup, and ask whoever looks after your workspace to look at the link and remove only that.`;
}

/** A loose private document that already reports sync status on this device. */
export function syncingLooseDocumentReason(what: string): string {
  return `${what} looks connected to another place, so it may have been linked to a drive that is copied elsewhere. Billing stopped saving to it. Do not delete the file or drive in Connect — that deletes the original. Disconnect the drive, make a backup, and ask whoever looks after your workspace to check its links.`;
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
    console.error(
      `${what} (${documentId}) is linked from: ${parents.join(", ")}`,
    );
    return { reason: documentInDriveReason(what), recovery: "connect" };
  }
  if (await port.hasUnexpectedParent(documentId, allowedParent)) {
    return { reason: hiddenParentReason(what), recovery: "connect" };
  }
  if (allowedParent === null && port.hasSyncStatus(documentId)) {
    return { reason: syncingLooseDocumentReason(what), recovery: "connect" };
  }
  return null;
}
