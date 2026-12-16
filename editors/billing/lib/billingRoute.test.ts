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
      draft: "d1",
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
    expect(written.draft).not.toContain("d1");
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

  it("keeps the Settings section and People/Policies tab in the URL (15b)", () => {
    expect(
      readBillingRoute({ page: "settings", tab: "policies" }),
    ).toMatchObject({
      page: "Settings",
      settingsTab: "People and access",
      settingsAccessTab: "Policies",
    });
    expect(
      readBillingRoute({ page: "settings", tab: "organization" }),
    ).toMatchObject({
      settingsTab: "Organization",
      settingsAccessTab: "People",
    });
    expect(
      readBillingRoute({ page: "settings", tab: "private-workspace" }),
    ).toMatchObject({
      settingsTab: "Private workspace",
      settingsAccessTab: "People",
    });
    expect(
      readBillingRoute({ page: "settings", tab: "changes" }),
    ).toMatchObject({
      settingsTab: "People and access",
      settingsAccessTab: "Changes",
    });
    expect(
      readBillingRoute({ page: "settings", tab: "role-permissions" }),
    ).toMatchObject({
      settingsTab: "People and access",
      settingsAccessTab: "Role permissions",
    });
    expect(readBillingRoute({ page: "settings", tab: "bogus" })).toMatchObject({
      settingsTab: null,
      settingsAccessTab: "People",
    });
    expect(readBillingRoute({ page: "review", tab: "policies" })).toMatchObject(
      {
        settingsTab: null,
        settingsAccessTab: "People",
        reviewTab: "Waiting for review",
      },
    );

    for (const search of [
      { page: "settings", tab: "policies" },
      { page: "settings", tab: "organization" },
      { page: "settings", tab: "private-workspace" },
      { page: "settings", tab: "people" },
    ]) {
      expect(
        definedSearch(billingRouteSearch(readBillingRoute(search))),
      ).toEqual(search);
    }
  });
});
