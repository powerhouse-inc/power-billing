/**
 * WARNING: DO NOT EDIT
 * This file is auto-generated and updated by codegen
 */
import type { UpgradeManifest } from "document-model";
import * as modelSource0 from "./billing-private-index/index.js";
import * as modelSource1 from "./billing-workspace/index.js";
import * as modelSource2 from "./contributor-profile/index.js";
import * as modelSource3 from "./invoice/index.js";

export const upgradeManifests: UpgradeManifest<readonly number[]>[] = [
  modelSource0.billingPrivateIndexUpgradeManifest,
  modelSource1.billingWorkspaceUpgradeManifest,
  modelSource2.contributorProfileUpgradeManifest,
  modelSource3.invoiceUpgradeManifest,
];
