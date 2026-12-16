/**
 * The Contributor Profile document model. Each version is a named export,
 * and `ContributorProfile` is the latest one.
 */
import { defineDocumentModelFamily, materialize } from "document-model";
import { contributorProfileUpgradeManifest as declaredUpgradeManifest } from "./upgrades/index.js";
import { contributorProfileV1 } from "./v1/index.js";

const family = materialize(
  defineDocumentModelFamily({
    versions: [contributorProfileV1],
    upgradeManifest: declaredUpgradeManifest,
  }),
);

export const ContributorProfileV1 = family.at(1);

export const ContributorProfile = ContributorProfileV1;

export const contributorProfileUpgradeManifest = family.upgradeManifest;
