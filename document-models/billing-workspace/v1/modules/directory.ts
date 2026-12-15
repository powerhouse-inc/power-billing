/**
 * Directory: the organization's members, roles, activation and policies.
 * Each SAVE_DIRECTORY and SET_POLICIES input is a full snapshot with its actor
 * and time, so the administrators' change history (A11) is the diff of
 * consecutive applied operations.
 */
import { ph } from "document-model";
import { billingWorkspaceModel, Role } from "../definition.js";
import { fail } from "../errors.js";
import {
  activationGap,
  assertLive,
  errorsOf,
  hasRole,
  memberOf,
  ROLES,
  validName,
  ZERO_ADDRESS,
  type Member,
} from "./rules.js";

export const SaveDirectoryInput = ph.input({
  fields: {
    /** The revision the actor read; refused when it moved. */
    expectedRevision: ph.Int({ required: true }),
    name: ph.String({ required: true }),
    members: ph.list(
      ph.ref(
        ph.input("DirectoryMemberInput", {
          fields: {
            address: ph.EthereumAddress({ required: true }),
            name: ph.String({ required: true }),
            roles: ph.list(ph.ref(Role, { required: true }), {
              required: true,
            }),
          },
        }),
        { required: true },
      ),
      { required: true },
    ),
    active: ph.Boolean({ required: true }),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const SetPoliciesInput = ph.input({
  fields: {
    /** The revision the actor read; refused when it moved. */
    expectedRevision: ph.Int({ required: true }),
    separateApproverAndPayer: ph.Boolean({ required: true }),
    adminRoleChangesNeedAnotherAdmin: ph.Boolean({ required: true }),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const MEMBERS_MAX = 500;

const sameRoles = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((role) => b.includes(role));

export const billingWorkspaceDirectory = billingWorkspaceModel.module(
  "directory",
  {
    description: "Members, roles, activation and the two policies.",
    operations: ({ global }) => ({
      saveDirectory: global({
        description:
          "Replace the directory: add, remove, rename, assign roles, activate.",
        input: SaveDirectoryInput,
        errors: errorsOf(
          "InvalidState",
          "Forbidden",
          "StaleRevision",
          "InvalidInput",
          "LastAdmin",
          "SelfAdminChange",
          "SetupIncomplete",
        ),
        reduce(state, input, { errors }) {
          const organization = assertLive(
            state.organization,
            errors.InvalidState,
          );
          const before = memberOf(state.members, input.actor);
          if (!before?.roles.includes("admin")) {
            return fail(
              errors.Forbidden,
              "Only an administrator can change access.",
            );
          }
          if (input.expectedRevision !== state.revision) {
            fail(
              errors.StaleRevision,
              "Access changed since you loaded it. Reload and try again.",
            );
          }
          const name = validName(input.name);
          if (name === null) {
            fail(
              errors.InvalidInput,
              "Name the organization.",
              "directory.name",
            );
          }
          if (input.members.length > MEMBERS_MAX) {
            fail(
              errors.InvalidInput,
              `Up to ${MEMBERS_MAX} members.`,
              "directory.members",
            );
          }
          const members: Member[] = [];
          for (const [index, entry] of input.members.entries()) {
            const field = `directory.members.${index}`;
            const address = entry.address.toLowerCase();
            if (address === ZERO_ADDRESS) {
              fail(
                errors.InvalidInput,
                "Use a 0x wallet address.",
                `${field}.address`,
              );
            }
            if (memberOf(members, address)) {
              fail(
                errors.InvalidInput,
                "This wallet is listed twice.",
                `${field}.address`,
              );
            }
            const memberName = validName(entry.name);
            if (memberName === null) {
              fail(
                errors.InvalidInput,
                "Name the member (1 to 70 characters).",
                `${field}.name`,
              );
            }
            if (
              entry.roles.length === 0 ||
              new Set(entry.roles).size !== entry.roles.length
            ) {
              fail(
                errors.InvalidInput,
                "Assign at least one role, each once.",
                `${field}.roles`,
              );
            }
            members.push({
              address,
              name: memberName,
              roles: ROLES.filter((role) => entry.roles.includes(role)),
            });
          }
          if (!members.some((member) => member.roles.includes("admin"))) {
            fail(errors.LastAdmin, "Keep at least one administrator.");
          }
          const after = memberOf(members, input.actor);
          if (!after?.roles.includes("admin")) {
            fail(
              errors.SelfAdminChange,
              "Another administrator must change your administrator access.",
            );
          }
          if (
            state.policies.adminRoleChangesNeedAnotherAdmin &&
            !sameRoles(before.roles, after.roles)
          ) {
            fail(
              errors.SelfAdminChange,
              "Only another administrator can change your roles.",
            );
          }
          if (organization.active && !input.active) {
            fail(
              errors.InvalidInput,
              "An active workspace cannot be deactivated.",
              "directory.active",
            );
          }
          if (!organization.active && input.active) {
            const gap = activationGap(members);
            if (gap !== null) fail(errors.SetupIncomplete, gap);
          }
          organization.name = name;
          organization.active = input.active;
          state.members = members;
          state.revision += 1;
        },
      }),

      setPolicies: global({
        description:
          "Set both organization policies (ADR 0002, 0003). Administrators only.",
        input: SetPoliciesInput,
        errors: errorsOf("InvalidState", "Forbidden", "StaleRevision"),
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          if (!hasRole(state.members, input.actor, "admin")) {
            fail(
              errors.Forbidden,
              "Only an administrator can change the policies.",
            );
          }
          if (input.expectedRevision !== state.revision) {
            fail(
              errors.StaleRevision,
              "Access changed since you loaded it. Reload and try again.",
            );
          }
          state.policies = {
            separateApproverAndPayer: input.separateApproverAndPayer,
            adminRoleChangesNeedAnotherAdmin:
              input.adminRoleChangesNeedAnotherAdmin,
            updatedAt: input.at,
            updatedBy: input.actor.toLowerCase(),
          };
          state.revision += 1;
        },
      }),
    }),
  },
);
