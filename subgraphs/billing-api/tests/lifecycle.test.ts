import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  BOB,
  PAYER,
  REVIEWER,
  TEAM,
  activeTeam,
  advance,
  nowIso,
  code,
  ok,
  setup,
  submitCommand,
} from "./harness.js";

async function submitted(who = ALICE) {
  const t = await activeTeam();
  const id = ok(await t.command(who, submitCommand())).submission!.id;
  return { ...t, id };
}

const DAY = 24 * 60 * 60 * 1000;

describe("billing API: review and payment", () => {
  it("runs accept → schedule → record → confirm with the model's statuses", async () => {
    const t = await submitted();
    const accepted = ok(
      await t.command(REVIEWER, { type: "accept", submissionId: t.id }),
    );
    expect(accepted.submission?.status).toBe("ACCEPTED");
    expect(ok(await t.workspace(REVIEWER)).review).toEqual([]);
    expect(
      ok(await t.workspace(PAYER)).payments.map((s) => [s.id, s.can]),
    ).toEqual([[t.id, ["schedulePayment"]]]);

    const scheduled = ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "manual-wire-42",
      }),
    );
    expect(scheduled.submission).toMatchObject({ status: "PAYMENTSCHEDULED" });
    const paymentId = scheduled.submission!.payments[0].id;
    expect(scheduled.submission!.payments[0]).toMatchObject({
      processorRef: "manual-wire-42",
      confirmed: false,
    });

    const sent = ok(
      await t.command(PAYER, {
        type: "recordPayment",
        submissionId: t.id,
        paymentId,
        txRef: "WIRE-REF-001",
        timestamp: "2026-12-02T09:00:00Z",
      }),
    );
    expect(sent.submission).toMatchObject({ status: "PAYMENTSENT" });
    // The stored payment date is the server's; the payer's claimed time stays in the history.
    expect(sent.submission!.payments[0]).toMatchObject({
      txnRef: "WIRE-REF-001",
      paymentDate: nowIso(),
    });
    expect(sent.submission!.history.at(-1)?.detail).toBe(
      "WIRE-REF-001 (transfer time claimed: 2026-12-02T09:00:00.000Z)",
    );
    expect(ok(await t.workspace(ALICE)).mine[0]?.can).toEqual([
      "confirmReceipt",
    ]);

    const received = ok(
      await t.command(ALICE, {
        type: "confirmReceipt",
        submissionId: t.id,
        paymentId,
        amount: 5000,
      }),
    );
    expect(received.submission).toMatchObject({ status: "PAYMENTRECEIVED" });
    expect(received.submission!.payments[0]).toMatchObject({
      confirmed: true,
      amount: 5000,
    });
    expect(
      received.submission!.history.map((h) => [h.action, h.actorName]),
    ).toEqual([
      ["SUBMITTED", "Alice"],
      ["ACCEPTED", "Rita Reviewer"],
      ["PAYMENT_SCHEDULED", "Paul Payer"],
      ["PAYMENT_RECORDED", "Paul Payer"],
      ["RECEIPT_CONFIRMED", "Alice"],
    ]);
    // Settled invoices leave the payment queue.
    expect(ok(await t.workspace(PAYER)).payments).toEqual([]);
  });

  it("gates every step by role", async () => {
    const t = await submitted();
    expect(
      code(await t.command(ALICE, { type: "accept", submissionId: t.id })),
    ).toBe("FORBIDDEN");
    expect(
      code(await t.command(BOB, { type: "accept", submissionId: t.id })),
    ).toBe("NOT_FOUND");
    expect(
      code(
        await t.command(ADMIN, {
          type: "reject",
          submissionId: t.id,
          reason: "no",
          final: false,
        }),
      ),
    ).toBe("NOT_FOUND");
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    expect(
      code(
        await t.command(REVIEWER, {
          type: "schedulePayment",
          submissionId: t.id,
          processorRef: "x",
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      code(
        await t.command(ALICE, {
          type: "schedulePayment",
          submissionId: t.id,
          processorRef: "x",
        }),
      ),
    ).toBe("FORBIDDEN");
    const paymentId = ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "x",
      }),
    ).submission!.payments[0].id;
    ok(
      await t.command(PAYER, {
        type: "recordPayment",
        submissionId: t.id,
        paymentId,
        txRef: "tx",
      }),
    );
    expect(
      code(
        await t.command(PAYER, {
          type: "confirmReceipt",
          submissionId: t.id,
          paymentId,
          amount: 1,
        }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("refuses self-approval", async () => {
    const t = await submitted(REVIEWER);
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("SELF_ACTION");
    expect(
      code(
        await t.command(REVIEWER, {
          type: "reject",
          submissionId: t.id,
          reason: "x",
          final: true,
        }),
      ),
    ).toBe("SELF_ACTION");
    expect(ok(await t.workspace(REVIEWER)).review).toEqual([]);
    ok(await t.command(PAYER, { type: "accept", submissionId: t.id }));
  });

  it("refuses self-payment", async () => {
    const t = await activeTeam();
    const members = TEAM.map((m) =>
      m.address === PAYER ? { ...m, roles: ["contributor", "payments"] } : m,
    );
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: { name: "Acme", members, active: true, revision: 2 },
      }),
    );
    const id = ok(await t.command(PAYER, submitCommand())).submission!.id;
    ok(await t.command(REVIEWER, { type: "accept", submissionId: id }));
    expect(
      code(
        await t.command(PAYER, {
          type: "schedulePayment",
          submissionId: id,
          processorRef: "x",
        }),
      ),
    ).toBe("SELF_ACTION");
    expect(ok(await t.workspace(PAYER)).payments).toEqual([]);
  });

  it("enforces the pay-after date", async () => {
    const t = await submitted();
    const payAfter = new Date(
      Date.parse(ok(await t.workspace(ALICE)).serverTime) + 3 * DAY,
    ).toISOString();
    ok(
      await t.command(REVIEWER, {
        type: "accept",
        submissionId: t.id,
        payAfter,
      }),
    );
    expect(ok(await t.workspace(PAYER)).payments[0]?.can).toEqual([]);
    expect(
      code(
        await t.command(PAYER, {
          type: "schedulePayment",
          submissionId: t.id,
          processorRef: "x",
        }),
      ),
    ).toBe("PAY_AFTER_NOT_REACHED");
    advance(3 * DAY + 1);
    ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "x",
      }),
    );
  });

  it("schedules a payment once", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    const [a, b] = await Promise.all([
      t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "one",
      }),
      t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "two",
      }),
    ]);
    expect([code(a), code(b)].sort()).toEqual(["INVALID_STATE", "OK"]);
    const s = ok(
      await t.command(PAYER, { type: "getSubmission", submissionId: t.id }),
    ).submission!;
    expect(s.payments).toHaveLength(1);
  });

  it("records a payment issue", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    const paymentId = ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "x",
      }),
    ).submission!.payments[0].id;
    expect(
      code(
        await t.command(PAYER, {
          type: "recordPayment",
          submissionId: t.id,
          paymentId: "other",
          txRef: "tx",
        }),
      ),
    ).toBe("INVALID_STATE");
    const issue = ok(
      await t.command(PAYER, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "Bounced",
      }),
    );
    expect(issue.submission).toMatchObject({ status: "PAYMENTISSUE" });
    expect(issue.submission!.payments[0]?.issue).toBe("Bounced");
  });
});

describe("billing API: return and resubmit", () => {
  it("returns with a reason and accepts one linked correction", async () => {
    const t = await submitted();
    const rejected = ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: t.id,
        reason: "Missing PO number",
        final: false,
      }),
    );
    expect(rejected.submission).toMatchObject({
      status: "REJECTED",
      rejection: { reason: "Missing PO number", final: false },
    });
    expect(ok(await t.workspace(ALICE)).mine[0]?.rejection?.reason).toBe(
      "Missing PO number",
    );
    // The contributor's draft shows who returned it (ADR 0007 §2).
    expect(ok(await t.workspace(ALICE)).mine[0]?.rejection).toMatchObject({
      by: REVIEWER,
      byName: "Rita Reviewer",
    });

    const fixed = ok(
      await t.command(
        ALICE,
        submitCommand(
          "draft-a:2",
          { notes: "x", dateDue: "2027-01-15" },
          { replaces: t.id },
        ),
      ),
    );
    expect(fixed.submission).toMatchObject({
      status: "ISSUED",
      replaces: t.id,
    });
    const mine = ok(await t.workspace(ALICE)).mine;
    expect(mine.find((s) => s.id === t.id)?.replacedBy).toBe(
      fixed.submission!.id,
    );
    expect(
      code(
        await t.command(
          ALICE,
          submitCommand(
            "draft-a:3",
            { dateDue: "2027-01-20" },
            { replaces: t.id },
          ),
        ),
      ),
    ).toBe("INVALID_STATE");
  });

  it("does not reopen a final rejection or another contributor's submission", async () => {
    const t = await submitted();
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: t.id,
        reason: "Duplicate",
        final: true,
      }),
    );
    expect(
      code(
        await t.command(
          ALICE,
          submitCommand("draft-a:2", {}, { replaces: t.id }),
        ),
      ),
    ).toBe("INVALID_STATE");
    expect(
      code(await t.command(BOB, submitCommand("b:1", {}, { replaces: t.id }))),
    ).toBe("NOT_FOUND");
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("NOT_FOUND");
    // The finally rejected invoice number cannot come back as a fresh submission.
    expect(
      code(
        await t.command(
          ALICE,
          submitCommand("draft-a:9", { dateDue: "2027-02-01" }),
        ),
      ),
    ).toBe("DUPLICATE_INVOICE");
  });
});

describe("billing API: durability", () => {
  it("keeps the directory and submissions across a restart", async () => {
    const t = await submitted();
    const restarted = setup(t.db);
    expect(ok(await restarted.workspace(ALICE)).mine.map((s) => s.id)).toEqual([
      t.id,
    ]);
    expect(ok(await restarted.workspace(ADMIN)).directory?.revision).toBe(2);
  });
});
