/**
 * Version 1 of the Billing Private Index model. To add version 2, copy this
 * directory to `v2`, set `version: 2` in its `definition.ts`, and list the
 * new version in `../index.ts` and in `../upgrades/index.ts`.
 */
import { billingPrivateIndexModel } from "./definition.js";
import { billingPrivateIndexDocuments } from "./modules/documents.js";
import { billingPrivateIndexLinks } from "./modules/links.js";
import { billingPrivateIndexSettings } from "./modules/settings.js";
import { billingPrivateIndexSetup } from "./modules/setup.js";

export const billingPrivateIndexV1 = billingPrivateIndexModel.version({
  modules: [
    billingPrivateIndexSetup,
    billingPrivateIndexLinks,
    billingPrivateIndexSettings,
    billingPrivateIndexDocuments,
  ],
});
