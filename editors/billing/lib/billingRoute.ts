/**
 * The Billing page, list tab and open invoice, kept in the URL's query
 * params so Back, Forward, a reload and a deep link land on the same screen.
 *
 * Drive apps navigate through the host: `useSearchParams` and
 * `useSetSearchParams` from `@powerhousedao/reactor-browser` read and write
 * the params through Connect's router (docs: Connect > Load data and
 * navigate in a route, "Link without knowing the routes"), and
 * `setSelectedNode(undefined, { search })` returns from an open drive
 * document to the app with them (Drive apps > Build the drive app).
 */
import type { PaymentsTab, ReviewTab } from "../components/InvoiceRegister.js";
import type { BillingPage } from "../types.js";

export type BillingRouteItem =
  | { kind: "draft"; draftId: string; replacesSubmissionId: string | null }
  | { kind: "submission"; submissionId: string };

export interface BillingRoute {
  /** The page in the URL, or null for the role's default page. */
  page: BillingPage | null;
  reviewTab: ReviewTab;
  paymentsTab: PaymentsTab;
  open: BillingRouteItem | null;
}

/** The query params Billing owns. Every other param is left alone. */
export const BILLING_ROUTE_KEYS = [
  "page",
  "tab",
  "draft",
  "invoice",
  "replaces",
] as const;

const PAGE_SLUGS: Readonly<Record<BillingPage, string>> = {
  "My invoices": "my-invoices",
  Drafts: "drafts",
  Outstanding: "outstanding",
  Receipts: "receipts",
  Review: "review",
  Payments: "payments",
  "Set up": "set-up",
  Settings: "settings",
};

const PAGES_BY_SLUG = new Map(
  (Object.entries(PAGE_SLUGS) as [BillingPage, string][]).map(
    ([page, slug]) => [slug, page],
  ),
);

export const DEFAULT_REVIEW_TAB: ReviewTab = "Waiting for review";
export const DEFAULT_PAYMENTS_TAB: PaymentsTab = "Payment queue";
const DECIDED_TAB = "decided";
const CLOSED_TAB = "closed";

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Reads the Billing route from the current query params. */
export function readBillingRoute(
  search: Readonly<Record<string, string | undefined>>,
): BillingRoute {
  const page = PAGES_BY_SLUG.get(search.page ?? "") ?? null;
  const draftId = nonEmpty(search.draft);
  const submissionId = nonEmpty(search.invoice);
  return {
    page,
    reviewTab:
      page === "Review" && search.tab === DECIDED_TAB
        ? "Decided by you"
        : DEFAULT_REVIEW_TAB,
    paymentsTab:
      page === "Payments" && search.tab === CLOSED_TAB
        ? "Closed"
        : DEFAULT_PAYMENTS_TAB,
    open: draftId
      ? {
          kind: "draft",
          draftId,
          replacesSubmissionId: nonEmpty(search.replaces),
        }
      : submissionId
        ? { kind: "submission", submissionId }
        : null,
  };
}

/**
 * The query params for `route`: every Billing key, with `undefined` for the
 * ones to remove, so it can be merged into the current params.
 */
export function billingRouteSearch(
  route: BillingRoute,
): Record<(typeof BILLING_ROUTE_KEYS)[number], string | undefined> {
  const tab =
    route.page === "Review" && route.reviewTab === "Decided by you"
      ? DECIDED_TAB
      : route.page === "Payments" && route.paymentsTab === "Closed"
        ? CLOSED_TAB
        : undefined;
  return {
    page: route.page ? PAGE_SLUGS[route.page] : undefined,
    tab,
    draft: route.open?.kind === "draft" ? route.open.draftId : undefined,
    invoice:
      route.open?.kind === "submission" ? route.open.submissionId : undefined,
    replaces:
      route.open?.kind === "draft"
        ? (route.open.replacesSubmissionId ?? undefined)
        : undefined,
  };
}

/** Only the params with a value: the `search` a node opens with. */
export function definedSearch(
  search: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(search)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}
