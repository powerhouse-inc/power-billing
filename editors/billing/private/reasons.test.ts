import { describe, expect, it } from "vitest";
import { isPlain } from "../lib/plain-error.js";
import {
  documentInDriveReason,
  hiddenParentReason,
  syncingLooseDocumentReason,
} from "./isolation.js";
import {
  DEVICE_DRIVE_SYNCING_REASON,
  DEVICE_INDEX_MISSING_REASON,
  deviceDriveSyncProblem,
  LEGACY_DRIVE_NOT_MIGRATED_REASON,
  NO_BROWSER_STORAGE_REASON,
  NO_LOCAL_REACTOR_REASON,
  retiredDriveSyncingWithOrganizationReason,
} from "./registry.js";
import {
  MIGRATION_FAILED_REASON,
  OWNERSHIP_CONFLICT_REASON,
} from "./workspace.js";

const HOST = "https://switchboard.workspace.example";

/**
 * Why Billing stopped has to reach the person. `plainError` replaces every
 * sentence that isn't plain with "Please try again."
 */
describe("why the private space is closed", () => {
  const reasons = {
    inAnotherDrive: documentInDriveReason("Your private draft"),
    hiddenLink: hiddenParentReason("Your private profile"),
    connected: syncingLooseDocumentReason("Your private profile"),
    organizationHost: deviceDriveSyncProblem({
      driveIds: ["drive"],
      remotes: [
        { driveId: "drive", url: `${HOST}/graphql/r` },
      ] as unknown as Parameters<typeof deviceDriveSyncProblem>[0]["remotes"],
      organizationOrigins: [HOST],
    })?.reason,
    unknownHost: deviceDriveSyncProblem({
      driveIds: ["drive"],
      remotes: [{ driveId: "drive", url: null }] as unknown as Parameters<
        typeof deviceDriveSyncProblem
      >[0]["remotes"],
      organizationOrigins: [HOST],
    })?.reason,
    retiredDrive: retiredDriveSyncingWithOrganizationReason([HOST]),
    DEVICE_DRIVE_SYNCING_REASON,
    DEVICE_INDEX_MISSING_REASON,
    LEGACY_DRIVE_NOT_MIGRATED_REASON,
    NO_BROWSER_STORAGE_REASON,
    NO_LOCAL_REACTOR_REASON,
    MIGRATION_FAILED_REASON,
    OWNERSHIP_CONFLICT_REASON,
  };
  it.each(Object.entries(reasons))("%s is shown as it is", (_, reason) => {
    expect(isPlain(reason ?? "")).toBe(true);
  });
});
