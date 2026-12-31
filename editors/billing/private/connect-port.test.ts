import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createConnectStoragePort,
  resolveLocalReactor,
} from "./connect-port.js";
import type { ConnectClient, ConnectSyncManager } from "./connect-port.js";
import { NO_LOCAL_REACTOR_REASON } from "./local-reactor.js";
import {
  BillingPrivateIndex,
  PrivateIndexRefusedError,
} from "./private-index-model.js";
import {
  ContributorProfile,
  ContributorProfileRefusedError,
} from "./contributor-profile-model.js";

function makeFakeReactor(tag = "1") {
  const driveCreate = vi.fn(
    (_input: { global: { name: string }; preferredEditor?: string }) =>
      Promise.resolve({
        documentId: `drive-created-${tag}`,
        readable: Promise.resolve({}),
      }),
  );
  const isServed = vi.fn((_id: string) => Promise.resolve(true));
  const newDocument = vi.fn(
    (_type: string, options?: { name?: string; initialState?: unknown }) => {
      const initial = options?.initialState as
        | { global?: { issuer?: unknown } }
        | undefined;
      return Promise.resolve({
        header: { id: `new-doc-${tag}`, name: options?.name ?? "" },
        state: { global: { issuer: initial?.global?.issuer ?? null } },
      });
    },
  );
  const find = vi.fn(() =>
    Promise.resolve({ results: [], nextCursor: undefined }),
  );
  const getIncomingRelationshipEdges = vi.fn((_id: string) =>
    Promise.resolve({
      results: [] as { sourceId: string }[],
      nextCursor: undefined as string | undefined,
    }),
  );
  type JobOutcome = { kind: string; message?: string; reason?: string };
  const execute = vi.fn(
    (
      _id: string,
      _branch: string,
      _actions: unknown[],
    ): Promise<{
      readable: Promise<{ job: { result?: { actions: JobOutcome[] } } }>;
    }> =>
      Promise.resolve({
        readable: Promise.resolve({
          job: { result: { actions: [{ kind: "applied" }] } },
        }),
      }),
  );
  const order: string[] = [];
  const create = vi.fn((document: { header: { id: string } }) => {
    order.push(`create:${document.header.id}`);
    return Promise.resolve({
      documentId: document.header.id,
      readable: Promise.resolve({}),
    });
  });
  const removeRelationship = vi.fn(
    (_source: string, _target: string, _type?: string) =>
      Promise.resolve({ readable: Promise.resolve({}) }),
  );
  const deleteDocument = vi.fn((..._args: unknown[]) =>
    Promise.resolve({ readable: Promise.resolve({}) }),
  );
  const listNodes = vi.fn(
    (_driveId: string, _folder?: string, paging?: { cursor: string }) =>
      Promise.resolve(
        paging
          ? {
              results: [{ id: "f", kind: "folder" }],
              nextCursor: undefined,
            }
          : {
              results: [
                { id: "a", kind: "file", documentType: "powerhouse/invoice" },
              ],
              nextCursor: "c",
            },
      ),
  );
  const getOutgoingRelationshipEdges = vi.fn((_id: string, _type?: string) =>
    Promise.resolve({
      results: [{ targetId: "a" }],
      nextCursor: "c",
      next: () =>
        Promise.resolve({
          results: [{ targetId: "a" }, { targetId: "b" }],
          nextCursor: undefined,
        }),
    }),
  );
  const client = {
    tag,
    read: {
      isServed,
      newDocument,
      find,
      getIncomingRelationshipEdges,
      getOutgoingRelationshipEdges,
      drives: { listNodes },
    },
    write: {
      execute,
      create,
      removeRelationship,
      deleteDocument,
      drives: {
        create: driveCreate,
      },
    },
  } as unknown as ConnectClient;

  const remotes: {
    meta: {
      name: string;
      collectionId: { driveId: string };
      channelConfig: { parameters: Record<string, unknown> };
    };
  }[] = [];
  const syncAdd = vi.fn(() => Promise.resolve());
  const syncRemove = vi.fn(() => Promise.resolve());
  const getSyncStatus = vi.fn(() => undefined);
  const sync = {
    tag,
    list: () => remotes,
    add: syncAdd,
    remove: syncRemove,
    getSyncStatus,
  } as unknown as ConnectSyncManager;
  const getIncomingRaw = vi.fn(() =>
    Promise.resolve({
      results: [] as { sourceId: string }[],
      nextCursor: undefined,
    }),
  );
  const documentIndexer = { getIncoming: getIncomingRaw };
  const operationIndex = {
    getCollectionsForDocuments: vi.fn(() => Promise.resolve({})),
  };

  const addDriveDocument = vi.fn(() =>
    Promise.resolve({ id: `inv-created-${tag}` }),
  );

  return {
    client,
    sync,
    remotes,
    driveCreate,
    isServed,
    newDocument,
    find,
    syncAdd,
    syncRemove,
    getSyncStatus,
    documentIndexer,
    operationIndex,
    addDriveDocument,
    execute,
    getIncomingRelationshipEdges,
    getOutgoingRelationshipEdges,
    create,
    removeRelationship,
    deleteDocument,
    listNodes,
    order,
  };
}

describe("createConnectStoragePort (production wiring against window.ph)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refuses router mode with default deps when fullReactorClient is a router next to a local client (S1 / f925b51)", async () => {
    const fake = makeFakeReactor("local");
    const routerClient = { name: "multi-reactor router" };
    vi.stubGlobal("window", {
      ph: {
        fullReactorClient: routerClient,
        reactorClientModule: {
          client: fake.client,
          reactorModule: {
            syncModule: { syncManager: fake.sync },
          },
        },
      },
    });

    expect(resolveLocalReactor()).toEqual({
      kind: "unavailable",
      reason: NO_LOCAL_REACTOR_REASON,
    });

    const port = createConnectStoragePort();
    expect(port.listRemotes()).toBeNull();
    expect(await port.driveExists("any")).toBe(false);
    await expect(
      port.addRemote({
        driveId: "p1",
        graphqlEndpoint: "https://alice.example/graphql",
      }),
    ).rejects.toThrow(NO_LOCAL_REACTOR_REASON);
    await expect(
      port.createInvoice({ driveId: null, name: "New invoice" }),
    ).rejects.toThrow(NO_LOCAL_REACTOR_REASON);
    // The private index never goes through a router either (ticket 10).
    await expect(port.readPrivateIndex("index-1")).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
    await expect(port.createPrivateIndex()).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
    await expect(port.executePrivateIndex("index-1", [])).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
    expect(fake.create).not.toHaveBeenCalled();
    expect(fake.deleteDocument).not.toHaveBeenCalled();
    expect(fake.syncAdd).not.toHaveBeenCalled();
    expect(fake.addDriveDocument).not.toHaveBeenCalled();
    expect(fake.execute).not.toHaveBeenCalled();
  });

  it("refuses remote-only Connect and missing store with default deps", async () => {
    vi.stubGlobal("window", {
      ph: { fullReactorClient: { name: "remote-only" } },
    });
    expect(resolveLocalReactor().kind).toBe("unavailable");
    const port = createConnectStoragePort();
    await expect(port.createPrivateIndex()).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );

    vi.stubGlobal("window", {});
    expect(resolveLocalReactor().kind).toBe("unavailable");
    await expect(port.createPrivateIndex()).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
  });

  it("accepts in-process or worker Connect with default deps, and creates the private index loose, never a drive (ADR 0021)", async () => {
    const fake = makeFakeReactor("local");
    fake.remotes.push({
      meta: {
        name: "org-remote",
        collectionId: { driveId: "org-drive" },
        channelConfig: {
          parameters: { url: "https://org.example/graphql" },
        },
      },
    });
    vi.stubGlobal("window", {
      ph: {
        reactorClientModule: {
          client: fake.client,
          reactorModule: {
            syncModule: { syncManager: fake.sync },
            documentIndexer: fake.documentIndexer,
            operationIndex: fake.operationIndex,
          },
        },
      },
    });

    expect(resolveLocalReactor()).toEqual({
      kind: "local",
      client: fake.client,
      sync: fake.sync,
    });

    const port = createConnectStoragePort();
    expect(port.listRemotes()).toEqual([
      { driveId: "org-drive", url: "https://org.example/graphql" },
    ]);

    const id = await port.createPrivateIndex();
    expect(id).toBe("new-doc-local");
    expect(fake.newDocument).toHaveBeenCalledWith("billing/private-index", {
      name: "Billing private index",
    });
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(fake.driveCreate).not.toHaveBeenCalled();

    await port.addRemote({
      driveId: "personal-drive",
      graphqlEndpoint: "https://alice.example/graphql",
    });
    expect(fake.syncAdd).toHaveBeenCalledTimes(1);
    const [, collection, channel] = fake.syncAdd.mock.calls[0] as unknown as [
      string,
      { driveId: string },
      { type: string; parameters: { url: string } },
    ];
    expect(collection.driveId).toBe("personal-drive");
    expect(channel).toEqual({
      type: "gql",
      parameters: { url: "https://alice.example/graphql" },
    });
  });

  it("reads client and sync manager from the same module instance across a module swap (L5)", async () => {
    const moduleA = makeFakeReactor("A");
    moduleA.remotes.push({
      meta: {
        name: "remote-a",
        collectionId: { driveId: "drive-a" },
        channelConfig: { parameters: { url: "https://a.example/graphql" } },
      },
    });
    const moduleB = makeFakeReactor("B");
    moduleB.remotes.push({
      meta: {
        name: "remote-b",
        collectionId: { driveId: "drive-b" },
        channelConfig: { parameters: { url: "https://b.example/graphql" } },
      },
    });

    const ph: {
      reactorClientModule?: {
        client: ConnectClient;
        reactorModule: {
          syncModule: { syncManager: ConnectSyncManager };
          documentIndexer: typeof moduleA.documentIndexer;
          operationIndex: typeof moduleA.operationIndex;
        };
      };
    } = {
      reactorClientModule: {
        client: moduleA.client,
        reactorModule: {
          syncModule: { syncManager: moduleA.sync },
          documentIndexer: moduleA.documentIndexer,
          operationIndex: moduleA.operationIndex,
        },
      },
    };
    vi.stubGlobal("window", { ph });

    const port = createConnectStoragePort();
    expect(port.listRemotes()).toEqual([
      { driveId: "drive-a", url: "https://a.example/graphql" },
    ]);
    expect(await port.createPrivateIndex()).toBe("new-doc-A");

    // Hot reload / module swap replaces reactorClientModule atomically.
    ph.reactorClientModule = {
      client: moduleB.client,
      reactorModule: {
        syncModule: { syncManager: moduleB.sync },
        documentIndexer: moduleB.documentIndexer,
        operationIndex: moduleB.operationIndex,
      },
    };

    expect(resolveLocalReactor()).toEqual({
      kind: "local",
      client: moduleB.client,
      sync: moduleB.sync,
    });
    expect(port.listRemotes()).toEqual([
      { driveId: "drive-b", url: "https://b.example/graphql" },
    ]);
    expect(await port.createPrivateIndex()).toBe("new-doc-B");
    expect(moduleB.create).toHaveBeenCalledTimes(1);
    expect(moduleA.create).toHaveBeenCalledTimes(1);
  });
});

describe("createConnectStoragePort (injected deps)", () => {
  it("creates a personal-drive invoice with addDriveDocument, and a device invoice loose, named by the index first (ADR 0021)", async () => {
    const fake = makeFakeReactor("1");
    const port = createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      getAuthoritativeParentCheck: () => () => Promise.resolve(false),
      addDriveDocument: fake.addDriveDocument,
    });

    const createdId = await port.createInvoice({
      driveId: "local-1",
      name: "New invoice",
    });
    expect(createdId).toBe("inv-created-1");
    expect(fake.addDriveDocument).toHaveBeenCalledWith(
      "local-1",
      "New invoice",
      "powerhouse/invoice",
      undefined,
      expect.objectContaining({ header: expect.anything() as unknown }),
    );
    expect(fake.create).not.toHaveBeenCalled();

    const loose = await port.createInvoice({
      driveId: null,
      name: "New invoice",
      beforeStore: (id) => {
        fake.order.push(`recorded:${id}`);
        return Promise.resolve();
      },
    });
    expect(loose).toBe("new-doc-1");
    expect(fake.order).toEqual(["recorded:new-doc-1", "create:new-doc-1"]);
    expect(fake.addDriveDocument).toHaveBeenCalledTimes(1);

    // A failed record stores nothing.
    await expect(
      port.createInvoice({
        driveId: null,
        name: "New invoice",
        beforeStore: () => Promise.reject(new Error("index refused")),
      }),
    ).rejects.toThrow("index refused");
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(fake.driveCreate).not.toHaveBeenCalled();
  });

  it("rejects incomplete incoming relationship pages carrying a continuation cursor without progress (H2)", async () => {
    const fake = makeFakeReactor("1");
    fake.getIncomingRelationshipEdges.mockImplementation(() =>
      Promise.resolve({
        results: [],
        nextCursor: "1",
      }),
    );
    const port = createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      getAuthoritativeParentCheck: () => () => Promise.resolve(false),
      addDriveDocument: fake.addDriveDocument,
    });
    await expect(port.listParents("draft-1")).rejects.toThrow(
      /could not check every link/,
    );
  });

  it("fails closed when no authoritative unfiltered relationship check is available on the local reactor (H2)", async () => {
    const fake = makeFakeReactor("1");
    const port = createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      getAuthoritativeParentCheck: () => undefined,
      addDriveDocument: fake.addDriveDocument,
    });
    await expect(port.hasUnexpectedParent("draft-1", null)).rejects.toThrow(
      /could not check that this is still private/,
    );
  });

  it("supports worker-mode authoritative parent checks via inspector.queryReactorDb (H2)", async () => {
    const fake = makeFakeReactor("worker");
    const queryReactorDb = vi.fn((sql: string) =>
      Promise.resolve(
        sql.includes("DocumentRelationship") ? [{ "?column?": 1 }] : [],
      ),
    );
    vi.stubGlobal("window", {
      ph: {
        reactorClientModule: {
          kind: "worker",
          client: fake.client,
          inspector: { queryReactorDb },
          reactorModule: {
            syncModule: { syncManager: fake.sync },
          },
        },
      },
    });
    try {
      const port = createConnectStoragePort();
      expect(await port.hasUnexpectedParent("draft-1", null)).toBe(true);
      expect(queryReactorDb).toHaveBeenCalledWith(
        expect.stringContaining('"DocumentRelationship"'),
        ["draft-1"],
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("createConnectStoragePort private index (injected deps)", () => {
  function portFor(fake: ReturnType<typeof makeFakeReactor>) {
    return createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      getAuthoritativeParentCheck: () => () => Promise.resolve(false),
      addDriveDocument: fake.addDriveDocument,
    });
  }

  it("removes only the drive's sync channel with the given endpoint", async () => {
    const fake = makeFakeReactor("1");
    const remote = (name: string, driveId: string, url: unknown) => ({
      meta: {
        name,
        collectionId: { driveId },
        channelConfig: { parameters: { url } },
      },
    });
    fake.remotes.push(
      remote("billing", "p1", "https://alice.example/graphql"),
      remote("other-channel", "p1", "https://other.example/graphql"),
      remote("org", "app-drive", "https://alice.example/graphql"),
      remote("no-url", "p1", undefined),
    );
    await portFor(fake).removeRemote({
      driveId: "p1",
      graphqlEndpoint: "https://alice.example/graphql",
    });
    expect(fake.syncRemove).toHaveBeenCalledTimes(1);
    expect(fake.syncRemove).toHaveBeenCalledWith("billing");
  });

  it("creates the index loose, through the verified local client, never in a drive", async () => {
    const fake = makeFakeReactor("1");
    const id = await portFor(fake).createPrivateIndex();
    expect(id).toBe("new-doc-1");
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(fake.addDriveDocument).not.toHaveBeenCalled();
  });

  it("reads one index by id, and only one of its type", async () => {
    const fake = makeFakeReactor("1");
    const index = BillingPrivateIndex.utils.createDocument();
    fake.find.mockImplementation(((search: { type: string; ids?: string[] }) =>
      Promise.resolve({
        results:
          search.type === "billing/private-index" &&
          search.ids?.[0] === index.header.id
            ? [index]
            : [],
        nextCursor: undefined,
      })) as never);
    const port = portFor(fake);
    expect(await port.readPrivateIndex(index.header.id)).toEqual({
      documentId: index.header.id,
      state: index.state.global,
    });
    expect(await port.readPrivateIndex("missing")).toBeNull();
    // By id only: no listing of every drive or document on the device.
    expect(fake.find.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { type: "billing/private-index", ids: [index.header.id] },
      { type: "billing/private-index", ids: ["missing"] },
    ]);
  });

  it("applies index actions on main and reports a refused one", async () => {
    const fake = makeFakeReactor("1");
    const port = portFor(fake);
    const action = BillingPrivateIndex.actions.disconnectPersonalDrive({
      at: "2026-12-15T12:00:00.000Z",
    });
    await port.executePrivateIndex("index-1", [action]);
    expect(fake.execute).toHaveBeenCalledWith("index-1", "main", [action]);

    fake.execute.mockImplementationOnce(() =>
      Promise.resolve({
        readable: Promise.resolve({
          job: {
            result: {
              actions: [{ kind: "reducer-error", message: "Not initialized" }],
            },
          },
        }),
      }),
    );
    const refused = port.executePrivateIndex("index-1", [action]);
    await expect(refused).rejects.toThrow("Not initialized");
    await expect(refused).rejects.toBeInstanceOf(PrivateIndexRefusedError);
    fake.execute.mockImplementationOnce(() =>
      Promise.resolve({
        readable: Promise.resolve({
          job: { result: { actions: [{ kind: "denied", reason: "No" }] } },
        }),
      }),
    );
    await expect(port.executePrivateIndex("index-1", [action])).rejects.toThrow(
      "No",
    );
    fake.execute.mockImplementationOnce(() =>
      Promise.resolve({ readable: Promise.resolve({ job: {} }) }),
    );
    await expect(port.executePrivateIndex("index-1", [action])).rejects.toThrow(
      /couldn't confirm that every change was saved/,
    );
    await expect(
      port.executePrivateIndex("index-1", [action, action]),
    ).rejects.toThrow(/couldn't confirm that every change was saved/);
  });

  it("lists every document with a relationship to a document, of any type, page by page (L-a)", async () => {
    const fake = makeFakeReactor("1");
    fake.getIncomingRelationshipEdges.mockImplementationOnce(() =>
      Promise.resolve({
        results: [{ sourceId: "local-1" }],
        nextCursor: "c",
        next: () =>
          Promise.resolve({
            results: [{ sourceId: "local-1" }, { sourceId: "other-drive" }],
            nextCursor: undefined,
          }),
      }),
    );
    expect(await portFor(fake).listParents("index-1")).toEqual([
      "local-1",
      "other-drive",
    ]);
    // No relationship type: any drive that adds one makes it sync there.
    expect(fake.getIncomingRelationshipEdges).toHaveBeenCalledWith("index-1");
  });

  it("creates an empty draft invoice first and applies edits through executeInvoice (H4)", async () => {
    const fake = makeFakeReactor("1");
    await portFor(fake).createInvoice({
      driveId: "local-1",
      name: "New invoice",
    });
    expect(fake.newDocument).toHaveBeenCalledWith("powerhouse/invoice", {
      name: "New invoice",
    });
    expect(fake.addDriveDocument).toHaveBeenCalledWith(
      "local-1",
      "New invoice",
      "powerhouse/invoice",
      undefined,
      expect.objectContaining({
        header: expect.objectContaining({ name: "New invoice" }) as unknown,
      }),
    );
    const edit = {
      type: "EDIT_INVOICE",
      input: { currency: "EUR" },
      scope: "global",
    } as never;
    await portFor(fake).executeInvoice("inv-created-1", [edit], "local-1");
    expect(fake.execute).toHaveBeenCalledWith("inv-created-1", "main", [edit]);
  });
});

describe("createConnectStoragePort contributor profile (injected deps)", () => {
  function portFor(fake: ReturnType<typeof makeFakeReactor>) {
    return createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      getAuthoritativeParentCheck: () => () => Promise.resolve(false),
      addDriveDocument: fake.addDriveDocument,
    });
  }

  it("creates a device profile loose after the index names it, and a personal one in the personal drive", async () => {
    const fake = makeFakeReactor("1");
    const loose = await portFor(fake).createProfile({
      driveId: null,
      beforeStore: (id) => {
        fake.order.push(`recorded:${id}`);
        return Promise.resolve();
      },
    });
    expect(loose).toBe("new-doc-1");
    expect(fake.order).toEqual(["recorded:new-doc-1", "create:new-doc-1"]);
    expect(fake.addDriveDocument).not.toHaveBeenCalled();
    const id = await portFor(fake).createProfile({ driveId: "local-1" });
    expect(id).toBe("inv-created-1");
    expect(fake.addDriveDocument).toHaveBeenCalledWith(
      "local-1",
      "My profile",
      "billing/contributor-profile",
    );
  });

  it("lists the profiles of one drive, page by page, skipping other documents", async () => {
    const fake = makeFakeReactor("1");
    const profile = ContributorProfile.utils.createDocument();
    const invoice = { header: { id: "x", documentType: "powerhouse/invoice" } };
    fake.find.mockImplementation(((search: {
      type: string;
      parentId?: string;
    }) => {
      if (
        search.parentId === "d1" &&
        search.type === "billing/contributor-profile"
      ) {
        return Promise.resolve({
          results: [invoice],
          nextCursor: "c",
          next: () =>
            Promise.resolve({ results: [profile], nextCursor: undefined }),
        });
      }
      return Promise.resolve({ results: [], nextCursor: undefined });
    }) as never);
    const entries = await portFor(fake).listProfiles("d1");
    expect(entries).toEqual([
      {
        driveId: "d1",
        documentId: profile.header.id,
        state: profile.state.global,
      },
    ]);
    expect(fake.find).toHaveBeenCalledTimes(1);
  });

  it("applies profile actions on main and reports a refused one", async () => {
    const fake = makeFakeReactor("1");
    const port = portFor(fake);
    const action = ContributorProfile.actions.saveProfile({
      name: "Alice Consulting",
      at: "2026-12-16T10:00:00.000Z",
    });
    await port.executeProfile("profile-1", [action]);
    expect(fake.execute).toHaveBeenCalledWith("profile-1", "main", [action]);

    fake.execute.mockImplementationOnce(() =>
      Promise.resolve({
        readable: Promise.resolve({
          job: {
            result: {
              actions: [{ kind: "reducer-error", message: "Not allowed" }],
            },
          },
        }),
      }),
    );
    const refused = port.executeProfile("profile-1", [action]);
    await expect(refused).rejects.toThrow("Not allowed");
    await expect(refused).rejects.toBeInstanceOf(
      ContributorProfileRefusedError,
    );
    fake.execute.mockImplementationOnce(() =>
      Promise.resolve({
        readable: Promise.resolve({
          job: { result: { actions: [{ kind: "denied", reason: "No" }] } },
        }),
      }),
    );
    await expect(port.executeProfile("profile-1", [action])).rejects.toThrow(
      "No",
    );
  });
});

describe("createConnectStoragePort deleting a draft (ticket 41)", () => {
  function setup(parentCheck = () => Promise.resolve(false)) {
    const fake = makeFakeReactor("1");
    const removeNode = vi.fn((..._args: unknown[]) =>
      Promise.resolve({ readable: Promise.resolve({}) }),
    );
    const get = vi.fn((_id: string) =>
      Promise.resolve({
        state: { global: { baseInvoice: `attachment://v1:${"a".repeat(64)}` } },
      }),
    );
    const getOperations = vi.fn(
      (_id: string, _view?: unknown, _filter?: unknown, paging?: unknown) =>
        Promise.resolve(
          paging
            ? {
                results: [
                  {
                    action: {
                      input: { ref: `attachment://v1:${"c".repeat(64)}` },
                    },
                  },
                ],
                nextCursor: undefined,
              }
            : {
                results: [
                  {
                    action: {
                      input: { ref: `attachment://v1:${"b".repeat(64)}` },
                    },
                  },
                ],
                nextCursor: "page-2",
              },
        ),
    );
    const client = fake.client as unknown as {
      read: Record<string, unknown>;
      write: { drives: Record<string, unknown> };
    };
    client.read.get = get;
    client.read.getOperations = getOperations;
    client.write.drives.removeNode = removeNode;
    const port = createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      getAuthoritativeParentCheck: () => parentCheck,
      addDriveDocument: fake.addDriveDocument,
    });
    return { fake, port, removeNode, get, getOperations };
  }

  it("deletes a loose draft with deleteDocument, and a personal one with removeNode", async () => {
    const { fake, port, removeNode } = setup();
    await port.deleteInvoice("draft-1", null);
    expect(fake.deleteDocument).toHaveBeenCalledWith("draft-1");
    expect(removeNode).not.toHaveBeenCalled();
    await port.deleteInvoice("draft-2", "personal-drive");
    expect(removeNode).toHaveBeenCalledWith("personal-drive", "draft-2");
    expect(fake.deleteDocument).toHaveBeenCalledTimes(1);
  });

  it("writes nothing for a draft that is already gone", async () => {
    const { fake, port, removeNode } = setup();
    fake.isServed.mockResolvedValue(false);
    await port.deleteInvoice("draft-1", null);
    expect(fake.deleteDocument).not.toHaveBeenCalled();
    expect(removeNode).not.toHaveBeenCalled();
  });

  it("refuses, deleting nothing, when the draft has a parent it must not have", async () => {
    const { fake, port } = setup(() => Promise.resolve(true));
    await expect(port.deleteInvoice("draft-1", null)).rejects.toThrow();
    expect(fake.deleteDocument).not.toHaveBeenCalled();
  });

  it("reads the files of a draft from its state and its whole history, page by page", async () => {
    const { fake, port, getOperations } = setup();
    expect((await port.readInvoiceFileHashes("draft-1")).sort()).toEqual([
      "a".repeat(64),
      "b".repeat(64),
      "c".repeat(64),
    ]);
    expect(getOperations).toHaveBeenCalledTimes(2);
    fake.isServed.mockResolvedValue(false);
    expect(await port.readInvoiceFileHashes("gone")).toEqual([]);
  });
});

describe("createConnectStoragePort reading a draft's history (ticket 43)", () => {
  function setup(
    pages: Record<string, { results: unknown[]; nextCursor?: string }>,
  ) {
    const fake = makeFakeReactor("1");
    const getOperations = vi.fn(
      (
        _id: string,
        _view?: unknown,
        _filter?: unknown,
        paging?: { cursor: string; limit: number },
      ) => {
        const page = pages[paging?.cursor ?? "first"];
        return Promise.resolve({
          ...page,
          options: { cursor: paging?.cursor ?? "0", limit: 2 },
        });
      },
    );
    const client = fake.client as unknown as { read: Record<string, unknown> };
    client.read.getOperations = getOperations;
    const port = createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      addDriveDocument: fake.addDriveDocument,
    });
    return { fake, port, getOperations };
  }

  it("reads every page of one scope from the local client, oldest first", async () => {
    const { port, getOperations } = setup({
      first: { results: [{ index: 0 }, { index: 1 }], nextCursor: "c2" },
      c2: { results: [{ index: 2 }, { index: 3 }], nextCursor: "c3" },
      c3: { results: [{ index: 4 }] },
    });
    const operations = await port.readInvoiceOperations("draft-1", "local");
    expect(operations.map((operation) => operation.index)).toEqual([
      0, 1, 2, 3, 4,
    ]);
    expect(getOperations).toHaveBeenCalledTimes(3);
    const view = { branch: "main", scopes: ["local"] };
    expect(getOperations).toHaveBeenNthCalledWith(1, "draft-1", view);
    expect(getOperations).toHaveBeenNthCalledWith(
      2,
      "draft-1",
      view,
      undefined,
      { cursor: "c2", limit: 2 },
    );
  });

  it("stops when the cursor does not move", async () => {
    const { port, getOperations } = setup({
      first: { results: [{ index: 0 }], nextCursor: "same" },
      same: { results: [{ index: 1 }], nextCursor: "same" },
    });
    await expect(
      port.readInvoiceOperations("draft-1", "global"),
    ).rejects.toThrow("Could not read the whole history of this draft.");
    expect(getOperations).toHaveBeenCalledTimes(2);
  });

  it("refuses a draft that is not on this device, without reading operations", async () => {
    const { fake, port, getOperations } = setup({ first: { results: [] } });
    fake.isServed.mockResolvedValue(false);
    await expect(port.readInvoiceOperations("gone", "global")).rejects.toThrow(
      "This draft is no longer on this device.",
    );
    expect(getOperations).not.toHaveBeenCalled();
  });

  it("reads nothing without a verified local reactor", async () => {
    const port = createConnectStoragePort({
      getClient: () => undefined,
      getLocalSync: () => undefined,
      addDriveDocument: () => Promise.reject(new Error("unused")),
    });
    await expect(
      port.readInvoiceOperations("draft-1", "global"),
    ).rejects.toThrow(NO_LOCAL_REACTOR_REASON);
  });
});
