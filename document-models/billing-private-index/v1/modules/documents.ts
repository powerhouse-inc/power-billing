/**
 * Documents: which loose documents on this device belong to the private space
 * (ADR 0021). Billing lists and opens only the ids recorded here.
 */
import { ph } from "document-model";
import { billingPrivateIndexModel } from "../definition.js";
import { errorsOf } from "../errors.js";

export const RecordDraftInput = ph.input({
  fields: {
    draftId: ph.PHID({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const ForgetDraftInput = ph.input({
  fields: {
    draftId: ph.PHID({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const RecordProfileInput = ph.input({
  fields: {
    profileId: ph.PHID({ required: true }),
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

export const billingPrivateIndexDocuments = billingPrivateIndexModel.module(
  "documents",
  {
    description:
      "Record the private drafts and profiles of this device's private space, and forget a deleted draft.",
    operations: ({ global }) => ({
      recordDraft: global({
        description:
          "Add a device-only draft to the private space. Recording an id twice changes nothing.",
        input: RecordDraftInput,
        errors: errorsOf("NotInitialized", "InvalidInput"),
        reduce(state, input, { errors }) {
          assertInitialized(state, errors);
          if (input.draftId.trim() === "") {
            throw new errors.InvalidInput(
              "INVALID_INPUT [draftId]: must not be empty.",
            );
          }
          // An index made before ADR 0021 has no list yet.
          const known = state.draftIds ?? [];
          if (known.includes(input.draftId)) return;
          state.draftIds = [...known, input.draftId];
        },
      }),
      forgetDraft: global({
        description:
          "Take a deleted draft out of the private space: its id and its links to submissions. Forgetting an id that is not there changes nothing. The organization's submissions are not touched.",
        input: ForgetDraftInput,
        errors: errorsOf("NotInitialized", "InvalidInput"),
        reduce(state, input, { errors }) {
          assertInitialized(state, errors);
          if (input.draftId.trim() === "") {
            throw new errors.InvalidInput(
              "INVALID_INPUT [draftId]: must not be empty.",
            );
          }
          // An index made before ADR 0021 has no list yet; leave it so.
          if (state.draftIds?.includes(input.draftId)) {
            state.draftIds = state.draftIds.filter(
              (id) => id !== input.draftId,
            );
          }
          if (state.links.some((link) => link.draftId === input.draftId)) {
            state.links = state.links.filter(
              (link) => link.draftId !== input.draftId,
            );
          }
        },
      }),
      recordProfile: global({
        description:
          "Add a private profile document to the private space. Recording an id twice changes nothing.",
        input: RecordProfileInput,
        errors: errorsOf("NotInitialized", "InvalidInput"),
        reduce(state, input, { errors }) {
          assertInitialized(state, errors);
          if (input.profileId.trim() === "") {
            throw new errors.InvalidInput(
              "INVALID_INPUT [profileId]: must not be empty.",
            );
          }
          const known = state.profileIds ?? [];
          if (known.includes(input.profileId)) return;
          state.profileIds = [...known, input.profileId];
        },
      }),
    }),
  },
);
