import { describe, expect, it } from "vitest";
import {
  billingRouteSearch,
  definedSearch,
  readBillingRoute,
} from "./billingRoute.js";

describe("Billing route in the URL (C10)", () => {
  it("reads the page, tab and open invoice, and ignores unknown values", () => {
    expect(readBillingRoute({})).toEqual({
      page: null,
      reviewTab: "Waiting for review",
      paymentsTab: "Payment queue",
      open: null,
    });
    expect(
      readBillingRoute({ page: "review", tab: "decided", invoice: "s1" }),
    ).toEqual({
      page: "Review",
      reviewTab: "Decided by you",
      paymentsTab: "Payment queue",
      open: { kind: "submission", submissionId: "s1" },
    });
    expect(
      readBillingRoute({ page: "payments", tab: "closed", draft: "d1" }),
    ).toMatchObject({
      page: "Payments",
      paymentsTab: "Closed",
      open: { kind: "draft", draftId: "d1", replacesSubmissionId: null },
    });
    // A tab only counts on its own page; an unknown page is the default.
    expect(readBillingRoute({ page: "nope", tab: "decided" })).toMatchObject({
      page: null,
      reviewTab: "Waiting for review",
    });
    expect(
      readBillingRoute({ draft: " d2 ", replaces: "s9", invoice: "s1" }).open,
    ).toEqual({ kind: "draft", draftId: "d2", replacesSubmissionId: "s9" });
    expect(readBillingRoute({ draft: "  " }).open).toBeNull();
  });

  it("writes every Billing key, removing the ones not in use, and round-trips", () => {
    const route = readBillingRoute({
      page: "set-up",
      draft: "d1",
      replaces: "s0",
    });
    expect(billingRouteSearch(route)).toEqual({
      page: "set-up",
      tab: undefined,
      draft: "d1",
      invoice: undefined,
      replaces: "s0",
    });
    for (const search of [
      { page: "review", tab: "decided", invoice: "s1" },
      { page: "payments", tab: "closed" },
      { page: "my-invoices" },
      { page: "settings" },
      { page: "drafts" },
      { page: "outstanding" },
      { page: "receipts" },
    ]) {
      expect(
        definedSearch(billingRouteSearch(readBillingRoute(search))),
      ).toEqual(search);
    }
    expect(
      billingRouteSearch({
        page: null,
        reviewTab: "Decided by you",
        paymentsTab: "Closed",
        open: null,
      }),
    ).toEqual({
      page: undefined,
      tab: undefined,
      draft: undefined,
      invoice: undefined,
      replaces: undefined,
    });
  });
});
