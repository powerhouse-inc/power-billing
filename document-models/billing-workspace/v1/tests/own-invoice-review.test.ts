/**
 * ADR 0026: "Only another reviewer can review your invoice" is an
 * organization policy. On by default (and for workspaces stored before it),
 * it is turned off like every policy (ADR 0013); while it is off an
 * administrator who is a reviewer may accept or reject their own invoice.
 * Nobody pays their own invoice either way.
 */
import { describe, expect, it } from "vitest";
import {
  ADMIN,
  DAVE,
  ERIN,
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

/** ADMIN also submits, reviews and pays; DAVE is a second administrator. */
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
            : m,
      ),
    }),
  );
  expectApplied(next);
  return next;
}

const requestOff = (actor = ADMIN, minutes = 2) =>
  actions.requestPolicyOff({
    id: "req-own",
    separateApproverAndPayer: false,
    adminRoleChangesNeedAnotherAdmin: false,
    ownInvoiceNeedsAnotherReviewer: true,
    actor,
    at: at(minutes),
  });

const confirmOff = (actor = DAVE, minutes = 3) =>
  actions.confirmPolicyOff({ id: "req-own", actor, at: at(minutes) });

function turnedOff(document = team()): WorkspaceDocument {
  const next = apply(document, requestOff(), confirmOff());
  expectApplied(next);
  return next;
}

const setPolicies = (
  document: WorkspaceDocument,
  ownInvoiceNeedsAnotherReviewer?: boolean,
) =>
  actions.setPolicies({
    expectedRevision: document.state.global.revision,
    separateApproverAndPayer: false,
    adminRoleChangesNeedAnotherAdmin: false,
    ...(ownInvoiceNeedsAnotherReviewer === undefined
      ? {}
      : { ownInvoiceNeedsAnotherReviewer }),
    actor: ADMIN,
    at: at(4),
  });

/** The state as stored before ADR 0026: no value for its policy. */
function storedBefore(document: WorkspaceDocument): WorkspaceDocument {
  const { ownInvoiceNeedsAnotherReviewer: _gone, ...policies } =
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

const own = (document: WorkspaceDocument, actor = ADMIN) =>
  submitted(document, { actor, id: "sub_own" });

describe("Billing Workspace: own-invoice review policy (ADR 0026)", () => {
  it("starts on: an administrator who reviews cannot decide on their own invoice", () => {
    const document = team();
    expect(document.state.global.policies.ownInvoiceNeedsAnotherReviewer).toBe(
      true,
    );
    for (const action of ["ACCEPT", "REJECT"] as const) {
      expectRefused(
        apply(own(document), begin(action, ADMIN, "ISSUED", { id: "sub_own" })),
        "SELF_ACTION",
      );
    }
  });

  it("counts as on in a workspace stored before it", () => {
    const document = storedBefore(turnedOff());
    expect(
      document.state.global.policies.ownInvoiceNeedsAnotherReviewer,
    ).toBeUndefined();
    expectRefused(
      apply(own(document), begin("ACCEPT", ADMIN, "ISSUED", { id: "sub_own" })),
      "SELF_ACTION",
    );
  });

  it("is turned off only by a request another administrator confirms", () => {
    const refused = apply(team(), setPolicies(team(), false));
    expectRefused(refused, "SECOND_ADMIN_REQUIRED");

    const requested = apply(team(), requestOff());
    expectApplied(requested);
    expect(requested.state.global.policyRequest?.turnOff).toStrictEqual({
      separateApproverAndPayer: false,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: false,
    });
    expect(requested.state.global.policies.ownInvoiceNeedsAnotherReviewer).toBe(
      true,
    );
    expectRefused(apply(requested, confirmOff(ADMIN)), "SECOND_ADMIN_REQUIRED");

    const off = turnedOff();
    expect(off.state.global.policies.ownInvoiceNeedsAnotherReviewer).toBe(
      false,
    );
    expectRefused(apply(off, requestOff()), "INVALID_INPUT");
  });

  it("is turned back on at once, and stays as it is when setPolicies leaves it out", () => {
    const off = turnedOff();
    const kept = apply(off, setPolicies(off));
    expectApplied(kept);
    expect(kept.state.global.policies.ownInvoiceNeedsAnotherReviewer).toBe(
      false,
    );

    const on = apply(off, setPolicies(off, true));
    expectApplied(on);
    expect(on.state.global.policies.ownInvoiceNeedsAnotherReviewer).toBe(true);

    const before = storedBefore(team());
    const unset = apply(before, setPolicies(before));
    expectApplied(unset);
    expect(unset.state.global.policies.ownInvoiceNeedsAnotherReviewer).toBe(
      null,
    );
  });

  it("while off, an administrator who reviews accepts or rejects their own invoice", () => {
    const accepted = decide(own(turnedOff()), "ACCEPT", ADMIN, "ISSUED", {
      id: "sub_own",
      payAfter: at(20),
    });
    expect(record(accepted, "sub_own")?.status).toBe("ACCEPTED");

    const rejected = decide(own(turnedOff()), "REJECT", ADMIN, "ISSUED", {
      id: "sub_own",
      rejection: { reason: "Wrong month", final: false },
    });
    expect(record(rejected, "sub_own")?.status).toBe("REJECTED");
  });

  it("while off, still refuses a reviewer who is not an administrator, and anyone paying their own invoice", () => {
    expectRefused(
      apply(
        own(turnedOff(), ERIN),
        begin("ACCEPT", ERIN, "ISSUED", { id: "sub_own" }),
      ),
      "SELF_ACTION",
    );
    const accepted = decide(own(turnedOff()), "ACCEPT", ADMIN, "ISSUED", {
      id: "sub_own",
      payAfter: at(20),
    });
    expectRefused(
      apply(
        accepted,
        begin("SCHEDULE", ADMIN, "ACCEPTED", { id: "sub_own", at: at(30) }),
      ),
      "SELF_ACTION",
    );
  });
});
