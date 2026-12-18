/**
 * ADR 0026 through the API: "Only another reviewer can review your invoice"
 * starts on; two administrators turn it off (ADR 0013); then an
 * administrator who reviews finds their own invoice in the review queue and
 * may accept or reject it, but never pay it.
 */
import { describe, expect, it } from "vitest";
import {
  ADMIN,
  PAYER,
  REVIEWER,
  TEAM,
  activeTeam,
  code,
  ok,
  submitCommand,
} from "./harness.js";
import { saveTeam } from "./invoice-fixtures.js";

/** ADMIN submits, reviews and pays; PAYER is the second administrator. */
async function team() {
  const t = await activeTeam();
  await saveTeam(
    t,
    TEAM.map((m) =>
      m.address === ADMIN
        ? { ...m, roles: ["admin", "contributor", "reviewer", "payments"] }
        : m.address === PAYER
          ? { ...m, roles: ["admin", "payments", "reviewer"] }
          : m,
    ),
  );
  return t;
}

type Team = Awaited<ReturnType<typeof team>>;

async function turnOff(t: Team) {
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
  const requestId = asked.workspace.policyRequest!.id;
  ok(await t.command(PAYER, { type: "confirmPolicyOff", requestId }));
}

const submit = async (t: Team, who = ADMIN, key = "draft-own:1") =>
  ok(await t.command(who, submitCommand(key))).submission!.id;

describe("billing API: own-invoice review (ADR 0026)", () => {
  it("starts on: the administrator's own invoice is not theirs to review", async () => {
    const t = await team();
    const id = await submit(t);
    const ws = ok(await t.workspace(ADMIN));
    expect(ws.policies?.ownInvoiceNeedsAnotherReviewer).toBe(true);
    expect(ws.review).toEqual([]);
    expect(ws.mine[0].can).toEqual([]);
    expect(
      code(await t.command(ADMIN, { type: "accept", submissionId: id })),
    ).toBe("SELF_ACTION");
  });

  it("turning it off takes a second administrator; setPolicies refuses it", async () => {
    const t = await team();
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    expect(
      code(
        await t.command(ADMIN, {
          type: "setPolicies",
          revision,
          policies: {
            separateApproverAndPayer: false,
            adminRoleChangesNeedAnotherAdmin: false,
            ownInvoiceNeedsAnotherReviewer: false,
          },
        }),
      ),
    ).toBe("SECOND_ADMIN_REQUIRED");
    await turnOff(t);
    expect(
      ok(await t.workspace(REVIEWER)).policies?.ownInvoiceNeedsAnotherReviewer,
    ).toBe(false);
    const entries = ok(await t.command(ADMIN, { type: "directoryHistory" }))
      .directoryHistory!.entries;
    expect(entries[0].changes[0]).toMatchObject({
      kind: "policyOffConfirmed",
      policies: ["ownInvoiceNeedsAnotherReviewer"],
    });
  });

  it("while off, the administrator finds their invoice in review and accepts it, but cannot pay it", async () => {
    const t = await team();
    await turnOff(t);
    const id = await submit(t);
    const ws = ok(await t.workspace(ADMIN));
    expect(ws.review.map((s) => [s.id, s.can])).toEqual([
      [id, ["accept", "reject"]],
    ]);
    const accepted = ok(
      await t.command(ADMIN, { type: "accept", submissionId: id }),
    );
    expect(accepted.submission?.status).toBe("ACCEPTED");
    expect(
      code(
        await t.command(ADMIN, {
          type: "schedulePayment",
          submissionId: id,
          processorRef: "x",
        }),
      ),
    ).toBe("SELF_ACTION");
    ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: id,
        processorRef: "x",
      }),
    );
  });

  it("while off, the administrator may also return their own invoice", async () => {
    const t = await team();
    await turnOff(t);
    const id = await submit(t);
    const rejected = ok(
      await t.command(ADMIN, {
        type: "reject",
        submissionId: id,
        reason: "Wrong month.",
        final: false,
      }),
    );
    expect(rejected.submission?.status).toBe("REJECTED");
  });

  it("while off, a reviewer who is not an administrator still cannot review their own invoice", async () => {
    const t = await team();
    await turnOff(t);
    const id = await submit(t, REVIEWER, "draft-rita:1");
    expect(ok(await t.workspace(REVIEWER)).review).toEqual([]);
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: id })),
    ).toBe("SELF_ACTION");
  });

  it("a client that leaves the policy out of setPolicies leaves it as it is", async () => {
    const t = await team();
    await turnOff(t);
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    const out = ok(
      await t.command(ADMIN, {
        type: "setPolicies",
        revision,
        policies: {
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: false,
        },
      }),
    );
    expect(out.workspace.policies).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: false,
      ownInvoiceNeedsAnotherPayer: true,
    });
  });
});
