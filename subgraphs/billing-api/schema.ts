/**
 * The billing-api GraphQL types, declared with the `ph` builders
 * (06-subgraphs/02-define-the-schema.md). They mirror the TypeScript contract
 * in billing/protocol.ts, which stays the source of truth: tests/schema.test.ts
 * fails to compile when a type here and its protocol type differ, and checks
 * that the GraphQL documents in protocol.ts select every field.
 *
 * Every name starts with `BillingApi`, so no document model's generated
 * types (such as the Billing Workspace model's) can collide with them.
 */
import {
  ph,
  type InputOf,
  type ObjectDescriptor,
  type ReferenceDescriptor,
  type ScalarDescriptor,
  type SourceOf,
} from "document-model";
import type { DirectoryChange } from "../../billing/protocol.js";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const BillingApiRole = ph.enum("BillingApiRole", {
  values: ["admin", "contributor", "reviewer", "payments"],
});

export const BillingApiWorkspacePhase = ph.enum("BillingApiWorkspacePhase", {
  values: ["unconfigured", "setup", "active"],
});

export const BillingApiWorkspaceAbility = ph.enum(
  "BillingApiWorkspaceAbility",
  {
    values: [
      "saveDirectory",
      "setPolicies",
      "setBillingDetails",
      "directoryHistory",
      "changeOwnRoles",
      "requestPolicyOff",
      "confirmPolicyOff",
      "cancelPolicyOff",
    ],
  },
);

/** The invoice model's Status. */
export const BillingApiSubmissionStatus = ph.enum(
  "BillingApiSubmissionStatus",
  {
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
  },
);

export const BillingApiSubmissionAction = ph.enum(
  "BillingApiSubmissionAction",
  {
    values: [
      "accept",
      "reject",
      "schedulePayment",
      "recordPayment",
      "reportPaymentIssue",
      "confirmReceipt",
    ],
  },
);

export const BillingApiPaymentProblemAction = ph.enum(
  "BillingApiPaymentProblemAction",
  { values: ["payAgain", "closePayment", "reportPaymentIssue"] },
);

export const BillingApiClosureReason = ph.enum("BillingApiClosureReason", {
  values: ["UNDERPAID", "OVERPAID", "CANCELLED"],
});

export const BillingApiEvidenceKind = ph.enum("BillingApiEvidenceKind", {
  values: ["baseInvoice", "timeTrackingReport", "receipt"],
});

export const BillingApiHistoryAction = ph.enum("BillingApiHistoryAction", {
  values: [
    "SUBMITTED",
    "ACCEPTED",
    "REJECTED",
    "PAYMENT_SCHEDULED",
    "PAYMENT_RECORDED",
    "PAYMENT_ISSUE",
    "RECEIPT_CONFIRMED",
  ],
});

export const BillingApiHistoryKind = ph.enum("BillingApiHistoryKind", {
  values: [
    "SUBMITTED",
    "ACCEPTED",
    "REJECTED",
    "PAYMENT_SCHEDULED",
    "PAYMENT_RECORDED",
    "PAYMENT_ISSUE",
    "RECEIPT_CONFIRMED",
    "PAYMENT_REAPPROVED",
    "PAYMENT_CLOSED",
  ],
});

/** The invoice model's InvoiceAccountType. */
export const BillingApiAccountType = ph.enum("BillingApiAccountType", {
  values: ["CHECKING", "SAVINGS", "TRUST", "WALLET"],
});

export const BillingApiPolicyName = ph.enum("BillingApiPolicyName", {
  values: [
    "separateApproverAndPayer",
    "adminRoleChangesNeedAnotherAdmin",
    "ownInvoiceNeedsAnotherReviewer",
    "ownInvoiceNeedsAnotherPayer",
  ],
});

export const BillingApiDirectoryChangeKind = ph.enum(
  "BillingApiDirectoryChangeKind",
  {
    values: [
      "organizationCreated",
      "organizationRenamed",
      "activated",
      "memberAdded",
      "memberRemoved",
      "memberRenamed",
      "rolesChanged",
      "policyChanged",
      "policyOffRequested",
      "policyOffConfirmed",
      "policyOffCancelled",
      "billingDetailsUpdated",
    ],
  },
);

// ---------------------------------------------------------------------------
// The invoice model's party and line item types (output and input)
// ---------------------------------------------------------------------------

export const BillingApiLegalEntityId = ph.object("BillingApiLegalEntityId", {
  fields: { taxId: ph.String(), corpRegId: ph.String() },
});

const postalAddressFields = {
  streetAddress: ph.String(),
  extendedAddress: ph.String(),
  city: ph.String(),
  postalCode: ph.String(),
  country: ph.String(),
  stateProvince: ph.String(),
};

export const BillingApiPostalAddress = ph.object("BillingApiPostalAddress", {
  fields: postalAddressFields,
});

export const BillingApiContactInfo = ph.object("BillingApiContactInfo", {
  fields: { tel: ph.String(), email: ph.String() },
});

const bankFields = {
  name: ph.String({ required: true }),
  ABA: ph.String(),
  BIC: ph.String(),
  SWIFT: ph.String(),
  accountNum: ph.String({ required: true }),
  accountType: ph.ref(BillingApiAccountType),
  beneficiary: ph.String(),
  memo: ph.String(),
};

export const BillingApiIntermediaryBank = ph.object(
  "BillingApiIntermediaryBank",
  {
    fields: {
      ...bankFields,
      address: ph.ref(BillingApiPostalAddress, { required: true }),
    },
  },
);

export const BillingApiBank = ph.object("BillingApiBank", {
  fields: {
    ...bankFields,
    address: ph.ref(BillingApiPostalAddress, { required: true }),
    intermediaryBank: ph.ref(BillingApiIntermediaryBank),
  },
});

// No `rpc`: the URL often carries the contributor's API key, and finance
// needs only the chain and the address (14 M3). GraphQL refuses it in input.
const walletFields = {
  chainName: ph.String(),
  chainId: ph.String(),
  address: ph.String(),
};

export const BillingApiWallet = ph.object("BillingApiWallet", {
  fields: walletFields,
});

export const BillingApiPaymentRouting = ph.object("BillingApiPaymentRouting", {
  fields: {
    bank: ph.ref(BillingApiBank),
    wallet: ph.ref(BillingApiWallet),
  },
});

export const BillingApiLegalEntity = ph.object("BillingApiLegalEntity", {
  fields: {
    id: ph.ref(BillingApiLegalEntityId),
    name: ph.String(),
    address: ph.ref(BillingApiPostalAddress),
    contactInfo: ph.ref(BillingApiContactInfo),
    country: ph.String(),
    paymentRouting: ph.ref(BillingApiPaymentRouting),
  },
});

const invoiceTagFields = {
  dimension: ph.String({ required: true }),
  value: ph.String({ required: true }),
  label: ph.String(),
};

export const BillingApiInvoiceTag = ph.object("BillingApiInvoiceTag", {
  fields: invoiceTagFields,
});

const lineItemScalars = {
  id: ph.String({ required: true }),
  description: ph.String({ required: true }),
  taxPercent: ph.Float({ required: true }),
  quantity: ph.Float({ required: true }),
  currency: ph.String({ required: true }),
  unitPriceTaxExcl: ph.Float({ required: true }),
  unitPriceTaxIncl: ph.Float({ required: true }),
  totalPriceTaxExcl: ph.Float({ required: true }),
  totalPriceTaxIncl: ph.Float({ required: true }),
  receipts: ph.list(ph.AttachmentRef({ required: true }), { required: true }),
};

export const BillingApiLineItem = ph.object("BillingApiLineItem", {
  fields: {
    ...lineItemScalars,
    lineItemTag: ph.list(ph.ref(BillingApiInvoiceTag, { required: true }), {
      required: true,
    }),
  },
});

export const BillingApiLegalEntityIdInput = ph.input(
  "BillingApiLegalEntityIdInput",
  { fields: { taxId: ph.String(), corpRegId: ph.String() } },
);

export const BillingApiPostalAddressInput = ph.input(
  "BillingApiPostalAddressInput",
  { fields: postalAddressFields },
);

export const BillingApiContactInfoInput = ph.input(
  "BillingApiContactInfoInput",
  { fields: { tel: ph.String(), email: ph.String() } },
);

export const BillingApiIntermediaryBankInput = ph.input(
  "BillingApiIntermediaryBankInput",
  {
    fields: {
      ...bankFields,
      address: ph.ref(BillingApiPostalAddressInput, { required: true }),
    },
  },
);

export const BillingApiBankInput = ph.input("BillingApiBankInput", {
  fields: {
    ...bankFields,
    address: ph.ref(BillingApiPostalAddressInput, { required: true }),
    intermediaryBank: ph.ref(BillingApiIntermediaryBankInput),
  },
});

export const BillingApiWalletInput = ph.input("BillingApiWalletInput", {
  fields: walletFields,
});

export const BillingApiPaymentRoutingInput = ph.input(
  "BillingApiPaymentRoutingInput",
  {
    fields: {
      bank: ph.ref(BillingApiBankInput),
      wallet: ph.ref(BillingApiWalletInput),
    },
  },
);

export const BillingApiLegalEntityInput = ph.input(
  "BillingApiLegalEntityInput",
  {
    fields: {
      id: ph.ref(BillingApiLegalEntityIdInput),
      name: ph.String(),
      address: ph.ref(BillingApiPostalAddressInput),
      contactInfo: ph.ref(BillingApiContactInfoInput),
      country: ph.String(),
      paymentRouting: ph.ref(BillingApiPaymentRoutingInput),
    },
  },
);

export const BillingApiInvoiceTagInput = ph.input("BillingApiInvoiceTagInput", {
  fields: invoiceTagFields,
});

export const BillingApiLineItemInput = ph.input("BillingApiLineItemInput", {
  fields: {
    ...lineItemScalars,
    lineItemTag: ph.list(
      ph.ref(BillingApiInvoiceTagInput, { required: true }),
      {
        required: true,
      },
    ),
  },
});

// ---------------------------------------------------------------------------
// Directory and policies
// ---------------------------------------------------------------------------

const memberFields = {
  address: ph.String({ required: true }),
  name: ph.String({ required: true }),
  roles: ph.list(ph.ref(BillingApiRole, { required: true }), {
    required: true,
  }),
};

export const BillingApiMember = ph.object("BillingApiMember", {
  fields: memberFields,
});

export const BillingApiDirectory = ph.object("BillingApiDirectory", {
  fields: {
    name: ph.String({ required: true }),
    members: ph.list(ph.ref(BillingApiMember, { required: true }), {
      required: true,
    }),
    active: ph.Boolean({ required: true }),
    revision: ph.Int({ required: true }),
  },
});

const policiesFields = {
  separateApproverAndPayer: ph.Boolean({ required: true }),
  adminRoleChangesNeedAnotherAdmin: ph.Boolean({ required: true }),
  /** ADR 0026. */
  ownInvoiceNeedsAnotherReviewer: ph.Boolean({ required: true }),
  /** ADR 0027. */
  ownInvoiceNeedsAnotherPayer: ph.Boolean({ required: true }),
};

/** Inputs: a client older than ADR 0026 or 0027 omits their policies. */
const policiesInputFields = {
  ...policiesFields,
  ownInvoiceNeedsAnotherReviewer: ph.Boolean(),
  ownInvoiceNeedsAnotherPayer: ph.Boolean(),
};

export const BillingApiPolicies = ph.object("BillingApiPolicies", {
  fields: policiesFields,
});

export const BillingApiMemberInput = ph.input("BillingApiMemberInput", {
  fields: memberFields,
});

export const BillingApiDirectoryInput = ph.input("BillingApiDirectoryInput", {
  fields: {
    name: ph.String({ required: true }),
    members: ph.list(ph.ref(BillingApiMemberInput, { required: true }), {
      required: true,
    }),
    active: ph.Boolean({ required: true }),
    revision: ph.Int({ required: true }),
  },
});

export const BillingApiPoliciesInput = ph.input("BillingApiPoliciesInput", {
  fields: policiesInputFields,
});

/** ADR 0013: true for each policy a request turns off. */
export const BillingApiPolicyTurnOff = ph.object("BillingApiPolicyTurnOff", {
  fields: policiesFields,
});

export const BillingApiPolicyTurnOffInput = ph.input(
  "BillingApiPolicyTurnOffInput",
  { fields: policiesInputFields },
);

/** ADR 0013: the open request to turn policies off. */
export const BillingApiPolicyRequest = ph.object("BillingApiPolicyRequest", {
  fields: {
    id: ph.String({ required: true }),
    turnOff: ph.ref(BillingApiPolicyTurnOff, { required: true }),
    requestedBy: ph.String({ required: true }),
    requestedByName: ph.String({ required: true }),
    requestedAt: ph.String({ required: true }),
  },
});

/** ADR 0022: the organization's shared billing details. */
export const BillingApiOrganizationBillingDetails = ph.object(
  "BillingApiOrganizationBillingDetails",
  {
    fields: {
      legalName: ph.String({ required: true }),
      taxId: ph.String(),
      corpRegId: ph.String(),
      address: ph.ref(BillingApiPostalAddress),
      email: ph.String(),
      tel: ph.String(),
    },
  },
);

export const BillingApiOrganizationBillingDetailsInput = ph.input(
  "BillingApiOrganizationBillingDetailsInput",
  {
    fields: {
      legalName: ph.String({ required: true }),
      taxId: ph.String(),
      corpRegId: ph.String(),
      address: ph.ref(BillingApiPostalAddressInput),
      email: ph.String(),
      tel: ph.String(),
    },
  },
);

// ---------------------------------------------------------------------------
// Directory history (07i)
// ---------------------------------------------------------------------------

/**
 * A change's `kind`: the shared enum in GraphQL, so every member of the
 * union selects it with one type, typed here as the one value the member
 * carries. The resolver's `resolveType` picks the member by that value.
 */
function changeKind<const K extends DirectoryChange["kind"]>(_kind: K) {
  return ph.ref(BillingApiDirectoryChangeKind, {
    required: true,
  }) as unknown as ReferenceDescriptor<K, K, K, true, false>;
}

const policyNames = () =>
  ph.list(ph.ref(BillingApiPolicyName, { required: true }), {
    required: true,
  });

/** The union members by `kind`; resolveType reads this table. */
export const BillingApiDirectoryChangeMembers = {
  organizationCreated: ph.object("BillingApiOrganizationCreated", {
    fields: {
      kind: changeKind("organizationCreated"),
      name: ph.String({ required: true }),
    },
  }),
  organizationRenamed: ph.object("BillingApiOrganizationRenamed", {
    fields: {
      kind: changeKind("organizationRenamed"),
      before: ph.String({ required: true }),
      after: ph.String({ required: true }),
    },
  }),
  activated: ph.object("BillingApiActivated", {
    fields: { kind: changeKind("activated") },
  }),
  memberAdded: ph.object("BillingApiMemberAdded", {
    fields: {
      kind: changeKind("memberAdded"),
      member: ph.ref(BillingApiMember, { required: true }),
    },
  }),
  memberRemoved: ph.object("BillingApiMemberRemoved", {
    fields: {
      kind: changeKind("memberRemoved"),
      member: ph.ref(BillingApiMember, { required: true }),
    },
  }),
  memberRenamed: ph.object("BillingApiMemberRenamed", {
    fields: {
      kind: changeKind("memberRenamed"),
      address: ph.String({ required: true }),
      before: ph.String({ required: true }),
      after: ph.String({ required: true }),
    },
  }),
  rolesChanged: ph.object("BillingApiRolesChanged", {
    fields: {
      kind: changeKind("rolesChanged"),
      address: ph.String({ required: true }),
      name: ph.String({ required: true }),
      added: ph.list(ph.ref(BillingApiRole, { required: true }), {
        required: true,
      }),
      removed: ph.list(ph.ref(BillingApiRole, { required: true }), {
        required: true,
      }),
    },
  }),
  policyChanged: ph.object("BillingApiPolicyChanged", {
    fields: {
      kind: changeKind("policyChanged"),
      policy: ph.ref(BillingApiPolicyName, { required: true }),
      enabled: ph.Boolean({ required: true }),
    },
  }),
  policyOffRequested: ph.object("BillingApiPolicyOffRequested", {
    fields: {
      kind: changeKind("policyOffRequested"),
      policies: policyNames(),
    },
  }),
  policyOffConfirmed: ph.object("BillingApiPolicyOffConfirmed", {
    fields: {
      kind: changeKind("policyOffConfirmed"),
      policies: policyNames(),
      requestedBy: ph.String({ required: true }),
      requestedByName: ph.String({ required: true }),
    },
  }),
  policyOffCancelled: ph.object("BillingApiPolicyOffCancelled", {
    fields: {
      kind: changeKind("policyOffCancelled"),
      policies: policyNames(),
      requestedBy: ph.String({ required: true }),
      requestedByName: ph.String({ required: true }),
    },
  }),
  billingDetailsUpdated: ph.object("BillingApiBillingDetailsUpdated", {
    fields: {
      kind: changeKind("billingDetailsUpdated"),
      fields: ph.list(ph.String({ required: true }), { required: true }),
    },
  }),
} as const;

const changes = BillingApiDirectoryChangeMembers;

export const BillingApiDirectoryChange = ph.union("BillingApiDirectoryChange", {
  members: [
    changes.organizationCreated,
    changes.organizationRenamed,
    changes.activated,
    changes.memberAdded,
    changes.memberRemoved,
    changes.memberRenamed,
    changes.rolesChanged,
    changes.policyChanged,
    changes.policyOffRequested,
    changes.policyOffConfirmed,
    changes.policyOffCancelled,
    changes.billingDetailsUpdated,
  ],
});

export const BillingApiDirectoryHistoryEntry = ph.object(
  "BillingApiDirectoryHistoryEntry",
  {
    fields: {
      id: ph.String({ required: true }),
      at: ph.String({ required: true }),
      actor: ph.String(),
      actorName: ph.String({ required: true }),
      changes: ph.list(ph.ref(BillingApiDirectoryChange, { required: true }), {
        required: true,
      }),
    },
  },
);

export const BillingApiDirectoryHistoryPage = ph.object(
  "BillingApiDirectoryHistoryPage",
  {
    fields: {
      entries: ph.list(
        ph.ref(BillingApiDirectoryHistoryEntry, { required: true }),
        { required: true },
      ),
      nextBefore: ph.String(),
    },
  },
);

// ---------------------------------------------------------------------------
// Submissions
// ---------------------------------------------------------------------------

export const BillingApiContributor = ph.object("BillingApiContributor", {
  fields: {
    address: ph.String({ required: true }),
    name: ph.String({ required: true }),
  },
});

export const BillingApiRejection = ph.object("BillingApiRejection", {
  fields: {
    reason: ph.String({ required: true }),
    final: ph.Boolean({ required: true }),
    by: ph.String(),
    byName: ph.String(),
  },
});

export const BillingApiReturned = ph.object("BillingApiReturned", {
  fields: {
    reason: ph.String({ required: true }),
    byYou: ph.Boolean({ required: true }),
  },
});

const summaryFields = {
  id: ph.String({ required: true }),
  contributor: ph.ref(BillingApiContributor, { required: true }),
  invoiceNo: ph.String({ required: true }),
  issuerName: ph.String(),
  currency: ph.String({ required: true }),
  total: ph.Float({ required: true }),
  status: ph.ref(BillingApiSubmissionStatus, { required: true }),
  submittedAt: ph.String({ required: true }),
  updatedAt: ph.String({ required: true }),
  payAfter: ph.String(),
  rejection: ph.ref(BillingApiRejection),
  replaces: ph.String(),
  replacedBy: ph.String(),
  can: ph.list(ph.ref(BillingApiSubmissionAction, { required: true }), {
    required: true,
  }),
  problemActions: ph.list(
    ph.ref(BillingApiPaymentProblemAction, { required: true }),
  ),
  round: ph.Int(),
  changeNote: ph.String(),
  chainStartedAt: ph.String(),
  returned: ph.ref(BillingApiReturned),
  closureReason: ph.ref(BillingApiClosureReason),
  paidAt: ph.String(),
};

export const BillingApiSubmissionSummary = ph.object(
  "BillingApiSubmissionSummary",
  { fields: summaryFields },
);

export const BillingApiEvidence = ph.object("BillingApiEvidence", {
  fields: {
    ref: ph.String({ required: true }),
    kind: ph.ref(BillingApiEvidenceKind, { required: true }),
    lineItemId: ph.String(),
    label: ph.String({ required: true }),
  },
});

export const BillingApiPayment = ph.object("BillingApiPayment", {
  fields: {
    id: ph.String({ required: true }),
    processorRef: ph.String(),
    paymentDate: ph.String(),
    txnRef: ph.String(),
    confirmed: ph.Boolean({ required: true }),
    issue: ph.String(),
    amount: ph.Float(),
  },
});

export const BillingApiHistoryEntry = ph.object("BillingApiHistoryEntry", {
  fields: {
    at: ph.String({ required: true }),
    actor: ph.String({ required: true }),
    actorName: ph.String(),
    action: ph.ref(BillingApiHistoryAction, { required: true }),
    detail: ph.String(),
    status: ph.ref(BillingApiSubmissionStatus, { required: true }),
    kind: ph.ref(BillingApiHistoryKind),
    final: ph.Boolean(),
  },
});

/** A changed field's old or new value: a string, number, boolean or null. */
const changedValue = () => ph.Unknown();

export const BillingApiFieldChange = ph.object("BillingApiFieldChange", {
  fields: {
    field: ph.String({ required: true }),
    before: changedValue(),
    after: changedValue(),
  },
});

export const BillingApiChangedLineItem = ph.object(
  "BillingApiChangedLineItem",
  {
    fields: {
      id: ph.String({ required: true }),
      description: ph.String({ required: true }),
      fields: ph.list(ph.ref(BillingApiFieldChange, { required: true }), {
        required: true,
      }),
    },
  },
);

const lineItems = () =>
  ph.list(ph.ref(BillingApiLineItem, { required: true }), { required: true });

export const BillingApiLineItemChanges = ph.object(
  "BillingApiLineItemChanges",
  {
    fields: {
      added: lineItems(),
      removed: lineItems(),
      changed: ph.list(ph.ref(BillingApiChangedLineItem, { required: true }), {
        required: true,
      }),
    },
  },
);

export const BillingApiTotalChange = ph.object("BillingApiTotalChange", {
  fields: {
    before: ph.Float({ required: true }),
    after: ph.Float({ required: true }),
    currency: ph.String({ required: true }),
  },
});

const evidenceList = () =>
  ph.list(ph.ref(BillingApiEvidence, { required: true }), { required: true });

export const BillingApiEvidenceChanges = ph.object(
  "BillingApiEvidenceChanges",
  { fields: { added: evidenceList(), removed: evidenceList() } },
);

export const BillingApiSubmissionChanges = ph.object(
  "BillingApiSubmissionChanges",
  {
    fields: {
      fields: ph.list(ph.ref(BillingApiFieldChange, { required: true }), {
        required: true,
      }),
      lineItems: ph.ref(BillingApiLineItemChanges, { required: true }),
      total: ph.ref(BillingApiTotalChange, { required: true }),
      evidence: ph.ref(BillingApiEvidenceChanges, { required: true }),
    },
  },
);

export const BillingApiPreviousVersion = ph.object(
  "BillingApiPreviousVersion",
  {
    fields: {
      submissionId: ph.String({ required: true }),
      documentId: ph.String(),
    },
  },
);

const invoiceScalars = {
  invoiceNo: ph.String({ required: true }),
  dateIssued: ph.String(),
  dateDue: ph.String(),
  dateDelivered: ph.String(),
  currency: ph.String({ required: true }),
  baseInvoice: ph.String(),
  timeTrackingReport: ph.String(),
};

export const BillingApiInvoice = ph.object("BillingApiInvoice", {
  fields: {
    ...invoiceScalars,
    issuer: ph.ref(BillingApiLegalEntity, { required: true }),
    payer: ph.ref(BillingApiLegalEntity, { required: true }),
    lineItems: lineItems(),
    invoiceTags: ph.list(ph.ref(BillingApiInvoiceTag, { required: true })),
    totalPriceTaxExcl: ph.Float({ required: true }),
    totalPriceTaxIncl: ph.Float({ required: true }),
  },
});

export const BillingApiSubmissionDetail = ph.object(
  "BillingApiSubmissionDetail",
  {
    fields: {
      ...summaryFields,
      documentId: ph.String(),
      previous: ph.ref(BillingApiPreviousVersion),
      changes: ph.ref(BillingApiSubmissionChanges),
      invoice: ph.ref(BillingApiInvoice, { required: true }),
      evidence: evidenceList(),
      payments: ph.list(ph.ref(BillingApiPayment, { required: true }), {
        required: true,
      }),
      history: ph.list(ph.ref(BillingApiHistoryEntry, { required: true }), {
        required: true,
      }),
    },
  },
);

// ---------------------------------------------------------------------------
// Workspace and command output
// ---------------------------------------------------------------------------

export const BillingApiMe = ph.object("BillingApiMe", {
  fields: {
    address: ph.String({ required: true }),
    name: ph.String(),
    roles: ph.list(ph.ref(BillingApiRole, { required: true }), {
      required: true,
    }),
    canBootstrap: ph.Boolean({ required: true }),
    former: ph.Boolean(),
  },
});

export const BillingApiOrganization = ph.object("BillingApiOrganization", {
  fields: {
    name: ph.String({ required: true }),
    active: ph.Boolean({ required: true }),
  },
});

const summaries = <const R extends boolean>(required: R) =>
  ph.list(ph.ref(BillingApiSubmissionSummary, { required: true }), {
    required,
  });

export const BillingApiWorkspace = ph.object("BillingApiWorkspace", {
  fields: {
    protocol: ph.Int({ required: true }),
    driveId: ph.String({ required: true }),
    phase: ph.ref(BillingApiWorkspacePhase, { required: true }),
    me: ph.ref(BillingApiMe, { required: true }),
    organization: ph.ref(BillingApiOrganization),
    directory: ph.ref(BillingApiDirectory),
    mine: summaries(true),
    review: summaries(true),
    payments: summaries(true),
    closedPayments: summaries(false),
    decided: summaries(false),
    paid: summaries(false),
    serverTime: ph.String({ required: true }),
    policies: ph.ref(BillingApiPolicies),
    policyRequest: ph.ref(BillingApiPolicyRequest),
    billingDetails: ph.ref(BillingApiOrganizationBillingDetails),
    can: ph.list(ph.ref(BillingApiWorkspaceAbility, { required: true })),
  },
});

/** What a descriptor serves (document-model declares `OutputOf` but does not export it). */
type OutputOf<T> = T extends { readonly __types?: { readonly output: infer O } }
  ? O
  : never;

/** `ph.ref(T, { required: R })`, spelled out. */
type Ref<T, R extends boolean> = R extends true
  ? ReferenceDescriptor<InputOf<T>, OutputOf<T>, SourceOf<T>, true, false>
  : ReferenceDescriptor<
      InputOf<T> | null | undefined,
      OutputOf<T> | null | undefined,
      SourceOf<T> | null | undefined,
      false,
      false
    >;

/**
 * Named, because the inferred type of this object, which reaches every other
 * output type, is too long for the declaration file.
 */
type CommandOutputFields = {
  readonly workspace: Ref<typeof BillingApiWorkspace, true>;
  readonly submission: Ref<typeof BillingApiSubmissionDetail, false>;
  readonly duplicate: ScalarDescriptor<
    boolean | null | undefined,
    boolean | null | undefined,
    boolean | null | undefined,
    false,
    false
  >;
  readonly directoryHistory: Ref<typeof BillingApiDirectoryHistoryPage, false>;
};

export const BillingApiCommandOutput: ObjectDescriptor<
  CommandOutputFields,
  readonly []
> = ph.object("BillingApiCommandOutput", {
  fields: {
    workspace: ph.ref(BillingApiWorkspace, { required: true }),
    submission: ph.ref(BillingApiSubmissionDetail),
    duplicate: ph.Boolean(),
    directoryHistory: ph.ref(BillingApiDirectoryHistoryPage),
  },
});

/** Data-free change notice emitted by `billingChanged(driveId)` (ADR 0023). */
export const BillingApiChangeEvent = ph.object("BillingApiChangeEvent", {
  fields: {
    seq: ph.Int({ required: true }),
    at: ph.String({ required: true }),
  },
});

// ---------------------------------------------------------------------------
// Command inputs: one per command, its fields but `type`
// ---------------------------------------------------------------------------

const submissionId = () => ph.String({ required: true });

export const BillingApiInvoiceInput = ph.input("BillingApiInvoiceInput", {
  fields: {
    ...invoiceScalars,
    issuer: ph.ref(BillingApiLegalEntityInput, { required: true }),
    payer: ph.ref(BillingApiLegalEntityInput, { required: true }),
    lineItems: ph.list(ph.ref(BillingApiLineItemInput, { required: true }), {
      required: true,
    }),
    invoiceTags: ph.list(ph.ref(BillingApiInvoiceTagInput, { required: true })),
  },
});

export const BillingApiEvidenceInput = ph.input("BillingApiEvidenceInput", {
  fields: {
    ref: ph.String({ required: true }),
    kind: ph.ref(BillingApiEvidenceKind, { required: true }),
    lineItemId: ph.String(),
    label: ph.String({ required: true }),
  },
});

export const BillingApiAdminInput = ph.input("BillingApiAdminInput", {
  fields: {
    name: ph.String({ required: true }),
    address: ph.String({ required: true }),
  },
});

export const BillingApiBootstrapInput = ph.input("BillingApiBootstrapInput", {
  fields: {
    name: ph.String({ required: true }),
    admin: ph.ref(BillingApiAdminInput, { required: true }),
  },
});

export const BillingApiSaveDirectoryInput = ph.input(
  "BillingApiSaveDirectoryInput",
  {
    fields: {
      directory: ph.ref(BillingApiDirectoryInput, { required: true }),
    },
  },
);

export const BillingApiSubmitInput = ph.input("BillingApiSubmitInput", {
  fields: {
    submissionKey: ph.String({ required: true }),
    invoice: ph.ref(BillingApiInvoiceInput, { required: true }),
    evidence: ph.list(ph.ref(BillingApiEvidenceInput, { required: true }), {
      required: true,
    }),
    replaces: ph.String(),
    changeNote: ph.String(),
  },
});

export const BillingApiGetSubmissionInput = ph.input(
  "BillingApiGetSubmissionInput",
  {
    fields: { submissionId: submissionId() },
  },
);

export const BillingApiAcceptInput = ph.input("BillingApiAcceptInput", {
  fields: { submissionId: submissionId(), payAfter: ph.String() },
});

export const BillingApiRejectInput = ph.input("BillingApiRejectInput", {
  fields: {
    submissionId: submissionId(),
    reason: ph.String({ required: true }),
    final: ph.Boolean({ required: true }),
  },
});

export const BillingApiSchedulePaymentInput = ph.input(
  "BillingApiSchedulePaymentInput",
  {
    fields: {
      submissionId: submissionId(),
      processorRef: ph.String({ required: true }),
      paymentDate: ph.String(),
    },
  },
);

export const BillingApiRecordPaymentInput = ph.input(
  "BillingApiRecordPaymentInput",
  {
    fields: {
      submissionId: submissionId(),
      paymentId: ph.String({ required: true }),
      txRef: ph.String({ required: true }),
      timestamp: ph.String(),
    },
  },
);

export const BillingApiReportPaymentIssueInput = ph.input(
  "BillingApiReportPaymentIssueInput",
  {
    fields: {
      submissionId: submissionId(),
      paymentId: ph.String({ required: true }),
      issue: ph.String({ required: true }),
    },
  },
);

export const BillingApiConfirmReceiptInput = ph.input(
  "BillingApiConfirmReceiptInput",
  {
    fields: {
      submissionId: submissionId(),
      paymentId: ph.String({ required: true }),
      amount: ph.Float({ required: true }),
    },
  },
);

export const BillingApiPayAgainInput = ph.input("BillingApiPayAgainInput", {
  fields: { submissionId: submissionId() },
});

export const BillingApiClosePaymentInput = ph.input(
  "BillingApiClosePaymentInput",
  {
    fields: {
      submissionId: submissionId(),
      reason: ph.ref(BillingApiClosureReason, { required: true }),
    },
  },
);

export const BillingApiSetPoliciesInput = ph.input(
  "BillingApiSetPoliciesInput",
  {
    fields: {
      revision: ph.Int({ required: true }),
      policies: ph.ref(BillingApiPoliciesInput, { required: true }),
    },
  },
);

export const BillingApiSetBillingDetailsInput = ph.input(
  "BillingApiSetBillingDetailsInput",
  {
    fields: {
      revision: ph.Int({ required: true }),
      billingDetails: ph.ref(BillingApiOrganizationBillingDetailsInput, {
        required: true,
      }),
    },
  },
);

export const BillingApiDirectoryHistoryInput = ph.input(
  "BillingApiDirectoryHistoryInput",
  {
    fields: { before: ph.String(), limit: ph.Int() },
  },
);

export const BillingApiRequestPolicyOffInput = ph.input(
  "BillingApiRequestPolicyOffInput",
  {
    fields: {
      turnOff: ph.ref(BillingApiPolicyTurnOffInput, { required: true }),
    },
  },
);

export const BillingApiConfirmPolicyOffInput = ph.input(
  "BillingApiConfirmPolicyOffInput",
  {
    fields: { requestId: ph.String({ required: true }) },
  },
);

export const BillingApiCancelPolicyOffInput = ph.input(
  "BillingApiCancelPolicyOffInput",
  {
    fields: { requestId: ph.String({ required: true }) },
  },
);

export const BillingApiReanchorWorkspaceInput = ph.input(
  "BillingApiReanchorWorkspaceInput",
  {
    fields: {
      name: ph.String({ required: true }),
      workspaceId: ph.String(),
    },
  },
);

/**
 * Each command's input type, keyed by `Command["type"]`. The mutation for
 * command `t` is `billing` + `T` (see `billingCommandField` in protocol.ts).
 */
export const BillingApiCommandInputs: {
  readonly bootstrap: typeof BillingApiBootstrapInput;
  readonly saveDirectory: typeof BillingApiSaveDirectoryInput;
  readonly submit: typeof BillingApiSubmitInput;
  readonly getSubmission: typeof BillingApiGetSubmissionInput;
  readonly accept: typeof BillingApiAcceptInput;
  readonly reject: typeof BillingApiRejectInput;
  readonly schedulePayment: typeof BillingApiSchedulePaymentInput;
  readonly recordPayment: typeof BillingApiRecordPaymentInput;
  readonly reportPaymentIssue: typeof BillingApiReportPaymentIssueInput;
  readonly confirmReceipt: typeof BillingApiConfirmReceiptInput;
  readonly payAgain: typeof BillingApiPayAgainInput;
  readonly closePayment: typeof BillingApiClosePaymentInput;
  readonly setPolicies: typeof BillingApiSetPoliciesInput;
  readonly setBillingDetails: typeof BillingApiSetBillingDetailsInput;
  readonly directoryHistory: typeof BillingApiDirectoryHistoryInput;
  readonly requestPolicyOff: typeof BillingApiRequestPolicyOffInput;
  readonly confirmPolicyOff: typeof BillingApiConfirmPolicyOffInput;
  readonly cancelPolicyOff: typeof BillingApiCancelPolicyOffInput;
  readonly reanchorWorkspace: typeof BillingApiReanchorWorkspaceInput;
} = {
  bootstrap: BillingApiBootstrapInput,
  saveDirectory: BillingApiSaveDirectoryInput,
  submit: BillingApiSubmitInput,
  getSubmission: BillingApiGetSubmissionInput,
  accept: BillingApiAcceptInput,
  reject: BillingApiRejectInput,
  schedulePayment: BillingApiSchedulePaymentInput,
  recordPayment: BillingApiRecordPaymentInput,
  reportPaymentIssue: BillingApiReportPaymentIssueInput,
  confirmReceipt: BillingApiConfirmReceiptInput,
  payAgain: BillingApiPayAgainInput,
  closePayment: BillingApiClosePaymentInput,
  setPolicies: BillingApiSetPoliciesInput,
  setBillingDetails: BillingApiSetBillingDetailsInput,
  directoryHistory: BillingApiDirectoryHistoryInput,
  requestPolicyOff: BillingApiRequestPolicyOffInput,
  confirmPolicyOff: BillingApiConfirmPolicyOffInput,
  cancelPolicyOff: BillingApiCancelPolicyOffInput,
  reanchorWorkspace: BillingApiReanchorWorkspaceInput,
};
