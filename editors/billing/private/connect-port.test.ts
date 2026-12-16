import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createConnectStoragePort,
  resolveLocalReactor,
} from "./connect-port.js";
import type { ConnectClient, ConnectSyncManager } from "./connect-port.js";
import { NO_LOCAL_REACTOR_REASON } from "./local-reactor.js";
import { BILLING_DRIVE_ICON } from "../lib/billing-icon.js";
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
      results: [{ sourceId: "local-1" }],
      nextCursor: "c",
      next: () =>
        Promise.resolve({
          results: [{ sourceId: "local-1" }, { sourceId: "other-drive" }],
          nextCursor: undefined,
        }),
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
  const client = {
    tag,
    read: { isServed, newDocument, find, getIncomingRelationshipEdges },
    write: {
      execute,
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
  const sync = {
    tag,
    list: () => remotes,
    add: syncAdd,
    remove: syncRemove,
  } as unknown as ConnectSyncManager;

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
    addDriveDocument,
    execute,
    getIncomingRelationshipEdges,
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
    await expect(port.createLocalDrive("Local")).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
    await expect(
      port.addRemote({
        driveId: "p1",
        graphqlEndpoint: "https://alice.example/graphql",
      }),
    ).rejects.toThrow(NO_LOCAL_REACTOR_REASON);
    await expect(
      port.createInvoice({ driveId: "local-1", name: "New invoice" }),
    ).rejects.toThrow(NO_LOCAL_REACTOR_REASON);
    // The private index never goes through a router either (ticket 10).
    await expect(port.listPrivateIndexes("local-1")).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
    await expect(port.createPrivateIndex("local-1")).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
    await expect(port.executePrivateIndex("index-1", [])).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
    expect(fake.driveCreate).not.toHaveBeenCalled();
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
    await expect(port.createLocalDrive("Local")).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );

    vi.stubGlobal("window", {});
    expect(resolveLocalReactor().kind).toBe("unavailable");
    await expect(port.createLocalDrive("Local")).rejects.toThrow(
      NO_LOCAL_REACTOR_REASON,
    );
  });

  it("accepts in-process or worker Connect with default deps and creates drives via client.write.drives.create", async () => {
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

    const id = await port.createLocalDrive("Billing · private drafts");
    expect(id).toBe("drive-created-local");
    expect(fake.driveCreate).toHaveBeenCalledWith({
      global: { name: "Billing · private drafts", icon: BILLING_DRIVE_ICON },
      preferredEditor: "billing",
    });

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
        reactorModule: { syncModule: { syncManager: ConnectSyncManager } };
      };
    } = {
      reactorClientModule: {
        client: moduleA.client,
        reactorModule: { syncModule: { syncManager: moduleA.sync } },
      },
    };
    vi.stubGlobal("window", { ph });

    const port = createConnectStoragePort();
    expect(port.listRemotes()).toEqual([
      { driveId: "drive-a", url: "https://a.example/graphql" },
    ]);
    expect(await port.createLocalDrive("Drafts A")).toBe("drive-created-A");

    // Hot reload / module swap replaces reactorClientModule atomically.
    ph.reactorClientModule = {
      client: moduleB.client,
      reactorModule: { syncModule: { syncManager: moduleB.sync } },
    };

    expect(resolveLocalReactor()).toEqual({
      kind: "local",
      client: moduleB.client,
      sync: moduleB.sync,
    });
    expect(port.listRemotes()).toEqual([
      { driveId: "drive-b", url: "https://b.example/graphql" },
    ]);
    expect(await port.createLocalDrive("Drafts B")).toBe("drive-created-B");
    expect(moduleB.driveCreate).toHaveBeenCalledTimes(1);
    expect(moduleA.driveCreate).toHaveBeenCalledTimes(1);
  });
});

describe("createConnectStoragePort (injected deps)", () => {
  it("delegates createInvoice to addDriveDocument only when the local reactor is verified", async () => {
    const fake = makeFakeReactor("1");
    const port = createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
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
    );
  });
});

describe("createConnectStoragePort private index (injected deps)", () => {
  function portFor(fake: ReturnType<typeof makeFakeReactor>) {
    return createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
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

  it("creates the index through the verified local client, in the given drive", async () => {
    const fake = makeFakeReactor("1");
    const id = await portFor(fake).createPrivateIndex("local-1");
    expect(id).toBe("inv-created-1");
    expect(fake.addDriveDocument).toHaveBeenCalledWith(
      "local-1",
      "Billing private index",
      "billing/private-index",
    );
  });

  it("lists the indexes of one drive, page by page, skipping other documents", async () => {
    const fake = makeFakeReactor("1");
    const index = BillingPrivateIndex.utils.createDocument();
    const invoice = { header: { id: "x", documentType: "powerhouse/invoice" } };
    fake.find.mockImplementation(((search: {
      type: string;
      parentId?: string;
    }) => {
      if (search.parentId === "d1" && search.type === "billing/private-index") {
        return Promise.resolve({
          results: [invoice],
          nextCursor: "c",
          next: () =>
            Promise.resolve({ results: [index], nextCursor: undefined }),
        });
      }
      return Promise.resolve({ results: [], nextCursor: undefined });
    }) as never);
    const entries = await portFor(fake).listPrivateIndexes("d1");
    expect(entries).toEqual([
      {
        driveId: "d1",
        documentId: index.header.id,
        state: index.state.global,
      },
    ]);
    // Only the drive asked for: no listing of every drive on the device.
    expect(fake.find).toHaveBeenCalledTimes(1);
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
      /did not confirm/,
    );
    await expect(
      port.executePrivateIndex("index-1", [action, action]),
    ).rejects.toThrow(/did not confirm/);
  });

  it("lists every document with a relationship to a document, of any type, page by page (L-a)", async () => {
    const fake = makeFakeReactor("1");
    expect(await portFor(fake).listParents("index-1")).toEqual([
      "local-1",
      "other-drive",
    ]);
    // No relationship type: any drive that adds one makes it sync there.
    expect(fake.getIncomingRelationshipEdges).toHaveBeenCalledWith("index-1");
  });

  it("prefills the new invoice with the profile issuer when one is given", async () => {
    const fake = makeFakeReactor("1");
    const issuer = {
      id: { taxId: "NL123", corpRegId: null },
      name: "Alice Consulting",
      address: null,
      contactInfo: { tel: null, email: "alice@example.com" },
      country: "NL",
      paymentRouting: null,
    };
    await portFor(fake).createInvoice({
      driveId: "local-1",
      name: "New invoice",
      issuer,
      currency: "EUR",
    });
    expect(fake.newDocument).toHaveBeenCalledWith("powerhouse/invoice", {
      name: "New invoice",
      initialState: { global: { issuer, currency: "EUR" } },
    });
    expect(fake.addDriveDocument).toHaveBeenCalledWith(
      "local-1",
      "New invoice",
      "powerhouse/invoice",
      undefined,
      expect.objectContaining({
        state: { global: { issuer } },
      }),
    );
  });
});

describe("createConnectStoragePort contributor profile (injected deps)", () => {
  function portFor(fake: ReturnType<typeof makeFakeReactor>) {
    return createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      addDriveDocument: fake.addDriveDocument,
    });
  }

  it("creates the profile through the verified local client, in the given drive", async () => {
    const fake = makeFakeReactor("1");
    const id = await portFor(fake).createProfile("local-1");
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
