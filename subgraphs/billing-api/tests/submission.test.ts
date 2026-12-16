import { describe, expect, it } from "vitest";
import {
  advance,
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

const wallet = (w: Record<string, unknown>) => ({
  issuer: {
    name: "Alice Consulting",
    paymentRouting: { wallet: { chainName: "Base", chainId: "8453", ...w } },
  },
});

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

  it("carries fractional quantities and prices across the typed schema both ways", async () => {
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
    for (const who of [ADMIN, BOB, OPERATOR]) {
      expect(
        code(await t.command(who, { type: "getSubmission", submissionId: id })),
        who,
      ).toBe("NOT_FOUND");
    }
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

  it("refuses invalid input at its field path and stores nothing", async () => {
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
    expect(ok(await t.workspace(ALICE)).mine).toEqual([]);
  });

  // Regression for finding P3 (review 2026-12-15).
  it("strips invisible and bidi characters, and compares invoice numbers normalized", async () => {
    const t = await activeTeam();
    const id = ok(await t.command(ALICE, submitCommand("k:1"))).submission!.id;
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: id,
        reason: "fraud",
        final: true,
      }),
    );
    expect(
      code(
        await t.command(ALICE, submitCommand("k:2", { invoiceNo: "INV-005​" })),
      ),
    ).toBe("DUPLICATE_INVOICE");
    expect(
      code(
        await t.command(
          ALICE,
          submitCommand("k:3", { invoiceNo: "ＩＮＶ-005" }),
        ),
      ),
    ).toBe("DUPLICATE_INVOICE");
    const bidi = ok(
      await t.command(
        BOB,
        submitCommand("k:4", {
          lineItems: [lineItem({ description: "Fee ‮0005‬" })],
        }),
      ),
    );
    expect(bidi.submission!.invoice.lineItems[0].description).toBe("Fee 0005");
  });

  it("refuses totals outside the receipt range before reserving the number", async () => {
    const t = await activeTeam();
    for (const quantity of [1, 2]) {
      const lineItems = [
        lineItem({ quantity, unitPriceTaxExcl: quantity === 1 ? 0 : 1e12 }),
      ];
      expect(
        await t.command(ALICE, submitCommand("draft:1", { lineItems })),
      ).toMatchObject({
        ok: false,
        error: { code: "INVALID_INPUT", field: "invoice.lineItems" },
      });
    }
    ok(await t.command(ALICE, submitCommand("draft:1")));
  });

  it("caps live submissions per contributor and lists the review queue oldest first", async () => {
    const t = await activeTeam(undefined, undefined, {
      maxIssuedPerContributor: 2,
    });
    const first = ok(await t.command(ALICE, submitCommand("a:1"))).submission!
      .id;
    advance(1000);
    ok(await t.command(BOB, submitCommand("b:1", { invoiceNo: "B-1" })));
    ok(await t.command(BOB, submitCommand("b:2", { invoiceNo: "B-2" })));
    expect(
      code(await t.command(BOB, submitCommand("b:3", { invoiceNo: "B-3" }))),
    ).toBe("LIMIT_REACHED");
    expect(ok(await t.workspace(REVIEWER)).review[0]?.id).toBe(first);
  });

  // Regression for finding P5 (review 2026-12-15).
  it("takes a returned invoice number back only as its linked correction", async () => {
    const t = await activeTeam();
    const id = ok(await t.command(ALICE, submitCommand("k:1"))).submission!.id;
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: id,
        reason: "fix",
        final: false,
      }),
    );
    expect(
      code(
        await t.command(ALICE, submitCommand("k:2", { dateDue: "2027-01-02" })),
      ),
    ).toBe("DUPLICATE_INVOICE");
    const correction = ok(
      await t.command(
        ALICE,
        // ADR 0007: a correction keeps the invoice number (was "INV-005b").
        submitCommand("k:3", { dateDue: "2027-01-05" }, { replaces: id }),
      ),
    ).submission!.id;
    // The replaced number cannot start a second payable chain either.
    expect(
      code(
        await t.command(ALICE, submitCommand("k:4", { dateDue: "2027-01-03" })),
      ),
    ).toBe("DUPLICATE_INVOICE");
    expect(ok(await t.workspace(REVIEWER)).review).toHaveLength(1);
    // Once the correction is finally rejected, the number stays closed.
    ok(
      await t.command(REVIEWER, {
        type: "reject",
        submissionId: correction,
        reason: "no",
        final: true,
      }),
    );
    expect(
      code(
        await t.command(ALICE, submitCommand("k:5", { dateDue: "2027-01-04" })),
      ),
    ).toBe("DUPLICATE_INVOICE");
  });

  it("publishes no wallet RPC URL and requires a wallet address", async () => {
    const t = await activeTeam();
    const out = ok(
      await t.command(
        ALICE,
        submitCommand(
          "k:1",
          wallet({ rpc: "https://rpc.example/v2/SECRET", address: ALICE }),
        ),
      ),
    );
    // 14 M3: the client never sends it and the typed schema has no field.
    expect(out.submission!.invoice.issuer.paymentRouting?.wallet).toEqual({
      chainName: "Base",
      chainId: "8453",
      address: ALICE,
    });
    expect(JSON.stringify(out.submission)).not.toContain("SECRET");
    const bad = await t.command(
      ALICE,
      submitCommand("k:2", wallet({ address: "not-a-wallet" })),
    );
    expect(bad).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        field: "invoice.issuer.paymentRouting.wallet.address",
      },
    });
  });
});
