/**
 * Billing API wire contract, shared by the Connect Drive App (client) and the
 * `billing-api` subgraph (server). Stable: additive changes only.
 *
 * Transport (ticket 13): typed GraphQL on the organization Switchboard's
 * `billing-api` subgraph. The TypeScript types below are the source of truth;
 * the subgraph declares the same types with `ph` builders
 * (subgraphs/billing-api/schema.ts, all named `BillingApi*`), and a test keeps
 * the two from drifting.
 *
 *   query    billingWorkspace(driveId: String!): BillingApiWorkspace!                 -> Workspace
 *   mutation billing<Command>(driveId: String!, input: BillingApi<Command>Input!):
 *              BillingApiCommandOutput!                                                -> CommandOutput
 *   subscription billingChanged(driveId: String!): BillingApiChangeEvent!             -> BillingChangeEvent
 *
 * One mutation per command: `billingSubmit`, `billingSaveDirectory`, ... (see
 * `billingCommandField`); its input is the command without `type`. Use
 * `BILLING_WORKSPACE_QUERY`, `billingCommandRequest` and
 * `readBillingResponse`, which select every field and turn the GraphQL
 * response back into a `BillingResult<T>`.
 *
 * A failure is a GraphQL error with `extensions.code` set to a
 * `BillingErrorCode` (and `extensions.field` for INVALID_INPUT). FORBIDDEN and
 * UNAUTHENTICATED are Switchboard's `ForbiddenError` and
 * `AuthenticationRequiredError`, whose messages start with a fixed
 * "Forbidden: ..." prefix that `readBillingResponse` removes.
 *
 * The server never trusts identity or role data from the client: the caller is
 * the authenticated Renown address on the request; roles come from the
 * server-side directory of the canonical drive. Every field below that names
 * a person is informational only.
 */
import type {
  InvoiceLineItem,
  InvoiceTag,
  LegalEntity,
  Status as InvoiceStatus,
} from "@powerhousedao/invoice/document-models/invoice";
import type {
  OrganizationBillingAddress,
  OrganizationBillingDetails,
} from "./organizationBillingDetails.js";

export type { OrganizationBillingAddress, OrganizationBillingDetails };

export const BILLING_PROTOCOL_VERSION = 1 as const;

// ---------------------------------------------------------------------------
// GraphQL documents (every field of every type; tests/schema.test.ts checks)
// ---------------------------------------------------------------------------

const SUMMARY_FIELDS = `
  id
  contributor { address name }
  invoiceNo
  issuerName
  currency
  total
  status
  submittedAt
  updatedAt
  payAfter
  rejection { reason final by byName }
  replaces
  replacedBy
  can
  problemActions
  round
  changeNote
  chainStartedAt
  returned { reason byYou }
  closureReason
  paidAt
`;

const POSTAL_ADDRESS_FIELDS = `streetAddress extendedAddress city postalCode country stateProvince`;
const BANK_FIELDS = `name address { ${POSTAL_ADDRESS_FIELDS} } ABA BIC SWIFT accountNum accountType beneficiary memo`;
const LEGAL_ENTITY_FIELDS = `
  id { taxId corpRegId }
  name
  address { ${POSTAL_ADDRESS_FIELDS} }
  contactInfo { tel email }
  country
  paymentRouting {
    bank { ${BANK_FIELDS} intermediaryBank { ${BANK_FIELDS} } }
    wallet { chainName chainId address }
  }
`;
const TAG_FIELDS = `dimension value label`;
const LINE_ITEM_FIELDS = `
  id description taxPercent quantity currency
  unitPriceTaxExcl unitPriceTaxIncl totalPriceTaxExcl totalPriceTaxIncl
  lineItemTag { ${TAG_FIELDS} }
  receipts
`;
const EVIDENCE_FIELDS = `ref kind lineItemId label`;
const FIELD_CHANGE_FIELDS = `field before after`;

const DETAIL_FIELDS = `
  ${SUMMARY_FIELDS}
  documentId
  previous { submissionId documentId }
  changes {
    fields { ${FIELD_CHANGE_FIELDS} }
    lineItems {
      added { ${LINE_ITEM_FIELDS} }
      removed { ${LINE_ITEM_FIELDS} }
      changed { id description fields { ${FIELD_CHANGE_FIELDS} } }
    }
    total { before after currency }
    evidence { added { ${EVIDENCE_FIELDS} } removed { ${EVIDENCE_FIELDS} } }
  }
  invoice {
    invoiceNo dateIssued dateDue dateDelivered
    issuer { ${LEGAL_ENTITY_FIELDS} }
    payer { ${LEGAL_ENTITY_FIELDS} }
    currency
    lineItems { ${LINE_ITEM_FIELDS} }
    invoiceTags { ${TAG_FIELDS} }
    baseInvoice timeTrackingReport totalPriceTaxExcl totalPriceTaxIncl
  }
  evidence { ${EVIDENCE_FIELDS} }
  payments { id processorRef paymentDate txnRef confirmed issue amount }
  history { at actor actorName action detail status kind final }
`;

const MEMBER_FIELDS = `address name roles`;
const HISTORY_PAGE_FIELDS = `
  entries {
    id at actor actorName
    changes {
      ... on BillingApiOrganizationCreated { kind name }
      ... on BillingApiOrganizationRenamed { kind before after }
      ... on BillingApiActivated { kind }
      ... on BillingApiMemberAdded { kind member { ${MEMBER_FIELDS} } }
      ... on BillingApiMemberRemoved { kind member { ${MEMBER_FIELDS} } }
      ... on BillingApiMemberRenamed { kind address before after }
      ... on BillingApiRolesChanged { kind address name added removed }
      ... on BillingApiPolicyChanged { kind policy enabled }
      ... on BillingApiPolicyOffRequested { kind policies }
      ... on BillingApiPolicyOffConfirmed { kind policies requestedBy requestedByName }
      ... on BillingApiPolicyOffCancelled { kind policies requestedBy requestedByName }
      ... on BillingApiBillingDetailsUpdated { kind fields }
    }
  }
  nextBefore
`;

const WORKSPACE_FRAGMENTS = /* GraphQL */ `
  fragment BillingApiSummaryFields on BillingApiSubmissionSummary {
    ${SUMMARY_FIELDS}
  }
  fragment BillingApiWorkspaceFields on BillingApiWorkspace {
    protocol
    driveId
    phase
    me { address name roles canBootstrap former }
    organization { name active }
    directory { name members { ${MEMBER_FIELDS} } active revision }
    mine { ...BillingApiSummaryFields }
    review { ...BillingApiSummaryFields }
    payments { ...BillingApiSummaryFields }
    closedPayments { ...BillingApiSummaryFields }
    decided { ...BillingApiSummaryFields }
    paid { ...BillingApiSummaryFields }
    serverTime
    policies {
      separateApproverAndPayer
      adminRoleChangesNeedAnotherAdmin
      ownInvoiceNeedsAnotherReviewer
      ownInvoiceNeedsAnotherPayer
    }
    policyRequest {
      id
      turnOff {
        separateApproverAndPayer
        adminRoleChangesNeedAnotherAdmin
        ownInvoiceNeedsAnotherReviewer
        ownInvoiceNeedsAnotherPayer
      }
      requestedBy
      requestedByName
      requestedAt
    }
    billingDetails {
      legalName
      taxId
      corpRegId
      address { ${POSTAL_ADDRESS_FIELDS} }
      email
      tel
    }
    can
  }
`;

export const BILLING_WORKSPACE_QUERY = /* GraphQL */ `
  query BillingWorkspace($driveId: String!) {
    billingWorkspace(driveId: $driveId) {
      ...BillingApiWorkspaceFields
    }
  }
  ${WORKSPACE_FRAGMENTS}
`;

export const BILLING_CHANGED_SUBSCRIPTION = /* GraphQL */ `
  subscription BillingChanged($driveId: String!) {
    billingChanged(driveId: $driveId) {
      seq
      at
    }
  }
`;

const COMMAND_OUTPUT_FRAGMENT = /* GraphQL */ `
  fragment BillingApiCommandOutputFields on BillingApiCommandOutput {
    workspace { ...BillingApiWorkspaceFields }
    submission { ${DETAIL_FIELDS} }
    duplicate
    directoryHistory { ${HISTORY_PAGE_FIELDS} }
  }
  ${WORKSPACE_FRAGMENTS}
`;

const capitalize = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1);

/** The mutation that runs command `type`: `billing` + `Type`, e.g. `billingSubmit`. */
export function billingCommandField(type: CommandType): string {
  return `billing${capitalize(type)}`;
}

/** The GraphQL input type of command `type`, e.g. `BillingApiSubmitInput`. */
export function billingCommandInputType(type: CommandType): string {
  return `BillingApi${capitalize(type)}Input`;
}

/** The mutation document for command `type`. */
export function billingCommandMutation(type: CommandType): string {
  const field = billingCommandField(type);
  return /* GraphQL */ `
  mutation ${capitalize(field)}($driveId: String!, $input: ${billingCommandInputType(type)}!) {
    ${field}(driveId: $driveId, input: $input) { ...BillingApiCommandOutputFields }
  }
  ${COMMAND_OUTPUT_FRAGMENT}
`;
}

/** Every command type, for clients and tests that walk them all. */
export const COMMAND_TYPES = Object.keys({
  bootstrap: true,
  saveDirectory: true,
  submit: true,
  getSubmission: true,
  accept: true,
  reject: true,
  schedulePayment: true,
  recordPayment: true,
  reportPaymentIssue: true,
  confirmReceipt: true,
  payAgain: true,
  closePayment: true,
  setPolicies: true,
  setBillingDetails: true,
  directoryHistory: true,
  requestPolicyOff: true,
  confirmPolicyOff: true,
  cancelPolicyOff: true,
  reanchorWorkspace: true,
} satisfies Record<CommandType, true>) as CommandType[];

export type BillingRequestBody = {
  query: string;
  variables: Record<string, unknown>;
};

/** The request body for `billingWorkspace`; read the answer with `readBillingResponse(body, "billingWorkspace")`. */
export function billingWorkspaceRequest(driveId: string): BillingRequestBody {
  return { query: BILLING_WORKSPACE_QUERY, variables: { driveId } };
}

/** The subscription payload for `billingChanged(driveId)` over `graphql-ws` (ADR 0023). */
export function billingChangedRequest(driveId: string): BillingRequestBody {
  return { query: BILLING_CHANGED_SUBSCRIPTION, variables: { driveId } };
}

/**
 * The fields of each command's GraphQL input type, nested: `true` for a
 * scalar, enum or list of them, an object for an input object (or a list of
 * them). GraphQL refuses a field its input type does not declare, so a
 * request carries only these; tests/schema.test.ts checks them against the
 * schema.
 */
export type InputShape = { readonly [field: string]: InputShape | true };

const POSTAL_ADDRESS_INPUT = {
  streetAddress: true,
  extendedAddress: true,
  city: true,
  postalCode: true,
  country: true,
  stateProvince: true,
} as const;
const BANK_INPUT = {
  name: true,
  address: POSTAL_ADDRESS_INPUT,
  ABA: true,
  BIC: true,
  SWIFT: true,
  accountNum: true,
  accountType: true,
  beneficiary: true,
  memo: true,
} as const;
const LEGAL_ENTITY_INPUT = {
  id: { taxId: true, corpRegId: true },
  name: true,
  address: POSTAL_ADDRESS_INPUT,
  contactInfo: { tel: true, email: true },
  country: true,
  paymentRouting: {
    bank: { ...BANK_INPUT, intermediaryBank: BANK_INPUT },
    // No `rpc`: the URL often carries the contributor's API key (14 M3).
    wallet: { chainName: true, chainId: true, address: true },
  },
} as const;
const TAG_INPUT = { dimension: true, value: true, label: true } as const;

export const COMMAND_INPUT_SHAPES: Record<CommandType, InputShape> = {
  bootstrap: { name: true, admin: { name: true, address: true } },
  saveDirectory: {
    directory: {
      name: true,
      members: { address: true, name: true, roles: true },
      active: true,
      revision: true,
    },
  },
  submit: {
    submissionKey: true,
    invoice: {
      invoiceNo: true,
      dateIssued: true,
      dateDue: true,
      dateDelivered: true,
      issuer: LEGAL_ENTITY_INPUT,
      payer: LEGAL_ENTITY_INPUT,
      currency: true,
      lineItems: {
        id: true,
        description: true,
        taxPercent: true,
        quantity: true,
        currency: true,
        unitPriceTaxExcl: true,
        unitPriceTaxIncl: true,
        totalPriceTaxExcl: true,
        totalPriceTaxIncl: true,
        lineItemTag: TAG_INPUT,
        receipts: true,
      },
      invoiceTags: TAG_INPUT,
      baseInvoice: true,
      timeTrackingReport: true,
    },
    evidence: { ref: true, kind: true, lineItemId: true, label: true },
    replaces: true,
    changeNote: true,
  },
  getSubmission: { submissionId: true },
  accept: { submissionId: true, payAfter: true },
  reject: { submissionId: true, reason: true, final: true },
  schedulePayment: {
    submissionId: true,
    processorRef: true,
    paymentDate: true,
  },
  recordPayment: {
    submissionId: true,
    paymentId: true,
    txRef: true,
    timestamp: true,
  },
  reportPaymentIssue: { submissionId: true, paymentId: true, issue: true },
  confirmReceipt: { submissionId: true, paymentId: true, amount: true },
  payAgain: { submissionId: true },
  closePayment: { submissionId: true, reason: true },
  setPolicies: {
    revision: true,
    policies: {
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: true,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    },
  },
  setBillingDetails: {
    revision: true,
    billingDetails: {
      legalName: true,
      taxId: true,
      corpRegId: true,
      address: POSTAL_ADDRESS_INPUT,
      email: true,
      tel: true,
    },
  },
  directoryHistory: { before: true, limit: true },
  requestPolicyOff: {
    turnOff: {
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: true,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    },
  },
  confirmPolicyOff: { requestId: true },
  cancelPolicyOff: { requestId: true },
  reanchorWorkspace: { name: true, workspaceId: true },
};

/** `value` with only the fields `shape` declares (lists item by item). */
export function projectInput(
  value: unknown,
  shape: InputShape | true,
): unknown {
  if (shape === true || typeof value !== "object" || value === null) {
    return value;
  }
  if (Array.isArray(value))
    return value.map((item) => projectInput(item, shape));
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(shape)) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) out[key] = projectInput(entry, field);
  }
  return out;
}

/**
 * The request body for a command, and the response field to read it from
 * with `readBillingResponse`. The input carries only the fields its GraphQL
 * input type declares (`COMMAND_INPUT_SHAPES`); the server drops the rest
 * of an invoice anyway.
 */
export function billingCommandRequest(
  driveId: string,
  command: Command,
): BillingRequestBody & { field: string } {
  const { type } = command;
  return {
    query: billingCommandMutation(type),
    variables: {
      driveId,
      input: projectInput(command, COMMAND_INPUT_SHAPES[type]),
    },
    field: billingCommandField(type),
  };
}

// ---------------------------------------------------------------------------
// Roles and directory (mirrors design-system/access.tsx)
// ---------------------------------------------------------------------------

export const ROLES = ["admin", "contributor", "reviewer", "payments"] as const;
export type Role = (typeof ROLES)[number];

/** A wallet address: lowercase `0x` + 40 hex, never the zero address. */
export type Address = string;

export type Member = {
  address: Address;
  /** Display name, 1–70 characters. */
  name: string;
  /** At least one role, no duplicates. */
  roles: Role[];
};

export type Directory = {
  /** Organization name, 1–70 characters. */
  name: string;
  members: Member[];
  active: boolean;
  /**
   * Optimistic-concurrency token. Send back the revision you last read; the
   * server rejects a stale write with `STALE_REVISION` and increments it on
   * every accepted change.
   */
  revision: number;
};

// ---------------------------------------------------------------------------
// Workspace (billingWorkspace)
// ---------------------------------------------------------------------------

/**
 * - `unconfigured`: no organization set up for this drive yet. Only a listed
 *   Switchboard operator (`me.canBootstrap`) can run `bootstrap`.
 * - `setup`: an administrator is adding the team; not yet active.
 * - `active`: contributors can submit.
 */
export type WorkspacePhase = "unconfigured" | "setup" | "active";

export type Me = {
  address: Address;
  /** Display name from the directory, or null when not a member. */
  name: string | null;
  /** Server-side roles in this workspace. Empty when not a member. */
  roles: Role[];
  /** True only for a host-listed operator while the phase is `unconfigured`. */
  canBootstrap: boolean;
  /**
   * Added 2026-12-15 (ADR 0008): true when the caller is not in the directory
   * but owns submissions here. Such a former member is served only `mine`
   * and may only read, confirm receipt and report a payment problem on their
   * own submissions. Absent from older servers.
   */
  former?: boolean;
};

export type Workspace = {
  protocol: typeof BILLING_PROTOCOL_VERSION;
  /** Canonical drive id (a slug argument is resolved). */
  driveId: string;
  phase: WorkspacePhase;
  me: Me;
  /** Organization name and activation; null while `unconfigured`. */
  organization: { name: string; active: boolean } | null;
  /** Full directory: administrators only, null for everyone else. */
  directory: Directory | null;
  /** Caller's own submissions (including after loss of the contributor role), newest first. */
  mine: SubmissionSummary[];
  /** `ISSUED` submissions of other members (reviewer role). */
  review: SubmissionSummary[];
  /**
   * `ACCEPTED`, `PAYMENTSCHEDULED`, `PAYMENTSENT`, `PAYMENTISSUE` submissions
   * of other members (payments role).
   */
  payments: SubmissionSummary[];
  /**
   * Added 2026-12-15 (ADR 0004): `PAYMENTCLOSED` submissions of other members
   * (payments role), oldest first. A closed payment can be reopened with
   * `payAgain`. Absent from older servers.
   */
  closedPayments?: SubmissionSummary[];
  /**
   * Added 2026-12-15 (ADR 0006, "Decided by you"): submissions of other
   * members the caller accepted, returned or finally rejected (reviewer
   * role), most recently changed first. Read-only: commands on them follow
   * the queues above. Absent from older servers.
   */
  decided?: SubmissionSummary[];
  /**
   * Added 2026-12-16 (ADR 0017, "Paid"): submissions of other members whose
   * payment the caller scheduled or recorded (payments role), most recently
   * changed first, whatever their status now. Read-only: commands on them
   * follow the queues above. Absent from older servers.
   */
  paid?: SubmissionSummary[];
  /** Server time, ISO 8601. */
  serverTime: string;
  /**
   * Added 2026-12-16 (07i; ADR 0002, 0003): the organization's two policies,
   * read-only for every member (any role); null for anyone else and while
   * `unconfigured`. Only administrators change them, with `setPolicies`.
   * Absent from older servers.
   */
  policies?: Policies | null;
  /**
   * Added 2026-12-16 (ADR 0013): the open request to turn policies off, for
   * every member who reads `policies`; null when none is open, and for
   * anyone who does not read `policies`. Absent from older servers.
   */
  policyRequest?: PolicyRequest | null;
  /**
   * Added 2026-12-16 (ADR 0022): the organization's shared billing details
   * (legal name, tax/registration IDs, address, billing email and phone) for
   * prefilling new drafts' bill-to party. Visible to every current member;
   * null when not set, for former members, for non-members, and while
   * `unconfigured`. Only administrators change them, with `setBillingDetails`.
   */
  billingDetails?: OrganizationBillingDetails | null;
  /**
   * Added 2026-12-16 (07i): the server's prediction of the workspace-level
   * commands the caller may run now (see `WorkspaceAbility`). The server
   * still checks every command. Absent from older servers.
   */
  can?: WorkspaceAbility[];
};

/**
 * Added 2026-12-16 (07i; ADR 0002, 0003). Both start false; those added by
 * ADR 0026 and 0027 start on. The workspace records who changed them last and
 * when; administrators read that in `directoryHistory`.
 */
export type Policies = {
  /**
   * ADR 0002, "Payment must be made by someone other than the approver".
   * When true, the member who accepted an invoice cannot schedule, record,
   * report a problem with, pay again or close its payment (`SELF_ACTION`).
   */
  separateApproverAndPayer: boolean;
  /**
   * ADR 0003, "Only another admin can change your roles". When true, an
   * administrator's change to their own roles is refused
   * (`SELF_ADMIN_CHANGE`).
   */
  adminRoleChangesNeedAnotherAdmin: boolean;
  /**
   * Added 2026-12-18 (ADR 0026), "Only another reviewer can review your
   * invoice". On unless an organization turned it off. When false, an
   * administrator who is also a reviewer can accept or reject their own
   * invoice.
   */
  ownInvoiceNeedsAnotherReviewer: boolean;
  /**
   * Added 2026-12-18 (ADR 0027), "Only another payment operator can pay your
   * invoice". On unless an organization turned it off. When false, an
   * administrator who is also a payment operator can schedule, record,
   * report a problem with, pay again and close payment of their own invoice.
   * `separateApproverAndPayer` still applies to an invoice they accepted.
   */
  ownInvoiceNeedsAnotherPayer: boolean;
};

export type PolicyName = keyof Policies;

/** The policies a client older than ADR 0026 or 0027 does not know. */
type NewerPolicy =
  | "ownInvoiceNeedsAnotherReviewer"
  | "ownInvoiceNeedsAnotherPayer";

/**
 * `setPolicies` input. A client older than ADR 0026 or 0027 omits the
 * policies it added, which leaves them as they are.
 */
export type PoliciesInput = Omit<Policies, NewerPolicy> &
  Partial<Pick<Policies, NewerPolicy>>;

/**
 * Added 2026-12-16 (ADR 0013): the policies a request turns off, true for
 * each one; at least one is true.
 */
export type PolicyTurnOff = {
  separateApproverAndPayer: boolean;
  adminRoleChangesNeedAnotherAdmin: boolean;
  /** Added 2026-12-18 (ADR 0026). */
  ownInvoiceNeedsAnotherReviewer: boolean;
  /** Added 2026-12-18 (ADR 0027). */
  ownInvoiceNeedsAnotherPayer: boolean;
};

/**
 * `requestPolicyOff` input. A client older than ADR 0026 or 0027 omits the
 * policies it added, which are then not turned off.
 */
export type PolicyTurnOffInput = Omit<PolicyTurnOff, NewerPolicy> &
  Partial<Pick<PolicyTurnOff, NewerPolicy>>;

/**
 * Added 2026-12-16 (ADR 0013): an administrator's request to turn policies
 * off. Nothing changes until another administrator confirms it with
 * `confirmPolicyOff`; any administrator cancels it with `cancelPolicyOff`.
 * At most one is open.
 */
export type PolicyRequest = {
  /** Pass as `requestId` to confirm or cancel it. */
  id: string;
  turnOff: PolicyTurnOff;
  /** The administrator who asked. Informational only. */
  requestedBy: Address;
  /** Their name in the directory now, or "Former member" once removed. */
  requestedByName: string;
  /** Server time of the request, ISO 8601. */
  requestedAt: string;
};

/**
 * Added 2026-12-16 (07i). `saveDirectory`, `setPolicies`,
 * `directoryHistory`: administrators while the phase is `setup` or `active`.
 * `changeOwnRoles`: an administrator who may change their own non-admin
 * roles in `saveDirectory` (absent while `adminRoleChangesNeedAnotherAdmin`
 * is on; nobody may drop their own administrator role either way).
 * Added 2026-12-16 (ADR 0013), administrators while the phase is `setup` or
 * `active`: `requestPolicyOff` while no request is open, a policy is on and
 * another administrator exists; `confirmPolicyOff` while a request is open
 * and the caller did not ask; `cancelPolicyOff` while a request is open.
 */
export type WorkspaceAbility =
  | "saveDirectory"
  | "setPolicies"
  | "setBillingDetails"
  | "directoryHistory"
  | "changeOwnRoles"
  | "requestPolicyOff"
  | "confirmPolicyOff"
  | "cancelPolicyOff";

/**
 * Added 2026-12-16 (07i, A11): one change in a directory history entry.
 * `member` is the member as listed right before a removal or right after an
 * addition.
 */
export type DirectoryChange =
  | { kind: "organizationCreated"; name: string }
  | { kind: "organizationRenamed"; before: string; after: string }
  | { kind: "activated" }
  | { kind: "memberAdded"; member: Member }
  | { kind: "memberRemoved"; member: Member }
  | {
      kind: "memberRenamed";
      address: Address;
      before: string;
      after: string;
    }
  | {
      kind: "rolesChanged";
      address: Address;
      /** The member's name after the change. */
      name: string;
      added: Role[];
      removed: Role[];
    }
  | { kind: "policyChanged"; policy: PolicyName; enabled: boolean }
  /** Added 2026-12-16 (ADR 0013): the actor asked to turn these off. */
  | { kind: "policyOffRequested"; policies: PolicyName[] }
  /**
   * Added 2026-12-16 (ADR 0013): the actor confirmed the request of
   * `requestedBy` (named as in the directory then); the entry also lists a
   * `policyChanged` for each policy that turned off.
   */
  | {
      kind: "policyOffConfirmed";
      policies: PolicyName[];
      requestedBy: Address;
      requestedByName: string;
    }
  /**
   * Added 2026-12-16 (ADR 0013): the actor cancelled the request of
   * `requestedBy`: withdrawn when the actor is `requestedBy`, declined
   * otherwise. Nothing turned off.
   */
  | {
      kind: "policyOffCancelled";
      policies: PolicyName[];
      requestedBy: Address;
      requestedByName: string;
    }
  /** Added 2026-12-16 (ADR 0022): the actor updated the organization's billing details. */
  | {
      kind: "billingDetailsUpdated";
      fields: string[];
    };

/**
 * Added 2026-12-16 (07i, A11): one applied setup, `saveDirectory` or
 * `setPolicies`, or (ADR 0013) a request to turn policies off, its
 * confirmation or its cancellation, with what it changed. Refused commands and saves that
 * changed nothing are not listed.
 */
export type DirectoryHistoryEntry = {
  /**
   * Opaque: the id of the operation that made the change, so it stays the
   * same when the host reshuffles its stream. Pass as `before` to page back.
   */
  id: string;
  /** Server time of the change, ISO 8601. */
  at: string;
  /**
   * Who made it: a member's address, or null when the actor was not a
   * member (the host operator who set Billing up). The operator's wallet is
   * not shown.
   */
  actor: Address | null;
  /**
   * The actor's name in the directory right after the change (right before
   * it when the change removed them), or "Host operator" when `actor` is null.
   */
  actorName: string;
  changes: DirectoryChange[];
};

/** Added 2026-12-16 (07i): newest first. */
export type DirectoryHistoryPage = {
  entries: DirectoryHistoryEntry[];
  /** Pass as `before` for the next (older) page; null when there is none. */
  nextBefore: string | null;
};

// ---------------------------------------------------------------------------
// Submissions
// ---------------------------------------------------------------------------

export type SubmissionStatus = InvoiceStatus;

/**
 * Allow-listed invoice fields a contributor publishes. Anything else on the
 * private invoice (notes, exported data, private tags, payments, rejections,
 * status, unselected attachments, the wallet `rpc` URL) is dropped; the wallet
 * `rpc` URL is not part of the protocol at all, so the client never sends it
 * and the typed schema refuses it (14 M3). Text is
 * NFKC-normalized with zero-width, bidi and control characters removed; a
 * wallet `address`, when given, must be a 0x wallet. Attachment refs inside
 * `lineItems[].receipts`, `baseInvoice` and `timeTrackingReport` are kept
 * only when listed in `evidence`.
 */
export type InvoiceSnapshot = {
  invoiceNo: string;
  /** YYYY-MM-DD or ISO datetime. Defaults to the submission date. */
  dateIssued?: string | null;
  dateDue?: string | null;
  dateDelivered?: string | null;
  issuer: Party;
  payer: Party;
  currency: string;
  lineItems: InvoiceLineItem[];
  invoiceTags?: InvoiceTag[];
  baseInvoice?: string | null;
  timeTrackingReport?: string | null;
};

type PaymentRouting = NonNullable<LegalEntity["paymentRouting"]>;

/**
 * An invoice party as submitted and shown: the invoice model's legal entity
 * with a wallet that has no `rpc` URL, which often carries the contributor's
 * API key and which the organization never needs (14 M3).
 */
export type Party = Omit<LegalEntity, "paymentRouting"> & {
  paymentRouting:
    | (Omit<PaymentRouting, "wallet"> & {
        wallet:
          | Omit<NonNullable<PaymentRouting["wallet"]>, "rpc">
          | null
          | undefined;
      })
    | null
    | undefined;
};

export type EvidenceKind = "baseInvoice" | "timeTrackingReport" | "receipt";

/**
 * One attachment the contributor chose to share. `ref` must be an
 * `attachment://` reference held by the organization Switchboard (upload the
 * bytes there first); private-store refs are not readable by finance.
 */
export type Evidence = {
  ref: string;
  kind: EvidenceKind;
  /** Required for `receipt`: the line item it belongs to. */
  lineItemId?: string;
  /** Display label, e.g. a file name. 1–120 characters. */
  label: string;
};

export type SubmissionSummary = {
  /** Organization submission id (server generated, unrelated to the draft id). */
  id: string;
  contributor: { address: Address; name: string };
  invoiceNo: string;
  issuerName: string | null;
  currency: string;
  /** totalPriceTaxIncl, recomputed by the server from line items. */
  total: number;
  status: SubmissionStatus;
  submittedAt: string;
  updatedAt: string;
  /** ISO datetime set on accept. */
  payAfter: string | null;
  /**
   * Latest rejection, if any. Added 2026-12-16 (ADR 0007 §2): `by`, the
   * reviewer's address, and `byName`, their directory name (null once they
   * left). Absent from older servers.
   */
  rejection: {
    reason: string;
    final: boolean;
    by?: Address | null;
    byName?: string | null;
  } | null;
  /**
   * Submission this one replaces (a resubmission after a non-final rejection).
   * Null as well when the caller may not open that submission (2026-12-15).
   */
  replaces: string | null;
  /** Submission that replaced this one, if any. Only one in a chain is payable. */
  replacedBy: string | null;
  /** Server prediction of the commands the caller may run now. */
  can: SubmissionAction[];
  /**
   * Added 2026-12-15 (ADR 0004): payment-problem commands the caller may run
   * now, kept apart from `can` so older clients show no new buttons. Finance:
   * `payAgain`, `closePayment`; the owner: `reportPaymentIssue` once the
   * payment was sent (next to `confirmReceipt`).
   */
  problemActions?: PaymentProblemAction[];
  /** Added 2026-12-15 (ADR 0007): 1 for a first version, +1 for each correction. */
  round?: number;
  /** Added 2026-12-15 (ADR 0007): the contributor's one-line note on what a correction changed; null on a first version. */
  changeNote?: string | null;
  /** Added 2026-12-15 (ADR 0007): submission time of the chain's first version; the review queue is ordered by it. */
  chainStartedAt?: string;
  /**
   * Added 2026-12-15 (ADR 0007): on a correction, why the previous version
   * was returned, and whether the caller returned it ("Returned by you").
   * Null on a first version, and when the caller may not open the previous
   * version.
   */
  returned?: { reason: string; byYou: boolean } | null;
  /**
   * Added 2026-12-16 (07k): why finance closed the payment, so the Closed
   * list can show it without opening each invoice. Null unless the status is
   * PAYMENTCLOSED; `payAgain` clears it. Absent from older servers.
   */
  closureReason?: ClosureReason | null;
  /**
   * Added 2026-12-16 (ADR 0017): when the latest payment was recorded as
   * sent; null before any is recorded. The Paid list groups its monthly
   * totals by it. Absent from older servers.
   */
  paidAt?: string | null;
};

/** Added 2026-12-15 (ADR 0004). */
export type PaymentProblemAction =
  | "payAgain"
  | "closePayment"
  | "reportPaymentIssue";

/** Added 2026-12-15 (ADR 0004): why finance closed a payment (the invoice model's `ClosureReason`). */
export type ClosureReason = "UNDERPAID" | "OVERPAID" | "CANCELLED";

export type SubmissionPayment = {
  id: string;
  processorRef: string | null;
  paymentDate: string | null;
  txnRef: string | null;
  confirmed: boolean;
  issue: string | null;
  amount: number | null;
};

export type HistoryEntry = {
  at: string;
  /** Actor address; the display name is resolved from the directory. */
  actor: Address;
  actorName: string | null;
  action: HistoryAction;
  /** Rejection reason, processor ref, tx ref, issue text, … */
  detail: string | null;
  status: SubmissionStatus;
  /**
   * Added 2026-12-15: the exact event. Equals `action` except for the
   * payment-problem events, which older clients see as their nearest
   * `action`: `PAYMENT_REAPPROVED` as `ACCEPTED`, `PAYMENT_CLOSED` as
   * `PAYMENT_ISSUE` (with the closure reason in `detail`).
   */
  kind?: HistoryKind;
  /**
   * Added 2026-12-16 (07k): on a `REJECTED` entry only, true when it was a
   * final rejection ("Rejected for good"), false when it was returned for
   * correction. Absent on every other entry, and from older servers.
   */
  final?: boolean;
};

/** Added 2026-12-15 (ADR 0004): every history event, including the payment-problem ones. */
export type HistoryKind =
  | HistoryAction
  | "PAYMENT_REAPPROVED"
  | "PAYMENT_CLOSED";

/** Added 2026-12-15 (ADR 0007): one changed field, by dotted path (e.g. "issuer.address.city"). */
export type FieldChange = {
  field: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
};

/**
 * Added 2026-12-15 (ADR 0007): what a correction changed against the version
 * it replaces, computed by the server from the two published invoice
 * documents.
 */
export type SubmissionChanges = {
  /** Invoice fields (dates, currency, parties, invoice tags), old and new. */
  fields: FieldChange[];
  lineItems: {
    added: InvoiceLineItem[];
    removed: InvoiceLineItem[];
    changed: { id: string; description: string; fields: FieldChange[] }[];
  };
  total: { before: number; after: number; currency: string };
  /** Shared attachments added or removed. */
  evidence: { added: Evidence[]; removed: Evidence[] };
};

export type HistoryAction =
  | "SUBMITTED"
  | "ACCEPTED"
  | "REJECTED"
  | "PAYMENT_SCHEDULED"
  | "PAYMENT_RECORDED"
  | "PAYMENT_ISSUE"
  | "RECEIPT_CONFIRMED";

export type SubmissionDetail = SubmissionSummary & {
  /**
   * Added 2026-12-15: published `powerhouse/invoice` document id in the
   * organization's ledger drive, used to download attached evidence; null
   * until submissions are stored on invoice documents.
   */
  documentId: string | null;
  /**
   * Added 2026-12-15 (ADR 0007): on a correction, the version it replaces.
   * Given only to callers who may open that version with getSubmission: the
   * owner, the reviewer who decided it (ADR 0006), and reviewers other than
   * the contributor while the correction waits for review. Null otherwise,
   * and on a first version.
   */
  previous?: { submissionId: string; documentId: string | null } | null;
  /** Added 2026-12-15 (ADR 0007): what a correction changed; null on a first version, or when the caller may not open (or the server cannot read) the previous version. */
  changes?: SubmissionChanges | null;
  /** Added 2026-12-15 (ADR 0004): why finance closed the payment; null unless closed. */
  closureReason?: ClosureReason | null;
  invoice: InvoiceSnapshot & {
    totalPriceTaxExcl: number;
    totalPriceTaxIncl: number;
  };
  evidence: Evidence[];
  payments: SubmissionPayment[];
  history: HistoryEntry[];
};

export type SubmissionAction =
  | "accept"
  | "reject"
  | "schedulePayment"
  | "recordPayment"
  | "reportPaymentIssue"
  | "confirmReceipt";

// ---------------------------------------------------------------------------
// Commands (one billing<Command> mutation each)
// ---------------------------------------------------------------------------

export type Command =
  /** Listed host operator only, phase `unconfigured`. Saves the first administrator atomically. */
  | {
      type: "bootstrap";
      name: string;
      admin: { name: string; address: Address };
    }
  /**
   * Administrator only. Replaces the directory (add, remove, multi-role
   * assignment, rename, activation). `directory.revision` must equal the
   * stored revision. Rejected if it removes the last administrator, if the
   * caller removes or demotes themselves as administrator, or if activation
   * would leave a role unassigned or a contributor without a different
   * reviewer and payment operator. Deactivation is not supported.
   */
  | { type: "saveDirectory"; directory: Directory }
  /**
   * Contributor only, phase `active`. Idempotent on `submissionKey` per
   * contributor: the same key and content returns the existing submission;
   * the same key with different content fails with `IDEMPOTENCY_CONFLICT`.
   * Use one stable key per private draft revision (e.g. a hash of draft id
   * and revision; do not send private URLs). `replaces` must name the
   * caller's own non-final `REJECTED` submission that has not been replaced.
   * An invoice number that was returned comes back only as that replacement;
   * one that was finally rejected never comes back (`DUPLICATE_INVOICE`).
   * At most 50 of a contributor's submissions may wait in review
   * (`LIMIT_REACHED`). A correction keeps the invoice number and needs
   * `changeNote` (added 2026-12-15, ADR 0007): one line, 1–200 characters,
   * on what changed (`INVALID_INPUT` on `changeNote` otherwise; refused
   * without `replaces`). An attachment another contributor already shared is
   * refused (`INVALID_INPUT` on `evidence.N.ref`).
   */
  | {
      type: "submit";
      submissionKey: string;
      invoice: InvoiceSnapshot;
      evidence: Evidence[];
      replaces?: string | null;
      changeNote?: string | null;
    }
  /**
   * Any caller who may read the submission: the owner (also after leaving the
   * organization, ADR 0008); reviewers while it is ISSUED, on what they
   * decided (ADR 0006), and on every version of a chain whose correction is
   * ISSUED (ADR 0007); payments in the payment queue or closed, and on what
   * they paid (ADR 0017).
   */
  | { type: "getSubmission"; submissionId: string }
  /**
   * Reviewer, not the owner (an owner who is an administrator once
   * `ownInvoiceNeedsAnotherReviewer` is off, ADR 0026), status ISSUED.
   * `payAfter` defaults to now.
   */
  | { type: "accept"; submissionId: string; payAfter?: string | null }
  /**
   * Reviewer, not the owner (except as for `accept`, ADR 0026), status
   * ISSUED. Reason 1–1000 characters.
   */
  | { type: "reject"; submissionId: string; reason: string; final: boolean }
  /*
   * ADR 0027: the payment commands that follow say "not the owner". An owner who is
   * an administrator and a payment operator takes them on their own invoice
   * once `ownInvoiceNeedsAnotherPayer` is off; `separateApproverAndPayer`
   * still applies.
   */
  /**
   * Payment operator, not the owner (but see ADR 0027), status ACCEPTED, payAfter reached.
   * Records an externally arranged payment; moves no money.
   */
  | {
      type: "schedulePayment";
      submissionId: string;
      processorRef: string;
      paymentDate?: string | null;
    }
  /**
   * Payment operator, not the owner (but see ADR 0027), status PAYMENTSCHEDULED. External transfer
   * reference. The stored payment date is the server's time; `timestamp` is
   * kept in the history as the payer's claimed transfer time.
   */
  | {
      type: "recordPayment";
      submissionId: string;
      paymentId: string;
      txRef: string;
      timestamp?: string | null;
    }
  /**
   * Payment operator, not the owner (but see ADR 0027), status PAYMENTSCHEDULED or PAYMENTSENT;
   * or (added 2026-12-15, ADR 0004/0008) the owner, status PAYMENTSENT.
   */
  | {
      type: "reportPaymentIssue";
      submissionId: string;
      paymentId: string;
      issue: string;
    }
  /**
   * Owner only (including a former member), status PAYMENTSENT. `amount` must equal the
   * invoice total (`INVALID_INPUT` on `amount` otherwise); a different amount
   * received is a payment issue to raise with finance.
   */
  | {
      type: "confirmReceipt";
      submissionId: string;
      paymentId: string;
      amount: number;
    }
  /**
   * Added 2026-12-15 (ADR 0004). Payment operator, not the owner (but see ADR 0027), status
   * PAYMENTISSUE or PAYMENTCLOSED: back to ACCEPTED so the payment can be
   * scheduled again.
   */
  | { type: "payAgain"; submissionId: string }
  /**
   * Added 2026-12-15 (ADR 0004). Payment operator, not the owner (but see ADR 0027), status
   * ACCEPTED, PAYMENTSCHEDULED or PAYMENTISSUE: closes the payment with a
   * reason. `payAgain` reopens it.
   */
  | { type: "closePayment"; submissionId: string; reason: ClosureReason }
  /**
   * Added 2026-12-16 (07i; ADR 0002, 0003). Administrator only, phase
   * `setup` or `active`. Sets both policies at once. `revision` is the
   * directory revision you read (`directory.revision`); a stale one gets
   * `STALE_REVISION`, and an accepted change increments it. The server
   * records the caller and its own time.
   */
  | { type: "setPolicies"; revision: number; policies: PoliciesInput }
  /**
   * Added 2026-12-16 (ADR 0022). Administrator only, phase `setup` or
   * `active`. Replaces the organization's shared billing details. `revision`
   * is `directory.revision`; a stale one gets `STALE_REVISION`, and an
   * accepted change increments it.
   */
  | {
      type: "setBillingDetails";
      revision: number;
      billingDetails: OrganizationBillingDetails;
    }
  /*
   * ADR 0013 (added 2026-12-16): `setPolicies` turns a policy on at once,
   * and refuses turning one off (`SECOND_ADMIN_REQUIRED`); that takes the
   * three commands below.
   */
  /**
   * Added 2026-12-16 (ADR 0013). Administrator only, phase `setup` or
   * `active`: asks to turn off each policy that `turnOff` marks true (at
   * least one; each must be on, `INVALID_INPUT` on `turnOff.<policy>`
   * otherwise). Nothing changes until another administrator confirms.
   * Refused with `INVALID_STATE` while a request is open, and with
   * `SECOND_ADMIN_REQUIRED` when there is no other administrator. The
   * server records the caller, its own time and a new request id
   * (`policyRequest.id`). Does not move `directory.revision`.
   */
  | { type: "requestPolicyOff"; turnOff: PolicyTurnOffInput }
  /**
   * Added 2026-12-16 (ADR 0013). Administrator only, not the one who asked
   * (`SECOND_ADMIN_REQUIRED`): turns off the policies the open request
   * names, leaves the other as it is, increments `directory.revision` and
   * closes the request. `requestId` must name the open request
   * (`NOT_FOUND` otherwise).
   */
  | { type: "confirmPolicyOff"; requestId: string }
  /**
   * Added 2026-12-16 (ADR 0013). Administrator only: closes the open request
   * without changing a policy. The requester withdraws it; another
   * administrator declines it. `requestId` must name the open request
   * (`NOT_FOUND` otherwise). Does not move `directory.revision`.
   */
  | { type: "cancelPolicyOff"; requestId: string }
  /**
   * Added 2026-12-16 (ADR 0019). Listed host operator only. Anchors the
   * drive's organization to the current billing key with a re-anchor signed
   * by that key, so an earlier key can be dropped from
   * `BILLING_SIGNER_PREVIOUS_DIDS`. Only the workspace Billing already
   * trusts for the drive. `workspaceId` must be that workspace's id: without
   * it, or with another, nothing is written and `INVALID_INPUT` on
   * `workspaceId` names the trusted workspace with the signer and ordinal of
   * its BOOTSTRAP, for the operator to check. `name` must be the
   * organization's name (`INVALID_INPUT` on `name`), a typo guard only.
   * Changes nothing when the workspace is already anchored to the current
   * key. `INVALID_STATE` when the drive has no trusted organization.
   */
  | { type: "reanchorWorkspace"; name: string; workspaceId: string | null }
  /**
   * Added 2026-12-16 (07i, A11). Administrator only: the directory's change
   * history, newest first, `limit` entries (default 50, 1–200) older than
   * `before` (an entry id). Returns `directoryHistory`.
   */
  | {
      type: "directoryHistory";
      before?: string | null;
      limit?: number | null;
    };

export type CommandType = Command["type"];

export type CommandOutput = {
  workspace: Workspace;
  /** Present for submission commands. */
  submission?: SubmissionDetail;
  /** `submit` only: true when an earlier identical submission was returned. */
  duplicate?: boolean;
  /** Added 2026-12-16 (07i): `directoryHistory` only. */
  directoryHistory?: DirectoryHistoryPage;
};

/**
 * Added 2026-12-16 (ADR 0023): a data-free change notice emitted by
 * `billingChanged(driveId)` so open clients reload `billingWorkspace`.
 * Carries no invoice, member, or organization data.
 */
export type BillingChangeEvent = {
  /** Monotonic per-subscription counter starting at 1. */
  seq: number;
  /** Server time when the coalesced change notice was emitted, ISO 8601. */
  at: string;
};

// ---------------------------------------------------------------------------
// Results and errors
// ---------------------------------------------------------------------------

export type BillingErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "INVALID_STATE"
  | "STALE_REVISION"
  | "LAST_ADMIN"
  | "SELF_ADMIN_CHANGE"
  | "SETUP_INCOMPLETE"
  | "NOT_ACTIVE"
  | "ALREADY_CONFIGURED"
  | "SELF_ACTION"
  | "IDEMPOTENCY_CONFLICT"
  | "DUPLICATE_INVOICE"
  | "PAY_AFTER_NOT_REACHED"
  | "UNAVAILABLE"
  /** Added 2026-12-15: too many submissions of yours are waiting for review. */
  | "LIMIT_REACHED"
  /** Added 2026-12-15: an attached evidence file is not available yet; retry the same command. */
  | "EVIDENCE_PENDING"
  /**
   * Added 2026-12-16 (ADR 0013): turning a policy off needs a second
   * administrator. `setPolicies` refuses turning one off, the requester
   * cannot confirm their own request, and a request needs another
   * administrator to confirm it.
   */
  | "SECOND_ADMIN_REQUIRED";

export type BillingError = {
  code: BillingErrorCode;
  /** Human readable, safe to show; never contains other members' data. */
  message: string;
  /** Path of the invalid field for INVALID_INPUT, e.g. "invoice.lineItems.0.quantity". */
  field?: string;
};

export type BillingResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: BillingError };

/** Every `BillingErrorCode`, as sent in a GraphQL error's `extensions.code`. */
export const BILLING_ERROR_CODES = Object.keys({
  UNAUTHENTICATED: true,
  FORBIDDEN: true,
  NOT_FOUND: true,
  INVALID_INPUT: true,
  INVALID_STATE: true,
  STALE_REVISION: true,
  LAST_ADMIN: true,
  SELF_ADMIN_CHANGE: true,
  SETUP_INCOMPLETE: true,
  NOT_ACTIVE: true,
  ALREADY_CONFIGURED: true,
  SELF_ACTION: true,
  IDEMPOTENCY_CONFLICT: true,
  DUPLICATE_INVOICE: true,
  PAY_AFTER_NOT_REACHED: true,
  UNAVAILABLE: true,
  LIMIT_REACHED: true,
  EVIDENCE_PENDING: true,
  SECOND_ADMIN_REQUIRED: true,
} satisfies Record<BillingErrorCode, true>) as BillingErrorCode[];

export function isBillingErrorCode(value: unknown): value is BillingErrorCode {
  return (
    typeof value === "string" &&
    (BILLING_ERROR_CODES as readonly string[]).includes(value)
  );
}

/**
 * The fixed start of Switchboard's `ForbiddenError` and
 * `AuthenticationRequiredError` messages (DRIVE_AUTH_ERROR_MESSAGES in
 * @powerhousedao/reactor), followed by the billing message.
 */
const HOST_ERROR_PREFIXES = [
  "Forbidden: insufficient permissions ",
  "Forbidden: authentication required ",
];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * GraphQL refusing a variable's value (Apollo: `BAD_USER_INPUT`; graphql-js
 * itself sends no code): `Variable "$input" got invalid value <value> at
 * "input.a.b[0]"; <reason>`. The value and the reason are the caller's own
 * input; they are not repeated, only the path is kept.
 */
const VARIABLE_REFUSAL = /^Variable "\$(\w+)" got invalid value/;

function invalidVariable(raw: string, name: string): BillingError {
  const at = /\bat "([^"]+)"/.exec(raw)?.[1];
  const named = /;\s*Field "(\w+)" (?:of required type|is not defined)/.exec(
    raw,
  )?.[1];
  const path = [at ?? name, named]
    .filter((part): part is string => Boolean(part))
    .join(".")
    .replace(/\[(\d+)\]/g, ".$1")
    .replace(/^input\.?/, "");
  const field = path || (name === "input" ? undefined : name);
  return field === undefined
    ? { code: "INVALID_INPUT", message: "The input is not valid." }
    : { code: "INVALID_INPUT", message: "This value is not valid.", field };
}

/**
 * One GraphQL error as a `BillingError`. A refused variable is
 * `INVALID_INPUT` (with `field` when GraphQL names the path); any other
 * error without a billing code (a host or GraphQL validation failure) is
 * `UNAVAILABLE`.
 */
export function billingErrorOf(error: unknown): BillingError {
  const entry = isObject(error) ? error : {};
  const extensions = isObject(entry.extensions) ? entry.extensions : {};
  const raw = typeof entry.message === "string" ? entry.message.trim() : "";
  if (!isBillingErrorCode(extensions.code)) {
    const refused = VARIABLE_REFUSAL.exec(raw);
    if (refused) return invalidVariable(raw, refused[1]);
    return {
      code: "UNAVAILABLE",
      message: raw
        ? `Billing API error: ${raw}`
        : "The Billing API could not complete the request.",
    };
  }
  const prefix = HOST_ERROR_PREFIXES.find((p) => raw.startsWith(p));
  const message = (prefix ? raw.slice(prefix.length).trim() : raw) || raw;
  return typeof extensions.field === "string"
    ? { code: extensions.code, message, field: extensions.field }
    : { code: extensions.code, message };
}

/**
 * The fields the protocol declares optional but never null (`final?:
 * boolean`). GraphQL sends null for an absent field; `readBillingResponse`
 * leaves them out again. tests/schema.test.ts checks the list.
 */
export const ABSENT_WHEN_NULL = [
  "former",
  "closedPayments",
  "decided",
  "paid",
  "can",
  "problemActions",
  "round",
  "chainStartedAt",
  "kind",
  "final",
  "lineItemId",
  "invoiceTags",
  "submission",
  "duplicate",
  "directoryHistory",
] as const;

const absentWhenNull: ReadonlySet<string> = new Set(ABSENT_WHEN_NULL);

function withoutAbsent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutAbsent);
  if (!isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === null && absentWhenNull.has(key)) continue;
    out[key] = withoutAbsent(entry);
  }
  return out;
}

/**
 * A GraphQL response body (`{ data, errors }`) as a `BillingResult`: the
 * first error, or the object under `field` (`billingWorkspace`, or the
 * command's `billingCommandField`).
 */
export function readBillingResponse<T>(
  body: unknown,
  field: string,
): BillingResult<T> {
  if (!isObject(body)) {
    return {
      ok: false,
      error: {
        code: "UNAVAILABLE",
        message: "Unexpected response format from the Billing API.",
      },
    };
  }
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    return { ok: false, error: billingErrorOf(body.errors[0]) };
  }
  const value = isObject(body.data) ? body.data[field] : undefined;
  if (!isObject(value)) {
    return {
      ok: false,
      error: {
        code: "UNAVAILABLE",
        message: "The Billing API returned no data.",
      },
    };
  }
  return { ok: true, data: withoutAbsent(value) as T };
}

/** Client-side validation hint; the server applies the same rule. */
export function isValidAddress(value: string): boolean {
  return /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value);
}
