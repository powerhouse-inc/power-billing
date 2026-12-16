/** Fixes from review A (2026-12-15): each test reproduced the finding first. */
import { describe, expect, it } from "vitest";
import {
  ALICE,
  BOB,
  PAYER,
  REVIEWER,
  activeTeam,
  advance,
  code,
  ok,
  submitCommand,
  lineItem,
} from "./harness.js";

const wallet = (w: Record<string, unknown>) => ({
  issuer: {
    name: "Alice Consulting",
    paymentRouting: { wallet: { chainName: "Base", chainId: "8453", ...w } },
  },
});

async function paid(total = 5000, item: Record<string, unknown> = {}) {
  const t = await activeTeam();
  const id = ok(
    await t.command(
      ALICE,
      submitCommand("draft:1", {
        lineItems: [
          lineItem({ quantity: 1, unitPriceTaxExcl: total, ...item }),
        ],
      }),
    ),
  ).submission!.id;
  ok(await t.command(REVIEWER, { type: "accept", submissionId: id }));
  const paymentId = ok(
    await t.command(PAYER, {
      type: "schedulePayment",
      submissionId: id,
      processorRef: "x",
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
  return { ...t, id, paymentId };
}

describe("review A fixes", () => {
  it("P3: invisible and bidi characters are stripped, and invoice numbers compare normalized", async () => {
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

  it("rejects a shortfall even at the largest supported total", async () => {
    const t = await paid(1e12);
    const receipt = {
      type: "confirmReceipt",
      submissionId: t.id,
      paymentId: t.paymentId,
    };
    expect(
      code(await t.command(ALICE, { ...receipt, amount: 1e12 - 100 })),
    ).toBe("INVALID_INPUT");
    ok(await t.command(ALICE, { ...receipt, amount: 1e12 }));
  });

  it("accepts the true total typed against a float-noisy computed total", async () => {
    const t = await paid(100, { taxPercent: 10 });
    // Invoice v1 sums unrounded floats (invoice-ldrzLByD.mjs:895-902): 100 at
    // 10% tax is stored as 110.00000000000001. v2 cleans it; v1 invoices remain.
    const { id: documentId } =
      t.documents.documentsOfType("powerhouse/invoice")[0];
    t.documents.tamperInvoice(documentId, (state) => {
      state.totalPriceTaxIncl = 100 * 1.1;
    });
    const receipt = {
      type: "confirmReceipt",
      submissionId: t.id,
      paymentId: t.paymentId,
    };
    const short = await t.command(ALICE, { ...receipt, amount: 109.99 });
    expect(short).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "amount" },
    });
    // The message shows the total as the contributor would type it.
    expect(JSON.stringify(short)).toContain("(110 USD)");
    ok(await t.command(ALICE, { ...receipt, amount: 110 }));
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

  it("validates the calendar day before timezone conversion", async () => {
    const t = await activeTeam();
    const submissionId = ok(await t.command(ALICE, submitCommand())).submission!
      .id;
    const accept = (payAfter: string) =>
      t.command(REVIEWER, { type: "accept", submissionId, payAfter });
    expect(await accept("2027-02-29")).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "payAfter" },
    });
    ok(await accept("2028-02-29T23:30:00-03:00"));
  });

  it("P4: receipt must confirm the invoice total", async () => {
    const t = await paid();
    const wrong = await t.command(ALICE, {
      type: "confirmReceipt",
      submissionId: t.id,
      paymentId: t.paymentId,
      amount: 0.01,
    });
    expect(wrong).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "amount" },
    });
    expect(ok(await t.workspace(ALICE)).mine[0]?.status).toBe("PAYMENTSENT");
    ok(
      await t.command(ALICE, {
        type: "confirmReceipt",
        submissionId: t.id,
        paymentId: t.paymentId,
        amount: 5000,
      }),
    );
  });

  it("queue flood: live submissions per contributor are capped and queues list oldest first", async () => {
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

  it("P5: a returned invoice number comes back only as its linked correction", async () => {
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

  it("wallet: the RPC URL is not published and the address must be a wallet", async () => {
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
