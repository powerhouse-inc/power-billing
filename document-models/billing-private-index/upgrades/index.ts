/**
 * Every version the Billing Private Index model publishes, and the upgrade
 * into each version after the first.
 */
import { latestVersionOf, type UpgradeManifest } from "document-model";

const supportedVersions = [1] as const;

export const billingPrivateIndexUpgradeManifest: UpgradeManifest<
  typeof supportedVersions
> = {
  documentType: "billing/private-index",
  latestVersion: latestVersionOf(supportedVersions),
  supportedVersions,
  upgrades: {},
};
