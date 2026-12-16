import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  BOB,
  CAROL,
  DAVE,
  ERIN,
  TEAM,
  actions,
  activeTeam,
  apply,
  at,
  begin,
  claim,
  complete,
  decide,
  expectApplied,
  expectRefused,
  record,
  saveDirectory,
  submitted,
  type WorkspaceDocument,
} from "./fixtures.js";

const accepted = (payAfter = at(20)) =>
  decide(submitted(activeTeam()), "ACCEPT", BOB, "ISSUED", { payAfter });
const scheduled = () => decide(accepted(), "SCHEDULE", CAROL, "ACCEPTED");
const sent = () =>
  decide(scheduled(), "RECORD", CAROL, "PAYMENTSCHEDULED", { detail: "0xtx" });
const issue = () => decide(sent(), "ISSUE", CAROL, "PAYMENTSENT");

const setPolicies = (
  document: WorkspaceDocument,
  separateApproverAndPayer: boolean,
) =>
  apply(
    document,
    actions.setPolicies({
      expectedRevision: document.state.global.revision,
      separateApproverAndPayer,
      adminRoleChangesNeedAnotherAdmin: false,
      actor: ADMIN,
      at: at(15),
    }),
  );

const withoutMember = (document: WorkspaceDocument, address: string) =>
  apply(
    document,
    saveDirectory(document, {
      members: document.state.global.members.filter(
        (m) => m.address !== address,
      ),
      at: at(19),
    }),
  );

describe("Billing Workspace transitions: the decision gate", () => {
  it("BEGIN records the pending decision with its actor; COMPLETE applies it with an event", () => {
    const begun = apply(
      submitted(activeTeam()),
      begin("ACCEPT", BOB, "ISSUED", { transitionId: "t-1" }),
    );
    expectApplied(begun);
    expect(record(begun)?.pending).toStrictEqual({
      transitionId: "t-1",
      action: "ACCEPT",
      actor: BOB,
      at: at(20),
    });
    const done = apply(
      begun,
      complete("t-1", { payAfter: at(60), detail: `Pay after ${at(60)}` }),
    );
    expectApplied(done);
    expect(record(done)).toMatchObject({
      status: "ACCEPTED",
      payAfter: at(60),
      pending: null,
      updatedAt: at(21),
    });
    expect(record(done)?.events.at(-1)).toStrictEqual({
      at: at(21),
      actor: BOB,
      action: "ACCEPTED",
      detail: `Pay after ${at(60)}`,
      status: "ACCEPTED",
    });
  });

  it("two BEGINs: the second is refused while the first is pending", () => {
    const document = apply(
      submitted(activeTeam()),
      begin("ACCEPT", BOB, "ISSUED", { transitionId: "t-1" }),
      begin("REJECT", DAVE, "ISSUED", { transitionId: "t-2" }),
    );
    expectRefused(document, "INVALID_STATE");
    expect(record(document)?.pending?.transitionId).toBe("t-1");
  });

  it("two decisions in turn: the second expected a status that already moved", () => {
    const document = apply(accepted(), begin("REJECT", DAVE, "ISSUED"));
    expectRefused(document, "INVALID_STATE");
  });

  it("refuses an action the current status does not allow, even with a matching expectation", () => {
    expectRefused(
      apply(submitted(activeTeam()), begin("SCHEDULE", CAROL, "ISSUED")),
      "INVALID_STATE",
    );
  });

  it("refuses a missing, unpublished or replaced record", () => {
    expectRefused(
      apply(activeTeam(), begin("ACCEPT", BOB, "ISSUED", { id: "sub_404" })),
      "NOT_FOUND",
    );
    expectRefused(
      apply(activeTeam(), claim(), begin("ACCEPT", BOB, "DRAFT")),
      "INVALID_STATE",
    );
    const returned = decide(submitted(activeTeam()), "REJECT", BOB, "ISSUED", {
      rejection: { reason: "Fix it", final: false },
    });
    const replaced = apply(
      returned,
      claim({
        id: "sub_2",
        submissionKey: "key-2",
        replaces: "sub_1",
        changeNote: "Fixed",
      }),
    );
    expectRefused(
      apply(replaced, begin("ACCEPT", BOB, "REJECTED")),
      "INVALID_STATE",
    );
  });

  it("refuses on a retired workspace", () => {
    const document = apply(
      submitted(activeTeam()),
      actions.retireWorkspace({ reason: "dup", actor: ADMIN, at: at(19) }),
      begin("ACCEPT", BOB, "ISSUED"),
    );
    expectRefused(document, "INVALID_STATE");
  });

  describe("roles by action", () => {
    it("ACCEPT and REJECT need the reviewer role", () => {
      expectRefused(
        apply(submitted(activeTeam()), begin("ACCEPT", CAROL, "ISSUED")),
        "FORBIDDEN",
      );
      expectRefused(
        apply(submitted(activeTeam()), begin("REJECT", ADMIN, "ISSUED")),
        "FORBIDDEN",
      );
    });

    it("SCHEDULE, RECORD, ISSUE, PAY_AGAIN and CLOSE need the payments role", () => {
      expectRefused(
        apply(accepted(), begin("SCHEDULE", BOB, "ACCEPTED")),
        "FORBIDDEN",
      );
      expectRefused(
        apply(scheduled(), begin("RECORD", BOB, "PAYMENTSCHEDULED")),
        "FORBIDDEN",
      );
      expectRefused(
        apply(sent(), begin("ISSUE", BOB, "PAYMENTSENT")),
        "FORBIDDEN",
      );
      expectRefused(
        apply(issue(), begin("PAY_AGAIN", BOB, "PAYMENTISSUE")),
        "FORBIDDEN",
      );
      expectRefused(
        apply(accepted(), begin("CLOSE", BOB, "ACCEPTED")),
        "FORBIDDEN",
      );
    });

    it("CONFIRM and REPORT_ISSUE are the owner's", () => {
      expectRefused(
        apply(sent(), begin("CONFIRM", CAROL, "PAYMENTSENT")),
        "FORBIDDEN",
      );
      expectRefused(
        apply(sent(), begin("REPORT_ISSUE", ERIN, "PAYMENTSENT")),
        "FORBIDDEN",
      );
    });

    it("an owner who lost the contributor role may still CONFIRM and REPORT_ISSUE on their own invoice", () => {
      const document = sent();
      const demoted = apply(
        document,
        saveDirectory(document, {
          members: TEAM.map((m) =>
            m.address === ALICE ? { ...m, roles: ["reviewer" as const] } : m,
          ),
          at: at(40),
        }),
      );
      expectApplied(
        decide(demoted, "CONFIRM", ALICE, "PAYMENTSENT", { minutes: 41 }),
      );
      expectApplied(
        decide(demoted, "REPORT_ISSUE", ALICE, "PAYMENTSENT", { minutes: 41 }),
      );
    });
  });

  describe("self-action", () => {
    it("refuses a reviewer deciding on their own invoice", () => {
      const document = apply(
        submitted(activeTeam(), { actor: ERIN, id: "sub_e" }),
        begin("ACCEPT", ERIN, "ISSUED", { id: "sub_e" }),
      );
      expectRefused(document, "SELF_ACTION");
    });

    it("refuses a payer paying their own invoice", () => {
      let document = activeTeam();
      document = apply(
        document,
        saveDirectory(document, {
          members: TEAM.map((m) =>
            m.address === DAVE
              ? { ...m, roles: ["contributor", "reviewer", "payments"] }
              : m,
          ),
        }),
      );
      document = submitted(document, { actor: DAVE, id: "sub_d" });
      document = decide(document, "ACCEPT", BOB, "ISSUED", { id: "sub_d" });
      expectRefused(
        apply(document, begin("SCHEDULE", DAVE, "ACCEPTED", { id: "sub_d" })),
        "SELF_ACTION",
      );
    });
  });

  it("a payer removed before their BEGIN is refused (SAVE_DIRECTORY wins the race)", () => {
    const document = apply(
      withoutMember(accepted(), CAROL),
      begin("SCHEDULE", CAROL, "ACCEPTED"),
    );
    expectRefused(document, "FORBIDDEN");
  });

  it("refuses SCHEDULE before the pay-after date, and allows it from that date", () => {
    const early = apply(
      accepted(at(30)),
      begin("SCHEDULE", CAROL, "ACCEPTED", { at: at(29) }),
    );
    expectRefused(early, "PAY_AFTER_NOT_REACHED");
    const onTime = apply(
      accepted(at(30)),
      begin("SCHEDULE", CAROL, "ACCEPTED", { at: at(30) }),
    );
    expectApplied(onTime);
  });
});

describe("Billing Workspace transitions: the full lifecycle", () => {
  it("accept, schedule, record, confirm", () => {
    const document = decide(sent(), "CONFIRM", ALICE, "PAYMENTSENT", {
      detail: "100",
    });
    expect(record(document)?.status).toBe("PAYMENTRECEIVED");
    expect(record(document)?.events.map((e) => e.action)).toStrictEqual([
      "SUBMITTED",
      "ACCEPTED",
      "PAYMENT_SCHEDULED",
      "PAYMENT_RECORDED",
      "RECEIPT_CONFIRMED",
    ]);
    expect(record(document)?.events.at(-1)?.actor).toBe(ALICE);
  });

  it("the payer reports an issue from PAYMENTSCHEDULED or PAYMENTSENT", () => {
    expect(
      record(decide(scheduled(), "ISSUE", CAROL, "PAYMENTSCHEDULED"))?.status,
    ).toBe("PAYMENTISSUE");
    expect(record(issue())?.events.at(-1)?.action).toBe("PAYMENT_ISSUE");
  });

  it("the owner reports an issue from PAYMENTSENT (A2), not before", () => {
    const document = decide(sent(), "REPORT_ISSUE", ALICE, "PAYMENTSENT");
    expect(record(document)?.status).toBe("PAYMENTISSUE");
    expect(record(document)?.events.at(-1)).toMatchObject({
      actor: ALICE,
      action: "PAYMENT_ISSUE",
    });
    expectRefused(
      apply(scheduled(), begin("REPORT_ISSUE", ALICE, "PAYMENTSCHEDULED")),
      "INVALID_STATE",
    );
  });

  it("PAY_AGAIN reopens a payment issue or a closed payment as ACCEPTED", () => {
    const again = decide(issue(), "PAY_AGAIN", CAROL, "PAYMENTISSUE");
    expect(record(again)?.status).toBe("ACCEPTED");
    expect(record(again)?.events.at(-1)?.action).toBe("PAYMENT_REAPPROVED");
    const closed = decide(issue(), "CLOSE", CAROL, "PAYMENTISSUE", {
      detail: "UNDERPAID",
    });
    expect(record(closed)?.status).toBe("PAYMENTCLOSED");
    expect(record(closed)?.events.at(-1)).toMatchObject({
      action: "PAYMENT_CLOSED",
      detail: "UNDERPAID",
    });
    const reopened = decide(closed, "PAY_AGAIN", DAVE, "PAYMENTCLOSED", {
      minutes: 30,
    });
    expect(record(reopened)?.status).toBe("ACCEPTED");
  });

  it("CLOSE is allowed from ACCEPTED, PAYMENTSCHEDULED and PAYMENTISSUE, not PAYMENTSENT", () => {
    expect(record(decide(accepted(), "CLOSE", CAROL, "ACCEPTED"))?.status).toBe(
      "PAYMENTCLOSED",
    );
    expect(
      record(decide(scheduled(), "CLOSE", CAROL, "PAYMENTSCHEDULED"))?.status,
    ).toBe("PAYMENTCLOSED");
    expectRefused(
      apply(sent(), begin("CLOSE", CAROL, "PAYMENTSENT")),
      "INVALID_STATE",
    );
  });

  it("a former member may still CONFIRM and REPORT_ISSUE on their own invoice (A5); finance keeps paying", () => {
    const removed = withoutMember(accepted(), ALICE);
    const paid = decide(
      decide(removed, "SCHEDULE", CAROL, "ACCEPTED"),
      "RECORD",
      CAROL,
      "PAYMENTSCHEDULED",
    );
    expect(record(paid)?.status).toBe("PAYMENTSENT");
    expectApplied(apply(paid, begin("CONFIRM", ALICE, "PAYMENTSENT")));
    expectApplied(apply(paid, begin("REPORT_ISSUE", ALICE, "PAYMENTSENT")));
  });

  it("REJECT records the rejection, its reviewer and finality", () => {
    const returned = decide(submitted(activeTeam()), "REJECT", BOB, "ISSUED", {
      rejection: { reason: "Wrong rate", final: false },
      detail: "Wrong rate",
    });
    expect(record(returned)).toMatchObject({
      status: "REJECTED",
      finalRejected: false,
      rejection: { reason: "Wrong rate", final: false, by: BOB, at: at(21) },
    });
    const final = decide(submitted(activeTeam()), "REJECT", BOB, "ISSUED", {
      rejection: { reason: "Not ours", final: true },
    });
    expect(record(final)?.finalRejected).toBe(true);
  });
});

describe("Billing Workspace transitions: COMPLETE_TRANSITION", () => {
  const pending = () =>
    apply(
      submitted(activeTeam()),
      begin("ACCEPT", BOB, "ISSUED", { transitionId: "t-1" }),
    );

  it("FAILED clears the pending decision without an event or a status change", () => {
    // Refused by the invoice model, so nothing waits (an unsettled FAILED
    // holds the record: "a job that applied after FAILED" below, 14 M1).
    const document = apply(
      pending(),
      complete("t-1", { outcome: "FAILED", refused: true }),
    );
    expectApplied(document);
    expect(record(document)).toMatchObject({ status: "ISSUED", pending: null });
    expect(record(document)?.events).toHaveLength(1);
    expectApplied(
      apply(document, begin("ACCEPT", DAVE, "ISSUED", { transitionId: "t-2" })),
    );
  });

  it("refuses a transition id that is not pending", () => {
    expectRefused(
      apply(pending(), complete("t-other", { payAfter: at(20) })),
      "INVALID_STATE",
    );
    expectRefused(
      apply(submitted(activeTeam()), complete("t-1", { payAfter: at(20) })),
      "INVALID_STATE",
    );
  });

  it("refuses a missing record", () => {
    expectRefused(
      apply(pending(), complete("t-1", { id: "sub_404" })),
      "NOT_FOUND",
    );
  });

  it("APPLIED ACCEPT needs payAfter; APPLIED REJECT needs a rejection with a reason", () => {
    expectRefused(
      apply(pending(), complete("t-1")),
      "INVALID_INPUT",
      "payAfter",
    );
    const rejecting = apply(
      submitted(activeTeam()),
      begin("REJECT", BOB, "ISSUED", { transitionId: "t-r" }),
    );
    expectRefused(
      apply(rejecting, complete("t-r")),
      "INVALID_INPUT",
      "rejection",
    );
    expectRefused(
      apply(
        rejecting,
        complete("t-r", { rejection: { reason: " ", final: false } }),
      ),
      "INVALID_INPUT",
      "rejection.reason",
    );
    expectRefused(
      apply(
        rejecting,
        complete("t-r", {
          rejection: { reason: "x".repeat(1001), final: false },
        }),
      ),
      "INVALID_INPUT",
      "rejection.reason",
    );
    expectApplied(
      apply(
        rejecting,
        complete("t-r", {
          rejection: { reason: "x".repeat(1000), final: false },
        }),
      ),
    );
  });

  it("refuses detail over 1000 characters", () => {
    expectRefused(
      apply(
        pending(),
        complete("t-1", { payAfter: at(60), detail: "x".repeat(1001) }),
      ),
      "INVALID_INPUT",
      "detail",
    );
    expectApplied(
      apply(
        pending(),
        complete("t-1", { payAfter: at(60), detail: "x".repeat(1000) }),
      ),
    );
  });

  it("decisions are recorded for 'Decided by you' (A3)", () => {
    const document = decide(accepted(), "SCHEDULE", CAROL, "ACCEPTED");
    const decidedBy = record(document)
      ?.events.filter((e) => e.action === "ACCEPTED" || e.action === "REJECTED")
      .map((e) => e.actor);
    expect(decidedBy).toStrictEqual([BOB]);
  });
});

describe("Billing Workspace transitions: separateApproverAndPayer (D10, A1)", () => {
  /** Dave (reviewer and payments) accepted sub_1. */
  const acceptedByDave = (policy: boolean) =>
    decide(
      setPolicies(submitted(activeTeam()), policy),
      "ACCEPT",
      DAVE,
      "ISSUED",
    );

  it("off: the approver may also schedule and record the payment", () => {
    let document = decide(acceptedByDave(false), "SCHEDULE", DAVE, "ACCEPTED");
    document = decide(document, "RECORD", DAVE, "PAYMENTSCHEDULED");
    expect(record(document)?.status).toBe("PAYMENTSENT");
  });

  it("on: the approver may not SCHEDULE, RECORD, ISSUE, PAY_AGAIN or CLOSE", () => {
    const document = acceptedByDave(true);
    expectRefused(
      apply(document, begin("SCHEDULE", DAVE, "ACCEPTED")),
      "SELF_ACTION",
    );
    expectRefused(
      apply(document, begin("CLOSE", DAVE, "ACCEPTED")),
      "SELF_ACTION",
    );
    const scheduledByCarol = decide(document, "SCHEDULE", CAROL, "ACCEPTED");
    expectRefused(
      apply(scheduledByCarol, begin("RECORD", DAVE, "PAYMENTSCHEDULED")),
      "SELF_ACTION",
    );
    expectRefused(
      apply(scheduledByCarol, begin("ISSUE", DAVE, "PAYMENTSCHEDULED")),
      "SELF_ACTION",
    );
    const issueByCarol = decide(
      scheduledByCarol,
      "ISSUE",
      CAROL,
      "PAYMENTSCHEDULED",
    );
    expectRefused(
      apply(issueByCarol, begin("PAY_AGAIN", DAVE, "PAYMENTISSUE")),
      "SELF_ACTION",
    );
  });

  it("on: another payer may pay", () => {
    const document = decide(
      acceptedByDave(true),
      "SCHEDULE",
      CAROL,
      "ACCEPTED",
    );
    expect(record(document)?.status).toBe("PAYMENTSCHEDULED");
  });
});

describe("Billing Workspace transitions: a job that applied after FAILED (07e review H1)", () => {
  const settle = (
    transitionId: string,
    options: {
      id?: string;
      payAfter?: string | null;
      rejection?: { reason: string; final: boolean } | null;
      detail?: string | null;
    } = {},
  ) =>
    actions.settleLateTransition({
      id: options.id ?? "sub_1",
      transitionId,
      payAfter: options.payAfter ?? null,
      rejection: options.rejection ?? null,
      detail: options.detail ?? null,
      actor: ADMIN,
      at: at(40),
    });

  /** `actor` began `action` as t-1, and its COMPLETE said FAILED. */
  const failed = (
    action: "ACCEPT" | "REJECT" = "ACCEPT",
    actor = BOB,
    document = submitted(activeTeam()),
  ) =>
    apply(
      document,
      begin(action, actor, "ISSUED", {
        transitionId: "t-1",
        at: at(20),
        invoiceActionId: "inv-1",
      }),
      complete("t-1", { outcome: "FAILED" }),
    );

  it("FAILED keeps the decision with its actor and its invoice job", () => {
    const document = failed();
    expectApplied(document);
    expect(record(document)).toMatchObject({
      status: "ISSUED",
      pending: null,
      failed: {
        transitionId: "t-1",
        action: "ACCEPT",
        actor: BOB,
        at: at(20),
        invoiceActionIds: ["inv-1"],
      },
    });
  });

  // 14 M1: a newer BEGIN no longer drops the failed decision, so its job,
  // landing later, is still recorded as that decision with its own actor.
  it("refuses another decision while a failed one is unsettled", () => {
    const document = failed();
    expectRefused(
      apply(document, begin("ACCEPT", DAVE, "ISSUED", { transitionId: "t-2" })),
      "INVALID_STATE",
    );
    expectRefused(
      apply(document, begin("REJECT", BOB, "ISSUED", { transitionId: "t-2" })),
      "INVALID_STATE",
    );
    expect(record(document)?.failed?.transitionId).toBe("t-1");
  });

  it("lets the same actor retry the same decision, and keeps the failed one until it is settled", () => {
    const retried = apply(
      failed(),
      begin("ACCEPT", BOB, "ISSUED", {
        transitionId: "t-2",
        at: at(35),
        invoiceActionId: "inv-1",
      }),
    );
    expectApplied(retried);
    expect(record(retried)?.failed?.transitionId).toBe("t-1");
    // The retry fails too: its job carries the same invoice action id (14
    // V2), so the failed decision still names one, and when it was retried.
    const twice = apply(retried, complete("t-2", { outcome: "FAILED" }));
    expectApplied(twice);
    expect(record(twice)?.failed).toMatchObject({
      transitionId: "t-1",
      actor: BOB,
      at: at(20),
      invoiceActionIds: ["inv-1"],
      retriedAt: at(35),
    });
    // The retry applies: the failed decision is the same one, now recorded.
    const done = apply(retried, complete("t-2", { payAfter: at(60) }));
    expectApplied(done);
    expect(record(done)).toMatchObject({ status: "ACCEPTED", failed: null });
    expect(record(done)?.events.at(-1)).toMatchObject({
      action: "ACCEPTED",
      actor: BOB,
    });
  });

  it("14 V2: a retry must send the failed decision's invoice action id again", () => {
    for (const invoiceActionId of ["inv-2", undefined]) {
      expectRefused(
        apply(
          failed(),
          begin("ACCEPT", BOB, "ISSUED", {
            transitionId: "t-2",
            ...(invoiceActionId ? { invoiceActionId } : {}),
          }),
        ),
        "INVALID_STATE",
      );
    }
  });

  it("a retry of a decision that named no invoice action still records when it was retried", () => {
    const document = apply(
      submitted(activeTeam()),
      begin("ACCEPT", BOB, "ISSUED", { transitionId: "t-1" }),
      complete("t-1", { outcome: "FAILED" }),
      begin("ACCEPT", BOB, "ISSUED", { transitionId: "t-2", at: at(35) }),
      complete("t-2", { outcome: "FAILED" }),
    );
    expectApplied(document);
    expect(record(document)?.failed).toMatchObject({
      transitionId: "t-1",
      invoiceActionIds: [],
      retriedAt: at(35),
    });
  });

  it("a refused retry keeps the failed decision as it was", () => {
    const document = apply(
      failed(),
      begin("ACCEPT", BOB, "ISSUED", {
        transitionId: "t-2",
        invoiceActionId: "inv-1",
      }),
      complete("t-2", { outcome: "FAILED", refused: true }),
    );
    expectApplied(document);
    expect(record(document)?.failed).toMatchObject({
      transitionId: "t-1",
      invoiceActionIds: ["inv-1"],
    });
  });

  it("a FAILED the invoice model refused keeps nothing, and another decision may begin", () => {
    const document = apply(
      submitted(activeTeam()),
      begin("ACCEPT", BOB, "ISSUED", {
        transitionId: "t-1",
        invoiceActionId: "inv-1",
      }),
      complete("t-1", { outcome: "FAILED", refused: true }),
    );
    expectApplied(document);
    expect(record(document)).toMatchObject({ pending: null, failed: null });
    expectApplied(
      apply(document, begin("REJECT", DAVE, "ISSUED", { transitionId: "t-2" })),
    );
  });

  it("DISMISS_FAILED_TRANSITION clears a failed decision whose jobs were refused, and nothing else", () => {
    const dismiss = (transitionId: string, id = "sub_1") =>
      actions.dismissFailedTransition({
        id,
        transitionId,
        actor: ADMIN,
        at: at(40),
      });
    expectRefused(apply(failed(), dismiss("t-1", "sub_404")), "NOT_FOUND");
    expectRefused(apply(failed(), dismiss("t-2")), "INVALID_STATE");
    expectRefused(
      apply(submitted(activeTeam()), dismiss("t-1")),
      "INVALID_STATE",
    );
    const retrying = apply(
      failed(),
      begin("ACCEPT", BOB, "ISSUED", {
        transitionId: "t-2",
        invoiceActionId: "inv-1",
      }),
    );
    expectRefused(apply(retrying, dismiss("t-1")), "INVALID_STATE");
    const document = apply(failed(), dismiss("t-1"));
    expectApplied(document);
    expect(record(document)).toMatchObject({
      status: "ISSUED",
      failed: null,
      updatedAt: at(40),
    });
    expect(record(document)?.events.at(-1)?.action).toBe("SUBMITTED");
    expectApplied(
      apply(document, begin("REJECT", DAVE, "ISSUED", { transitionId: "t-3" })),
    );
    // A retired organization changes nothing.
    expectRefused(
      apply(
        failed(),
        actions.retireWorkspace({ reason: "x", actor: ADMIN, at: at(30) }),
        dismiss("t-1"),
      ),
      "INVALID_STATE",
    );
  });

  it("a late ACCEPT is recorded as the original decision: approver, pay-after and event", () => {
    const document = apply(
      failed("ACCEPT", DAVE, setPolicies(submitted(activeTeam()), true)),
      settle("t-1", { payAfter: at(60), detail: `Pay after ${at(60)}` }),
    );
    expectApplied(document);
    expect(record(document)).toMatchObject({
      status: "ACCEPTED",
      payAfter: at(60),
      pending: null,
      failed: null,
      updatedAt: at(40),
    });
    expect(record(document)?.events.at(-1)).toStrictEqual({
      at: at(40),
      actor: DAVE,
      action: "ACCEPTED",
      detail: `Pay after ${at(60)}`,
      status: "ACCEPTED",
    });
    // ADR 0002: the approver still may not pay it; the pay-after gate holds.
    expectRefused(
      apply(document, begin("SCHEDULE", DAVE, "ACCEPTED", { at: at(70) })),
      "SELF_ACTION",
    );
    expectRefused(
      apply(document, begin("SCHEDULE", CAROL, "ACCEPTED", { at: at(50) })),
      "PAY_AFTER_NOT_REACHED",
    );
    expectApplied(
      apply(document, begin("SCHEDULE", CAROL, "ACCEPTED", { at: at(60) })),
    );
  });

  it("a late REJECT records the rejection by the reviewer who decided it", () => {
    const document = apply(
      failed("REJECT"),
      settle("t-1", { rejection: { reason: " Wrong rate ", final: true } }),
    );
    expectApplied(document);
    expect(record(document)).toMatchObject({
      status: "REJECTED",
      finalRejected: true,
      rejection: { reason: "Wrong rate", final: true, by: BOB, at: at(40) },
    });
    expect(record(document)?.events.at(-1)).toMatchObject({
      actor: BOB,
      action: "REJECTED",
    });
  });

  it("refuses a missing record, another or no failed transition, and a second settle", () => {
    expectRefused(
      apply(failed(), settle("t-1", { id: "sub_404", payAfter: at(60) })),
      "NOT_FOUND",
    );
    expectRefused(
      apply(failed(), settle("t-2", { payAfter: at(60) })),
      "INVALID_STATE",
    );
    expectRefused(
      apply(submitted(activeTeam()), settle("t-1", { payAfter: at(60) })),
      "INVALID_STATE",
    );
    const settled = apply(failed(), settle("t-1", { payAfter: at(60) }));
    expectApplied(settled);
    expectRefused(
      apply(settled, settle("t-1", { payAfter: at(60) })),
      "INVALID_STATE",
    );
  });

  it("refuses when the mirror no longer allows the decision", () => {
    const document = failed();
    const moved = structuredClone(document);
    moved.state.global.submissions[0].status = "PAYMENTSCHEDULED";
    expectRefused(
      apply(moved, settle("t-1", { payAfter: at(60) })),
      "INVALID_STATE",
    );
  });

  it("needs the same fields as an APPLIED COMPLETE", () => {
    expectRefused(apply(failed(), settle("t-1")), "INVALID_INPUT", "payAfter");
    expectRefused(
      apply(failed("REJECT"), settle("t-1")),
      "INVALID_INPUT",
      "rejection",
    );
    expectRefused(
      apply(
        failed("REJECT"),
        settle("t-1", { rejection: { reason: "  ", final: false } }),
      ),
      "INVALID_INPUT",
      "rejection.reason",
    );
    expectRefused(
      apply(
        failed(),
        settle("t-1", { payAfter: at(60), detail: "x".repeat(1001) }),
      ),
      "INVALID_INPUT",
      "detail",
    );
  });

  it("a FAILED COMPLETE refuses detail over 1000 characters too", () => {
    expectRefused(
      apply(
        submitted(activeTeam()),
        begin("ACCEPT", BOB, "ISSUED", { transitionId: "t-1" }),
        complete("t-1", { outcome: "FAILED", detail: "x".repeat(1001) }),
      ),
      "INVALID_INPUT",
      "detail",
    );
  });

  it("SYNC_STATUS refuses while a failed decision is unsettled, whatever the status", () => {
    const sync = (status: "ACCEPTED" | "PAYMENTCLOSED") =>
      actions.syncStatus({ id: "sub_1", status, actor: ADMIN, at: at(30) });
    expectRefused(apply(failed(), sync("ACCEPTED")), "INVALID_STATE");
    // invoice v2 permits ACCEPT from PAYMENTCLOSED too (permittedTransitions),
    // so a late ACCEPT could still apply there: nothing clears it but a settle.
    const elsewhere = apply(failed(), sync("PAYMENTCLOSED"));
    expectRefused(elsewhere, "INVALID_STATE");
    expect(record(elsewhere)).toMatchObject({
      status: "ISSUED",
      failed: { transitionId: "t-1" },
    });
  });
});
