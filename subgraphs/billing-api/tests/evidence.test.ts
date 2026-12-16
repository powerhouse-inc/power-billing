/**
 * Ticket 07f: a submission enters review only when every selected evidence
 * file is on the organization Switchboard and readable through the
 * published invoice (design 07 D6 step 4). Observed through the resolvers,
 * the fake's evidence map and its host view.
 */
import { describe, expect, it } from "vitest";
import type { BillingApiOptions } from "../api.js";
import { testBillingSigner } from "./billing-signer.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  PAYER,
  REF,
  REVIEWER,
  TEAM,
  activeTeam,
  advance,
  code,
  ok,
  submitCommand,
} from "./harness.js";

const STALE = 11 * 60_000;
const DAY = 24 * 3_600_000;

async function team(options: Omit<BillingApiOptions, "now"> = {}) {
  const sleeps: number[] = [];
  let onSleep: (() => void) | undefined;
  const t = await activeTeam(undefined, DRIVE, {
    evidenceWindowMs: 2_000,
    evidenceRetryMs: 250,
    // The window's clock is the test clock: a sleep moves it.
    sleep: (ms) => {
      sleeps.push(ms);
      advance(ms);
      onSleep?.();
      return Promise.resolve();
    },
    ...options,
  });
  const [ref] = await t.documents.liveWorkspaces(DRIVE);
  const k = (await testBillingSigner()).did.toLowerCase();
  const records = () =>
    t.documents.workspaceState(ref.workspaceId)!.submissions;
  /** Addresses holding billing-api's READ row on a document. */
  const readers = (documentId: string) =>
    (t.documents.hostView(documentId)?.grants ?? [])
      .filter((g) => g.grantedBy === k)
      .map((g) => g.address)
      .sort();
  /** Whether `who` could stat `ref` through the document now (the host's rule). */
  const canFetch = async (who: string, documentId: string, ref: string) => {
    try {
      const header = await t.documents.statAttachment(documentId, ref, {
        user: { address: who },
      });
      return header.status;
    } catch (error) {
      return (error as Error).name;
    }
  };
  const reviewQueue = async (who: string) =>
    ok(await t.workspace(who)).review.map((s) => s.invoiceNo);
  return {
    ...t,
    ref,
    sleeps,
    records,
    readers,
    canFetch,
    reviewQueue,
    afterSleep: (hook: () => void) => {
      onSleep = hook;
    },
  };
}

const sorted = (...addresses: string[]) => [...addresses].sort();
/** Alice's two evidence files in `submitCommand`. */
const FILES = [REF(1), REF(2)];

describe("07f: evidence must be on the Switchboard before review", () => {
  it("bytes present: ISSUED; each ref was checked as the contributor through the new invoice", async () => {
    const t = await team();
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    const { id, documentId } = out.submission!;
    expect(t.records().find((r) => r.id === id)?.phase).toBe("PUBLISHED");
    expect(out.submission!.status).toBe("ISSUED");
    expect(t.documents.statCalls).toEqual(
      FILES.map((ref) => `${ALICE} ${ref}@${documentId}`),
    );
    expect(t.sleeps).toEqual([]);
    // The reviewer reads the files through the invoice; Bob does not.
    for (const ref of FILES) {
      expect(await t.canFetch(REVIEWER, documentId!, ref)).toBe("available");
      expect(await t.canFetch(BOB, documentId!, ref)).toBe(
        "AttachmentNotFound",
      );
    }
    expect(await t.reviewQueue(REVIEWER)).toEqual(["INV-005"]);
  });

  it("bytes pending: EVIDENCE_PENDING, kept PUBLISHING and out of review; after the upload the same key → ISSUED", async () => {
    const t = await team();
    t.documents.evidence.set(REF(2), "pending");
    const pending = await t.command(ALICE, submitCommand("k1"));
    expect(code(pending)).toBe("EVIDENCE_PENDING");
    expect(JSON.stringify(pending)).not.toContain(REF(2));
    const [record] = t.records();
    expect(record.phase).toBe("PUBLISHING");
    expect(t.documents.invoiceState(record.documentId!)?.status).toBe("ISSUED");
    // Retried within the window, then given up.
    expect(t.sleeps.length).toBeGreaterThan(0);
    expect(t.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2_000);
    expect(await t.reviewQueue(REVIEWER)).toEqual([]);
    expect(await t.reviewQueue(PAYER)).toEqual([]);
    expect(ok(await t.workspace(ALICE)).mine).toEqual([]);
    // While PUBLISHING only the contributor reads it, for the check (D4).
    expect(t.readers(record.documentId!)).toEqual([ALICE]);

    t.documents.evidence.delete(REF(2));
    const done = ok(await t.command(ALICE, submitCommand("k1")));
    expect(done.submission).toMatchObject({
      id: record.id,
      documentId: record.documentId,
      status: "ISSUED",
    });
    expect(done.duplicate).toBe(false);
    expect(await t.reviewQueue(REVIEWER)).toEqual(["INV-005"]);
    expect(t.readers(record.documentId!)).toEqual(
      sorted(ALICE, REVIEWER, PAYER),
    );
    // One document, one issue: the retry resumed rather than started over.
    expect(t.documents.documentsOfType("powerhouse/invoice")).toHaveLength(1);
  });

  it("a file that was never uploaded is EVIDENCE_PENDING too", async () => {
    const t = await team();
    t.documents.evidence.set(REF(1), "missing");
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "EVIDENCE_PENDING",
    );
    expect(t.records()[0].phase).toBe("PUBLISHING");
  });

  it("a reference index that catches up within the window publishes on the first call (V4)", async () => {
    const t = await team();
    t.documents.referenceLag.set(REF(1), 2);
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    expect(out.submission!.status).toBe("ISSUED");
    expect(t.sleeps).toEqual([250, 250]);
  });

  it("bytes that arrive during the window publish on the first call", async () => {
    const t = await team();
    t.documents.evidence.set(REF(1), "pending");
    t.afterSleep(() => t.documents.evidence.delete(REF(1)));
    expect(
      ok(await t.command(ALICE, submitCommand("k1"))).submission!.status,
    ).toBe("ISSUED");
  });

  for (const failure of [
    "AttachmentAccessUnavailable",
    "AttachmentAccessFailed",
  ] as const) {
    it(`${failure}: UNAVAILABLE at once, never published, and the same key finishes later`, async () => {
      const t = await team();
      t.documents.evidence.set(REF(1), failure);
      expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
        "UNAVAILABLE",
      );
      expect(t.sleeps).toEqual([]);
      const [record] = t.records();
      expect(record.phase).toBe("PUBLISHING");
      expect(await t.reviewQueue(REVIEWER)).toEqual([]);
      expect(
        t.documents
          .operationLog(t.ref.workspaceId)
          .some((op) => op.action.type === "PUBLISH_SUBMISSION"),
      ).toBe(false);

      t.documents.evidence.delete(REF(1));
      expect(
        ok(await t.command(ALICE, submitCommand("k1"))).submission!.status,
      ).toBe("ISSUED");
    });
  }

  it("no evidence: unaffected, no check and no READ row before publish", async () => {
    const t = await team();
    t.documents.evidence.set(REF(1), "AttachmentAccessUnavailable");
    const out = ok(
      await t.command(ALICE, { ...submitCommand("k1"), evidence: [] }),
    );
    expect(out.submission!.status).toBe("ISSUED");
    expect(t.documents.statCalls).toEqual([]);
    expect(t.sleeps).toEqual([]);
  });

  it("a stale pending record is not published by another member's command while its bytes are missing", async () => {
    const t = await team();
    t.documents.evidence.set(REF(2), "pending");
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "EVIDENCE_PENDING",
    );
    const [record] = t.records();
    advance(STALE);
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "PUBLISHING",
    );
    expect(await t.reviewQueue(REVIEWER)).toEqual(["B-1"]);

    // Once the bytes are there, the next command's repair publishes it.
    t.documents.evidence.delete(REF(2));
    advance(STALE);
    const before = t.documents.statCalls.length;
    ok(await t.command(BOB, submitCommand("b2", { invoiceNo: "B-2" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "PUBLISHED",
    );
    // Repair checked Alice's files as Alice, never as Bob (review L2).
    const repairCalls = t.documents.statCalls
      .slice(before)
      .filter((call) => call.endsWith(`@${record.documentId}`));
    expect(repairCalls).toEqual(
      FILES.map((ref) => `${ALICE} ${ref}@${record.documentId}`),
    );
    expect(t.readers(record.documentId!)).toEqual(
      sorted(ALICE, REVIEWER, PAYER),
    );
  });

  it("ABANDON removes the contributor's PUBLISHING row", async () => {
    const t = await team();
    t.documents.evidence.set(REF(2), "pending");
    await t.command(ALICE, submitCommand("k1"));
    const [record] = t.records();
    expect(t.readers(record.documentId!)).toEqual([ALICE]);
    advance(STALE);
    advance(DAY);
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "ABANDONED",
    );
    expect(t.readers(record.documentId!)).toEqual([]);
    expect(await t.canFetch(ALICE, record.documentId!, REF(1))).toBe(
      "AttachmentNotFound",
    );
    // The sweep does not grant it back.
    await t.api.sweep();
    expect(t.readers(record.documentId!)).toEqual([]);
  });

  it("a contributor who loses the role while PUBLISHING loses the row", async () => {
    const t = await team();
    t.documents.evidence.set(REF(2), "pending");
    await t.command(ALICE, submitCommand("k1"));
    const [record] = t.records();
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          members: TEAM.map((m) =>
            m.address === ALICE ? { ...m, roles: ["reviewer"] } : m,
          ),
          active: true,
          revision,
        },
      }),
    );
    expect(t.readers(record.documentId!)).toEqual([]);
  });
  it("a repair the host cannot decide (unavailable) abandons after the reservation lifetime (review M1)", async () => {
    const t = await team();
    t.documents.evidence.set(REF(1), "AttachmentAccessUnavailable");
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "UNAVAILABLE",
    );
    const [record] = t.records();
    advance(STALE);
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "PUBLISHING",
    );
    advance(DAY);
    ok(await t.command(BOB, submitCommand("b2", { invoiceNo: "B-2" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "ABANDONED",
    );
    expect(t.readers(record.documentId!)).toEqual([]);
    expect(
      t.documents
        .operationLog(t.ref.workspaceId)
        .some(
          (op) =>
            op.action.type === "PUBLISH_SUBMISSION" &&
            (op.action.input as { id: string }).id === record.id,
        ),
    ).toBe(false);
  });

  it("a stuck repair backs off, so it cannot take every command's repair budget (review M1)", async () => {
    const t = await team({ repairsPerCommand: 1 });
    // The oldest claim: the host cannot decide on its evidence.
    t.documents.evidence.set(REF(1), "AttachmentAccessUnavailable");
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "UNAVAILABLE",
    );
    const stuck = t.records()[0];
    advance(60_000);
    // A younger claim whose bytes arrive late, repairable once they do.
    t.documents.evidence.set(REF(7), "pending");
    const late = submitCommand(
      "k2",
      { invoiceNo: "INV-006" },
      { evidence: [{ ref: REF(7), kind: "baseInvoice", label: "Late.pdf" }] },
    );
    expect(code(await t.command(ALICE, late))).toBe("EVIDENCE_PENDING");
    const waiting = t.records().find((r) => r.id !== stuck.id)!;
    t.documents.evidence.delete(REF(7));
    advance(STALE);

    // The first command's one repair goes to the stuck claim, oldest first.
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    const phase = (id: string) => t.records().find((r) => r.id === id)?.phase;
    expect(phase(stuck.id)).toBe("PUBLISHING");
    expect(phase(waiting.id)).toBe("PUBLISHING");
    // The next one skips it while it backs off and repairs the other.
    advance(1_000);
    ok(await t.command(BOB, submitCommand("b2", { invoiceNo: "B-2" })));
    expect(phase(stuck.id)).toBe("PUBLISHING");
    expect(phase(waiting.id)).toBe("PUBLISHED");
  });

  it("a contributor who lost the role is never published by repair; the claim is abandoned after 24 h (review L2)", async () => {
    const t = await team();
    t.documents.evidence.set(REF(2), "pending");
    await t.command(ALICE, submitCommand("k1"));
    const [record] = t.records();
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          members: TEAM.map((m) =>
            m.address === ALICE ? { ...m, roles: ["reviewer"] } : m,
          ),
          active: true,
          revision,
        },
      }),
    );
    // The bytes are there, but Alice may no longer read the invoice.
    t.documents.evidence.delete(REF(2));
    advance(STALE);
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "PUBLISHING",
    );
    advance(DAY);
    ok(await t.command(BOB, submitCommand("b2", { invoiceNo: "B-2" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "ABANDONED",
    );
  });

  it("the window ends after a bounded number of passes even when the clock does not move (review L3)", async () => {
    const t = await team({ sleep: () => Promise.resolve() });
    t.documents.evidence.set(REF(2), "pending");
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "EVIDENCE_PENDING",
    );
    // ceil(2000 / 250) + 1 passes over the one file still waiting.
    const pending = t.documents.statCalls.filter((c) => c.includes(REF(2)));
    expect(pending).toHaveLength(9);
  });

  it("the repair checks as the contributor through forSubject, never through a made-up request (review M2)", async () => {
    const t = await team();
    t.documents.evidence.set(REF(2), "pending");
    await t.command(ALICE, submitCommand("k1"));
    const [record] = t.records();
    t.documents.evidence.delete(REF(2));
    advance(STALE);
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "PUBLISHED",
    );
    expect(t.documents.subjectCalls).toEqual(
      FILES.map((ref) => `${ALICE} ${ref}@${record.documentId}`),
    );
  });
});

// Ticket 23: the audit rows B10, B11 and B6 (billing-api hardening).
describe("23: the contributor's PUBLISHING row and evidence refs", () => {
  /** Alice's claim left PUBLISHING with her evidence row, then stale past the reservation. */
  async function staleClaim() {
    const t = await team();
    t.documents.evidence.set(REF(2), "pending");
    await t.command(ALICE, submitCommand("k1"));
    const [record] = t.records();
    expect(t.readers(record.documentId!)).toEqual([ALICE]);
    advance(STALE);
    advance(DAY);
    return { t, record };
  }

  it("the row is gone before ABANDON_SUBMISSION is dispatched (B10)", async () => {
    const { t, record } = await staleClaim();
    const seen: boolean[] = [];
    t.documents.beforeWorkspaceDispatch = (actions) => {
      if (actions[0]?.type === "ABANDON_SUBMISSION") {
        seen.push(t.documents.canHostRead(record.documentId!, ALICE));
      }
      return Promise.resolve();
    };
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(seen).toEqual([false]);
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "ABANDONED",
    );
  });

  it("a row that cannot be revoked keeps the claim PUBLISHING; a later command abandons it (B10)", async () => {
    const { t, record } = await staleClaim();
    t.documents.failPermissionWrites = record.documentId!;
    await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" }));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "PUBLISHING",
    );
    t.documents.failPermissionWrites = null;
    advance(DAY);
    ok(await t.command(BOB, submitCommand("b2", { invoiceNo: "B-2" })));
    expect(t.records().find((r) => r.id === record.id)?.phase).toBe(
      "ABANDONED",
    );
    expect(t.readers(record.documentId!)).toEqual([]);
  });

  it("revoking the contributor's app-drive READ drops the PUBLISHING row (B11)", async () => {
    const t = await team();
    t.documents.evidence.set(REF(2), "pending");
    await t.command(ALICE, submitCommand("k1"));
    const [record] = t.records();
    expect(t.readers(record.documentId!)).toEqual([ALICE]);
    t.host.revokeDriveRead(ALICE);
    await t.api.sweep();
    expect(t.readers(record.documentId!)).toEqual([]);
    expect(await t.canFetch(ALICE, record.documentId!, REF(1))).toBe(
      "AttachmentNotFound",
    );
  });

  it("refuses an evidence ref of any version but v1 (B6)", async () => {
    const t = await team();
    for (const version of ["v0", "v2", "v10"]) {
      const out = await t.command(
        ALICE,
        submitCommand(
          `k-${version}`,
          { invoiceNo: `INV-${version}` },
          {
            evidence: [
              {
                ref: `attachment://${version}:${"a".repeat(64)}`,
                kind: "baseInvoice",
                label: "Invoice.pdf",
              },
            ],
          },
        ),
      );
      expect(code(out), version).toBe("INVALID_INPUT");
      expect(!out.ok && out.error.field, version).toBe("evidence.0.ref");
    }
    expect(t.records()).toEqual([]);
  });
});
