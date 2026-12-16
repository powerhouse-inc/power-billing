/**
 * Setup: bootstrap the organization once, retire the loser of a duplicate
 * bootstrap race (design 07 D2), and re-anchor the workspace to the current
 * billing key (ADR 0019).
 */
import { ph } from "document-model";
import { billingWorkspaceModel } from "../definition.js";
import { fail } from "../errors.js";
import {
  assertLive,
  errorsOf,
  REASON_MAX,
  validName,
  ZERO_ADDRESS,
} from "./rules.js";

export const BootstrapInput = ph.input({
  fields: {
    appDriveId: ph.PHID({ required: true }),
    ledgerDriveId: ph.PHID({ required: true }),
    name: ph.String({ required: true }),
    admin: ph.ref(
      ph.input("BootstrapAdminInput", {
        fields: {
          address: ph.EthereumAddress({ required: true }),
          name: ph.String({ required: true }),
        },
      }),
      { required: true },
    ),
    /** The listed host operator who ran bootstrap (billing-api checks that). */
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const RetireWorkspaceInput = ph.input({
  fields: {
    reason: ph.String({ required: true }),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

/**
 * ADR 0019. billing-api signs it with the current billing key, so the
 * BillingIndex trusts the workspace once an earlier key is dropped. It names
 * the workspace's own app drive and ledger, which the index records.
 */
export const ReanchorWorkspaceInput = ph.input({
  fields: {
    appDriveId: ph.PHID({ required: true }),
    ledgerDriveId: ph.PHID({ required: true }),
    /** The listed host operator who ran it (billing-api checks that). */
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const billingWorkspaceSetup = billingWorkspaceModel.module("setup", {
  description:
    "Bootstrap the organization once; retire a duplicate; re-anchor to the current billing key.",
  operations: ({ global }) => ({
    bootstrap: global({
      description:
        "Create the organization with its first administrator, inactive.",
      input: BootstrapInput,
      errors: errorsOf("AlreadyConfigured", "InvalidInput"),
      reduce(state, input, { errors }) {
        if (state.organization) {
          fail(
            errors.AlreadyConfigured,
            "Billing is already set up for this drive.",
          );
        }
        const name = validName(input.name);
        if (name === null) {
          fail(errors.InvalidInput, "Name the organization.", "name");
        }
        const adminName = validName(input.admin.name);
        if (adminName === null) {
          fail(errors.InvalidInput, "Name the administrator.", "admin.name");
        }
        const address = input.admin.address.toLowerCase();
        if (address === ZERO_ADDRESS) {
          fail(
            errors.InvalidInput,
            "admin.address must be a 0x wallet address.",
            "admin.address",
          );
        }
        state.organization = {
          name,
          appDriveId: input.appDriveId,
          ledgerDriveId: input.ledgerDriveId,
          active: false,
          bootstrappedAt: input.at,
          bootstrappedBy: input.actor.toLowerCase(),
          retired: false,
          retiredAt: null,
          retiredReason: null,
        };
        state.revision = 1;
        state.members = [{ address, name: adminName, roles: ["admin"] }];
      },
    }),

    retireWorkspace: global({
      description:
        "Retire the later of two workspaces bootstrapped for one app drive; it refuses every later operation.",
      input: RetireWorkspaceInput,
      errors: errorsOf("InvalidState", "InvalidInput"),
      reduce(state, input, { errors }) {
        const organization = assertLive(
          state.organization,
          errors.InvalidState,
        );
        if (input.reason.length > REASON_MAX) {
          fail(
            errors.InvalidInput,
            `Keep the reason to ${REASON_MAX} characters.`,
            "reason",
          );
        }
        organization.retired = true;
        organization.retiredAt = input.at;
        organization.retiredReason = input.reason;
      },
    }),

    reanchorWorkspace: global({
      description:
        "Anchor a live workspace to the current billing key; its state does not change.",
      input: ReanchorWorkspaceInput,
      errors: errorsOf("InvalidState", "InvalidInput"),
      reduce(state, input, { errors }) {
        const organization = assertLive(
          state.organization,
          errors.InvalidState,
        );
        if (input.appDriveId !== organization.appDriveId) {
          fail(
            errors.InvalidInput,
            "This workspace belongs to another app drive.",
            "appDriveId",
          );
        }
        if (input.ledgerDriveId !== organization.ledgerDriveId) {
          fail(
            errors.InvalidInput,
            "This workspace belongs to another ledger.",
            "ledgerDriveId",
          );
        }
      },
    }),
  }),
});
