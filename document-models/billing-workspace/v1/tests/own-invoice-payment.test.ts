/**
 * ADR 0027: "Only another payment operator can pay your invoice" is an
 * organization policy like ADR 0026's. On by default (and for workspaces
 * stored before it), turned off by two administrators (ADR 0013); while it
 * is off an administrator who is a payment operator may take the payment
 * decisions on their own invoice. ADR 0002 still applies.
 */
import { describe, expect, it } from "vitest";
import {
  ADMIN,
  CAROL,
  DAVE,
  TEAM,
  actions,
  activeTeam,
  apply,
  at,
  begin,
  decide,
  expectApplied,
  expectRefused,
  record,
  saveDirectory,
  submitted,
  type WorkspaceDocument,
} from "./fixtures.js";

/** ADMIN submits, reviews and pays; DAVE is a second administrator; CAROL submits and pays. */
function team(): WorkspaceDocument {
  const document = activeTeam();
  const next = apply(
    document,
    saveDirectory(document, {
      members: TEAM.map((m) =>
        m.address === ADMIN
          ? { ...m, roles: ["admin", "contributor", "reviewer", "payments"] }
          : m.address === DAVE
            ? { ...m, roles: ["admin", "reviewer", "payments"] }
            : m.address === CAROL
              ? { ...m, roles: ["contributor", "payments"] }
              : m,
      ),
    }),
  );
  expectApplied(next);
  return next;
}

type Off = { reviewer?: boolean; payer?: boolean; separate?: boolean };

/** Turns the named own-invoice policies off (ADMIN asks, DAVE confirms); `separate` turns ADR 0002 on. */
function withPolicies(off: Off): WorkspaceDocument {
  let document = team();
  if (off.separate) {
    document = apply(
      document,
      actions.setPolicies({
        expectedRevision: document.state.global.revision,
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: false,
        actor: ADMIN,
        at: at(2),
      }),
    );
    expectApplied(document);
  }
  if (off.reviewer || off.payer) {
    document = apply(
      document,
      actions.requestPolicyOff({
        id: "req-own",
        separateApproverAndPayer: false,
        adminRoleChangesNeedAnotherAdmin: false,
        ownInvoiceNeedsAnotherReviewer: off.reviewer ?? false,
        ownInvoiceNeedsAnotherPayer: off.payer ?? false,
        actor: ADMIN,
        at: at(3),
      }),
      actions.confirmPolicyOff({ id: "req-own", actor: DAVE, at: at(4) }),
    );
    expectApplied(document);
  }
  return document;
}

/** `who`'s invoice, accepted by `approver`. */
function acceptedOwn(
  document: WorkspaceDocument,
  who = ADMIN,
  approver = DAVE,
): WorkspaceDocument {
  return decide(
    submitted(document, { actor: who, id: "sub_own" }),
    "ACCEPT",
    approver,
    "ISSUED",
    { id: "sub_own", payAfter: at(20) },
  );
}

const schedule = (actor = ADMIN) =>
  begin("SCHEDULE", actor, "ACCEPTED", { id: "sub_own", at: at(30) });

/** The state as stored before ADR 0027: no value for its policy. */
function storedBefore(document: WorkspaceDocument): WorkspaceDocument {
  const { ownInvoiceNeedsAnotherPayer: _gone, ...policies } =
    document.state.global.policies;
  return {
    ...document,
    state: {
      ...document.state,
      global: {
        ...document.state.global,
        policies: policies as typeof document.state.global.policies,
      },
    },
  };
}

describe("Billing Workspace: own-invoice payment policy (ADR 0027)", () => {
  it("starts on: an administrator who pays cannot pay their own invoice", () => {
    const document = acceptedOwn(team());
    expect(document.state.global.policies.ownInvoiceNeedsAnotherPayer).toBe(
      true,
    );
    expectRefused(apply(document, schedule()), "SELF_ACTION");
  });

  it("counts as on in a workspace stored before it", () => {
    const document = storedBefore(acceptedOwn(withPolicies({ payer: true })));
    expectRefused(apply(document, schedule()), "SELF_ACTION");
  });

  it("is turned off only by a request another administrator confirms, and back on at once", () => {
    const document = team();
    expectRefused(
      apply(
        document,
        actions.setPolicies({
          expectedRevision: document.state.global.revision,
          separateApproverAndPayer: false,
          adminRoleChangesNeedAnotherAdmin: false,
          ownInvoiceNeedsAnotherPayer: false,
          actor: ADMIN,
          at: at(2),
        }),
      ),
      "SECOND_ADMIN_REQUIRED",
    );
    const off = withPolicies({ payer: true });
    expect(off.state.global.policies.ownInvoiceNeedsAnotherPayer).toBe(false);
    expect(off.state.global.policies.ownInvoiceNeedsAnotherReviewer).toBe(true);
    const on = apply(
      off,
      actions.setPolicies({
        expectedRevision: off.state.global.revision,
        separateApproverAndPayer: false,
        adminRoleChangesNeedAnotherAdmin: false,
        ownInvoiceNeedsAnotherPayer: true,
        actor: ADMIN,
        at: at(5),
      }),
    );
    expectApplied(on);
    expect(on.state.global.policies.ownInvoiceNeedsAnotherPayer).toBe(true);
  });

  it("while off, an administrator who pays schedules, reports a problem with, and records their own payment", () => {
    const accepted = acceptedOwn(withPolicies({ payer: true }));
    const scheduled = decide(accepted, "SCHEDULE", ADMIN, "ACCEPTED", {
      id: "sub_own",
      minutes: 30,
    });
    expect(record(scheduled, "sub_own")?.status).toBe("PAYMENTSCHEDULED");

    const reported = decide(scheduled, "ISSUE", ADMIN, "PAYMENTSCHEDULED", {
      id: "sub_own",
      minutes: 31,
    });
    expect(record(reported, "sub_own")?.status).toBe("PAYMENTISSUE");

    const sent = decide(scheduled, "RECORD", ADMIN, "PAYMENTSCHEDULED", {
      id: "sub_own",
      minutes: 31,
      detail: "0xtx",
    });
    expect(record(sent, "sub_own")?.status).toBe("PAYMENTSENT");
  });

  it("while off, still refuses a payment operator who is not an administrator", () => {
    const document = acceptedOwn(withPolicies({ payer: true }), CAROL);
    expectRefused(apply(document, schedule(CAROL)), "SELF_ACTION");
  });

  it("does not let an administrator review their own invoice: that is ADR 0026's", () => {
    const document = submitted(withPolicies({ payer: true }), {
      actor: ADMIN,
      id: "sub_own",
    });
    expectRefused(
      apply(document, begin("ACCEPT", ADMIN, "ISSUED", { id: "sub_own" })),
      "SELF_ACTION",
    );
  });

  it("with both off and the approver-payer separation on, the administrator who accepted still cannot pay", () => {
    const accepted = acceptedOwn(
      withPolicies({ reviewer: true, payer: true, separate: true }),
      ADMIN,
      ADMIN,
    );
    expect(record(accepted, "sub_own")?.status).toBe("ACCEPTED");
    expectRefused(apply(accepted, schedule()), "SELF_ACTION");
    expect(
      apply(accepted, schedule()).operations.global.at(-1)?.error,
    ).toContain("someone other than the approver");
    expectApplied(apply(accepted, schedule(DAVE)));
  });

  it("with both off and no separation, one administrator approves and pays their own invoice", () => {
    const accepted = acceptedOwn(
      withPolicies({ reviewer: true, payer: true }),
      ADMIN,
      ADMIN,
    );
    expectApplied(apply(accepted, schedule()));
  });
});
