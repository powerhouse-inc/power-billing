/**
 * Which local reactor changes the private space reloads for. Only changes to
 * its own documents and drives count; an organization submission or any other
 * drive's document does not, so a busy app drive does not reload the space.
 */

/** A reactor change event, as `client.read.subscribe` delivers it. */
export interface ChangeEvent {
  type: string;
  documents: readonly { header: { id: string } }[];
  context?: { parentId?: string; childId?: string };
}

export interface PrivateScope {
  /** Private drafts, profiles and this device's index documents. */
  documentIds: ReadonlySet<string>;
  /** The personal drive. */
  driveIds: ReadonlySet<string>;
  /**
   * The space is closed until a link is removed in Connect (a private
   * document was added to a drive): any unlink may end it.
   */
  reopenOnUnlink?: boolean;
}

export function concernsPrivateSpace(
  event: ChangeEvent,
  scope: PrivateScope,
): boolean {
  switch (event.type) {
    case "updated":
      return event.documents.some((document) =>
        scope.documentIds.has(document.header.id),
      );
    case "deleted":
      return (
        event.context?.childId !== undefined &&
        scope.documentIds.has(event.context.childId)
      );
    case "child_added":
      // A drive gaining a private document (ADR 0021: it could sync from
      // there) closes the space on reload.
      return (
        (event.context?.parentId !== undefined &&
          scope.driveIds.has(event.context.parentId)) ||
        (event.context?.childId !== undefined &&
          scope.documentIds.has(event.context.childId))
      );
    case "child_removed":
      return (
        scope.reopenOnUnlink === true ||
        (event.context?.parentId !== undefined &&
          scope.driveIds.has(event.context.parentId)) ||
        (event.context?.childId !== undefined &&
          scope.documentIds.has(event.context.childId))
      );
    default:
      // "created" is followed by "child_added" for the drive it lands in.
      return false;
  }
}

/** Calls `run` once, `ms` after the last of a burst of calls. */
export function debounce(
  run: () => void,
  ms: number,
): { call: () => void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    call() {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, ms);
    },
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
