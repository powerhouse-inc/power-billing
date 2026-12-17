/** Links: which submission each private draft became, per app drive. */
import { ph } from "document-model";
import { billingPrivateIndexModel } from "../definition.js";
import { InvalidInput, NotInitialized, OlderRevision } from "../errors.js";

export const RecordSubmissionInput = ph.input({
  fields: {
    id: ph.OID({ required: true }),
    organizationDriveId: ph.PHID({ required: true }),
    draftId: ph.PHID({ required: true }),
    submissionId: ph.String({ required: true }),
    submissionKey: ph.String({ required: true }),
    submittedAt: ph.DateTime({ required: true }),
    revision: ph.Int({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

const REQUIRED_TEXT = [
  "id",
  "organizationDriveId",
  "draftId",
  "submissionId",
  "submissionKey",
] as const;

export const billingPrivateIndexLinks = billingPrivateIndexModel.module(
  "links",
  {
    description: "Link private drafts to the submissions made from them.",
    operations: ({ global }) => ({
      recordSubmission: global({
        description:
          "Link a draft to its latest submission to one app drive; a later revision replaces an earlier one.",
        input: RecordSubmissionInput,
        errors: [NotInitialized, InvalidInput, OlderRevision],
        reduce(state, input, { errors }) {
          if (!state.account) {
            throw new errors.NotInitialized(
              "NOT_INITIALIZED: Initialize the index first.",
            );
          }
          const blank = REQUIRED_TEXT.find((key) => input[key].trim() === "");
          if (blank) {
            throw new errors.InvalidInput(
              `INVALID_INPUT [${blank}]: must not be empty.`,
            );
          }
          if (!Number.isSafeInteger(input.revision) || input.revision < 0) {
            throw new errors.InvalidInput(
              "INVALID_INPUT [revision]: must be a whole number of 0 or more.",
            );
          }
          const link = {
            id: input.id,
            organizationDriveId: input.organizationDriveId,
            draftId: input.draftId,
            submissionId: input.submissionId,
            submissionKey: input.submissionKey,
            submittedAt: input.submittedAt,
            revision: input.revision,
            recordedAt: input.at,
          };
          const index = state.links.findIndex(
            (existing) =>
              existing.organizationDriveId === input.organizationDriveId &&
              existing.draftId === input.draftId,
          );
          if (index === -1) {
            state.links.push(link);
            return;
          }
          const existing = state.links[index];
          if (existing.revision > input.revision) {
            throw new errors.OlderRevision(
              `OLDER_REVISION: Revision ${existing.revision} of this draft is already linked.`,
            );
          }
          state.links[index] = { ...link, id: existing.id };
        },
      }),
    }),
  },
);
