/**
 * Which documents are the signed-in account's private drafts, where each
 * lives, and whether each may be written right now. `usePrivateWorkspace`
 * publishes it; `DraftEditor` refuses any id not in it, so the guarded editor
 * never opens an organization document, and asks it before every write. The
 * answer reads the draft's parents from the reactor (ADR 0021), so it is a
 * promise.
 *
 * Each published workspace session carries an owner token and generation
 * counter, plus an AbortController for in-flight attachment transfers. On
 * sign-out unmount or account switch, revoking the owning publication closes
 * access immediately, cancels in-flight transfers and invalidates pending
 * checks without disturbing a newer mount's publication.
 */
import type { Operation } from "document-model";
import { useSyncExternalStore } from "react";
import type { AttachmentService } from "./attachments.js";
import type { DraftLocation } from "./workspace.js";

export interface DraftEntry {
  location: DraftLocation;
  /** The personal drive holding the draft; null for a device-only (loose) draft. */
  driveId: string | null;
}

/** Why a draft may not be written now, or null; read right before each write. */
export type WriteCheck = () => Promise<string | null>;

export type DraftIndex =
  | {
      kind: "open";
      drafts: ReadonlyMap<string, DraftEntry>;
      /**
       * Why this draft may not be written now, or null. Reads the sync
       * remotes and the draft's parents as they are at the call.
       */
      writeProblem: (id: string, entry: DraftEntry) => Promise<string | null>;
      /** Called once a write was stopped, so the space reloads and closes. */
      onWriteStopped: () => void;
      /**
       * The private store for this entry's files (ADR 0020), or null when it
       * has none. Gets the draft's own write check and session abort signal.
       */
      attachmentsFor?: (
        entry: DraftEntry,
        checkWrite: WriteCheck,
        signal?: AbortSignal,
      ) => AttachmentService | null;
      /**
       * One scope of a draft's history, read through the private storage
       * port from the on-device reactor (never `window.ph.reactorClient`).
       */
      readOperations?: (id: string, scope: string) => Promise<Operation[]>;
    }
  /** The private space is closed: no draft may be opened or written. */
  | { kind: "closed"; reason: string };

/** A draft as the editor may use it. */
export type DraftAccess =
  | {
      kind: "open";
      location: DraftLocation;
      /** Why the draft may not be written now, or null; call right before each write. */
      checkWrite: WriteCheck;
      /** Where the draft's files are kept, or null when files can't be kept. */
      attachments: AttachmentService | null;
      /**
       * The draft's operations of one scope, oldest first, while it is still
       * one of this session's drafts. Reads the device only.
       */
      readHistory: (scope: string) => Promise<Operation[]>;
    }
  | { kind: "closed"; reason: string }
  /** Not one of this account's private drafts (or the space is loading). */
  | { kind: "missing" };

const MISSING: DraftAccess = { kind: "missing" };
const SESSION_ENDED_REASON =
  "Your private workspace session ended. Sign in again to edit drafts.";

let current: DraftIndex | null = null;
let currentOwner: object | null = null;
let generation = 0;
let sessionAbort: AbortController | null = null;
/** Cached per id, so `useSyncExternalStore` sees a stable snapshot. */
let accessCache = new Map<string, DraftAccess>();
const listeners = new Set<() => void>();

function abortSession(reason: string): void {
  const controller = sessionAbort;
  sessionAbort = null;
  if (controller && !controller.signal.aborted) {
    controller.abort(new Error(reason));
  }
}

function notify(): void {
  accessCache = new Map();
  for (const listener of listeners) listener();
}

export function publishDraftIndex(
  next: DraftIndex | null,
  owner?: object,
): void {
  const nextOwner = owner ?? null;
  if (next === current && nextOwner === currentOwner) return;
  abortSession("Private draft access changed.");
  generation += 1;
  current = next;
  currentOwner = next === null ? null : nextOwner;
  sessionAbort = next?.kind === "open" ? new AbortController() : null;
  notify();
}

/**
 * Revokes the published index only if `owner` still owns it, so unmount
 * cleanup from an older account or mount cannot clear a newer publication.
 */
export function revokeDraftIndex(owner: object): void {
  if (currentOwner !== owner) return;
  abortSession(SESSION_ENDED_REASON);
  generation += 1;
  current = null;
  currentOwner = null;
  notify();
}

/** Closes the space at once, before it reloads (a write was just stopped). */
function closeNow(reason: string): void {
  abortSession(reason);
  generation += 1;
  current = { kind: "closed", reason };
  notify();
}

/** Why the draft may not be written now, from the latest published index. */
async function writeProblemOf(
  id: string,
  boundOwner: object | null,
): Promise<string | null> {
  if (boundOwner !== null && currentOwner !== boundOwner) {
    return SESSION_ENDED_REASON;
  }
  const index = current;
  if (index === null) return "Your private workspace is still loading.";
  if (index.kind === "closed") return index.reason;
  const entry = index.drafts.get(id);
  if (!entry) return "This draft is no longer in your private workspace.";
  const ownerAtStart = currentOwner;
  const genAtStart = generation;
  let problem: string | null;
  try {
    problem = await index.writeProblem(id, entry);
  } catch (error) {
    // A check that cannot run refuses the write (fail closed).
    problem =
      error instanceof Error
        ? `Billing could not check this draft before saving: ${error.message}`
        : "Billing could not check this draft before saving.";
  }
  // Session revoked or replaced by another account while the check ran.
  if (boundOwner !== null && currentOwner !== boundOwner) {
    return SESSION_ENDED_REASON;
  }
  if (current === null) return "Your private workspace is closed.";
  if (current.kind === "closed") return current.reason;
  if (generation !== genAtStart || current !== index) {
    if (currentOwner !== ownerAtStart) return SESSION_ENDED_REASON;
    return writeProblemOf(id, boundOwner);
  }
  if (problem !== null) {
    closeNow(problem);
    index.onWriteStopped();
  }
  return problem;
}

/**
 * One scope of a draft's history, only while the draft is still in the
 * published index of the session that opened it: the same ownership check
 * the editor passed to open it.
 */
async function historyOf(
  id: string,
  scope: string,
  boundOwner: object | null,
): Promise<Operation[]> {
  const ended = () => boundOwner !== null && currentOwner !== boundOwner;
  if (ended()) throw new Error(SESSION_ENDED_REASON);
  const index = current;
  if (index === null) {
    throw new Error("Your private workspace is still loading.");
  }
  if (index.kind === "closed") throw new Error(index.reason);
  if (!index.drafts.has(id)) {
    throw new Error("This draft is no longer in your private workspace.");
  }
  if (!index.readOperations) {
    throw new Error("Billing cannot read the history of this draft here.");
  }
  const operations = await index.readOperations(id, scope);
  if (ended()) throw new Error(SESSION_ENDED_REASON);
  return operations;
}

/** The draft's access now; `useDraftAccess` follows it in React. */
export function draftAccessOf(id: string): DraftAccess {
  const cached = accessCache.get(id);
  if (cached) return cached;
  let access: DraftAccess = MISSING;
  if (current?.kind === "closed") {
    access = { kind: "closed", reason: current.reason };
  } else if (current?.kind === "open") {
    const entry = current.drafts.get(id);
    if (entry) {
      const boundOwner = currentOwner;
      const checkWrite = () => writeProblemOf(id, boundOwner);
      access = {
        kind: "open",
        location: entry.location,
        checkWrite,
        attachments:
          current.attachmentsFor?.(entry, checkWrite, sessionAbort?.signal) ??
          null,
        readHistory: (scope) => historyOf(id, scope, boundOwner),
      };
    }
  }
  accessCache.set(id, access);
  return access;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the draft may be opened and written, read from the published index. */
export function useDraftAccess(id: string): DraftAccess {
  return useSyncExternalStore(
    subscribe,
    () => draftAccessOf(id),
    () => MISSING,
  );
}
