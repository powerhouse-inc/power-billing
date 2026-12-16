/**
 * Ticket 07d: submissions on `powerhouse/invoice` documents, decisions through
 * the workspace gate, and amendments A2 (payment problems), A3 (decided by
 * you), A4 (second review) and A5 (former members). Observed through the
 * resolvers and the fake's host view and operation logs.
 */
import { describe, expect, it } from "vitest";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import { Invoice } from "@powerhousedao/invoice/document-models/invoice";
import { dryRunIssue, invoiceActions, issuedAsExpected } from "../invoice.js";
import { invoiceSnapshot } from "../validation.js";
import { testBillingSigner } from "./billing-signer.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  DRIVE_SLUG,
  PAYER,
  REF,
  REVIEWER,
  STRANGER,
  TEAM,
  activeTeam,
  advance,
  code,
  ok,
  privateInvoice,
  submitCommand,
  wallet,
  lineItem,
  nowIso,
  setup,
} from "./harness.js";

type Team = Awaited<ReturnType<typeof activeTeam>>;

async function workspaceOf(t: Team) {
  const [ref] = await t.documents.liveWorkspaces(DRIVE);
  return ref;
}

async function workspaceLog(t: Team) {
  const ref = await workspaceOf(t);
  return t.documents.operationLog(ref.workspaceId);
}

const types = (log: { action: { type: string } }[]) =>
  log.map((entry) => entry.action.type);

async function submitted(who = ALICE, key = "draft-a:1") {
  const t = await activeTeam();
  const out = ok(await t.command(who, submitCommand(key)));
  return {
    ...t,
    id: out.submission!.id,
    documentId: out.submission!.documentId!,
  };
}

async function paymentSent(t: Team, id: string) {
  ok(await t.command(REVIEWER, { type: "accept", submissionId: id }));
  const paymentId = ok(
    await t.command(PAYER, {
      type: "schedulePayment",
      submissionId: id,
      processorRef: "wire-1",
    }),
  ).submission!.payments[0].id;
  ok(
    await t.command(PAYER, {
      type: "recordPayment",
      submissionId: id,
      paymentId,
      txRef: "tx-1",
    }),
  );
  return paymentId;
}

async function saveTeam(
  t: Team,
  members: readonly {
    address: string;
    name: string;
    roles: readonly string[];
  }[],
) {
  const revision = ok(await t.workspace(ADMIN)).directory!.revision;
  ok(
    await t.command(ADMIN, {
      type: "saveDirectory",
      directory: { name: "Acme", members, active: true, revision },
    }),
  );
}

describe("07d: submit publishes an invoice document", () => {
  it("creates a protected, ownerless invoice under the ledger, built by the model's actions with ISSUE last", async () => {
    const t = await submitted();
    const ref = await workspaceOf(t);
    expect(t.documents.hostView(t.documentId)).toMatchObject({
      documentType: "powerhouse/invoice",
      parentId: ref.ledgerDriveId,
      protected: true,
      owner: null,
    });
    // 07e: READ for the owner and the reviewers (PAYER also reviews), granted
    // by billing-api's key; nothing else.
    const kDid = (await testBillingSigner()).did.toLowerCase();
    expect(t.documents.hostView(t.documentId)?.grants).toEqual(
      [ALICE, REVIEWER, PAYER].map((address) => ({
        address,
        permission: "READ",
        grantedBy: kDid,
      })),
    );
    const invoiceLog = t.documents.operationLog(t.documentId);
    expect(invoiceLog.at(-1)?.action.type).toBe("ISSUE");
    expect(invoiceLog.every((entry) => entry.outcome.kind === "applied")).toBe(
      true,
    );
    // Invoices stay host-signed; only BOOTSTRAP and RETIRE carry K (07c).
    const hostDid = await t.documents.hostDid();
    expect(new Set(invoiceLog.map((entry) => entry.signerDid))).toEqual(
      new Set([hostDid]),
    );
    expect(t.documents.invoiceState(t.documentId)).toMatchObject({
      status: "ISSUED",
      invoiceNo: "INV-005",
      totalPriceTaxIncl: 5000,
      baseInvoice: REF(1),
    });
    expect(types(await workspaceLog(t)).slice(-3)).toEqual([
      "CLAIM_SUBMISSION",
      "ATTACH_INVOICE",
      "PUBLISH_SUBMISSION",
    ]);
    const record = t.documents
      .workspaceState(ref.workspaceId)!
      .submissions.find((s) => s.id === t.id);
    expect(record).toMatchObject({
      phase: "PUBLISHED",
      status: "ISSUED",
      documentId: t.documentId,
      contributor: ALICE,
    });
    // The id is content-addressed from (contributor, key).
    expect(t.id).toMatch(/^sub_[0-9a-f]{32}$/);
  });

  it("an unissuable invoice claims nothing and creates no document", async () => {
    const t = await activeTeam();
    const before = (await workspaceLog(t)).length;
    expect(
      code(
        await t.command(
          ALICE,
          submitCommand("k1", {
            currency: "USDC",
            lineItems: [lineItem({ description: "x", currency: "USDC" })],
          }),
        ),
      ),
    ).toBe("INVALID_STATE");
    expect((await workspaceLog(t)).length).toBe(before);
    expect(t.documents.documentsOfType("powerhouse/invoice")).toEqual([]);
  });

  it("a lost invoice job leaves the claim hidden, and a retry with the same key resumes it on the same document", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "throw";
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "UNAVAILABLE",
    );
    expect(ok(await t.workspace(ALICE)).mine).toEqual([]);
    expect(ok(await t.workspace(REVIEWER)).review).toEqual([]);
    const [created] = t.documents.documentsOfType("powerhouse/invoice");
    expect(t.documents.invoiceState(created.id)?.status).toBe("DRAFT");
    // Other content under the same key is refused while it is publishing.
    expect(
      code(
        await t.command(ALICE, submitCommand("k1", { dateDue: "2027-01-31" })),
      ),
    ).toBe("IDEMPOTENCY_CONFLICT");

    const retried = ok(await t.command(ALICE, submitCommand("k1")));
    expect(retried.submission).toMatchObject({
      status: "ISSUED",
      documentId: created.id,
    });
    expect(t.documents.documentsOfType("powerhouse/invoice")).toHaveLength(1);
    expect(ok(await t.workspace(REVIEWER)).review.map((s) => s.id)).toEqual([
      retried.submission!.id,
    ]);
    const again = ok(await t.command(ALICE, submitCommand("k1")));
    expect(again.duplicate).toBe(true);
  });

  it("an answer lost after the invoice was issued is resumed in the same call", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "throw-after-apply";
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    expect(out.submission?.status).toBe("ISSUED");
    expect(t.documents.documentsOfType("powerhouse/invoice")).toHaveLength(1);
  });

  it("an invoice action the model refuses abandons the claim; a retry with the same key starts over on a new document", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "refuse";
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "INVALID_STATE",
    );
    const ref = await workspaceOf(t);
    const [record] = t.documents.workspaceState(ref.workspaceId)!.submissions;
    expect(record.phase).toBe("ABANDONED");
    expect(ok(await t.workspace(ALICE)).mine).toEqual([]);
    const [first] = t.documents.documentsOfType("powerhouse/invoice");

    const retried = ok(await t.command(ALICE, submitCommand("k1")));
    expect(retried.submission!.id).toBe(record.id);
    expect(retried.submission!.documentId).not.toBe(first.id);
    // The abandoned document is not what was dry-run (the first action was
    // refused); no record publishes it and it has no readers.
    expect(t.documents.invoiceState(first.id)?.currency).toBe("");
    expect(t.documents.hostView(first.id)?.grants).toEqual([]);
    const ref2 = await workspaceOf(t);
    expect(
      t.documents
        .workspaceState(ref2.workspaceId)!
        .submissions.filter((s) => s.documentId === first.id),
    ).toEqual([]);
  });

  it("refuses evidence another contributor already shared, at evidence.N.ref", async () => {
    const t = await activeTeam();
    const bob = ok(
      await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })),
    ).submission!;
    const borrowed = bob.evidence[0].ref;
    const out = await t.command(ALICE, {
      ...submitCommand("a1"),
      evidence: [
        { ref: REF(1), kind: "baseInvoice", label: "Invoice.pdf" },
        {
          ref: borrowed,
          kind: "receipt",
          lineItemId: "l1",
          label: "Borrowed.pdf",
        },
      ],
    });
    expect(out).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "evidence.1.ref" },
    });
    // The refusal names nobody.
    expect(JSON.stringify(out)).not.toContain(BOB);
    expect(JSON.stringify(out)).not.toContain("Bob");
  });

  it("returns documentId on the detail for the owner and the reviewer", async () => {
    const t = await submitted();
    expect(
      ok(
        await t.command(REVIEWER, {
          type: "getSubmission",
          submissionId: t.id,
        }),
      ).submission?.documentId,
    ).toBe(t.documentId);
  });
});

describe("07d: decisions through the workspace gate", () => {
  it("accept runs BEGIN, the invoice's ACCEPT and an APPLIED COMPLETE; the invoice shows ISSUE then ACCEPT", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    expect(types(t.documents.operationLog(t.documentId)).slice(-2)).toEqual([
      "ISSUE",
      "ACCEPT",
    ]);
    const log = await workspaceLog(t);
    expect(types(log).slice(-2)).toEqual([
      "BEGIN_TRANSITION",
      "COMPLETE_TRANSITION",
    ]);
    expect(log.at(-2)?.action.input).toMatchObject({
      action: "ACCEPT",
      actor: REVIEWER,
      expectStatus: "ISSUED",
    });
    expect(log.at(-1)?.action.input).toMatchObject({ outcome: "APPLIED" });
  });

  it("two concurrent schedules: exactly one APPLIED, one payment", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    const results = await Promise.all([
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
    expect(results.map(code).sort()).toEqual(["INVALID_STATE", "OK"]);
    // The gate decided: both calls reached BEGIN, and the second was refused there.
    const begins = (await workspaceLog(t)).filter(
      (entry) =>
        entry.action.type === "BEGIN_TRANSITION" &&
        (entry.action.input as { action: string }).action === "SCHEDULE",
    );
    expect(begins.map((entry) => entry.outcome.kind).sort()).toEqual([
      "applied",
      "reducer-error",
    ]);
    const applied = (await workspaceLog(t)).filter(
      (entry) =>
        entry.action.type === "COMPLETE_TRANSITION" &&
        (entry.action.input as { outcome: string }).outcome === "APPLIED",
    );
    expect(applied).toHaveLength(2); // ACCEPT and one SCHEDULE
    const schedules = t.documents
      .operationLog(t.documentId)
      .filter((entry) => entry.action.type === "SCHEDULE_PAYMENT");
    expect(schedules).toHaveLength(1);
    expect(t.documents.invoiceState(t.documentId)?.payments).toHaveLength(1);
  });

  it("a payer removed by saveDirectory before BEGIN is refused", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    t.documents.beforeWorkspaceDispatch = async (actions) => {
      if (actions[0]?.type !== "BEGIN_TRANSITION") return;
      t.documents.beforeWorkspaceDispatch = undefined;
      await saveTeam(
        t,
        TEAM.filter((m) => m.address !== PAYER),
      );
    };
    expect(
      code(
        await t.command(PAYER, {
          type: "schedulePayment",
          submissionId: t.id,
          processorRef: "x",
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(t.documents.invoiceState(t.documentId)).toMatchObject({
      status: "ACCEPTED",
      payments: [],
    });
    const record = t.documents
      .workspaceState((await workspaceOf(t)).workspaceId)!
      .submissions.find((s) => s.id === t.id);
    expect(record).toMatchObject({ status: "ACCEPTED", pending: null });
  });

  it("a decision the invoice model refuses leaves no gate operation", async () => {
    const t = await submitted();
    await paymentSent(t, t.id);
    const before = (await workspaceLog(t)).length;
    expect(
      code(
        await t.command(ALICE, {
          type: "confirmReceipt",
          submissionId: t.id,
          paymentId: "no-such-payment",
          amount: 5000,
        }),
      ),
    ).toBe("INVALID_STATE");
    expect((await workspaceLog(t)).length).toBe(before);
  });

  it("a lost invoice answer is settled from the invoice's status: APPLIED when it moved, FAILED when it did not", async () => {
    const t = await submitted();
    t.documents.invoiceFault = "throw";
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    // Fix pass M2: one read right after a lost answer is not proof that the
    // job failed, so nothing is completed until the job is stale.
    expect(types(await workspaceLog(t)).at(-1)).toBe("BEGIN_TRANSITION");
    expect(ok(await t.workspace(REVIEWER)).review.map((s) => s.id)).toEqual([
      t.id,
    ]);
    advance(STALE);

    t.documents.invoiceFault = "throw-after-apply";
    const accepted = ok(
      await t.command(REVIEWER, { type: "accept", submissionId: t.id }),
    );
    expect(accepted.submission?.status).toBe("ACCEPTED");
    const completes = (await workspaceLog(t)).filter(
      (entry) => entry.action.type === "COMPLETE_TRANSITION",
    );
    expect(completes.at(-2)?.action.input).toMatchObject({
      outcome: "FAILED",
    });
    expect((await workspaceLog(t)).at(-1)?.action.input).toMatchObject({
      outcome: "APPLIED",
    });
  });

  it("records the server's time and the chosen payment id in the inputs", async () => {
    const t = await submitted();
    const paymentId = await paymentSent(t, t.id);
    const record = t.documents
      .operationLog(t.documentId)
      .find((entry) => entry.action.type === "REGISTER_PAYMENT_TX");
    expect(record?.action.input).toMatchObject({
      id: paymentId,
      txRef: "tx-1",
      timestamp: new Date(
        Date.parse(ok(await t.workspace(ALICE)).serverTime),
      ).toISOString(),
    });
  });
});

describe("A2: payment problems (ADR 0004)", () => {
  it("finance pays again after an issue; the history keeps the exact event", async () => {
    const t = await submitted();
    const paymentId = await paymentSent(t, t.id);
    ok(
      await t.command(PAYER, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "Bounced",
      }),
    );
    const payer = ok(await t.workspace(PAYER)).payments[0];
    expect(payer).toMatchObject({
      status: "PAYMENTISSUE",
      can: [],
      problemActions: ["payAgain", "closePayment"],
    });
    expect(
      code(await t.command(ALICE, { type: "payAgain", submissionId: t.id })),
    ).toBe("FORBIDDEN");
    const again = ok(
      await t.command(PAYER, { type: "payAgain", submissionId: t.id }),
    ).submission!;
    expect(again.status).toBe("ACCEPTED");
    expect(again.history.at(-1)).toMatchObject({
      action: "ACCEPTED",
      kind: "PAYMENT_REAPPROVED",
      actor: PAYER,
    });
    ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire-2",
      }),
    );
    expect(t.documents.invoiceState(t.documentId)?.payments).toHaveLength(2);
  });

  it("finance closes a payment with a reason; it moves to Closed and can be reopened", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    expect(
      code(
        await t.command(PAYER, {
          type: "closePayment",
          submissionId: t.id,
          reason: "LOST",
        }),
      ),
    ).toBe("INVALID_INPUT");
    const closed = ok(
      await t.command(PAYER, {
        type: "closePayment",
        submissionId: t.id,
        reason: "CANCELLED",
      }),
    ).submission!;
    expect(closed).toMatchObject({
      status: "PAYMENTCLOSED",
      closureReason: "CANCELLED",
    });
    expect(closed.history.at(-1)).toMatchObject({
      action: "PAYMENT_ISSUE",
      kind: "PAYMENT_CLOSED",
      detail: "CANCELLED",
    });
    const payer = ok(await t.workspace(PAYER));
    expect(payer.payments).toEqual([]);
    expect(payer.closedPayments?.map((s) => [s.id, s.problemActions])).toEqual([
      [t.id, ["payAgain"]],
    ]);
    // Payers keep reading a closed payment.
    ok(await t.command(PAYER, { type: "getSubmission", submissionId: t.id }));
    ok(await t.command(PAYER, { type: "payAgain", submissionId: t.id }));
    expect(ok(await t.workspace(PAYER)).payments.map((s) => s.id)).toEqual([
      t.id,
    ]);
  });

  it("a closed payment's summary carries its closure reason; others carry null (07k gap)", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    expect(ok(await t.workspace(PAYER)).payments[0].closureReason).toBeNull();
    ok(
      await t.command(PAYER, {
        type: "closePayment",
        submissionId: t.id,
        reason: "UNDERPAID",
      }),
    );
    expect(ok(await t.workspace(PAYER)).closedPayments?.[0]).toMatchObject({
      id: t.id,
      status: "PAYMENTCLOSED",
      closureReason: "UNDERPAID",
    });
    expect(ok(await t.workspace(ALICE)).mine[0].closureReason).toBe(
      "UNDERPAID",
    );
    // Paying again reopens it: no reason any more.
    ok(await t.command(PAYER, { type: "payAgain", submissionId: t.id }));
    expect(ok(await t.workspace(PAYER)).payments[0].closureReason).toBeNull();
  });

  it("the owner reports a problem once the payment was sent, next to confirming", async () => {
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
        await t.command(ALICE, {
          type: "reportPaymentIssue",
          submissionId: t.id,
          paymentId,
          issue: "Not yet",
        }),
      ),
    ).toBe("INVALID_STATE");
    ok(
      await t.command(PAYER, {
        type: "recordPayment",
        submissionId: t.id,
        paymentId,
        txRef: "tx",
      }),
    );
    expect(ok(await t.workspace(ALICE)).mine[0]).toMatchObject({
      can: ["confirmReceipt"],
      problemActions: ["reportPaymentIssue"],
    });
    const reported = ok(
      await t.command(ALICE, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "Received 4000",
      }),
    ).submission!;
    expect(reported.status).toBe("PAYMENTISSUE");
    expect(reported.history.at(-1)).toMatchObject({
      action: "PAYMENT_ISSUE",
      actor: ALICE,
    });
    const gate = (await workspaceLog(t)).find(
      (entry) =>
        entry.action.type === "BEGIN_TRANSITION" &&
        (entry.action.input as { action: string }).action === "REPORT_ISSUE",
    );
    expect(gate?.outcome.kind).toBe("applied");
  });

  it("with the separation policy, the approver cannot schedule, close or pay again", async () => {
    const t = await submitted();
    const ref = await workspaceOf(t);
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    const [policy] = await t.documents.dispatchWorkspace(
      ref.workspaceId,
      [
        BillingWorkspace.actions.setPolicies({
          expectedRevision: revision,
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: false,
          actor: ADMIN,
          at: new Date().toISOString(),
        }),
      ],
      {},
    );
    expect(policy.kind).toBe("applied");
    // PAYER also reviews: they accept, then may not pay.
    ok(await t.command(PAYER, { type: "accept", submissionId: t.id }));
    expect(ok(await t.workspace(PAYER)).payments[0]).toMatchObject({
      can: [],
      problemActions: [],
    });
    for (const command of [
      { type: "schedulePayment", submissionId: t.id, processorRef: "x" },
      { type: "closePayment", submissionId: t.id, reason: "CANCELLED" },
    ]) {
      expect(code(await t.command(PAYER, command))).toBe("SELF_ACTION");
    }
  });
});

describe("A3: reviewers keep read on what they decided (ADR 0006)", () => {
  it("lists decided invoices for their reviewer until the role is gone", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    const rita = ok(await t.workspace(REVIEWER));
    expect(rita.review).toEqual([]);
    expect(rita.decided?.map((s) => [s.id, s.status, s.can])).toEqual([
      [t.id, "ACCEPTED", []],
    ]);
    expect(
      ok(
        await t.command(REVIEWER, {
          type: "getSubmission",
          submissionId: t.id,
        }),
      ).submission?.status,
    ).toBe("ACCEPTED");
    // Another reviewer who did not decide sees nothing.
    expect(ok(await t.workspace(PAYER)).decided).toEqual([]);

    await saveTeam(
      t,
      TEAM.map((m) =>
        m.address === REVIEWER ? { ...m, roles: ["contributor"] } : m,
      ),
    );
    expect(ok(await t.workspace(REVIEWER)).decided).toEqual([]);
    expect(
      code(
        await t.command(REVIEWER, {
          type: "getSubmission",
          submissionId: t.id,
        }),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("ADR 0017: payment operators keep read on what they paid", () => {
  it("lists paid invoices for their payer, with the payment time, until the role is gone", async () => {
    const t = await submitted();
    await withFiona(t);
    expect(ok(await t.workspace(PAYER)).paid).toEqual([]);
    const paymentId = await paymentSent(t, t.id);
    const sentAt = nowIso();
    advance(60_000);
    ok(
      await t.command(ALICE, {
        type: "confirmReceipt",
        submissionId: t.id,
        paymentId,
        amount: 5000,
      }),
    );
    const paul = ok(await t.workspace(PAYER));
    expect(paul.payments).toEqual([]);
    expect(paul.paid?.map((s) => [s.id, s.status, s.can, s.paidAt])).toEqual([
      [t.id, "PAYMENTRECEIVED", [], sentAt],
    ]);
    expect(
      ok(await t.command(PAYER, { type: "getSubmission", submissionId: t.id }))
        .submission?.status,
    ).toBe("PAYMENTRECEIVED");
    // Another payment operator who did not pay it sees nothing.
    expect(ok(await t.workspace(FIONA)).paid).toEqual([]);
    expect(
      code(
        await t.command(FIONA, { type: "getSubmission", submissionId: t.id }),
      ),
    ).toBe("NOT_FOUND");
    // The owner and the reviewer get no paid list, only their own lists.
    expect(ok(await t.workspace(ALICE)).paid).toEqual([]);
    expect(ok(await t.workspace(ALICE)).mine[0].paidAt).toBe(sentAt);
    expect(ok(await t.workspace(REVIEWER)).paid).toEqual([]);

    await saveTeam(t, [
      ...TEAM.map((m) =>
        m.address === PAYER ? { ...m, roles: ["reviewer"] } : m,
      ),
      { address: FIONA, name: "Fiona Finance", roles: ["payments"] },
    ]);
    expect(ok(await t.workspace(PAYER)).paid).toEqual([]);
    expect(
      code(
        await t.command(PAYER, { type: "getSubmission", submissionId: t.id }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("paidAt is null until a payment is recorded", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire-1",
      }),
    );
    const paul = ok(await t.workspace(PAYER));
    expect(paul.payments.map((s) => s.paidAt)).toEqual([null]);
    expect(paul.paid?.map((s) => [s.id, s.status])).toEqual([
      [t.id, "PAYMENTSCHEDULED"],
    ]);
  });
});

describe("A4: second review (ADR 0007)", () => {
  it.each([false, true])(
    "marks a REJECTED history entry final: %s, and no other entry (07k gap)",
    async (final) => {
      const t = await submitted();
      const out = ok(
        await t.command(REVIEWER, {
          type: "reject",
          submissionId: t.id,
          reason: "Wrong rate",
          final,
        }),
      ).submission!;
      expect(out.history.map((e) => [e.action, e.final])).toEqual([
        ["SUBMITTED", undefined],
        ["REJECTED", final],
      ]);
    },
  );

  it("requires a one-line change note on a correction, and only there", async () => {
    const t = await submitted();
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: t.id,
        reason: "Wrong rate",
        final: false,
      }),
    );
    for (const changeNote of [null, "  ", "line one\nline two"]) {
      expect(
        await t.command(
          ALICE,
          submitCommand("draft-a:2", {}, { replaces: t.id, changeNote }),
        ),
      ).toMatchObject({
        ok: false,
        error: { code: "INVALID_INPUT", field: "changeNote" },
      });
    }
    expect(
      await t.command(
        ALICE,
        submitCommand("draft-b:1", { invoiceNo: "INV-9" }, { changeNote: "x" }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "changeNote" },
    });
  });

  it("queues a correction by its first submission, flags it, compares it, and lets reviewers read the chain", async () => {
    const t = await submitted();
    advance(60_000);
    const bob = ok(
      await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })),
    ).submission!.id;
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: t.id,
        reason: "Wrong rate",
        final: false,
      }),
    );
    advance(60_000);
    const correction = ok(
      await t.command(ALICE, {
        ...submitCommand(
          "draft-a:2",
          {
            dateDue: "2027-01-15",
            lineItems: [
              lineItem({ quantity: 8, unitPriceTaxExcl: 500 }),
              lineItem({
                id: "l2",
                description: "Hosting",
                unitPriceTaxExcl: 100,
              }),
            ],
          },
          { replaces: t.id, changeNote: "Fewer hours, hosting added" },
        ),
        evidence: [{ ref: REF(3), kind: "baseInvoice", label: "v2.pdf" }],
      }),
    ).submission!;
    expect(correction).toMatchObject({
      replaces: t.id,
      round: 2,
      changeNote: "Fewer hours, hosting added",
    });

    const rita = ok(await t.workspace(REVIEWER));
    expect(rita.review.map((s) => s.id)).toEqual([correction.id, bob]);
    expect(rita.review[0].returned).toEqual({
      reason: "Wrong rate",
      byYou: true,
    });
    expect(ok(await t.workspace(PAYER)).review[0].returned?.byYou).toBe(false);

    const seen: SubmissionDetail = ok(
      await t.command(PAYER, {
        type: "getSubmission",
        submissionId: correction.id,
      }),
    ).submission!;
    const first = ok(
      await t.command(ALICE, { type: "getSubmission", submissionId: t.id }),
    ).submission!;
    expect(seen.previous).toEqual({
      submissionId: t.id,
      documentId: first.documentId,
    });
    const changes = seen.changes!;
    expect(changes.fields).toContainEqual({
      field: "dateDue",
      before: first.invoice.dateDue,
      after: seen.invoice.dateDue,
    });
    expect(changes.lineItems.added.map((l) => l.id)).toEqual(["l2"]);
    expect(changes.lineItems.removed).toEqual([]);
    expect(changes.lineItems.changed[0]).toMatchObject({ id: "l1" });
    expect(changes.lineItems.changed[0].fields).toContainEqual(
      expect.objectContaining({ field: "quantity", before: 10, after: 8 }),
    );
    expect(changes.total).toEqual({
      before: 5000,
      after: 4100,
      currency: "USD",
    });
    expect(changes.evidence.added.map((e) => e.ref)).toEqual([REF(3)]);
    expect(changes.evidence.removed.map((e) => e.ref)).toEqual([
      REF(1),
      REF(2),
    ]);

    // While the correction waits, every reviewer but the contributor reads the previous version.
    ok(await t.command(PAYER, { type: "getSubmission", submissionId: t.id }));
    expect(
      code(await t.command(BOB, { type: "getSubmission", submissionId: t.id })),
    ).toBe("NOT_FOUND");
    // Only the newest version can be decided.
    expect(
      code(await t.command(PAYER, { type: "accept", submissionId: t.id })),
    ).toBe("NOT_FOUND");

    ok(
      await t.command(REVIEWER, {
        type: "accept",
        submissionId: correction.id,
      }),
    );
    // Decided: the chain wait is over; the deciding reviewer keeps both.
    ok(
      await t.command(REVIEWER, { type: "getSubmission", submissionId: t.id }),
    );
    expect(
      code(
        await t.command(PAYER, { type: "getSubmission", submissionId: t.id }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("counts rounds without limit", async () => {
    const t = await submitted();
    let id = t.id;
    for (const round of [2, 3]) {
      ok(
        await t.command(REVIEWER, {
          type: "reject",
          submissionId: id,
          reason: `Round ${round - 1} wrong`,
          final: false,
        }),
      );
      const next = ok(
        await t.command(
          ALICE,
          submitCommand(
            `draft-a:${round}`,
            { dateDue: `2027-01-1${round}` },
            { replaces: id, changeNote: `Fix ${round}` },
          ),
        ),
      ).submission!;
      expect(next.round).toBe(round);
      id = next.id;
    }
    expect(ok(await t.workspace(REVIEWER)).review.map((s) => s.round)).toEqual([
      3,
    ]);
  });
});

describe("A5: former members keep a narrow view (ADR 0008)", () => {
  async function removedAlice() {
    const t = await submitted();
    const paymentId = await paymentSent(t, t.id);
    await saveTeam(
      t,
      TEAM.filter((m) => m.address !== ALICE),
    );
    t.host.revokeDriveRead(ALICE);
    t.host.revokeDriveRead(BOB);
    return { ...t, paymentId };
  }

  it("serves only their own submissions after the drive READ is gone", async () => {
    const t = await removedAlice();
    const alice = ok(await t.workspace(ALICE));
    expect(alice).toMatchObject({
      driveId: DRIVE,
      me: { address: ALICE, name: null, roles: [], former: true },
      organization: null,
      directory: null,
      review: [],
      payments: [],
    });
    expect(alice.mine.map((s) => [s.id, s.can, s.problemActions])).toEqual([
      [t.id, ["confirmReceipt"], ["reportPaymentIssue"]],
    ]);
    ok(await t.command(ALICE, { type: "getSubmission", submissionId: t.id }));
    expect(code(await t.command(ALICE, submitCommand("draft-a:2")))).toBe(
      "FORBIDDEN",
    );
    // Finance keeps paying them; the name is the snapshot.
    expect(ok(await t.workspace(PAYER)).payments[0]?.contributor).toEqual({
      address: ALICE,
      name: "Alice (former member)",
    });
    const confirmed = ok(
      await t.command(ALICE, {
        type: "confirmReceipt",
        submissionId: t.id,
        paymentId: t.paymentId,
        amount: 5000,
      }),
    );
    expect(confirmed.submission?.status).toBe("PAYMENTRECEIVED");
  });

  it("can report a problem on a sent payment", async () => {
    const t = await removedAlice();
    const out = ok(
      await t.command(ALICE, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId: t.paymentId,
        issue: "Nothing arrived",
      }),
    );
    expect(out.submission?.status).toBe("PAYMENTISSUE");
  });

  it("gives everyone else without READ the same FORBIDDEN", async () => {
    const t = await removedAlice();
    for (const who of [BOB, STRANGER]) {
      expect(code(await t.workspace(who))).toBe("FORBIDDEN");
      expect(
        code(
          await t.command(who, { type: "getSubmission", submissionId: t.id }),
        ),
      ).toBe("FORBIDDEN");
    }
    // Only the exact drive id admits a former member; a slug does not resolve.
    expect(code(await t.workspace(ALICE, DRIVE_SLUG))).toBe("FORBIDDEN");
    expect(
      code(
        await t.command(ALICE, {
          type: "accept",
          submissionId: t.id,
        }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("an owner who lost the contributor role but keeps READ can still confirm", async () => {
    const t = await submitted();
    const paymentId = await paymentSent(t, t.id);
    await saveTeam(
      t,
      TEAM.map((m) =>
        m.address === ALICE ? { ...m, roles: ["reviewer"] } : m,
      ),
    );
    expect(ok(await t.workspace(ALICE)).mine.map((s) => s.id)).toEqual([t.id]);
    ok(
      await t.command(ALICE, {
        type: "confirmReceipt",
        submissionId: t.id,
        paymentId,
        amount: 5000,
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Fix pass (review 2026-12-15): H1, M1, M2, M3 and the lows.

const FIONA = wallet(7);
/** A little more than the default time before a lost invoice job counts as lost. */
const STALE = 10 * 60_000 + 1;

async function withFiona(t: Team) {
  await saveTeam(t, [
    ...TEAM,
    { address: FIONA, name: "Fiona Finance", roles: ["payments"] },
  ]);
}

async function recordOf(t: Team, id: string) {
  return t.documents
    .workspaceState((await workspaceOf(t)).workspaceId)!
    .submissions.find((s) => s.id === id)!;
}

const lastOf = async (t: Team, type: string) =>
  (await workspaceLog(t)).filter((entry) => entry.action.type === type).at(-1);

describe("H1: the version a correction replaces is shown only to its readers", () => {
  /** ALICE's correction of a returned invoice, accepted by REVIEWER. */
  async function acceptedCorrection() {
    const t = await submitted();
    await withFiona(t);
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: t.id,
        reason: "secret reason",
        final: false,
      }),
    );
    const correction = ok(
      await t.command(
        ALICE,
        submitCommand(
          "draft-a:2",
          { dateDue: "2027-01-15" },
          { replaces: t.id, changeNote: "New due date" },
        ),
      ),
    ).submission!.id;
    ok(await t.command(REVIEWER, { type: "accept", submissionId: correction }));
    return { ...t, correction };
  }

  const hidden = {
    previous: null,
    changes: null,
    returned: null,
    replaces: null,
  };

  it("a payments-only member gets no previous, changes, returned or replaces, and nothing that names them", async () => {
    const t = await acceptedCorrection();
    expect(
      code(
        await t.command(FIONA, { type: "getSubmission", submissionId: t.id }),
      ),
    ).toBe("NOT_FOUND");
    const seen = ok(
      await t.command(FIONA, {
        type: "getSubmission",
        submissionId: t.correction,
      }),
    ).submission!;
    expect(seen).toMatchObject(hidden);
    const row = ok(await t.workspace(FIONA)).payments.find(
      (s) => s.id === t.correction,
    )!;
    expect(row).toMatchObject({ returned: null, replaces: null });
    for (const leak of ["secret reason", t.id, t.documentId]) {
      expect(JSON.stringify(seen)).not.toContain(leak);
      expect(JSON.stringify(row)).not.toContain(leak);
    }
  });

  it("a reviewer who did not decide the first version loses it once the correction is decided", async () => {
    const t = await acceptedCorrection();
    // PAYER reviews and pays, and decided neither version.
    expect(
      code(
        await t.command(PAYER, { type: "getSubmission", submissionId: t.id }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      ok(
        await t.command(PAYER, {
          type: "getSubmission",
          submissionId: t.correction,
        }),
      ).submission,
    ).toMatchObject(hidden);
  });

  it("the deciding reviewer, the owner and the owner as a former member still see both versions", async () => {
    const t = await acceptedCorrection();
    const rita = ok(
      await t.command(REVIEWER, {
        type: "getSubmission",
        submissionId: t.correction,
      }),
    ).submission!;
    expect(rita).toMatchObject({
      previous: { submissionId: t.id, documentId: t.documentId },
      returned: { reason: "secret reason", byYou: true },
      replaces: t.id,
    });
    expect(rita.changes?.fields.map((f) => f.field)).toContain("dateDue");

    const alice = ok(
      await t.command(ALICE, {
        type: "getSubmission",
        submissionId: t.correction,
      }),
    ).submission!;
    expect(alice).toMatchObject({
      previous: { submissionId: t.id },
      returned: { reason: "secret reason", byYou: false },
      replaces: t.id,
    });
    expect(alice.changes).not.toBeNull();

    await saveTeam(
      t,
      [
        ...TEAM,
        { address: FIONA, name: "Fiona Finance", roles: ["payments"] },
      ].filter((m) => m.address !== ALICE),
    );
    t.host.revokeDriveRead(ALICE);
    const former = ok(
      await t.command(ALICE, {
        type: "getSubmission",
        submissionId: t.correction,
      }),
    ).submission!;
    expect(former).toMatchObject({
      previous: { submissionId: t.id },
      returned: { reason: "secret reason" },
      replaces: t.id,
    });
  });
});

describe("07k H1: the version that replaced one is named only to its readers", () => {
  /** ALICE's invoice returned by REVIEWER, and its correction waiting for review. */
  async function correctionWaiting() {
    const t = await submitted();
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: t.id,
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
          { replaces: t.id, changeNote: "New due date" },
        ),
      ),
    ).submission!.id;
    return { ...t, correction };
  }

  const firstVersion = async (
    t: Awaited<ReturnType<typeof correctionWaiting>>,
    who: string,
  ) =>
    ok(await t.command(who, { type: "getSubmission", submissionId: t.id }))
      .submission!;

  it("while the correction waits, every reader of the chain is given the link", async () => {
    const t = await correctionWaiting();
    for (const who of [ALICE, REVIEWER, PAYER]) {
      expect((await firstVersion(t, who)).replacedBy).toBe(t.correction);
    }
  });

  it("decided by another reviewer: the returning reviewer keeps the old version but loses the link", async () => {
    const t = await correctionWaiting();
    ok(await t.command(PAYER, { type: "accept", submissionId: t.correction }));
    // REVIEWER may no longer open the correction ...
    expect(
      code(
        await t.command(REVIEWER, {
          type: "getSubmission",
          submissionId: t.correction,
        }),
      ),
    ).toBe("NOT_FOUND");
    // ... so the version they decided does not point to it, in the detail
    // or in Decided by you.
    const detail = await firstVersion(t, REVIEWER);
    expect(detail.replacedBy).toBeNull();
    const row = ok(await t.workspace(REVIEWER)).decided!.find(
      (s) => s.id === t.id,
    )!;
    expect(row.replacedBy).toBeNull();
    for (const leak of [JSON.stringify(detail), JSON.stringify(row)]) {
      expect(leak).not.toContain(t.correction);
    }
  });

  it("decided by another reviewer: the owner and the deciding reviewer keep the link", async () => {
    const t = await correctionWaiting();
    ok(await t.command(PAYER, { type: "accept", submissionId: t.correction }));
    expect((await firstVersion(t, ALICE)).replacedBy).toBe(t.correction);
    expect(
      ok(await t.workspace(ALICE)).mine.find((s) => s.id === t.id)!.replacedBy,
    ).toBe(t.correction);
    // PAYER decided the correction, not the first version: it stays hidden.
    expect(
      code(
        await t.command(PAYER, { type: "getSubmission", submissionId: t.id }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("decided by the same reviewer: they read both versions, link included", async () => {
    const t = await correctionWaiting();
    ok(
      await t.command(REVIEWER, {
        type: "accept",
        submissionId: t.correction,
      }),
    );
    expect((await firstVersion(t, REVIEWER)).replacedBy).toBe(t.correction);
  });

  it("a payment operator reads the accepted correction with replaces: null, and the first version is not found", async () => {
    const t = await correctionWaiting();
    await withFiona(t);
    ok(await t.command(PAYER, { type: "accept", submissionId: t.correction }));
    const seen = ok(
      await t.command(FIONA, {
        type: "getSubmission",
        submissionId: t.correction,
      }),
    ).submission!;
    expect(seen.replaces).toBeNull();
    expect(seen.previous).toBeNull();
    expect(JSON.stringify(seen)).not.toContain(t.id);
    expect(
      code(
        await t.command(FIONA, { type: "getSubmission", submissionId: t.id }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      ok(await t.workspace(FIONA)).payments.find((s) => s.id === t.correction),
    ).toMatchObject({ replaces: null });
  });

  it("an owner who left the organization keeps the link to their own correction", async () => {
    const t = await correctionWaiting();
    ok(await t.command(PAYER, { type: "accept", submissionId: t.correction }));
    await saveTeam(
      t,
      TEAM.filter((m) => m.address !== ALICE),
    );
    t.host.revokeDriveRead(ALICE);
    expect((await firstVersion(t, ALICE)).replacedBy).toBe(t.correction);
  });
});

describe("M1: any refused invoice action abandons the submission", () => {
  it("a refused receipt before an applied ISSUE abandons, never publishes; the same key starts over", async () => {
    const t = await activeTeam();
    // The action before ISSUE is the receipt for line l1.
    t.documents.invoiceFault = { refuseAt: -2 };
    expect(await t.command(ALICE, submitCommand("k1"))).toMatchObject({
      ok: false,
      error: { code: "INVALID_STATE" },
    });
    const [first] = t.documents.documentsOfType("powerhouse/invoice");
    // The job ran on: the document is ISSUED, without the refused receipt.
    expect(t.documents.invoiceState(first.id)).toMatchObject({
      status: "ISSUED",
    });
    expect(t.documents.invoiceState(first.id)?.lineItems[0]?.receipts).toEqual(
      [],
    );
    const ref = await workspaceOf(t);
    const [record] = t.documents.workspaceState(ref.workspaceId)!.submissions;
    expect(record.phase).toBe("ABANDONED");
    expect(types(await workspaceLog(t))).not.toContain("PUBLISH_SUBMISSION");
    expect(ok(await t.workspace(REVIEWER)).review).toEqual([]);

    const retried = ok(await t.command(ALICE, submitCommand("k1")));
    expect(retried.submission!.documentId).not.toBe(first.id);
    expect(retried.submission!.status).toBe("ISSUED");
  });

  it("a resumed publish compares the whole issued document, receipts included", () => {
    const actions = invoiceActions(
      invoiceSnapshot(privateInvoice()),
      [
        { ref: REF(1), kind: "baseInvoice", label: "Invoice.pdf" },
        { ref: REF(2), kind: "receipt", lineItemId: "l1", label: "T.pdf" },
      ],
      "2026-12-01",
    );
    const expected = dryRunIssue(actions);
    expect(issuedAsExpected(dryRunIssue(actions), expected)).toBe(true);
    const withoutReceipt = actions.filter(
      (a) => a.type !== "ADD_LINE_ITEM_RECEIPT",
    );
    expect(issuedAsExpected(dryRunIssue(withoutReceipt), expected)).toBe(false);
  });
});

describe("M2: a decision whose outcome is unknown stays in flight", () => {
  it("a late apply is not recorded as FAILED; retries answer UNAVAILABLE, then settle APPLIED", async () => {
    const t = await submitted();
    t.documents.invoiceFault = "apply-later";
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    expect(types(await workspaceLog(t)).at(-1)).toBe("BEGIN_TRANSITION");
    expect((await recordOf(t, t.id)).pending).toMatchObject({
      action: "ACCEPT",
    });
    expect(ok(await t.workspace(REVIEWER)).review[0]?.can).toEqual([]);

    // While the decision is in flight every retry says so, not INVALID_STATE.
    for (const command of [
      { type: "accept", submissionId: t.id },
      { type: "reject", submissionId: t.id, reason: "x", final: false },
    ]) {
      const out = await t.command(REVIEWER, command);
      expect(out).toMatchObject({
        ok: false,
        error: { code: "UNAVAILABLE" },
      });
      expect(!out.ok && out.error.message).toMatch(/still being completed/);
    }

    await t.documents.releaseHeldInvoiceJobs();
    expect(t.documents.invoiceState(t.documentId)?.status).toBe("ACCEPTED");
    const retried = await t.command(REVIEWER, {
      type: "accept",
      submissionId: t.id,
    });
    expect(retried).toMatchObject({
      ok: false,
      error: { code: "INVALID_STATE" },
    });
    expect(!retried.ok && retried.error.message).toMatch(/accepted/);
    expect(
      (await lastOf(t, "COMPLETE_TRANSITION"))?.action.input,
    ).toMatchObject({ outcome: "APPLIED" });
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "ACCEPTED",
      pending: null,
    });
    expect(ok(await t.workspace(PAYER)).payments[0]).toMatchObject({
      id: t.id,
      can: ["schedulePayment"],
    });
    expect(ok(await t.workspace(REVIEWER)).decided?.map((s) => s.id)).toEqual([
      t.id,
    ]);
  });

  it("a job that never arrives is settled FAILED only after the threshold, and the decision can be taken again", async () => {
    const t = await submitted();
    t.documents.invoiceFault = "throw";
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    expect(await lastOf(t, "COMPLETE_TRANSITION")).toBeUndefined();
    advance(STALE);
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    const completes = (await workspaceLog(t))
      .filter((entry) => entry.action.type === "COMPLETE_TRANSITION")
      .map((entry) => (entry.action.input as { outcome: string }).outcome);
    expect(completes).toEqual(["FAILED", "APPLIED"]);
  });

  it("an invoice that moved after a FAILED settle is recorded as the original decision by the next decision (07e H1)", async () => {
    const t = await submitted();
    t.documents.invoiceFault = "apply-later";
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    advance(STALE);
    // The owner's refused command settles the stale decision as FAILED.
    expect(
      code(
        await t.command(ALICE, {
          type: "confirmReceipt",
          submissionId: t.id,
          paymentId: "p",
          amount: 5000,
        }),
      ),
    ).toBe("INVALID_STATE");
    expect(
      (await lastOf(t, "COMPLETE_TRANSITION"))?.action.input,
    ).toMatchObject({ outcome: "FAILED" });
    // Then the late job lands: the invoice is ACCEPTED, the mirror ISSUED.
    await t.documents.releaseHeldInvoiceJobs();
    expect((await recordOf(t, t.id)).status).toBe("ISSUED");

    const again = await t.command(REVIEWER, {
      type: "accept",
      submissionId: t.id,
    });
    expect(!again.ok && again.error).toMatchObject({ code: "INVALID_STATE" });
    expect(await lastOf(t, "SYNC_STATUS")).toBeUndefined();
    expect(
      (await lastOf(t, "SETTLE_LATE_TRANSITION"))?.action.input,
    ).toMatchObject({ id: t.id, actor: REVIEWER });
    const settled = await recordOf(t, t.id);
    expect(settled).toMatchObject({ status: "ACCEPTED", failed: null });
    expect(settled.payAfter).not.toBeNull();
    // The approver is on the record, as for a decision that applied in time.
    expect(settled.events.at(-1)).toMatchObject({
      action: "ACCEPTED",
      actor: REVIEWER,
    });
    ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire",
      }),
    );
  });
});

describe("M3: nothing stays blocked with a misleading answer", () => {
  it("a lost COMPLETE is settled APPLIED by the next command on the record", async () => {
    const t = await submitted();
    t.documents.beforeWorkspaceDispatch = (actions) => {
      if (actions[0]?.type !== "COMPLETE_TRANSITION") return Promise.resolve();
      t.documents.beforeWorkspaceDispatch = undefined;
      return Promise.reject(new Error("Injected: COMPLETE was lost."));
    };
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    expect(t.documents.invoiceState(t.documentId)?.status).toBe("ACCEPTED");

    const reject = await t.command(REVIEWER, {
      type: "reject",
      submissionId: t.id,
      reason: "late",
      final: false,
    });
    expect(!reject.ok && reject.error.code).toBe("INVALID_STATE");
    expect(!reject.ok && reject.error.message).toMatch(/accepted/);
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "ACCEPTED",
      pending: null,
    });
    const settled = (await lastOf(t, "COMPLETE_TRANSITION"))?.action.input;
    expect(settled).toMatchObject({ outcome: "APPLIED" });
    expect((settled as { payAfter?: string }).payAfter).toBeTruthy();
    ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire",
      }),
    );
  });

  it("a late publish job is resumed by a retry with the same key", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "apply-later";
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "UNAVAILABLE",
    );
    await t.documents.releaseHeldInvoiceJobs();
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    expect(out.submission?.status).toBe("ISSUED");
    expect(t.documents.documentsOfType("powerhouse/invoice")).toHaveLength(1);
  });

  it("a retry that re-sent the job before the late one landed still publishes once", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "apply-later";
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "UNAVAILABLE",
    );
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    await t.documents.releaseHeldInvoiceJobs();
    const detail = ok(
      await t.command(ALICE, {
        type: "getSubmission",
        submissionId: out.submission!.id,
      }),
    ).submission!;
    expect(detail.status).toBe("ISSUED");
    expect(detail.invoice.lineItems).toHaveLength(1);
  });

  it("a half-built document with an unknown outcome waits, then is released, and the same key starts over", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "throw";
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "UNAVAILABLE",
    );
    const [first] = t.documents.documentsOfType("powerhouse/invoice");
    // Part of a job lands (as a late, partly refused job would leave it).
    await t.documents.dispatchInvoice(
      first.id,
      [Invoice.actions.editInvoice({ currency: "EUR" })],
      {},
    );
    const waiting = await t.command(ALICE, submitCommand("k1"));
    expect(!waiting.ok && waiting.error.code).toBe("UNAVAILABLE");
    expect(!waiting.ok && waiting.error.message).toMatch(
      /still being published/,
    );
    advance(STALE);
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "UNAVAILABLE",
    );
    const ref = await workspaceOf(t);
    expect(
      t.documents.workspaceState(ref.workspaceId)!.submissions[0],
    ).toMatchObject({ phase: "ABANDONED" });
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    expect(out.submission!.documentId).not.toBe(first.id);
  });

  it("a hidden claim on the same number answers UNAVAILABLE, and is released once stale for a new draft revision", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "throw";
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "UNAVAILABLE",
    );
    const next = submitCommand("k2", { dateDue: "2027-01-31" });
    const early = await t.command(ALICE, next);
    expect(!early.ok && early.error.code).toBe("UNAVAILABLE");
    expect(!early.ok && early.error.message).toMatch(/still being published/);
    advance(STALE);
    const out = ok(await t.command(ALICE, next));
    expect(out.submission?.status).toBe("ISSUED");
    const ref = await workspaceOf(t);
    const phases = t.documents
      .workspaceState(ref.workspaceId)!
      .submissions.map((s) => [s.submissionKey, s.phase]);
    expect(phases).toEqual([
      ["k1", "ABANDONED"],
      ["k2", "PUBLISHED"],
    ]);
  });
});

describe("Lows", () => {
  it("L1: a correction under another number names invoice.invoiceNo", async () => {
    const t = await submitted();
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: t.id,
        reason: "fix",
        final: false,
      }),
    );
    expect(
      await t.command(
        ALICE,
        submitCommand(
          "draft-a:2",
          { invoiceNo: "INV-006" },
          { replaces: t.id },
        ),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "invoice.invoiceNo" },
    });
  });

  it("L2: when another replica attached its document first, the retry publishes that one", async () => {
    const t = await activeTeam();
    const ref = await workspaceOf(t);
    let theirs = "";
    t.documents.beforeWorkspaceDispatch = async (actions) => {
      const [attach] = actions;
      if (attach.type !== "ATTACH_INVOICE") return;
      t.documents.beforeWorkspaceDispatch = undefined;
      theirs = await t.documents.createInvoice(ref.ledgerDriveId, "theirs", {});
      await t.documents.dispatchWorkspace(
        ref.workspaceId,
        [
          BillingWorkspace.actions.attachInvoice({
            id: (attach.input as { id: string }).id,
            documentId: theirs,
            actor: ALICE,
            at: new Date().toISOString(),
          }),
        ],
        {},
      );
    };
    const first = await t.command(ALICE, submitCommand("k1"));
    expect(!first.ok && first.error.code).toBe("UNAVAILABLE");
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    expect(out.submission?.documentId).toBe(theirs);
    expect(out.submission?.status).toBe("ISSUED");
  });

  it("L3: an invoice document is named after its record, so repair can find orphans", async () => {
    const t = await submitted();
    expect(t.documents.documentName(t.documentId)).toBe(
      `Invoice INV-005 · ${t.id}`,
    );
  });

  it("L4: a permission-service outage is UNAVAILABLE, never the former-member view", async () => {
    const t = await submitted();
    t.host.outage = new Error("database down");
    for (const who of [ALICE, REVIEWER]) {
      expect(code(await t.workspace(who))).toBe("UNAVAILABLE");
      expect(
        code(
          await t.command(who, { type: "getSubmission", submissionId: t.id }),
        ),
      ).toBe("UNAVAILABLE");
    }
  });

  it("L6: with the separation policy, the approver cannot record, report or pay again either", async () => {
    const t = await submitted();
    await withFiona(t);
    const ref = await workspaceOf(t);
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    const [policy] = await t.documents.dispatchWorkspace(
      ref.workspaceId,
      [
        BillingWorkspace.actions.setPolicies({
          expectedRevision: revision,
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: false,
          actor: ADMIN,
          at: new Date().toISOString(),
        }),
      ],
      {},
    );
    expect(policy.kind).toBe("applied");
    ok(await t.command(PAYER, { type: "accept", submissionId: t.id }));
    const paymentId = ok(
      await t.command(FIONA, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire",
      }),
    ).submission!.payments[0].id;
    for (const command of [
      { type: "recordPayment", submissionId: t.id, paymentId, txRef: "tx" },
      {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "x",
      },
    ]) {
      expect(code(await t.command(PAYER, command))).toBe("SELF_ACTION");
    }
    ok(
      await t.command(FIONA, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "Bounced",
      }),
    );
    expect(
      code(await t.command(PAYER, { type: "payAgain", submissionId: t.id })),
    ).toBe("SELF_ACTION");
    ok(await t.command(FIONA, { type: "payAgain", submissionId: t.id }));
  });
});

// Final review 14, M1: a newer decision no longer drops a failed one, so a
// stalled job that lands later is recorded as its own decision, with its
// own actor, or is shown refused by the invoice's operations.
describe("14 M1: a late decision is always recorded as itself", () => {
  const RITA = wallet(8);

  async function withRita(t: Team) {
    await saveTeam(t, [
      ...TEAM,
      { address: RITA, name: "Rita Reviewer", roles: ["reviewer"] },
    ]);
  }

  /** REVIEWER's decision whose job is held, then completed FAILED once stale. */
  async function stalled(
    command: Record<string, unknown> = { type: "accept" },
    fault: "apply-later" | "refuse-later" | "throw" = "apply-later",
    options: { onUnexpected?: (error: unknown) => void } = {},
  ) {
    const t = await activeTeam(undefined, DRIVE, options);
    const out = ok(await t.command(ALICE, submitCommand("draft-a:1")));
    const id = out.submission!.id;
    const documentId = out.submission!.documentId!;
    await withRita(t);
    t.documents.invoiceFault = fault;
    expect(
      code(await t.command(REVIEWER, { ...command, submissionId: id })),
    ).toBe("UNAVAILABLE");
    advance(STALE);
    // The owner's refused command settles the stale decision as FAILED.
    expect(
      code(
        await t.command(ALICE, {
          type: "confirmReceipt",
          submissionId: id,
          paymentId: "p",
          amount: 5000,
        }),
      ),
    ).toBe("INVALID_STATE");
    return { ...t, id, documentId };
  }

  it("BEGIN names the invoice action it sends", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    const sent = t.documents
      .operationLog(t.documentId)
      .find((entry) => entry.action.type === "ACCEPT");
    expect((await lastOf(t, "BEGIN_TRANSITION"))?.action.input).toMatchObject({
      invoiceActionId: sent?.action.id,
    });
  });

  it("a late ACCEPT: another reviewer's REJECT waits, and the ACCEPT is recorded with its own approver and pay-after", async () => {
    const t = await stalled();
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "ISSUED",
      pending: null,
      failed: { action: "ACCEPT", actor: REVIEWER },
    });
    // Nobody else is offered a decision while it is unsettled.
    expect(ok(await t.workspace(RITA)).review[0]?.can).toEqual([]);
    const begins = (await workspaceLog(t)).filter(
      (entry) => entry.action.type === "BEGIN_TRANSITION",
    ).length;
    const waiting = await t.command(RITA, {
      type: "reject",
      submissionId: t.id,
      reason: "No",
      final: false,
    });
    expect(waiting).toMatchObject({
      ok: false,
      error: { code: "UNAVAILABLE" },
    });
    expect(!waiting.ok && waiting.error.message).toMatch(/earlier decision/);
    expect(
      (await workspaceLog(t)).filter(
        (entry) => entry.action.type === "BEGIN_TRANSITION",
      ),
    ).toHaveLength(begins);

    await t.documents.releaseHeldInvoiceJobs();
    expect(t.documents.invoiceState(t.documentId)?.status).toBe("ACCEPTED");
    const late = await t.command(RITA, {
      type: "reject",
      submissionId: t.id,
      reason: "No",
      final: false,
    });
    expect(!late.ok && late.error.code).toBe("INVALID_STATE");
    expect(await lastOf(t, "SYNC_STATUS")).toBeUndefined();
    const settled = await recordOf(t, t.id);
    expect(settled).toMatchObject({ status: "ACCEPTED", failed: null });
    expect(settled.payAfter).toBe(
      t.documents.invoiceState(t.documentId)?.payAfter,
    );
    expect(settled.events.at(-1)).toMatchObject({
      action: "ACCEPTED",
      actor: REVIEWER,
    });
    expect(ok(await t.workspace(REVIEWER)).decided?.map((s) => s.id)).toEqual([
      t.id,
    ]);
  });

  it("a late ACCEPT is never recorded as another reviewer's acceptance", async () => {
    const t = await stalled();
    expect(
      code(await t.command(RITA, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    await t.documents.releaseHeldInvoiceJobs();
    expect(
      code(await t.command(RITA, { type: "accept", submissionId: t.id })),
    ).toBe("INVALID_STATE");
    const settled = await recordOf(t, t.id);
    expect(
      settled.events.filter((event) => event.action === "ACCEPTED"),
    ).toEqual([expect.objectContaining({ actor: REVIEWER })]);
  });

  it("a late REJECT is recorded with its reason; the contributor can correct it", async () => {
    const errors: unknown[] = [];
    const t = await stalled(
      { type: "reject", reason: "Wrong rate", final: false },
      "apply-later",
      { onUnexpected: (error) => errors.push(error) },
    );
    expect(
      code(await t.command(RITA, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    await t.documents.releaseHeldInvoiceJobs();
    expect(
      code(await t.command(RITA, { type: "accept", submissionId: t.id })),
    ).toBe("INVALID_STATE");
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "REJECTED",
      failed: null,
      rejection: { reason: "Wrong rate", final: false, by: REVIEWER },
    });
    expect(errors.filter((e) => /needs an operator/.test(String(e)))).toEqual(
      [],
    );
    ok(
      await t.command(
        ALICE,
        submitCommand("draft-a:2", {}, { replaces: t.id }),
      ),
    );
  });

  it("a failed decision whose job the invoice refused is dismissed, and another decision goes ahead", async () => {
    const t = await stalled({ type: "accept" }, "refuse-later");
    await t.documents.releaseHeldInvoiceJobs();
    expect(t.documents.invoiceState(t.documentId)?.status).toBe("ISSUED");
    ok(
      await t.command(RITA, {
        type: "reject",
        submissionId: t.id,
        reason: "No",
        final: false,
      }),
    );
    expect(
      (await lastOf(t, "DISMISS_FAILED_TRANSITION"))?.action.input,
    ).toMatchObject({ id: t.id, actor: RITA });
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "REJECTED",
      failed: null,
      rejection: { by: RITA },
    });
  });

  it("a job that never arrived holds the record for its actor alone, who may take it again", async () => {
    const t = await stalled({ type: "accept" }, "throw");
    expect(
      code(
        await t.command(RITA, {
          type: "reject",
          submissionId: t.id,
          reason: "No",
          final: false,
        }),
      ),
    ).toBe("UNAVAILABLE");
    expect(await lastOf(t, "DISMISS_FAILED_TRANSITION")).toBeUndefined();
    expect(ok(await t.workspace(REVIEWER)).review[0]?.can).toEqual(["accept"]);
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "ACCEPTED",
      failed: null,
    });
  });

  it("a decision the invoice model refused keeps nothing, so another reviewer may decide at once", async () => {
    const t = await submitted();
    await withRita(t);
    t.documents.invoiceFault = "refuse";
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("INVALID_STATE");
    expect(
      (await lastOf(t, "COMPLETE_TRANSITION"))?.action.input,
    ).toMatchObject({ outcome: "FAILED", refused: true });
    expect((await recordOf(t, t.id)).failed).toBeNull();
    ok(
      await t.command(RITA, {
        type: "reject",
        submissionId: t.id,
        reason: "No",
        final: false,
      }),
    );
  });

  it("an acceptance nobody decided is never synced: it needs an operator", async () => {
    const errors: unknown[] = [];
    const t = await activeTeam(undefined, DRIVE, {
      onUnexpected: (error) => errors.push(error),
    });
    const out = ok(await t.command(ALICE, submitCommand("draft-a:1")));
    const id = out.submission!.id;
    // Out of band: a host operator accepts the invoice document directly.
    await t.documents.dispatchInvoice(
      out.submission!.documentId!,
      [Invoice.actions.accept({ payAfter: "2026-12-01T00:00:00.000Z" })],
      {},
    );
    const refused = await t.command(PAYER, {
      type: "schedulePayment",
      submissionId: id,
      processorRef: "wire",
    });
    expect(!refused.ok && refused.error.code).toBe("UNAVAILABLE");
    expect(await lastOf(t, "SYNC_STATUS")).toBeUndefined();
    expect((await recordOf(t, id)).status).toBe("ISSUED");
    expect(errors.some((e) => /needs an operator/.test(String(e)))).toBe(true);
  });

  // M1 verification V1: a hold must not block the other members for good.
  const rejectBy = (t: { id: string }) => ({
    type: "reject",
    submissionId: t.id,
    reason: "No",
    final: false,
  });
  const held = (errors: unknown[]) =>
    errors.map(String).filter((e) => /HELD_DECISION/.test(e));

  it("V1: the held actor loses the role; once the reactor shows the job failed, another reviewer's command clears the hold", async () => {
    const errors: unknown[] = [];
    const t = await stalled({ type: "accept" }, "apply-later", {
      onUnexpected: (error) => errors.push(error),
    });
    const { transitionId } = (await recordOf(t, t.id)).failed!;
    await saveTeam(t, [
      ...TEAM.map((m) =>
        m.address === REVIEWER ? { ...m, roles: ["contributor"] } : m,
      ),
      { address: RITA, name: "Rita Reviewer", roles: ["reviewer"] },
    ]);
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).not.toBe("OK");
    // The job is still queued: it may apply, so the hold stays, honestly.
    for (let i = 0; i < 2; i++) {
      const waiting = await t.command(RITA, rejectBy(t));
      expect(code(waiting)).toBe("UNAVAILABLE");
      expect(!waiting.ok && waiting.error.message).toMatch(
        /may still be applied.*ask the operator/,
      );
      expect(!waiting.ok && waiting.error.message).not.toMatch(/shortly/);
    }
    expect(await lastOf(t, "DISMISS_FAILED_TRANSITION")).toBeUndefined();
    // One operator line, with the submission, the transition and its age.
    expect(held(errors)).toHaveLength(1);
    expect(held(errors)[0]).toContain(t.id);
    expect(held(errors)[0]).toContain(transitionId);
    expect(held(errors)[0]).toMatch(/ACCEPT by .*\d+ min ago/);

    t.documents.failHeldInvoiceJobs();
    ok(await t.command(RITA, rejectBy(t)));
    expect(
      (await lastOf(t, "DISMISS_FAILED_TRANSITION"))?.action.input,
    ).toMatchObject({ id: t.id, transitionId, actor: RITA });
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "REJECTED",
      failed: null,
      rejection: { by: RITA },
    });
  });

  it("V1: the held actor left and the job never arrived; after a host restart another reviewer's command clears the hold", async () => {
    const errors: unknown[] = [];
    const t = await stalled({ type: "accept" }, "throw", {
      onUnexpected: (error) => errors.push(error),
    });
    await saveTeam(t, [
      ...TEAM.filter((m) => m.address !== REVIEWER),
      { address: RITA, name: "Rita Reviewer", roles: ["reviewer"] },
    ]);
    // Same process: the reactor never gave a job id, so nothing proves the
    // job is gone.
    expect(code(await t.command(RITA, rejectBy(t)))).toBe("UNAVAILABLE");
    expect(held(errors)).toHaveLength(1);
    // The host restarts: its in-memory queue went with the old process.
    t.documents.loseInvoiceJobs();
    const restarted = setup(t.db, {
      processStartedAt: () => Date.parse(nowIso()),
    });
    ok(await restarted.command(RITA, rejectBy(t)));
    expect(
      (await lastOf(t, "DISMISS_FAILED_TRANSITION"))?.action.input,
    ).toMatchObject({ id: t.id, actor: RITA });
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "REJECTED",
      failed: null,
      rejection: { by: RITA },
    });
  });

  it("V1: the sweep flags a hold no job can end, and any member's next command clears it; a possibly-live job is left alone", async () => {
    const errors: unknown[] = [];
    const t = await stalled({ type: "accept" }, "apply-later", {
      onUnexpected: (error) => errors.push(error),
    });
    await t.api.sweep();
    expect(held(errors)).toHaveLength(1);
    const team = [
      ...TEAM,
      { address: RITA, name: "Rita Reviewer", roles: ["reviewer"] },
    ];
    // Any member's command repairs what is due: here the admin's.
    await saveTeam(t, team);
    expect(await lastOf(t, "DISMISS_FAILED_TRANSITION")).toBeUndefined();
    expect((await recordOf(t, t.id)).failed).not.toBeNull();

    t.documents.failHeldInvoiceJobs();
    await t.api.sweep();
    await saveTeam(t, team);
    expect(
      (await lastOf(t, "DISMISS_FAILED_TRANSITION"))?.action.input,
    ).toMatchObject({ id: t.id, actor: ADMIN });
    expect((await recordOf(t, t.id)).failed).toBeNull();
    expect(
      ok(await t.workspace(RITA)).review.find((s) => s.id === t.id)?.can,
    ).toEqual(["accept", "reject"]);
  });

  it("V1: a job the reactor marks FAILED is final: nothing is held", async () => {
    const t = await submitted();
    await withRita(t);
    t.documents.invoiceFault = "fail";
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    expect(
      (await lastOf(t, "COMPLETE_TRANSITION"))?.action.input,
    ).toMatchObject({ outcome: "FAILED", refused: true });
    expect((await recordOf(t, t.id)).failed).toBeNull();
    ok(await t.command(RITA, rejectBy(t)));
  });

  // M1 verification V2: every job of one decision carries one action id.
  const invoiceOps = (t: Team & { documentId: string }, type: string) =>
    t.documents
      .operationLog(t.documentId)
      .filter((entry) => entry.action.type === type);

  it("V2: a retry sends the same invoice action id, so a straggler cannot accept again after a payment issue", async () => {
    const t = await stalled();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    const begins = (await workspaceLog(t))
      .filter((entry) => entry.action.type === "BEGIN_TRANSITION")
      .map((entry) => entry.action.input as Record<string, unknown>)
      .filter((input) => input.action === "ACCEPT");
    expect(begins).toHaveLength(2);
    expect(begins[1]?.transitionId).not.toBe(begins[0]?.transitionId);
    expect(begins[1]?.invoiceActionId).toBe(begins[0]?.invoiceActionId);
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "ACCEPTED",
      failed: null,
    });
    const paymentId = ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire-1",
      }),
    ).submission!.payments[0].id;
    ok(
      await t.command(PAYER, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "Bounced",
      }),
    );
    // The first job runs only now: the reactor refuses its repeated id.
    await t.documents.releaseHeldInvoiceJobs();
    expect(t.documents.invoiceState(t.documentId)?.status).toBe("PAYMENTISSUE");
    expect(invoiceOps(t, "ACCEPT")).toHaveLength(1);
    ok(await t.command(PAYER, { type: "payAgain", submissionId: t.id }));
    expect((await recordOf(t, t.id)).status).toBe("ACCEPTED");
  });

  it("V2: a payment step's straggler cannot schedule again after Pay again", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    const schedule = {
      type: "schedulePayment",
      submissionId: t.id,
      processorRef: "wire-1",
    };
    t.documents.invoiceFault = "apply-later";
    expect(code(await t.command(PAYER, schedule))).toBe("UNAVAILABLE");
    advance(STALE);
    // The same payer retries once the first attempt is stale.
    const paymentId = ok(await t.command(PAYER, schedule)).submission!
      .payments[0].id;
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "PAYMENTSCHEDULED",
      failed: null,
    });
    ok(
      await t.command(PAYER, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "Wrong account",
      }),
    );
    ok(await t.command(PAYER, { type: "payAgain", submissionId: t.id }));
    await t.documents.releaseHeldInvoiceJobs();
    const invoice = t.documents.invoiceState(t.documentId)!;
    expect(invoice.status).toBe("ACCEPTED");
    expect(invoice.payments).toHaveLength(1);
    expect(invoiceOps(t, "SCHEDULE_PAYMENT")).toHaveLength(1);
    // Billing and the invoice agree, so the next schedule goes ahead.
    ok(await t.command(PAYER, { ...schedule, processorRef: "wire-2" }));
  });
});

// Final review 14, L1: after Pay again the invoice holds several payments;
// a stale client must not write onto, or confirm, an earlier one.
describe("14 L1: payment commands name the invoice's current payment", () => {
  async function paidAgain() {
    const t = await submitted();
    const first = await paymentSent(t, t.id);
    ok(
      await t.command(PAYER, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId: first,
        issue: "Bounced",
      }),
    );
    ok(await t.command(PAYER, { type: "payAgain", submissionId: t.id }));
    const payments = ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire-2",
      }),
    ).submission!.payments;
    expect(payments).toHaveLength(2);
    return { ...t, first, second: payments.at(-1)!.id };
  }

  it("refuses to record an earlier payment, and records the current one", async () => {
    const t = await paidAgain();
    const before = (await workspaceLog(t)).length;
    const stale = await t.command(PAYER, {
      type: "recordPayment",
      submissionId: t.id,
      paymentId: t.first,
      txRef: "tx-old",
    });
    expect(stale).toMatchObject({
      ok: false,
      error: { code: "INVALID_STATE" },
    });
    expect(!stale.ok && stale.error.message).toMatch(/current payment/);
    expect((await workspaceLog(t)).length).toBe(before);
    ok(
      await t.command(PAYER, {
        type: "recordPayment",
        submissionId: t.id,
        paymentId: t.second,
        txRef: "tx-2",
      }),
    );
    const payments = t.documents.invoiceState(t.documentId)!.payments;
    expect(payments.map((p) => p.txnRef)).toEqual(["tx-1", "tx-2"]);
  });

  it("refuses to confirm or report on an earlier payment", async () => {
    const t = await paidAgain();
    ok(
      await t.command(PAYER, {
        type: "recordPayment",
        submissionId: t.id,
        paymentId: t.second,
        txRef: "tx-2",
      }),
    );
    const before = (await workspaceLog(t)).length;
    for (const command of [
      {
        type: "confirmReceipt",
        submissionId: t.id,
        paymentId: t.first,
        amount: 5000,
      },
      {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId: t.first,
        issue: "Old",
      },
    ]) {
      expect(code(await t.command(ALICE, command))).toBe("INVALID_STATE");
    }
    expect(
      code(
        await t.command(PAYER, {
          type: "reportPaymentIssue",
          submissionId: t.id,
          paymentId: t.first,
          issue: "Old",
        }),
      ),
    ).toBe("INVALID_STATE");
    expect((await workspaceLog(t)).length).toBe(before);
    ok(
      await t.command(ALICE, {
        type: "confirmReceipt",
        submissionId: t.id,
        paymentId: t.second,
        amount: 5000,
      }),
    );
    const payments = t.documents.invoiceState(t.documentId)!.payments;
    expect(payments.map((p) => p.confirmed)).toEqual([false, true]);
  });
});
