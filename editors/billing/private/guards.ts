/**
 * Guards around the real @powerhousedao/invoice editor while it edits a
 * private draft.
 *
 * The editor is one closed component: it offers status changes, payment
 * actions, PDF extraction, Request Finance and Safe proposals on its own.
 * Billing keeps it, and only narrows what can leave it:
 *
 * - `guardDraftDispatch` lets content edits through and refuses every other
 *   action, so a private draft stays DRAFT. Submission goes through Billing's
 *   own publication flow, never through the editor.
 * - `installEditorNetworkGuard` blocks the editor's calls to the
 *   `invoice-addon` subgraph (PDF extraction, Request Finance, Safe), which
 *   would otherwise send private invoice data to the organization host.
 */
import type { DocumentDispatch } from "@powerhousedao/reactor-browser";
import type { Action } from "document-model";
import {
  comparableOrigin,
  NO_KNOWN_ORGANIZATION_HOSTS,
  organizationOriginsOf,
} from "./personal-endpoint.js";
import type { KnownOrganizationHosts } from "./personal-endpoint.js";

/**
 * The actions a private draft accepts: its content, plus the document-level
 * edits the editor's own controls use. Anything not listed is refused.
 */
const DRAFT_ACTIONS: ReadonlySet<string> = new Set([
  // general (content only: not EDIT_STATUS, ADD_PAYMENT, EDIT_PAYMENT_DATA, SET_EXPORTED_DATA)
  "EDIT_INVOICE",
  // parties
  "EDIT_ISSUER",
  "EDIT_ISSUER_BANK",
  "EDIT_ISSUER_WALLET",
  "EDIT_PAYER",
  "EDIT_PAYER_BANK",
  "EDIT_PAYER_WALLET",
  // items
  "ADD_LINE_ITEM",
  "EDIT_LINE_ITEM",
  "DELETE_LINE_ITEM",
  "SET_INVOICE_TAG",
  "SET_LINE_ITEM_TAG",
  // attachments (bytes go only to the private attachment service)
  "SET_BASE_INVOICE",
  "SET_TIME_TRACKING_REPORT",
  "ADD_LINE_ITEM_RECEIPT",
  "REMOVE_LINE_ITEM_RECEIPT",
  // document
  "SET_NAME",
  "UNDO",
  "REDO",
  "NOOP",
]);

export class DraftActionBlockedError extends Error {
  readonly blockedTypes: readonly string[];
  constructor(blockedTypes: readonly string[]) {
    super(
      `A private draft stays a draft. Use Submit for payment to send a copy to finance. (Blocked: ${blockedTypes.join(", ")})`,
    );
    this.name = "DraftActionBlockedError";
    this.blockedTypes = blockedTypes;
  }
}

function typesOf(actionOrActions: unknown): string[] {
  const list: unknown[] = Array.isArray(actionOrActions)
    ? actionOrActions
    : [actionOrActions];
  return list.map((action) =>
    typeof action === "object" &&
    action !== null &&
    "type" in action &&
    typeof action.type === "string"
      ? action.type
      : "<unknown>",
  );
}

/** The draft's drive may no longer receive it (it started syncing somewhere it must not). */
export class DraftWriteStoppedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "DraftWriteStoppedError";
  }
}

/**
 * Wraps a draft's dispatch. A batch with any refused action is refused whole,
 * so the draft never ends up half-applied. `checkWrite` runs right before
 * each write that passes, against the sync remotes as they are at that
 * moment; when it names a problem, nothing is written.
 */
export function guardDraftDispatch<TAction extends Action>(
  dispatch: DocumentDispatch<TAction>,
  checkWrite: () => string | null = () => null,
): DocumentDispatch<TAction> {
  return (actionOrActions, onErrors, onSuccess) => {
    if (actionOrActions === undefined) return;
    const blocked = typesOf(actionOrActions).filter(
      (type) => !DRAFT_ACTIONS.has(type),
    );
    if (blocked.length > 0) {
      onErrors?.([new DraftActionBlockedError(blocked)]);
      return;
    }
    const problem = checkWrite();
    if (problem !== null) {
      onErrors?.([new DraftWriteStoppedError(problem)]);
      return;
    }
    dispatch(actionOrActions, onErrors, onSuccess);
  };
}

/** Dispatch for a published snapshot: it accepts nothing. */
export const readOnlyDispatch: DocumentDispatch<Action> = (
  actionOrActions,
  onErrors,
) => {
  if (actionOrActions === undefined) return;
  onErrors?.([
    new Error("This is the copy finance received. It cannot be changed here."),
  ]);
};

export class EditorRequestBlockedError extends Error {
  constructor(url: string) {
    super(
      `Billing blocked a request from the invoice editor to ${url}. PDF extraction, Request Finance and Safe proposals are not available for private drafts.`,
    );
    this.name = "EditorRequestBlockedError";
  }
}

/** The invoice package's add-on subgraph: PDF extraction, Request Finance, Safe. */
function isBlockedEditorRequest(url: URL): boolean {
  const path = url.pathname.toLowerCase().replace(/\/+$/, "");
  return path.endsWith("/graphql/invoice-addon");
}

export interface GuardTarget {
  fetch: typeof fetch;
  location: { href: string };
}

const installed = new WeakMap<
  GuardTarget,
  { count: number; original: typeof fetch }
>();

/**
 * Blocks the invoice editor's add-on requests on `target` (the window) while
 * at least one guarded editor is mounted. Returns an idempotent release.
 */
export function installEditorNetworkGuard(target: GuardTarget): () => void {
  let state = installed.get(target);
  if (!state) {
    const original = target.fetch;
    state = { count: 0, original };
    target.fetch = (input, init) => {
      const raw = input instanceof Request ? input.url : String(input);
      let url: URL;
      try {
        url = new URL(raw, target.location.href);
      } catch {
        return original.call(target, input, init);
      }
      if (isBlockedEditorRequest(url)) {
        return Promise.reject(
          new EditorRequestBlockedError(url.origin + url.pathname),
        );
      }
      return original.call(target, input, init);
    };
    installed.set(target, state);
  }
  state.count += 1;
  const current = state;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    current.count -= 1;
    if (current.count === 0) {
      target.fetch = current.original;
      installed.delete(target);
    }
  };
}

export class PrivateIndexTargetError extends Error {
  constructor(reason: string) {
    super(
      `Billing will not save private-draft settings or submission links there: ${reason}`,
    );
    this.name = "PrivateIndexTargetError";
  }
}

/**
 * Refuses, before any write, a target for the device index that is not a
 * device-only drive. The index holds this device's private-draft settings and
 * the links from private drafts to submissions; it never goes to the app
 * drive, and never to a drive that syncs anywhere, so no host receives it.
 * Call it with the sync remotes as they are right before the write.
 */
export function assertPrivateIndexTarget({
  driveId,
  organizationDriveId,
  remotes,
  known = NO_KNOWN_ORGANIZATION_HOSTS,
}: {
  driveId: string;
  organizationDriveId: string;
  /** The local reactor's sync remotes; null when it has none Billing may use. */
  remotes: readonly { driveId: string; url: string | null }[] | null;
  /**
   * Organization hosts this device remembers. They only change which reason
   * is given: a target with any sync remote is refused either way.
   */
  known?: KnownOrganizationHosts;
}): void {
  if (remotes === null) {
    throw new PrivateIndexTargetError("this Connect has no local reactor.");
  }
  if (!driveId || driveId === organizationDriveId) {
    throw new PrivateIndexTargetError("that is the app drive.");
  }
  const organizationOrigins = new Set(
    organizationOriginsOf({ remotes, organizationDriveId, known }),
  );
  const forDrive = remotes.filter((remote) => remote.driveId === driveId);
  if (
    forDrive.some((remote) => {
      const origin = remote.url ? comparableOrigin(remote.url) : null;
      return origin === null || organizationOrigins.has(origin);
    })
  ) {
    throw new PrivateIndexTargetError(
      "that drive syncs with the organization's host.",
    );
  }
  if (forDrive.length > 0) {
    throw new PrivateIndexTargetError(
      "your device-only drafts drive has started syncing.",
    );
  }
}
