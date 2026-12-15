/**
 * The Billing Workspace document model. Each version is a named export, and
 * `BillingWorkspace` is the latest one.
 */
import { defineDocumentModelFamily, materialize } from "document-model";
import { billingWorkspaceUpgradeManifest as declaredUpgradeManifest } from "./upgrades/index.js";
import { billingWorkspaceV1 } from "./v1/index.js";

const family = materialize(
  defineDocumentModelFamily({
    versions: [billingWorkspaceV1],
    upgradeManifest: declaredUpgradeManifest,
  }),
);

export const BillingWorkspaceV1 = family.at(1);

export const BillingWorkspace = BillingWorkspaceV1;

export const billingWorkspaceUpgradeManifest = family.upgradeManifest;
