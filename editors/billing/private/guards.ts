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
 *   would otherwise send private invoice data to the organization host, and
 *   the history view's signer lookups while it is open (`holdDraftHistory`).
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

export function allowsDraftAction(type: string) {
  return DRAFT_ACTIONS.has(type);
}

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

export interface GuardedDraftQueue<TAction extends Action> {
  /** Guarded dispatch for editor actions, serialized through the write queue. */
  dispatch: DocumentDispatch<TAction>;
  /**
   * Runs a guarded write (such as version-aware undo or redo) inside the same
   * serialized edit queue so every write waits its turn and passes `checkWrite`
   * immediately before executing.
   */
  run: (
    execute: () => void | Promise<void>,
    onError?: (error: Error) => void,
  ) => void;
}

/**
 * Creates a serialized edit queue for a private draft: both editor dispatches
 * and toolbar history actions (undo/redo) share the same queue and each runs
 * `checkWrite` right before writing.
 */
export function createGuardedDraftQueue<TAction extends Action>(
  dispatch: DocumentDispatch<TAction>,
  checkWrite: () => string | null | Promise<string | null> = () => null,
): GuardedDraftQueue<TAction> {
  let queue: Promise<void> = Promise.resolve();
  let waiting = 0;

  const unchecked = (error: unknown) =>
    `Billing could not check this draft before saving: ${
      error instanceof Error ? error.message : String(error)
    }`;
  const check = async (): Promise<string | null> => checkWrite();

  const guardedDispatch: DocumentDispatch<TAction> = (
    actionOrActions,
    onErrors,
    onSuccess,
  ) => {
    if (actionOrActions === undefined) return;
    const blocked = typesOf(actionOrActions).filter(
      (type) => !allowsDraftAction(type),
    );
    if (blocked.length > 0) {
      onErrors?.([new DraftActionBlockedError(blocked)]);
      return;
    }
    const settle = (problem: string | null) => {
      if (problem !== null) {
        onErrors?.([new DraftWriteStoppedError(problem)]);
        return;
      }
      dispatch(actionOrActions, onErrors, onSuccess);
    };
    let first: Promise<string | null> | null = null;
    if (waiting === 0) {
      // Nothing queued: check now, and write at once on a synchronous answer.
      let answer: string | null | Promise<string | null>;
      try {
        answer = checkWrite();
      } catch (error) {
        settle(unchecked(error));
        return;
      }
      if (!(answer instanceof Promise)) {
        settle(answer);
        return;
      }
      first = answer;
    }
    waiting += 1;
    const pending = first;
    queue = queue
      // Behind earlier writes, the check runs when this write's turn comes.
      .then(() => pending ?? check())
      .then(settle, (error: unknown) => settle(unchecked(error)))
      .finally(() => {
        waiting -= 1;
      });
  };

  const run: GuardedDraftQueue<TAction>["run"] = (execute, onError) => {
    waiting += 1;
    queue = queue
      .then(async () => {
        let problem: string | null;
        try {
          problem = await check();
        } catch (error) {
          onError?.(new DraftWriteStoppedError(unchecked(error)));
          return;
        }
        if (problem !== null) {
          onError?.(new DraftWriteStoppedError(problem));
          return;
        }
        try {
          await execute();
        } catch (error) {
          onError?.(error instanceof Error ? error : new Error(String(error)));
        }
      })
      .finally(() => {
        waiting -= 1;
      });
  };

  return { dispatch: guardedDispatch, run };
}

/**
 * Wraps a draft's dispatch. A batch with any refused action is refused whole,
 * so the draft never ends up half-applied. `checkWrite` runs right before
 * each write that passes, against the sync remotes and the draft's parents as
 * they are at that moment; when it names a problem, or cannot answer, nothing
 * is written. Writes leave in the order they were dispatched, each after its
 * own check, so an undo never overtakes the edit it undoes.
 */
export function guardDraftDispatch<TAction extends Action>(
  dispatch: DocumentDispatch<TAction>,
  checkWrite: () => string | null | Promise<string | null> = () => null,
): DocumentDispatch<TAction> {
  return createGuardedDraftQueue(dispatch, checkWrite).dispatch;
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

export class DeviceDraftWriteBlockedError extends Error {
  constructor(url: string) {
    super(
      `Billing stopped a private draft from being sent to ${url}. A draft kept on this device is never written to a server. Another app in this Connect redirected the change, so it was not saved.`,
    );
    this.name = "DeviceDraftWriteBlockedError";
  }
}

/** Device-only drafts open in an editor, by id, with how many editors hold each. */
const deviceDrafts = new Map<string, number>();

/**
 * Marks a device-only draft as open until the returned release runs. While it
 * is, the network guard refuses every GraphQL write that names it.
 *
 * Billing writes such a draft through Connect's on-device reactor and checks
 * that before each write, but the editor's own dispatch goes through the one
 * client slot every app in a Connect shares. An app that reroutes that slot
 * to a Switchboard (the knowledge vault did, before 1.0.54-dev.71) would send
 * the draft's content there. This stops the request itself, whoever made it.
 * A read that names the draft passes: it carries the id only.
 */
export function holdDeviceDraft(draftId: string): () => void {
  deviceDrafts.set(draftId, (deviceDrafts.get(draftId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const holders = (deviceDrafts.get(draftId) ?? 1) - 1;
    if (holders > 0) deviceDrafts.set(draftId, holders);
    else deviceDrafts.delete(draftId);
  };
}

export class HistoryLookupBlockedError extends Error {
  constructor(url: string) {
    super(
      `Billing stopped the history view from looking up a signer at ${url}. The history of a private draft is read on this device only.`,
    );
    this.name = "HistoryLookupBlockedError";
  }
}

/**
 * The design system's revision history looks up each signer's name and avatar:
 * on this ENS host, and from Connect 6.3.15 on with a Renown profile request.
 * Either would tell a server outside this device whose draft is open.
 */
const ENS_LOOKUP_HOST = "api.ensdata.net";

/**
 * Where a Renown answers for a profile, below its base URL. Matched on any
 * host, because each Connect chooses the Renown it signs in with.
 */
const RENOWN_PROFILE_PATH = "/api/profile";

/** Whether a request asks who a signer is. */
function looksUpSigner(url: URL): boolean {
  return (
    url.hostname === ENS_LOOKUP_HOST ||
    url.pathname.replace(/\/+$/, "").endsWith(RENOWN_PROFILE_PATH)
  );
}

/** Open draft history views. */
let historyViews = 0;

/**
 * Marks a draft's history view as open until the returned release runs.
 * While one is, the network guard refuses the view's signer lookups, so
 * opening the history sends no request anywhere.
 */
export function holdDraftHistory(): () => void {
  historyViews += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    historyViews -= 1;
  };
}

/** Whether a request is a GraphQL write that names an open device-only draft. */
function writesDeviceDraft(init: RequestInit | undefined): boolean {
  if (deviceDrafts.size === 0) return false;
  const raw = init?.body;
  const body =
    typeof raw === "string"
      ? raw
      : raw instanceof URLSearchParams
        ? raw.toString()
        : null;
  if (body === null || !/\bmutation\b/.test(body)) return false;
  for (const draftId of deviceDrafts.keys()) {
    if (body.includes(draftId)) return true;
  }
  return false;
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
 * Blocks the invoice editor's add-on requests, the history view's signer
 * lookups (`holdDraftHistory`), and every GraphQL write that names an open
 * device-only draft (`holdDeviceDraft`), on `target` (the
 * window) while at least one guarded editor is mounted. Returns an idempotent
 * release.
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
      if (historyViews > 0 && looksUpSigner(url)) {
        return Promise.reject(
          new HistoryLookupBlockedError(url.origin + url.pathname),
        );
      }
      if (writesDeviceDraft(init)) {
        return Promise.reject(
          new DeviceDraftWriteBlockedError(url.origin + url.pathname),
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
