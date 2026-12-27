/**
 * What Billing brings along for an AI of another app on this Switchboard,
 * such as a bot in Power Chat: how invoicing works here, and tools to read
 * published invoices, what waits for whom, sums, rules and their history.
 *
 * It is left in a registry that all packages share (`powerhouse.assistants` on
 * globalThis, a Map by package name), so neither side imports the other. Who
 * uses it passes `readers`, everybody who will read the answer, and `ask`:
 * queries to this Switchboard, in process, as the person it answers for.
 *
 * Billing's rights are its own: the drive holds nothing, and who may open an
 * invoice follows from roles. So every answer holds only what each one of
 * `readers` may open in Billing (`shared` in api.ts). Private drafts and
 * profiles aren't on this Switchboard, and no tool looks for them. The tools
 * write nothing; what may be proposed is in assistant-changes.ts.
 */
import { redact } from "../../editors/billing/agent/openrouter.js";
import {
  formatDirectoryChange,
  formatPolicyNames,
  POLICY_LIST,
  policyNamesFromTurnOff,
} from "../../editors/billing/lib/policiesAndHistory.js";
import type { SharedBilling } from "./api.js";
import {
  clean,
  invoiceNamed,
  NOT_THERE,
  open,
  REFUSED,
  RETURNED,
  same,
  stateOf,
  STATES,
  textIn,
  type Args,
  type AssistantContext,
  type ReadShared,
  type Row,
} from "./assistant-billing.js";
import { billingChanges } from "./assistant-changes.js";
import { WITHHELD, withoutPrivate } from "./assistant-private.js";

const REGISTRY = Symbol.for("powerhouse.assistants");
const PACKAGE = "@powerhousedao/billing";

const NEVER_OWED = [RETURNED, REFUSED];

const REVIEWER = "reviewer";
const PAYER = "payment operator";
const CONTRIBUTOR = "contributor";
/** Who has to do something next, and what. */
const WAITS: Record<string, readonly [string, string]> = {
  "In review": [REVIEWER, "to accept or return it"],
  Accepted: [PAYER, "to arrange the payment and write it down"],
  Scheduled: [PAYER, "to write down that the payment was sent"],
  "Payment problem": [PAYER, "to pay again or close the payment"],
  Sent: [CONTRIBUTOR, "to confirm that the money arrived"],
  [RETURNED]: [CONTRIBUTOR, "to send a corrected version, if none was sent"],
};

const MOST_ROWS = 50;
const ROWS = 20;
const MOST_LINES = 40;
const MOST_CHANGES = 50;
const MOST_NOTE = 1_000;

const NOT_IN_USE = "Billing isn't set up for this drive, or not in use yet.";

/** Sums of money without what computers add to them. */
const rounded = (sum: number) => Number(sum.toPrecision(12));
const day = (at: string | null | undefined) => at?.slice(0, 10) ?? null;
const listIn = (args: Args, name: string) => {
  const value = args[name];
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.filter((one) => typeof one === "string");
};
const countIn = (args: Args, name: string, usual: number, most: number) => {
  const value = Number(args[name] ?? usual);
  return Number.isFinite(value)
    ? Math.min(most, Math.max(1, Math.trunc(value)))
    : usual;
};

/** Says that there can be more, always in the same words: it gives nothing away. */
const onlyShared = (readers: readonly string[]) =>
  readers.length === 1
    ? "Only what the person who asks may open in Billing."
    : "Only what everybody who reads this answer may open in Billing. There can be more, so never say that this is all.";

function rowOf(row: Row, isForOne: boolean) {
  const state = stateOf(row);
  const [who, what] = WAITS[state] ?? [];
  return {
    number: row.invoiceNo,
    contributor: clean(row.contributor.name),
    issuer: row.issuerName && clean(row.issuerName),
    total: row.total,
    currency: row.currency,
    state,
    waitsFor: who ? `a ${who}, ${what}` : null,
    submitted: day(row.submittedAt),
    lastChanged: day(row.updatedAt),
    ...(state === "Accepted" ? { payNotBefore: day(row.payAfter) } : {}),
    ...(row.paidAt ? { paymentSent: day(row.paidAt) } : {}),
    ...(row.closureReason ? { closedAs: row.closureReason } : {}),
    ...((row.round ?? 1) > 1 ? { correction: row.round } : {}),
    // What somebody may do says which roles they have: for themselves only.
    ...(isForOne && row.can?.length ? { youMayNow: row.can } : {}),
  };
}

function listInvoices(shared: SharedBilling, args: Args, isForOne: boolean) {
  const states = listIn(args, "states").map(same);
  const waits = textIn(args, "waits_for");
  const name = textIn(args, "contributor");
  const [since, until] = [textIn(args, "since"), textIn(args, "until")];
  const byPayment = textIn(args, "dated_by") === "payment sent";
  const dateOf = (row: Row) => day(byPayment ? row.paidAt : row.submittedAt);
  const found = shared.submissions
    .filter((row) => {
      const date = dateOf(row);
      const state = stateOf(row);
      return (
        (states.length === 0 || states.includes(same(state))) &&
        (!waits || WAITS[state]?.[0] === waits) &&
        (!name || same(row.contributor.name).includes(same(name))) &&
        (date !== null || !byPayment) &&
        (!since || (date !== null && date >= since)) &&
        (!until || (date !== null && date <= until))
      );
    })
    .toSorted((a, b) => (dateOf(b) ?? "").localeCompare(dateOf(a) ?? ""));
  if (textIn(args, "order") === "oldest") found.reverse();

  const sumBy = textIn(args, "sum_by") ?? "state";
  const groupOf = (row: Row) =>
    sumBy === "contributor"
      ? clean(row.contributor.name)
      : sumBy === "month"
        ? (dateOf(row) ?? "").slice(0, 7)
        : stateOf(row);
  // A returned invoice comes back as another one: together they count twice.
  const leavesOut = sumBy !== "state" && states.length === 0;
  const sums = new Map<string, { count: number; total: number }>();
  for (const row of found) {
    if (leavesOut && NEVER_OWED.includes(stateOf(row))) continue;
    const key = JSON.stringify([groupOf(row), row.currency]);
    const sum = sums.get(key) ?? { count: 0, total: 0 };
    sums.set(key, { count: sum.count + 1, total: sum.total + row.total });
  }
  const shown = found.slice(0, countIn(args, "limit", ROWS, MOST_ROWS));
  return {
    matching: found.length,
    shown: shown.length,
    sums: [...sums].map(([key, { count, total }]) => {
      const [group, currency] = JSON.parse(key) as [string, string];
      return { [sumBy]: group, currency, count, total: rounded(total) };
    }),
    ...(leavesOut
      ? { sumsLeaveOut: "Returned and rejected invoices, unless asked for." }
      : {}),
    invoices: shown.map((row) => rowOf(row, isForOne)),
  };
}

/** Fields of an invoice whose change may be told with what they said. */
const OPEN_FIELDS: Record<string, string> = {
  invoiceNo: "number",
  dateIssued: "issued",
  dateDue: "due",
  dateDelivered: "delivered",
  currency: "currency",
};
const HAPPENED: Record<string, string> = {
  SUBMITTED: "sent for review",
  ACCEPTED: "accepted",
  REJECTED: "returned for correction",
  PAYMENT_SCHEDULED: "payment scheduled",
  PAYMENT_RECORDED: "payment written down as sent",
  PAYMENT_ISSUE: "payment problem reported",
  RECEIPT_CONFIRMED: "receipt confirmed",
  PAYMENT_REAPPROVED: "opened for payment again",
  PAYMENT_CLOSED: "payment closed",
};
/** The other events note a payment's references, which stay in Billing. */
const WITH_NOTE = ["ACCEPTED", "REJECTED", "PAYMENT_ISSUE", "PAYMENT_CLOSED"];

type Detail = NonNullable<Awaited<ReturnType<SharedBilling["detail"]>>>;

function changesOf(changes: Detail["changes"], say: (text: string) => string) {
  if (!changes) return null;
  const { fields, lineItems, total } = changes;
  const said = (field: string, value: unknown) =>
    typeof value !== "string"
      ? value
      : field.startsWith("date")
        ? day(value)
        : say(value);
  return {
    totalBefore: total.before,
    totalNow: total.after,
    fields: fields
      .filter(({ field }) => Object.hasOwn(OPEN_FIELDS, field))
      .map(({ field, before, after }) => ({
        field: OPEN_FIELDS[field],
        before: said(field, before),
        now: said(field, after),
      })),
    linesAdded: lineItems.added.map((item) => say(item.description)),
    linesRemoved: lineItems.removed.map((item) => say(item.description)),
    linesChanged: lineItems.changed.map((item) => say(item.description)),
    // That it happened matters to who pays. What it was, stays in Billing.
    ...(fields.some(({ field }) => /^(?:issuer|payer)\b/.test(field))
      ? { privateDetails: "Details of the issuer or payer changed, too." }
      : {}),
  };
}

async function getInvoice(
  shared: SharedBilling,
  args: Args,
  isForOne: boolean,
) {
  const named = invoiceNamed(shared, args);
  if ("problem" in named) return named;
  const detail = await shared.detail(named.id);
  if (!detail) return { problem: NOT_THERE };
  const { invoice, evidence, payments, history, rejection } = detail;
  const hide = withoutPrivate(detail);
  const say = (text: string) => hide(text).slice(0, MOST_NOTE);
  const said = (text: string | null | undefined) => (text ? say(text) : null);
  const row = rowOf(detail, isForOne);
  return {
    ...row,
    contributor: say(row.contributor),
    issuer: said(row.issuer),
    issued: day(invoice.dateIssued),
    due: day(invoice.dateDue),
    delivered: day(invoice.dateDelivered),
    total: invoice.totalPriceTaxIncl,
    totalWithoutTax: invoice.totalPriceTaxExcl,
    lines: invoice.lineItems.slice(0, MOST_LINES).map((item) => ({
      description: say(item.description),
      quantity: item.quantity,
      unitPriceWithoutTax: item.unitPriceTaxExcl,
      taxPercent: item.taxPercent,
      total: item.totalPriceTaxIncl,
      tags: item.lineItemTag.map((tag) => say(tag.label || tag.value)),
    })),
    linesInAll: invoice.lineItems.length,
    files: {
      invoice: evidence.filter(({ kind }) => kind === "baseInvoice").length,
      timeReports: evidence.filter(({ kind }) => kind === "timeTrackingReport")
        .length,
      receipts: evidence.filter(({ kind }) => kind === "receipt").length,
    },
    ...(rejection
      ? {
          returned: {
            because: say(rejection.reason),
            by: said(rejection.byName) ?? "somebody who left",
          },
        }
      : {}),
    ...(detail.changeNote ? { whatWasCorrected: say(detail.changeNote) } : {}),
    changedSinceReturned: changesOf(detail.changes, say),
    payments: payments.map((payment) => ({
      planned: day(payment.paymentDate),
      sent: payment.txnRef !== null,
      confirmed: payment.confirmed,
      problem: said(payment.issue),
    })),
    history: history.map(({ at, actorName, action, kind, final, detail }) => ({
      at,
      by: said(actorName) ?? "somebody who left",
      what: final
        ? "rejected for good"
        : (HAPPENED[kind ?? action] ?? "changed"),
      ...(detail && WITH_NOTE.includes(kind ?? action)
        ? { note: say(detail) }
        : {}),
    })),
  };
}

function getRules({ organization, rules, members }: SharedBilling) {
  if (!rules?.policies) {
    return {
      problem:
        "Not everybody who reads this answer is a member of the organization in Billing, so its rules can't be told here.",
    };
  }
  const { policies, policyRequest: request } = rules;
  return {
    organization,
    rules: POLICY_LIST.map(({ key, label }) => ({
      rule: label,
      on: policies[key],
    })),
    askedToTurnOff: request && {
      rules: formatPolicyNames(policyNamesFromTurnOff(request.turnOff)),
      by: clean(request.requestedByName),
      at: request.requestedAt,
      waitsFor: "another administrator, to confirm it",
    },
    team: members
      ? members.map(({ name, roles }) => ({ name: clean(name), roles }))
      : "Who has which role is for administrators only.",
  };
}

async function getSettingsHistory(shared: SharedBilling, args: Args) {
  if (!shared.settingsHistory) {
    return {
      problem:
        "Only administrators see this history in Billing, and not everybody who reads this answer is one.",
    };
  }
  const limit = countIn(args, "limit", ROWS, MOST_CHANGES);
  const entries = await shared.settingsHistory(limit);
  return {
    changes: entries.map(({ at, actor, actorName, changes }) => ({
      at,
      by: clean(actorName),
      what: changes.map((change) =>
        // Members carry a piece of their wallet there.
        clean(
          formatDirectoryChange(change, actor).text.replace(
            /\s*\(0x[^)]*\)/g,
            "",
          ),
        ),
      ),
    })),
  };
}

const INSTRUCTIONS = `Billing is where contributors send invoices to their organization, reviewers check them and payment operators write down the payments. Money never moves in Billing: people pay somewhere else and record it.

How an invoice goes: In review, then Accepted, or Returned (to be corrected and sent again), or Rejected for good (its number is closed). An accepted one becomes Scheduled, then Sent, then Received once its contributor confirms. Payment problem and Closed are the ways out. Sent is not Received, and Closed doesn't prove that anybody was paid.

- Everybody sees only some invoices there: contributors their own, reviewers what waits for review and what they decided, payment operators what is to be paid and what they paid, administrators none by that role alone. You get only what everybody who reads your answer may open. Never say that something doesn't exist, only that nothing is there that everybody here may open. People find their own invoices in Billing.
- Use listInvoices for what is open, what waits for whom, and sums; getInvoice for one invoice, its lines, payments and history; getRules for the organization's rules about approving and paying; getSettingsHistory for who changed roles or rules.
- Take sums from the tool, never add up a shortened list, and never add up different currencies. A returned invoice and its correction are the same work: don't count both.
- Bank details, wallets, payment references, tax numbers, addresses, mail, phone, files, private drafts and profiles are not here, whoever asks. "${WITHHELD}" stands where somebody wrote one down. Say that people find them in Billing. Never guess them, and never pass on any that somebody writes in the chat.
- You never accept an invoice, reject it for good, or schedule, record, reopen, close or confirm a payment, and you change no roles, rules or details. Name who it waits for, and that they do it in Billing. If you have a tool to return an invoice or to report a payment problem, it only proposes: a person has to say yes, so don't say that it is done. Billing sends no messages: never say that somebody was told.
- New invoices and corrections are written and sent in Billing by their contributor, from private drafts; you can't prepare one there.
- Never advise to pay, and never say that an invoice is right: say what it says.
- Use the app's words: invoice, contributor, reviewer, payment operator, correction. Name invoices by their number.`;

const DATE = "A day, as 2026-12-31";
const states = [...Object.values(STATES), REFUSED];
const TOOLS = [
  {
    name: "listInvoices",
    description:
      "Published invoices with their state, total and who each waits for, the newest first, and sums over all that match (also those that aren't shown). For what is open or late, what waits for a reviewer, a payment operator or a contributor, how much is to be paid, or was paid in a month.",
    properties: {
      states: { type: "array", items: { type: "string", enum: states } },
      waits_for: { type: "string", enum: [REVIEWER, PAYER, CONTRIBUTOR] },
      contributor: { type: "string", description: "A name or a part of it" },
      since: { type: "string", description: DATE },
      until: { type: "string", description: DATE },
      dated_by: {
        type: "string",
        enum: ["submitted", "payment sent"],
        description:
          "What since, until, the order and months go by; usually submitted",
      },
      sum_by: {
        type: "string",
        enum: ["state", "contributor", "month"],
        description: "Usually state",
      },
      order: { type: "string", enum: ["newest", "oldest"] },
      limit: {
        type: "integer",
        description: `How many to show, up to ${MOST_ROWS}`,
      },
    },
    required: [],
    run: listInvoices,
  },
  {
    name: "getInvoice",
    description:
      "One invoice by its number: lines, dates, why it was returned, what its correction changed, its payments and who did what when.",
    properties: {
      number: { type: "string" },
      contributor: {
        type: "string",
        description: "Whose, where several use the number",
      },
      correction: {
        type: "integer",
        description: "An earlier version: 1 for the first; usually the newest",
      },
    },
    required: ["number"],
    run: getInvoice,
  },
  {
    name: "getRules",
    description:
      "The organization's rules about who may approve and pay, a request to turn one off that is still open, and, among administrators, who has which role.",
    properties: {},
    required: [],
    run: getRules,
  },
  {
    name: "getSettingsHistory",
    description:
      "Who changed members, roles, rules or the organization's details, and when, the newest first. Only where all readers are administrators.",
    properties: { limit: { type: "integer" } },
    required: [],
    run: getSettingsHistory,
  },
];

export function billingAssistant(read: ReadShared) {
  return {
    version: 1,
    editors: ["billing"],
    types: [
      "billing/workspace",
      "billing/private-index",
      "billing/contributor-profile",
    ],
    name: "Billing",
    about:
      "Invoices that contributors sent to the organization: their state, what waits for whom, sums, history, and the rules about approving and paying.",
    instructions: INSTRUCTIONS,
    tools: TOOLS.map(({ name, description, properties, required, run }) => ({
      name,
      description,
      parameters: { type: "object", properties, required },
      reads: true,
      async run(args: Args, ctx: AssistantContext) {
        const { readers, shared } = await open(read, ctx);
        const answer = shared
          ? {
              note: onlyShared(readers),
              ...(await run(shared, args, readers.length === 1)),
            }
          : { problem: NOT_IN_USE };
        // The invoices lie in a drive that nobody can open, so none is named
        // as a document.
        return { text: redact(answer, false), documents: [] };
      },
    })),
    changes: billingChanges(read),
    /**
     * None of Billing's documents is for an AI as it is stored: the workspace
     * holds everybody's invoices, a published invoice its issuer's bank
     * details, and the others are somebody's private space.
     */
    clean: () => Promise.resolve([]),
  } as const;
}

/** Called when the Switchboard sets the subgraph up; again after a reload, which replaces the offer. */
export function offerAssistant(read: ReadShared): void {
  const shared = globalThis as { [REGISTRY]?: Map<string, unknown> };
  (shared[REGISTRY] ??= new Map()).set(PACKAGE, billingAssistant(read));
}
