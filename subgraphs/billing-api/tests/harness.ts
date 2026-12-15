/**
 * Test harness: the billing API's two resolvers, a fake host permission
 * service and real (in-memory PGlite) storage. Tests observe effects only
 * through later resolver calls.
 */
import { createTestRelationalDb } from "@powerhousedao/shared/processors/testing";
import type { IRelationalDb } from "@powerhousedao/shared/processors";
import {
  decodeBillingResult,
  type BillingResult,
  type Command,
  type CommandOutput,
  type Workspace,
} from "../../../billing/protocol.js";
import {
  createBillingApi,
  type BillingApiOptions,
  type BillingHost,
  type BillingRequest,
} from "../api.js";
import { testBillingSigner } from "./billing-signer.js";
import {
  createFakeBillingDocuments,
  type FakeBillingDocuments,
} from "./fake-documents.js";

export const DRIVE = "drive-1";
export const DRIVE_SLUG = "acme-billing";
export const OTHER_DRIVE = "drive-2";

export const wallet = (n: number) => "0x" + n.toString(16).padStart(40, "0");
export const OPERATOR = wallet(0xaa);
export const ADMIN = wallet(1);
export const ALICE = wallet(2);
export const BOB = wallet(3);
export const REVIEWER = wallet(4);
export const PAYER = wallet(5);
export const STRANGER = wallet(6);

export type FakeHost = BillingHost & {
  readers: Map<string, Set<string>>;
  admins: Set<string>;
  policy: string;
  hasPermissionService: boolean;
};

/** Drives by canonical id; a slug resolves to drive-1. Readers per drive. */
export function fakeHost(): FakeHost {
  const readers = new Map<string, Set<string>>([
    [DRIVE, new Set([ADMIN, ALICE, BOB, REVIEWER, PAYER, OPERATOR])],
    [OTHER_DRIVE, new Set([ADMIN, ALICE, BOB, REVIEWER, PAYER, OPERATOR])],
  ]);
  const admins = new Set([OPERATOR]);
  const canonical = (id: string) =>
    id === DRIVE_SLUG ? DRIVE : readers.has(id) || id === "note-1" ? id : null;
  const caller = (r: BillingRequest) => r.user?.address?.toLowerCase();
  const host: FakeHost = {
    readers,
    admins,
    policy: "DOCUMENT_PERMISSIONS",
    hasPermissionService: true,
    assertCanRead(id, request) {
      const doc = canonical(id);
      const who = caller(request);
      if (who && admins.has(who)) return Promise.resolve();
      if (!doc || !who || !(readers.get(doc)?.has(who) ?? id === "note-1")) {
        return Promise.reject(new Error("Forbidden"));
      }
      return Promise.resolve();
    },
    resolveCanonicalDocumentId(id) {
      const doc = canonical(id);
      return doc
        ? Promise.resolve(doc)
        : Promise.reject(new Error("Forbidden"));
    },
    isListedAdmin: (request) => admins.has(caller(request) ?? ""),
    documentType: (id) =>
      Promise.resolve(
        id === "note-1" ? "bai/knowledge-note" : "powerhouse/document-drive",
      ),
  };
  return host;
}

export const as = (address?: string): BillingRequest =>
  address ? { user: { address } } : {};

let clock = Date.parse("2026-12-01T10:00:00.000Z");
export const nowIso = () => new Date(clock).toISOString();
export const advance = (ms: number) => {
  clock += ms;
};

/** Pairs each test DB with its fake document store so `setup(t.db)` simulates a restart. */
const documentsByDb = new WeakMap<IRelationalDb, FakeBillingDocuments>();

export function setup(
  db?: IRelationalDb,
  options: Omit<BillingApiOptions, "now"> = {},
  documents?: FakeBillingDocuments,
) {
  const database = db ?? createTestRelationalDb();
  let docs = documents ?? documentsByDb.get(database);
  if (!docs) {
    docs = createFakeBillingDocuments(database);
    documentsByDb.set(database, docs);
  }
  const host = fakeHost();
  const api = createBillingApi(docs, database, {
    // The billing signing key K (design 07 A12); a test may pass undefined.
    loadSigner: testBillingSigner,
    ...options,
    now: () => new Date(clock),
  });
  // A query: the fake refuses its writes, as Switchboard does (07c SM2).
  const workspace = async (who: string | undefined, driveId = DRIVE) => {
    const request = as(who);
    docs.markQuery(request);
    return decodeBillingResult<Workspace>(
      await api.workspace({ driveId }, request, host),
    );
  };
  const command = async (
    who: string | undefined,
    cmd: Command | Record<string, unknown>,
    driveId = DRIVE,
  ) =>
    decodeBillingResult<CommandOutput>(
      await api.command(
        { driveId, command: JSON.stringify(cmd) },
        as(who),
        host,
      ),
    );
  return { db: database, documents: docs, host, api, workspace, command };
}

export function ok<T>(result: BillingResult<T>): T {
  if (!result.ok)
    throw new Error(
      `expected ok, got ${result.error.code}: ${result.error.message}`,
    );
  return result.data;
}

export function code<T>(result: BillingResult<T>): string {
  return result.ok ? "OK" : result.error.code;
}

export const TEAM = [
  { address: ADMIN, name: "Ada Admin", roles: ["admin"] },
  { address: ALICE, name: "Alice", roles: ["contributor"] },
  { address: BOB, name: "Bob", roles: ["contributor"] },
  {
    address: REVIEWER,
    name: "Rita Reviewer",
    roles: ["reviewer", "contributor"],
  },
  { address: PAYER, name: "Paul Payer", roles: ["payments", "reviewer"] },
] as const;

/** Bootstrapped and activated drive with TEAM. */
export async function activeTeam(
  db?: IRelationalDb,
  driveId = DRIVE,
  options: Omit<BillingApiOptions, "now"> = {},
) {
  const t = setup(db, options);
  ok(
    await t.command(
      OPERATOR,
      {
        type: "bootstrap",
        name: "Acme",
        admin: { name: "Ada Admin", address: ADMIN },
      },
      driveId,
    ),
  );
  ok(
    await t.command(
      ADMIN,
      {
        type: "saveDirectory",
        directory: { name: "Acme", members: TEAM, active: true, revision: 1 },
      },
      driveId,
    ),
  );
  return t;
}

export const REF = (n: number) =>
  `attachment://v1:${n.toString(16).padStart(64, "0")}`;

/** A private invoice as the client holds it, including fields that must not be published. */
export function privateInvoice(overrides: Record<string, unknown> = {}) {
  return {
    invoiceNo: "INV-005",
    status: "DRAFT",
    dateIssued: "2026-12-01",
    dateDue: "2026-12-31",
    currency: "usd",
    notes: "PRIVATE NOTE: negotiate later",
    issuer: {
      name: "Alice Consulting",
      id: { taxId: "T-1", corpRegId: null },
      address: {
        streetAddress: "1 Main",
        city: "Lisbon",
        country: "PT",
        secret: "x",
      },
      contactInfo: { email: "alice@example.com", tel: null },
      country: "PT",
      paymentRouting: {
        bank: {
          name: "Bank",
          accountNum: "PT50 0000",
          address: { city: "Lisbon" },
          accountType: "CHECKING",
        },
        wallet: null,
      },
      privateUrl: "https://alice.example/d/private-billing",
    },
    payer: { name: "Acme", country: "US" },
    lineItems: [
      {
        id: "l1",
        description: "Design work",
        quantity: 10,
        currency: "USD",
        taxPercent: 0,
        unitPriceTaxExcl: 500,
        totalPriceTaxIncl: 1,
        receipts: [REF(9)],
        lineItemTag: [{ dimension: "project", value: "web", label: null }],
      },
    ],
    totalPriceTaxIncl: 1,
    payments: [{ id: "fake", confirmed: true, amount: 5000 }],
    rejections: [],
    baseInvoice: REF(8),
    timeTrackingReport: REF(7),
    ...overrides,
  };
}

export const submitCommand = (
  key = "draft-a:1",
  overrides: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) => ({
  type: "submit",
  submissionKey: key,
  invoice: privateInvoice(overrides),
  evidence: [
    { ref: REF(1), kind: "baseInvoice", label: "Invoice.pdf" },
    { ref: REF(2), kind: "receipt", lineItemId: "l1", label: "Timesheet.pdf" },
  ],
  ...extra,
});
