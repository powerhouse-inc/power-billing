import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  BOB,
  ERIN,
  TEAM,
  actions,
  activeTeam,
  apply,
  at,
  attachInvoice,
  bootstrapped,
  claim,
  decide,
  expectApplied,
  expectRefused,
  publish,
  record,
  saveDirectory,
  submitted,
  type WorkspaceDocument,
} from "./fixtures.js";

const RETURN = { reason: "Wrong rate", final: false };
const FINAL = { reason: "Not ours", final: true };

/** Alice's sub_1 published and returned by Bob (not final). */
function returned(): WorkspaceDocument {
  return decide(submitted(activeTeam()), "REJECT", BOB, "ISSUED", {
    rejection: RETURN,
  });
}

const abandon = (id = "sub_1", minutes = 13) =>
  actions.abandonSubmission({
    id,
    reason: "Invoice actions failed",
    actor: ALICE,
    at: at(minutes),
  });

describe("Billing Workspace registry: CLAIM_SUBMISSION", () => {
  it("claims a PUBLISHING record for an active contributor", () => {
    const document = apply(
      activeTeam(),
      claim({
        evidence: [
          { ref: "attachment://v1:aaa", kind: "baseInvoice", label: "inv.pdf" },
        ],
      }),
    );
    expectApplied(document);
    expect(record(document)).toStrictEqual({
      id: "sub_1",
      documentId: null,
      contributor: ALICE,
      contributorName: "Alice",
      submissionKey: "key-1",
      contentHash: "hash-1",
      invoiceNoKey: "inv-1",
      phase: "PUBLISHING",
      status: "DRAFT",
      summary: {
        invoiceNo: "INV-1",
        issuerName: "Alice Ltd",
        currency: "USD",
        total: 100,
      },
      evidence: [
        {
          ref: "attachment://v1:aaa",
          kind: "baseInvoice",
          lineItemId: null,
          label: "inv.pdf",
        },
      ],
      payAfter: null,
      rejection: null,
      finalRejected: false,
      replaces: null,
      replacedBy: null,
      changeNote: null,
      round: 1,
      chainStartedAt: at(10),
      pending: null,
      failed: null,
      events: [],
      abandonReason: null,
      submittedAt: at(10),
      updatedAt: at(10),
    });
  });

  it("keeps a missing issuer name as null", () => {
    const document = apply(activeTeam(), claim({ issuerName: null }));
    expectApplied(document);
    expect(record(document)?.summary.issuerName).toBeNull();
  });

  it("refuses a non-member, a member without the contributor role and a former member", () => {
    expectRefused(
      apply(activeTeam(), claim({ actor: `0x${"e".repeat(40)}` })),
      "FORBIDDEN",
    );
    expectRefused(apply(activeTeam(), claim({ actor: BOB })), "FORBIDDEN");
    const team = activeTeam();
    const removed = apply(
      team,
      saveDirectory(team, {
        members: TEAM.filter((m) => m.address !== ALICE),
      }),
    );
    expectRefused(apply(removed, claim()), "FORBIDDEN");
  });

  it("refuses while the workspace is not active", () => {
    const document = bootstrapped();
    const team = apply(document, saveDirectory(document, { members: TEAM }));
    expectRefused(apply(team, claim()), "NOT_ACTIVE");
  });

  it("refuses on a retired workspace", () => {
    const document = apply(
      activeTeam(),
      actions.retireWorkspace({ reason: "dup", actor: ADMIN, at: at(5) }),
    );
    expectRefused(apply(document, claim()), "INVALID_STATE");
  });

  describe("two claims with the same id (retry or race)", () => {
    it("same content: the second is a no-op, whatever phase the first reached", () => {
      const claimed = apply(activeTeam(), claim());
      const twice = apply(claimed, claim({ at: at(15) }));
      expectApplied(twice);
      expect(twice.state.global.submissions).toStrictEqual(
        claimed.state.global.submissions,
      );
      const published = submitted(activeTeam());
      const again = apply(published, claim({ at: at(15) }));
      expectApplied(again);
      expect(again.state.global.submissions).toStrictEqual(
        published.state.global.submissions,
      );
    });

    it("different content: IDEMPOTENCY_CONFLICT", () => {
      const document = apply(
        activeTeam(),
        claim(),
        claim({ contentHash: "hash-2", total: 200 }),
      );
      expectRefused(document, "IDEMPOTENCY_CONFLICT");
      expect(record(document)?.contentHash).toBe("hash-1");
    });

    it("an id held by another contributor or another key: IDEMPOTENCY_CONFLICT", () => {
      expectRefused(
        apply(activeTeam(), claim(), claim({ actor: ERIN })),
        "IDEMPOTENCY_CONFLICT",
      );
      expectRefused(
        apply(activeTeam(), claim(), claim({ submissionKey: "key-2" })),
        "IDEMPOTENCY_CONFLICT",
      );
    });

    it("an ABANDONED record is reclaimed with the new content", () => {
      const document = apply(
        activeTeam(),
        claim(),
        abandon(),
        claim({ contentHash: "hash-2", total: 200, at: at(30) }),
      );
      expectApplied(document);
      expect(record(document)).toMatchObject({
        phase: "PUBLISHING",
        status: "DRAFT",
        contentHash: "hash-2",
        summary: { total: 200 },
        abandonReason: null,
        submittedAt: at(30),
      });
      expect(document.state.global.submissions).toHaveLength(1);
    });

    it("refuses the same contributor and submissionKey under another id", () => {
      const document = apply(
        activeTeam(),
        claim(),
        claim({ id: "sub_2", contentHash: "hash-2", at: at(15) }),
      );
      expectRefused(document, "IDEMPOTENCY_CONFLICT");
      expect(document.state.global.submissions).toHaveLength(1);
    });

    it("allows the same submissionKey for another contributor or after abandonment", () => {
      const otherContributor = apply(
        activeTeam(),
        claim(),
        claim({ id: "sub_2", actor: ERIN, at: at(15) }),
      );
      expectApplied(otherContributor);
      expect(otherContributor.state.global.submissions).toHaveLength(2);
      const reclaimed = apply(
        activeTeam(),
        claim(),
        abandon(),
        claim({ id: "sub_2", contentHash: "hash-2", at: at(30) }),
      );
      expectApplied(reclaimed);
      expect(record(reclaimed, "sub_2")?.submissionKey).toBe("key-1");
    });
  });

  describe("input length caps", () => {
    it("refuses an oversized submissionKey, summary field or evidence label", () => {
      const cases: [Parameters<typeof claim>[0], string][] = [
        [{ id: "sub_long", submissionKey: "k".repeat(201) }, "submissionKey"],
        [{ invoiceNo: "I".repeat(201) }, "summary.invoiceNo"],
        [{ issuerName: "n".repeat(201) }, "summary.issuerName"],
        [{ currency: "c".repeat(201) }, "summary.currency"],
        [
          {
            evidence: [
              {
                ref: "attachment://v1:long",
                kind: "baseInvoice",
                label: "l".repeat(201),
              },
            ],
          },
          "evidence.0.label",
        ],
      ];
      for (const [overrides, field] of cases) {
        expectRefused(
          apply(activeTeam(), claim(overrides)),
          "INVALID_INPUT",
          field,
        );
      }
    });

    it("allows a claim whose free-text values are exactly at the caps", () => {
      const document = apply(
        activeTeam(),
        claim({
          submissionKey: "k".repeat(200),
          invoiceNo: "I".repeat(200),
          issuerName: "n".repeat(200),
          currency: "c".repeat(200),
          evidence: [
            {
              ref: "attachment://v1:max",
              kind: "baseInvoice",
              label: "l".repeat(200),
            },
          ],
        }),
      );
      expectApplied(document);
    });
  });

  describe("invoice number rules", () => {
    it("refuses a second live submission with the same number, in any case", () => {
      const document = apply(
        submitted(activeTeam()),
        claim({ id: "sub_2", submissionKey: "key-2", invoiceNo: "inv-1" }),
      );
      expectRefused(document, "DUPLICATE_INVOICE");
    });

    it("refuses a number still being published", () => {
      const document = apply(
        activeTeam(),
        claim(),
        claim({ id: "sub_2", submissionKey: "key-2" }),
      );
      expectRefused(document, "DUPLICATE_INVOICE");
    });

    it("allows another contributor to use the same number", () => {
      const document = apply(
        submitted(activeTeam()),
        claim({ id: "sub_2", submissionKey: "key-2", actor: ERIN }),
      );
      expectApplied(document);
    });

    it("frees the number of an abandoned claim", () => {
      const document = apply(
        activeTeam(),
        claim(),
        abandon(),
        claim({ id: "sub_2", submissionKey: "key-2" }),
      );
      expectApplied(document);
    });

    it("refuses a returned number unless it replaces the returned submission", () => {
      const document = apply(
        returned(),
        claim({ id: "sub_2", submissionKey: "key-2" }),
      );
      expectRefused(document, "DUPLICATE_INVOICE");
    });

    it("refuses a finally rejected number, even as a replacement", () => {
      const rejected = decide(
        submitted(activeTeam()),
        "REJECT",
        BOB,
        "ISSUED",
        { rejection: FINAL },
      );
      expectRefused(
        apply(rejected, claim({ id: "sub_2", submissionKey: "key-2" })),
        "DUPLICATE_INVOICE",
      );
      expectRefused(
        apply(
          rejected,
          claim({
            id: "sub_2",
            submissionKey: "key-2",
            replaces: "sub_1",
            changeNote: "Fixed",
          }),
        ),
        "INVALID_STATE",
      );
    });
  });

  describe("replacement of a returned submission (A4)", () => {
    const correction = (overrides: Parameters<typeof claim>[0] = {}) =>
      claim({
        id: "sub_2",
        submissionKey: "key-2",
        contentHash: "hash-2",
        replaces: "sub_1",
        changeNote: "Fixed the rate",
        at: at(40),
        ...overrides,
      });

    it("claims the correction, reserves the single replacement, and numbers the round", () => {
      const document = apply(returned(), correction());
      expectApplied(document);
      expect(record(document, "sub_1")?.replacedBy).toBe("sub_2");
      expect(record(document, "sub_2")).toMatchObject({
        replaces: "sub_1",
        changeNote: "Fixed the rate",
        round: 2,
        chainStartedAt: at(10),
        submittedAt: at(40),
      });
    });

    it("refuses a second replacement of the same submission", () => {
      const document = apply(
        returned(),
        correction(),
        correction({ id: "sub_3", submissionKey: "key-3" }),
      );
      expectRefused(document, "INVALID_STATE");
    });

    it("counts rounds along the chain", () => {
      let document = apply(returned(), correction());
      document = apply(document, attachInvoice("sub_2"), publish("sub_2", 41));
      document = decide(document, "REJECT", BOB, "ISSUED", {
        id: "sub_2",
        rejection: RETURN,
        minutes: 42,
      });
      document = apply(
        document,
        correction({
          id: "sub_3",
          submissionKey: "key-3",
          replaces: "sub_2",
          at: at(50),
        }),
      );
      expectApplied(document);
      expect(record(document, "sub_3")).toMatchObject({
        round: 3,
        chainStartedAt: at(10),
      });
    });

    it("requires a one-line change note of at most 200 characters", () => {
      expectRefused(
        apply(returned(), correction({ changeNote: null })),
        "INVALID_INPUT",
        "changeNote",
      );
      expectRefused(
        apply(returned(), correction({ changeNote: "  " })),
        "INVALID_INPUT",
        "changeNote",
      );
      expectRefused(
        apply(returned(), correction({ changeNote: "one\ntwo" })),
        "INVALID_INPUT",
        "changeNote",
      );
      expectRefused(
        apply(returned(), correction({ changeNote: "x".repeat(201) })),
        "INVALID_INPUT",
        "changeNote",
      );
      expectApplied(
        apply(returned(), correction({ changeNote: "x".repeat(200) })),
      );
    });

    it("keeps the replaced invoice number, in any letter case", () => {
      const document = apply(returned(), correction({ invoiceNo: "inv-1" }));
      expectApplied(document);
      expect(record(document, "sub_2")?.invoiceNoKey).toBe("inv-1");
    });

    it("refuses a correction that changes the invoice number", () => {
      expectRefused(
        apply(returned(), correction({ invoiceNo: "INV-2" })),
        "INVALID_INPUT",
        "summary.invoiceNo",
      );
    });

    it("refuses a change note on a first version", () => {
      expectRefused(
        apply(activeTeam(), claim({ changeNote: "Nothing to change" })),
        "INVALID_INPUT",
        "changeNote",
      );
    });

    it("refuses replacing a missing or someone else's submission", () => {
      expectRefused(
        apply(returned(), correction({ replaces: "sub_404" })),
        "NOT_FOUND",
      );
      expectRefused(
        apply(returned(), correction({ actor: ERIN })),
        "NOT_FOUND",
      );
    });

    it("refuses replacing a submission that is not returned", () => {
      expectRefused(
        apply(submitted(activeTeam()), correction()),
        "INVALID_STATE",
      );
    });

    it("abandoning a correction releases the replacement", () => {
      const document = apply(
        returned(),
        correction(),
        abandon("sub_2", 41),
        correction({ id: "sub_3", submissionKey: "key-3" }),
      );
      expectApplied(document);
      expect(record(document, "sub_1")?.replacedBy).toBe("sub_3");
    });
  });

  describe("per-contributor cap", () => {
    it("allows claims below the cap and refuses the one that reaches it", () => {
      let document = apply(activeTeam(), claim({ maxIssued: 2 }));
      document = submitted(document, {
        id: "sub_2",
        submissionKey: "key-2",
        invoiceNo: "INV-2",
        maxIssued: 2,
      });
      expectApplied(document);
      document = apply(
        document,
        claim({
          id: "sub_3",
          submissionKey: "key-3",
          invoiceNo: "INV-3",
          maxIssued: 2,
        }),
      );
      expectRefused(document, "LIMIT_REACHED");
    });

    it("counts only records waiting for review or being published", () => {
      let document = decide(submitted(activeTeam()), "ACCEPT", BOB, "ISSUED");
      document = apply(
        document,
        claim({
          id: "sub_2",
          submissionKey: "key-2",
          invoiceNo: "INV-2",
          maxIssued: 1,
        }),
      );
      expectApplied(document);
    });
  });

  describe("evidence ownership", () => {
    const evidence = [
      { ref: "attachment://v1:aaa", kind: "baseInvoice" as const, label: "a" },
      {
        ref: "attachment://v1:bbb",
        kind: "receipt" as const,
        lineItemId: "li-1",
        label: "b",
      },
    ];

    it("refuses a ref another contributor's record already uses", () => {
      const document = apply(
        activeTeam(),
        claim({ evidence: [evidence[1]] }),
        claim({
          id: "sub_e",
          submissionKey: "key-e",
          actor: ERIN,
          evidence,
        }),
      );
      expectRefused(document, "INVALID_INPUT", "evidence.1.ref");
    });

    it("allows the same contributor to reuse their own ref", () => {
      const document = apply(
        submitted(activeTeam(), { evidence }),
        claim({
          id: "sub_2",
          submissionKey: "key-2",
          invoiceNo: "INV-2",
          evidence,
        }),
      );
      expectApplied(document);
    });
  });
});

describe("Billing Workspace registry: ATTACH, PUBLISH, ABANDON", () => {
  it("attaches the invoice document once, idempotently", () => {
    const document = apply(
      activeTeam(),
      claim(),
      attachInvoice(),
      attachInvoice(),
    );
    expectApplied(document);
    expect(record(document)?.documentId).toBe("doc-sub_1");
  });

  it("refuses a different document, a missing record and a record no longer publishing", () => {
    expectRefused(
      apply(
        activeTeam(),
        claim(),
        attachInvoice(),
        attachInvoice("sub_1", "other"),
      ),
      "INVALID_STATE",
    );
    expectRefused(apply(activeTeam(), attachInvoice("sub_404")), "NOT_FOUND");
    expectRefused(
      apply(submitted(activeTeam()), attachInvoice("sub_1", "other")),
      "INVALID_STATE",
    );
  });

  it("publishes into review with a SUBMITTED event by the contributor", () => {
    const document = submitted(activeTeam());
    expect(record(document)).toMatchObject({
      phase: "PUBLISHED",
      status: "ISSUED",
      updatedAt: at(12),
      events: [
        {
          at: at(12),
          actor: ALICE,
          action: "SUBMITTED",
          detail: null,
          status: "ISSUED",
        },
      ],
    });
  });

  it("publishing again is a no-op", () => {
    const document = submitted(activeTeam());
    const again = apply(document, publish("sub_1", 30));
    expectApplied(again);
    expect(record(again)).toStrictEqual(record(document));
  });

  it("refuses to publish without an invoice document, a missing or an abandoned record", () => {
    expectRefused(apply(activeTeam(), claim(), publish()), "INVALID_STATE");
    expectRefused(apply(activeTeam(), publish("sub_404")), "NOT_FOUND");
    expectRefused(
      apply(activeTeam(), claim(), attachInvoice(), abandon(), publish()),
      "INVALID_STATE",
    );
  });

  it("abandons a publishing record with its reason; again is a no-op", () => {
    const document = apply(
      activeTeam(),
      claim(),
      abandon(),
      abandon("sub_1", 14),
    );
    expectApplied(document);
    expect(record(document)).toMatchObject({
      phase: "ABANDONED",
      abandonReason: "Invoice actions failed",
      updatedAt: at(13),
    });
  });

  it("refuses to abandon a published or missing record", () => {
    expectRefused(apply(submitted(activeTeam()), abandon()), "INVALID_STATE");
    expectRefused(apply(activeTeam(), abandon("sub_404")), "NOT_FOUND");
  });

  it("refuses an abandon reason over 1000 characters", () => {
    expectRefused(
      apply(
        activeTeam(),
        claim(),
        actions.abandonSubmission({
          id: "sub_1",
          reason: "x".repeat(1001),
          actor: ALICE,
          at: at(13),
        }),
      ),
      "INVALID_INPUT",
      "reason",
    );
  });
});

describe("Billing Workspace registry: SYNC_STATUS", () => {
  const sync = (
    status:
      | "DRAFT"
      | "CANCELLED"
      | "REJECTED"
      | "ACCEPTED"
      | "ISSUED"
      | "PAYMENTCLOSED",
    id = "sub_1",
  ) => actions.syncStatus({ id, status, actor: ALICE, at: at(30) });

  it("repairs the mirror to the invoice document's status", () => {
    const document = apply(submitted(activeTeam()), sync("PAYMENTCLOSED"));
    expectApplied(document);
    expect(record(document)).toMatchObject({
      status: "PAYMENTCLOSED",
      updatedAt: at(30),
    });
  });

  it("is a no-op when the mirror already matches", () => {
    const document = submitted(activeTeam());
    const synced = apply(document, sync("ISSUED"));
    expectApplied(synced);
    expect(record(synced)).toStrictEqual(record(document));
  });

  it("refuses a missing, unpublished or pending record", () => {
    expectRefused(
      apply(activeTeam(), sync("ACCEPTED", "sub_404")),
      "NOT_FOUND",
    );
    expectRefused(
      apply(activeTeam(), claim(), sync("ACCEPTED")),
      "INVALID_STATE",
    );
    const pending = apply(
      submitted(activeTeam()),
      actions.beginTransition({
        id: "sub_1",
        transitionId: "t-1",
        action: "ACCEPT",
        expectStatus: "ISSUED",
        actor: BOB,
        at: at(20),
      }),
    );
    expectRefused(apply(pending, sync("ACCEPTED")), "INVALID_STATE");
  });

  it("refuses DRAFT and CANCELLED", () => {
    const document = submitted(activeTeam());
    expectRefused(apply(document, sync("DRAFT")), "INVALID_INPUT", "status");
    expectRefused(
      apply(document, sync("CANCELLED")),
      "INVALID_INPUT",
      "status",
    );
  });

  // 14 M1: ACCEPTED and REJECTED are decisions; only a COMPLETE or a
  // SETTLE_LATE_TRANSITION, with the decision's own actor, records them.
  it("refuses ACCEPTED and REJECTED, even when the record holds a rejection", () => {
    const document = submitted(activeTeam());
    expectRefused(apply(document, sync("ACCEPTED")), "INVALID_INPUT", "status");
    expectRefused(apply(document, sync("REJECTED")), "INVALID_INPUT", "status");
    const returned = decide(document, "REJECT", BOB, "ISSUED", {
      rejection: RETURN,
    });
    const reinstated = structuredClone(returned);
    reinstated.state.global.submissions[0].status = "ISSUED";
    expectRefused(
      apply(reinstated, sync("REJECTED")),
      "INVALID_INPUT",
      "status",
    );
    // The mirror already there is still a no-op.
    const synced = apply(returned, sync("REJECTED"));
    expectApplied(synced);
    expect(record(synced)?.status).toBe("REJECTED");
  });
});
