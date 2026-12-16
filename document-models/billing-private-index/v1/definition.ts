/**
 * Version 1 of the Billing Private Index: one contributor's index of their
 * private drafts on one device, kept in that device's device-only drafts drive
 * and never in an app drive, a ledger drive or a drive that syncs.
 *
 * It holds this device's private-space settings (where new drafts go, the
 * personal Switchboard drive it syncs) and the links from private drafts to
 * the submissions made from them. It never holds invoice content, tokens or
 * private notes.
 */
import { defineDocumentModel, ph } from "document-model";

/** Where new private drafts go. */
export const DraftDestination = ph.enum("DraftDestination", {
  values: ["DEVICE", "PERSONAL"],
});

/** The personal Switchboard drive this device syncs, as verified on connect. */
export const PersonalDrive = ph.object("PersonalDrive", {
  fields: {
    driveId: ph.PHID({ required: true }),
    name: ph.String({ required: true }),
    url: ph.URL({ required: true }),
    origin: ph.URL({ required: true }),
    graphqlEndpoint: ph.URL({ required: true }),
    confirmedAt: ph.DateTime({ required: true }),
  },
});

/** One private draft's latest submission to one app drive. */
export const SubmissionLink = ph.object("SubmissionLink", {
  fields: {
    id: ph.OID({ required: true }),
    /** The app drive the submission went to. */
    organizationDriveId: ph.PHID({ required: true }),
    draftId: ph.PHID({ required: true }),
    submissionId: ph.String({ required: true }),
    submissionKey: ph.String({ required: true }),
    submittedAt: ph.DateTime({ required: true }),
    revision: ph.Int({ required: true }),
    recordedAt: ph.DateTime({ required: true }),
  },
});

export const billingPrivateIndexModel = defineDocumentModel({
  id: "billing/private-index",
  name: "Billing Private Index",
  description:
    "One device's private-space settings and its links from private drafts to their submissions. Lives only in that device's device-only drafts drive.",
  extension: ".bpi",
  version: 1,
  author: {
    name: "billing",
    website: null,
  },
  scopes: {
    global: {
      schema: ph.object("BillingPrivateIndexState", {
        fields: {
          /** `eip155:<chain>:<address>`, set once by `initializeIndex`. */
          account: ph.String(),
          initializedAt: ph.DateTime(),
          /** Where new drafts go. */
          destination: ph.ref(DraftDestination, { required: true }),
          /** The personal drive this device syncs. */
          personalDrive: ph.ref(PersonalDrive),
          settingsUpdatedAt: ph.DateTime(),
          links: ph.list(ph.ref(SubmissionLink, { required: true }), {
            required: true,
          }),
        },
      }),
      initialValue: {
        account: null,
        initializedAt: null,
        destination: "DEVICE",
        personalDrive: null,
        settingsUpdatedAt: null,
        links: [],
      },
    },
  },
});
