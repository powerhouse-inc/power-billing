import { useMemo } from "react";
import {
  DriveCollectionId,
  useConnectionStates,
  useSyncList,
} from "@powerhousedao/reactor-browser";
import { deriveSyncIndicator } from "../lib/syncIndicator.js";
import { hasRefusedChanges } from "../private/refused-changes.js";
import type {
  PersonalConnection,
  SyncIndicator,
} from "../lib/syncIndicator.js";

type Input = Omit<
  Parameters<typeof deriveSyncIndicator>[0],
  "personalConnection"
> & {
  /** Whether the personal drive's host can't be reached since the page opened. */
  personalDriveDown: boolean;
};

/**
 * The top-bar sync state. The personal Switchboard drive's connection comes
 * from `useSyncList` and `useConnectionStates` (docs: Documents and drives >
 * Sync drives between reactors, "Show the connection state").
 */
export function useSyncIndicator(input: Input): SyncIndicator {
  const remotes = useSyncList();
  const states = useConnectionStates();
  const { personalDriveDown, ...rest } = input;
  const { personalDriveId } = rest;
  const remote = useMemo(() => {
    if (!personalDriveId) return undefined;
    const collection = DriveCollectionId.forDrive(personalDriveId);
    return remotes.find(({ meta }) => meta.collectionId.equals(collection));
  }, [remotes, personalDriveId]);
  const remoteName = remote?.meta.name;
  const snapshot = remoteName ? states.get(remoteName) : undefined;
  const state = snapshot?.state ?? "connecting";
  const personalConnection: PersonalConnection | undefined = remote
    ? {
        state:
          state === "connected" && hasRefusedChanges(remote) ? "error" : state,
        requiresAuth: state === "error" && snapshot?.requiresAuth,
      }
    : personalDriveDown
      ? { state: "disconnected" }
      : undefined;
  return deriveSyncIndicator({ ...rest, personalConnection });
}
