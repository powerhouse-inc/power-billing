/**
 * What Billing offers an AI of another app: read through the real rules, for
 * readers of every role, and held against what the API shows each of them.
 */
import { describe, expect, it } from "vitest";
import {
  getStageMeta,
  isFinalRejection,
} from "../../../editors/billing/vocabulary.js";
import { billingAssistant, offerAssistant } from "../assistant.js";
import { REFUSED, STATES } from "../assistant-billing.js";
import { withoutPrivate } from "../assistant-private.js";
import { RITA2, team } from "./access-fixtures.js";
import { execute } from "./graphql.js";
import {
  ADMIN,
  ALICE,
  as,
  BOB,
  DRIVE,
  ok,
  OPERATOR,
  PAYER,
  REVIEWER,
  STRANGER,
} from "./harness.js";

type Billing = Awaited<ReturnType<typeof team>>;

/** Asks a tool as a chat would: `owner` has the bot, `others` read along. */
async function told(
  t: Billing,
  tool: string,
  args: Record<string, unknown>,
  owner: string,
  ...others: string[]
) {
  const offer = billingAssistant(t.api.shared);
  const { text, documents } = await offer.tools
    .find(({ name }) => name === tool)!
    .run(args, {
      driveId: DRIVE,
      readers: [owner, ...others],
      ask: async (subgraph, query, variables = {}) => {
        expect(subgraph).toBe("billing-api");
        const request = as(owner);
        t.documents.markQuery(request);
        const { data, errors } = (await execute(
          t.schema,
          query,
          variables,
          request,
        )) as {
          data?: Record<string, unknown>;
          errors?: { message: string }[];
        };
        if (errors?.length) throw new Error(errors[0].message);
        return data!;
      },
    });
  // They lie in a drive that nobody can open.
  expect(documents).toEqual([]);
  return { text, answer: JSON.parse(text) as Record<string, any> };
}
const numbers = ({ answer }: Awaited<ReturnType<typeof told>>) =>
  (answer.invoices as { number: string }[]).map(({ number }) => number).sort();

/** One invoice in every state that roles make a difference in. */
async function everyState() {
  const t = await team();
  const run = async (who: string, command: Record<string, unknown>) =>
    ok(await t.command(who, command)).submission!;
  const pay = async (submissionId: string) => {
    await run(REVIEWER, { type: "accept", submissionId });
    const { payments } = await run(PAYER, {
      ...{ type: "schedulePayment", submissionId },
      processorRef: "wire-778899",
    });
    return { submissionId, paymentId: payments[0].id };
  };
  const ids: Record<string, string> = {};
  const submit = async (who: string, number: string, extra = {}) => {
    const { id } = await t.submit(who, `draft-${number}`, extra, number);
    ids[number] = id;
    return id;
  };
  await submit(ALICE, "A-1");
  await submit(REVIEWER, "R-1");
  await run(REVIEWER, {
    type: "accept",
    submissionId: await submit(BOB, "B-2"),
  });
  const returned = await submit(ALICE, "A-3");
  await run(RITA2, {
    ...{ type: "reject", submissionId: returned, final: false },
    reason: "October is missing. Is PT50 0000 still your account?",
  });
  await run(RITA2, {
    ...{ type: "reject", submissionId: await submit(BOB, "B-4") },
    ...{ final: true, reason: "Not ours." },
  });
  const sent = await pay(await submit(ALICE, "A-5"));
  await run(PAYER, { type: "recordPayment", ...sent, txRef: "tx-55667788" });
  const received = await pay(await submit(BOB, "B-6"));
  await run(PAYER, { type: "recordPayment", ...received, txRef: "tx-9" });
  await run(BOB, { type: "confirmReceipt", ...received, amount: 5000 });
  const closed = await submit(ALICE, "A-7");
  await run(REVIEWER, { type: "accept", submissionId: closed });
  await run(PAYER, {
    ...{ type: "closePayment", submissionId: closed, reason: "CANCELLED" },
  });
  return { ...t, ids, run };
}

describe("what Billing offers bots of other apps", () => {
  it("is left in the shared registry and only reads", () => {
    const registry = Symbol.for("powerhouse.assistants");
    const shared = globalThis as {
      [key: symbol]:
        | Map<string, ReturnType<typeof billingAssistant>>
        | undefined;
    };
    shared[registry] = undefined;
    const read = () => Promise.resolve(null);
    offerAssistant(read);
    offerAssistant(read);
    expect([...shared[registry]!.keys()]).toEqual(["@powerhousedao/billing"]);
    const offer = shared[registry]!.get("@powerhousedao/billing")!;
    expect(offer).toMatchObject({ version: 1, editors: ["billing"] });
    expect(offer.tools.every(({ reads }) => reads)).toBe(true);
    shared[registry] = undefined;
  });

  it("uses the app's words for every state", () => {
    for (const [status, label] of Object.entries(STATES))
      expect(getStageMeta(status as keyof typeof STATES)[0]).toBe(label);
    const refused = { status: "REJECTED", rejection: { final: true } } as const;
    expect(getStageMeta("REJECTED", isFinalRejection(refused))[0]).toBe(
      REFUSED,
    );
  });

  it("gives an AI none of its documents as they are stored", async () => {
    await expect(
      billingAssistant(() => Promise.resolve(null)).clean(),
    ).resolves.toEqual([]);
  });

  it("holds only what each reader can open in the app, whoever they are", async () => {
    const t = await everyState();
    const people = [ADMIN, ALICE, BOB, REVIEWER, RITA2, PAYER, STRANGER];
    const opens = new Map<string, Set<string>>();
    for (const who of people) {
      const can = new Set<string>();
      for (const [number, submissionId] of Object.entries(t.ids)) {
        const got = await t.command(who, {
          type: "getSubmission",
          submissionId,
        });
        if (got.ok) can.add(number);
      }
      opens.set(who, can);
    }
    // The roles do make a difference here.
    expect([...opens.values()].map(({ size }) => size)).toEqual([
      0, 4, 3, 6, 4, 4, 0,
    ]);
    const all = Object.keys(t.ids).sort();
    for (const owner of people.slice(0, -1)) {
      for (const other of people) {
        for (const third of [other, ALICE, PAYER]) {
          const readers = [owner, other, third];
          expect(
            numbers(await told(t, "listInvoices", {}, owner, ...readers)),
          ).toEqual(
            all.filter((one) => readers.every((p) => opens.get(p)!.has(one))),
          );
        }
      }
    }
  });

  it("opens an invoice only for all, in the same words as one that isn't there", async () => {
    const t = await everyState();
    const mine = await told(t, "getInvoice", { number: "A-1" }, REVIEWER);
    expect(mine.answer).toMatchObject({ number: "A-1", contributor: "Alice" });
    const closed = await told(
      t,
      "getInvoice",
      { number: "A-1" },
      ...([REVIEWER, PAYER] as const),
    );
    const missing = await told(
      t,
      "getInvoice",
      { number: "Z-9" },
      ...([REVIEWER, PAYER] as const),
    );
    expect(closed.text).toBe(missing.text);
  });

  it("asks as the bot's owner first, and counts them among the readers", async () => {
    const t = await everyState();
    await expect(told(t, "listInvoices", {}, STRANGER, ALICE)).rejects.toThrow(
      "do not have access",
    );
    // Power Chat said only who else reads it.
    const offer = billingAssistant(t.api.shared);
    const { text } = await offer.tools[0].run(
      {},
      {
        driveId: DRIVE,
        readers: [ALICE],
        ask: () =>
          Promise.resolve({
            billingWorkspace: { driveId: DRIVE, me: { address: BOB } },
          }),
      },
    );
    expect(JSON.parse(text)).toMatchObject({ matching: 0 });
    await expect(t.api.shared(DRIVE, [])).rejects.toThrow("Nobody");
  });

  it("follows a role and a membership as soon as they change", async () => {
    const t = await everyState();
    const review = { waits_for: "reviewer" };
    expect(numbers(await told(t, "listInvoices", review, RITA2))).toEqual([
      "A-1",
      "R-1",
    ]);
    const { directory } = ok(await t.workspace(ADMIN));
    const members = directory!.members.map((member) =>
      member.address === RITA2 ? { ...member, roles: ["contributor"] } : member,
    );
    await t.saveTeam(members);
    expect(numbers(await told(t, "listInvoices", review, RITA2))).toEqual([]);
    // Without the drive somebody is a former member, who sees their own.
    t.host.revokeDriveRead(REVIEWER);
    const read = await t.api.shared(DRIVE, [REVIEWER]);
    expect(read!.submissions.map(({ invoiceNo }) => invoiceNo)).toEqual([
      "R-1",
    ]);
  });

  it("never tells bank details, tax numbers, addresses or references, even to those who see them", async () => {
    const t = await everyState();
    const alone: string[] = [];
    for (const number of ["A-1", "A-3", "A-5"]) {
      const { text } = await told(t, "getInvoice", { number }, ALICE);
      alone.push(text);
    }
    alone.push((await told(t, "listInvoices", {}, PAYER)).text);
    alone.push((await told(t, "getInvoice", { number: "A-5" }, PAYER)).text);
    const all = alone.join("\n");
    expect(all).toContain("October is missing. Is [withheld] still");
    expect(all).not.toMatch(
      /PT50|T-1\b|1 Main|Lisbon|alice@|wire-|tx-|CHECKING|attachment:|0x|Timesheet/i,
    );
    expect(all).not.toMatch(/sub_|payments":\[\{"id/);
  });

  it("says what waits for whom, and what one may do only to them alone", async () => {
    const t = await everyState();
    const { answer } = await told(
      t,
      "listInvoices",
      { waits_for: "payment operator" },
      PAYER,
    );
    expect(answer.invoices).toMatchObject([
      {
        ...{ number: "B-2", state: "Accepted", youMayNow: ["schedulePayment"] },
        waitsFor:
          "a payment operator, to arrange the payment and write it down",
      },
    ]);
    const { text } = await told(t, "listInvoices", {}, RITA2, REVIEWER);
    expect(text).toContain("A-1");
    expect(text).not.toContain("youMayNow");
    expect(text).toContain("There can be more");
  });

  it("sums by currency over all that match, not only over what it shows", async () => {
    const t = await everyState();
    const { answer } = await told(t, "listInvoices", { limit: 1 }, PAYER);
    expect(answer).toMatchObject({ matching: 4, shown: 1 });
    expect(answer.sums).toContainEqual({
      ...{ state: "Accepted", currency: "USD", count: 1, total: 5000 },
    });
    const by = await told(t, "listInvoices", { sum_by: "contributor" }, ALICE);
    // The returned one isn't owed.
    expect(by.answer).toMatchObject({
      matching: 4,
      sums: [{ contributor: "Alice", currency: "USD", count: 3, total: 15000 }],
    });
  });

  it("tells what a correction changed only to those who may open the first version", async () => {
    const t = await everyState();
    const fixed = await t.command(ALICE, {
      type: "submit",
      submissionKey: "draft-A-3:2",
      invoice: {
        invoiceNo: "A-3",
        ...{ dateIssued: "2026-12-02", dateDue: "2026-12-31" },
        currency: "USD",
        issuer: {
          name: "Alice Consulting",
          id: { taxId: "T-2222", corpRegId: null },
        },
        payer: { name: "Acme" },
        lineItems: [
          {
            ...{ id: "l1", description: "Design, October", quantity: 10 },
            ...{ currency: "USD", taxPercent: 0, unitPriceTaxExcl: 500 },
            ...{ unitPriceTaxIncl: 500, totalPriceTaxExcl: 5000 },
            ...{ totalPriceTaxIncl: 5000, receipts: [], lineItemTag: [] },
          },
        ],
      },
      evidence: [],
      replaces: t.ids["A-3"],
      changeNote: "October is in now",
    });
    const { id } = ok(fixed).submission!;
    const [first, second] = [
      await told(t, "getInvoice", { number: "A-3" }, RITA2),
      await told(t, "getInvoice", { number: "A-3" }, ALICE, RITA2),
    ];
    for (const { answer } of [first, second]) {
      expect(answer).toMatchObject({
        ...{ correction: 2, whatWasCorrected: "October is in now" },
        changedSinceReturned: {
          fields: [
            { field: "issued", before: "2026-12-01", now: "2026-12-02" },
          ],
          linesChanged: ["Design, October"],
          privateDetails: expect.any(String) as string,
        },
      });
    }
    // Rita accepts it, and the version before stays Rex's and Alice's.
    await t.run(REVIEWER, { type: "accept", submissionId: id });
    const { answer } = await told(
      t,
      "getInvoice",
      { number: "A-3" },
      ...([ALICE, REVIEWER] as const),
    );
    expect(answer).toMatchObject({ correction: 2, changedSinceReturned: null });
    const old = { number: "A-3", correction: 1 };
    expect(
      (await told(t, "getInvoice", old, ALICE, REVIEWER)).answer.problem,
    ).toBeDefined();
    expect((await told(t, "getInvoice", old, ALICE, RITA2)).answer.state).toBe(
      "Returned",
    );
  });

  it("tells the rules to members, and roles and history to administrators", async () => {
    const t = await everyState();
    const rules = (...who: [string, ...string[]]) =>
      told(t, "getRules", {}, ...who);
    expect((await rules(ALICE, PAYER)).answer).toMatchObject({
      organization: "Acme",
      team: "Who has which role is for administrators only.",
    });
    expect((await rules(OPERATOR, ALICE)).answer.problem).toContain("member");
    expect((await rules(ADMIN)).answer.team).toContainEqual({
      ...{ name: "Paul", roles: ["payments"] },
    });
    const history = await told(t, "getSettingsHistory", {}, ADMIN);
    expect(history.text).toContain("Added Paul with");
    expect(history.text).not.toContain("0x");
    expect(
      (await told(t, "getSettingsHistory", {}, ADMIN, ALICE)).answer.problem,
    ).toContain("administrators");
  });

  it("writes nothing", async () => {
    const t = await everyState();
    const before = JSON.stringify(ok(await t.workspace(ADMIN)));
    t.documents.beforeWorkspaceDispatch = () =>
      Promise.reject(new Error("a write"));
    await told(t, "getInvoice", { number: "A-1" }, ALICE);
    await told(t, "listInvoices", {}, PAYER);
    expect(
      JSON.stringify(ok(await t.workspace(ADMIN))).replace(
        /"serverTime.*?,/,
        "",
      ),
    ).toBe(before.replace(/"serverTime.*?,/, ""));
  });
});

describe("what people wrote about private things", () => {
  const hide = withoutPrivate();
  it.each([
    "Pay to DE89 3704 0044 0532 0130 00 please",
    "GB82WEST12345698765432",
    "gb82west12345698765432",
    "my mail is mira@example.com",
    "wallet 0x52908400098527886E0F7030069857D2E4169EE7",
    "call +49 (30) 1234-5678",
    "account 1234 5678 90",
    "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
  ])("takes %s out", (text) => {
    expect(hide(text)).toContain("[withheld]");
    expect(hide(text)).not.toMatch(/\d{4}|@/);
  });
  it.each([
    "10 hours on 2026-12-01 - 2026-12-24, 1,250.50 USD",
    "Invoice INV-2026-0007",
    "Design work for the October release",
  ])("leaves %s", (text) => {
    expect(hide(text)).toBe(text);
  });
});
