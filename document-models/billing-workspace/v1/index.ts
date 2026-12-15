/**
 * Version 1 of the Billing Workspace model. To add version 2, copy this
 * directory to `v2`, set `version: 2` in its `definition.ts`, and list the
 * new version in `../index.ts` and in `../upgrades/index.ts`.
 */
import { billingWorkspaceModel } from "./definition.js";
import { billingWorkspaceDirectory } from "./modules/directory.js";
import { billingWorkspaceRegistry } from "./modules/registry.js";
import { billingWorkspaceSetup } from "./modules/setup.js";
import { billingWorkspaceTransitions } from "./modules/transitions.js";

export const billingWorkspaceV1 = billingWorkspaceModel.version({
  modules: [
    billingWorkspaceSetup,
    billingWorkspaceDirectory,
    billingWorkspaceRegistry,
    billingWorkspaceTransitions,
  ],
});
