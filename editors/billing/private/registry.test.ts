import { describe, expect, it, vi } from "vitest";
import { PrivateIndexTargetError } from "./guards.js";
import {
  accountKeyFor,
  browserLock,
  createIndexRegistry,
  DEVICE_DRIVE_SYNCING_REASON,
  recordOf,
  tabLock,
} from "./registry.js";
import type { PrivateDraftLink } from "./registry.js";
import {
  accountOf,
  ALICE,
  BOB,
  indexActions,
  memoryReactor,
  ORG_DRIVE,
  PERSONAL,
} from "./test-reactor.js";
import type { MemoryReactor } from "./test-reactor.js";

const AT = "2026-12-15T12:00:00.000Z";

function setup(reactor: MemoryReactor = memoryReactor()) {
  let n = 0;
  const registry = createIndexRegistry({
    port: reactor.port,
    anchors: reactor.anchors,
    organizationDriveId: ORG_DRIVE,
    now: () => AT,
    newId: () => `id-${++n}`,
  });
  return { reactor, registry, account: accountOf(ALICE) };
}

function link(overrides: Partial<PrivateDraftLink> = {}): PrivateDraftLink {
  return {
    organizationDriveId: ORG_DRIVE,
    draftId: "draft-1",
    submissionId: "sub-1",
    submissionKey: "sub-key-1",
    submittedAt: AT,
    revision: 1,
    ...overrides,
  };
}

/** The index documents in `driveId`, by state. */
function indexesIn(reactor: MemoryReactor, driveId: string) {
  return [...reactor.indexes.values()]
    .filter((entry) => entry.driveId === driveId)
    .map((entry) => entry.doc.state.global);
}

describe("accountKeyFor", () => {
  it("separates the same wallet on different chains, ignoring address case", () => {
    expect(
      accountKeyFor({
        address: ALICE.toUpperCase().replace("0X", "0x"),
        chainId: 1,
      }),
    ).toBe(`eip155:1:${ALICE}`);
    expect(accountKeyFor({ address: ALICE, chainId: 10 })).toBe(
      `eip155:10:${ALICE}`,
    );
  });

  it.each([
    ["not-an-address", 1],
    [ALICE, 0],
    [ALICE, 1.5],
  ])("refuses %s on chain %s", (address, chainId) => {
    expect(accountKeyFor({ address, chainId })).toBeNull();
  });
});

describe("private index registry", () => {
  it("keeps one account's settings invisible to another account on the same device", async () => {
    const { registry, account } = setup();
    await registry.ensureDeviceDrive(account);
    expect(await registry.read(account)).toMatchObject({ kind: "ok" });
    expect(await registry.read(accountOf(BOB))).toMatchObject({
      kind: "empty",
    });
    expect(await registry.read(accountOf(ALICE, 10))).toEqual({
      kind: "empty",
      retiredDriveIds: [],
    });
  });

  it("refuses when Connect has no local reactor", async () => {
    const { reactor, registry, account } = setup();
    reactor.port.listRemotes = () => null;
    expect(await registry.read(account)).toMatchObject({ kind: "refused" });
    await expect(registry.ensureDeviceDrive(account)).rejects.toThrow(
      /local reactor/,
    );
    expect(reactor.writes).toEqual([]);
  });

  it("refuses when the browser keeps no storage to anchor this device's index", async () => {
    const reactor = memoryReactor();
    const registry = createIndexRegistry({
      port: reactor.port,
      anchors: null,
      organizationDriveId: ORG_DRIVE,
    });
    const account = accountOf(ALICE);
    const read = await registry.read(account);
    expect(read.kind === "refused" && read.reason).toMatch(/browser storage/);
    registry.retire(account);
    await expect(registry.ensureDeviceDrive(account)).rejects.toThrow(
      /browser storage/,
    );
    expect(reactor.writes).toEqual([]);
  });

  it("links a draft in the device index, replacing it with a later revision", async () => {
    const { reactor, registry, account } = setup();
    await registry.recordSubmissions(account, [link()]);
    await registry.recordSubmissions(account, [
      link({ submissionId: "sub-2", revision: 2 }),
    ]);
    const [device] = indexesIn(reactor, "local-1");
    expect(device.links).toEqual([
      expect.objectContaining({
        id: "id-1",
        submissionId: "sub-2",
        revision: 2,
        recordedAt: AT,
      }),
    ]);
    const read = await registry.read(account);
    expect(read).toMatchObject({
      kind: "ok",
      links: [link({ submissionId: "sub-2", revision: 2 })],
    });
    await registry.recordSubmissions(account, []);
    // Initialize, then the two links; an empty list writes nothing.
    expect(
      reactor.writes.filter((w) => w.startsWith("index-ops")),
    ).toHaveLength(3);
  });

  it("keeps a personal draft's link on the device: nothing about submissions reaches the personal drive", async () => {
    const { reactor, registry, account } = setup();
    reactor.drives.set("personal-drive", []);
    reactor.remotes.push({
      driveId: "personal-drive",
      url: PERSONAL.graphqlEndpoint,
    });
    await registry.connect(account, PERSONAL);
    await registry.recordSubmissions(account, [link()]);
    expect(indexesIn(reactor, "personal-drive")).toEqual([]);
    expect(indexesIn(reactor, "local-1")[0].links).toHaveLength(1);
    expect(reactor.writes.some((w) => w.includes("personal-drive"))).toBe(
      false,
    );
  });

  it("surfaces a refused index write (an older revision)", async () => {
    const { registry, account } = setup();
    await registry.recordSubmissions(account, [link({ revision: 3 })]);
    await expect(
      registry.recordSubmissions(account, [link({ revision: 1 })]),
    ).rejects.toThrow(/already linked/);
  });

  it("never reads an index that arrived by sync, even one with this account and the oldest time", async () => {
    const { reactor, registry, account } = setup();
    await registry.ensureDeviceDrive(account);
    reactor.plantIndex("personal-drive", [
      indexActions.initializeIndex({ account, at: "2000-01-01T00:00:00Z" }),
      indexActions.recordSubmission({
        id: "x",
        organizationDriveId: ORG_DRIVE,
        draftId: "draft-9",
        submissionId: "sub-9",
        submissionKey: "k",
        submittedAt: AT,
        revision: 1,
        at: AT,
      }),
    ]);
    const read = await registry.read(account);
    expect(read).toMatchObject({
      kind: "ok",
      links: [],
      deviceDriveIds: ["local-1"],
    });
  });

  it("starts again when this device's drive was removed in Connect", async () => {
    const { reactor, registry, account } = setup();
    await registry.ensureDeviceDrive(account);
    reactor.drives.delete("local-1");
    expect(await registry.read(account)).toMatchObject({ kind: "empty" });
    expect(await registry.ensureDeviceDrive(account)).toBe("local-3");
    expect(reactor.anchors.list(account).map((a) => a.driveId)).toEqual([
      "local-1",
      "local-3",
    ]);
  });

  it("refuses an anchored index that belongs to another account", async () => {
    const { reactor, registry, account } = setup();
    const bobs = reactor.ownIndex("local-x", accountOf(BOB));
    reactor.anchors.add(account, { documentId: bobs, driveId: "local-x" });
    expect(await registry.read(account)).toMatchObject({ kind: "refused" });
  });

  it("refuses an anchor that names the app drive", async () => {
    const { reactor, registry, account } = setup();
    reactor.anchors.add(account, { documentId: "x", driveId: ORG_DRIVE });
    expect(await registry.read(account)).toMatchObject({ kind: "refused" });
  });

  it("does not anchor an index whose setup failed, so it is never read", async () => {
    const { reactor, registry, account } = setup();
    reactor.failures.executeIndexCall = 1;
    await expect(registry.ensureDeviceDrive(account)).rejects.toThrow(
      /Job failed/,
    );
    expect(reactor.anchors.list(account)).toEqual([]);
    expect(await registry.read(account)).toMatchObject({ kind: "empty" });
  });

  it("reuses an existing device-only drive for the device index, refusing one that syncs", async () => {
    const { reactor, registry, account } = setup();
    reactor.drives.set("old-local", ["draft-1"]);
    expect(
      await registry.ensureDeviceDrive(account, { preferDriveId: "old-local" }),
    ).toBe("old-local");
    expect(reactor.writes).toEqual(["index:old-local", "index-ops:old-local"]);

    const syncing = setup();
    syncing.reactor.drives.set("old-local", []);
    syncing.reactor.remotes.push({
      driveId: "old-local",
      url: "https://somewhere.example/graphql",
    });
    await expect(
      syncing.registry.ensureDeviceDrive(syncing.account, {
        preferDriveId: "old-local",
      }),
    ).rejects.toThrow(DEVICE_DRIVE_SYNCING_REASON);
    expect(syncing.reactor.writes).toEqual([]);

    const gone = setup();
    expect(
      await gone.registry.ensureDeviceDrive(gone.account, {
        preferDriveId: "missing",
      }),
    ).toBe("local-1");
    const app = setup();
    expect(
      await app.registry.ensureDeviceDrive(app.account, {
        preferDriveId: ORG_DRIVE,
      }),
    ).toBe("local-1");
    expect(app.reactor.drives.get(ORG_DRIVE)).toEqual([]);
  });

  it("sets up a new device index with old settings: personal drive kept, new drafts on the device", async () => {
    const { reactor, registry, account } = setup();
    await registry.ensureDeviceDrive(account);
    await registry.restoreSettings(account, PERSONAL, "device");
    const [state] = indexesIn(reactor, "local-1");
    expect(state).toMatchObject({
      destination: "DEVICE",
      personalDrive: PERSONAL,
    });
  });

  it("never writes an index into the app drive, even when asked to", async () => {
    const { reactor, registry, account } = setup();
    reactor.port.createLocalDrive = () => Promise.resolve(ORG_DRIVE);
    await expect(registry.ensureDeviceDrive(account)).rejects.toBeInstanceOf(
      PrivateIndexTargetError,
    );
    expect(reactor.writes).toEqual([]);
    expect(indexesIn(reactor, ORG_DRIVE)).toEqual([]);
  });

  it("checks the sync remotes as they are right before each write, not as they were read", async () => {
    // The new drive starts syncing with the organization while it is set up.
    const created = setup();
    const createdPort = { ...created.reactor.port };
    created.reactor.port.createPrivateIndex = async (driveId) => {
      const id = await createdPort.createPrivateIndex(driveId);
      created.reactor.remotes.push({
        driveId,
        url: "https://org.example/graphql",
      });
      return id;
    };
    await expect(
      created.registry.ensureDeviceDrive(created.account),
    ).rejects.toBeInstanceOf(PrivateIndexTargetError);
    expect(
      created.reactor.writes.filter((w) => w.startsWith("index-ops")),
    ).toEqual([]);

    const made = setup();
    const madePort = { ...made.reactor.port };
    made.reactor.port.createLocalDrive = async (name) => {
      const id = await madePort.createLocalDrive(name);
      made.reactor.remotes.push({ driveId: id, url: null });
      return id;
    };
    await expect(
      made.registry.ensureDeviceDrive(made.account),
    ).rejects.toBeInstanceOf(PrivateIndexTargetError);
    expect(made.reactor.writes).toEqual(["drive:local-1"]);
  });

  it("refuses settings writes when the device index cannot be found after creating it", async () => {
    const { reactor, registry, account } = setup();
    reactor.anchors.add = () => undefined;
    await expect(registry.disconnect(account)).rejects.toThrow(/not open/);
  });

  it("retires this device's indexes without reading them, and keeps watching their drives", async () => {
    const { reactor, registry, account } = setup();
    await registry.ensureDeviceDrive(account);
    reactor.remotes.push({ driveId: "local-1", url: null });
    expect(await registry.read(account)).toMatchObject({
      kind: "refused",
      recovery: "connect",
    });
    registry.retire(account);
    expect(await registry.read(account)).toEqual({
      kind: "empty",
      retiredDriveIds: ["local-1"],
    });
    expect(reactor.drives.has("local-1")).toBe(true);
  });

  it("maps a device index to the record the workspace reads", () => {
    const base = {
      account: `eip155:1:${ALICE}`,
      initializedAt: AT,
      settingsUpdatedAt: AT,
      links: [],
    };
    expect(
      recordOf({
        driveId: "local-1",
        documentId: "i",
        state: { ...base, destination: "PERSONAL", personalDrive: PERSONAL },
      }),
    ).toEqual({
      version: 1,
      localDriveId: "local-1",
      destination: "personal",
      personal: PERSONAL,
    });
    expect(
      recordOf({
        driveId: "local-1",
        documentId: "i",
        state: { ...base, destination: "DEVICE", personalDrive: null },
      }),
    ).toEqual({
      version: 1,
      localDriveId: "local-1",
      destination: "device",
      personal: null,
    });
  });
});

describe("locks", () => {
  it("runs callers of one name one at a time, and keeps going after a failure", async () => {
    const order: string[] = [];
    const slow = (label: string, fail = false) =>
      tabLock("n", async () => {
        order.push(`start ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`end ${label}`);
        if (fail) throw new Error(label);
        return label;
      });
    const results = await Promise.allSettled([
      slow("a", true),
      slow("b"),
      tabLock("other", () => Promise.resolve("c")),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("uses the browser's lock manager where there is one", async () => {
    const request = vi.fn((_name: string, run: () => Promise<unknown>) =>
      run(),
    );
    vi.stubGlobal("navigator", { locks: { request } });
    try {
      await expect(browserLock()("n", () => Promise.resolve(1))).resolves.toBe(
        1,
      );
      expect(request).toHaveBeenCalledWith("n", expect.any(Function));
    } finally {
      vi.unstubAllGlobals();
    }
    vi.stubGlobal("navigator", {});
    try {
      expect(browserLock()).toBe(tabLock);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
