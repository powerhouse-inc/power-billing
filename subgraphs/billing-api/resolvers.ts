/**
 * The billing-api entries: `billingWorkspace` and one mutation per command
 * (billing/protocol.ts). Each resolver hands its arguments to the target
 * (the subgraph in production, a test double in tests), which authorizes,
 * validates and runs them, and throws a GraphQLError on failure.
 */
import {
  ph,
  type SubgraphEntry,
  type SubgraphEntryBuilders,
} from "document-model";
import {
  billingCommandField,
  COMMAND_TYPES,
  type BillingChangeEvent,
  type CommandOutput,
  type CommandType,
  type Workspace,
} from "../../billing/protocol.js";
import {
  BillingApiChangeEvent,
  BillingApiCommandInputs,
  BillingApiCommandOutput,
  BillingApiDirectoryChange,
  BillingApiDirectoryChangeMembers,
  BillingApiWorkspace,
} from "./schema.js";

export interface BillingResolverTarget<TRequest> {
  resolveWorkspace(driveId: string, request: TRequest): Promise<Workspace>;
  /** `command` is `{ type, ...input }`; the target validates it. */
  resolveCommand(
    driveId: string,
    command: unknown,
    request: TRequest,
  ): Promise<CommandOutput>;
  /** `billingChanged`: authorized member or former member stream (ADR 0023). */
  subscribeChanged(
    driveId: string,
    request: TRequest,
  ): Promise<AsyncIterable<BillingChangeEvent>>;
}

const COMMAND_DESCRIPTIONS: Record<CommandType, string> = {
  bootstrap:
    "Listed host operator: sets up the organization and its first administrator.",
  saveDirectory:
    "Administrator: replaces the directory (members, roles, activation).",
  submit:
    "Contributor: submits an invoice for review, or a correction of a returned one.",
  getSubmission: "Reads one submission the caller may open.",
  accept: "Reviewer: accepts an invoice waiting for review.",
  reject:
    "Reviewer: returns an invoice for correction, or rejects it for good.",
  schedulePayment: "Payment operator: records an externally arranged payment.",
  recordPayment:
    "Payment operator: records the transfer reference of a scheduled payment.",
  reportPaymentIssue:
    "Payment operator, or the owner after payment: reports a payment problem.",
  confirmReceipt: "Owner: confirms the payment was received.",
  payAgain:
    "Payment operator: returns a payment with a problem, or a closed one, to Accepted for another try.",
  closePayment: "Payment operator: closes a payment with a reason.",
  setPolicies: "Administrator: sets the organization's two policies.",
  setBillingDetails:
    "Administrator: sets the organization's shared billing details (ADR 0022).",
  directoryHistory:
    "Administrator: the directory's change history, newest first.",
  requestPolicyOff:
    "Administrator: asks to turn policies off; another administrator confirms.",
  confirmPolicyOff:
    "Administrator who did not ask: confirms the open request; its policies turn off.",
  cancelPolicyOff:
    "Administrator: withdraws or declines the open request to turn policies off.",
  reanchorWorkspace:
    "Listed host operator: anchors the organization's trusted workspace, confirmed by its id, to the current billing key, so an earlier key can be dropped (ADR 0019).",
};

/**
 * A protocol value as its GraphQL output. The protocol's optional fields are
 * the schema's nullable ones (GraphQL sends null for both); the field-for-field
 * equality of the two is proven at compile time in tests/schema.test.ts, so
 * the value is passed through unchanged.
 */
const served = <T>(value: Promise<T>): Promise<never> =>
  value as Promise<never>;

export function billingSchemaEntries<
  TTarget extends BillingResolverTarget<TRequest>,
  TRequest,
  TInfo,
>(
  schema: SubgraphEntryBuilders<TTarget, TRequest, TInfo>,
): SubgraphEntry<TTarget, TRequest, TInfo>[] {
  const driveId = ph.String({
    required: true,
    description: "The organization drive's id or slug.",
  });
  return [
    schema.query("billingWorkspace", {
      description:
        "The caller's billing workspace for a drive (Workspace in billing/protocol.ts).",
      args: { driveId },
      type: ph.ref(BillingApiWorkspace, { required: true }),
      resolve: ({ args, request, subgraph }) =>
        served(subgraph.resolveWorkspace(args.driveId, request)),
    }),
    ...COMMAND_TYPES.map((type) =>
      schema.mutation(billingCommandField(type), {
        description: `${COMMAND_DESCRIPTIONS[type]} Command "${type}" in billing/protocol.ts.`,
        args: {
          driveId,
          input: ph.ref(BillingApiCommandInputs[type], { required: true }),
        },
        type: ph.ref(BillingApiCommandOutput, { required: true }),
        resolve: ({ args, request, subgraph }) =>
          served(
            subgraph.resolveCommand(
              args.driveId,
              { ...args.input, type },
              request,
            ),
          ),
      }),
    ),
    schema.resolveType(
      BillingApiDirectoryChange,
      ({ value }) => BillingApiDirectoryChangeMembers[value.kind].name,
    ),
    schema.subscription("billingChanged", {
      description:
        "Emits a data-free change notice when the drive's billing workspace changes (ADR 0023).",
      args: { driveId },
      type: ph.ref(BillingApiChangeEvent, { required: true }),
      subscribe: ({ args, request, subgraph }) =>
        subgraph.subscribeChanged(args.driveId, request),
      resolve: ({ parent }) => parent,
    }),
  ];
}
