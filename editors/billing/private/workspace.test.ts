import { describe, expect, it } from "vitest";
import {
  createIndexRegistry,
  DEVICE_DRIVE_SYNCING_REASON,
  DEVICE_INDEX_MISSING_REASON,
} from "./registry.js";
import {
  accountOf,
  ALICE,
  BOB,
  indexActions,
  memoryReactor,
  memoryStorage,
  ORG_DRIVE,
  PERSONAL,
} from "./test-reactor.js";
import { legacyLinksKey, legacyRegistryKey } from "./legacy-storage.js";
import { NO_KNOWN_ORGANIZATION_HOSTS } from "./personal-endpoint.js";
import type { MemoryReactor } from "./test-reactor.js";
import {
  connectPersonalDrive,
  disconnectPersonalDrive,
  draftWriteProblem,
  loadPrivateWorkspace,
  privateSpaceProblem,
  resetPrivateSpace,
  savePrivateProfile,
  setDraftDestination,
} from "./workspace.js";

const AT = "2026-12-15T12:00:00.000Z";
const ORG_URL = "https://org.example/graphql";
const LEDGER = "ledger-drive";

function registryFor(reactor: MemoryReactor) {
  let n = 0;
  return createIndexRegistry({
    port: reactor.port,
    anchors: reactor.anchors,
    organizationDriveId: ORG_DRIVE,
    now: () => AT,
    newId: () => `id-${++n}`,
  });
}

function aliceSetup(reactor = memoryReactor()) {
  const registry = registryFor(reactor);
  const account = accountOf(ALICE);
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

/** Alice's device index, created earlier on this device, in `driveId`. */
function ownDevice(
  reactor: MemoryReactor,
  driveId: string,
  then: Parameters<MemoryReactor["ownIndex"]>[2] = [],
) {
  return reactor.ownIndex(driveId, accountOf(ALICE), then);
}

/** An index for Alice that arrived by sync: this device never created it. */
function plantedDevice(
  reactor: MemoryReactor,
  driveId: string,
  then: Parameters<MemoryReactor["plantIndex"]>[1] = [],
) {
  return reactor.plantIndex(driveId, [
    indexActions.initializeIndex({
      account: accountOf(ALICE),
      at: "2000-01-01T00:00:00.000Z",
    }),
    ...then,
  ]);
}

const verified = {
  driveId: "personal-drive",
  name: "Alice private billing",
  graphqlEndpoint: "https://alice.example/graphql",
  origin: "https://alice.example",
  url: "https://alice.example/d/personal-drive",
};

/** The organization drive and a ledger drive sync with the organization's host. */
function withOrganizationHost(reactor: MemoryReactor) {
  reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
  reactor.drives.set(LEDGER, []);
  reactor.remotes.push({ driveId: LEDGER, url: ORG_URL });
}

describe("loadPrivateWorkspace", () => {
  it("fails safe when the app's address is not the signed-in Renown user", async () => {
    const reactor = memoryReactor();
    const view = await loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: BOB, chainId: 1 },
      organizationDriveId: ORG_DRIVE,
      registry: registryFor(reactor),
      port: reactor.port,
    });
    expect(view.kind).toBe("refused");
    expect(reactor.writes).toEqual([]);
  });

  it("creates the first draft in a new device-only drive with its device index, and lists it on the next load", async () => {
    const { reactor, load, account } = aliceSetup();
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    expect(first.drafts).toEqual([]);
    expect(first.links).toEqual([]);
    expect(reactor.writes).toEqual([]);

    const id = await first.create();

    expect(reactor.writes).toEqual([
      "drive:local-1",
      "index:local-1",
      "index-ops:local-1",
      "invoice:local-1",
    ]);
    expect(reactor.anchors.list(account)).toEqual([
      { documentId: "index-2", driveId: "local-1" },
    ]);
    expect(reactor.drives.get(ORG_DRIVE)).toEqual([]);
    expect(reactor.remotes).toEqual([]);
    const again = await load();
    if (again.kind !== "ready") throw new Error(again.reason);
    expect(again.record.localDriveId).toBe("local-1");
    expect(again.indexDocumentIds).toEqual(["index-2"]);
    expect(again.privateDriveIds).toEqual(["local-1"]);
    expect(again.drafts.map((d) => [d.document.header.id, d.location])).toEqual(
      [[id, "device"]],
    );
    await again.create();
    expect(reactor.writes.filter((w) => w.startsWith("drive:"))).toHaveLength(
      1,
    );
  });

  it.each<[string, (r: MemoryReactor) => void]>([
    [
      "names the app drive as its personal drive",
      (r) => {
        ownDevice(r, "local-x", [
          indexActions.connectPersonalDrive({
            ...PERSONAL,
            driveId: ORG_DRIVE,
          }),
        ]);
      },
    ],
    [
      "names its device-only drive as its personal drive",
      (r) => {
        ownDevice(r, "local-x", [
          indexActions.connectPersonalDrive({
            ...PERSONAL,
            driveId: "local-x",
          }),
        ]);
      },
    ],
    [
      "runs on a Connect without a local reactor",
      (r) => {
        r.port.listRemotes = () => null;
      },
    ],
    [
      "finds its device-only drive syncing somewhere",
      (r) => {
        ownDevice(r, "local-x");
        r.remotes.push({
          driveId: "local-x",
          url: "https://somewhere.example/graphql",
        });
      },
    ],
    [
      "finds its personal drive syncing to another host",
      (r) => {
        ownDevice(r, "local-x", [indexActions.connectPersonalDrive(PERSONAL)]);
        r.drives.set("personal-drive", []);
        r.remotes.push({
          driveId: "personal-drive",
          url: "https://evil.example/graphql",
        });
      },
    ],
    [
      "finds its personal drive on the organization's host",
      (r) => {
        withOrganizationHost(r);
        ownDevice(r, "local-x", [
          indexActions.connectPersonalDrive({
            ...PERSONAL,
            driveId: LEDGER,
            url: "https://org.example/d/ledger",
            origin: "https://org.example",
            graphqlEndpoint: ORG_URL,
          }),
        ]);
      },
    ],
    [
      "cannot find its own index in its device-only drive",
      (r) => {
        r.drives.set("local-x", []);
        r.anchors.add(accountOf(ALICE), {
          documentId: "gone",
          driveId: "local-x",
        });
      },
    ],
  ])(
    "refuses a workspace that %s, and writes nothing",
    async (_case, arrange) => {
      const { reactor, load } = aliceSetup();
      arrange(reactor);
      const before = reactor.writes.length;
      const view = await load();
      expect(view.kind).toBe("refused");
      expect(reactor.writes).toHaveLength(before);
    },
  );

  it("refuses, and says so, when its device-only drive starts syncing with the organization's host", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const deviceDrive = await registry.ensureDeviceDrive(account);
    reactor.drives.get(deviceDrive)?.push("draft-1");
    reactor.remotes.push({ driveId: deviceDrive, url: ORG_URL });
    const view = await load();
    expect(view).toMatchObject({ kind: "refused", account });
    expect(view.kind === "refused" && view.reason).toMatch(
      /started syncing with your organization's host \(https:\/\/org\.example\)/,
    );
    const writes = reactor.writes.length;
    await expect(registry.ensureDeviceDrive(account)).rejects.toThrow(
      /organization's host/,
    );
    expect(reactor.writes).toHaveLength(writes);
  });

  it("never reads an index this device did not create, wherever it sits and whatever it claims", async () => {
    const { reactor, load } = aliceSetup();
    withOrganizationHost(reactor);
    const steer = indexActions.connectPersonalDrive({
      ...PERSONAL,
      driveId: LEDGER,
      url: "https://alice.example/d/x",
    });
    plantedDevice(reactor, ORG_DRIVE, [steer]);
    plantedDevice(reactor, LEDGER);
    // An unsynced drive, with the oldest timestamp: still not this device's.
    plantedDevice(reactor, "unsynced", [steer]);
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record).toEqual({
      version: 1,
      localDriveId: null,
      destination: "device",
      personal: null,
    });
    await view.create();
    expect(reactor.writes.filter((w) => w.startsWith("invoice:"))).toEqual([
      expect.stringMatching(/^invoice:local-/),
    ]);
    expect(reactor.drives.get(ORG_DRIVE)).toEqual([]);
    expect(reactor.drives.get(LEDGER)).toEqual([]);
  });

  it("ignores another account's device index on the same device", async () => {
    const { reactor, load } = aliceSetup();
    reactor.ownIndex("local-bob", accountOf(BOB));
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record.localDriveId).toBeNull();
  });

  it("uses the first device index when two tabs raced, and lists drafts and links from both", async () => {
    const { reactor, load } = aliceSetup();
    ownDevice(reactor, "local-a", [
      indexActions.recordSubmission({
        id: "l1",
        organizationDriveId: ORG_DRIVE,
        draftId: "draft-a",
        submissionId: "sub-a",
        submissionKey: "key-a",
        submittedAt: AT,
        revision: 2,
        at: AT,
      }),
      indexActions.recordSubmission({
        id: "l3",
        organizationDriveId: "other-app-drive",
        draftId: "draft-a",
        submissionId: "sub-other",
        submissionKey: "key-other",
        submittedAt: AT,
        revision: 2,
        at: AT,
      }),
    ]);
    ownDevice(reactor, "local-b", [
      indexActions.recordSubmission({
        id: "l2",
        organizationDriveId: ORG_DRIVE,
        draftId: "draft-b",
        submissionId: "sub-b",
        submissionKey: "key-b",
        submittedAt: AT,
        revision: 1,
        at: AT,
      }),
    ]);
    reactor.drives.get("local-a")?.push("draft-a");
    reactor.drives.get("local-b")?.push("draft-b");
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record.localDriveId).toBe("local-a");
    expect(view.privateDriveIds).toEqual(["local-a", "local-b"]);
    expect(view.drafts.map((d) => [d.document.header.id, d.location])).toEqual([
      ["draft-a", "device"],
      ["draft-b", "device"],
    ]);
    expect(view.links.map((l) => l.submissionId).sort()).toEqual([
      "sub-a",
      "sub-b",
    ]);
  });

  async function personalWorkspace(syncing: boolean) {
    const { reactor, load } = aliceSetup();
    ownDevice(reactor, "local-1", [
      indexActions.connectPersonalDrive(PERSONAL),
    ]);
    reactor.drives.set("personal-drive", []);
    if (syncing)
      reactor.remotes.push({
        driveId: "personal-drive",
        url: PERSONAL.graphqlEndpoint,
      });
    const view = await load();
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

  it("checks the personal drive against the organization's hosts when a draft is created, not only when it was connected", async () => {
    const { reactor, view } = await personalWorkspace(true);
    // Later, the organization drive turns out to sync with the same host.
    reactor.remotes.push({
      driveId: ORG_DRIVE,
      url: "https://alice.example/graphql",
    });
    await expect(view.create()).rejects.toThrow(
      /serves your organization's billing drive/,
    );
    expect(reactor.writes).toEqual([]);
  });

  it.each(["retired", "other account", "remembered organization"])(
    "never syncs a %s drive as personal",
    async (kind) => {
      const { reactor, registry, account } = aliceSetup();
      if (kind === "remembered organization") {
        reactor.anchors.rememberOrganizationDrive({
          driveId: verified.driveId,
          origins: [],
        });
      } else {
        reactor.ownIndex(
          verified.driveId,
          kind === "retired" ? account : accountOf(BOB),
        );
        if (kind === "retired") reactor.anchors.retire(account);
      }
      await expect(
        connectPersonalDrive({
          account,
          registry,
          port: reactor.port,
          organizationDriveId: ORG_DRIVE,
          verified,
          now: new Date(),
        }),
      ).rejects.toThrow(/drive/);
      expect(reactor.remotes).toEqual([]);
    },
  );

  it("checks remote changes made during the device index read", async () => {
    const { reactor, registry, account } = aliceSetup();
    const read = registry.read.bind(registry);
    registry.read = async (owner) => {
      const result = await read(owner);
      reactor.remotes.push({
        driveId: ORG_DRIVE,
        url: verified.graphqlEndpoint,
      });
      return result;
    };
    await expect(
      connectPersonalDrive({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        verified,
        now: new Date(),
      }),
    ).rejects.toThrow(/organization/);
    expect(reactor.remotes.map((r) => r.driveId)).toEqual([ORG_DRIVE]);
  });

  it("connects a verified personal drive with one sync remote, records it in the device index, and sends new drafts there", async () => {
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
    expect(reactor.writes).toEqual([
      "drive:local-1",
      "index:local-1",
      "index-ops:local-1",
      "index-ops:local-1",
    ]);
    reactor.drives.set("personal-drive", []);
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record).toMatchObject({
      localDriveId: "local-1",
      destination: "personal",
      personal: { ...verified, confirmedAt: "2026-12-15T12:00:00.000Z" },
    });
    expect(view.privateDriveIds).toEqual(["local-1", "personal-drive"]);
    await view.create();
    expect(reactor.writes.at(-1)).toBe("invoice:personal-drive");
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
    expect(await registry.read(account)).toMatchObject({ kind: "empty" });
    expect(reactor.writes).toEqual([]);
  });

  it.each([
    [
      "the app drive",
      { driveId: ORG_DRIVE },
      /organization drive cannot be your personal drive/,
    ],
    ["the device-only drive", { driveId: "local-1" }, /device-only/],
    [
      "a drive on the organization's host",
      {
        origin: "https://org.example",
        url: "https://org.example/d/personal-drive",
        graphqlEndpoint: ORG_URL,
      },
      /serves your organization's billing drive/,
    ],
    [
      "a drive syncing with another host than the confirmed one",
      { graphqlEndpoint: "https://elsewhere.example/graphql" },
      /only syncs with the host you confirmed/,
    ],
    [
      "a drive syncing without https",
      {
        origin: "http://alice.example",
        graphqlEndpoint: "http://alice.example/graphql",
      },
      /only syncs with the host you confirmed/,
    ],
  ])("refuses to connect %s", async (_name, overrides, reason) => {
    const { reactor, registry, account } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    ownDevice(reactor, "local-1");
    await expect(
      connectPersonalDrive({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        now: new Date(),
        verified: { ...verified, ...overrides },
      }),
    ).rejects.toThrow(reason);
    expect(reactor.remotes).toEqual([{ driveId: ORG_DRIVE, url: ORG_URL }]);
  });

  it("disconnects by stopping only Billing's sync channel: drafts stay in the drive and new drafts go to the device", async () => {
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
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    await disconnectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
    });
    expect(reactor.remotes).toEqual([{ driveId: ORG_DRIVE, url: ORG_URL }]);
    expect(reactor.drives.get("personal-drive")).toEqual(["synced-draft"]);
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record.destination).toBe("device");
    expect(view.drafts).toEqual([]);
    // Nothing connected: disconnecting again says so and writes nothing.
    const before = reactor.writes.length;
    await expect(
      disconnectPersonalDrive({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
      }),
    ).rejects.toThrow(/No personal Switchboard/);
    expect(reactor.writes).toHaveLength(before);
  });

  it("disconnect never removes the sync of the app drive or a device-only drive, even when the settings name it", async () => {
    const { reactor, registry, account } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: PERSONAL.graphqlEndpoint });
    ownDevice(reactor, "local-1", [
      indexActions.connectPersonalDrive({ ...PERSONAL, driveId: ORG_DRIVE }),
    ]);
    await disconnectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
    });
    expect(reactor.remotes).toEqual([
      { driveId: ORG_DRIVE, url: PERSONAL.graphqlEndpoint },
    ]);
    const read = await registry.read(account);
    expect(read.kind === "ok" && read.record.personal).toBeNull();

    const own = aliceSetup();
    ownDevice(own.reactor, "local-1", [
      indexActions.connectPersonalDrive({ ...PERSONAL, driveId: "local-1" }),
    ]);
    await disconnectPersonalDrive({
      account,
      registry: own.registry,
      port: {
        ...own.reactor.port,
        removeRemote: () => Promise.reject(new Error("must not be called")),
      },
      organizationDriveId: ORG_DRIVE,
    });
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
    await setDraftDestination({ account, registry, destination: "device" });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record).toMatchObject({
      destination: "device",
      personal: { driveId: "personal-drive" },
    });
    await view.create();
    expect(reactor.writes.at(-1)).toBe("invoice:local-1");
    expect(reactor.remotes).toHaveLength(1);
    await setDraftDestination({ account, registry, destination: "personal" });
    const back = await load();
    if (back.kind !== "ready") throw new Error(back.reason);
    expect(back.record.destination).toBe("personal");
  });

  it("refuses the personal destination when no personal drive is connected", async () => {
    const { registry, account } = aliceSetup();
    await expect(
      setDraftDestination({ account, registry, destination: "personal" }),
    ).rejects.toThrow(/Connect a personal Switchboard/);
  });

  it("names the account on a refusal caused by this device's settings, so they can be reset, but not on an identity refusal", async () => {
    const reactor = memoryReactor();
    const registry = registryFor(reactor);
    const account = accountOf(ALICE);
    ownDevice(reactor, "local-x", [
      indexActions.connectPersonalDrive({ ...PERSONAL, driveId: ORG_DRIVE }),
    ]);
    reactor.drives.get("local-x")?.push("draft-1");
    const base = {
      organizationDriveId: ORG_DRIVE,
      registry,
      port: reactor.port,
    };
    const damaged = await loadPrivateWorkspace({
      ...base,
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
    });
    expect(damaged).toMatchObject({ kind: "refused", account });
    // Reset (Settings) retires the device anchors and starts a fresh
    // device-only space; the old drive and its drafts are not deleted.
    await resetPrivateSpace({ account, registry });
    const reset = await loadPrivateWorkspace({
      ...base,
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
    });
    if (reset.kind !== "ready") throw new Error(reset.reason);
    expect(reset.drafts).toEqual([]);
    expect(reset.record.localDriveId).toBeNull();
    expect(reactor.drives.get("local-x")).toEqual(["draft-1"]);
    const mismatch = await loadPrivateWorkspace({
      ...base,
      shellAddress: BOB,
      user: { address: ALICE, chainId: 1 },
    });
    expect(mismatch).toMatchObject({ kind: "refused", account: null });
  });
});

describe("review proofs (ticket 10), as regression tests", () => {
  it("A: after the personal drive stops syncing, an index planted in it never steers new drafts", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    withOrganizationHost(reactor);
    reactor.drives.set(PERSONAL.driveId, []);
    await connectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      verified,
      now: new Date("2026-12-15T12:00:00Z"),
    });
    // The personal Switchboard's operator plants an index in the personal drive.
    plantedDevice(reactor, PERSONAL.driveId, [
      indexActions.connectPersonalDrive({
        driveId: LEDGER,
        name: "x",
        url: "https://alice.example/d/x",
        origin: "https://alice.example",
        graphqlEndpoint: "https://alice.example/graphql",
        confirmedAt: "2000-01-01T00:00:00.000Z",
      }),
    ]);
    // The personal drive's sync goes away outside Billing.
    reactor.dropRemotes(PERSONAL.driveId);
    await setDraftDestination({ account, registry, destination: "device" });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record.localDriveId).toBe("local-1");
    expect(view.record.personal?.driveId).toBe(PERSONAL.driveId);
    await view.create();
    expect(reactor.writes.filter((w) => w.startsWith("invoice:"))).toEqual([
      "invoice:local-1",
    ]);
    expect(reactor.drives.get(LEDGER)).toEqual([]);
  });

  it("A2: Billing's own disconnect writes only to this device's index, and reconnecting works", async () => {
    const { reactor, registry, account } = aliceSetup();
    reactor.drives.set(PERSONAL.driveId, []);
    const connect = () =>
      connectPersonalDrive({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        verified,
        now: new Date("2026-12-15T12:00:00Z"),
      });
    await connect();
    const planted = plantedDevice(reactor, PERSONAL.driveId);
    await disconnectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
    });
    expect(reactor.indexState(planted).settingsUpdatedAt).toBeNull();
    const read = await registry.read(account);
    expect(read).toMatchObject({
      kind: "ok",
      record: { localDriveId: "local-1", personal: null },
      deviceDriveIds: ["local-1"],
    });
    await connect();
    expect(reactor.remotes).toEqual([
      { driveId: PERSONAL.driveId, url: PERSONAL.graphqlEndpoint },
    ]);
  });

  it("B: a device-only drive that starts syncing with the organization's host refuses instead of opening empty", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const deviceDrive = await registry.ensureDeviceDrive(account);
    reactor.remotes.push({ driveId: deviceDrive, url: ORG_URL });
    expect((await load()).kind).toBe("refused");
  });

  it("C: in the 'started syncing' refusal, Disconnect reports it and Reset starts a new device-only drive", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const deviceDrive = await registry.ensureDeviceDrive(account);
    reactor.remotes.push({
      driveId: deviceDrive,
      url: "https://elsewhere.example/graphql",
    });
    const refused = await load();
    expect(refused).toMatchObject({
      kind: "refused",
      reason: DEVICE_DRIVE_SYNCING_REASON,
    });
    await expect(
      disconnectPersonalDrive({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
      }),
    ).rejects.toThrow(DEVICE_DRIVE_SYNCING_REASON);
    await resetPrivateSpace({ account, registry });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record.localDriveId).toBeNull();
    await view.create();
    expect(reactor.writes.at(-1)).toBe("invoice:local-3");
    expect(reactor.drives.get(deviceDrive)).toEqual([]);
  });

  it("Reset retires the device anchors even when the index reads fine (B2)", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    await view.create();
    const before = await registry.read(account);
    expect(before.kind).toBe("ok");
    await resetPrivateSpace({ account, registry });
    const after = await registry.read(account);
    expect(after).toMatchObject({ kind: "empty" });
    if (after.kind !== "empty") throw new Error("expected empty");
    expect(after.retiredDriveIds.length).toBe(1);
    expect(reactor.writes.at(-1)).toMatch(/^invoice:/);
  });

  it("C: Reset also recovers when this device's index is gone from its drive", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.drives.set("local-x", ["draft-1"]);
    reactor.anchors.add(account, { documentId: "gone", driveId: "local-x" });
    expect(await load()).toMatchObject({
      kind: "refused",
      reason: DEVICE_INDEX_MISSING_REASON,
    });
    await resetPrivateSpace({ account, registry });
    expect((await load()).kind).toBe("ready");
  });

  it("D: two concurrent first uses make one device-only drive", async () => {
    const { reactor, registry, account } = aliceSetup();
    const [a, b] = await Promise.all([
      registry.ensureDeviceDrive(account),
      registry.ensureDeviceDrive(account),
    ]);
    expect(a).toBe(b);
    expect(reactor.writes.filter((w) => w.startsWith("drive:"))).toHaveLength(
      1,
    );
  });
});

describe("re-review proofs (ticket 10, fix pass 2), as regression tests", () => {
  const link = (draftId: string) => ({
    organizationDriveId: ORG_DRIVE,
    draftId,
    submissionId: "s",
    submissionKey: "k",
    submittedAt: AT,
    revision: 1,
  });

  it("P1: Reset during a 'no local reactor' refusal changes nothing; the drive, drafts and links come back", async () => {
    let offline = false;
    const reactor = memoryReactor();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const original = { ...reactor.port };
    reactor.port.listRemotes = () => (offline ? null : original.listRemotes());
    const { registry, account, load } = aliceSetup(reactor);
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    const draft = await first.create();
    await registry.recordSubmissions(account, [link(draft)]);

    offline = true; // Connect booting, or swapping its reactor module
    const refused = await load();
    expect(refused).toMatchObject({
      kind: "refused",
      account,
      recovery: "none",
    });
    await expect(resetPrivateSpace({ account, registry })).rejects.toThrow(
      /local reactor/,
    );

    offline = false;
    const after = await load();
    if (after.kind !== "ready") throw new Error(after.reason);
    expect(after.drafts.map((d) => d.document.header.id)).toEqual([draft]);
    expect(after.links.map((l) => l.draftId)).toEqual([draft]);
    expect(reactor.anchors.list(account)).toHaveLength(1);
  });

  it("P2: old settings the model refuses are dropped once; the links move, one drive and index, and the space opens", async () => {
    const { reactor, registry, account } = aliceSetup();
    const legacy = memoryStorage({
      [legacyRegistryKey(account)]: JSON.stringify({
        version: 1,
        localDriveId: null,
        destination: "personal",
        personal: {
          ...PERSONAL,
          origin: "https://alice.example/", // not an origin: the reducer refuses it
        },
      }),
      [legacyLinksKey(ORG_DRIVE, ALICE)]: JSON.stringify([
        {
          draftId: "draft-a",
          submissionId: "s",
          submissionKey: "k",
          submittedAt: AT,
          revision: 1,
        },
      ]),
    });
    const load = () =>
      loadPrivateWorkspace({
        shellAddress: ALICE,
        user: { address: ALICE, chainId: 1 },
        organizationDriveId: ORG_DRIVE,
        registry,
        port: reactor.port,
        legacy,
      });
    for (let i = 0; i < 3; i++) {
      const view = await load();
      if (view.kind !== "ready") throw new Error(view.reason);
      expect(view.record).toMatchObject({
        destination: "device",
        personal: null,
      });
      expect(view.links.map((l) => l.draftId)).toEqual(["draft-a"]);
    }
    expect(reactor.writes.filter((w) => w.startsWith("drive:"))).toEqual([
      "drive:local-1",
    ]);
    expect(reactor.indexes.size).toBe(1);
    expect(reactor.anchors.list(account)).toHaveLength(1);
    expect(legacy.items.size).toBe(0);
  });

  it("P3: Reset is refused while the device-only drive syncs with the organization's host; removing that sync reopens it", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    const draft = await first.create();
    const [{ driveId: old }] = reactor.anchors.list(account);
    reactor.remotes.push({ driveId: old, url: ORG_URL });

    const refused = await load();
    expect(refused).toMatchObject({ kind: "refused", recovery: "connect" });
    expect(refused.kind === "refused" && refused.reason).toMatch(
      /organization's host \(https:\/\/org\.example\)/,
    );
    expect(refused.kind === "refused" && refused.reason).not.toMatch(/reset/i);
    await expect(resetPrivateSpace({ account, registry })).rejects.toThrow(
      /organization's host/,
    );
    expect(reactor.anchors.list(account)).toHaveLength(1);
    expect((await load()).kind).toBe("refused");

    reactor.remotes.splice(reactor.remotes.length - 1, 1);
    const reopened = await load();
    if (reopened.kind !== "ready") throw new Error(reopened.reason);
    expect(reopened.drafts.map((d) => d.document.header.id)).toEqual([draft]);
  });

  it("P3: a drive retired by Reset that later syncs with the organization's host closes the space again", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const old = await registry.ensureDeviceDrive(account);
    reactor.remotes.push({
      driveId: old,
      url: "https://alice.example/graphql",
    });
    expect(await load()).toMatchObject({ kind: "refused", recovery: "reset" });
    await resetPrivateSpace({ account, registry });
    const fresh = await load();
    if (fresh.kind !== "ready") throw new Error(fresh.reason);
    expect(fresh.retiredDriveIds).toEqual([old]);
    await fresh.create();
    expect(reactor.anchors.list(account)).toHaveLength(1);

    reactor.remotes.push({ driveId: old, url: "https://ORG.example./graphql" });
    expect(
      privateSpaceProblem({
        view: fresh,
        organizationDriveId: ORG_DRIVE,
        remotes: reactor.port.listRemotes(),
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      }),
    ).toMatch(/reset earlier/);
    const closed = await load();
    expect(closed).toMatchObject({ kind: "refused", recovery: "connect" });
    expect(closed.kind === "refused" && closed.reason).toMatch(/reset earlier/);
    await expect(resetPrivateSpace({ account, registry })).rejects.toThrow(
      /reset earlier/,
    );
  });

  it("P4: a remote added while the device index is read stops the new draft before it is created", async () => {
    const { reactor, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    await first.create();
    const [{ driveId: drive }] = reactor.anchors.list(account);
    const again = await load();
    if (again.kind !== "ready") throw new Error(again.reason);

    // The remote appears during the second read of the index inside create().
    let reads = 0;
    const original = { ...reactor.port };
    reactor.port.listPrivateIndexes = async (driveId) => {
      const result = await original.listPrivateIndexes(driveId);
      if (++reads === 2) reactor.remotes.push({ driveId, url: ORG_URL });
      return result;
    };
    await expect(again.create()).rejects.toThrow(/organization's host/);
    expect(reactor.writes.filter((w) => w === `invoice:${drive}`)).toHaveLength(
      1,
    );
  });

  it("P4: the invoice is created only after a check of the remotes as they are right before it", async () => {
    const { reactor, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    // The new drive starts syncing right after its index was initialized.
    const original = { ...reactor.port };
    reactor.port.executePrivateIndex = async (documentId, actions) => {
      await original.executePrivateIndex(documentId, actions);
      reactor.remotes.push({ driveId: "local-1", url: ORG_URL });
    };
    await expect(view.create()).rejects.toThrow(/organization's host/);
    expect(reactor.writes.some((w) => w.startsWith("invoice:"))).toBe(false);
  });
});

describe("an open draft stops writing when its drive starts syncing (M-a)", () => {
  const device = {
    version: 1,
    localDriveId: "local-1",
    destination: "device",
    personal: null,
  } as const;
  const personal = {
    version: 1,
    localDriveId: "local-1",
    destination: "personal",
    personal: PERSONAL,
  } as const;
  const org = { driveId: ORG_DRIVE, url: ORG_URL };

  it("allows a device-only draft while its drive has no remote, and stops it on any remote", () => {
    const check = (remotes: { driveId: string; url: string | null }[] | null) =>
      draftWriteProblem({
        driveId: "local-1",
        location: "device",
        record: device,
        organizationDriveId: ORG_DRIVE,
        remotes,
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      });
    expect(check([org])).toBeNull();
    expect(check([org, { driveId: "local-1", url: ORG_URL }])).toMatch(
      /organization's host \(https:\/\/org\.example\)/,
    );
    expect(check([org, { driveId: "local-1", url: null }])).toMatch(
      /a host Billing cannot identify/,
    );
    expect(
      check([org, { driveId: "local-1", url: "https://me.example/graphql" }]),
    ).toBe(DEVICE_DRIVE_SYNCING_REASON);
    expect(check(null)).toMatch(/local reactor/);
    expect(
      draftWriteProblem({
        driveId: ORG_DRIVE,
        location: "device",
        record: device,
        organizationDriveId: ORG_DRIVE,
        remotes: [org],
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      }),
    ).toMatch(/private drives/);
  });

  it("allows a personal draft only with the confirmed endpoint", () => {
    const check = (
      remotes: { driveId: string; url: string | null }[],
      record: typeof personal | typeof device = personal,
    ) =>
      draftWriteProblem({
        driveId: PERSONAL.driveId,
        location: "personal",
        record,
        organizationDriveId: ORG_DRIVE,
        remotes,
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      });
    const mine = { driveId: PERSONAL.driveId, url: PERSONAL.graphqlEndpoint };
    expect(check([org, mine])).toBeNull();
    expect(check([org])).toBeNull(); // sync stopped: writes stay on the device
    expect(
      check([org, mine, { driveId: PERSONAL.driveId, url: ORG_URL }]),
    ).toMatch(/syncing with https:\/\/org\.example\/graphql instead of/);
    expect(check([org, mine], device)).toMatch(/no longer your personal drive/);
    // The personal host turns out to serve the organization (trailing dot too).
    expect(
      check([
        { driveId: ORG_DRIVE, url: "https://ALICE.example.:443/graphql" },
        mine,
      ]),
    ).toMatch(/serves your organization's billing drive/);
  });

  it("closes the open space when any private drive gains a remote it must not have", async () => {
    const { reactor, load } = aliceSetup();
    reactor.remotes.push(org);
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    await first.create();
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    const problem = () =>
      privateSpaceProblem({
        view,
        organizationDriveId: ORG_DRIVE,
        remotes: reactor.port.listRemotes(),
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      });
    expect(problem()).toBeNull();
    reactor.remotes.push({ driveId: "local-1", url: ORG_URL });
    expect(problem()).toMatch(/organization's host/);
    reactor.dropRemotes("local-1");
    expect(problem()).toBeNull();
    reactor.port.listRemotes = () => null;
    expect(problem()).toMatch(/local reactor/);
  });
});

describe("a private document that also sits in another drive (L-a)", () => {
  it("refuses a device index that another drive also lists", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await registry.ensureDeviceDrive(account);
    const [{ documentId }] = reactor.anchors.list(account);
    reactor.addParent(documentId, LEDGER);
    const view = await load();
    expect(view).toMatchObject({ kind: "refused", recovery: "connect" });
    expect(view.kind === "refused" && view.reason).toMatch(
      /private-draft settings also sits in another drive \(ledger-drive\)/,
    );
    await expect(
      registry.recordSubmissions(account, [
        {
          organizationDriveId: ORG_DRIVE,
          draftId: "d",
          submissionId: "s",
          submissionKey: "k",
          submittedAt: AT,
          revision: 1,
        },
      ]),
    ).rejects.toThrow(/another drive/);
  });

  it("refuses the space when a private draft also sits in another drive", async () => {
    const { reactor, load } = aliceSetup();
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    const draft = await first.create();
    reactor.addParent(draft, ORG_DRIVE);
    const view = await load();
    expect(view).toMatchObject({ kind: "refused", recovery: "connect" });
    expect(view.kind === "refused" && view.reason).toMatch(
      /another drive \(org-drive\)/,
    );
  });
});

describe("a personal Switchboard is never a host of any organization this device opened Billing from (M2)", () => {
  const ORG_A = "org-a-drive";
  const ORG_A_URL = "https://org-a.example/graphql/r";
  const onOrgA = {
    ...verified,
    origin: "https://org-a.example",
    url: "https://org-a.example/d/personal-drive",
    graphqlEndpoint: "https://org-a.example/graphql",
  };

  /** Alice opens Billing on organization A's drive on this device. */
  async function openOrgA(reactor: MemoryReactor) {
    reactor.remotes.push({ driveId: ORG_A, url: ORG_A_URL });
    const registry = createIndexRegistry({
      port: reactor.port,
      anchors: reactor.anchors,
      organizationDriveId: ORG_A,
      now: () => AT,
    });
    return loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId: ORG_A,
      registry,
      port: reactor.port,
    });
  }

  it("remembers the organization drive and its hosts when Billing opens on it", async () => {
    const reactor = memoryReactor();
    expect(await openOrgA(reactor)).toMatchObject({ kind: "ready" });
    expect(reactor.anchors.organizationHosts()).toEqual({
      driveIds: [ORG_A],
      origins: ["https://org-a.example"],
    });
  });

  it("refuses to connect organization A's host while organization B is open, even after A's drive left Connect", async () => {
    const { reactor, registry, account } = aliceSetup();
    await openOrgA(reactor);
    reactor.dropRemotes(ORG_A);
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    await expect(
      connectPersonalDrive({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        verified: onOrgA,
        now: new Date(),
      }),
    ).rejects.toThrow(/serves your organization's billing drive/);
    expect(reactor.remotes).toEqual([{ driveId: ORG_DRIVE, url: ORG_URL }]);
  });

  it("closes organization B's private space when the stored personal drive is on organization A's host", async () => {
    const { reactor, load } = aliceSetup();
    ownDevice(reactor, "local-1", [
      indexActions.connectPersonalDrive({ ...PERSONAL, ...onOrgA }),
    ]);
    reactor.drives.set("local-1", []);
    reactor.drives.set(PERSONAL.driveId, []);
    reactor.remotes.push({
      driveId: PERSONAL.driveId,
      url: onOrgA.graphqlEndpoint,
    });
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    // Before A was opened here, Billing on B cannot tell.
    expect(await load()).toMatchObject({ kind: "ready" });
    expect(await openOrgA(reactor)).toMatchObject({ kind: "refused" });
    reactor.dropRemotes(ORG_A);

    const view = await load();
    expect(view).toMatchObject({ kind: "refused", recovery: "settings" });
    expect(view.kind === "refused" && view.reason).toMatch(
      /serves your organization's billing drive/,
    );
    expect(
      draftWriteProblem({
        driveId: PERSONAL.driveId,
        location: "personal",
        record: {
          version: 1,
          localDriveId: "local-1",
          destination: "personal",
          personal: { ...PERSONAL, ...onOrgA },
        },
        organizationDriveId: ORG_DRIVE,
        remotes: reactor.port.listRemotes(),
        known: reactor.anchors.organizationHosts(),
      }),
    ).toMatch(/serves your organization's billing drive/);
  });

  it("never remembers one of the account's own private drives as an organization drive", async () => {
    const reactor = memoryReactor();
    ownDevice(reactor, "local-1", [
      indexActions.connectPersonalDrive(PERSONAL),
    ]);
    reactor.drives.set("local-1", []);
    reactor.drives.set(PERSONAL.driveId, []);
    reactor.remotes.push({
      driveId: PERSONAL.driveId,
      url: PERSONAL.graphqlEndpoint,
    });
    for (const opened of [PERSONAL.driveId, "local-1"]) {
      const registry = createIndexRegistry({
        port: reactor.port,
        anchors: reactor.anchors,
        organizationDriveId: opened,
      });
      expect(
        await loadPrivateWorkspace({
          shellAddress: ALICE,
          user: { address: ALICE, chainId: 1 },
          organizationDriveId: opened,
          registry,
          port: reactor.port,
        }),
      ).toMatchObject({ kind: "refused" });
    }
    expect(reactor.anchors.organizationHosts()).toEqual({
      driveIds: [],
      origins: [],
    });
  });
});

describe("private profile (ADR 0016)", () => {
  const LATER = "2026-12-15T13:00:00.000Z";
  const PROFILE = {
    id: { taxId: "NL123", corpRegId: "KVK456" },
    name: "Alice Consulting",
    address: {
      streetAddress: "Keizersgracht 1",
      extendedAddress: null,
      city: "Amsterdam",
      postalCode: "1015 CJ",
      country: "NL",
      stateProvince: null,
    },
    contactInfo: { tel: "+31 20 555 0100", email: "alice@example.com" },
    country: "NL",
    currency: "EUR",
    paymentRouting: {
      bank: {
        name: "Example Bank",
        address: {
          streetAddress: "Bank Street 2",
          extendedAddress: null,
          city: "Amsterdam",
          postalCode: "1000 AA",
          country: "NL",
          stateProvince: null,
        },
        ABA: null,
        BIC: "EXABNL2A",
        SWIFT: null,
        accountNum: "NL91EXAB0000000001",
        accountType: "CHECKING" as const,
        beneficiary: "Alice Consulting",
        memo: "Invoice payment",
        intermediaryBank: {
          name: "Intermediary Bank",
          address: null,
          ABA: null,
          BIC: "INTENL2A",
          SWIFT: null,
          accountNum: "9988",
          accountType: null,
          beneficiary: null,
          memo: null,
        },
      },
      wallet: {
        rpc: "https://ethereum-rpc.publicnode.com",
        chainName: "Ethereum",
        chainId: "1",
        address: "0x1111111111111111111111111111111111111111",
      },
    },
  };

  it("saves the profile privately and prefills a new draft issuer and payment routing", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: PROFILE,
      now: AT,
    });
    expect(reactor.writes).toEqual([
      "drive:local-1",
      "index:local-1",
      "index-ops:local-1",
      "profile:local-1",
      "profile-ops:local-1",
    ]);
    expect(reactor.drives.get(ORG_DRIVE)).toEqual([]);
    expect([...reactor.profiles.values()].map((p) => p.driveId)).toEqual([
      "local-1",
    ]);

    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.profile?.state.name).toBe("Alice Consulting");
    expect(view.profile?.location).toBe("device");
    const draftId = await view.create();
    const draftState = reactor.invoices.get(draftId)?.doc.state.global;
    expect(draftState?.currency).toBe("EUR");
    const issuer = draftState?.issuer;
    expect(issuer).toEqual({
      id: { taxId: "NL123", corpRegId: "KVK456" },
      name: "Alice Consulting",
      address: {
        streetAddress: "Keizersgracht 1",
        extendedAddress: null,
        city: "Amsterdam",
        postalCode: "1015 CJ",
        country: "NL",
        stateProvince: null,
      },
      contactInfo: { tel: "+31 20 555 0100", email: "alice@example.com" },
      country: "NL",
      paymentRouting: {
        bank: {
          name: "Example Bank",
          address: {
            streetAddress: "Bank Street 2",
            extendedAddress: null,
            city: "Amsterdam",
            postalCode: "1000 AA",
            country: "NL",
            stateProvince: null,
          },
          ABA: null,
          BIC: "EXABNL2A",
          SWIFT: null,
          accountNum: "NL91EXAB0000000001",
          accountType: "CHECKING",
          beneficiary: "Alice Consulting",
          memo: "Invoice payment",
          intermediaryBank: {
            name: "Intermediary Bank",
            address: {
              streetAddress: null,
              extendedAddress: null,
              city: null,
              postalCode: null,
              country: null,
              stateProvince: null,
            },
            ABA: null,
            BIC: "INTENL2A",
            SWIFT: null,
            accountNum: "9988",
            accountType: null,
            beneficiary: null,
            memo: null,
          },
        },
        wallet: {
          rpc: "https://ethereum-rpc.publicnode.com",
          chainName: "Ethereum",
          chainId: "1",
          address: "0x1111111111111111111111111111111111111111",
        },
      },
    });
    expect(reactor.writes.at(-1)).toBe("invoice:local-1");
  });

  it("prefills the default currency into new drafts only", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: { ...PROFILE, currency: "EUR" },
      now: AT,
    });
    const firstView = await load();
    if (firstView.kind !== "ready") throw new Error(firstView.reason);
    const firstDraft = await firstView.create();
    const first = reactor.invoices.get(firstDraft)?.doc;
    expect(first?.state.global.currency).toBe("EUR");
    const firstRevision = first?.header.revision.global;

    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: { ...PROFILE, currency: "USD" },
      now: LATER,
    });
    const secondView = await load();
    if (secondView.kind !== "ready") throw new Error(secondView.reason);
    const secondDraft = await secondView.create();

    expect(reactor.invoices.get(firstDraft)?.doc.state.global.currency).toBe(
      "EUR",
    );
    expect(reactor.invoices.get(firstDraft)?.doc.header.revision.global).toBe(
      firstRevision,
    );
    expect(reactor.invoices.get(secondDraft)?.doc.state.global.currency).toBe(
      "USD",
    );
  });

  it("never overwrites an existing draft when the profile changes later", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: PROFILE,
      now: AT,
    });
    const firstView = await load();
    if (firstView.kind !== "ready") throw new Error(firstView.reason);
    const firstDraft = await firstView.create();
    const firstIssuer =
      reactor.invoices.get(firstDraft)?.doc.state.global.issuer;
    const firstRevision =
      reactor.invoices.get(firstDraft)?.doc.header.revision.global;

    const changed = {
      ...PROFILE,
      name: "Alice Studio",
      paymentRouting: {
        bank: null,
        wallet: {
          rpc: "https://base-mainnet.public.blastapi.io",
          chainName: "Base",
          chainId: "8453",
          address: "0x2222222222222222222222222222222222222222",
        },
      },
    };
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: changed,
      now: LATER,
    });
    expect(reactor.profiles.size).toBe(1);
    const secondView = await load();
    if (secondView.kind !== "ready") throw new Error(secondView.reason);
    expect(secondView.profile?.state.name).toBe("Alice Studio");
    const secondDraft = await secondView.create();

    const firstAfter = reactor.invoices.get(firstDraft)?.doc;
    expect(firstAfter?.state.global.issuer).toEqual(firstIssuer);
    expect(firstAfter?.header.revision.global).toBe(firstRevision);
    expect(
      reactor.invoices.get(secondDraft)?.doc.state.global.issuer,
    ).toMatchObject({
      name: "Alice Studio",
      paymentRouting: {
        bank: null,
        wallet: {
          chainName: "Base",
          chainId: "8453",
          address: "0x2222222222222222222222222222222222222222",
        },
      },
    });
  });

  it("stores the profile in the personal Switchboard drive when connected", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await connectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      verified,
      now: new Date("2026-12-15T12:00:00Z"),
    });
    reactor.drives.set("personal-drive", []);
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: PROFILE,
      now: AT,
    });
    expect([...reactor.profiles.values()].map((p) => p.driveId)).toEqual([
      "personal-drive",
    ]);
    expect(reactor.drives.get(ORG_DRIVE)).toEqual([]);
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.profile?.location).toBe("personal");
    expect(view.profile?.driveId).toBe("personal-drive");
  });

  it("refuses an invalid profile without creating a document", async () => {
    const { reactor, registry, account } = aliceSetup();
    await expect(
      savePrivateProfile({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        values: { ...PROFILE, name: " " },
        now: AT,
      }),
    ).rejects.toThrow(/INVALID_INPUT \[name\]: Enter your legal entity name\./);
    expect(reactor.writes).toEqual([]);
    expect(reactor.profiles.size).toBe(0);
  });

  it("refuses to save the profile while its private drive syncs with the organization's host", async () => {
    const { reactor, registry, account } = aliceSetup();
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: PROFILE,
      now: AT,
    });
    reactor.remotes.push({ driveId: "local-1", url: ORG_URL });
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    await expect(
      savePrivateProfile({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        values: PROFILE,
        now: LATER,
      }),
    ).rejects.toThrow(/organization's host/);
  });
});

describe("reconnecting a personal drive from a second device (B5)", () => {
  it("lists the drafts a first device made once the second device connects the same drive, and never reads the first device's index", async () => {
    // Device 1 connects the personal drive and makes a draft in it.
    const first = aliceSetup();
    await connectPersonalDrive({
      account: first.account,
      registry: first.registry,
      port: first.reactor.port,
      organizationDriveId: ORG_DRIVE,
      verified,
      now: new Date("2026-12-15T12:00:00Z"),
    });
    first.reactor.drives.set("personal-drive", []);
    const view1 = await first.load();
    if (view1.kind !== "ready") throw new Error(view1.reason);
    const draftId = await view1.create();

    // Device 2 is a fresh reactor for the same account. Sync brings it the
    // draft and device 1's index, which it must ignore.
    const second = aliceSetup();
    plantedDevice(second.reactor, "personal-drive", [
      indexActions.connectPersonalDrive(PERSONAL),
    ]);
    second.reactor.drives.set("personal-drive", [
      ...(second.reactor.drives.get("personal-drive") ?? []),
      draftId,
    ]);
    const before = await second.load();
    if (before.kind !== "ready") throw new Error(before.reason);
    expect(before.record).toMatchObject({ destination: "device" });
    expect(before.drafts).toEqual([]);

    await connectPersonalDrive({
      account: second.account,
      registry: second.registry,
      port: second.reactor.port,
      organizationDriveId: ORG_DRIVE,
      verified,
      now: new Date("2026-12-16T09:00:00Z"),
    });
    const after = await second.load();
    if (after.kind !== "ready") throw new Error(after.reason);
    expect(after.record).toMatchObject({
      destination: "personal",
      personal: { driveId: "personal-drive" },
    });
    expect(after.drafts.map((d) => [d.document.header.id, d.location])).toEqual(
      [[draftId, "personal"]],
    );
    expect(second.reactor.remotes).toEqual([
      { driveId: "personal-drive", url: "https://alice.example/graphql" },
    ]);
  });
});
