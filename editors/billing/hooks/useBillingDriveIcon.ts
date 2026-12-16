import { useEffect, useMemo } from "react";
import {
  DriveCollectionId,
  setDriveMetadata,
  useSyncList,
  useUserPermissions,
} from "@powerhousedao/reactor-browser";
import type { PHDocument } from "document-model";
import { BILLING_DRIVE_ICON } from "../lib/billing-icon.js";

const BILLING_APP_ID = "billing";

/** Drive ids already tried this session; a refusal is never retried. */
const attemptedDriveIds = new Set<string>();

/** Writes a drive's icon; `setDriveMetadata` from reactor-browser in Connect. */
type SetDriveIcon = (driveId: string, icon: string) => Promise<unknown>;

const setIconWithReactorBrowser: SetDriveIcon = (driveId, icon) =>
  setDriveMetadata(driveId, { icon });

/**
 * Gives a drive that opens in the Billing app (and has no icon yet) the
 * Billing icon, once per drive id. A refusal is swallowed and not retried.
 * A drive synced with a remote (an organization's app drive) is skipped: its
 * icon is set where it is served, and a local write a member may not make
 * would leave this device's copy disagreeing with the Switchboard.
 *
 * The write goes through `setDriveMetadata` from
 * `@powerhousedao/reactor-browser`, not a drive action creator from
 * `@powerhousedao/shared`, which a project lists as a dev dependency only
 * (docs: Drive apps > Build the drive app, "Change the drive").
 */
export function ensureBillingDriveIcon(
  document: PHDocument | undefined,
  canEdit: boolean,
  isSynced: boolean,
  setIcon: SetDriveIcon = setIconWithReactorBrowser,
  attempted: Set<string> = attemptedDriveIds,
): void {
  if (!document || !canEdit || isSynced) return;
  if (document.header.meta?.preferredEditor !== BILLING_APP_ID) return;
  const icon = (document.state as { global?: { icon?: string | null } }).global
    ?.icon;
  if (icon) return;
  const driveId = document.header.id;
  if (!driveId || attempted.has(driveId)) return;
  attempted.add(driveId);
  try {
    void setIcon(driveId, BILLING_DRIVE_ICON).catch((error: unknown) => {
      console.debug("Billing drive icon not set", error);
    });
  } catch (error) {
    console.debug("Billing drive icon not set", error);
  }
}

export function useBillingDriveIcon(document: PHDocument | undefined): void {
  const { isAllowedToEditDocuments } = useUserPermissions();
  const remotes = useSyncList();
  const driveId = document?.header.id;
  const isSynced = useMemo(
    () =>
      driveId !== undefined &&
      remotes.some((remote) =>
        remote.meta.collectionId.equals(DriveCollectionId.forDrive(driveId)),
      ),
    [remotes, driveId],
  );
  useEffect(() => {
    ensureBillingDriveIcon(document, isAllowedToEditDocuments, isSynced);
  }, [document, isAllowedToEditDocuments, isSynced]);
}
