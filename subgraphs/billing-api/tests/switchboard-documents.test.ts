/**
 * The real Switchboard adapter over stub reactor clients and permission
 * service (07c review H1, M1, M5), with the real BillingIndex in a test
 * database: protection comes before existence, no owner, grant or app-drive
 * edge is ever written, a missing permission service fails closed, and
 * `findWorkspace` checks each candidate on the document.
 */
import type { IRelationalDb } from "@powerhousedao/shared/processors";
import {
  createTestRelationalDb,
  testOperation,
} from "@powerhousedao/shared/processors/testing";
import type { PHDocument } from "document-model";
import { afterEach, describe, expect, it } from "vitest";
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import { Invoice } from "../../../document-models/invoice/index.js";
import { BillingIndex } from "../../../processors/billing-index/index.js";
import type { DB } from "../../../processors/billing-index/schema.js";
import { signFor } from "../../../processors/billing-index/test-signers.js";
import {
  createSwitchboardDocuments,
  type SwitchboardDocumentsDeps,
} from "../documents.js";
import { testBillingSigner } from "./billing-signer.js";

const APP_DRIVE = "app-drive-1";
const ADMIN = "0x00000000000000000000000000000000000000a1";

let db: IRelationalDb | undefined;
afterEach(async () => {
  await db?.destroy();
  db = undefined;
});

/** Records every method called on `target`, refusing methods not in `allowed`. */
function recorder<T extends object>(
  name: string,
  calls: string[],
  implementation: Record<string, unknown>,
): T {
  return new Proxy(implementation, {
    get(target, property) {
      if (typeof property !== "string") return undefined;
      if (property === "then") return undefined;
      const method = target[property];
      if (method !== undefined && typeof method !== "function") return method;
      if (!method) {
        return (...args: unknown[]) => {
          calls.push(`UNEXPECTED ${name}.${property}(${args.join(", ")})`);
          throw new Error(`unexpected ${name}.${property}`);
        };
      }
      return (...args: never[]) => {
        calls.push(`${name}.${property}(${args.map(label).join(", ")})`);
        return (method as (...a: never[]) => unknown)(...args);
      };
    },
  }) as unknown as T;
}

/** A call argument as the call log shows it: ids, strings and booleans only. */
function label(value: unknown): string {
  if (typeof value === "string" || typeof value === "boolean") {
    return String(value);
  }
  const header: unknown = (value as { header?: unknown } | undefined)?.header;
  const id: unknown = (header as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : "…";
}

function stubDocument(id: string, documentType: string): PHDocument {
  const document = BillingWorkspace.utils.createDocument();
  return {
    ...document,
    header: { ...document.header, id, documentType },
  };
}

function adapter(
  options: {
    permissions?: boolean;
    requireProtection?: boolean;
    documents?: Map<string, PHDocument>;
    parents?: Map<string, string[]>;
    protection?: Map<
      string,
      { protected: boolean; ownerAddress: string | null }
    >;
    /** Document grants (user → level) and operation grants (type → users). */
    grants?: Map<string, Map<string, string>>;
    operationGrants?: Map<string, Map<string, Set<string>>>;
  } = {},
) {
  const calls: string[] = [];
  db ??= createTestRelationalDb();
  const documents = options.documents ?? new Map<string, PHDocument>();
  const handle = (documentId: string) =>
    Promise.resolve({
      documentId,
      readable: Promise.resolve({
        job: {
          result: {
            actions: [
              { kind: "applied" },
              {
                kind: "reducer-error",
                message: "Invalid transition",
                code: "X",
              },
            ],
          },
        },
      }),
    });
  const read = recorder<
    ReturnType<SwitchboardDocumentsDeps["clientsOf"]>["read"]
  >("read", calls, {
    newDocument: (type: string) =>
      Promise.resolve(
        stubDocument(
          type === "powerhouse/document-drive"
            ? "ledger-new"
            : type === "powerhouse/invoice"
              ? "inv-new"
              : "ws-new",
          type,
        ),
      ),
    get: (id: string) => {
      const document = documents.get(id);
      return document
        ? Promise.resolve(document)
        : Promise.reject(new Error("not found"));
    },
  });
  const drives = recorder<
    ReturnType<SwitchboardDocumentsDeps["clientsOf"]>["write"]["drives"]
  >("drives", calls, {
    addFile: (_drive: string, document: PHDocument) =>
      handle(document.header.id),
  });
  const write = recorder<
    ReturnType<SwitchboardDocumentsDeps["clientsOf"]>["write"]
  >("write", calls, {
    create: (document: PHDocument) => handle(document.header.id),
    execute: (id: string) => handle(id),
    drives,
  });
  const permissions = recorder<
    NonNullable<ReturnType<SwitchboardDocumentsDeps["getPermissionService"]>>
  >("permissions", calls, {
    setDocumentProtection: () => Promise.resolve(),
    getDocumentProtection: (id: string) =>
      Promise.resolve({
        documentId: id,
        ...(options.protection?.get(id) ?? {
          protected: true,
          ownerAddress: null,
        }),
      }),
    loadPermissionSnapshots: (ids: string[]) =>
      Promise.resolve(
        new Map(
          ids.map((id) => [
            id,
            {
              grants: options.grants?.get(id) ?? new Map(),
              operationGrants: options.operationGrants?.get(id) ?? new Map(),
            },
          ]),
        ),
      ),
  });
  const hostRead = recorder<ReturnType<SwitchboardDocumentsDeps["hostRead"]>>(
    "host",
    calls,
    {
      get: (id: string) => {
        const document = documents.get(id);
        return document
          ? Promise.resolve(document)
          : Promise.reject(new Error("not found"));
      },
      getIncomingRelationships: (id: string) =>
        Promise.resolve({
          results: (options.parents?.get(id) ?? []).map((parent) => ({
            header: { id: parent },
          })),
        }),
    },
  );
  const port = createSwitchboardDocuments({
    relationalDb: db,
    getPermissionService: () =>
      options.permissions === false ? undefined : permissions,
    hostRead: () => hostRead,
    clientsOf: () => ({ read, write }),
    requireProtection: options.requireProtection ?? true,
  });
  return { port, calls };
}

describe("Switchboard adapter: createLedger (07c review H1, M1, M5)", () => {
  it("protects both ids before either document exists, then creates the ledger and adds the workspace", async () => {
    const { port, calls } = adapter();
    const ref = await port.createLedger(APP_DRIVE, "Acme", {});
    expect(ref).toEqual({ workspaceId: "ws-new", ledgerDriveId: "ledger-new" });
    expect(calls).toEqual([
      "read.newDocument(powerhouse/document-drive, …)",
      "read.newDocument(billing/workspace, …)",
      "permissions.setDocumentProtection(ledger-new, true)",
      "permissions.setDocumentProtection(ws-new, true)",
      "write.create(ledger-new)",
      "drives.addFile(ledger-new, ws-new)",
    ]);
    // No owner, grant or relationship call, and nothing touches the app drive.
    expect(calls.join("\n")).not.toMatch(/Owner|grant|Relationship|UNEXPECTED/);
    expect(calls.join("\n")).not.toContain(APP_DRIVE);
  });

  it("fails closed without a permission service, before creating anything", async () => {
    const { port, calls } = adapter({ permissions: false });
    await expect(port.createLedger(APP_DRIVE, "Acme", {})).rejects.toThrow();
    await expect(port.findWorkspace(APP_DRIVE)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("skips protection only on the OPEN development path", async () => {
    const { port, calls } = adapter({
      permissions: false,
      requireProtection: false,
    });
    await port.createLedger(APP_DRIVE, "Acme", {});
    expect(calls.filter((c) => c.startsWith("permissions."))).toEqual([]);
    expect(calls).toContain("write.create(ledger-new)");
  });
});

describe("Switchboard adapter: findWorkspace checks candidates on the document (A12 rule 4)", () => {
  /** A K-signed, applied BOOTSTRAP indexed by the real processor. */
  async function seed() {
    db = createTestRelationalDb();
    const k = await testBillingSigner();
    const namespace = BillingIndex.getNamespace("any");
    const store = await db.createNamespace<DB>(namespace);
    const index = new BillingIndex(namespace, {}, store, "any", [k.did]);
    await index.initAndUpgrade();
    const action = await signFor(
      BillingWorkspace.actions.bootstrap({
        appDriveId: APP_DRIVE,
        ledgerDriveId: "ledger-1",
        name: "Acme",
        admin: { address: ADMIN, name: "Ada" },
        actor: ADMIN,
        at: "2026-12-15T10:00:00.000Z",
      }),
      "ws-1",
      k.signer,
    );
    const entry = testOperation({
      documentId: "ws-1",
      documentType: "billing/workspace",
      type: action.type,
      input: action.input,
    });
    entry.operation.action = action;
    await index.onOperations([entry]);
    const workspace = BillingWorkspace.reducer(
      BillingWorkspace.utils.createDocument(),
      action,
    );
    return new Map<string, PHDocument>([
      [
        "ws-1",
        {
          ...workspace,
          header: { ...workspace.header, id: "ws-1" },
        },
      ],
    ]);
  }

  it("accepts an ownerless, protected candidate whose only parent is its ledger", async () => {
    const documents = await seed();
    const { port, calls } = adapter({
      documents,
      parents: new Map([["ws-1", ["ledger-1"]]]),
    });
    expect(await port.findWorkspace(APP_DRIVE)).toEqual({
      kind: "found",
      workspace: { workspaceId: "ws-1", ledgerDriveId: "ledger-1" },
    });
    expect(calls).toEqual(
      expect.arrayContaining([
        "host.get(ws-1)",
        "permissions.getDocumentProtection(ws-1)",
        "permissions.getDocumentProtection(ledger-1)",
        "host.getIncomingRelationships(ws-1, child)",
        "host.getIncomingRelationships(ledger-1, child)",
        "permissions.loadPermissionSnapshots(…)",
      ]),
    );
  });

  it("refuses the candidate when anyone holds a grant on it or its ledger (07c SL1)", async () => {
    const documents = await seed();
    const parents = new Map([["ws-1", ["ledger-1"]]]);
    const granted = adapter({
      documents,
      parents,
      grants: new Map([["ws-1", new Map([[ADMIN, "READ"]])]]),
    });
    expect(await granted.port.findWorkspace(APP_DRIVE)).toEqual({
      kind: "none",
      rejected: ["ws-1"],
    });
    const operation = adapter({
      documents,
      parents,
      operationGrants: new Map([
        ["ledger-1", new Map([["ADD_FILE", new Set([ADMIN])]])],
      ]),
    });
    expect(await operation.port.findWorkspace(APP_DRIVE)).toEqual({
      kind: "none",
      rejected: ["ws-1"],
    });
  });

  it("refuses the candidate when it has an owner, or its ledger has a parent", async () => {
    const documents = await seed();
    const owned = adapter({
      documents,
      parents: new Map([["ws-1", ["ledger-1"]]]),
      protection: new Map([["ws-1", { protected: true, ownerAddress: ADMIN }]]),
    });
    expect(await owned.port.findWorkspace(APP_DRIVE)).toEqual({
      kind: "none",
      rejected: ["ws-1"],
    });
    const nested = adapter({
      documents,
      parents: new Map([
        ["ws-1", ["ledger-1"]],
        ["ledger-1", ["member-drive"]],
      ]),
    });
    expect(await nested.port.findWorkspace(APP_DRIVE)).toEqual({
      kind: "none",
      rejected: ["ws-1"],
    });
  });

  it("answers UNAVAILABLE (catching up) when a candidate can't be read", async () => {
    await seed();
    const { port } = adapter({ documents: new Map() });
    expect(await port.findWorkspace(APP_DRIVE)).toEqual({
      kind: "unavailable",
      reason: "INDEX_CATCHING_UP",
    });
  });
});

describe("Switchboard adapter: invoice documents (07d)", () => {
  it("protects the invoice before it exists, then adds it to the ledger; no owner, grant or edge", async () => {
    const { port, calls } = adapter();
    expect(await port.createInvoice("ledger-1", "Invoice INV-1", {})).toBe(
      "inv-new",
    );
    expect(calls).toEqual([
      "read.newDocument(powerhouse/invoice, …)",
      "permissions.setDocumentProtection(inv-new, true)",
      "drives.addFile(ledger-1, inv-new)",
    ]);
    expect(calls.join("\n")).not.toMatch(/Owner|grant|Relationship|UNEXPECTED/);
  });

  it("fails closed without a permission service, before creating an invoice", async () => {
    const { port, calls } = adapter({ permissions: false });
    await expect(port.createInvoice("ledger-1", "x", {})).rejects.toThrow(
      "permissions",
    );
    expect(calls).toEqual([]);
  });

  it("dispatches invoice actions in one job and reports each outcome", async () => {
    const { port, calls } = adapter();
    const outcomes = await port.dispatchInvoice(
      "inv-1",
      [
        Invoice.actions.accept({ payAfter: "2026-12-01T00:00:00.000Z" }),
        Invoice.actions.reapprovePayment({}),
      ],
      {},
    );
    expect(calls).toEqual(["write.execute(inv-1, main, …)"]);
    expect(outcomes).toEqual([
      { kind: "applied" },
      { kind: "reducer-error", message: "Invalid transition", code: "X" },
    ]);
  });

  it("reads only invoice documents", async () => {
    const invoice = Invoice.utils.createDocument();
    const documents = new Map<string, PHDocument>([
      ["inv-1", invoice],
      ["ws-1", stubDocument("ws-1", "billing/workspace")],
    ]);
    const { port } = adapter({ documents });
    expect((await port.readInvoice("inv-1", {})).status).toBe("DRAFT");
    await expect(port.readInvoice("ws-1", {})).rejects.toThrow(
      "not a powerhouse/invoice",
    );
  });
});
