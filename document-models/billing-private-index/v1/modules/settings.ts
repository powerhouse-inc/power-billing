/**
 * Settings: this device's private space (where new drafts go, and the
 * personal Switchboard drive it syncs).
 */
import { ph } from "document-model";
import { billingPrivateIndexModel, DraftDestination } from "../definition.js";
import { InvalidInput, NoPersonalDrive, NotInitialized } from "../errors.js";

export const ConnectPersonalDriveInput = ph.input({
  fields: {
    driveId: ph.PHID({ required: true }),
    name: ph.String({ required: true }),
    url: ph.URL({ required: true }),
    origin: ph.URL({ required: true }),
    graphqlEndpoint: ph.URL({ required: true }),
    confirmedAt: ph.DateTime({ required: true }),
  },
});

export const DisconnectPersonalDriveInput = ph.input({
  fields: { at: ph.DateTime({ required: true }) },
});

export const SetDraftDestinationInput = ph.input({
  fields: {
    destination: ph.ref(DraftDestination, { required: true }),
    at: ph.DateTime({ required: true }),
  },
});

function assertInitialized(
  state: { account?: string | null },
  errors: { NotInitialized: new (message?: string) => Error },
): void {
  if (!state.account) {
    throw new errors.NotInitialized(
      "NOT_INITIALIZED: Initialize the index first.",
    );
  }
}

/**
 * Why a personal drive's addresses are not one https host, or null. The sync
 * endpoint and the drive URL must both be on `origin`, so the settings can
 * never name one host and sync with another. The inputs are valid URLs: the
 * declared input is checked before the reducer runs.
 */
function personalDriveProblem(input: {
  driveId: string;
  url: string;
  origin: string;
  graphqlEndpoint: string;
}): string | null {
  if (input.driveId.trim() === "") return "[driveId]: must not be empty.";
  const origin = new URL(input.origin);
  if (origin.protocol !== "https:" || origin.origin !== input.origin) {
    return "[origin]: must be an https origin, such as https://host.example.";
  }
  if (new URL(input.graphqlEndpoint).origin !== input.origin) {
    return "[graphqlEndpoint]: must be on the origin.";
  }
  if (new URL(input.url).origin !== input.origin) {
    return "[url]: must be on the origin.";
  }
  return null;
}

export const billingPrivateIndexSettings = billingPrivateIndexModel.module(
  "settings",
  {
    description: "This device's private-space settings.",
    operations: ({ global }) => ({
      connectPersonalDrive: global({
        description:
          "Remember the verified personal Switchboard drive and send new drafts there.",
        input: ConnectPersonalDriveInput,
        errors: [NotInitialized, InvalidInput],
        reduce(state, input, { errors }) {
          assertInitialized(state, errors);
          const problem = personalDriveProblem(input);
          if (problem) {
            throw new errors.InvalidInput(`INVALID_INPUT ${problem}`);
          }
          state.personalDrive = {
            driveId: input.driveId,
            name: input.name,
            url: input.url,
            origin: input.origin,
            graphqlEndpoint: input.graphqlEndpoint,
            confirmedAt: input.confirmedAt,
          };
          state.destination = "PERSONAL";
          state.settingsUpdatedAt = input.confirmedAt;
        },
      }),
      disconnectPersonalDrive: global({
        description:
          "Forget the personal drive on this device; new drafts go to the device.",
        input: DisconnectPersonalDriveInput,
        errors: [NotInitialized],
        reduce(state, input, { errors }) {
          assertInitialized(state, errors);
          state.personalDrive = null;
          state.destination = "DEVICE";
          state.settingsUpdatedAt = input.at;
        },
      }),
      setDraftDestination: global({
        description: "Choose where new drafts go. Existing drafts stay put.",
        input: SetDraftDestinationInput,
        errors: [NotInitialized, NoPersonalDrive],
        reduce(state, input, { errors }) {
          assertInitialized(state, errors);
          if (input.destination === "PERSONAL" && !state.personalDrive) {
            throw new errors.NoPersonalDrive(
              "NO_PERSONAL_DRIVE: Connect a personal Switchboard before sending new drafts there.",
            );
          }
          state.destination = input.destination;
          state.settingsUpdatedAt = input.at;
        },
      }),
    }),
  },
);
