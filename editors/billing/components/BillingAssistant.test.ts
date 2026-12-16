import { describe, expect, it } from "vitest";
import { submissionToBillingEntry } from "../lib/roleViewModel.js";
import { formatMoney, groupTotalsByCurrency } from "../vocabulary.js";
import {
  answerBillingQuestion,
  suggestedAgentPrompts,
} from "./BillingAssistant.js";
import { makeSummary as makeSub } from "./test-fixtures.js";

describe("vocabulary multi-currency helpers", () => {
  it("formats ISO and non-ISO crypto currencies safely without throwing", () => {
    expect(formatMoney(3250, "USD")).toBe("$3,250.00");
    expect(formatMoney(1250.5, "USDC")).toBe("1,250.50 USDC");
    expect(formatMoney(2.25, "ETH")).toBe("2.25 ETH");
  });

  it("groups totals strictly by currency instead of summing mixed currencies", () => {
    const totals = groupTotalsByCurrency([
      { amount: 1000, currency: "USD" },
      { amount: 500, currency: "EUR" },
      { amount: 2000, currency: "usd" },
    ]);
    expect(totals).toEqual([
      { currency: "USD", amount: 3000, count: 2 },
      { currency: "EUR", amount: 500, count: 1 },
    ]);
  });
});

describe("answerBillingQuestion (local read-only assistant)", () => {
  const entries = [
    submissionToBillingEntry({
      submission: makeSub({
        id: "s1",
        invoiceNo: "INV-101",
        currency: "USD",
        total: 3000,
        status: "ISSUED",
      }),
      organizationName: "Powerhouse",
      scope: "contributor",
    }),
    submissionToBillingEntry({
      submission: makeSub({
        id: "s2",
        invoiceNo: "INV-102",
        currency: "EUR",
        total: 1500,
        status: "PAYMENTSENT",
      }),
      organizationName: "Powerhouse",
      scope: "contributor",
    }),
  ];

  it("summarizes outstanding invoices grouped by currency and returns matching entry keys", () => {
    const reply = answerBillingQuestion(
      "How much is outstanding?",
      entries,
      false,
    );
    expect(reply.answer).toContain("2 invoices");
    expect(reply.answer).toContain("$3,000.00");
    expect(reply.answer).toContain("€1,500.00");
    expect(reply.entryKeys).toEqual([
      "sub:contributor:s1",
      "sub:contributor:s2",
    ]);
  });

  it("looks up an exact invoice number only within the caller's visible entries", () => {
    const found = answerBillingQuestion(
      "What is the status of INV-102?",
      entries,
      false,
    );
    expect(found.answer).toContain("INV-102");
    expect(found.answer.toLowerCase()).toContain("sent");
    expect(found.entryKeys).toEqual(["sub:contributor:s2"]);

    const hidden = answerBillingQuestion("INV-999", entries, false);
    expect(hidden.entryKeys).toEqual([]);
    expect(hidden.answer).toContain("couldn’t find");
  });
});

describe("suggestedAgentPrompts (D13)", () => {
  const none = {
    isContributor: false,
    isReviewer: false,
    isPayments: false,
    isFormerMember: false,
  };

  it("offers a reviewer only prompts about records it can see", () => {
    const reviewer = suggestedAgentPrompts({ ...none, isReviewer: true });
    expect(reviewer).toContain("What needs review?");
    expect(reviewer.join(" ")).not.toMatch(/schedul|draft/i);
  });

  it("offers a payment operator only payment prompts", () => {
    const payments = suggestedAgentPrompts({ ...none, isPayments: true });
    expect(payments).toEqual([
      "Which invoices can I schedule?",
      "Show scheduled payments",
      "Which payments have a problem?",
    ]);
    expect(payments).not.toContain("What needs review?");
  });

  it("offers a former member no draft prompts", () => {
    const former = suggestedAgentPrompts({ ...none, isFormerMember: true });
    expect(former.join(" ")).not.toMatch(/draft/i);
  });

  it.each([
    { roles: {}, prompts: ["Show my private drafts"] },
    {
      roles: { isContributor: true },
      prompts: [
        "How much is outstanding?",
        "Show my private drafts",
        "Which payments need confirmation?",
      ],
    },
    {
      roles: { isContributor: true, isPayments: true },
      prompts: [
        "Which invoices can I schedule?",
        "How much is outstanding?",
        "Show my private drafts",
      ],
    },
    {
      roles: { isReviewer: true, isPayments: true },
      prompts: [
        "What needs review?",
        "Which invoices were returned?",
        "Which invoices can I schedule?",
      ],
    },
  ])("offers exactly $prompts for $roles", ({ roles, prompts }) => {
    expect(suggestedAgentPrompts({ ...none, ...roles })).toEqual(prompts);
  });
});
