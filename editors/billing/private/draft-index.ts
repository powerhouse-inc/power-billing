/**
 * Which documents are the signed-in account's private drafts, and where each
 * lives. `usePrivateWorkspace` publishes it; `DraftEditor` refuses any id not
 * in it, so the guarded editor never opens an organization document.
 */
import { useSyncExternalStore } from "react";
import type { DraftLocation } from "./workspace.js";

type DraftIndex = ReadonlyMap<string, DraftLocation>;

const EMPTY: DraftIndex = new Map();
let current: DraftIndex = EMPTY;
const listeners = new Set<() => void>();

export function publishDraftIndex(next: DraftIndex | null): void {
  const value = next ?? EMPTY;
  if (value === current) return;
  current = value;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The draft's location, or null when it is not one of this account's private drafts. */
export function useDraftLocation(id: string): DraftLocation | null {
  return useSyncExternalStore(
    subscribe,
    () => current.get(id) ?? null,
    () => null,
  );
}
