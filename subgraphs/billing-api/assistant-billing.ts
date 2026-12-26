/**
 * Billing for an assistant of another app (assistant.ts): as all readers of an
 * answer see it, in the app's words, with invoices found by their number.
 */
import type { SubmissionStatus } from "../../billing/protocol.js";
import type { SharedBilling } from "./api.js";
import { withoutPrivate } from "./assistant-private.js";

export interface AssistantContext {
  driveId: string;
  /** Who will read the answer, and whose bot it is, by address. */
  readers: readonly string[];
  /** A query to a subgraph by name. Rejects on any error. */
  ask(
    subgraph: string | null,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}
/** Billing as all of these people see it; null while it isn't in use. */
export type ReadShared = (
  driveId: string,
  readers: readonly string[],
) => Promise<SharedBilling | null>;

export type Args = Record<string, unknown>;
export type Row = SharedBilling["submissions"][number];

export const RETURNED = "Returned";
/** The app's words for where an invoice stands (editors/billing/vocabulary.ts). */
export const STATES: Partial<Record<SubmissionStatus, string>> = {
  ISSUED: "In review",
  REJECTED: RETURNED,
  ACCEPTED: "Accepted",
  PAYMENTSCHEDULED: "Scheduled",
  PAYMENTSENT: "Sent",
  PAYMENTISSUE: "Payment problem",
  PAYMENTRECEIVED: "Received",
  PAYMENTCLOSED: "Closed",
};
export const REFUSED = "Rejected for good";
export const stateOf = ({ status, rejection }: Row) =>
  status === "REJECTED" && rejection?.final
    ? REFUSED
    : (STATES[status] ?? "Unknown");

export const same = (text: string) =>
  text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

export const textIn = (args: Args, name: string) => {
  const value = args[name];
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

/** For what isn't of one invoice. */
export const clean = withoutPrivate();

export const NOT_THERE =
  "There is no invoice with this number that everybody who reads this answer may open. Say it like that, and don't guess whether there is one.";

/** The newest version of an invoice, or the one that was asked for. */
export function invoiceNamed(
  shared: SharedBilling,
  args: Args,
): Row | { problem: string; contributors?: string[] } {
  const number = textIn(args, "number") ?? "";
  const name = textIn(args, "contributor");
  const round = args.correction;
  const found = shared.submissions
    .filter(
      (row) =>
        same(row.invoiceNo) === same(number) &&
        (!name || same(row.contributor.name).includes(same(name))) &&
        (round === undefined || (row.round ?? 1) === Number(round)),
    )
    .toSorted((a, b) => (b.round ?? 1) - (a.round ?? 1));
  const people = new Map(
    found.map(({ contributor }) => [contributor.address, contributor.name]),
  );
  if (people.size > 1) {
    return {
      problem: "Several contributors use this number. Say whose you mean.",
      contributors: [...people.values()].map(clean),
    };
  }
  return found[0] ?? { problem: NOT_THERE };
}

/** Billing for everybody who will read the answer, and for whose bot it is. */
export async function open(read: ReadShared, ctx: AssistantContext) {
  // The Switchboard and Billing say first whether the bot's owner is let in.
  const { billingWorkspace } = await ctx.ask(
    "billing-api",
    `query Billing($driveId: String!) { billingWorkspace(driveId: $driveId) { driveId me { address } } }`,
    { driveId: ctx.driveId },
  );
  const { driveId, me } = billingWorkspace as {
    driveId: string;
    me: { address: string };
  };
  const readers = [
    ...new Set([me.address, ...ctx.readers].map((one) => one.toLowerCase())),
  ];
  return { readers, shared: await read(driveId, readers) };
}
