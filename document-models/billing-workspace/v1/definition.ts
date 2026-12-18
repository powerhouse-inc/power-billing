/**
 * Version 1 of the Billing Workspace document model: one organization's
 * directory, policies and submission registry. Every rule that must stay
 * race-free lives in this one document's reducers, because the reactor applies
 * one document's operations one at a time (design 07 D1, D7, D10).
 */
import { defineDocumentModel, ph } from "document-model";

/** The billing roles, in the protocol's order (billing/protocol.ts ROLES). */
export const Role = ph.enum("Role", {
  values: ["admin", "contributor", "reviewer", "payments"],
});

/** Mirror of the `powerhouse/invoice` status (authoritative on the invoice). */
export const SubmissionStatus = ph.enum("SubmissionStatus", {
  values: [
    "DRAFT",
    "ISSUED",
    "CANCELLED",
    "ACCEPTED",
    "REJECTED",
    "PAYMENTSCHEDULED",
    "PAYMENTSENT",
    "PAYMENTISSUE",
    "PAYMENTRECEIVED",
    "PAYMENTCLOSED",
  ],
});

/** Where the two-phase publish of a submission stands (D7). */
export const SubmissionPhase = ph.enum("SubmissionPhase", {
  values: ["PUBLISHING", "PUBLISHED", "ABANDONED"],
});

/** A decision on a published invoice, gated by BEGIN_TRANSITION. */
export const TransitionAction = ph.enum("TransitionAction", {
  values: [
    "ACCEPT",
    "REJECT",
    "SCHEDULE",
    "RECORD",
    "ISSUE",
    "PAY_AGAIN",
    "CLOSE",
    "CONFIRM",
    "REPORT_ISSUE",
  ],
});

export const TransitionOutcome = ph.enum("TransitionOutcome", {
  values: ["APPLIED", "FAILED"],
});

/** The protocol history actions, plus the payment-problem actions (A2). */
export const HistoryAction = ph.enum("HistoryAction", {
  values: [
    "SUBMITTED",
    "ACCEPTED",
    "REJECTED",
    "PAYMENT_SCHEDULED",
    "PAYMENT_RECORDED",
    "PAYMENT_ISSUE",
    "PAYMENT_REAPPROVED",
    "PAYMENT_CLOSED",
    "RECEIPT_CONFIRMED",
  ],
});

export const EvidenceKind = ph.enum("EvidenceKind", {
  values: ["baseInvoice", "timeTrackingReport", "receipt"],
});

export const Organization = ph.object("Organization", {
  fields: {
    name: ph.String({ required: true }),
    appDriveId: ph.PHID({ required: true }),
    ledgerDriveId: ph.PHID({ required: true }),
    active: ph.Boolean({ required: true }),
    bootstrappedAt: ph.DateTime({ required: true }),
    bootstrappedBy: ph.EthereumAddress({ required: true }),
    retired: ph.Boolean({ required: true }),
    retiredAt: ph.DateTime(),
    retiredReason: ph.String(),
  },
});

export const Member = ph.object("Member", {
  fields: {
    address: ph.EthereumAddress({ required: true }),
    name: ph.String({ required: true }),
    roles: ph.list(ph.ref(Role, { required: true }), { required: true }),
  },
});

export const Policies = ph.object("Policies", {
  fields: {
    /** ADR 0002: the member who accepted an invoice may not pay it. */
    separateApproverAndPayer: ph.Boolean({ required: true }),
    /** ADR 0003: only another administrator may change your roles. */
    adminRoleChangesNeedAnotherAdmin: ph.Boolean({ required: true }),
    /**
     * ADR 0026: only another reviewer may accept or reject your invoice.
     * Workspaces created before it have no value, which counts as on; read
     * it with `policyOn`.
     */
    ownInvoiceNeedsAnotherReviewer: ph.Boolean(),
    /**
     * ADR 0027: only another payment operator may pay your invoice. Missing
     * counts as on, as for ADR 0026.
     */
    ownInvoiceNeedsAnotherPayer: ph.Boolean(),
    updatedAt: ph.DateTime(),
    updatedBy: ph.EthereumAddress(),
  },
});

/** The policies a request would turn off (ADR 0013): at least one is true. */
export const PolicyTurnOff = ph.object("PolicyTurnOff", {
  fields: {
    separateApproverAndPayer: ph.Boolean({ required: true }),
    adminRoleChangesNeedAnotherAdmin: ph.Boolean({ required: true }),
    /** ADR 0026; absent in requests made before it. */
    ownInvoiceNeedsAnotherReviewer: ph.Boolean(),
    /** ADR 0027; absent in requests made before it. */
    ownInvoiceNeedsAnotherPayer: ph.Boolean(),
  },
});

/**
 * ADR 0013: an administrator's open request to turn policies off. Another
 * administrator confirms it (the policies turn off) or any administrator
 * cancels it; at most one is open.
 */
export const PolicyRequest = ph.object("PolicyRequest", {
  fields: {
    id: ph.OID({ required: true }),
    turnOff: ph.ref(PolicyTurnOff, { required: true }),
    requestedBy: ph.EthereumAddress({ required: true }),
    requestedAt: ph.DateTime({ required: true }),
  },
});

export const OrganizationBillingAddress = ph.object(
  "OrganizationBillingAddress",
  {
    fields: {
      streetAddress: ph.String(),
      extendedAddress: ph.String(),
      city: ph.String(),
      stateProvince: ph.String(),
      postalCode: ph.String(),
      country: ph.String(),
    },
  },
);

/** ADR 0022: the organization's shared billing details for invoice prefill. */
export const OrganizationBillingDetails = ph.object(
  "OrganizationBillingDetails",
  {
    fields: {
      legalName: ph.String({ required: true }),
      taxId: ph.String(),
      corpRegId: ph.String(),
      address: ph.ref(OrganizationBillingAddress),
      email: ph.String(),
      tel: ph.String(),
      updatedAt: ph.DateTime(),
      updatedBy: ph.EthereumAddress(),
    },
  },
);

export const SubmissionSummary = ph.object("SubmissionSummary", {
  fields: {
    invoiceNo: ph.String({ required: true }),
    issuerName: ph.String(),
    currency: ph.String({ required: true }),
    total: ph.Float({ required: true }),
  },
});

export const Evidence = ph.object("Evidence", {
  fields: {
    /** An `attachment://` ref, kept as a plain string so this document never holds attachments. */
    ref: ph.String({ required: true }),
    kind: ph.ref(EvidenceKind, { required: true }),
    lineItemId: ph.OID(),
    label: ph.String({ required: true }),
  },
});

export const Rejection = ph.object("Rejection", {
  fields: {
    reason: ph.String({ required: true }),
    final: ph.Boolean({ required: true }),
    /** The reviewer who returned or rejected it ("Returned by you"). */
    by: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const PendingTransition = ph.object("PendingTransition", {
  fields: {
    transitionId: ph.OID({ required: true }),
    action: ph.ref(TransitionAction, { required: true }),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
    /**
     * The ids of the invoice actions sent for this decision, so repair can
     * find each in the invoice's operations (14 M1). One while pending; a
     * failed decision gathers the jobs of every retry by the same actor.
     */
    invoiceActionIds: ph.list(ph.OID({ required: true })),
    /**
     * On a failed decision: when the latest retry by its actor began (14 V1).
     * That retry's job was sent after it, so repair takes it, or `at` when
     * there was no retry, as the time of the decision's last job.
     */
    retriedAt: ph.DateTime(),
  },
});

export const SubmissionEvent = ph.object("SubmissionEvent", {
  fields: {
    at: ph.DateTime({ required: true }),
    actor: ph.EthereumAddress({ required: true }),
    action: ph.ref(HistoryAction, { required: true }),
    detail: ph.String(),
    status: ph.ref(SubmissionStatus, { required: true }),
  },
});

export const SubmissionRecord = ph.object("SubmissionRecord", {
  fields: {
    /** Content-addressed from (contributor, submissionKey) by the API, so retries collide. */
    id: ph.OID({ required: true }),
    /** The published `powerhouse/invoice` in the ledger drive. */
    documentId: ph.PHID(),
    contributor: ph.EthereumAddress({ required: true }),
    /** Name snapshot at claim time, for "former member" display. */
    contributorName: ph.String({ required: true }),
    submissionKey: ph.String({ required: true }),
    contentHash: ph.String({ required: true }),
    /** Lower-cased invoice number, for the number rules. */
    invoiceNoKey: ph.String({ required: true }),
    phase: ph.ref(SubmissionPhase, { required: true }),
    status: ph.ref(SubmissionStatus, { required: true }),
    summary: ph.ref(SubmissionSummary, { required: true }),
    evidence: ph.list(ph.ref(Evidence, { required: true }), {
      required: true,
    }),
    payAfter: ph.DateTime(),
    rejection: ph.ref(Rejection),
    finalRejected: ph.Boolean({ required: true }),
    replaces: ph.OID(),
    replacedBy: ph.OID(),
    /** One-line note of what a correction changed (A4); null on a first version. */
    changeNote: ph.String(),
    /** 1 for a first version, +1 for each correction (A4). */
    round: ph.Int({ required: true }),
    /** Claim time of the chain's first version: the review queue's order (A4). */
    chainStartedAt: ph.DateTime({ required: true }),
    pending: ph.ref(PendingTransition),
    /**
     * The last decision that completed FAILED while its invoice job might
     * still apply, kept so that the job is recorded as that decision, with
     * its actor, by SETTLE_LATE_TRANSITION (07e review H1). While it is set,
     * only its actor may begin, and only the same decision with the same
     * invoice action id, so the reactor applies at most one of its jobs
     * (14 M1, V2); it is cleared by a settle, by that retry applying, or by
     * DISMISS_FAILED_TRANSITION once no job of it can apply (14 V1).
     */
    failed: ph.ref(PendingTransition),
    events: ph.list(ph.ref(SubmissionEvent, { required: true }), {
      required: true,
    }),
    abandonReason: ph.String(),
    submittedAt: ph.DateTime({ required: true }),
    updatedAt: ph.DateTime({ required: true }),
  },
});

export const billingWorkspaceModel = defineDocumentModel({
  id: "billing/workspace",
  name: "Billing Workspace",
  description:
    "One organization's billing directory, policies and submission registry. Written only by the billing API; members never open it.",
  extension: ".bws",
  version: 1,
  author: {
    name: "billing",
    website: null,
  },
  scopes: {
    global: {
      schema: ph.object("BillingWorkspaceState", {
        fields: {
          organization: ph.ref(Organization),
          /** Directory revision (protocol `Directory.revision`). */
          revision: ph.Int({ required: true }),
          members: ph.list(ph.ref(Member, { required: true }), {
            required: true,
          }),
          policies: ph.ref(Policies, { required: true }),
          /** ADR 0013: the open request to turn policies off, if any. */
          policyRequest: ph.ref(PolicyRequest),
          /** ADR 0022: the organization's shared billing details (bill-to party). */
          billingDetails: ph.ref(OrganizationBillingDetails),
          submissions: ph.list(ph.ref(SubmissionRecord, { required: true }), {
            required: true,
          }),
        },
      }),
      initialValue: {
        organization: null,
        revision: 0,
        members: [],
        policies: {
          separateApproverAndPayer: false,
          adminRoleChangesNeedAnotherAdmin: false,
          ownInvoiceNeedsAnotherReviewer: true,
          ownInvoiceNeedsAnotherPayer: true,
          updatedAt: null,
          updatedBy: null,
        },
        policyRequest: null,
        billingDetails: null,
        submissions: [],
      },
    },
  },
});
