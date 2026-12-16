/**
 * A submission enters review only when every selected evidence
 * file is on the organization Switchboard and readable through the
 * published invoice (design 07 D6 step 4). Observed through the resolvers,
 * the fake's evidence map and its host view.
 */
import { describe, expect, it } from "vitest";
import type { BillingApiOptions } from "../api.js";
import { testBillingSigner } from "./billing-signer.js";
import {
  ALICE,
  BOB,
  DRIVE,
  PAYER,
  REF,
  REVIEWER,
  activeTeam,
  advance,
  code,
  ok,
  submitCommand,
} from "./harness.js";
import { saveTeam, teamWith } from "./invoice-fixtures.js";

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

/** Alice's claim left PUBLISHING: REF(2) is still pending. */
async function pendingClaim(options: Omit<BillingApiOptions, "now"> = {}) {
  const t = await team(options);
  t.documents.evidence.set(REF(2), "pending");
  expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
    "EVIDENCE_PENDING",
  );
  const [record] = t.records();
  const phase = () => t.records().find((r) => r.id === record.id)?.phase;
  return { t, record, phase };
}

describe("evidence must be on the Switchboard before review", () => {
  it("issues at once when the bytes are present, each ref checked as the contributor through the new invoice", async () => {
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

  it("answers EVIDENCE_PENDING while bytes are pending, keeping the claim PUBLISHING and out of review; the same key issues it after the upload", async () => {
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
    // While PUBLISHING only the contributor reads it, for the check.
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

  it("answers EVIDENCE_PENDING for a file that was never uploaded", async () => {
    const t = await team();
    t.documents.evidence.set(REF(1), "missing");
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "EVIDENCE_PENDING",
    );
    expect(t.records()[0].phase).toBe("PUBLISHING");
  });

  it("publishes on the first call when the reference index catches up within the window", async () => {
    const t = await team();
    t.documents.referenceLag.set(REF(1), 2);
    const out = ok(await t.command(ALICE, submitCommand("k1")));
    expect(out.submission!.status).toBe("ISSUED");
    expect(t.sleeps).toEqual([250, 250]);
  });

  it("publishes on the first call when the bytes arrive during the window", async () => {
    const t = await team();
    t.documents.evidence.set(REF(1), "pending");
    t.afterSleep(() => t.documents.evidence.delete(REF(1)));
    expect(
      ok(await t.command(ALICE, submitCommand("k1"))).submission!.status,
    ).toBe("ISSUED");
  });

  // Regression for finding L3 (review).
  it("ends the window after a bounded number of passes even when the clock does not move", async () => {
    const t = await team({ sleep: () => Promise.resolve() });
    t.documents.evidence.set(REF(2), "pending");
    expect(code(await t.command(ALICE, submitCommand("k1")))).toBe(
      "EVIDENCE_PENDING",
    );
    // ceil(2000 / 250) + 1 passes over the one file still waiting.
    const pending = t.documents.statCalls.filter((c) => c.includes(REF(2)));
    expect(pending).toHaveLength(9);
  });

  it.each(["AttachmentAccessUnavailable", "AttachmentAccessFailed"] as const)(
    "answers UNAVAILABLE at once on %s, never publishes, and the same key finishes later",
    async (failure) => {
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
    },
  );

  it("checks nothing when there is no evidence", async () => {
    const t = await team();
    t.documents.evidence.set(REF(1), "AttachmentAccessUnavailable");
    const out = ok(
      await t.command(ALICE, { ...submitCommand("k1"), evidence: [] }),
    );
    expect(out.submission!.status).toBe("ISSUED");
    expect(t.documents.statCalls).toEqual([]);
    expect(t.sleeps).toEqual([]);
  });

  it("refuses an evidence ref of any version but v1", async () => {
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

describe("repair of a claim left PUBLISHING", () => {
  // Regression for findings L2 and M2 (review): repair checks the
  // contributor's files as the contributor, through forSubject.
  it("does not publish a stale claim on another member's command while its bytes are missing; once they arrive, repair checks them as the contributor and publishes", async () => {
    const { t, record, phase } = await pendingClaim();
    // The submit checked through the caller's own request, not forSubject.
    expect(t.documents.subjectCalls).toEqual([]);
    advance(STALE);
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(phase()).toBe("PUBLISHING");
    expect(await t.reviewQueue(REVIEWER)).toEqual(["B-1"]);

    // Once the bytes are there, the next command's repair publishes it.
    t.documents.evidence.delete(REF(2));
    advance(STALE);
    const before = t.documents.statCalls.length;
    const beforeSubject = t.documents.subjectCalls.length;
    ok(await t.command(BOB, submitCommand("b2", { invoiceNo: "B-2" })));
    expect(phase()).toBe("PUBLISHED");
    // Repair checked Alice's files as Alice, never as Bob.
    const repairCalls = t.documents.statCalls
      .slice(before)
      .filter((call) => call.endsWith(`@${record.documentId}`));
    expect(repairCalls).toEqual(
      FILES.map((ref) => `${ALICE} ${ref}@${record.documentId}`),
    );
    expect(t.documents.subjectCalls.slice(beforeSubject)).toEqual(
      FILES.map((ref) => `${ALICE} ${ref}@${record.documentId}`),
    );
    expect(
      t.documents.subjectCalls.every((call) => call.startsWith(`${ALICE} `)),
    ).toBe(true);
    expect(t.readers(record.documentId!)).toEqual(
      sorted(ALICE, REVIEWER, PAYER),
    );
  });

  // Regression for finding B10.
  it("abandons a claim stale past the reservation, removing the contributor's row before ABANDON_SUBMISSION, and the sweep does not grant it back", async () => {
    const { t, record, phase } = await pendingClaim();
    expect(t.readers(record.documentId!)).toEqual([ALICE]);
    advance(STALE);
    advance(DAY);
    const seen: boolean[] = [];
    t.documents.beforeWorkspaceDispatch = (actions) => {
      if (actions[0]?.type === "ABANDON_SUBMISSION") {
        seen.push(t.documents.canHostRead(record.documentId!, ALICE));
      }
      return Promise.resolve();
    };
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(seen).toEqual([false]);
    expect(phase()).toBe("ABANDONED");
    expect(t.readers(record.documentId!)).toEqual([]);
    expect(await t.canFetch(ALICE, record.documentId!, REF(1))).toBe(
      "AttachmentNotFound",
    );
    await t.api.sweep();
    expect(t.readers(record.documentId!)).toEqual([]);
  });

  // Regression for finding B10.
  it("keeps the claim PUBLISHING while the row cannot be revoked; a later command abandons it", async () => {
    const { t, record, phase } = await pendingClaim();
    advance(STALE);
    advance(DAY);
    t.documents.failPermissionWrites = record.documentId!;
    await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" }));
    expect(phase()).toBe("PUBLISHING");
    t.documents.failPermissionWrites = null;
    advance(DAY);
    ok(await t.command(BOB, submitCommand("b2", { invoiceNo: "B-2" })));
    expect(phase()).toBe("ABANDONED");
    expect(t.readers(record.documentId!)).toEqual([]);
  });

  // Regression for finding L2 (review).
  it("drops the row of a contributor who loses the role, never publishes their claim by repair, and abandons it after 24 h", async () => {
    const { t, phase, record } = await pendingClaim();
    await saveTeam(t, teamWith(ALICE, ["reviewer"]));
    expect(t.readers(record.documentId!)).toEqual([]);
    // The bytes are there, but Alice may no longer read the invoice.
    t.documents.evidence.delete(REF(2));
    advance(STALE);
    ok(await t.command(BOB, submitCommand("b1", { invoiceNo: "B-1" })));
    expect(phase()).toBe("PUBLISHING");
    advance(DAY);
    ok(await t.command(BOB, submitCommand("b2", { invoiceNo: "B-2" })));
    expect(phase()).toBe("ABANDONED");
  });

  // Regression for finding B11.
  it("drops the PUBLISHING row when the contributor's app-drive READ is revoked", async () => {
    const { t, record } = await pendingClaim();
    expect(t.readers(record.documentId!)).toEqual([ALICE]);
    t.host.revokeDriveRead(ALICE);
    await t.api.sweep();
    expect(t.readers(record.documentId!)).toEqual([]);
    expect(await t.canFetch(ALICE, record.documentId!, REF(1))).toBe(
      "AttachmentNotFound",
    );
  });

  // Regression for finding M1 (review).
  it("abandons after the reservation lifetime a repair the host cannot decide", async () => {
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

  // Regression for finding M1 (review).
  it("backs off a stuck repair, so it cannot take every command's repair budget", async () => {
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
});
