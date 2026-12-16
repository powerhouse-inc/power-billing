/**
 * Which documents are the signed-in account's private drafts, where each
 * lives, and whether each may be written right now. `usePrivateWorkspace`
 * publishes it; `DraftEditor` refuses any id not in it, so the guarded editor
 * never opens an organization document, and asks it before every write. The
 * answer reads the draft's parents from the reactor (ADR 0021), so it is a
 * promise.
 */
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
       * has none. Gets the draft's own write check, to run before each call.
       */
      attachmentsFor?: (
        entry: DraftEntry,
        checkWrite: WriteCheck,
      ) => AttachmentService | null;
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
    }
  | { kind: "closed"; reason: string }
  /** Not one of this account's private drafts (or the space is loading). */
  | { kind: "missing" };

const MISSING: DraftAccess = { kind: "missing" };

let current: DraftIndex | null = null;
/** Cached per id, so `useSyncExternalStore` sees a stable snapshot. */
let accessCache = new Map<string, DraftAccess>();
const listeners = new Set<() => void>();

function notify(): void {
  accessCache = new Map();
  for (const listener of listeners) listener();
}

export function publishDraftIndex(next: DraftIndex | null): void {
  if (next === current) return;
  current = next;
  notify();
}

/** Closes the space at once, before it reloads (a write was just stopped). */
function closeNow(reason: string): void {
  current = { kind: "closed", reason };
  notify();
}

/** Why the draft may not be written now, from the latest published index. */
async function writeProblemOf(id: string): Promise<string | null> {
  const index = current;
  if (index === null) return "Your private workspace is still loading.";
  if (index.kind === "closed") return index.reason;
  const entry = index.drafts.get(id);
  if (!entry) return "This draft is no longer in your private workspace.";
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
  // The space closed or reloaded while the check ran: ask the new one.
  if (current !== index) return writeProblemOf(id);
  if (problem !== null) {
    closeNow(problem);
    index.onWriteStopped();
  }
  return problem;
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
      const checkWrite = () => writeProblemOf(id);
      access = {
        kind: "open",
        location: entry.location,
        checkWrite,
        attachments: current.attachmentsFor?.(entry, checkWrite) ?? null,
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
