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
export type Confirm = (preview: string) => Promise<boolean>;
export interface Tool {
  definition: {
    type: "function";
    function: { name: string; description: string; parameters: unknown };
  };
  run: (args: unknown, confirm: Confirm) => Promise<unknown>;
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
) {
  const tools = new Map<string, Tool>();
  const ws = billing.workspace;
  const role = ws && deriveRoleViewModel(ws);
  const org = ws?.organization?.name;
  function add<S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    execute: (
      arg: z.output<z.ZodObject<S>>,
      confirm: Confirm,
    ) => Promise<unknown>,
  ) {
    const schema = z.strictObject(shape);
    tools.set(name, {
      definition: {
        type: "function",
        function: { name, description, parameters: z.toJSONSchema(schema) },
      },
      run: (args, confirm) => execute(schema.parse(args), confirm),
    });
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
    add(name, description, shape, async (args, confirm) => {
      const input = { type: name, ...args } as Command;
      let invoice;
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
        invoice = {
          number: sub.invoiceNo,
          contributor: sub.contributor,
          status: sub.status,
          total: sub.total,
          currency: sub.currency,
        };
      }
      if (
        !(await confirm(
          JSON.stringify({ organization: org, invoice, ...input }, null, 2),
        ))
      )
        return "Declined";
      return command(input);
    });
  }
  if (role && !role.privateOnly && !role.shellLocked) {
    add("workspace", "Read current queues, permissions and settings", {}, () =>
      billing.readWorkspace(),
    );
    if (role.canViewInvoices) {
      add("getSubmission", "Read one published invoice", target, (args) =>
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
      add(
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
  add(
    "privateWorkspace",
    "Read private profile and list private drafts",
    {},
    () =>
      Promise.resolve({
        profile: space.profile,
        linkedCopies: space.drafts
          .filter((d) => !unsubmitted.has(d.header.id))
          .map((d) => ({
            draftId: d.header.id,
            invoiceNo: d.state.global.invoiceNo,
          })),
        drafts: space.drafts
          .filter((d) => unsubmitted.has(d.header.id))
          .map((d) => ({
            draftId: d.header.id,
            invoiceNo: d.state.global.invoiceNo,
          })),
      }),
  );
  const draftId = str;
  function draft(id: string) {
    const doc = space.drafts.find((d) => d.header.id === id);
    if (!doc) throw new Error("Unknown draft");
    return doc;
  }
  add("readDraft", "Read private invoice fields", { draftId }, (args) =>
    Promise.resolve(draft(args.draftId).state.global),
  );
  add(
    "createDraft",
    "Create a private invoice using saved defaults",
    {},
    async (_, confirm) =>
      (await confirm(
        "Create private draft in " +
          space.sourceLabel +
          " using your saved defaults?",
      ))
        ? space.create()
        : "Declined",
  );
  add(
    "editDraft",
    "Update private draft fields",
    {
      draftId,
      changes: z
        .strictObject({
          invoiceNo: str,
          currency: str,
          dateIssued: str,
          dateDue: str,
          dateDelivered: str,
          notes: z.string(),
        })
        .partial(),
    },
    async (args, confirm) => {
      const doc = draft(args.draftId);
      if (
        !(await confirm(
          JSON.stringify(
            {
              type: "editDraft",
              location: space.locations[args.draftId],
              invoiceNo: doc.state.global.invoiceNo,
              ...args,
            },
            null,
            2,
          ),
        ))
      )
        return "Declined";
      await space.editDraft(args.draftId, args.changes);
      return "Saved";
    },
  );
  add(
    "editProfile",
    "Update private profile name, country or currency",
    { name: str.optional(), currency: str.optional(), country: str.optional() },
    async (args, confirm) => {
      if (
        !(await confirm(
          JSON.stringify({ type: "editProfile", ...args }, null, 2),
        ))
      )
        return "Declined";
      await space.saveProfile({ ...space.profile, ...args });
      return "Saved";
    },
  );
  if (role?.canSubmitToOrg)
    add(
      "submit",
      "Publish invoice fields only, without files",
      { draftId, replaces: str.optional(), changeNote: str.optional() },
      async (args, confirm) => {
        const doc = draft(args.draftId);
        const payload = {
          ...args,
          replaces: args.replaces ?? null,
          revision: doc.header.revision.global,
          ...buildSubmissionPayload(doc.state.global, []),
        };
        if (
          !(await confirm(
            JSON.stringify(
              {
                type: "Publish invoice without files",
                organization: org,
                ...payload,
              },
              null,
              2,
            ),
          ))
        )
          return "Declined";
        await submit(payload);
        return "Submitted";
      },
    );
  return tools;
}
