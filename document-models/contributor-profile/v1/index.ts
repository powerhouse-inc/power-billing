/**
 * Version 1 of the Contributor Profile model. To add version 2, copy this
 * directory to `v2`, set `version: 2` in its `definition.ts`, and list the
 * new version in `../index.ts` and in `../upgrades/index.ts`.
 */
import { contributorProfileModel } from "./definition.js";
import { contributorProfile } from "./modules/profile.js";

export const contributorProfileV1 = contributorProfileModel.version({
  modules: [contributorProfile],
});
