/**
 * What a bot may propose to change in Billing: only for its owner alone, by
 * Billing's own rules, exactly as it was shown, and once.
 */
import { describe, expect, it } from "vitest";
import { billingAssistant } from "../assistant.js";
import type { ChangeContext } from "../assistant-changes.js";
import { RITA2, team } from "./access-fixtures.js";
import { execute } from "./graphql.js";
import {
  ADMIN,
  ALICE,
  as,
  BOB,
  DRIVE,
  ok,
  PAYER,
  REVIEWER,
} from "./harness.js";
import { MOST_OF_AN_ANSWER, planFrom } from "./power-chat-limits.fixture.js";

type Billing = Awaited<ReturnType<typeof team>>;

/** A bot of `owner`, whose answers `others` read along. */
function bot(t: Billing, owner: string, ...others: string[]) {
  const calls: string[] = [];
  const send = async (query: string, variables = {}, isWrite = false) => {
    const request = as(owner);
    if (!isWrite) t.documents.markQuery(request);
    const { data, errors } = (await execute(
      t.schema,
      query,
      variables,
      request,
    )) as { data?: Record<string, unknown>; errors?: { message: string }[] };
    if (errors?.length) throw new Error(errors[0].message);
    return data!;
  };
  const ctx: ChangeContext = {
    driveId: DRIVE,
    readers: [owner, ...others],
    ask: (_subgraph, query, variables) => send(query, variables),
    change: (subgraph, query, variables) => {
      calls.push(`${subgraph}: ${/billing\w+/.exec(query)?.[0]}`);
      return send(query, variables, true);
    },
    by: { bot: "Ledger", owner: "Rex", asker: "Rex", decided: "Rex" },
  };
  const change = (name: string) =>
    billingAssistant(t.api.shared).changes.find((one) => one.name === name)!;
  return {
    calls,
    /** As Power Chat has it: it refuses a plan that is no card. */
    plan: async (name: string, args: Record<string, unknown>) => {
      const plan = await change(name).plan(args, ctx);
      planFrom(plan);
      return plan;
    },
    may: (name: string, who: string, todo: unknown) =>
      change(name).may(who.toLowerCase(), todo, ctx),
    run: (name: string, todo: unknown, by: Partial<ChangeContext["by"]> = {}) =>
      change(name).run(JSON.parse(JSON.stringify(todo)), {
        ...ctx,
        by: { ...ctx.by, ...by },
      }),
  };
}

const statusOf = async (t: Billing, id: string, who = ALICE) =>
  ok(await t.command(who, { type: "getSubmission", submissionId: id }))
    .submission!;

async function paid(t: Billing) {
  const { id } = await t.submit(ALICE, "a-2", {}, "A-2");
  ok(await t.command(REVIEWER, { type: "accept", submissionId: id }));
  const { payments } = ok(
    await t.command(PAYER, {
      ...{ type: "schedulePayment", submissionId: id, processorRef: "wire-1" },
    }),
  ).submission!;
  ok(
    await t.command(PAYER, {
      ...{ type: "recordPayment", submissionId: id, txRef: "tx-1" },
      paymentId: payments[0].id,
    }),
  );
  return id;
}

const REASON = { number: "A-1", text: "The hours of October are missing" };

describe("what a bot may propose to change in Billing", () => {
  it("is two things, neither of which approves or pays, both with a click", () => {
    const { changes } = billingAssistant(() => Promise.resolve(null));
    expect(changes.map(({ name, careful }) => [name, careful])).toEqual([
      ["returnInvoice", true],
      ["reportPaymentProblem", true],
    ]);
    for (const { label, about } of changes) {
      expect(label.length).toBeLessThanOrEqual(60);
      expect(about.length).toBeLessThanOrEqual(200);
    }
  });

  it("returns an invoice as it was shown, in its owner's name, and once", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "a-1", {}, "A-1");
    const rex = bot(t, RITA2);
    const plan = await rex.plan("returnInvoice", REASON);
    expect(plan).toMatchObject({
      title: "Return invoice A-1 for correction",
      // Power Chat refuses a plan that names nothing it touches.
      touches: [DRIVE],
      lines: expect.arrayContaining([
        { label: "State", before: "In review", after: "Returned" },
        { label: "Reason", after: REASON.text },
      ]) as unknown,
    });
    expect((await statusOf(t, id)).status).toBe("ISSUED");
    expect(rex.calls).toEqual([]);

    const { text } = await rex.run("returnInvoice", plan.todo);
    expect(text).toMatch(
      /^Invoice A-1 was returned for correction\..* sends no message/,
    );
    const { rejection, history } = await statusOf(t, id);
    expect(rejection).toMatchObject({ reason: REASON.text, final: false });
    expect(history.at(-1)!.actor).toBe(RITA2);
    await expect(rex.run("returnInvoice", plan.todo)).rejects.toThrow(
      "nothing was done",
    );
    expect(rex.calls).toEqual(["billing-api: billingReject"]);
  });

  it("fits a card and an answer with the longest number and reason", async () => {
    const t = await team();
    const number = "A".repeat(64);
    await t.submit(ALICE, "a-1", {}, number);
    const rex = bot(t, RITA2);
    const { todo } = await rex.plan("returnInvoice", {
      number,
      text: "It is wrong. ".repeat(76),
    });
    const { text } = await rex.run("returnInvoice", todo);
    expect(text.length).toBeLessThanOrEqual(MOST_OF_AN_ANSWER);
  });

  it("does nothing once somebody else decided", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "a-1", {}, "A-1");
    const rex = bot(t, RITA2);
    const { todo } = await rex.plan("returnInvoice", REASON);
    ok(await t.command(REVIEWER, { type: "accept", submissionId: id }));
    await expect(rex.run("returnInvoice", todo)).rejects.toThrow(
      "nothing was done",
    );
    expect((await statusOf(t, id)).status).toBe("ACCEPTED");
  });

  it("isn't there where anybody but the bot's owner reads or presses", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "a-1", {}, "A-1");
    // Alice could send back her own invoice in Rex's name; and another
    // reviewer could decide without being written down.
    for (const other of [ALICE, REVIEWER, ADMIN]) {
      await expect(
        bot(t, RITA2, other).plan("returnInvoice", REASON),
      ).rejects.toThrow("your own bot");
    }
    const { todo } = await bot(t, RITA2).plan("returnInvoice", REASON);
    await expect(
      bot(t, RITA2, REVIEWER).run("returnInvoice", todo),
    ).rejects.toThrow("your own bot");
    await expect(
      bot(t, RITA2).run("returnInvoice", todo, { decided: "Alice" }),
    ).rejects.toThrow("your own bot");
    expect((await statusOf(t, id)).status).toBe("ISSUED");
  });

  it.each([
    ["its contributor", REVIEWER, "R-1"],
    ["another contributor", BOB, "A-1"],
    ["a payment operator", PAYER, "A-1"],
    ["an administrator", ADMIN, "A-1"],
  ])("isn't for %s", async (_who, owner, number) => {
    const t = await team();
    await t.submit(ALICE, "a-1", {}, "A-1");
    await t.submit(REVIEWER, "r-1", {}, "R-1");
    await expect(
      bot(t, owner).plan("returnInvoice", { ...REASON, number }),
    ).rejects.toThrow(/You can't return|There is no invoice/);
  });

  it("says that only the bot's owner may, about an invoice they see", async () => {
    const t = await team();
    await t.submit(ALICE, "a-1", {}, "A-1");
    const rex = bot(t, RITA2);
    const { todo } = await rex.plan("returnInvoice", REASON);
    expect(await rex.may("returnInvoice", RITA2, todo)).toBe(true);
    expect(await rex.may("returnInvoice", BOB, todo)).toBe(false);
    const read = bot(t, RITA2, BOB);
    expect(await read.may("returnInvoice", RITA2, todo)).toBe(false);
    // Bob doesn't see Alice's invoice.
    expect(await bot(t, BOB).may("returnInvoice", BOB, todo)).toBe(false);
  });

  it("still meets Billing's own refusal when the plan was made up", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "a-1", {}, "A-1");
    const alice = bot(t, ALICE);
    const { status, updatedAt } = await statusOf(t, id);
    const todo = {
      ...{ submissionId: id, number: "A-1", text: "x", paymentId: null },
      basis: `${status}@${updatedAt}`,
    };
    await expect(alice.run("returnInvoice", todo)).rejects.toThrow(
      "Your role does not allow this",
    );
    expect((await statusOf(t, id)).status).toBe("ISSUED");
  });

  it("reports a payment problem for the contributor, and moves nothing else", async () => {
    const t = await team();
    const id = await paid(t);
    const problem = { number: "A-2", text: "Nothing arrived by the 20th" };
    const alice = bot(t, ALICE);
    const plan = await alice.plan("reportPaymentProblem", problem);
    const { text } = await alice.run("reportPaymentProblem", plan.todo);
    expect(text).toMatch(/payment operator has to settle it.* no message/);
    const after = await statusOf(t, id);
    expect(after.status).toBe("PAYMENTISSUE");
    expect(after.payments).toMatchObject([{ issue: problem.text }]);
    expect(after.payments).toHaveLength(1);
    expect(alice.calls).toEqual(["billing-api: billingReportPaymentIssue"]);
    await expect(alice.plan("reportPaymentProblem", problem)).rejects.toThrow(
      "can't report",
    );
    await expect(
      bot(t, BOB).plan("reportPaymentProblem", problem),
    ).rejects.toThrow("There is no invoice");
  });

  it("carries no bank details, and nothing empty", async () => {
    const t = await team();
    await t.submit(ALICE, "a-1", {}, "A-1");
    const rex = bot(t, RITA2);
    for (const text of ["Is it PT50 0000?", "Write to me@example.com"])
      await expect(
        rex.plan("returnInvoice", { number: "A-1", text }),
      ).rejects.toThrow("Leave out bank details");
    for (const text of [" ", undefined, "x".repeat(1_001)])
      await expect(
        rex.plan("returnInvoice", { number: "A-1", text }),
      ).rejects.toThrow("Say what is wrong");
  });
});
