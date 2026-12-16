/**
 * The Billing Private Index document model. Each version is a named export,
 * and `BillingPrivateIndex` is the latest one.
 */
import { defineDocumentModelFamily, materialize } from "document-model";
import { billingPrivateIndexUpgradeManifest as declaredUpgradeManifest } from "./upgrades/index.js";
import { billingPrivateIndexV1 } from "./v1/index.js";

const family = materialize(
  defineDocumentModelFamily({
    versions: [billingPrivateIndexV1],
    upgradeManifest: declaredUpgradeManifest,
  }),
);

export const BillingPrivateIndexV1 = family.at(1);

export const BillingPrivateIndex = BillingPrivateIndexV1;

export const billingPrivateIndexUpgradeManifest = family.upgradeManifest;
