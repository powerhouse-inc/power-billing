/**
 * Ticket 13: a whole lifecycle through the typed schema, as the client sends
 * it (`billingCommandRequest`) and reads it (`readBillingResponse`). No
 * command may need the harness's direct fallback.
 */
import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  PAYER,
  REVIEWER,
  TEAM,
  activeTeam,
  ok,
  submitCommand,
} from "./harness.js";

describe("the typed transport", () => {
  it("carries submit, return, correction, payment, policies and history", async () => {
    const t = await activeTeam();
    const first = ok(
      await t.command(ALICE, submitCommand("draft-a:1")),
    ).submission!;
    expect(first.invoice.lineItems[0]).toMatchObject({
      id: "l1",
      lineItemTag: [{ dimension: "project", value: "web", label: null }],
    });
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: first.id,
        reason: "Fix the due date",
        final: false,
      }),
    );
    const correction = ok(
      await t.command(
        ALICE,
        submitCommand(
          "draft-a:2",
          { dateDue: "2027-01-15" },
          { replaces: first.id, changeNote: "New due date" },
        ),
      ),
    ).submission!;
    // FieldChange values travel as the Unknown scalar.
    const reviewed = ok(
      await t.command(REVIEWER, {
        type: "getSubmission",
        submissionId: correction.id,
      }),
    ).submission!;
    expect(reviewed.changes!.fields).toContainEqual({
      field: "dateDue",
      before: "2026-12-31T00:00:00.000Z",
      after: "2027-01-15T00:00:00.000Z",
    });
    ok(
      await t.command(REVIEWER, {
        type: "accept",
        submissionId: correction.id,
      }),
    );
    const scheduled = ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: correction.id,
        processorRef: "wire-1",
      }),
    ).submission!;
    const paymentId = scheduled.payments[0].id;
    ok(
      await t.command(PAYER, {
        type: "recordPayment",
        submissionId: correction.id,
        paymentId,
        txRef: "tx-1",
      }),
    );
    const done = ok(
      await t.command(ALICE, {
        type: "confirmReceipt",
        submissionId: correction.id,
        paymentId,
        amount: scheduled.total,
      }),
    ).submission!;
    expect(done.status).toBe("PAYMENTRECEIVED");
    // Optional fields the server leaves out stay out (not null).
    const entries = done.history;
    expect(entries.every((e) => e.kind !== undefined)).toBe(true);
    expect(entries.filter((e) => "final" in e)).toEqual([]);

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
    // The union of directory changes, member by member.
    const history = ok(
      await t.command(ADMIN, { type: "directoryHistory", limit: 10 }),
    ).directoryHistory!;
    const kinds = history.entries.flatMap((e) => e.changes.map((c) => c.kind));
    expect(kinds).toEqual(
      expect.arrayContaining([
        "policyChanged",
        "memberAdded",
        "activated",
        "organizationCreated",
      ]),
    );
    expect(
      history.entries[0].changes.find((c) => c.kind === "policyChanged"),
    ).toEqual({
      kind: "policyChanged",
      policy: "separateApproverAndPayer",
      enabled: true,
    });
    const added = history.entries
      .flatMap((e) => e.changes)
      .find((c) => c.kind === "memberAdded" && c.member.address === ALICE);
    expect(added).toEqual({
      kind: "memberAdded",
      member: TEAM.find((m) => m.address === ALICE),
    });

    expect(t.fallbacks).toEqual([]);
  });
});
