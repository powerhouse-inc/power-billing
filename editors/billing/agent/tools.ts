import type {
  AiToolDescriptor,
  AiToolContext,
} from "@powerhousedao/reactor-browser/ai";
import { invoiceAction, invoiceSchema, operationInput } from "./invoice.js";
import { redact } from "./openrouter.js";
import { z } from "zod";
import { ROLES, type Command } from "../../../billing/protocol.js";
import type { UseBillingWorkspaceResult } from "../hooks/useBillingWorkspace.js";
import type { PrivateWorkspace } from "../private/usePrivateWorkspace.js";
import { buildSubmissionPayload } from "../lib/draftLinks.js";
import {
  deriveRoleViewModel,
  getSubmissionActions,
} from "../lib/roleViewModel.js";

export interface AgentContext {
  account: string;
  unsubmitted: ReadonlySet<string>;
  billing: Pick<
    UseBillingWorkspaceResult,
    "workspace" | "runCommand" | "readWorkspace"
  >;
  space: Pick<
    PrivateWorkspace,
    | "drafts"
    | "error"
    | "loading"
    | "profile"
    | "saveProfile"
    | "create"
    | "editDraft"
    | "deleteDraft"
    | "sourceLabel"
    | "locations"
  >;
  submit: (
    input: ReturnType<typeof buildSubmissionPayload> & {
      draftId: string;
      revision: number;
      replaces: string | null;
      changeNote?: string;
    },
  ) => Promise<void>;
}
export interface BillingTool extends AiToolDescriptor {
  callback: (args: unknown, context?: AiToolContext) => Promise<unknown>;
}
const str = z.string().min(1);
const revision = z.number().int();
const policies = z.strictObject({
  separateApproverAndPayer: z.boolean(),
  adminRoleChangesNeedAnotherAdmin: z.boolean(),
});
const nullable = z.string().nullable();
const address = z.strictObject({
  streetAddress: nullable,
  extendedAddress: nullable,
  city: nullable,
  stateProvince: nullable,
  postalCode: nullable,
  country: nullable,
});
const target = { submissionId: str };
const payment = { ...target, paymentId: str };

export function billingTools(
  { billing, space, submit, unsubmitted }: AgentContext,
  privateOn: boolean,
  bank = false,
) {
  const tools = new Map<string, BillingTool>();
  const ws = billing.workspace;
  const role = ws && deriveRoleViewModel(ws);
  // Every tool is a write unless it explicitly opts into read-only execution.
  function add<S extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: S,
    execute: (arg: z.output<z.ZodObject<S>>) => unknown,
    readOnlyHint = false,
  ) {
    tools.set(name, {
      name,
      description,
      inputSchema,
      annotations: { readOnlyHint, destructiveHint: name === "deleteDocument" },
      async callback(input, context) {
        context?.signal?.throwIfAborted();
        try {
          const result = await execute(
            z.strictObject(inputSchema).parse(input),
          );
          return JSON.parse(redact(result ?? "Saved", bank)) as unknown;
        } catch {
          throw new Error(
            "Billing refused the tool or it failed. Check Billing before retrying.",
          );
        }
      },
    });
  }
  function read<S extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: S,
    execute: (arg: z.output<z.ZodObject<S>>) => unknown,
  ) {
    add(name, description, inputSchema, execute, true);
  }
  async function command(input: Command) {
    const result = await billing.runCommand(input);
    if (!result.ok) return { error: result.error.code };
    return result.data.submission ?? result.data.directoryHistory ?? "Saved";
  }
  function write<S extends z.ZodRawShape>(
    name: Command["type"],
    shape: S,
    description: string,
  ) {
    add(name, description, shape, async (args) => {
      const input = { type: name, ...args } as Command;
      // Check the current server actions again after approval.
      if ("submissionId" in input && ws) {
        const detail = await billing.runCommand({
          type: "getSubmission",
          submissionId: input.submissionId,
        });
        if (!detail.ok || !detail.data.submission) return "Unavailable";
        const sub = detail.data.submission;
        const { actions, problemActions } = getSubmissionActions(
          sub,
          ws.me.address,
          ws.me.roles,
        );
        if (![...actions, ...problemActions].some((a) => a === name))
          return "Not allowed";
      }
      return command(input);
    });
  }
  if (role && !role.privateOnly && !role.shellLocked) {
    read("workspace", "Read current queues, permissions and settings", {}, () =>
      billing.readWorkspace(),
    );
    if (role.canViewInvoices) {
      read("getSubmission", "Read one published invoice", target, (args) =>
        command({ type: "getSubmission", ...args }),
      );
      if (role.isContributor || role.isFormerMember || ws.mine.length) {
        write(
          "confirmReceipt",
          { ...payment, amount: z.number() },
          "Confirm money received",
        );
      }
      if (
        role.isPayments ||
        role.isContributor ||
        role.isFormerMember ||
        ws.mine.length
      )
        write(
          "reportPaymentIssue",
          { ...payment, issue: str },
          "Report a payment problem",
        );
    }
    if (role.isReviewer) {
      write(
        "accept",
        { ...target, payAfter: str.optional() },
        "Approve an invoice",
      );
      write(
        "reject",
        {
          ...target,
          reason: str,
          final: z
            .boolean()
            .describe(
              "False returns for correction. True rejects permanently.",
            ),
        },
        "Return or reject an invoice",
      );
    }
    if (role.isPayments) {
      write(
        "schedulePayment",
        { ...target, processorRef: str, paymentDate: str.optional() },
        "Record an external schedule",
      );
      write(
        "recordPayment",
        { ...payment, txRef: str, timestamp: str.optional() },
        "Record an external transfer",
      );
      write("payAgain", target, "Reopen for payment");
      write(
        "closePayment",
        { ...target, reason: z.enum(["UNDERPAID", "OVERPAID", "CANCELLED"]) },
        "Close a payment",
      );
    }
    if (role.isAdmin) {
      read(
        "directoryHistory",
        "Read directory changes",
        { before: str.optional(), limit: revision.optional() },
        (args) => command({ type: "directoryHistory", ...args }),
      );
      write(
        "saveDirectory",
        {
          directory: z.strictObject({
            name: str,
            active: z.boolean(),
            revision,
            members: z.array(
              z.strictObject({
                address: str,
                name: str,
                roles: z.array(z.enum(ROLES)),
              }),
            ),
          }),
        },
        "Replace the full directory including all members",
      );
      write(
        "setBillingDetails",
        {
          revision,
          billingDetails: z.strictObject({
            legalName: str,
            taxId: nullable,
            corpRegId: nullable,
            address: address.nullable(),
            email: nullable,
            tel: nullable,
          }),
        },
        "Replace organization billing details",
      );
      write("setPolicies", { revision, policies }, "Enable policies");
      write(
        "requestPolicyOff",
        { turnOff: policies },
        "Request disabling policies",
      );
      write(
        "confirmPolicyOff",
        { requestId: str },
        "Confirm disabling policies",
      );
      write("cancelPolicyOff", { requestId: str }, "Cancel a policy request");
    }
  }
  if (
    !privateOn ||
    space.error ||
    space.loading ||
    (role && !role.canCreateDraft)
  )
    return tools;
  const documentId = str;
  function draft(id: string) {
    const document = space.drafts.find(
      (candidate) => candidate.header.id === id,
    );
    if (!document) throw new Error("Unknown draft");
    return document;
  }
  read(
    "getDocumentModelSchema",
    "List invoice operations or supply a type to inspect its input schema. Only allowedInDraft operations may run.",
    { type: str.optional() },
    (args) => invoiceSchema(args.type),
  );
  read(
    "getDocuments",
    "List private invoices. Linked copies already have published submissions.",
    {},
    () => {
      const drafts = space.drafts.map((document) => ({
        documentId: document.header.id,
        invoiceNo: document.state.global.invoiceNo,
      }));
      return {
        drafts: drafts.filter((item) => unsubmitted.has(item.documentId)),
        linkedCopies: drafts.filter(
          (item) => !unsubmitted.has(item.documentId),
        ),
      };
    },
  );
  read(
    "getDocument",
    "Read one private invoice",
    { documentId },
    (args) => draft(args.documentId).state.global,
  );
  // The same start as the New invoice button: the issuer comes from the saved
  // profile and the payer from the organization's billing details (ADR 0022).
  add(
    "createDocument",
    "Create a private invoice in " +
      space.sourceLabel +
      ". It starts like the New invoice button: issuer from your saved profile, payer from the organization's billing details. Read it back before asking for either.",
    {},
    async () => ({
      documentId: await space.create({
        organizationBillingDetails: ws?.billingDetails ?? null,
      }),
    }),
  );
  add(
    "addActions",
    "Apply invoice operations in order to a private draft. Inspect the input schemas first.",
    { documentId, actions: z.array(operationInput).min(1) },
    (args) =>
      space.editDraft(
        draft(args.documentId).header.id,
        args.actions.map(invoiceAction),
      ),
  );
  add(
    "deleteDocument",
    "Delete the private draft and its local files. Published copies remain.",
    { documentId },
    (args) => space.deleteDraft(draft(args.documentId).header.id),
  );
  read(
    "getProfile",
    "Read your private contributor profile",
    {},
    () => space.profile,
  );
  const postal = address.partial().nullable();
  const bankFields = z
    .strictObject({
      name: nullable,
      address: postal,
      ABA: nullable,
      BIC: nullable,
      SWIFT: nullable,
      accountNum: nullable,
      accountType: nullable,
      beneficiary: nullable,
      memo: nullable,
    })
    .partial();
  add(
    "saveProfile",
    "Replace supplied private profile fields. Omitted top-level fields stay unchanged.",
    {
      name: str.optional(),
      country: nullable.optional(),
      currency: nullable.optional(),
      address: postal.optional(),
      id: z
        .strictObject({ taxId: nullable, corpRegId: nullable })
        .partial()
        .nullish(),
      contactInfo: z
        .strictObject({ tel: nullable, email: nullable })
        .partial()
        .nullish(),
      paymentRouting: z
        .strictObject({
          bank: bankFields
            .extend({ intermediaryBank: bankFields.nullish() })
            .nullish(),
          wallet: z
            .strictObject({
              rpc: nullable,
              chainName: nullable,
              chainId: nullable,
              address: nullable,
            })
            .partial()
            .nullish(),
        })
        .nullish(),
    },
    (args) => space.saveProfile({ ...space.profile, ...args }),
  );
  if (role?.canSubmitToOrg)
    add(
      "submit",
      "Publish the private invoice fields to the organization without files",
      { draftId: str, replaces: str.optional(), changeNote: str.optional() },
      async (args) => {
        const document = draft(args.draftId);
        await submit({
          ...args,
          replaces: args.replaces ?? null,
          revision: document.header.revision.global,
          ...buildSubmissionPayload(document.state.global, []),
        });
        return "Submitted";
      },
    );
  return tools;
}
