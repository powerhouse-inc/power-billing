/**
 * Test harness: the billing API's typed GraphQL schema (served from the same
 * entries Switchboard compiles), a fake host permission service and real
 * (in-memory PGlite) storage. Tests observe effects only through later
 * resolver calls, and read every answer as the client does
 * (`readBillingResponse`), as a `BillingResult`.
 */
import { createTestRelationalDb } from "@powerhousedao/shared/processors/testing";
import type { IRelationalDb } from "@powerhousedao/shared/processors";
import {
  billingCommandRequest,
  billingErrorOf,
  billingWorkspaceRequest,
  COMMAND_TYPES,
  readBillingResponse,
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
import { compileBillingSchema, execute } from "./graphql.js";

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
  initialReaders: Map<string, Set<string>>;
  revokeDriveRead: (address: string) => void;
  admins: Set<string>;
  policy: string;
  hasPermissionService: boolean;
  /** When set, the permission check fails this way (an outage, not a denial). */
  outage: Error | null;
};

/** A denial as Switchboard's ForbiddenError reports it (a GraphQLError). */
export const forbidden = () =>
  Object.assign(new Error("Forbidden"), {
    extensions: { code: "FORBIDDEN" },
  });

/** Drives by canonical id; a slug resolves to drive-1. Readers per drive. */
export function fakeHost(docs: FakeBillingDocuments): FakeHost {
  const readers = new Map<string, Set<string>>([
    [DRIVE, new Set([ADMIN, ALICE, BOB, REVIEWER, PAYER, OPERATOR])],
    [OTHER_DRIVE, new Set([ADMIN, ALICE, BOB, REVIEWER, PAYER, OPERATOR])],
  ]);
  const admins = new Set([OPERATOR]);
  const canonical = (id: string) =>
    id === DRIVE_SLUG ? DRIVE : readers.has(id) || id === "note-1" ? id : null;
  const caller = (r: BillingRequest) => r.user?.address?.toLowerCase();
  const host: FakeHost = {
    initialReaders: readers,
    revokeDriveRead(address) {
      docs.setHostRow(DRIVE, {
        grants: docs
          .hostView(DRIVE)!
          .grants.filter((g) => g.address !== address),
      });
    },
    admins,
    policy: "DOCUMENT_PERMISSIONS",
    hasPermissionService: true,
    outage: null,
    assertCanRead(id, request) {
      if (host.outage) return Promise.reject(host.outage);
      const doc = canonical(id);
      const who = caller(request);
      if (who && admins.has(who)) return Promise.resolve();
      if (
        !doc ||
        !who ||
        !(docs.hostView(doc)
          ? docs.canHostRead(doc, who)
          : (readers.get(doc)?.has(who) ?? id === "note-1"))
      ) {
        return Promise.reject(forbidden());
      }
      return Promise.resolve();
    },
    resolveCanonicalDocumentId(id) {
      const doc = canonical(id);
      return doc ? Promise.resolve(doc) : Promise.reject(forbidden());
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
/** Fake stores whose app-drive READ already follows a setup's host (14 L6). */
const wiredDriveReaders = new WeakSet<FakeBillingDocuments>();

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
  const host = fakeHost(docs);
  // The host decides app-drive READ for the reader sync as for a caller (14
  // L6). A replica (`setup(t.db)`) shares the first setup's drive grants.
  if (!wiredDriveReaders.has(docs)) {
    wiredDriveReaders.add(docs);
    docs.initialDriveGrants = (drive) =>
      [...(host.initialReaders.get(drive) ?? [])].map((address) => ({
        address,
        permission: "READ",
        grantedBy: OPERATOR,
      }));
    docs.driveReaders = (drive, address) => {
      const who = address.toLowerCase();
      return host.admins.has(who) || docs.canHostRead(drive, who);
    };
  }
  const api = createBillingApi(docs, {
    // The billing signing key K (design 07 A12); a test may pass undefined.
    loadSigner: testBillingSigner,
    // The fake clock is not the process clock: no job counts as lost to a
    // restart unless a test says the host restarted (14 V1).
    processStartedAt: () => 0,
    ...options,
    now: () => new Date(clock),
  });
  const schema = compileBillingSchema<BillingRequest>({
    resolveWorkspace: (driveId, request) =>
      api.workspace({ driveId }, request, host),
    resolveCommand: (driveId, command, request) =>
      api.command({ driveId, command }, request, host),
    subscribeChanged: (driveId, request) =>
      api.subscribe({ driveId }, request, host),
  });
  // A query: the fake refuses its writes, as Switchboard does (07c SM2).
  const workspace = async (who: string | undefined, driveId = DRIVE) => {
    const request = as(who);
    docs.markQuery(request);
    const { query, variables } = billingWorkspaceRequest(driveId);
    return readBillingResponse<Workspace>(
      await execute(schema, query, variables, request),
      "billingWorkspace",
    );
  };
  /** The service itself, for a command GraphQL refuses by its shape. */
  const direct = async (
    who: string | undefined,
    command: unknown,
    driveId: string,
  ): Promise<BillingResult<CommandOutput>> => {
    try {
      return {
        ok: true,
        data: await api.command({ driveId, command }, as(who), host),
      };
    } catch (error) {
      return {
        ok: false,
        error: billingErrorOf(JSON.parse(JSON.stringify(error))),
      };
    }
  };
  const command = async (
    who: string | undefined,
    cmd: Command | Record<string, unknown>,
    driveId = DRIVE,
  ): Promise<BillingResult<CommandOutput>> => {
    const sent = ownUploads(who, cmd);
    if (!(COMMAND_TYPES as readonly unknown[]).includes(sent.type)) {
      return direct(who, sent, driveId);
    }
    const { query, variables, field } = billingCommandRequest(
      driveId,
      sent as Command,
    );
    const body = await execute(schema, query, variables, as(who));
    const result = readBillingResponse<CommandOutput>(body, field);
    // An error without a billing code is a transport or output failure
    // (non-null violation, serialization, resolveType, HTTP 400): never
    // answer it from the service, fail the test.
    if (!result.ok && result.error.message.startsWith("Billing API error:")) {
      throw new Error(
        `${String(sent.type)}: transport error without a billing code: ${result.error.message}`,
      );
    }
    return result;
  };
  return {
    db: database,
    documents: docs,
    host,
    api,
    schema,
    workspace,
    command,
  };
}

/**
 * Each contributor shares files they uploaded themselves: the claim refuses
 * an attachment another contributor already shared (07a, `evidence.N.ref`).
 * `submitCommand` uses one set of refs, so a submit by anyone but ALICE gets
 * the same files under that caller's own refs.
 */
function ownUploads(
  who: string | undefined,
  cmd: Command | Record<string, unknown>,
): Command | Record<string, unknown> {
  const evidence = (cmd as { evidence?: unknown }).evidence;
  if (
    cmd.type !== "submit" ||
    !who ||
    who === ALICE ||
    !Array.isArray(evidence)
  ) {
    return cmd;
  }
  const salt = BigInt(who) << 96n;
  return {
    ...cmd,
    evidence: evidence.map((item: Record<string, unknown>) => {
      const match = /^attachment:\/\/v1:([0-9a-f]{64})$/.exec(String(item.ref));
      if (!match) return item;
      const hex = ((BigInt(`0x${match[1]}`) + salt) % (1n << 256n))
        .toString(16)
        .padStart(64, "0");
      return { ...item, ref: `attachment://v1:${hex}` };
    }),
  };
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
/** A complete line item, as the typed client sends one. */
export function lineItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "l1",
    description: "Design work",
    quantity: 1,
    currency: "USD",
    taxPercent: 0,
    unitPriceTaxExcl: 1,
    unitPriceTaxIncl: 1,
    totalPriceTaxExcl: 1,
    totalPriceTaxIncl: 1,
    receipts: [],
    lineItemTag: [],
    ...overrides,
  };
}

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
        // A draft's line item carries every price; the server keeps the
        // tax-exclusive one and recomputes the rest with the model.
        unitPriceTaxIncl: 1,
        totalPriceTaxExcl: 1,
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

/** A correction (`extra.replaces`) gets a change note unless `extra` sets one (ADR 0007). */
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
  ...(extra.replaces
    ? { changeNote: "Fixed what the reviewer asked for." }
    : {}),
  ...extra,
});
