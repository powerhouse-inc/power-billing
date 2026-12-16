/**
 * Shared builders for the screen tests: addresses, protocol records, and a
 * mount helper that unmounts every tree after the test.
 */
import { afterEach } from "vitest";
import { BILLING_PROTOCOL_VERSION } from "../../../billing/protocol.js";
import type {
  SubmissionDetail,
  SubmissionSummary,
  Workspace,
} from "../../../billing/protocol.js";
import { mountReact } from "./testDom.js";
import type { FakeElement, MountedTree } from "./testDom.js";

export const ALICE = "0x1111111111111111111111111111111111111111";
export const BOB = "0x2222222222222222222222222222222222222222";
export const CLAIRE = "0x3333333333333333333333333333333333333333";

export const HASH_A = "a".repeat(64);
export const REF_A = `attachment://v1:${HASH_A}`;

export const ORG_ENDPOINT = "https://org.example/graphql/billing-api";

const live = new Set<MountedTree>();

afterEach(() => {
  for (const tree of [...live]) tree.unmount();
});

/** Mounts a React tree that is unmounted after the test, or earlier by hand. */
export function mount(element: Parameters<typeof mountReact>[0]): MountedTree {
  const tree = mountReact(element);
  const unmount = tree.unmount;
  live.add(tree);
  tree.unmount = () => {
    if (!live.delete(tree)) return;
    unmount();
  };
  return tree;
}

export function findButton(
  tree: MountedTree,
  text: string,
  exact = false,
): FakeElement | null {
  return tree.container.findOne(
    (el) =>
      el.tagName === "BUTTON" &&
      (exact ? el.textContent === text : el.textContent.includes(text)),
  );
}

/** The last button whose text contains `text`: the confirm button of an opened panel. */
export function lastButton(
  tree: MountedTree,
  text: string,
): FakeElement | null {
  return (
    tree.container
      .findAll((el) => el.tagName === "BUTTON" && el.textContent.includes(text))
      .at(-1) ?? null
  );
}

export function findByLabel(tree: MountedTree, label: string) {
  return tree.container.findOne(
    (el) => el.getAttribute("aria-label") === label,
  );
}

export function findByRole(tree: MountedTree, role: string) {
  return tree.container.findOne((el) => el.getAttribute("role") === role);
}

export function makeSummary(
  overrides?: Partial<SubmissionSummary>,
): SubmissionSummary {
  return {
    id: "sub-1",
    contributor: { address: ALICE, name: "Alice Chen" },
    invoiceNo: "INV-101",
    issuerName: "Alice Consulting",
    currency: "USD",
    total: 1200,
    status: "ISSUED",
    submittedAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    payAfter: null,
    rejection: null,
    replaces: null,
    replacedBy: null,
    can: [],
    ...overrides,
  };
}

const NO_PARTY = {
  id: null,
  address: null,
  contactInfo: null,
  paymentRouting: null,
  country: null,
};

/** A published invoice of 1,000 USD with one line item and one base-invoice file. */
export function makeDetail(
  overrides?: Partial<SubmissionDetail>,
): SubmissionDetail {
  return {
    ...makeSummary({
      id: "sub-detail-1",
      invoiceNo: "INV-099",
      total: 1000,
      contributor: { address: ALICE, name: "Alice" },
    }),
    documentId: "inv-doc-99",
    invoice: {
      invoiceNo: "INV-099",
      dateIssued: "2026-12-15",
      issuer: { ...NO_PARTY, name: "Alice Consulting" },
      payer: { ...NO_PARTY, name: "Powerhouse" },
      currency: "USD",
      lineItems: [
        {
          id: "line-1",
          description: "Work",
          quantity: 1,
          currency: "USD",
          taxPercent: 0,
          unitPriceTaxExcl: 1000,
          unitPriceTaxIncl: 1000,
          totalPriceTaxExcl: 1000,
          totalPriceTaxIncl: 1000,
          lineItemTag: [],
          receipts: [],
        },
      ],
      totalPriceTaxExcl: 1000,
      totalPriceTaxIncl: 1000,
      baseInvoice: REF_A,
      timeTrackingReport: null,
    },
    evidence: [{ ref: REF_A, kind: "baseInvoice", label: "Invoice-099.pdf" }],
    payments: [],
    history: [],
    ...overrides,
  };
}

/** An active workspace for a contributor with no invoices. */
export function makeWorkspace(overrides?: Partial<Workspace>): Workspace {
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId: "drive-org-1",
    phase: "active",
    me: {
      address: ALICE,
      name: "Alice Chen",
      roles: ["contributor"],
      canBootstrap: false,
    },
    organization: { name: "Powerhouse", active: true },
    directory: null,
    mine: [],
    review: [],
    payments: [],
    serverTime: "2026-12-15T20:00:00.000Z",
    ...overrides,
  };
}
