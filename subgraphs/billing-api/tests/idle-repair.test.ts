/**
 * Ticket 30 (ADR 0018): the background sweep repairs interrupted steps in an
 * organization where nobody acts. It only finishes or rolls back steps that
 * were already started, through the same repair a member's command runs,
 * and reports per workspace what was due and what it repaired.
 */
import { describe, expect, it } from "vitest";
import type { WorkspaceAction } from "../documents.js";
import type { BillingRequest } from "../api.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  OPERATOR,
  PAYER,
  REVIEWER,
  advance,
  code,
  ok,
  setup,
  submitCommand,
  wallet,
} from "./harness.js";
import { testBillingSigner } from "./billing-signer.js";

const RITA2 = wallet(7);
const ROLES_APART = [
  { address: ADMIN, name: "Ada Admin", roles: ["admin"] },
  { address: ALICE, name: "Alice", roles: ["contributor"] },
  { address: BOB, name: "Bob", roles: ["contributor"] },
  { address: REVIEWER, name: "Rita", roles: ["reviewer", "contributor"] },
  { address: RITA2, name: "Rex", roles: ["reviewer"] },
  { address: PAYER, name: "Paul", roles: ["payments"] },
];
const STALE = 11 * 60_000;

/** Repair actions: each finishes or rolls back a step already started. */
const REPAIR_ACTIONS = new Set([
  "COMPLETE_TRANSITION",
  "PUBLISH_SUBMISSION",
  "ABANDON_SUBMISSION",
  "SETTLE_LATE_TRANSITION",
  "DISMISS_FAILED_TRANSITION",
  "SYNC_STATUS",
]);

async function team(options: Parameters<typeof setup>[1] = {}) {
  const t = setup(undefined, options);
  ok(
    await t.command(OPERATOR, {
      type: "bootstrap",
      name: "Acme",
      admin: { name: "Ada Admin", address: ADMIN },
    }),
  );
  ok(
    await t.command(ADMIN, {
      type: "saveDirectory",
      directory: {
        name: "Acme",
        members: ROLES_APART,
        active: true,
        revision: 1,
      },
    }),
  );
  const [ref] = await t.documents.liveWorkspaces(DRIVE);
  const k = (await testBillingSigner()).did.toLowerCase();
  const readers = (documentId: string) =>
    (t.documents.hostView(documentId)?.grants ?? [])
      .filter((g) => g.grantedBy === k)
      .map((g) => g.address)
      .sort();
  const record = (id: string) =>
    t.documents
      .workspaceState(ref.workspaceId)!
      .submissions.find((s) => s.id === id)!;
  const submit = async (who: string, key: string) => {
    const out = ok(
      await t.command(who, submitCommand(key, { invoiceNo: key })),
    );
    return {
      id: out.submission!.id,
      documentId: out.submission!.documentId!,
    };
  };
  /** Makes the next workspace dispatch of `type` fail before it is applied. */
  const lose = (type: string) => {
    t.documents.beforeWorkspaceDispatch = (actions) => {
      if (!actions.some((a: WorkspaceAction) => a.type === type)) {
        return Promise.resolve();
      }
      t.documents.beforeWorkspaceDispatch = undefined;
      return Promise.reject(new Error(`Injected: ${type} was lost.`));
    };
  };
  const workspaceOps = () => t.documents.operationLog(ref.workspaceId);
  /** The idle sweep, with a request whose clients can write documents. */
  const idleSweep = (repair: BillingRequest = {}) => t.api.sweep({ repair });
  return {
    ...t,
    ref,
    readers,
    record,
    submit,
    lose,
    workspaceOps,
    idleSweep,
  };
}

const sorted = (...addresses: string[]) => [...addresses].sort();

describe("30: background repair of an idle organization (ADR 0018)", () => {
  it("completes an interrupted decision nobody touches, reports it, and a second run does nothing", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    const invoiceOps = t.documents.operationLog(documentId).length;
    t.lose("COMPLETE_TRANSITION");
    expect(
      code(await t.command(RITA2, { type: "accept", submissionId: id })),
    ).toBe("UNAVAILABLE");
    expect(t.record(id).pending).not.toBeNull();
    const afterAccept = t.documents.operationLog(documentId).length;
    expect(afterAccept).toBeGreaterThan(invoiceOps);

    // Before it is stale the job may still be running: nothing is due.
    const early = await t.idleSweep();
    expect(early).toMatchObject({ due: 0, repaired: 0, repairs: [] });
    expect(t.record(id).pending).not.toBeNull();

    advance(STALE);
    const before = t.workspaceOps().length;
    const report = await t.idleSweep();
    expect(t.record(id)).toMatchObject({ status: "ACCEPTED", pending: null });
    // The decision keeps its own actor; the payer can now pay it.
    expect(t.record(id).events.at(-1)).toMatchObject({
      action: "ACCEPTED",
      actor: RITA2,
    });
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2, PAYER));
    expect(ok(await t.workspace(PAYER)).payments.map((s) => s.id)).toEqual([
      id,
    ]);
    expect(report).toMatchObject({ due: 1, repaired: 1, errors: 0 });
    expect(report.repairs).toEqual([
      {
        appDriveId: DRIVE,
        workspaceId: t.ref.workspaceId,
        due: 1,
        repaired: 1,
      },
    ]);
    // Only the repair was written: no new decision, nothing on the invoice.
    const written = t.workspaceOps().slice(before);
    expect(written.map((o) => o.action.type)).toEqual(["COMPLETE_TRANSITION"]);
    expect(t.documents.operationLog(documentId)).toHaveLength(afterAccept);

    const again = t.workspaceOps().length;
    const second = await t.idleSweep();
    expect(second).toMatchObject({ due: 0, repaired: 0, repairs: [] });
    expect(t.workspaceOps()).toHaveLength(again);
  });

  it("rolls back a decision whose job never arrived, once stale, and the reviewer can decide again", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    t.documents.invoiceFault = "throw";
    expect(
      code(await t.command(RITA2, { type: "accept", submissionId: id })),
    ).toBe("UNAVAILABLE");
    advance(STALE);
    const report = await t.idleSweep();
    expect(report).toMatchObject({ due: 1, repaired: 1 });
    expect(t.record(id)).toMatchObject({ status: "ISSUED", pending: null });
    expect(t.documents.invoiceState(documentId)?.status).toBe("ISSUED");
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));
    ok(await t.command(RITA2, { type: "accept", submissionId: id }));
  });

  it("finishes or releases stale publishing claims: a lost PUBLISH is published, a claim with no document abandoned", async () => {
    const t = await team();
    t.documents.invoiceFault = "throw-after-apply";
    t.lose("PUBLISH_SUBMISSION");
    expect(
      code(await t.command(ALICE, submitCommand("k1", { invoiceNo: "INV-1" }))),
    ).toBe("UNAVAILABLE");
    t.lose("ATTACH_INVOICE");
    expect(
      code(await t.command(BOB, submitCommand("k2", { invoiceNo: "INV-2" }))),
    ).toBe("UNAVAILABLE");
    const [issued, bare] = t.documents.workspaceState(
      t.ref.workspaceId,
    )!.submissions;
    expect([issued.phase, bare.phase]).toEqual(["PUBLISHING", "PUBLISHING"]);
    expect(bare.documentId).toBeNull();

    advance(STALE);
    const before = t.workspaceOps().length;
    const report = await t.idleSweep();
    expect(t.record(issued.id)).toMatchObject({
      phase: "PUBLISHED",
      status: "ISSUED",
    });
    expect(t.readers(issued.documentId!)).toEqual(
      sorted(ALICE, REVIEWER, RITA2),
    );
    expect(t.record(bare.id).phase).toBe("ABANDONED");
    expect(report).toMatchObject({ due: 2, repaired: 2 });
    expect(
      t
        .workspaceOps()
        .slice(before)
        .map((o) => o.action.type)
        .sort(),
    ).toEqual(["ABANDON_SUBMISSION", "PUBLISH_SUBMISSION"]);
    // The released number is free again.
    ok(await t.command(BOB, submitCommand("k3", { invoiceNo: "INV-2" })));
  });

  it("records a job that applied after FAILED as the original decision, in the same pass that finds it", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    t.documents.invoiceFault = "apply-later";
    expect(
      code(await t.command(RITA2, { type: "accept", submissionId: id })),
    ).toBe("UNAVAILABLE");
    advance(STALE);
    // The rollback, then the late job lands.
    await t.idleSweep();
    expect(t.record(id)).toMatchObject({ status: "ISSUED", pending: null });
    await t.documents.releaseHeldInvoiceJobs();
    expect(t.documents.invoiceState(documentId)?.status).toBe("ACCEPTED");

    const report = await t.idleSweep();
    expect(report).toMatchObject({ due: 1, repaired: 1 });
    expect(t.record(id)).toMatchObject({ status: "ACCEPTED", failed: null });
    expect(t.record(id).events.at(-1)).toMatchObject({
      action: "ACCEPTED",
      actor: RITA2,
    });
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2, PAYER));
  });

  it("never dispatches a decision: only repair actions on the workspace, and nothing on any invoice", async () => {
    const t = await team();
    const lost = await t.submit(ALICE, "INV-1");
    const never = await t.submit(BOB, "INV-2");
    t.lose("COMPLETE_TRANSITION");
    await t.command(RITA2, { type: "accept", submissionId: lost.id });
    t.documents.invoiceFault = "throw";
    await t.command(RITA2, { type: "accept", submissionId: never.id });
    t.documents.invoiceFault = "throw";
    await t.command(ALICE, submitCommand("k3", { invoiceNo: "INV-3" }));
    advance(STALE);
    const invoices = t.documents.documentsOfType("powerhouse/invoice");
    const invoiceOps = invoices.map(
      (d) => t.documents.operationLog(d.id).length,
    );
    const before = t.workspaceOps().length;
    const report = await t.idleSweep();
    expect(report.repaired).toBe(3);
    const written = t.workspaceOps().slice(before);
    expect(written.length).toBeGreaterThan(0);
    for (const op of written) {
      expect(REPAIR_ACTIONS.has(op.action.type), op.action.type).toBe(true);
    }
    expect(invoices.map((d) => t.documents.operationLog(d.id).length)).toEqual(
      invoiceOps,
    );
  });

  it("without a write client it writes nothing and still lists what is due per workspace", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "INV-1");
    t.lose("COMPLETE_TRANSITION");
    await t.command(RITA2, { type: "accept", submissionId: id });
    advance(STALE);
    const before = t.workspaceOps().length;
    const report = await t.api.sweep();
    expect(t.workspaceOps()).toHaveLength(before);
    expect(report).toMatchObject({ due: 1, repaired: 0 });
    expect(report.repairs).toEqual([
      {
        appDriveId: DRIVE,
        workspaceId: t.ref.workspaceId,
        due: 1,
        repaired: 0,
      },
    ]);
  });

  it("two replicas sweeping at once complete the decision once; a third run does nothing", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "INV-1");
    t.lose("COMPLETE_TRANSITION");
    await t.command(RITA2, { type: "accept", submissionId: id });
    advance(STALE);
    const replica = setup(t.db);
    const reports = await Promise.all([
      t.idleSweep(),
      replica.api.sweep({ repair: {} }),
    ]);
    expect(reports.map((r) => r.errors)).toEqual([0, 0]);
    const applied = t
      .workspaceOps()
      .filter(
        (o) =>
          o.action.type === "COMPLETE_TRANSITION" &&
          o.outcome.kind === "applied",
      );
    expect(applied).toHaveLength(1);
    expect(t.record(id)).toMatchObject({ status: "ACCEPTED", pending: null });
    const before = t.workspaceOps().length;
    expect(await setup(t.db).api.sweep({ repair: {} })).toMatchObject({
      due: 0,
      repaired: 0,
    });
    expect(t.workspaceOps()).toHaveLength(before);
  });

  it("a repair write that fails gives back the READ it took first, and is retried by a later sweep", async () => {
    const t = await team({ repairBackoffMs: 0 });
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    t.lose("COMPLETE_TRANSITION");
    await t.command(RITA2, { type: "accept", submissionId: id });
    advance(STALE);
    t.lose("COMPLETE_TRANSITION");
    const failed = await t.idleSweep();
    expect(failed).toMatchObject({ due: 1, repaired: 0 });
    expect(t.record(id).pending).not.toBeNull();
    // What the record still admits while ISSUED: the payer gained nothing.
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));
    const retried = await t.idleSweep();
    expect(retried).toMatchObject({ due: 1, repaired: 1 });
    expect(t.record(id)).toMatchObject({ status: "ACCEPTED", pending: null });
  });

  it("holds the drive while it repairs: a directory save meanwhile answers 'try again' (ticket 23 locks)", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "INV-1");
    t.lose("COMPLETE_TRANSITION");
    await t.command(RITA2, { type: "accept", submissionId: id });
    advance(STALE);
    let saved: Awaited<ReturnType<typeof t.command>> | undefined;
    t.documents.beforeWorkspaceDispatch = async (actions) => {
      if (!actions.some((a) => a.type === "COMPLETE_TRANSITION")) return;
      t.documents.beforeWorkspaceDispatch = undefined;
      const revision = ok(await t.workspace(ADMIN)).directory!.revision;
      saved = await t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          members: ROLES_APART.filter((m) => m.address !== PAYER),
          active: true,
          revision,
        },
      });
    };
    await t.idleSweep();
    expect(saved && code(saved)).toBe("UNAVAILABLE");
    expect(t.record(id)).toMatchObject({ status: "ACCEPTED", pending: null });
  });
});
