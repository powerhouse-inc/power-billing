/**
 * What a bot of another app may propose to change in Billing. Two things,
 * both words to a colleague about an invoice: sending it back for correction,
 * and reporting a problem with its payment. Always with a click.
 *
 * Billing writes down who decided, and its rules for approving and paying
 * rest on that name. A change through a bot runs in the name of the bot's
 * owner, whoever pressed. So it is only there where the two are the same:
 * where nobody but the owner reads. Anywhere else a colleague could decide
 * about their own invoice in the owner's name, or approve and pay the same one.
 *
 * Not offered, on purpose: accepting (whoever does has to look at the files
 * and the bank details, and neither is here), rejecting for good, everything
 * that schedules, records, reopens, closes or confirms a payment, and
 * members, roles, rules and the organization's details.
 */
import {
  invoiceNamed,
  open,
  stateOf,
  type Args,
  type AssistantContext,
  type ReadShared,
} from "./assistant-billing.js";
import { withoutPrivate } from "./assistant-private.js";

export interface ChangeContext extends AssistantContext {
  /** A mutation to a subgraph by name, as the bot's owner. */
  change(
    subgraph: string | null,
    mutation: string,
    variables?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  /** Names of people. */
  by: { bot: string; owner: string; asker: string; decided: string };
}

type Todo = {
  submissionId: string;
  number: string;
  /** Its state and when it last changed. */
  basis: string;
  text: string;
  paymentId: string | null;
};

const MOST_TEXT = 1_000;
const ONLY_OWNER =
  "Billing writes down who decides. So this only works when you write to your own bot directly, or in Billing.";
const CHANGED = "The invoice changed in the meantime, so nothing was done.";

const oneLine = { type: "object", required: ["number", "text"] } as const;
const propertiesOf = (text: string) => ({
  number: { type: "string", description: "The invoice's number" },
  contributor: {
    type: "string",
    description: "Whose, where several use the number",
  },
  text: { type: "string", description: text },
});

type Kind = {
  name: string;
  label: string;
  about: string;
  description: string;
  text: string;
  /** What Billing has to offer the owner on the invoice for it. */
  needs: "reject" | "reportPaymentIssue";
  refused: string;
  title(number: string): string;
  after: string;
  textIs: string;
  then(contributor: string): string;
  done(number: string): string;
  mutation: string;
  input(todo: Todo): Record<string, unknown>;
};

const RETURN: Kind = {
  name: "returnInvoice",
  label: "Return an invoice for correction",
  about:
    "Sends an invoice in review back to its contributor with a reason. Only in a direct conversation with your own bot.",
  description:
    "Proposes to send an invoice that is in review back to its contributor, with what they have to correct. For a reviewer who said that they want this, and why: ask if they didn't say what to correct. It doesn't reject the invoice for good; that is for people in Billing.",
  text: "What the contributor has to correct, in the reviewer's own words. No bank details, tax numbers, addresses, mail or phone",
  needs: "reject",
  refused:
    "You can't return this invoice. It has to be in review, with no other decision on its way, and you have to be a reviewer who may decide on it.",
  title: (number) => `Return invoice ${number} for correction`,
  after: "Returned",
  textIs: "Reason",
  then: (contributor) =>
    `${contributor} finds the reason in Billing and can send a corrected version. Billing sends no message about it. You can't take this back.`,
  done: (number) =>
    `Invoice ${number} was returned for correction. Its contributor sees that in Billing, which sends no message about it: tell them.`,
  mutation: `mutation Return($driveId: String!, $input: BillingApiRejectInput!) {
    billingReject(driveId: $driveId, input: $input) { submission { id } }
  }`,
  input: ({ submissionId, text }) => ({
    submissionId,
    reason: text,
    final: false,
  }),
};

const REPORT: Kind = {
  name: "reportPaymentProblem",
  label: "Report a payment problem",
  about:
    "Marks the payment of an invoice as a problem, with what is wrong. Moves no money. Only in a direct conversation with your own bot.",
  description:
    "Proposes to report a problem with an invoice's payment, such as money that didn't arrive. For the contributor once the payment was sent, or for a payment operator. Only when they said what is wrong: ask if they didn't. It is about the invoice's latest payment.",
  text: "What is wrong and since when, in the person's own words. No bank details or payment references",
  needs: "reportPaymentIssue",
  refused:
    "You can't report a problem with this payment. As its contributor you can once it was sent, as a payment operator once it is scheduled, and not while another decision is on its way.",
  title: (number) => `Report a problem with the payment of invoice ${number}`,
  after: "Payment problem",
  textIs: "What is wrong",
  then: () =>
    "A payment operator has to settle it before the invoice goes on. No money moves by this.",
  done: (number) =>
    `The problem with the payment of invoice ${number} was reported. A payment operator has to settle it in Billing, which sends no message about it: tell one.`,
  mutation: `mutation Report($driveId: String!, $input: BillingApiReportPaymentIssueInput!) {
    billingReportPaymentIssue(driveId: $driveId, input: $input) { submission { id } }
  }`,
  input: ({ submissionId, paymentId, text }) => ({
    submissionId,
    paymentId,
    issue: text,
  }),
};

const basisOf = ({
  status,
  updatedAt,
}: {
  status: string;
  updatedAt: string;
}) => `${status}@${updatedAt}`;

export function billingChanges(read: ReadShared) {
  /** Billing as the owner sees it, if nobody else is here. */
  const asOwner = async (ctx: AssistantContext) => {
    const { readers, shared } = await open(read, ctx);
    if (readers.length !== 1) throw new Error(ONLY_OWNER);
    if (!shared) throw new Error("Billing isn't in use on this drive.");
    return shared;
  };
  return [RETURN, REPORT].map((kind) => ({
    name: kind.name,
    label: kind.label,
    about: kind.about,
    description: kind.description,
    parameters: { ...oneLine, properties: propertiesOf(kind.text) },
    careful: true,
    async plan(args: Args, ctx: AssistantContext) {
      const shared = await asOwner(ctx);
      const row = invoiceNamed(shared, args);
      if ("problem" in row) throw new Error(row.problem);
      const detail = await shared.detail(row.id);
      if (!detail) throw new Error(kind.refused);
      const may = [...(row.can ?? []), ...(row.problemActions ?? [])];
      if (!may.includes(kind.needs)) throw new Error(kind.refused);
      const text = (typeof args.text === "string" ? args.text : "")
        .replace(/[\p{C}\s]+/gu, " ")
        .trim();
      if (!text || text.length > MOST_TEXT)
        throw new Error(
          `Say what is wrong, in up to ${MOST_TEXT.toLocaleString("en")} letters.`,
        );
      if (withoutPrivate(detail)(text) !== text)
        throw new Error(
          "Leave out bank details, tax numbers, addresses, mail and phone. Those belong in Billing.",
        );
      const contributor = row.contributor.name;
      const todo: Todo = {
        submissionId: row.id,
        number: row.invoiceNo,
        basis: basisOf(row),
        text,
        paymentId: detail.payments.at(-1)?.id ?? null,
      };
      return {
        title: kind.title(row.invoiceNo).slice(0, 120),
        lines: [
          { label: "Invoice", after: `${row.invoiceNo} from ${contributor}` },
          { label: "Total", after: `${row.total} ${row.currency}` },
          { label: "State", before: stateOf(row), after: kind.after },
          { label: kind.textIs, after: text },
          { label: "Then", after: kind.then(contributor) },
        ],
        // Nobody has the Switchboard's right to write to an invoice: Billing
        // decides by role, and `asOwner` and Billing itself see to that here.
        // So the drive is what is named. Without any, a chat refuses the plan.
        // An older Power Chat asks for the right to write there, which Billing
        // gives no member. A newer one asks `may` instead (ADR 0028).
        touches: [ctx.driveId],
        basis: `${row.id} ${todo.basis}`,
        todo,
      };
    },
    /**
     * For the bot's owner alone, about an invoice they see. Whether their role
     * lets them, and the invoice's state, `plan` says with a reason.
     */
    async may(who: string, todo: unknown, ctx: AssistantContext) {
      const { readers, shared } = await open(read, ctx);
      if (readers.length !== 1 || readers[0] !== who.toLowerCase())
        return false;
      const { submissionId } = todo as Todo;
      return !!shared?.submissions.some(({ id }) => id === submissionId);
    },
    async run(todo: unknown, ctx: ChangeContext) {
      const given = todo as Todo;
      const shared = await asOwner(ctx);
      const { owner, decided } = ctx.by;
      if (decided !== owner) throw new Error(ONLY_OWNER);
      const row = shared.submissions.find(
        ({ id }) => id === given.submissionId,
      );
      if (!row || basisOf(row) !== given.basis) throw new Error(CHANGED);
      await ctx.change("billing-api", kind.mutation, {
        driveId: ctx.driveId,
        input: kind.input(given),
      });
      return { text: kind.done(given.number), documents: [] };
    },
  }));
}
