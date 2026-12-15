import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createConnectStoragePort,
  resolveLocalReactor,
} from "./connect-port.js";
import type { ConnectClient, ConnectSyncManager } from "./connect-port.js";
import { NO_LOCAL_REACTOR_REASON } from "./local-reactor.js";

function makeFakeReactor(tag = "1") {
  const driveCreate = vi.fn(
    (_input: { global: { name: string }; preferredEditor?: string }) =>
      Promise.resolve({
        documentId: `drive-created-${tag}`,
        readable: Promise.resolve({}),
      }),
  );
  const isServed = vi.fn((_id: string) => Promise.resolve(true));
  const find = vi.fn(() =>
    Promise.resolve({ results: [], nextCursor: undefined }),
  );
  const client = {
    tag,
    read: { isServed, find },
    write: {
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

  const addInvoiceDocument = vi.fn(() =>
    Promise.resolve({ id: `inv-created-${tag}` }),
  );

  return {
    client,
    sync,
    remotes,
    driveCreate,
    isServed,
    find,
    syncAdd,
    syncRemove,
    addInvoiceDocument,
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
    expect(fake.driveCreate).not.toHaveBeenCalled();
    expect(fake.syncAdd).not.toHaveBeenCalled();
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
      global: { name: "Billing · private drafts" },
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
  it("delegates createInvoice to addInvoiceDocument only when the local reactor is verified", async () => {
    const fake = makeFakeReactor("1");
    const port = createConnectStoragePort({
      getClient: () => fake.client,
      getLocalSync: (candidate) =>
        candidate === fake.client ? fake.sync : undefined,
      addInvoiceDocument: fake.addInvoiceDocument,
    });

    const createdId = await port.createInvoice({
      driveId: "local-1",
      name: "New invoice",
    });
    expect(createdId).toBe("inv-created-1");
    expect(fake.addInvoiceDocument).toHaveBeenCalledWith(
      "local-1",
      "New invoice",
      "powerhouse/invoice",
    );
  });
});
