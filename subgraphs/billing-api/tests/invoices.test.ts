/**
 * Submissions on `powerhouse/invoice` documents, decisions through the
 * workspace gate, payment problems (ADR 0004), what reviewers, payers and
 * former members keep reading (ADR 0006, 0017, 0008), second review
 * (ADR 0007), and decisions whose outcome arrives late. Observed through the
 * resolvers and the fake's host view and operation logs.
 */
import { describe, expect, it } from "vitest";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import { Invoice } from "@powerhousedao/invoice/document-models/invoice";
import { POLICY_MESSAGES } from "../api.js";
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
  lineItem,
  nowIso,
  setup,
} from "./harness.js";
import {
  FIONA,
  FIONA_MEMBER,
  RITA,
  RITA_MEMBER,
  STALE,
  type Team,
  actionTypes as types,
  lastOf,
  paymentSent,
  recordOf,
  records,
  saveTeam,
  separateApproverAndPayer,
  submitted,
  teamWith,
  teamWithout,
  workspaceLog,
  workspaceOf,
} from "./invoice-fixtures.js";

const withFiona = (t: Team) => saveTeam(t, [...TEAM, FIONA_MEMBER]);

describe("submit publishes an invoice document", () => {
  it("creates a protected, ownerless invoice under the ledger, built by the model's actions with ISSUE last", async () => {
    const t = await submitted();
    const ref = await workspaceOf(t);
    expect(t.documents.hostView(t.documentId)).toMatchObject({
      documentType: "powerhouse/invoice",
      parentId: ref.ledgerDriveId,
      protected: true,
      owner: null,
    });
    // READ for the owner and the reviewers (PAYER also reviews), granted by
    // billing-api's key; nothing else.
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
    // Invoices stay host-signed; only BOOTSTRAP and RETIRE carry K.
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
    expect(await recordOf(t, t.id)).toMatchObject({
      phase: "PUBLISHED",
      status: "ISSUED",
      documentId: t.documentId,
      contributor: ALICE,
    });
    // The id is content-addressed from (contributor, key).
    expect(t.id).toMatch(/^sub_[0-9a-f]{32}$/);
  });

  it("names the invoice document after its record, so repair can find orphans", async () => {
    const t = await submitted();
    expect(t.documents.documentName(t.documentId)).toBe(
      `Invoice INV-005 · ${t.id}`,
    );
  });

  it("returns documentId on the detail for the owner and the reviewer", async () => {
    const t = await submitted();
    for (const who of [ALICE, REVIEWER]) {
      expect(
        ok(await t.command(who, { type: "getSubmission", submissionId: t.id }))
          .submission?.documentId,
      ).toBe(t.documentId);
    }
  });

  it("claims nothing and creates no document for an invoice the model cannot issue", async () => {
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
    expect(ok(await t.workspace(ALICE)).mine).toEqual([]);
  });

  it("refuses evidence another contributor already shared, at evidence.N.ref, naming nobody", async () => {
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
    expect(JSON.stringify(out)).not.toContain(BOB);
    expect(JSON.stringify(out)).not.toContain("Bob");
  });
});

describe("a publish that fails or answers late", () => {
  it("leaves the claim hidden after a lost invoice job, and a retry with the same key resumes it on the same document", async () => {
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

  it("resumes in the same call when the answer is lost after the invoice was issued", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "throw-after-apply";
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    expect(out.submission?.status).toBe("ISSUED");
    expect(t.documents.documentsOfType("powerhouse/invoice")).toHaveLength(1);
  });

  it("abandons the claim when the model refuses an invoice action; a retry with the same key starts over on a new document", async () => {
    const t = await activeTeam();
    t.documents.invoiceFault = "refuse";
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "INVALID_STATE",
    );
    const [record] = await records(t);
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
    expect((await records(t)).filter((s) => s.documentId === first.id)).toEqual(
      [],
    );
  });

  it("abandons, never publishes, when a receipt before an applied ISSUE is refused; the same key starts over", async () => {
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
    const [record] = await records(t);
    expect(record.phase).toBe("ABANDONED");
    expect(types(await workspaceLog(t))).not.toContain("PUBLISH_SUBMISSION");
    expect(ok(await t.workspace(REVIEWER)).review).toEqual([]);

    const retried = ok(await t.command(ALICE, submitCommand("k1")));
    expect(retried.submission!.documentId).not.toBe(first.id);
    expect(retried.submission!.status).toBe("ISSUED");
  });

  it("compares the whole issued document on a resumed publish, receipts included", () => {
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

  it("resumes a late publish job with a retry of the same key", async () => {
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

  it("publishes once when a retry re-sent the job before the late one landed", async () => {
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

  it("keeps a half-built document with an unknown outcome waiting, then releases it, and the same key starts over", async () => {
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
    expect((await records(t))[0]).toMatchObject({ phase: "ABANDONED" });
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    expect(out.submission!.documentId).not.toBe(first.id);
  });

  it("answers UNAVAILABLE for a hidden claim on the same number, and releases it once stale for a new draft revision", async () => {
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
    expect((await records(t)).map((s) => [s.submissionKey, s.phase])).toEqual([
      ["k1", "ABANDONED"],
      ["k2", "PUBLISHED"],
    ]);
  });

  it("publishes the document another replica attached first, on the retry", async () => {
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
});

describe("decisions through the workspace gate", () => {
  it("runs accept as BEGIN naming the invoice action, the invoice's ACCEPT, and an APPLIED COMPLETE", async () => {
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
    const sent = t.documents
      .operationLog(t.documentId)
      .find((entry) => entry.action.type === "ACCEPT");
    expect(log.at(-2)?.action.input).toMatchObject({
      action: "ACCEPT",
      actor: REVIEWER,
      expectStatus: "ISSUED",
      invoiceActionId: sent?.action.id,
    });
    expect(log.at(-1)?.action.input).toMatchObject({ outcome: "APPLIED" });
  });

  it("schedules one payment from two concurrent schedules: the gate applies exactly one", async () => {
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
    expect(
      ok(await t.command(PAYER, { type: "getSubmission", submissionId: t.id }))
        .submission!.payments,
    ).toHaveLength(1);
  });

  it("refuses a payer removed by saveDirectory before BEGIN", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    t.documents.beforeWorkspaceDispatch = async (actions) => {
      if (actions[0]?.type !== "BEGIN_TRANSITION") return;
      t.documents.beforeWorkspaceDispatch = undefined;
      await saveTeam(t, teamWithout(PAYER));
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
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "ACCEPTED",
      pending: null,
    });
  });

  it("leaves no gate operation for a decision the invoice model refuses", async () => {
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

describe("a decision whose outcome is unknown stays in flight", () => {
  it("completes nothing after a lost answer until the job is stale, then settles it FAILED and the retry APPLIED", async () => {
    const t = await submitted();
    t.documents.invoiceFault = "throw";
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).toBe("UNAVAILABLE");
    // One read right after a lost answer is not proof that the job failed.
    expect(types(await workspaceLog(t)).at(-1)).toBe("BEGIN_TRANSITION");
    expect(await lastOf(t, "COMPLETE_TRANSITION")).toBeUndefined();
    expect(ok(await t.workspace(REVIEWER)).review.map((s) => s.id)).toEqual([
      t.id,
    ]);
    advance(STALE);

    t.documents.invoiceFault = "throw-after-apply";
    const accepted = ok(
      await t.command(REVIEWER, { type: "accept", submissionId: t.id }),
    );
    expect(accepted.submission?.status).toBe("ACCEPTED");
    const completes = (await workspaceLog(t))
      .filter((entry) => entry.action.type === "COMPLETE_TRANSITION")
      .map((entry) => (entry.action.input as { outcome: string }).outcome);
    expect(completes).toEqual(["FAILED", "APPLIED"]);
  });

  it("does not record a late apply as FAILED; retries answer UNAVAILABLE, then it settles APPLIED", async () => {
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
    expect(!retried.ok && retried.error.message).toMatch(
      /cannot be changed that way/,
    );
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

  // Regression for finding 07e H1.
  it("records an invoice that moved after a FAILED settle as the original decision, on the next decision", async () => {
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

  it("settles a lost COMPLETE as APPLIED on the next command on the record", async () => {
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
    expect(!reject.ok && reject.error.message).toMatch(
      /cannot be changed that way/,
    );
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
});

// A newer decision never drops a failed one: a stalled job that lands later
// is recorded as its own decision, with its own actor, or is shown refused by
// the invoice's operations.
describe("a late decision is always recorded as itself", () => {
  /** REVIEWER's decision whose job is held, then completed FAILED once stale. */
  async function stalled(
    command: Record<string, unknown> = { type: "accept" },
    fault: "apply-later" | "refuse-later" | "throw" = "apply-later",
    options: { onUnexpected?: (error: unknown) => void } = {},
  ) {
    const t = await submitted(ALICE, "draft-a:1", {}, options);
    await saveTeam(t, [...TEAM, RITA_MEMBER]);
    t.documents.invoiceFault = fault;
    expect(
      code(await t.command(REVIEWER, { ...command, submissionId: t.id })),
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
    return t;
  }

  const rejectBy = (t: { id: string }) => ({
    type: "reject",
    submissionId: t.id,
    reason: "No",
    final: false,
  });
  const held = (errors: unknown[]) =>
    errors.map(String).filter((e) => /HELD_DECISION/.test(e));
  const invoiceOps = (t: Team & { documentId: string }, type: string) =>
    t.documents
      .operationLog(t.documentId)
      .filter((entry) => entry.action.type === type);

  it("makes another reviewer's REJECT wait for a late ACCEPT, then records the ACCEPT with its own approver and pay-after", async () => {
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
    const waiting = await t.command(RITA, rejectBy(t));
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
    const late = await t.command(RITA, rejectBy(t));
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

  it("never records a late ACCEPT as another reviewer's acceptance", async () => {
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

  it("records a late REJECT with its reason, and the contributor can correct it", async () => {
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

  it("dismisses a failed decision whose job the invoice refused, and lets another decision go ahead", async () => {
    const t = await stalled({ type: "accept" }, "refuse-later");
    await t.documents.releaseHeldInvoiceJobs();
    expect(t.documents.invoiceState(t.documentId)?.status).toBe("ISSUED");
    ok(await t.command(RITA, rejectBy(t)));
    expect(
      (await lastOf(t, "DISMISS_FAILED_TRANSITION"))?.action.input,
    ).toMatchObject({ id: t.id, actor: RITA });
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "REJECTED",
      failed: null,
      rejection: { by: RITA },
    });
  });

  it("holds the record for its actor alone when the job never arrived, and that actor may take it again", async () => {
    const t = await stalled({ type: "accept" }, "throw");
    expect(code(await t.command(RITA, rejectBy(t)))).toBe("UNAVAILABLE");
    expect(await lastOf(t, "DISMISS_FAILED_TRANSITION")).toBeUndefined();
    expect(ok(await t.workspace(REVIEWER)).review[0]?.can).toEqual(["accept"]);
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    expect(await recordOf(t, t.id)).toMatchObject({
      status: "ACCEPTED",
      failed: null,
    });
  });

  it.each([
    ["the invoice model refused", "refuse", "INVALID_STATE"],
    ["the reactor marked its job FAILED", "fail", "UNAVAILABLE"],
  ] as const)(
    "keeps nothing when %s, so another reviewer may decide at once",
    async (_, fault, answer) => {
      const t = await submitted();
      await saveTeam(t, [...TEAM, RITA_MEMBER]);
      t.documents.invoiceFault = fault;
      expect(
        code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
      ).toBe(answer);
      expect(
        (await lastOf(t, "COMPLETE_TRANSITION"))?.action.input,
      ).toMatchObject({ outcome: "FAILED", refused: true });
      expect((await recordOf(t, t.id)).failed).toBeNull();
      ok(await t.command(RITA, rejectBy(t)));
    },
  );

  it("never syncs an acceptance nobody decided: it needs an operator", async () => {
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

  // A hold must not block the other members for good.
  it("keeps the hold while the job may still apply after the held actor loses the role, and clears it on another reviewer's command once the reactor shows the job failed", async () => {
    const errors: unknown[] = [];
    const t = await stalled({ type: "accept" }, "apply-later", {
      onUnexpected: (error) => errors.push(error),
    });
    const { transitionId } = (await recordOf(t, t.id)).failed!;
    await saveTeam(t, teamWith(REVIEWER, ["contributor"], RITA_MEMBER));
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: t.id })),
    ).not.toBe("OK");
    // The job is still queued: it may apply, so the hold stays, honestly.
    for (let i = 0; i < 2; i++) {
      const waiting = await t.command(RITA, rejectBy(t));
      expect(code(waiting)).toBe("UNAVAILABLE");
      expect(!waiting.ok && waiting.error.message).toMatch(
        /may still be applied.*ask whoever looks after your workspace/,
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

  it("clears the hold of an actor who left, whose job never arrived, on another reviewer's command after a host restart", async () => {
    const errors: unknown[] = [];
    const t = await stalled({ type: "accept" }, "throw", {
      onUnexpected: (error) => errors.push(error),
    });
    await saveTeam(t, teamWithout(REVIEWER, RITA_MEMBER));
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

  it("flags in the sweep a hold no job can end, and any member's next command clears it; a possibly-live job is left alone", async () => {
    const errors: unknown[] = [];
    const t = await stalled({ type: "accept" }, "apply-later", {
      onUnexpected: (error) => errors.push(error),
    });
    await t.api.sweep();
    expect(held(errors)).toHaveLength(1);
    const team = [...TEAM, RITA_MEMBER];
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

  // Every job of one decision carries one invoice action id.
  it("sends the same invoice action id on a retry, so a straggler cannot accept again after a payment issue", async () => {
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

  it("stops a payment step's straggler from scheduling again after Pay again", async () => {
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

describe("payment problems (ADR 0004)", () => {
  it("lets finance pay again after an issue; the history keeps the exact event", async () => {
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

  it("lets finance close a payment with a known reason; it moves to Closed with its reason and can be reopened", async () => {
    const t = await submitted();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: t.id }));
    expect(ok(await t.workspace(PAYER)).payments[0].closureReason).toBeNull();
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
        reason: "UNDERPAID",
      }),
    ).submission!;
    expect(closed).toMatchObject({
      status: "PAYMENTCLOSED",
      closureReason: "UNDERPAID",
    });
    expect(closed.history.at(-1)).toMatchObject({
      action: "PAYMENT_ISSUE",
      kind: "PAYMENT_CLOSED",
      detail: "UNDERPAID",
    });
    const payer = ok(await t.workspace(PAYER));
    expect(payer.payments).toEqual([]);
    expect(payer.closedPayments).toHaveLength(1);
    expect(payer.closedPayments?.[0]).toMatchObject({
      id: t.id,
      status: "PAYMENTCLOSED",
      closureReason: "UNDERPAID",
      problemActions: ["payAgain"],
    });
    expect(ok(await t.workspace(ALICE)).mine[0].closureReason).toBe(
      "UNDERPAID",
    );
    // Payers keep reading a closed payment.
    ok(await t.command(PAYER, { type: "getSubmission", submissionId: t.id }));
    // Paying again reopens it: no reason any more.
    ok(await t.command(PAYER, { type: "payAgain", submissionId: t.id }));
    const reopened = ok(await t.workspace(PAYER)).payments;
    expect(reopened.map((s) => s.id)).toEqual([t.id]);
    expect(reopened[0].closureReason).toBeNull();
  });

  it("lets the owner report a problem once the payment was sent, next to confirming", async () => {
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

  it("with the separation policy, keeps the approver from every payment step: schedule, close, record, report and pay again", async () => {
    const t = await submitted();
    await withFiona(t);
    await separateApproverAndPayer(t);
    /** Refused before the gate, in plain words, and nothing is written. */
    const refusedWritingNothing = async (command: Record<string, unknown>) => {
      const before = (await workspaceLog(t)).length;
      expect(await t.command(PAYER, command)).toEqual({
        ok: false,
        error: {
          code: "SELF_ACTION",
          message: POLICY_MESSAGES.separateApproverAndPayer,
        },
      });
      expect((await workspaceLog(t)).length).toBe(before);
    };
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
      await refusedWritingNothing(command);
    }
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
      await refusedWritingNothing(command);
    }
    ok(
      await t.command(FIONA, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "Bounced",
      }),
    );
    await refusedWritingNothing({ type: "payAgain", submissionId: t.id });
    ok(await t.command(FIONA, { type: "payAgain", submissionId: t.id }));
  });
});

// After Pay again the invoice holds several payments; a stale client must
// not write onto, or confirm, an earlier one.
describe("payment commands name the invoice's current payment", () => {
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
    for (const [who, command] of [
      [
        ALICE,
        {
          type: "confirmReceipt",
          submissionId: t.id,
          paymentId: t.first,
          amount: 5000,
        },
      ],
      [
        ALICE,
        {
          type: "reportPaymentIssue",
          submissionId: t.id,
          paymentId: t.first,
          issue: "Old",
        },
      ],
      [
        PAYER,
        {
          type: "reportPaymentIssue",
          submissionId: t.id,
          paymentId: t.first,
          issue: "Old",
        },
      ],
    ] as const) {
      expect(code(await t.command(who, command))).toBe("INVALID_STATE");
    }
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

describe("reviewers keep read on what they decided (ADR 0006)", () => {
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

    await saveTeam(t, teamWith(REVIEWER, ["contributor"]));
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

describe("payment operators keep read on what they paid (ADR 0017)", () => {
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

    await saveTeam(t, teamWith(PAYER, ["reviewer"], FIONA_MEMBER));
    expect(ok(await t.workspace(PAYER)).paid).toEqual([]);
    expect(
      code(
        await t.command(PAYER, { type: "getSubmission", submissionId: t.id }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("has paidAt null until a payment is recorded", async () => {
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

describe("second review (ADR 0007)", () => {
  it.each([false, true])(
    "marks a REJECTED history entry final: %s, and no other entry",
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

  it("refuses a correction under another invoice number, at invoice.invoiceNo", async () => {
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

// Security regressions for findings H1 (review 2026-12-15) and 07k H1.
describe("the versions of a correction chain are named only to their readers", () => {
  /** ALICE's invoice returned by REVIEWER, and its correction waiting for review. */
  async function correctionWaiting(reason = "Fix the due date") {
    const t = await submitted();
    await withFiona(t);
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: t.id,
        reason,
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
  type Chain = Awaited<ReturnType<typeof correctionWaiting>>;

  const detail = async (t: Chain, who: string, submissionId: string) =>
    ok(await t.command(who, { type: "getSubmission", submissionId }))
      .submission!;
  const notFound = async (t: Chain, who: string, submissionId: string) =>
    expect(
      code(await t.command(who, { type: "getSubmission", submissionId })),
    ).toBe("NOT_FOUND");

  it.each([
    ["the returning reviewer", REVIEWER],
    ["another reviewer", PAYER],
  ])(
    "gives a payments-only member no previous, changes, returned or replaces when %s accepts the correction, and nothing that names them",
    async (_, decider) => {
      const t = await correctionWaiting("secret reason");
      ok(
        await t.command(decider, {
          type: "accept",
          submissionId: t.correction,
        }),
      );
      await notFound(t, FIONA, t.id);
      const seen = await detail(t, FIONA, t.correction);
      expect(seen).toMatchObject({
        previous: null,
        changes: null,
        returned: null,
        replaces: null,
      });
      const row = ok(await t.workspace(FIONA)).payments.find(
        (s) => s.id === t.correction,
      )!;
      expect(row).toMatchObject({ returned: null, replaces: null });
      for (const leak of ["secret reason", t.id, t.documentId]) {
        expect(JSON.stringify(seen)).not.toContain(leak);
        expect(JSON.stringify(row)).not.toContain(leak);
      }
    },
  );

  it("names the correction to every reader of the chain while it waits", async () => {
    const t = await correctionWaiting();
    for (const who of [ALICE, REVIEWER, PAYER]) {
      expect((await detail(t, who, t.id)).replacedBy).toBe(t.correction);
    }
  });

  it("decided by the returning reviewer: they, the owner and the owner as a former member read both versions, link included", async () => {
    const t = await correctionWaiting("secret reason");
    ok(
      await t.command(REVIEWER, { type: "accept", submissionId: t.correction }),
    );
    // PAYER reviews and pays, and decided neither version.
    await notFound(t, PAYER, t.id);
    expect(await detail(t, PAYER, t.correction)).toMatchObject({
      previous: null,
      changes: null,
      returned: null,
      replaces: null,
    });

    expect((await detail(t, REVIEWER, t.id)).replacedBy).toBe(t.correction);
    const rita = await detail(t, REVIEWER, t.correction);
    expect(rita).toMatchObject({
      previous: { submissionId: t.id, documentId: t.documentId },
      returned: { reason: "secret reason", byYou: true },
      replaces: t.id,
    });
    expect(rita.changes?.fields.map((f) => f.field)).toContain("dateDue");

    const alice = await detail(t, ALICE, t.correction);
    expect(alice).toMatchObject({
      previous: { submissionId: t.id },
      returned: { reason: "secret reason", byYou: false },
      replaces: t.id,
    });
    expect(alice.changes).not.toBeNull();

    await saveTeam(t, teamWithout(ALICE, FIONA_MEMBER));
    t.host.revokeDriveRead(ALICE);
    expect(await detail(t, ALICE, t.correction)).toMatchObject({
      previous: { submissionId: t.id },
      returned: { reason: "secret reason" },
      replaces: t.id,
    });
  });

  it("decided by another reviewer: the returning reviewer keeps the old version without the link; the owner keeps the link; the decider does not see the old version", async () => {
    const t = await correctionWaiting();
    ok(await t.command(PAYER, { type: "accept", submissionId: t.correction }));
    // REVIEWER may no longer open the correction ...
    await notFound(t, REVIEWER, t.correction);
    // ... so the version they decided does not point to it, in the detail
    // or in Decided by you.
    const returned = await detail(t, REVIEWER, t.id);
    expect(returned.replacedBy).toBeNull();
    const row = ok(await t.workspace(REVIEWER)).decided!.find(
      (s) => s.id === t.id,
    )!;
    expect(row.replacedBy).toBeNull();
    for (const leak of [JSON.stringify(returned), JSON.stringify(row)]) {
      expect(leak).not.toContain(t.correction);
    }

    expect((await detail(t, ALICE, t.id)).replacedBy).toBe(t.correction);
    expect(
      ok(await t.workspace(ALICE)).mine.find((s) => s.id === t.id)!.replacedBy,
    ).toBe(t.correction);
    // PAYER decided the correction, not the first version: it stays hidden.
    await notFound(t, PAYER, t.id);

    // An owner who left the organization keeps the link too.
    await saveTeam(t, teamWithout(ALICE, FIONA_MEMBER));
    t.host.revokeDriveRead(ALICE);
    expect((await detail(t, ALICE, t.id)).replacedBy).toBe(t.correction);
  });
});

// Security: what a former member keeps reading.
describe("former members keep a narrow view (ADR 0008)", () => {
  async function removedAlice() {
    const t = await submitted();
    const paymentId = await paymentSent(t, t.id);
    await saveTeam(t, teamWithout(ALICE));
    t.host.revokeDriveRead(ALICE);
    t.host.revokeDriveRead(BOB);
    return { ...t, paymentId };
  }

  it("serves only their own submissions after the drive READ is gone, and lets them confirm receipt", async () => {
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

  it("lets them report a problem on a sent payment", async () => {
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

  it("gives everyone else without READ the same FORBIDDEN, and admits a former member by the exact drive id only", async () => {
    const t = await removedAlice();
    for (const who of [BOB, STRANGER]) {
      expect(code(await t.workspace(who))).toBe("FORBIDDEN");
      expect(
        code(
          await t.command(who, { type: "getSubmission", submissionId: t.id }),
        ),
      ).toBe("FORBIDDEN");
    }
    expect(code(await t.workspace(ALICE, DRIVE_SLUG))).toBe("FORBIDDEN");
    expect(
      code(await t.command(ALICE, { type: "accept", submissionId: t.id })),
    ).toBe("FORBIDDEN");
  });

  it("lets an owner who lost the contributor role but keeps READ confirm", async () => {
    const t = await submitted();
    const paymentId = await paymentSent(t, t.id);
    await saveTeam(t, teamWith(ALICE, ["reviewer"]));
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

  // Regression for finding L4 (review 2026-12-15).
  it("answers a permission-service outage with UNAVAILABLE, never the former-member view", async () => {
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
});
