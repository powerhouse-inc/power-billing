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
  InvoiceJobFailed,
  memberSubject,
  type SwitchboardDocumentsDeps,
} from "../documents.js";
import { AccessRemovalFailed } from "../readers.js";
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

/** The host key, K and K's Renown address, as `refusedSubjects` answers them (07f M2). */
const HOST_DID = "did:key:zHostKey";
const K_DID = "did:key:zBillingKey";
const K_ADDRESS = "0x" + "b".repeat(40);

function adapter(
  options: {
    permissions?: boolean;
    requireProtection?: boolean;
    documents?: Map<string, PHDocument>;
    parents?: Map<string, string[]>;
    extraLink?: boolean;
    moreParents?: boolean;
    /** Each host `get` view, by document id. */
    views?: Map<string, unknown>;
    protection?: Map<
      string,
      { protected: boolean; ownerAddress: string | null }
    >;
    /** Document grants (user → level) and operation grants (type → users). */
    grants?: Map<string, Map<string, string>>;
    operationGrants?: Map<string, Map<string, Set<string>>>;
    /** DocumentPermission rows per document (07e). */
    rows?: Map<
      string,
      { userAddress: string; permission: string; grantedBy: string }[]
    >;
    /** Target ids of each document's outgoing `child` edges, in pages. */
    children?: Map<string, string[][]>;
    /** What the host's attachment client answers a download (07f). */
    attachment?: () => Promise<{ status: string }>;
    /** The host key's did, K's did and K's address, by default (07f M2). */
    refusedSubjects?: (string | null | undefined)[] | Error;
    /** A workspace's operations as `getOperations` pages them (07i). */
    operations?: Map<string, Record<string, unknown>[][]>;
    /** Each job's FAILED stage rejects with the reactor's JobFailedError (14 V1). */
    jobFailed?: boolean;
    /** The reactor's job statuses by id; an unknown id is FAILED (14 V1). */
    jobStatuses?: Map<string, string>;
  } = {},
) {
  const calls: string[] = [];
  db ??= createTestRelationalDb();
  const documents = options.documents ?? new Map<string, PHDocument>();
  const jobFailed = () =>
    Object.assign(new Error("Duplicate action"), { name: "JobFailedError" });
  const handle = (documentId: string) =>
    Promise.resolve({
      documentId,
      jobId: `job-${documentId}`,
      readable: options.jobFailed
        ? Promise.reject(jobFailed())
        : Promise.resolve({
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
    getOperations: (
      id: string,
      view: unknown,
      filter: unknown,
      paging?: { cursor: string; limit: number },
    ) => {
      calls.push(
        `getOperations view=${JSON.stringify(view)} filter=${JSON.stringify(filter)} paging=${JSON.stringify(paging ?? null)}`,
      );
      const pages = options.operations?.get(id) ?? [[]];
      const index = paging ? Number(paging.cursor) : 0;
      return Promise.resolve({
        results: pages[index],
        options: { cursor: String(index), limit: 2 },
        ...(index + 1 < pages.length ? { nextCursor: String(index + 1) } : {}),
      });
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
    getDocumentPermissions: (id: string) =>
      Promise.resolve(options.rows?.get(id) ?? []),
    grantPermission: () => Promise.resolve(),
    revokePermission: () => Promise.resolve(),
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
      get: (id: string, view?: unknown) => {
        options.views?.set(id, view);
        const document = documents.get(id);
        if (document) return Promise.resolve(document);
        // The reactor's DocumentNotFoundError, matched by name.
        const missing = new Error(`Document ${id} not found`);
        missing.name = "DocumentNotFoundError";
        return Promise.reject(missing);
      },
      getOutgoingRelationshipEdges: (
        id: string,
        _type: string,
        _view?: unknown,
        paging?: { cursor: string },
      ) => {
        const pages = options.children?.get(id) ?? [[]];
        const index = paging ? Number(paging.cursor) : 0;
        return Promise.resolve({
          results: pages[index].map((targetId) => ({ targetId })),
          options: { cursor: String(index), limit: 2 },
          ...(index + 1 < pages.length
            ? { nextCursor: String(index + 1) }
            : {}),
        });
      },
      getIncomingRelationshipEdges: (id: string, type?: string) =>
        Promise.resolve({
          results: [
            ...(options.parents?.get(id) ?? []).map((sourceId) => ({
              sourceId,
              relationshipType: "child",
            })),
            ...(options.extraLink && !type && id === "ws-1"
              ? [{ sourceId: APP_DRIVE, relationshipType: "reference" }]
              : []),
          ],
          nextCursor: options.moreParents && id === "ws-1" ? "1" : undefined,
        }),
      getJobStatus: (id: string) =>
        Promise.resolve({
          id,
          status: options.jobStatuses?.get(id) ?? "FAILED",
        }),
    },
  );
  const attachmentClient = (who: string) => ({
    async download({
      ref,
      documentId,
      signal,
    }: {
      ref: string;
      documentId: string;
      signal?: AbortSignal;
    }) {
      calls.push(
        `attachments(${who}).download(${ref}, ${documentId}${signal ? ", signal" : ""})`,
      );
      const header = await (
        options.attachment ?? (() => Promise.resolve({ status: "available" }))
      )();
      return {
        header,
        body: {
          cancel: () => {
            calls.push("body.cancel()");
            return Promise.resolve();
          },
        },
      };
    },
  });
  const port = createSwitchboardDocuments({
    relationalDb: db,
    getPermissionService: () =>
      options.permissions === false ? undefined : permissions,
    hostRead: () => hostRead,
    clientsOf: () => ({ read, write }),
    attachmentsFor: (request) =>
      attachmentClient(request.user?.address ?? "anonymous"),
    attachmentsForSubject: (subject) =>
      attachmentClient(
        `subject ${JSON.stringify(subject)}${"key" in subject ? " WITH KEY" : ""}`,
      ),
    canReadDrive: (_drive, addresses) =>
      Promise.resolve(addresses.map(() => true)),
    refusedSubjects: () =>
      options.refusedSubjects instanceof Error
        ? Promise.reject(options.refusedSubjects)
        : Promise.resolve(
            options.refusedSubjects ?? [HOST_DID, K_DID, K_ADDRESS],
          ),
    requireProtection: options.requireProtection ?? true,
  });
  return { port, calls, permissions };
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
    await BillingIndex.bindWorkspace(db, APP_DRIVE, "ws-1");
    const workspace = BillingWorkspace.reducer(
      BillingWorkspace.utils.createDocument(),
      action,
    );
    return new Map<string, PHDocument>([
      ["ledger-1", stubDocument("ledger-1", "powerhouse/document-drive")],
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
    const k = await testBillingSigner();
    for (const expected of [["did:key:rotated"], [k.did, "did:key:previous"]]) {
      expect(await port.findWorkspace(APP_DRIVE, expected)).toEqual({
        kind: "unavailable",
        reason: "SIGNER_MISSING",
      });
    }
    const workspace = documents.get("ws-1")!;
    expect(await port.findWorkspace(APP_DRIVE, [k.did])).toEqual({
      kind: "found",
      workspace: { workspaceId: "ws-1", ledgerDriveId: "ledger-1" },
      read: {
        state: (workspace.state as unknown as { global: unknown }).global,
        revision: workspace.header.revision.global,
      },
    });
    // ADR 0019: the re-anchor check reads the same index.
    expect(await port.anchoredBy("ws-1", k.did)).toBe(true);
    expect(await port.anchoredBy("ws-1", "did:key:previous")).toBe(false);
    const bootstraps = await port.bootstrapsOf("ws-1");
    expect(bootstraps.map((row) => row.signerDid)).toEqual([k.did]);
    expect(Number.isSafeInteger(bootstraps[0].ordinal)).toBe(true);
    expect(calls).toEqual(
      expect.arrayContaining([
        "host.get(ws-1)",
        "permissions.getDocumentProtection(ws-1)",
        "permissions.getDocumentProtection(ledger-1)",
        "host.getIncomingRelationshipEdges(ws-1)",
        "host.getIncomingRelationshipEdges(ledger-1)",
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
    expect(await granted.port.findWorkspace(APP_DRIVE)).toMatchObject({
      kind: "unavailable",
      reason: "WORKSPACE_UNSAFE",
    });
    const operation = adapter({
      documents,
      parents,
      operationGrants: new Map([
        ["ledger-1", new Map([["ADD_FILE", new Set([ADMIN])]])],
      ]),
    });
    expect(await operation.port.findWorkspace(APP_DRIVE)).toMatchObject({
      kind: "unavailable",
      reason: "WORKSPACE_UNSAFE",
    });
  });

  it("refuses the candidate when it has an owner, or its ledger has a parent", async () => {
    const documents = await seed();
    const owned = adapter({
      documents,
      parents: new Map([["ws-1", ["ledger-1"]]]),
      protection: new Map([["ws-1", { protected: true, ownerAddress: ADMIN }]]),
    });
    expect(await owned.port.findWorkspace(APP_DRIVE)).toMatchObject({
      kind: "unavailable",
      reason: "WORKSPACE_UNSAFE",
    });
    const nested = adapter({
      documents,
      parents: new Map([
        ["ws-1", ["ledger-1"]],
        ["ledger-1", ["member-drive"]],
      ]),
    });
    expect(await nested.port.findWorkspace(APP_DRIVE)).toMatchObject({
      kind: "unavailable",
      reason: "WORKSPACE_UNSAFE",
    });
  });

  it("rejects extra relationships, additional pages and a non-drive ledger", async () => {
    const documents = await seed();
    const parents = new Map([["ws-1", ["ledger-1"]]]);
    for (const extra of [{ extraLink: true }, { moreParents: true }]) {
      const { port } = adapter({ documents, parents, ...extra });
      expect((await port.findWorkspace(APP_DRIVE)).kind).toBe("unavailable");
    }
    documents.set("ledger-1", stubDocument("ledger-1", "billing/workspace"));
    expect(
      (await adapter({ documents, parents }).port.findWorkspace(APP_DRIVE))
        .kind,
    ).toBe("unavailable");
  });

  it("answers WORKSPACE_UNSAFE, not catching up, for tampering or a missing ledger (16 H1/H2)", async () => {
    const parents = new Map([["ws-1", ["ledger-1"]]]);
    const unsafe = {
      kind: "unavailable",
      reason: "WORKSPACE_UNSAFE",
      workspaceId: "ws-1",
    };
    for (const extra of [{ extraLink: true }, { moreParents: true }]) {
      const { port } = adapter({ documents: await seed(), parents, ...extra });
      expect(await port.findWorkspace(APP_DRIVE)).toMatchObject({
        ...unsafe,
        detail: "an unexpected relationship links the workspace or ledger",
      });
    }
    const variants: [string, (documents: Map<string, PHDocument>) => void][] = [
      [
        "the workspace was deleted",
        (d) => {
          const ws = d.get("ws-1")!;
          d.set("ws-1", {
            ...ws,
            state: {
              ...ws.state,
              document: { ...ws.state.document, isDeleted: true },
            },
          });
        },
      ],
      ["the ledger drive no longer exists", (d) => d.delete("ledger-1")],
      [
        "the ledger drive no longer exists",
        (d) => {
          const ledger = d.get("ledger-1")!;
          d.set("ledger-1", {
            ...ledger,
            state: {
              ...ledger.state,
              document: { ...ledger.state.document, isDeleted: true },
            },
          });
        },
      ],
      [
        "the ledger is not a drive",
        (d) => d.set("ledger-1", stubDocument("ledger-1", "billing/workspace")),
      ],
      [
        "a header names another document",
        (d) => {
          const ws = d.get("ws-1")!;
          d.set("ws-1", { ...ws, header: { ...ws.header, id: "ws-2" } });
        },
      ],
    ];
    for (const [detail, change] of variants) {
      const documents = await seed();
      change(documents);
      const { port } = adapter({ documents, parents });
      expect(await port.findWorkspace(APP_DRIVE)).toEqual({
        ...unsafe,
        detail,
      });
    }
  });

  it("reads only the ledger's header and document scope, not its node list", async () => {
    const views = new Map<string, unknown>();
    const { port } = adapter({
      documents: await seed(),
      parents: new Map([["ws-1", ["ledger-1"]]]),
      views,
    });
    expect((await port.findWorkspace(APP_DRIVE)).kind).toBe("found");
    expect(views.get("ledger-1")).toEqual({ scopes: ["document"] });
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

  it("names the job it sent, and a FAILED job as InvoiceJobFailed with its id (14 V1)", async () => {
    const jobs: string[] = [];
    const sent = await adapter().port.dispatchInvoice(
      "inv-1",
      [Invoice.actions.reapprovePayment({})],
      {},
      (jobId) => jobs.push(jobId),
    );
    expect(sent[0]).toEqual({ kind: "applied" });
    expect(jobs).toEqual(["job-inv-1"]);
    const failed = adapter({ jobFailed: true }).port.dispatchInvoice(
      "inv-2",
      [Invoice.actions.reapprovePayment({})],
      {},
    );
    await expect(failed).rejects.toBeInstanceOf(InvoiceJobFailed);
    await expect(failed).rejects.toMatchObject({
      jobId: "job-inv-2",
      message: "Duplicate action",
    });
    // Workspace writes keep the reactor's own error.
    await expect(
      adapter({ jobFailed: true }).port.dispatchWorkspace("ws-1", [], {}),
    ).rejects.toMatchObject({ name: "JobFailedError" });
  });

  it("reads a job's status from the host's tracker; an unknown job is failed (14 V1)", async () => {
    const { port, calls } = adapter({
      jobStatuses: new Map([
        ["j-pending", "PENDING"],
        ["j-running", "RUNNING"],
        ["j-written", "WRITE_READY"],
        ["j-read", "READ_READY"],
        ["j-failed", "FAILED"],
      ]),
    });
    const statuses = await Promise.all(
      [
        "j-pending",
        "j-running",
        "j-written",
        "j-read",
        "j-failed",
        "j-lost",
      ].map((id) => port.invoiceJobStatus(id)),
    );
    expect(statuses).toEqual([
      "queued",
      "queued",
      "stored",
      "stored",
      "failed",
      "failed",
    ]);
    expect(
      calls.filter((call) => call.startsWith("host.getJobStatus")),
    ).toHaveLength(6);
  });

  it("reads each invoice action's outcome by id from its operations, page by page (14 V7)", async () => {
    const op = (id: string, extra: Record<string, unknown> = {}) => ({
      action: { id },
      ...extra,
    });
    const { port, calls } = adapter({
      operations: new Map([
        [
          "inv-1",
          [
            [op("a-applied"), op("a-refused", { error: "Invalid transition" })],
            [
              op("a-denied", { deniedReason: "no grant" }),
              op("a-applied", { error: "a refused copy" }),
              op("other"),
            ],
          ],
        ],
      ]),
    });
    const outcomes = await port.invoiceActionOutcomes(
      "inv-1",
      ["a-applied", "a-refused", "a-denied", "a-missing"],
      {},
    );
    expect(Object.fromEntries(outcomes)).toEqual({
      "a-applied": "applied",
      "a-refused": "refused",
      "a-denied": "refused",
    });
    expect(
      calls.filter((call) => call.startsWith("getOperations ")),
    ).toHaveLength(2);
    expect((await port.invoiceActionOutcomes("inv-1", [], {})).size).toBe(0);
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

describe("Switchboard adapter: readers (07e)", () => {
  const K = "did:key:zBillingK";
  const OLD = "did:key:zOldKey";
  const granter = { marker: K, managed: [K, OLD] };
  const row = (
    userAddress: string,
    grantedBy: string,
    permission = "READ",
  ) => ({
    userAddress,
    permission,
    grantedBy: grantedBy.toLowerCase(),
  });

  it("revokes then grants only billing rows; another granter's row is never written", async () => {
    const { port, calls } = adapter({
      rows: new Map([
        [
          "inv-1",
          [
            row("0xa", K),
            row("0xb", K),
            row("0xc", OLD),
            row("0xd", ADMIN, "WRITE"),
            row("0xe", ADMIN),
          ],
        ],
      ]),
    });
    const change = await port.setReaders(
      "inv-1",
      ["0xa", "0xc", "0xd", "0xf"],
      granter,
    );
    expect(change).toEqual({
      granted: ["0xc", "0xf"],
      revoked: ["0xb"],
      foreign: ["0xd", "0xe"],
      legacy: ["0xc"],
    });
    // Each write re-reads the rows right before it (07e review M1).
    expect(calls).toEqual([
      "permissions.getDocumentPermissions(inv-1)",
      "permissions.getDocumentPermissions(inv-1)",
      "permissions.revokePermission(inv-1, 0xb)",
      "permissions.getDocumentPermissions(inv-1)",
      `permissions.grantPermission(inv-1, 0xc, READ, ${K})`,
      "permissions.getDocumentPermissions(inv-1)",
      `permissions.grantPermission(inv-1, 0xf, READ, ${K})`,
    ]);
  });

  it("an operator's grant that lands between the read and the write is left alone (07e review M1)", async () => {
    const before = [row("0xb", K)];
    const after = [row("0xb", ADMIN, "WRITE"), row("0xf", ADMIN)];
    let reads = 0;
    // The first read plans; the operator's grants land before the writes.
    const rows = new (class extends Map<string, ReturnType<typeof row>[]> {
      override get() {
        reads += 1;
        return reads === 1 ? before : after;
      }
    })();
    const { port, calls } = adapter({ rows });
    expect(await port.setReaders("inv-1", ["0xf"], granter)).toEqual({
      granted: [],
      revoked: [],
      foreign: ["0xb", "0xf"],
      legacy: [],
    });
    expect(calls.filter((call) => !call.includes("getDocument"))).toEqual([]);
  });

  it("lists and revokes only billing-managed rows, and reports a failed revocation (07e review M2, M3)", async () => {
    const rows = new Map([
      ["orphan", [row("0xa", K), row("0xb", OLD), row("0xe", ADMIN)]],
    ]);
    const { port, calls } = adapter({ rows });
    expect(await port.managedReaders("orphan", granter)).toEqual([
      "0xa",
      "0xb",
    ]);
    expect(
      await port.revokeReaders("orphan", ["0xa", "0xe", "0xz"], granter),
    ).toEqual({ granted: [], revoked: ["0xa"], foreign: ["0xe"], legacy: [] });
    expect(calls.filter((call) => call.includes("revoke"))).toEqual([
      "permissions.revokePermission(orphan, 0xa)",
    ]);

    const failing = adapter({ rows });
    const service = failing.permissions;
    service.revokePermission = () => Promise.reject(new Error("db down"));
    await expect(
      failing.port.setReaders("orphan", [], granter),
    ).rejects.toBeInstanceOf(AccessRemovalFailed);
    service.getDocumentPermissions = () => Promise.reject(new Error("db down"));
    await expect(
      failing.port.managedReaders("orphan", granter),
    ).rejects.toBeInstanceOf(AccessRemovalFailed);
  });

  it("fails closed without a permission service, and writes nothing on the OPEN development path", async () => {
    await expect(
      adapter({ permissions: false }).port.setReaders(
        "inv-1",
        ["0xa"],
        granter,
      ),
    ).rejects.toThrow();
    const open = adapter({ permissions: false, requireProtection: false });
    expect(await open.port.setReaders("inv-1", ["0xa"], granter)).toEqual({
      granted: [],
      revoked: [],
      foreign: [],
      legacy: [],
    });
    expect(await open.port.managedReaders("inv-1", granter)).toEqual([]);
    expect(await open.port.revokeReaders("inv-1", ["0xa"], granter)).toEqual({
      granted: [],
      revoked: [],
      foreign: [],
      legacy: [],
    });
    expect(open.calls).toEqual([]);
  });

  it("lists a ledger's children across pages", async () => {
    const { port } = adapter({
      children: new Map([["ledger-1", [["ws-1", "inv-1"], ["inv-2"]]]]),
    });
    expect(await port.listLedger("ledger-1")).toEqual([
      "ws-1",
      "inv-1",
      "inv-2",
    ]);
  });

  it("tells whether a drive holds anything from one page of its child edges (23b M1)", async () => {
    const { port, calls } = adapter({
      children: new Map([
        ["full", [["doc-1"]]],
        // The read gate withheld the first edge; the cursor shows more.
        ["gated", [[], ["doc-2"]]],
      ]),
    });
    expect(await port.hasChildren("empty")).toBe(false);
    expect(await port.hasChildren("full")).toBe(true);
    expect(await port.hasChildren("gated")).toBe(true);
    expect(calls).toEqual([
      "host.getOutgoingRelationshipEdges(empty, child, …, …)",
      "host.getOutgoingRelationshipEdges(full, child, …, …)",
      "host.getOutgoingRelationshipEdges(gated, child, …, …)",
    ]);
  });

  it("reads a workspace's directory operations page by page through the request's read client (07i)", async () => {
    const op = (index: number, type: string, extra = {}) => ({
      id: `op-${index}`,
      index,
      skip: 0,
      timestampUtcMs: "2026-12-01T10:00:00.000Z",
      hash: "h",
      action: { id: `a-${index}`, type, input: { n: index }, scope: "global" },
      ...extra,
    });
    const { port, calls } = adapter({
      operations: new Map([
        [
          "ws-1",
          [
            [op(0, "BOOTSTRAP"), op(3, "SAVE_DIRECTORY", { error: "STALE" })],
            [
              op(5, "SET_POLICIES", { deniedReason: "no" }),
              op(9, "SET_POLICIES"),
            ],
          ],
        ],
      ]),
    });
    const read = await port.readDirectoryOperations("ws-1", {}, 10);
    expect(read.complete).toBe(true);
    expect(
      read.operations.map((o) => [o.id, o.index, o.action.type, o.failed]),
    ).toEqual([
      ["op-0", 0, "BOOTSTRAP", false],
      ["op-3", 3, "SAVE_DIRECTORY", true],
      ["op-5", 5, "SET_POLICIES", true],
      ["op-9", 9, "SET_POLICIES", false],
    ]);
    const view = JSON.stringify({ branch: "main", scopes: ["global"] });
    const filter = JSON.stringify({
      actionTypes: [
        "BOOTSTRAP",
        "SAVE_DIRECTORY",
        "SET_POLICIES",
        "REQUEST_POLICY_OFF",
        "CONFIRM_POLICY_OFF",
        "CANCEL_POLICY_OFF",
        "SET_BILLING_DETAILS",
      ],
    });
    expect(calls.filter((call) => call.startsWith("getOperations "))).toEqual([
      `getOperations view=${view} filter=${filter} paging=${JSON.stringify({ cursor: "0", limit: 11 })}`,
      `getOperations view=${view} filter=${filter} paging=${JSON.stringify({ cursor: "1", limit: 2 })}`,
    ]);
    // Over the cap it stops reading and says so.
    const capped = await port.readDirectoryOperations("ws-1", {}, 1);
    expect(capped.complete).toBe(false);
  });

  it("lists the app drives a trusted key bootstrapped, from the index", async () => {
    db = createTestRelationalDb();
    const { port } = adapter();
    expect(await port.listAppDrives()).toEqual([]);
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
    expect(await port.listAppDrives()).toEqual([APP_DRIVE]);
  });
});

describe("Switchboard adapter: evidence (07f)", () => {
  const REF = `attachment://v1:${"a".repeat(64)}`;

  it("reads the header as the request's caller through the document, and never the bytes", async () => {
    const { port, calls } = adapter();
    expect(
      await port.statAttachment("inv-1", REF, { user: { address: "0xa1" } }),
    ).toEqual({ status: "available" });
    expect(calls).toEqual([
      `attachments(0xa1).download(${REF}, inv-1)`,
      "body.cancel()",
    ]);
  });

  it("passes the caller's abort signal on to the download (07f review L3)", async () => {
    const { port, calls } = adapter();
    await port.statAttachment(
      "inv-1",
      REF,
      { user: { address: "0xa1" } },
      AbortSignal.timeout(1_000),
    );
    expect(calls[0]).toBe(`attachments(0xa1).download(${REF}, inv-1, signal)`);
  });

  it("checks as a named member through forSubject, with the address alone and no app key (07f M2)", async () => {
    const { port, calls } = adapter();
    const alice = "0x" + "A1".repeat(20);
    expect(await port.statAttachmentAs("inv-1", REF, alice)).toEqual({
      status: "available",
    });
    expect(calls).toEqual([
      `attachments(subject {"address":"${alice.toLowerCase()}"}).download(${REF}, inv-1)`,
      "body.cancel()",
    ]);
  });

  it("refuses to check as anyone but a member's address, and never as the host or K (07f M2)", async () => {
    const { port, calls } = adapter();
    for (const address of [
      "",
      "0x",
      "0xa1",
      "did:key:zAnyone",
      HOST_DID,
      K_DID,
      K_ADDRESS,
      K_ADDRESS.toUpperCase().replace("0X", "0x"),
      ` ${"0x" + "a".repeat(40)}`,
    ]) {
      await expect(
        port.statAttachmentAs("inv-1", REF, address),
      ).rejects.toMatchObject({ name: "BillingSubjectRefused" });
    }
    expect(calls).toEqual([]);
  });

  it("fails closed when the refused addresses cannot be read (07f M2)", async () => {
    const { port, calls } = adapter({
      refusedSubjects: new Error("K not loaded"),
    });
    await expect(
      port.statAttachmentAs("inv-1", REF, "0x" + "a".repeat(40)),
    ).rejects.toThrow("K not loaded");
    expect(calls).toEqual([]);
  });

  it("passes the host's error through with its name", async () => {
    const { port } = adapter({
      attachment: () =>
        Promise.reject(
          Object.assign(new Error("pending"), { name: "AttachmentPending" }),
        ),
    });
    await expect(
      port.statAttachment("inv-1", REF, { user: { address: "0xa1" } }),
    ).rejects.toMatchObject({ name: "AttachmentPending" });
  });
});

describe("memberSubject (07f M2)", () => {
  const alice = "0x" + "a".repeat(40);

  it("is the lowercased address alone: no app key, so no grant keyed by one applies", () => {
    const subject = memberSubject(alice.toUpperCase().replace("0X", "0x"), []);
    expect(subject).toEqual({ address: alice });
    expect("key" in subject).toBe(false);
    expect(Object.isFrozen(subject)).toBe(true);
  });

  it("refuses an empty or malformed address, which would read as the anonymous subject or nobody", () => {
    for (const address of [
      undefined,
      null,
      "",
      "0x",
      "0xa1",
      42,
      `${alice}0`,
    ]) {
      expect(() => memberSubject(address, [])).toThrow(
        expect.objectContaining({ name: "BillingSubjectRefused" }),
      );
    }
  });

  it("refuses the host's and K's addresses, in any case", () => {
    const host = "0x" + "c".repeat(40);
    for (const address of [
      host,
      K_ADDRESS,
      host.toUpperCase().replace("0X", "0x"),
    ]) {
      expect(() => memberSubject(address, [host, null, K_ADDRESS])).toThrow(
        expect.objectContaining({ name: "BillingSubjectRefused" }),
      );
    }
    expect(memberSubject(alice, [host, null, K_ADDRESS])).toEqual({
      address: alice,
    });
  });
});
