import { describe, expect, it } from "vitest";
import { accountKeyFor, createWorkspaceRegistry } from "./registry.js";
import type { WorkspaceRecord } from "./registry.js";
import {
  connectPersonalDrive,
  disconnectPersonalDrive,
  setDraftDestination,
  loadPrivateWorkspace,
} from "./workspace.js";
import type { PrivateStoragePort } from "./workspace.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";
const ORG_DRIVE = "org-drive";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

/** An in-memory local reactor: drives, their invoices and sync remotes. */
function memoryReactor() {
  const drives = new Map<string, string[]>([[ORG_DRIVE, []]]);
  const remotes: { driveId: string; url: string | null }[] = [];
  const writes: string[] = [];
  let next = 0;
  const port: PrivateStoragePort = {
    listRemotes: () => remotes,
    driveExists: (driveId) => Promise.resolve(drives.has(driveId)),
    createLocalDrive: () => {
      const id = `local-${++next}`;
      drives.set(id, []);
      writes.push(`drive:${id}`);
      return Promise.resolve(id);
    },
    addRemote: ({ driveId, graphqlEndpoint }) => {
      remotes.push({ driveId, url: graphqlEndpoint });
      return Promise.resolve();
    },
    removeRemote: (driveId) => {
      remotes.splice(
        0,
        remotes.length,
        ...remotes.filter((r) => r.driveId !== driveId),
      );
      return Promise.resolve();
    },
    listInvoices: (driveId) =>
      Promise.resolve(
        (drives.get(driveId) ?? []).map((id) => ({ header: { id } }) as never),
      ),
    createInvoice: ({ driveId }) => {
      const invoices = drives.get(driveId);
      if (!invoices) return Promise.reject(new Error(`no drive ${driveId}`));
      const id = `invoice-${++next}`;
      invoices.push(id);
      writes.push(`invoice:${driveId}`);
      return Promise.resolve(id);
    },
  };
  return { port, drives, remotes, writes };
}

describe("loadPrivateWorkspace", () => {
  it("fails safe when the app's address is not the signed-in Renown user", async () => {
    const reactor = memoryReactor();
    const view = await loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: BOB, chainId: 1 },
      organizationDriveId: ORG_DRIVE,
      registry: createWorkspaceRegistry(memoryStorage()),
      port: reactor.port,
    });
    expect(view.kind).toBe("refused");
    expect(reactor.writes).toEqual([]);
  });

  it("creates the first draft in a new device-only drive and lists it on the next load", async () => {
    const reactor = memoryReactor();
    const registry = createWorkspaceRegistry(memoryStorage());
    const input = {
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId: ORG_DRIVE,
      registry,
      port: reactor.port,
    };
    const first = await loadPrivateWorkspace(input);
    if (first.kind !== "ready") throw new Error(first.reason);
    expect(first.drafts).toEqual([]);
    expect(reactor.writes).toEqual([]);

    const id = await first.create();

    expect(reactor.writes).toEqual(["drive:local-1", "invoice:local-1"]);
    expect(reactor.drives.get(ORG_DRIVE)).toEqual([]);
    expect(reactor.remotes).toEqual([]);
    const again = await loadPrivateWorkspace(input);
    if (again.kind !== "ready") throw new Error(again.reason);
    expect(again.drafts.map((d) => [d.document.header.id, d.location])).toEqual(
      [[id, "device"]],
    );
  });

  const personal = {
    driveId: "personal-drive",
    name: "Alice private billing",
    url: "https://alice.example/d/personal-drive",
    origin: "https://alice.example",
    graphqlEndpoint: "https://alice.example/graphql",
    confirmedAt: "2026-12-15T12:00:00.000Z",
  };

  it.each<
    [string, WorkspaceRecord, (r: ReturnType<typeof memoryReactor>) => void]
  >([
    [
      "names the organization drive as its device drive",
      {
        version: 1,
        localDriveId: ORG_DRIVE,
        personal: null,
        destination: "device",
      },
      () => {},
    ],
    [
      "names the organization drive as its personal drive",
      {
        version: 1,
        localDriveId: null,
        personal: { ...personal, driveId: ORG_DRIVE },
        destination: "personal",
      },
      () => {},
    ],
    [
      "runs on a Connect without a local reactor",
      { version: 1, localDriveId: null, personal: null, destination: "device" },
      (r) => {
        r.port.listRemotes = () => null;
      },
    ],
    [
      "finds its device-only drive syncing somewhere",
      {
        version: 1,
        localDriveId: "local-x",
        personal: null,
        destination: "device",
      },
      (r) => {
        r.drives.set("local-x", []);
        r.remotes.push({
          driveId: "local-x",
          url: "https://somewhere.example/graphql",
        });
      },
    ],
    [
      "finds its personal drive syncing to another host",
      { version: 1, localDriveId: null, personal, destination: "personal" },
      (r) => {
        r.drives.set("personal-drive", []);
        r.remotes.push({
          driveId: "personal-drive",
          url: "https://evil.example/graphql",
        });
      },
    ],
  ])(
    "refuses a workspace that %s, and writes nothing",
    async (_case, record, arrange) => {
      const reactor = memoryReactor();
      arrange(reactor);
      const registry = createWorkspaceRegistry(memoryStorage());
      const account = accountKeyFor({ address: ALICE, chainId: 1 });
      if (!account) throw new Error("bad test account");
      registry.write(account, record);
      const view = await loadPrivateWorkspace({
        shellAddress: ALICE,
        user: { address: ALICE, chainId: 1 },
        organizationDriveId: ORG_DRIVE,
        registry,
        port: reactor.port,
      });
      expect(view.kind).toBe("refused");
      expect(reactor.writes).toEqual([]);
    },
  );

  async function personalWorkspace(syncing: boolean) {
    const reactor = memoryReactor();
    reactor.drives.set("personal-drive", []);
    if (syncing)
      reactor.remotes.push({
        driveId: "personal-drive",
        url: personal.graphqlEndpoint,
      });
    const registry = createWorkspaceRegistry(memoryStorage());
    const account = accountKeyFor({ address: ALICE, chainId: 1 });
    if (!account) throw new Error("bad test account");
    registry.write(account, {
      version: 1,
      localDriveId: null,
      personal,
      destination: "personal",
    });
    const view = await loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId: ORG_DRIVE,
      registry,
      port: reactor.port,
    });
    if (view.kind !== "ready") throw new Error(view.reason);
    return { reactor, view };
  }

  it("creates new drafts in the connected personal drive while it syncs", async () => {
    const { reactor, view } = await personalWorkspace(true);
    await view.create();
    expect(reactor.writes).toEqual(["invoice:personal-drive"]);
  });

  it("refuses to create a draft while the personal drive is not syncing, instead of rerouting it", async () => {
    const { reactor, view } = await personalWorkspace(false);
    await expect(view.create()).rejects.toThrow(/personal/i);
    expect(reactor.writes).toEqual([]);
  });

  const verified = {
    driveId: "personal-drive",
    name: "Alice private billing",
    graphqlEndpoint: "https://alice.example/graphql",
    origin: "https://alice.example",
    url: "https://alice.example/d/personal-drive",
  };

  function aliceSetup() {
    const reactor = memoryReactor();
    const registry = createWorkspaceRegistry(memoryStorage());
    const account = accountKeyFor({ address: ALICE, chainId: 1 });
    if (!account) throw new Error("bad test account");
    const load = () =>
      loadPrivateWorkspace({
        shellAddress: ALICE,
        user: { address: ALICE, chainId: 1 },
        organizationDriveId: ORG_DRIVE,
        registry,
        port: reactor.port,
      });
    return { reactor, registry, account, load };
  }

  it("connects a verified personal drive with one sync remote and sends new drafts there", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await connectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      verified,
      now: new Date("2026-12-15T12:00:00Z"),
    });
    expect(reactor.remotes).toEqual([
      { driveId: "personal-drive", url: "https://alice.example/graphql" },
    ]);
    reactor.drives.set("personal-drive", []);
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    await view.create();
    expect(reactor.writes).toEqual(["invoice:personal-drive"]);
  });

  it("refuses to connect a drive that already syncs with another host, adding nothing", async () => {
    const { reactor, registry, account } = aliceSetup();
    reactor.remotes.push({
      driveId: "personal-drive",
      url: "https://other.example/graphql",
    });
    await expect(
      connectPersonalDrive({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        verified,
        now: new Date(),
      }),
    ).rejects.toThrow();
    expect(reactor.remotes).toHaveLength(1);
    expect(registry.read(account)).toEqual({ kind: "empty" });
  });

  it("disconnects by stopping sync only: drafts stay in the drive and new drafts go to the device", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await connectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      verified,
      now: new Date(),
    });
    reactor.drives.set("personal-drive", ["synced-draft"]);
    await disconnectPersonalDrive({ account, registry, port: reactor.port });
    expect(reactor.remotes).toEqual([]);
    expect(reactor.drives.get("personal-drive")).toEqual(["synced-draft"]);
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record.destination).toBe("device");
    expect(view.drafts).toEqual([]);
  });

  it("lets the contributor send new drafts to the device again while keeping the personal drive connected", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await connectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      verified,
      now: new Date(),
    });
    reactor.drives.set("personal-drive", []);
    setDraftDestination({ account, registry, destination: "device" });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    await view.create();
    expect(reactor.writes).toEqual(["drive:local-1", "invoice:local-1"]);
    expect(reactor.remotes).toHaveLength(1);
  });

  it("refuses the personal destination when no personal drive is connected", () => {
    const { registry, account } = aliceSetup();
    expect(() =>
      setDraftDestination({ account, registry, destination: "personal" }),
    ).toThrow(/Connect a personal Switchboard/);
  });

  it("names the account on a refusal caused by this device's settings, so they can be reset, but not on an identity refusal", async () => {
    const storage = memoryStorage();
    const registry = createWorkspaceRegistry(storage);
    const account = accountKeyFor({ address: ALICE, chainId: 1 });
    if (!account) throw new Error("bad test account");
    registry.write(account, {
      version: 1,
      localDriveId: ORG_DRIVE,
      personal: null,
      destination: "device",
    });
    const base = {
      organizationDriveId: ORG_DRIVE,
      registry,
      port: memoryReactor().port,
    };
    const damaged = await loadPrivateWorkspace({
      ...base,
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
    });
    expect(damaged).toMatchObject({ kind: "refused", account });
    const mismatch = await loadPrivateWorkspace({
      ...base,
      shellAddress: BOB,
      user: { address: ALICE, chainId: 1 },
    });
    expect(mismatch).toMatchObject({ kind: "refused", account: null });
  });
});
