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

/**
 * Wraps a draft's dispatch. A batch with any refused action is refused whole,
 * so the draft never ends up half-applied.
 */
export function guardDraftDispatch<TAction extends Action>(
  dispatch: DocumentDispatch<TAction>,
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
