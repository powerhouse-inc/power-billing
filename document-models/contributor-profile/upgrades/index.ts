/**
 * Every version the Contributor Profile model publishes, and the upgrade
 * into each version after the first.
 */
import { latestVersionOf, type UpgradeManifest } from "document-model";

const supportedVersions = [1] as const;

export const contributorProfileUpgradeManifest: UpgradeManifest<
  typeof supportedVersions
> = {
  documentType: "billing/contributor-profile",
  latestVersion: latestVersionOf(supportedVersions),
  supportedVersions,
  upgrades: {},
};
