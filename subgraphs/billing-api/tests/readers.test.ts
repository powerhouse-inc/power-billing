/**
 * Ticket 07e: host READ grants on each published invoice for exactly the
 * people allowed to see it (design 07 D4 as amended, ADR 0006-0008), and the
 * repair of records nobody touches (07d comment items 1-5). Observed through
 * the resolvers and the fake's host view after each step.
 */
import { describe, expect, it } from "vitest";
import type { WorkspaceAction } from "../documents.js";
import { planReaders, readersOf } from "../readers.js";
import { testBillingSigner } from "./billing-signer.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  OPERATOR,
  PAYER,
  REVIEWER,
  STRANGER,
  advance,
  code,
  ok,
  setup,
  submitCommand,
  wallet,
} from "./harness.js";

/** A second reviewer, so the team has reviewers that never contribute. */
const RITA2 = wallet(7);
const OLD_KEY = "did:key:zOldBillingKey";

/** Every role held apart, except REVIEWER who also contributes. */
const ROLES_APART = [
  { address: ADMIN, name: "Ada Admin", roles: ["admin"] },
  { address: ALICE, name: "Alice", roles: ["contributor"] },
  { address: BOB, name: "Bob", roles: ["contributor"] },
  { address: REVIEWER, name: "Rita", roles: ["reviewer", "contributor"] },
  { address: RITA2, name: "Rex", roles: ["reviewer"] },
  { address: PAYER, name: "Paul", roles: ["payments"] },
];

const STALE = 11 * 60_000;
/** Past the sweep's recheck interval (default 1 h). */
const RECHECK = 61 * 60_000;

type Members = typeof ROLES_APART;

async function team(options: Parameters<typeof setup>[1] = {}) {
  const t = setup(undefined, options);
  t.host.readers.get(DRIVE)!.add(RITA2);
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
  /** Addresses holding billing-api's READ row on a document. */
  const readers = (documentId: string) =>
    (t.documents.hostView(documentId)?.grants ?? [])
      .filter((g) => g.grantedBy === k)
      .map((g) => {
        expect(g.permission).toBe("READ");
        return g.address;
      })
      .sort();
  const record = (id: string) =>
    t.documents
      .workspaceState(ref.workspaceId)!
      .submissions.find((s) => s.id === id)!;
  const submit = async (who: string, key: string, extra = {}, number = key) => {
    const out = ok(
      await t.command(who, submitCommand(key, { invoiceNo: number }, extra)),
    );
    return {
      id: out.submission!.id,
      documentId: out.submission!.documentId!,
    };
  };
  const saveTeam = async (members: Members) => {
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: { name: "Acme", members, active: true, revision },
      }),
    );
  };
  /** Any other mutation: Bob submits a fresh invoice. */
  let unrelated = 0;
  const anotherCommand = () => submit(BOB, `bob-${++unrelated}`);
  return {
    ...t,
    ref,
    k,
    readers,
    record,
    submit,
    saveTeam,
    anotherCommand,
  };
}

const sorted = (...addresses: string[]) => [...addresses].sort();

async function accept(t: Awaited<ReturnType<typeof team>>, id: string) {
  return t.command(RITA2, { type: "accept", submissionId: id });
}

describe("07e: readers follow status, roles and membership", () => {
  it("after submit, the owner and the reviewers read it; the payer, Bob and the admin do not", async () => {
    const t = await team();
    const { documentId } = await t.submit(ALICE, "INV-1");
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));
    for (const who of [PAYER, BOB, ADMIN, STRANGER]) {
      expect(t.documents.canHostRead(documentId, who), who).toBe(false);
    }
    expect(t.documents.canHostRead(documentId, ALICE)).toBe(true);
    // The ledger drive and the workspace never get a grant (07c candidate check).
    expect(t.documents.hostView(t.ref.workspaceId)?.grants).toEqual([]);
    expect(t.documents.hostView(t.ref.ledgerDriveId)?.grants).toEqual([]);
    expect(await t.documents.liveWorkspaces(DRIVE)).toEqual([t.ref]);
  });

  it("after accept, reviewers lose READ but the one who decided (ADR 0006), and the payer gains it", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    ok(await accept(t, id));
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2, PAYER));

    const paymentId = ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: id,
        processorRef: "wire",
      }),
    ).submission!.payments[0].id;
    ok(
      await t.command(PAYER, {
        type: "recordPayment",
        submissionId: id,
        paymentId,
        txRef: "tx",
      }),
    );
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2, PAYER));
    ok(
      await t.command(ALICE, {
        type: "confirmReceipt",
        submissionId: id,
        paymentId,
        amount: 5000,
      }),
    );
    // Out of the payment queue: the payer's READ goes.
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2));
  });

  it("payers keep READ on a closed payment (ADR 0004)", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    ok(await accept(t, id));
    ok(
      await t.command(PAYER, {
        type: "closePayment",
        submissionId: id,
        reason: "CANCELLED",
      }),
    );
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2, PAYER));
  });

  it("a reviewer who also contributes reads their own invoice only as its owner, and cannot decide it", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(REVIEWER, "INV-R");
    expect(t.readers(documentId)).toEqual(sorted(REVIEWER, RITA2));
    expect(
      code(await t.command(REVIEWER, { type: "accept", submissionId: id })),
    ).toBe("SELF_ACTION");
    ok(
      await t.command(RITA2, {
        type: "reject",
        submissionId: id,
        reason: "Wrong rate",
        final: true,
      }),
    );
    expect(t.readers(documentId)).toEqual(sorted(REVIEWER, RITA2));
    // Without the reviewer role, still the owner.
    await t.saveTeam(
      ROLES_APART.map((m) =>
        m.address === REVIEWER ? { ...m, roles: ["contributor"] } : m,
      ),
    );
    expect(t.readers(documentId)).toEqual(sorted(REVIEWER, RITA2));
  });

  it("an administrator with no other role reads nothing, at any status", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    expect(t.documents.canHostRead(documentId, ADMIN)).toBe(false);
    ok(await accept(t, id));
    expect(t.documents.canHostRead(documentId, ADMIN)).toBe(false);
  });

  it("a dropped role or a removed member is revoked by the next saveDirectory; a removed owner keeps READ (ADR 0008)", async () => {
    const t = await team();
    const issued = await t.submit(ALICE, "INV-1");
    const accepted = await t.submit(ALICE, "INV-2");
    ok(await accept(t, accepted.id));
    expect(t.readers(issued.documentId)).toEqual(
      sorted(ALICE, REVIEWER, RITA2),
    );
    expect(t.readers(accepted.documentId)).toEqual(sorted(ALICE, RITA2, PAYER));

    await t.saveTeam(
      ROLES_APART.filter((m) => m.address !== ALICE && m.address !== PAYER).map(
        (m) => (m.address === RITA2 ? { ...m, roles: ["payments"] } : m),
      ),
    );
    // RITA2 is now a payer: no reviewer path (ADR 0006 ends with the role), but the payment queue.
    expect(t.readers(issued.documentId)).toEqual(sorted(ALICE, REVIEWER));
    expect(t.readers(accepted.documentId)).toEqual(sorted(ALICE, RITA2));
    expect(t.documents.canHostRead(accepted.documentId, PAYER)).toBe(false);
  });

  it("a row from another granter is left alone, and a member holding one is not taken over", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    const foreign = [
      { address: STRANGER, permission: "READ" as const, grantedBy: ADMIN },
      { address: PAYER, permission: "WRITE" as const, grantedBy: OPERATOR },
    ];
    const ours = t.documents
      .hostView(documentId)!
      .grants.filter((g) => g.grantedBy === t.k);
    t.documents.setHostRow(documentId, { grants: [...ours, ...foreign] });

    ok(await accept(t, id));
    const grants = t.documents.hostView(documentId)!.grants;
    expect(grants).toEqual(expect.arrayContaining(foreign));
    expect(grants.filter((g) => g.address === PAYER)).toEqual([foreign[1]]);
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2));

    await t.saveTeam(ROLES_APART.filter((m) => m.address !== PAYER));
    expect(t.documents.hostView(documentId)!.grants).toEqual(
      expect.arrayContaining(foreign),
    );
  });

  it("the previous version of a correction is readable exactly as getSubmission shows it", async () => {
    const t = await team();
    const first = await t.submit(ALICE, "INV-1");
    ok(
      await t.command(RITA2, {
        type: "reject",
        submissionId: first.id,
        reason: "Fix the rate",
        final: false,
      }),
    );
    expect(t.readers(first.documentId)).toEqual(sorted(ALICE, RITA2));
    const second = await t.submit(
      ALICE,
      "INV-1b",
      { replaces: first.id },
      "INV-1",
    );
    // ADR 0007: while the correction waits, every reviewer reads every version.
    expect(t.readers(first.documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));

    const check = async () => {
      for (const who of [ALICE, REVIEWER, RITA2, PAYER, BOB, ADMIN]) {
        const open = (submissionId: string) =>
          t.command(who, { type: "getSubmission", submissionId });
        const [firstOut, secondOut] = [
          await open(first.id),
          await open(second.id),
        ];
        // The host serves each version to exactly those billing-api shows it to,
        expect(t.documents.canHostRead(first.documentId, who), who).toBe(
          firstOut.ok,
        );
        expect(t.documents.canHostRead(second.documentId, who), who).toBe(
          secondOut.ok,
        );
        // and the correction links the previous one exactly for its readers.
        if (secondOut.ok) {
          expect(!!secondOut.data.submission?.previous, who).toBe(firstOut.ok);
        }
      }
    };
    await check();
    ok(await t.command(REVIEWER, { type: "accept", submissionId: second.id }));
    // REVIEWER decided the correction only: not the first version any more.
    expect(t.readers(first.documentId)).toEqual(sorted(ALICE, RITA2));
    expect(t.readers(second.documentId)).toEqual(
      sorted(ALICE, REVIEWER, PAYER),
    );
    await check();
  });

  it("readersOf is canView for the owner and every member", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "INV-1");
    const state = t.documents.workspaceState(t.ref.workspaceId)!;
    const record = state.submissions.find((s) => s.id === id)!;
    expect(readersOf(state, record)).toEqual(sorted(ALICE, REVIEWER, RITA2));
    expect(readersOf(state, { ...record, phase: "ABANDONED" })).toEqual([]);
    // 07f (07e review L5): the D4 PUBLISHING row, for the evidence check only.
    expect(readersOf(state, { ...record, phase: "PUBLISHING" })).toEqual([
      ALICE,
    ]);
    expect(
      readersOf(state, { ...record, phase: "PUBLISHING", evidence: [] }),
    ).toEqual([]);
    expect(
      readersOf(
        {
          ...state,
          organization: { ...state.organization!, retired: true },
        },
        record,
      ),
    ).toEqual([]);
  });

  it("planReaders grants only missing users, revokes only managed rows, and moves rows of an earlier key", () => {
    const granter = { marker: "did:key:K", managed: [OLD_KEY] };
    expect(
      planReaders(
        [
          { userAddress: ALICE, permission: "READ", grantedBy: "did:key:k" },
          { userAddress: BOB, permission: "READ", grantedBy: OLD_KEY },
          { userAddress: PAYER, permission: "READ", grantedBy: OLD_KEY },
          { userAddress: STRANGER, permission: "ADMIN", grantedBy: ADMIN },
          { userAddress: REVIEWER, permission: "READ", grantedBy: ADMIN },
        ],
        [ALICE, BOB, REVIEWER, RITA2.toUpperCase()],
        granter,
      ),
    ).toEqual({
      granted: sorted(BOB, RITA2),
      revoked: [PAYER],
      foreign: sorted(STRANGER, REVIEWER),
      legacy: sorted(BOB, PAYER),
    });
  });

  it("rows an earlier billing key granted are moved to K by the sweep, which counts them until none are left (L4)", async () => {
    const t = await team({ managedGranters: () => Promise.resolve([OLD_KEY]) });
    const { documentId } = await t.submit(ALICE, "INV-1");
    t.documents.setHostRow(documentId, {
      grants: [
        {
          address: ALICE,
          permission: "READ",
          grantedBy: OLD_KEY.toLowerCase(),
        },
        { address: BOB, permission: "READ", grantedBy: OLD_KEY.toLowerCase() },
      ],
    });
    // A cached document can still have legacy rows after a zero-count pass.
    expect(await t.api.sweep()).toMatchObject({ legacy: 0, documents: 0 });
    expect(t.documents.hostView(documentId)!.grants[0].grantedBy).toBe(
      OLD_KEY.toLowerCase(),
    );
    advance(RECHECK);
    expect(await t.api.sweep()).toMatchObject({ legacy: 2, errors: 0 });
    expect(t.documents.hostView(documentId)!.grants).toEqual(
      sorted(ALICE, REVIEWER, RITA2).map((address) => ({
        address,
        permission: "READ",
        grantedBy: t.k,
      })),
    );
    advance(RECHECK);
    expect(await t.api.sweep()).toMatchObject({ legacy: 0, documents: 1 });
  });
});

describe("07e: the setup sweep", () => {
  it("restores every live record's readers, strips billing rows from orphans, and is idempotent", async () => {
    const t = await team();
    const live = await t.submit(ALICE, "INV-1");
    // A document no record references, e.g. the loser of an ATTACH race.
    const orphan = await t.documents.createInvoice(
      t.ref.ledgerDriveId,
      "Invoice X · sub_orphan",
      {},
    );
    const planted = (address: string) => ({
      address,
      permission: "READ" as const,
      grantedBy: t.k,
    });
    const foreign = {
      address: STRANGER,
      permission: "READ" as const,
      grantedBy: ADMIN,
    };
    t.documents.setHostRow(live.documentId, {
      grants: [planted(BOB), planted(ALICE), foreign],
    });
    t.documents.setHostRow(orphan, { grants: [planted(ALICE), foreign] });

    // Within the recheck interval the sweep trusts what this process wrote (M4).
    const reads = t.documents.permissionReads.length;
    await t.api.sweep();
    expect(t.readers(live.documentId)).toEqual(sorted(ALICE, BOB));
    expect(
      t.documents.permissionReads
        .slice(reads)
        .filter((id) => id === live.documentId),
    ).toEqual([]);

    advance(RECHECK);
    const report = await t.api.sweep();
    expect(report).toMatchObject({ workspaces: 1, errors: 0 });
    expect(t.readers(live.documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));
    expect(t.readers(orphan)).toEqual([]);
    expect(t.documents.hostView(orphan)!.grants).toEqual([foreign]);
    expect(t.documents.hostView(t.ref.workspaceId)!.grants).toEqual([]);

    const writes = t.documents.permissionWrites.length;
    expect(await t.api.sweep()).toMatchObject({ granted: 0, revoked: 0 });
    advance(RECHECK);
    expect(await t.api.sweep()).toMatchObject({ granted: 0, revoked: 0 });
    expect(t.documents.permissionWrites).toHaveLength(writes);
  });

  it("an orphan that a record references by the time its rows are read keeps its readers (M2)", async () => {
    const t = await team();
    const live = await t.submit(ALICE, "INV-1");
    const late = await t.documents.createInvoice(
      t.ref.ledgerDriveId,
      "Invoice Y · sub_late",
      {},
    );
    const row = { address: ALICE, permission: "READ" as const, grantedBy: t.k };
    t.documents.setHostRow(late, { grants: [row] });
    // Its record is attached (and granted) right after the sweep read the
    // workspace and the document's rows: the strip must not revoke it.
    t.documents.afterPermissionRead = (documentId) => {
      if (documentId !== late) return;
      t.documents.afterPermissionRead = undefined;
      t.documents.tamperState(t.ref.workspaceId, (state) => {
        state.submissions.find((s) => s.id === live.id)!.documentId = late;
      });
    };
    expect(await t.api.sweep()).toMatchObject({ revoked: 0, errors: 0 });
    expect(t.documents.hostView(late)!.grants).toEqual([row]);
  });

  it("stops at its budget and continues where it stopped (M4)", async () => {
    const t = await team({ sweepBudget: 1 });
    const first = await t.submit(ALICE, "INV-1");
    const second = await t.submit(ALICE, "INV-2");
    for (const { documentId } of [first, second]) {
      t.documents.setHostRow(documentId, { grants: [] });
    }
    advance(RECHECK);
    expect((await t.api.sweep()).deferred).toBeGreaterThan(0);
    expect(t.readers(first.documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));
    expect(t.readers(second.documentId)).toEqual([]);
    await t.api.sweep();
    expect(t.readers(second.documentId)).toEqual(
      sorted(ALICE, REVIEWER, RITA2),
    );
  });

  it("never writes a document, and a fresh replica's sweep agrees", async () => {
    const t = await team();
    await t.submit(ALICE, "INV-1");
    const before = t.documents.operationLog(t.ref.workspaceId).length;
    const replica = setup(t.db);
    advance(RECHECK);
    const reports = await Promise.all([t.api.sweep(), replica.api.sweep()]);
    expect(t.documents.operationLog(t.ref.workspaceId)).toHaveLength(before);
    expect(reports.map((r) => r.errors)).toEqual([0, 0]);
    // Both found the same rows, and a third replica finds nothing to change.
    expect(reports[0]).toMatchObject({ granted: 0, revoked: 0 });
    expect(reports[1]).toMatchObject({ granted: 0, revoked: 0 });
    expect(await setup(t.db).api.sweep()).toMatchObject({
      documents: reports[1].documents,
      granted: 0,
      revoked: 0,
    });
  });
});

describe("07e: repair of records nobody touches (07d comment items 1-4)", () => {
  /** Makes the next workspace dispatch of `type` fail before it is applied. */
  function lose(t: Awaited<ReturnType<typeof team>>, type: string) {
    t.documents.beforeWorkspaceDispatch = (actions) => {
      if (!actions.some((a: WorkspaceAction) => a.type === type)) {
        return Promise.resolve();
      }
      t.documents.beforeWorkspaceDispatch = undefined;
      return Promise.reject(new Error(`Injected: ${type} was lost.`));
    };
  }

  it("a lost COMPLETE is settled APPLIED by any later command once stale; the payer gains READ", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    lose(t, "COMPLETE_TRANSITION");
    expect(code(await accept(t, id))).toBe("UNAVAILABLE");
    expect(t.documents.invoiceState(documentId)?.status).toBe("ACCEPTED");
    expect(t.record(id).pending).not.toBeNull();
    // Nothing moved yet: the payer neither lists nor reads it, and the other
    // reviewer lost READ before BEGIN (M3), as the accept would take it.
    expect(ok(await t.workspace(PAYER)).payments).toEqual([]);
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2));

    // Before the threshold another command leaves it alone (the job may be running).
    await t.anotherCommand();
    expect(t.record(id).pending).not.toBeNull();

    advance(STALE);
    await t.anotherCommand();
    expect(t.record(id)).toMatchObject({ status: "ACCEPTED", pending: null });
    expect(t.record(id).events.at(-1)).toMatchObject({
      action: "ACCEPTED",
      actor: RITA2,
    });
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2, PAYER));
    expect(ok(await t.workspace(PAYER)).payments.map((s) => s.id)).toEqual([
      id,
    ]);
  });

  it("a decision whose job never arrived is settled FAILED once stale, and can be taken again", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    t.documents.invoiceFault = "throw";
    expect(code(await accept(t, id))).toBe("UNAVAILABLE");
    advance(STALE);
    await t.anotherCommand();
    expect(t.record(id)).toMatchObject({ status: "ISSUED", pending: null });
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));
    ok(await accept(t, id));
  });

  it("a job that applied after FAILED is found by the sweep and recorded as the original decision by the next command (H1)", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    t.documents.invoiceFault = "apply-later";
    expect(code(await accept(t, id))).toBe("UNAVAILABLE");
    advance(STALE);
    await t.anotherCommand();
    expect(t.record(id)).toMatchObject({ status: "ISSUED", pending: null });
    await t.documents.releaseHeldInvoiceJobs();
    expect(t.documents.invoiceState(documentId)?.status).toBe("ACCEPTED");

    // The sweep can't write the workspace; it flags the record.
    expect((await t.api.sweep()).due).toBe(1);
    expect(t.record(id).status).toBe("ISSUED");
    // Until it is settled nobody may pay it.
    expect(ok(await t.workspace(PAYER)).payments).toEqual([]);
    await t.anotherCommand();
    // As if the accept had applied in time: approver, pay-after and event.
    const settled = t.record(id);
    expect(settled).toMatchObject({ status: "ACCEPTED", failed: null });
    expect(settled.payAfter).toBe(
      t.documents.invoiceState(documentId)?.payAfter,
    );
    expect(settled.events.at(-1)).toMatchObject({
      action: "ACCEPTED",
      actor: RITA2,
    });
    // The decider keeps READ (ADR 0006); the payer gains it.
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2, PAYER));
  });

  it("a late REJECT after FAILED is recorded with its rejection and reviewer; nothing needs an operator (M5)", async () => {
    const errors: unknown[] = [];
    const t = await team({ onUnexpected: (error) => errors.push(error) });
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    t.documents.invoiceFault = "apply-later";
    expect(
      code(
        await t.command(RITA2, {
          type: "reject",
          submissionId: id,
          reason: "No",
          final: false,
        }),
      ),
    ).toBe("UNAVAILABLE");
    advance(STALE);
    await t.anotherCommand();
    await t.documents.releaseHeldInvoiceJobs();
    expect(t.documents.invoiceState(documentId)?.status).toBe("REJECTED");
    await t.api.sweep();
    await t.anotherCommand();
    expect(t.record(id)).toMatchObject({
      status: "REJECTED",
      rejection: { reason: "No", final: false, by: RITA2 },
    });
    expect(errors.filter((e) => /needs an operator/.test(String(e)))).toEqual(
      [],
    );
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2));
    // The contributor can correct it.
    ok(
      await t.command(
        ALICE,
        submitCommand("INV-1b", { invoiceNo: "INV-1" }, { replaces: id }),
      ),
    );
  });

  it("repairs at most repairsPerCommand records before one command, oldest first (M4)", async () => {
    const t = await team({ repairsPerCommand: 1 });
    const first = await t.submit(ALICE, "INV-1");
    const second = await t.submit(ALICE, "INV-2");
    lose(t, "COMPLETE_TRANSITION");
    expect(code(await accept(t, first.id))).toBe("UNAVAILABLE");
    advance(60_000);
    lose(t, "COMPLETE_TRANSITION");
    expect(code(await accept(t, second.id))).toBe("UNAVAILABLE");
    advance(STALE);
    await t.anotherCommand();
    expect(t.record(first.id).pending).toBeNull();
    expect(t.record(second.id).pending).not.toBeNull();
    await t.anotherCommand();
    expect(t.record(second.id).pending).toBeNull();
  });

  it("a caller the command refuses triggers no repair (L1)", async () => {
    const t = await team();
    const { id } = await t.submit(ALICE, "INV-1");
    const other = await t.submit(ALICE, "INV-2");
    lose(t, "COMPLETE_TRANSITION");
    expect(code(await accept(t, id))).toBe("UNAVAILABLE");
    advance(STALE);
    // Bob may not act on Alice's other invoice: NOT_FOUND, and nothing is
    // written, not even the repair of the first.
    const before = t.documents.operationLog(t.ref.workspaceId).length;
    expect(
      code(await t.command(BOB, { type: "accept", submissionId: other.id })),
    ).toBe("NOT_FOUND");
    expect(t.documents.operationLog(t.ref.workspaceId)).toHaveLength(before);
    expect(t.record(id).pending).not.toBeNull();
  });

  it("a publish whose answer was lost after ISSUE is published by a later command once stale", async () => {
    const t = await team();
    t.documents.invoiceFault = "throw-after-apply";
    lose(t, "PUBLISH_SUBMISSION");
    expect(
      code(await t.command(ALICE, submitCommand("k1", { invoiceNo: "INV-1" }))),
    ).toBe("UNAVAILABLE");
    const [claim] = t.documents.workspaceState(t.ref.workspaceId)!.submissions;
    expect(claim.phase).toBe("PUBLISHING");
    // 07f (07e review L5): the contributor alone, for the evidence check.
    expect(t.readers(claim.documentId!)).toEqual([ALICE]);

    advance(STALE);
    ok(await t.command(ADMIN, { type: "directoryHistory" }));
    expect(t.record(claim.id).phase).toBe("PUBLISHING");
    await t.anotherCommand();
    expect(t.record(claim.id)).toMatchObject({
      phase: "PUBLISHED",
      status: "ISSUED",
    });
    expect(t.readers(claim.documentId!)).toEqual(
      sorted(ALICE, REVIEWER, RITA2),
    );
  });

  it("an ISSUED document that does not match its claim waits for the reservation, then is abandoned without readers", async () => {
    const t = await team();
    t.documents.invoiceFault = "throw-after-apply";
    lose(t, "PUBLISH_SUBMISSION");
    await t.command(ALICE, submitCommand("k1", { invoiceNo: "INV-1" }));
    const [claim] = t.documents.workspaceState(t.ref.workspaceId)!.submissions;
    t.documents.tamperState(t.ref.workspaceId, (state) => {
      state.submissions[0].summary.total = 1;
    });
    advance(STALE);
    await t.anotherCommand();
    expect(t.record(claim.id).phase).toBe("PUBLISHING");
    advance(24 * 3_600_000);
    await t.anotherCommand();
    expect(t.record(claim.id).phase).toBe("ABANDONED");
    expect(t.readers(claim.documentId!)).toEqual([]);
  });

  it("an untouched document and a claim that never got one are abandoned once stale; the orphan never gets readers", async () => {
    const t = await team();
    t.documents.invoiceFault = "throw";
    expect(
      code(await t.command(ALICE, submitCommand("k1", { invoiceNo: "INV-1" }))),
    ).toBe("UNAVAILABLE");
    lose(t, "ATTACH_INVOICE");
    expect(
      code(await t.command(BOB, submitCommand("k2", { invoiceNo: "INV-2" }))),
    ).toBe("UNAVAILABLE");
    const claims = t.documents.workspaceState(t.ref.workspaceId)!.submissions;
    expect(claims.map((c) => [c.phase, c.documentId === null])).toEqual([
      ["PUBLISHING", false],
      ["PUBLISHING", true],
    ]);
    const orphan = t.documents
      .documentsOfType("powerhouse/invoice")
      .find((d) => !claims.some((c) => c.documentId === d.id))!;

    advance(STALE);
    await t.saveTeam(ROLES_APART);
    for (const claim of claims) {
      expect(t.record(claim.id).phase).toBe("ABANDONED");
    }
    await t.api.sweep();
    for (const document of t.documents.documentsOfType("powerhouse/invoice")) {
      expect(document.grants, document.id).toEqual([]);
    }
    expect(orphan.grants).toEqual([]);
    // The number is free again.
    ok(await t.command(ALICE, submitCommand("k3", { invoiceNo: "INV-1" })));
  });

  it("two replicas repairing at once settle the record once", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    lose(t, "COMPLETE_TRANSITION");
    expect(code(await accept(t, id))).toBe("UNAVAILABLE");
    advance(STALE);
    const replica = setup(t.db);
    const results = await Promise.all([
      t.command(BOB, submitCommand("b-1", { invoiceNo: "B-1" })),
      replica.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          members: ROLES_APART,
          active: true,
          revision: ok(await t.workspace(ADMIN)).directory!.revision,
        },
      }),
    ]);
    expect(results.map(code)).toEqual(["OK", "OK"]);
    const applied = t.documents
      .operationLog(t.ref.workspaceId)
      .filter(
        (entry) =>
          entry.action.type === "COMPLETE_TRANSITION" &&
          entry.outcome.kind === "applied",
      );
    expect(applied).toHaveLength(1);
    expect(t.record(id)).toMatchObject({ status: "ACCEPTED", pending: null });
    expect(t.readers(documentId)).toEqual(sorted(ALICE, RITA2, PAYER));
  });
});

describe("07e fix pass: removal before the change, and never a silent OK (M1, M3, M4)", () => {
  it("a removed payer has no READ by the time SAVE_DIRECTORY is dispatched; a reviewer by BEGIN", async () => {
    const t = await team();
    const issued = await t.submit(ALICE, "INV-1");
    const accepted = await t.submit(ALICE, "INV-2");
    ok(await accept(t, accepted.id));
    const seen: Record<string, boolean> = {};
    t.documents.beforeWorkspaceDispatch = (actions) => {
      const type = actions[0]?.type;
      if (type === "SAVE_DIRECTORY") {
        seen.payer = t.documents.canHostRead(accepted.documentId, PAYER);
      }
      if (type === "BEGIN_TRANSITION") {
        seen.reviewer = t.documents.canHostRead(issued.documentId, REVIEWER);
      }
      return Promise.resolve();
    };
    await t.saveTeam(ROLES_APART.filter((m) => m.address !== PAYER));
    ok(await accept(t, issued.id));
    expect(seen).toEqual({ payer: false, reviewer: false });
  });

  it("a revocation that fails refuses the change before anything is written", async () => {
    const t = await team();
    const accepted = await t.submit(ALICE, "INV-1");
    ok(await accept(t, accepted.id));
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    t.documents.failPermissionWrites = accepted.documentId;
    const out = await t.command(ADMIN, {
      type: "saveDirectory",
      directory: {
        name: "Acme",
        members: ROLES_APART.filter((m) => m.address !== PAYER),
        active: true,
        revision,
      },
    });
    expect(code(out)).toBe("UNAVAILABLE");
    expect(!out.ok && out.error.message).toContain("nothing was changed");
    expect(ok(await t.workspace(ADMIN)).directory!.revision).toBe(revision);
    t.documents.failPermissionWrites = null;
    await t.saveTeam(ROLES_APART.filter((m) => m.address !== PAYER));
    expect(t.documents.canHostRead(accepted.documentId, PAYER)).toBe(false);
  });

  it("a sync after the write that cannot tell whether access must go is not answered OK", async () => {
    const t = await team();
    const { documentId } = await t.submit(ALICE, "INV-1");
    // Bob becomes a reviewer: a grant, written after SAVE_DIRECTORY.
    t.documents.afterPermissionRead = (id) => {
      if (id === documentId) throw new Error("Injected: rows unreadable.");
    };
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    const out = await t.command(ADMIN, {
      type: "saveDirectory",
      directory: {
        name: "Acme",
        members: ROLES_APART.map((m) =>
          m.address === BOB ? { ...m, roles: ["contributor", "reviewer"] } : m,
        ),
        active: true,
        revision,
      },
    });
    expect(code(out)).toBe("UNAVAILABLE");
    expect(!out.ok && out.error.message).toContain("was saved");
    t.documents.afterPermissionRead = undefined;
    expect(ok(await t.workspace(ADMIN)).directory!.revision).toBe(revision + 1);
  });

  it("an operator's grant landing between billing's read and write is never taken over or deleted (M1)", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    const operatorRows = [
      { address: PAYER, permission: "WRITE" as const, grantedBy: ADMIN },
      { address: REVIEWER, permission: "READ" as const, grantedBy: ADMIN },
    ];
    let armed = true;
    t.documents.afterPermissionRead = (doc) => {
      if (doc !== documentId || !armed) return;
      armed = false;
      const grants = t.documents
        .hostView(documentId)!
        .grants.filter((g) => g.address !== REVIEWER);
      t.documents.setHostRow(documentId, {
        grants: [...grants, ...operatorRows],
      });
    };
    // The accept plans to revoke REVIEWER and grant PAYER.
    ok(await accept(t, id));
    expect(t.documents.hostView(documentId)!.grants).toEqual(
      expect.arrayContaining(operatorRows),
    );
  });

  it("a saveDirectory writes only the documents whose readers change (M4)", async () => {
    const t = await team();
    const first = await t.submit(ALICE, "INV-1");
    const second = await t.submit(BOB, "INV-2");
    const reads = t.documents.permissionReads.length;
    // Alice leaves: she keeps READ on her own invoice as its owner (ADR 0008)
    // and had none on Bob's, so no document's readers change.
    await t.saveTeam(ROLES_APART.filter((m) => m.address !== ALICE));
    expect(t.documents.permissionReads.slice(reads)).toEqual([]);
    // Rex leaves: both invoices lose a reviewer.
    await t.saveTeam(
      ROLES_APART.filter((m) => m.address !== ALICE && m.address !== RITA2),
    );
    expect(new Set(t.documents.permissionReads.slice(reads))).toEqual(
      new Set([first.documentId, second.documentId]),
    );
    expect(t.readers(first.documentId)).toEqual(sorted(ALICE, REVIEWER));
  });
});

// Final review 14, L6: an operator who revokes a member's app-drive READ
// takes them out of billing-api's lists (ADR 0008: only their own), so the
// host must stop serving them the queue's invoices too.
describe("14 L6: host READ follows billing-api when app-drive READ is revoked", () => {
  it("a reviewer without app-drive READ loses host READ; the owner keeps their own; READ comes back with the grant", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));

    // The directory still lists both; only the drive grants are revoked.
    t.host.readers.get(DRIVE)!.delete(RITA2);
    t.host.readers.get(DRIVE)!.delete(ALICE);
    expect(code(await t.workspace(RITA2))).toBe("FORBIDDEN");
    expect(ok(await t.workspace(ALICE)).mine.map((s) => s.id)).toEqual([id]);

    await t.api.sweep();
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER));
    // A command's own sync agrees.
    await t.anotherCommand();
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER));

    t.host.readers.get(DRIVE)!.add(RITA2);
    await t.anotherCommand();
    await t.api.sweep();
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER, RITA2));
  });

  it("revokes existing invoice READ before removal even if drive READ was revoked first", async () => {
    const t = await team();
    const { documentId } = await t.submit(ALICE, "INV-1");
    t.host.readers.get(DRIVE)!.delete(RITA2);
    expect(t.documents.canHostRead(documentId, RITA2)).toBe(true);
    await t.saveTeam(ROLES_APART.filter((m) => m.address !== RITA2));
    expect(t.documents.canHostRead(documentId, RITA2)).toBe(false);
  });

  it("a decision never grants READ to a member without app-drive READ", async () => {
    const t = await team();
    const { id, documentId } = await t.submit(ALICE, "INV-1");
    t.host.readers.get(DRIVE)!.delete(PAYER);
    ok(await t.command(REVIEWER, { type: "accept", submissionId: id }));
    expect(t.readers(documentId)).toEqual(sorted(ALICE, REVIEWER));
  });
});
