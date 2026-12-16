/**
 * WARNING: DO NOT EDIT
 * This file is auto-generated and updated by codegen
 */
import type { UpgradeManifest } from "document-model";
import * as codeFirstSource0 from "./billing-private-index/index.js";
import * as codeFirstSource1 from "./billing-workspace/index.js";
import * as codeFirstSource2 from "./contributor-profile/index.js";
import * as codeFirstSource3 from "./invoice/index.js";

export const upgradeManifests: UpgradeManifest<readonly number[]>[] = [
  codeFirstSource0.billingPrivateIndexUpgradeManifest,
  codeFirstSource1.billingWorkspaceUpgradeManifest,
  codeFirstSource2.contributorProfileUpgradeManifest,
  codeFirstSource3.invoiceUpgradeManifest,
];
