import { useEffect, useMemo } from "react";
import {
  DriveCollectionId,
  useDispatch,
  useSyncList,
  useUserPermissions,
} from "@powerhousedao/reactor-browser";
import { setDriveIcon } from "@powerhousedao/shared/document-drive";
import type { PHDocument } from "document-model";
import { BILLING_DRIVE_ICON } from "../lib/billing-icon.js";

const BILLING_APP_ID = "billing";

/** Drive ids already tried this session; a refusal is never retried. */
const attemptedDriveIds = new Set<string>();

type DispatchLike = (
  action: ReturnType<typeof setDriveIcon>,
  onErrors?: (errors: Error[]) => void,
) => void;

/**
 * Gives a drive that opens in the Billing app (and has no icon yet) the
 * Billing icon, once per drive id. A refusal is swallowed and not retried.
 * A drive synced with a remote (an organization's app drive) is skipped: its
 * icon is set where it is served, and a local write a member may not make
 * would leave this device's copy disagreeing with the Switchboard.
 */
export function ensureBillingDriveIcon(
  document: PHDocument | undefined,
  dispatch: DispatchLike,
  canEdit: boolean,
  isSynced: boolean,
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
    dispatch(setDriveIcon({ icon: BILLING_DRIVE_ICON }), (errors) => {
      console.debug("Billing drive icon not set", errors);
    });
  } catch (error) {
    console.debug("Billing drive icon not set", error);
  }
}

export function useBillingDriveIcon(document: PHDocument | undefined): void {
  const [, dispatch] = useDispatch(document);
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
    ensureBillingDriveIcon(
      document,
      dispatch,
      isAllowedToEditDocuments,
      isSynced,
    );
  }, [document, dispatch, isAllowedToEditDocuments, isSynced]);
}
