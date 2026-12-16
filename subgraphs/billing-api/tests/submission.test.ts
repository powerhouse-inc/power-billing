import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  BOB,
  OPERATOR,
  OTHER_DRIVE,
  PAYER,
  REF,
  REVIEWER,
  activeTeam,
  code,
  ok,
  setup,
  submitCommand,
  lineItem,
} from "./harness.js";

describe("billing API: submit", () => {
  it("publishes a sanitized copy issued and priced by the invoice model", async () => {
    const t = await activeTeam();
    const out = ok(await t.command(ALICE, submitCommand()));
    const s = out.submission!;
    expect(out.duplicate).toBe(false);
    expect(s).toMatchObject({
      contributor: { address: ALICE, name: "Alice" },
      invoiceNo: "INV-005",
      currency: "USD",
      status: "ISSUED",
      total: 5000,
      replaces: null,
      can: [],
    });
    expect(s.invoice.totalPriceTaxIncl).toBe(5000);
    expect(s.invoice.lineItems[0]).toMatchObject({
      unitPriceTaxIncl: 500,
      totalPriceTaxExcl: 5000,
      receipts: [REF(2)],
    });
    expect(s.invoice.baseInvoice).toBe(REF(1));
    expect(s.invoice.timeTrackingReport).toBeNull();
    expect(s.payments).toEqual([]);
    expect(s.history).toMatchObject([
      { action: "SUBMITTED", actor: ALICE, status: "ISSUED" },
    ]);
    const json = JSON.stringify(s);
    for (const secret of [
      "PRIVATE NOTE",
      "alice.example",
      "privateUrl",
      "secret",
      REF(9),
      REF(8),
      REF(7),
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  it("fractional quantities and prices cross the typed schema both ways", async () => {
    const t = await activeTeam();
    const out = ok(
      await t.command(
        ALICE,
        submitCommand("k-frac", {
          lineItems: [lineItem({ quantity: 1.5, unitPriceTaxExcl: 12.34 })],
        }),
      ),
    ).submission!;
    expect(out.invoice.lineItems[0]).toMatchObject({
      quantity: 1.5,
      unitPriceTaxExcl: 12.34,
    });
    expect(Number.isInteger(out.total)).toBe(false);
  });

  it("shows the submission to its owner and the review queue only", async () => {
    const t = await activeTeam();
    const id = ok(await t.command(ALICE, submitCommand())).submission!.id;
    expect(ok(await t.workspace(ALICE)).mine.map((s) => s.id)).toEqual([id]);
    const rita = ok(await t.workspace(REVIEWER));
    expect(rita.review.map((s) => [s.id, s.can])).toEqual([
      [id, ["accept", "reject"]],
    ]);
    expect(rita.mine).toEqual([]);
    const bob = ok(await t.workspace(BOB));
    expect([...bob.mine, ...bob.review, ...bob.payments]).toEqual([]);
    // Administrator access alone gives no invoice access.
    const admin = ok(await t.workspace(ADMIN));
    expect([...admin.mine, ...admin.review, ...admin.payments]).toEqual([]);
    expect(
      code(await t.command(ADMIN, { type: "getSubmission", submissionId: id })),
    ).toBe("NOT_FOUND");
    expect(
      code(await t.command(BOB, { type: "getSubmission", submissionId: id })),
    ).toBe("NOT_FOUND");
    expect(
      code(
        await t.command(OPERATOR, { type: "getSubmission", submissionId: id }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      ok(await t.command(REVIEWER, { type: "getSubmission", submissionId: id }))
        .submission?.id,
    ).toBe(id);
  });

  it("never serves a submission through another drive", async () => {
    const t = await activeTeam();
    const id = ok(await t.command(ALICE, submitCommand())).submission!.id;
    ok(
      await t.command(
        OPERATOR,
        {
          type: "bootstrap",
          name: "Other",
          admin: { name: "Ada", address: ADMIN },
        },
        OTHER_DRIVE,
      ),
    );
    expect(
      code(
        await t.command(
          ALICE,
          { type: "getSubmission", submissionId: id },
          OTHER_DRIVE,
        ),
      ),
    ).toBe("NOT_FOUND");
  });

  it("accepts submissions only from contributors of an active workspace", async () => {
    const t = await activeTeam();
    expect(code(await t.command(ADMIN, submitCommand()))).toBe("FORBIDDEN");
    expect(code(await t.command(PAYER, submitCommand()))).toBe("FORBIDDEN");
    const s = setup();
    ok(
      await s.command(OPERATOR, {
        type: "bootstrap",
        name: "Acme",
        admin: { name: "Ada", address: ADMIN },
      }),
    );
    ok(
      await s.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          active: false,
          revision: 1,
          members: [
            { address: ADMIN, name: "Ada", roles: ["admin", "contributor"] },
          ],
        },
      }),
    );
    expect(code(await s.command(ADMIN, submitCommand()))).toBe("NOT_ACTIVE");
  });

  it("is idempotent on the submission key", async () => {
    const t = await activeTeam();
    const first = ok(await t.command(ALICE, submitCommand("k1")));
    const again = ok(await t.command(ALICE, submitCommand("k1")));
    expect(again.duplicate).toBe(true);
    expect(again.submission?.id).toBe(first.submission?.id);
    expect(
      code(
        await t.command(ALICE, submitCommand("k1", { dateDue: "2027-01-31" })),
      ),
    ).toBe("IDEMPOTENCY_CONFLICT");
    expect(ok(await t.workspace(ALICE)).mine).toHaveLength(1);
  });

  it("refuses a second live submission with the same invoice number", async () => {
    const t = await activeTeam();
    ok(await t.command(ALICE, submitCommand("k1")));
    expect(
      code(
        await t.command(ALICE, submitCommand("k2", { invoiceNo: " inv-005 " })),
      ),
    ).toBe("DUPLICATE_INVOICE");
    // Invoice numbers may repeat across contributors.
    ok(await t.command(BOB, submitCommand("k1")));
  });

  it("validates input and lets the model refuse an unissuable invoice", async () => {
    const t = await activeTeam();
    const bad = await t.command(
      ALICE,
      submitCommand("k1", {
        lineItems: [lineItem({ description: "x", quantity: -1 })],
      }),
    );
    expect(bad).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "invoice.lineItems.0.quantity" },
    });
    const evidence = await t.command(ALICE, {
      ...submitCommand("k1"),
      evidence: [
        { ref: REF(1), kind: "receipt", lineItemId: "nope", label: "x" },
      ],
    });
    expect(evidence).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "evidence.0.lineItemId" },
    });
    const stablecoin = await t.command(
      ALICE,
      submitCommand("k1", {
        currency: "USDC",
        lineItems: [lineItem({ description: "x", currency: "USDC" })],
      }),
    );
    expect(code(stablecoin)).toBe("INVALID_STATE");
    expect(ok(await t.workspace(ALICE)).mine).toEqual([]);
  });
});
