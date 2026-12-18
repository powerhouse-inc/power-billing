/**
 * Directory: the organization's members, roles, activation and policies.
 * Each SAVE_DIRECTORY and SET_POLICIES input is a full snapshot with its actor
 * and time, so the administrators' change history (A11) is the diff of
 * consecutive applied operations. Turning a policy off is a request that
 * another administrator confirms (ADR 0013): REQUEST_POLICY_OFF,
 * CONFIRM_POLICY_OFF and CANCEL_POLICY_OFF, each with its actor and time.
 */
import { ph } from "document-model";
import { validateOrganizationBillingDetails } from "../../../../billing/organizationBillingDetails.js";
import { billingWorkspaceModel, Role } from "../definition.js";
import {
  fail,
  Forbidden,
  InvalidInput,
  InvalidState,
  LastAdmin,
  NotFound,
  SecondAdminRequired,
  SelfAdminChange,
  SetupIncomplete,
  StaleRevision,
} from "../errors.js";
import {
  activationGap,
  assertLive,
  hasRole,
  memberOf,
  POLICY_NAMES,
  policyOn,
  ROLES,
  sameAddress,
  validName,
  ZERO_ADDRESS,
  type Member,
  type PolicyName,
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
    /** ADR 0026; absent leaves it as it is (operations made before it). */
    ownInvoiceNeedsAnotherReviewer: ph.Boolean(),
    /** ADR 0027; absent leaves it as it is (operations made before it). */
    ownInvoiceNeedsAnotherPayer: ph.Boolean(),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const RequestPolicyOffInput = ph.input({
  fields: {
    /** The request's id, created by the caller. */
    id: ph.OID({ required: true }),
    /** True for each policy to turn off; at least one. */
    separateApproverAndPayer: ph.Boolean({ required: true }),
    adminRoleChangesNeedAnotherAdmin: ph.Boolean({ required: true }),
    /** ADR 0026; absent is false (operations made before it). */
    ownInvoiceNeedsAnotherReviewer: ph.Boolean(),
    /** ADR 0027; absent is false (operations made before it). */
    ownInvoiceNeedsAnotherPayer: ph.Boolean(),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const ConfirmPolicyOffInput = ph.input({
  fields: {
    /** The open request's id. */
    id: ph.OID({ required: true }),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const CancelPolicyOffInput = ph.input({
  fields: {
    /** The open request's id. */
    id: ph.OID({ required: true }),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const SetBillingDetailsInput = ph.input({
  fields: {
    /** The revision the actor read; refused when it moved. */
    expectedRevision: ph.Int({ required: true }),
    legalName: ph.String({ required: true }),
    taxId: ph.String(),
    corpRegId: ph.String(),
    address: ph.ref(
      ph.input("OrganizationBillingAddressInput", {
        fields: {
          streetAddress: ph.String(),
          extendedAddress: ph.String(),
          city: ph.String(),
          stateProvince: ph.String(),
          postalCode: ph.String(),
          country: ph.String(),
        },
      }),
    ),
    email: ph.String(),
    tel: ph.String(),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const MEMBERS_MAX = 500;

/** ADR 0013: the refusal of a policy turned off by one administrator. */
export const SECOND_ADMIN_MESSAGE =
  "Turning a policy off needs another administrator to confirm.";

const REQUEST_GONE =
  "This request to turn a policy off is no longer open. Reload to see the current one.";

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
        errors: [
          InvalidState,
          Forbidden,
          StaleRevision,
          InvalidInput,
          LastAdmin,
          SelfAdminChange,
          SetupIncomplete,
        ],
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
          "Set the organization policies (ADR 0002, 0003, 0026, 0027). Administrators only.",
        input: SetPoliciesInput,
        errors: [InvalidState, Forbidden, StaleRevision, SecondAdminRequired],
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
          // ADR 0013: turning on applies at once; turning off is a request.
          // A policy the input leaves out (ADR 0026, operations made
          // before it) stays as it is.
          const next = (policy: PolicyName) =>
            input[policy] ?? policyOn(state.policies, policy);
          if (
            POLICY_NAMES.some(
              (policy) => policyOn(state.policies, policy) && !next(policy),
            )
          ) {
            fail(errors.SecondAdminRequired, SECOND_ADMIN_MESSAGE);
          }
          state.policies = {
            separateApproverAndPayer: input.separateApproverAndPayer,
            adminRoleChangesNeedAnotherAdmin:
              input.adminRoleChangesNeedAnotherAdmin,
            // Each stays unset (on) until an input sets it.
            ownInvoiceNeedsAnotherReviewer:
              input.ownInvoiceNeedsAnotherReviewer ??
              state.policies.ownInvoiceNeedsAnotherReviewer ??
              null,
            ownInvoiceNeedsAnotherPayer:
              input.ownInvoiceNeedsAnotherPayer ??
              state.policies.ownInvoiceNeedsAnotherPayer ??
              null,
            updatedAt: input.at,
            updatedBy: input.actor.toLowerCase(),
          };
          state.revision += 1;
        },
      }),

      requestPolicyOff: global({
        description:
          "Ask to turn one or more policies off; another administrator confirms (ADR 0013).",
        input: RequestPolicyOffInput,
        errors: [InvalidState, Forbidden, InvalidInput, SecondAdminRequired],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          if (!hasRole(state.members, input.actor, "admin")) {
            fail(
              errors.Forbidden,
              "Only an administrator can ask to turn a policy off.",
            );
          }
          if (state.policyRequest) {
            fail(
              errors.InvalidState,
              "A request to turn a policy off is already waiting. Confirm or cancel it first.",
            );
          }
          const named = POLICY_NAMES.filter((policy) => input[policy]);
          if (named.length === 0) {
            fail(
              errors.InvalidInput,
              "Choose a policy to turn off.",
              "turnOff",
            );
          }
          for (const policy of named) {
            if (!policyOn(state.policies, policy)) {
              fail(
                errors.InvalidInput,
                "This policy is already off.",
                `turnOff.${policy}`,
              );
            }
          }
          const otherAdmin = state.members.some(
            (member) =>
              member.roles.includes("admin") &&
              !sameAddress(member.address, input.actor),
          );
          if (!otherAdmin) {
            fail(
              errors.SecondAdminRequired,
              `${SECOND_ADMIN_MESSAGE} Add another administrator first.`,
            );
          }
          state.policyRequest = {
            id: input.id,
            turnOff: {
              separateApproverAndPayer: input.separateApproverAndPayer,
              adminRoleChangesNeedAnotherAdmin:
                input.adminRoleChangesNeedAnotherAdmin,
              ownInvoiceNeedsAnotherReviewer:
                input.ownInvoiceNeedsAnotherReviewer ?? false,
              ownInvoiceNeedsAnotherPayer:
                input.ownInvoiceNeedsAnotherPayer ?? false,
            },
            requestedBy: input.actor.toLowerCase(),
            requestedAt: input.at,
          };
        },
      }),

      confirmPolicyOff: global({
        description:
          "Another administrator confirms the open request: its policies turn off (ADR 0013).",
        input: ConfirmPolicyOffInput,
        errors: [InvalidState, Forbidden, NotFound, SecondAdminRequired],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          if (!hasRole(state.members, input.actor, "admin")) {
            fail(
              errors.Forbidden,
              "Only an administrator can confirm turning a policy off.",
            );
          }
          const request = state.policyRequest;
          if (!request || request.id !== input.id) {
            return fail(errors.NotFound, REQUEST_GONE);
          }
          if (sameAddress(request.requestedBy, input.actor)) {
            fail(
              errors.SecondAdminRequired,
              "You asked to turn this off, so another administrator has to confirm it.",
            );
          }
          // Only the named policies; the other stays as it is now.
          for (const policy of POLICY_NAMES) {
            if (request.turnOff[policy]) state.policies[policy] = false;
          }
          state.policies.updatedAt = input.at;
          state.policies.updatedBy = input.actor.toLowerCase();
          state.policyRequest = null;
          state.revision += 1;
        },
      }),

      cancelPolicyOff: global({
        description:
          "Withdraw or decline the open request to turn policies off (ADR 0013).",
        input: CancelPolicyOffInput,
        errors: [InvalidState, Forbidden, NotFound],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          if (!hasRole(state.members, input.actor, "admin")) {
            fail(
              errors.Forbidden,
              "Only an administrator can cancel a request to turn a policy off.",
            );
          }
          if (state.policyRequest?.id !== input.id) {
            fail(errors.NotFound, REQUEST_GONE);
          }
          state.policyRequest = null;
        },
      }),

      setBillingDetails: global({
        description:
          "Set the organization's shared billing details (ADR 0022). Administrators only.",
        input: SetBillingDetailsInput,
        errors: [InvalidState, Forbidden, StaleRevision, InvalidInput],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          if (!hasRole(state.members, input.actor, "admin")) {
            fail(
              errors.Forbidden,
              "Only an administrator can change the organization's billing details.",
            );
          }
          if (input.expectedRevision !== state.revision) {
            fail(
              errors.StaleRevision,
              "Settings or access changed since you loaded them. Reload and try again.",
            );
          }
          const checked = validateOrganizationBillingDetails({
            legalName: input.legalName,
            taxId: input.taxId ?? null,
            corpRegId: input.corpRegId ?? null,
            address: input.address ?? null,
            email: input.email ?? null,
            tel: input.tel ?? null,
          });
          if (!checked.ok) {
            fail(
              errors.InvalidInput,
              checked.issue.message,
              `billingDetails.${checked.issue.field}`,
            );
          }
          state.billingDetails = {
            ...checked.value,
            updatedAt: input.at,
            updatedBy: input.actor.toLowerCase(),
          };
          state.revision += 1;
        },
      }),
    }),
  },
);
