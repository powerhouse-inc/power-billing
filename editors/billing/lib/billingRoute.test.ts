import { describe, expect, it } from "vitest";
import {
  billingRouteSearch,
  definedSearch,
  readBillingRoute,
} from "./billingRoute.js";

describe("Billing route in the URL", () => {
  it("reads the page, tab and open invoice, and ignores unknown values", () => {
    expect(readBillingRoute({})).toEqual({
      page: null,
      reviewTab: "Waiting for review",
      paymentsTab: "Payment queue",
      settingsTab: null,
      settingsAccessTab: "People",
      open: null,
    });
    expect(
      readBillingRoute({ page: "review", tab: "decided", invoice: "s1" }),
    ).toEqual({
      page: "Review",
      reviewTab: "Decided by you",
      paymentsTab: "Payment queue",
      settingsTab: null,
      settingsAccessTab: "People",
      open: { kind: "submission", submissionId: "s1" },
    });
    expect(
      readBillingRoute({ page: "payments", tab: "closed", draft: "d1" }),
    ).toMatchObject({
      page: "Payments",
      paymentsTab: "Closed",
      open: { kind: "draft", draftId: "d1", replacesSubmissionId: null },
    });
    expect(readBillingRoute({ page: "payments", tab: "paid" })).toMatchObject({
      page: "Payments",
      paymentsTab: "Paid",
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

  it("writes every Billing key, uses an opaque local handle for private drafts, and round-trips (L2)", () => {
    const route = readBillingRoute({
      page: "set-up",
      // Not hex: a random hex handle can never contain it by chance.
      draft: "draft-xyz",
      replaces: "s0",
    });
    const written = billingRouteSearch(route);
    expect(written).toEqual({
      page: "set-up",
      tab: undefined,
      draft: expect.stringMatching(/^h-[0-9a-f]+$/) as unknown,
      invoice: undefined,
      replaces: "s0",
    });
    expect(written.draft).not.toContain("draft-xyz");
    expect(readBillingRoute(written)).toEqual(route);
    // An unrecognized opaque handle never resolves to a raw draft id.
    expect(readBillingRoute({ draft: "h-unknownhandle" }).open).toBeNull();
    for (const search of [
      { page: "review", tab: "decided", invoice: "s1" },
      { page: "payments", tab: "closed" },
      { page: "payments", tab: "paid" },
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
        settingsTab: null,
        settingsAccessTab: "People",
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

  it.each([
    [{ page: "settings", tab: "policies" }, "People and access", "Policies"],
    [{ page: "settings", tab: "organization" }, "Organization", "People"],
    [
      { page: "settings", tab: "private-workspace" },
      "Private workspace",
      "People",
    ],
    [{ page: "settings", tab: "changes" }, "People and access", "Changes"],
    [
      { page: "settings", tab: "role-permissions" },
      "People and access",
      "Role permissions",
    ],
    [{ page: "settings", tab: "bogus" }, null, "People"],
  ])(
    "reads the Settings section and People/Policies tab from %o",
    (search, settingsTab, settingsAccessTab) => {
      expect(readBillingRoute(search)).toMatchObject({
        settingsTab,
        settingsAccessTab,
      });
    },
  );

  it("ignores a Settings tab on another page", () => {
    expect(readBillingRoute({ page: "review", tab: "policies" })).toMatchObject(
      {
        settingsTab: null,
        settingsAccessTab: "People",
        reviewTab: "Waiting for review",
      },
    );
  });

  it.each([
    { page: "settings", tab: "policies" },
    { page: "settings", tab: "organization" },
    { page: "settings", tab: "private-workspace" },
    { page: "settings", tab: "people" },
  ])("round-trips the Settings URL %o", (search) => {
    expect(definedSearch(billingRouteSearch(readBillingRoute(search)))).toEqual(
      search,
    );
  });
});
