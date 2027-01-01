import { useMemo } from "react";
import {
  DriveCollectionId,
  useConnectionStates,
  useSyncList,
} from "@powerhousedao/reactor-browser";
import { deriveSyncIndicator } from "../lib/syncIndicator.js";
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
  const remoteName = useMemo(() => {
    if (!personalDriveId) return undefined;
    const collection = DriveCollectionId.forDrive(personalDriveId);
    return remotes.find((remote) => remote.meta.collectionId.equals(collection))
      ?.meta.name;
  }, [remotes, personalDriveId]);
  const snapshot = remoteName ? states.get(remoteName) : undefined;
  const personalConnection: PersonalConnection | undefined = remoteName
    ? {
        state: snapshot?.state ?? "connecting",
        requiresAuth: snapshot?.state === "error" && snapshot.requiresAuth,
      }
    : personalDriveDown
      ? { state: "disconnected" }
      : undefined;
  return deriveSyncIndicator({ ...rest, personalConnection });
}
