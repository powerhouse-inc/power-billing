/**
 * ADR 0027 through the API: "Only another payment operator can pay your
 * invoice" starts on; two administrators turn it off (ADR 0013); then an
 * administrator who is a payment operator finds their own invoice in the
 * payment queue and takes its payment decisions. ADR 0002 still applies.
 */
import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  PAYER,
  TEAM,
  activeTeam,
  code,
  ok,
  submitCommand,
} from "./harness.js";
import { saveTeam } from "./invoice-fixtures.js";

/** ADMIN submits, reviews and pays; PAYER is a second administrator; ALICE submits and pays. */
async function team() {
  const t = await activeTeam();
  await saveTeam(
    t,
    TEAM.map((m) =>
      m.address === ADMIN
        ? { ...m, roles: ["admin", "contributor", "reviewer", "payments"] }
        : m.address === PAYER
          ? { ...m, roles: ["admin", "payments", "reviewer"] }
          : m.address === ALICE
            ? { ...m, roles: ["contributor", "payments"] }
            : m,
    ),
  );
  return t;
}

type Team = Awaited<ReturnType<typeof team>>;

async function turnOffPayer(t: Team) {
  const asked = ok(
    await t.command(ADMIN, {
      type: "requestPolicyOff",
      turnOff: {
        separateApproverAndPayer: false,
        adminRoleChangesNeedAnotherAdmin: false,
        ownInvoiceNeedsAnotherPayer: true,
      },
    }),
  );
  ok(
    await t.command(PAYER, {
      type: "confirmPolicyOff",
      requestId: asked.workspace.policyRequest!.id,
    }),
  );
}

/** `who`'s invoice, accepted by PAYER. */
async function acceptedOwn(t: Team, who = ADMIN) {
  const id = ok(await t.command(who, submitCommand(`draft-${who}:1`)))
    .submission!.id;
  ok(await t.command(PAYER, { type: "accept", submissionId: id }));
  return id;
}

const schedule = (t: Team, id: string, who = ADMIN) =>
  t.command(who, {
    type: "schedulePayment",
    submissionId: id,
    processorRef: "wire-1",
  });

describe("billing API: own-invoice payment (ADR 0027)", () => {
  it("starts on: the administrator's own invoice is not in their payment queue", async () => {
    const t = await team();
    const id = await acceptedOwn(t);
    const ws = ok(await t.workspace(ADMIN));
    expect(ws.policies?.ownInvoiceNeedsAnotherPayer).toBe(true);
    expect(ws.payments).toEqual([]);
    expect(code(await schedule(t, id))).toBe("SELF_ACTION");
  });

  it("while off, the administrator pays their own invoice from the payment queue", async () => {
    const t = await team();
    await turnOffPayer(t);
    expect(
      ok(await t.workspace(ALICE)).policies?.ownInvoiceNeedsAnotherPayer,
    ).toBe(false);
    const id = await acceptedOwn(t);
    const queued = ok(await t.workspace(ADMIN)).payments;
    expect(queued.map((s) => [s.id, s.can, s.problemActions])).toEqual([
      [id, ["schedulePayment"], ["closePayment"]],
    ]);
    const paymentId = ok(await schedule(t, id)).submission!.payments[0].id;
    const sent = ok(
      await t.command(ADMIN, {
        type: "recordPayment",
        submissionId: id,
        paymentId,
        txRef: "tx-1",
      }),
    ).submission!;
    expect(sent.status).toBe("PAYMENTSENT");
    // As the owner they confirm receipt or report a problem, once each.
    expect([sent.can, sent.problemActions]).toEqual([
      ["confirmReceipt"],
      ["reportPaymentIssue"],
    ]);
  });

  it("while off, the administrator reports a problem with their scheduled payment, then pays again or closes it", async () => {
    const t = await team();
    await turnOffPayer(t);
    const id = await acceptedOwn(t);
    const paymentId = ok(await schedule(t, id)).submission!.payments[0].id;
    const issue = ok(
      await t.command(ADMIN, {
        type: "reportPaymentIssue",
        submissionId: id,
        paymentId,
        issue: "Bounced",
      }),
    ).submission!;
    expect(issue.status).toBe("PAYMENTISSUE");
    expect(issue.problemActions).toEqual(["payAgain", "closePayment"]);
    const closed = ok(
      await t.command(ADMIN, {
        type: "closePayment",
        submissionId: id,
        reason: "CANCELLED",
      }),
    ).submission!;
    expect(closed.status).toBe("PAYMENTCLOSED");
  });

  it("while off, a payment operator who is not an administrator still cannot pay their own invoice", async () => {
    const t = await team();
    await turnOffPayer(t);
    const id = await acceptedOwn(t, ALICE);
    expect(ok(await t.workspace(ALICE)).payments).toEqual([]);
    expect(code(await schedule(t, id, ALICE))).toBe("SELF_ACTION");
  });

  it("while off, the approver-payer separation still keeps the administrator who accepted from paying", async () => {
    const t = await team();
    await turnOffPayer(t);
    // Both own-invoice policies off, then the separation on.
    const asked = ok(
      await t.command(ADMIN, {
        type: "requestPolicyOff",
        turnOff: {
          separateApproverAndPayer: false,
          adminRoleChangesNeedAnotherAdmin: false,
          ownInvoiceNeedsAnotherReviewer: true,
        },
      }),
    );
    ok(
      await t.command(PAYER, {
        type: "confirmPolicyOff",
        requestId: asked.workspace.policyRequest!.id,
      }),
    );
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    ok(
      await t.command(ADMIN, {
        type: "setPolicies",
        revision,
        policies: {
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: false,
        },
      }),
    );
    const id = ok(await t.command(ADMIN, submitCommand("draft-own:1")))
      .submission!.id;
    ok(await t.command(ADMIN, { type: "accept", submissionId: id }));
    expect(ok(await t.workspace(ADMIN)).payments[0].can).toEqual([]);
    expect(code(await schedule(t, id))).toBe("SELF_ACTION");
    ok(await schedule(t, id, PAYER));
  });
});
