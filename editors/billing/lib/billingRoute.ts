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
import type { AccessTab } from "../components/AccessView.js";
import type { PaymentsTab, ReviewTab } from "../components/InvoiceRegister.js";
import type { SettingsTab } from "../components/SettingsView.js";
import type { BillingPage } from "../types.js";

export type BillingRouteItem =
  | { kind: "draft"; draftId: string; replacesSubmissionId: string | null }
  | { kind: "submission"; submissionId: string };

export interface BillingRoute {
  /** The page in the URL, or null for the role's default page. */
  page: BillingPage | null;
  reviewTab: ReviewTab;
  paymentsTab: PaymentsTab;
  /** The Settings section in the URL, or null for its default section. */
  settingsTab: SettingsTab | null;
  /** The People and access tab within Settings. */
  settingsAccessTab: AccessTab;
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
export const DEFAULT_SETTINGS_ACCESS_TAB: AccessTab = "People";
const DECIDED_TAB = "decided";
const CLOSED_TAB = "closed";
const PAID_TAB = "paid";
const PRIVATE_WORKSPACE_TAB = "private-workspace";
const ORGANIZATION_TAB = "organization";
const PEOPLE_TAB = "people";
const POLICIES_TAB = "policies";
const CHANGES_TAB = "changes";
const ROLE_PERMISSIONS_TAB = "role-permissions";

const HANDLE_PREFIX = "h-";
const DRAFT_HANDLES_STORAGE_KEY = "ph-billing:draft-route-handles:v1";

/**
 * Device/session-local opaque route handles so raw private draft document ids
 * never appear in URL query strings or same-origin Referer headers (L2).
 */
const memoryHandleToDraft = new Map<string, string>();
const memoryDraftToHandle = new Map<string, string>();

function sessionHandleStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function loadStoredHandles(): Record<string, string> {
  const storage = sessionHandleStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(DRAFT_HANDLES_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && k.startsWith(HANDLE_PREFIX) && v.trim()) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveStoredHandles(entries: Record<string, string>): void {
  const storage = sessionHandleStorage();
  if (!storage) return;
  try {
    storage.setItem(DRAFT_HANDLES_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage full or disabled: memory map still works for this tab.
  }
}

function newOpaqueHandle(): string {
  const bytes = new Uint8Array(12);
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return (
    HANDLE_PREFIX +
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  );
}

function handleForDraftId(draftId: string): string {
  const cached = memoryDraftToHandle.get(draftId);
  if (cached) return cached;
  const stored = loadStoredHandles();
  for (const [handle, id] of Object.entries(stored)) {
    memoryHandleToDraft.set(handle, id);
    memoryDraftToHandle.set(id, handle);
    if (id === draftId) return handle;
  }
  const handle = newOpaqueHandle();
  memoryHandleToDraft.set(handle, draftId);
  memoryDraftToHandle.set(draftId, handle);
  stored[handle] = draftId;
  saveStoredHandles(stored);
  return handle;
}

function draftIdFromParam(param: string | null): string | null {
  if (param === null) return null;
  const cached = memoryHandleToDraft.get(param);
  if (cached) return cached;
  const stored = loadStoredHandles();
  for (const [handle, id] of Object.entries(stored)) {
    memoryHandleToDraft.set(handle, id);
    memoryDraftToHandle.set(id, handle);
  }
  const resolved = memoryHandleToDraft.get(param);
  if (resolved) return resolved;
  // An unrecognized opaque handle cannot be resolved to a real draft id.
  if (param.startsWith(HANDLE_PREFIX)) return null;
  return param;
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function readSettingsTab(tab: string | undefined): {
  settingsTab: SettingsTab | null;
  settingsAccessTab: AccessTab;
} {
  switch (tab) {
    case PRIVATE_WORKSPACE_TAB:
      return {
        settingsTab: "Private workspace",
        settingsAccessTab: DEFAULT_SETTINGS_ACCESS_TAB,
      };
    case ORGANIZATION_TAB:
      return {
        settingsTab: "Organization",
        settingsAccessTab: DEFAULT_SETTINGS_ACCESS_TAB,
      };
    case PEOPLE_TAB:
      return { settingsTab: "People and access", settingsAccessTab: "People" };
    case POLICIES_TAB:
      return {
        settingsTab: "People and access",
        settingsAccessTab: "Policies",
      };
    case CHANGES_TAB:
      return { settingsTab: "People and access", settingsAccessTab: "Changes" };
    case ROLE_PERMISSIONS_TAB:
      return {
        settingsTab: "People and access",
        settingsAccessTab: "Role permissions",
      };
    default:
      return {
        settingsTab: null,
        settingsAccessTab: DEFAULT_SETTINGS_ACCESS_TAB,
      };
  }
}

function settingsTabSlug(route: BillingRoute): string | undefined {
  if (route.page !== "Settings" || !route.settingsTab) return undefined;
  if (route.settingsTab === "People and access") {
    switch (route.settingsAccessTab) {
      case "People":
        return PEOPLE_TAB;
      case "Policies":
        return POLICIES_TAB;
      case "Changes":
        return CHANGES_TAB;
      case "Role permissions":
        return ROLE_PERMISSIONS_TAB;
    }
  }
  return route.settingsTab === "Private workspace"
    ? PRIVATE_WORKSPACE_TAB
    : ORGANIZATION_TAB;
}

/** Reads the Billing route from the current query params. */
export function readBillingRoute(
  search: Readonly<Record<string, string | undefined>>,
): BillingRoute {
  const page = PAGES_BY_SLUG.get(search.page ?? "") ?? null;
  const draftId = draftIdFromParam(nonEmpty(search.draft));
  const submissionId = nonEmpty(search.invoice);
  const settings =
    page === "Settings"
      ? readSettingsTab(search.tab)
      : {
          settingsTab: null,
          settingsAccessTab: DEFAULT_SETTINGS_ACCESS_TAB,
        };
  return {
    page,
    reviewTab:
      page === "Review" && search.tab === DECIDED_TAB
        ? "Decided by you"
        : DEFAULT_REVIEW_TAB,
    paymentsTab:
      page !== "Payments"
        ? DEFAULT_PAYMENTS_TAB
        : search.tab === CLOSED_TAB
          ? "Closed"
          : search.tab === PAID_TAB
            ? "Paid"
            : DEFAULT_PAYMENTS_TAB,
    settingsTab: settings.settingsTab,
    settingsAccessTab: settings.settingsAccessTab,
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
        : route.page === "Payments" && route.paymentsTab === "Paid"
          ? PAID_TAB
          : settingsTabSlug(route);
  return {
    page: route.page ? PAGE_SLUGS[route.page] : undefined,
    tab,
    draft:
      route.open?.kind === "draft"
        ? handleForDraftId(route.open.draftId)
        : undefined,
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
