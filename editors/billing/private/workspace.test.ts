import { describe, expect, it } from "vitest";
import {
  createIndexRegistry,
  DEVICE_DRIVE_SYNCING_REASON,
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
import { BillingPrivateIndex } from "./private-index-model.js";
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

/** Alice's device index, created earlier on this device: a loose document. */
function ownDevice(
  reactor: MemoryReactor,
  then: Parameters<MemoryReactor["ownIndex"]>[2] = [],
) {
  return reactor.ownIndex(null, accountOf(ALICE), then);
}

/** A device-only draft Alice made earlier: loose, bound to Alice, and named by her index. */
function ownDraft(reactor: MemoryReactor, indexId: string, name = "Draft") {
  const id = reactor.plantInvoice(null, name);
  const entry = reactor.indexes.get(indexId);
  if (!entry) throw new Error("no index");
  entry.doc = indexActionsApply(entry.doc, id);
  reactor.anchors.bindDocument(accountOf(ALICE), id, "draft");
  return id;
}

function indexActionsApply(
  doc: NonNullable<ReturnType<MemoryReactor["indexes"]["get"]>>["doc"],
  draftId: string,
) {
  return BillingPrivateIndex.reducer(
    doc,
    indexActions.recordDraft({ draftId, at: AT }),
  );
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
  reactor.drives.set(LEDGER, { extra: [] });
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

  it("creates the first draft as a loose document named by a new loose device index, creates no drive, and lists it on the next load (ADR 0021)", async () => {
    const { reactor, load, account } = aliceSetup();
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    expect(first.drafts).toEqual([]);
    expect(first.links).toEqual([]);
    expect(reactor.writes).toEqual([]);

    const id = await first.create();

    // The index is created and initialized, names the draft, and only then
    // is the draft stored.
    expect(reactor.writes).toEqual([
      "index:loose",
      "index-ops:loose",
      "index-ops:loose",
      "invoice:loose",
    ]);
    const [anchor] = reactor.anchors.list(account);
    expect(anchor).toEqual({ documentId: anchor.documentId, driveId: null });
    expect(reactor.indexState(anchor.documentId).draftIds).toEqual([id]);
    expect(reactor.driveIds()).toEqual([ORG_DRIVE]);
    expect(await reactor.port.listParents(id)).toEqual([]);
    expect(await reactor.port.listParents(anchor.documentId)).toEqual([]);
    expect(reactor.remotes).toEqual([]);
    const again = await load();
    if (again.kind !== "ready") throw new Error(again.reason);
    expect(again.indexDocumentIds).toEqual([anchor.documentId]);
    expect(again.privateDriveIds).toEqual([]);
    expect(again.drafts.map((d) => [d.document.header.id, d.location])).toEqual(
      [[id, "device"]],
    );
    await again.create();
    expect(reactor.driveIds()).toEqual([ORG_DRIVE]);
    expect(reactor.writes.filter((w) => w.startsWith("index:"))).toHaveLength(
      1,
    );
  });

  it("lists only the documents the index names, never another invoice in the reactor", async () => {
    const { reactor, load } = aliceSetup();
    const indexId = ownDevice(reactor);
    const own = ownDraft(reactor, indexId, "Mine");
    reactor.plantInvoice(null, "Loose, not named");
    reactor.plantInvoice(ORG_DRIVE, "Organization invoice");
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.drafts.map((d) => d.document.header.id)).toEqual([own]);
  });

  it.each<[string, (r: MemoryReactor) => void]>([
    [
      "names the app drive as its personal drive",
      (r) => {
        ownDevice(r, [
          indexActions.connectPersonalDrive({
            ...PERSONAL,
            driveId: ORG_DRIVE,
          }),
        ]);
      },
    ],
    [
      "names an old device drive as its personal drive",
      (r) => {
        r.oldDeviceDrive(accountOf(ALICE), { driveId: "local-x" });
        r.remotes.push({ driveId: "local-x", url: PERSONAL.graphqlEndpoint });
        ownDevice(r, [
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
      "finds its old device drive syncing somewhere",
      (r) => {
        r.oldDeviceDrive(accountOf(ALICE), { driveId: "local-x" });
        r.remotes.push({
          driveId: "local-x",
          url: "https://somewhere.example/graphql",
        });
      },
    ],
    [
      "finds a draft it names added to a drive",
      (r) => {
        const draft = ownDraft(r, ownDevice(r));
        r.addParent(draft, "some-drive");
      },
    ],
    [
      "finds its personal drive syncing to another host",
      (r) => {
        ownDevice(r, [indexActions.connectPersonalDrive(PERSONAL)]);
        r.drives.set("personal-drive", { extra: [] });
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
        ownDevice(r, [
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
      "cannot find its own index in its old device drive",
      (r) => {
        r.drives.set("local-x", { extra: [] });
        r.storage.setItem(
          `ph-billing:device-index:v1:${accountOf(ALICE)}`,
          JSON.stringify([{ documentId: "gone", driveId: "local-x" }]),
        );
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

  it("refuses, and says so, when its old device drive syncs with the organization's host, and leaves that drive alone", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const old = reactor.oldDeviceDrive(account);
    reactor.remotes.push({ driveId: old.driveId, url: ORG_URL });
    const view = await load();
    expect(view).toMatchObject({
      kind: "refused",
      account,
      recovery: "connect",
    });
    expect(view.kind === "refused" && view.reason).toMatch(
      /is now connected to your organization's host \("https:\/\/org\.example"\)/,
    );
    expect(reactor.drives.has(old.driveId)).toBe(true);
    const writes = reactor.writes.length;
    await expect(registry.ensureIndex(account)).rejects.toThrow(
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
    const named = reactor.plantInvoice(null, "Named by a planted index");
    plantedDevice(reactor, ORG_DRIVE, [steer]);
    plantedDevice(reactor, LEDGER);
    // A loose index with the oldest timestamp: still not this device's.
    reactor.plantIndex(null, [
      indexActions.initializeIndex({
        account: accountOf(ALICE),
        at: "2000-01-01T00:00:00.000Z",
      }),
      steer,
      indexActions.recordDraft({ draftId: named, at: AT }),
    ]);
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record).toEqual({
      version: 1,
      destination: "device",
      personal: null,
    });
    expect(view.drafts).toEqual([]);
    await view.create();
    expect(reactor.writes.filter((w) => w.startsWith("invoice:"))).toEqual([
      "invoice:loose",
    ]);
    expect(await reactor.port.listInvoices(ORG_DRIVE)).toEqual([]);
    expect(await reactor.port.listInvoices(LEDGER)).toEqual([]);
  });

  it("ignores another account's device index on the same device", async () => {
    const { reactor, load } = aliceSetup();
    const bobs = reactor.ownIndex(null, accountOf(BOB));
    ownDraft(reactor, bobs, "Bob's");
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.indexDocumentIds).toEqual([]);
    expect(view.drafts).toEqual([]);
  });

  it("uses the first device index when two tabs raced, and lists drafts and links from both", async () => {
    const { reactor, load } = aliceSetup();
    const a = ownDevice(reactor, [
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
    const b = ownDevice(reactor, [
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
    const draftA = ownDraft(reactor, a, "A");
    const draftB = ownDraft(reactor, b, "B");
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.indexDocumentIds).toEqual([a, b]);
    expect(view.drafts.map((d) => [d.document.header.id, d.location])).toEqual([
      [draftA, "device"],
      [draftB, "device"],
    ]);
    expect(view.links.map((l) => l.submissionId).sort()).toEqual([
      "sub-a",
      "sub-b",
    ]);
  });

  async function personalWorkspace(syncing: boolean) {
    const { reactor, load } = aliceSetup();
    ownDevice(reactor, [indexActions.connectPersonalDrive(PERSONAL)]);
    reactor.drives.set("personal-drive", { extra: [] });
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

  it("waits for a personal drive that was just connected", async () => {
    const { reactor, view } = await personalWorkspace(true);
    reactor.drives.delete("personal-drive");
    reactor.comingDrives.add("personal-drive");
    await view.create();
    expect(reactor.writes).toEqual(["invoice:personal-drive"]);
  });

  it("says so when the personal drive does not arrive, and creates nothing", async () => {
    const { reactor, view } = await personalWorkspace(true);
    reactor.drives.delete("personal-drive");
    await expect(view.create()).rejects.toThrow(/hasn't arrived/);
    expect(reactor.writes).toEqual([]);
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
      "index:loose",
      "index-ops:loose",
      "index-ops:loose",
    ]);
    reactor.drives.set("personal-drive", { extra: [] });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record).toMatchObject({
      destination: "personal",
      personal: { ...verified, confirmedAt: "2026-12-15T12:00:00.000Z" },
    });
    expect(view.privateDriveIds).toEqual(["personal-drive"]);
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
    [
      "an old device drive",
      { driveId: "local-1" },
      /old "Billing · private drafts \(this device\)" drive/,
    ],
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
      /only connects to the host you confirmed/,
    ],
    [
      "a drive syncing without https",
      {
        origin: "http://alice.example",
        graphqlEndpoint: "http://alice.example/graphql",
      },
      /only connects to the host you confirmed/,
    ],
  ])("refuses to connect %s", async (_name, overrides, reason) => {
    const { reactor, registry, account } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    ownDevice(reactor);
    // A retired old device drive: still recognised as a device drive.
    reactor.storage.setItem(
      `ph-billing:device-index:v1:${account}`,
      JSON.stringify([
        { documentId: "old-index", driveId: "local-1", retired: true },
      ]),
    );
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
    const synced = reactor.plantInvoice("personal-drive", "Synced");
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    await disconnectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
    });
    expect(reactor.remotes).toEqual([{ driveId: ORG_DRIVE, url: ORG_URL }]);
    expect(reactor.invoices.get(synced)?.driveId).toBe("personal-drive");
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
    ).rejects.toThrow(/No personal drive/);
    expect(reactor.writes).toHaveLength(before);
  });

  it("disconnect never removes the sync of the app drive or a device-only drive, even when the settings name it", async () => {
    const { reactor, registry, account } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: PERSONAL.graphqlEndpoint });
    ownDevice(reactor, [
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
    // A retired old device drive: still recognised as a device drive.
    own.reactor.storage.setItem(
      `ph-billing:device-index:v1:${account}`,
      JSON.stringify([
        { documentId: "old-index", driveId: "local-1", retired: true },
      ]),
    );
    ownDevice(own.reactor, [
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
    reactor.drives.set("personal-drive", { extra: [] });
    await setDraftDestination({ account, registry, destination: "device" });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record).toMatchObject({
      destination: "device",
      personal: { driveId: "personal-drive" },
    });
    await view.create();
    expect(reactor.writes.at(-1)).toBe("invoice:loose");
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
    ).rejects.toThrow(/Connect a personal drive/);
  });

  it("names the account on a refusal caused by this device's settings, so they can be reset, but not on an identity refusal", async () => {
    const reactor = memoryReactor();
    const registry = registryFor(reactor);
    const account = accountOf(ALICE);
    const indexId = ownDevice(reactor, [
      indexActions.connectPersonalDrive({ ...PERSONAL, driveId: ORG_DRIVE }),
    ]);
    const draft = ownDraft(reactor, indexId);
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
    // private index; the old drafts stay on the device, unlisted.
    await resetPrivateSpace({ account, registry });
    const reset = await loadPrivateWorkspace({
      ...base,
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
    });
    if (reset.kind !== "ready") throw new Error(reset.reason);
    expect(reset.drafts).toEqual([]);
    expect(reactor.invoices.has(draft)).toBe(true);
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
    reactor.drives.set(PERSONAL.driveId, { extra: [] });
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
    expect(view.record.personal?.driveId).toBe(PERSONAL.driveId);
    await view.create();
    expect(reactor.writes.filter((w) => w.startsWith("invoice:"))).toEqual([
      "invoice:loose",
    ]);
    expect(await reactor.port.listInvoices(LEDGER)).toEqual([]);
  });

  it("A2: Billing's own disconnect writes only to this device's index, and reconnecting works", async () => {
    const { reactor, registry, account } = aliceSetup();
    reactor.drives.set(PERSONAL.driveId, { extra: [] });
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
      record: { personal: null },
    });
    await connect();
    expect(reactor.remotes).toEqual([
      { driveId: PERSONAL.driveId, url: PERSONAL.graphqlEndpoint },
    ]);
  });

  it("B: an old device drive that syncs with the organization's host refuses instead of opening empty, and is never folded", async () => {
    const { reactor, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const old = reactor.oldDeviceDrive(account);
    reactor.remotes.push({ driveId: old.driveId, url: ORG_URL });
    expect((await load()).kind).toBe("refused");
    expect(reactor.drives.has(old.driveId)).toBe(true);
  });

  it("C: in the 'started syncing' refusal, Disconnect reports it and Reset starts a new private space, leaving that drive alone", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const old = reactor.oldDeviceDrive(account);
    reactor.remotes.push({
      driveId: old.driveId,
      url: "https://elsewhere.example/graphql",
    });
    const refused = await load();
    expect(refused).toMatchObject({
      kind: "refused",
      reason: DEVICE_DRIVE_SYNCING_REASON,
      recovery: "reset",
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
    expect(view.drafts).toEqual([]);
    await view.create();
    expect(reactor.writes.at(-1)).toBe("invoice:loose");
    // A syncing drive is never folded or deleted.
    expect(reactor.drives.has(old.driveId)).toBe(true);
    expect(view.retiredDriveIds).toEqual([old.driveId]);
  });

  it("Reset retires the device anchors even when the index reads fine (B2)", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    const draft = await view.create();
    const before = await registry.read(account);
    expect(before.kind).toBe("ok");
    await resetPrivateSpace({ account, registry });
    const after = await registry.read(account);
    expect(after).toEqual({
      kind: "empty",
      retiredDriveIds: [],
    });
    // Nothing is deleted: the draft stays on the device, unlisted.
    expect(reactor.invoices.has(draft)).toBe(true);
    const fresh = await load();
    if (fresh.kind !== "ready") throw new Error(fresh.reason);
    expect(fresh.drafts).toEqual([]);
  });

  it("C: Reset also recovers when this device's index is gone from its old drive", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.drives.set("local-x", { extra: [] });
    reactor.storage.setItem(
      `ph-billing:device-index:v1:${account}`,
      JSON.stringify([{ documentId: "gone", driveId: "local-x" }]),
    );
    expect(await load()).toMatchObject({
      kind: "refused",
      recovery: "reset",
    });
    await resetPrivateSpace({ account, registry });
    expect((await load()).kind).toBe("ready");
    expect(reactor.drives.has("local-x")).toBe(true);
  });

  it("D: two concurrent first uses make one device index and no drive", async () => {
    const { reactor, registry, account } = aliceSetup();
    const [a, b] = await Promise.all([
      registry.ensureIndex(account),
      registry.ensureIndex(account),
    ]);
    expect(a).toBe(b);
    expect(reactor.indexes.size).toBe(1);
    expect(reactor.driveIds()).toEqual([ORG_DRIVE]);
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
      /cannot keep a draft on this device/,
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
    expect(reactor.driveIds()).toEqual([ORG_DRIVE]);
    expect(reactor.indexes.size).toBe(1);
    expect(reactor.anchors.list(account)).toHaveLength(1);
    expect(legacy.items.size).toBe(0);
  });

  it("P3: Reset is refused while an old device drive syncs with the organization's host; removing that sync reopens it", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const old = reactor.oldDeviceDrive(account);
    reactor.remotes.push({ driveId: old.driveId, url: ORG_URL });

    const refused = await load();
    expect(refused).toMatchObject({ kind: "refused", recovery: "connect" });
    expect(refused.kind === "refused" && refused.reason).toMatch(
      /organization's host \("https:\/\/org\.example"\)/,
    );
    expect(refused.kind === "refused" && refused.reason).not.toMatch(/reset/i);
    await expect(resetPrivateSpace({ account, registry })).rejects.toThrow(
      /organization's host/,
    );
    expect(reactor.anchors.list(account)).toHaveLength(1);
    expect((await load()).kind).toBe("refused");

    reactor.dropRemotes(old.driveId);
    // Old device drives are not migrated; removing the org sync leaves only the resettable refusal.
    expect(await load()).toMatchObject({ kind: "refused", recovery: "reset" });
  });

  it("P3: a drive retired by Reset that later syncs with the organization's host closes the space again", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const old = reactor.oldDeviceDrive(account);
    expect(await load()).toMatchObject({ kind: "refused", recovery: "reset" });
    await resetPrivateSpace({ account, registry });
    const fresh = await load();
    if (fresh.kind !== "ready") throw new Error(fresh.reason);
    expect(fresh.retiredDriveIds).toEqual([old.driveId]);
    await fresh.create();
    expect(reactor.anchors.list(account)).toHaveLength(1);

    reactor.remotes.push({
      driveId: old.driveId,
      url: "https://ORG.example./graphql",
    });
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

  it("P4: a parent the device index gained stops the next draft before it is stored", async () => {
    const { reactor, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    await first.create();
    const [{ documentId: indexId }] = reactor.anchors.list(accountOf(ALICE));
    // Someone adds the index to a drive before the next draft.
    reactor.addParent(indexId, LEDGER);
    expect((await load()).kind).toBe("refused");
    const invoices = reactor.invoices.size;
    await expect(first.create()).rejects.toThrow(/another drive/);
    expect(reactor.invoices.size).toBe(invoices);
  });

  it("P4: no remote on the organization's host stops a device draft, which is in no drive", async () => {
    const { reactor, load } = aliceSetup();
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    const id = await view.create();
    expect(reactor.writes.at(-1)).toBe("invoice:loose");
    expect(await reactor.port.listParents(id)).toEqual([]);
  });
});

describe("an open draft stops writing when it is no longer private (M-a, ADR 0021)", () => {
  const device = {
    version: 1,
    destination: "device",
    personal: null,
  } as const;
  const personal = {
    version: 1,
    destination: "personal",
    personal: PERSONAL,
  } as const;
  const org = { driveId: ORG_DRIVE, url: ORG_URL };

  it("allows a loose device draft whatever drives sync, and stops it when it gains a parent", async () => {
    const reactor = memoryReactor();
    const draft = reactor.plantInvoice(null, "Mine");
    const check = (remotes: { driveId: string; url: string | null }[] | null) =>
      draftWriteProblem({
        port: reactor.port,
        documentId: draft,
        what: "This draft",
        driveId: null,
        location: "device",
        record: device,
        organizationDriveId: ORG_DRIVE,
        remotes,
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      });
    expect(await check([org])).toBeNull();
    expect(await check(null)).toMatch(/cannot keep a draft on this device/);
    reactor.addParent(draft, ORG_DRIVE);
    expect(await check([org])).toMatch(
      /added to another drive or document, so/,
    );
    reactor.removeParent(draft, ORG_DRIVE);
    expect(await check([org])).toBeNull();
    // A device draft that is in a drive is not one Billing made.
    expect(
      await draftWriteProblem({
        port: reactor.port,
        documentId: draft,
        what: "This draft",
        driveId: ORG_DRIVE,
        location: "device",
        record: device,
        organizationDriveId: ORG_DRIVE,
        remotes: [org],
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      }),
    ).toMatch(/in a drive, not in your private space/);
  });

  it("fails closed when the parents cannot be read", async () => {
    const reactor = memoryReactor();
    const draft = reactor.plantInvoice(null, "Mine");
    reactor.port.listParents = () => Promise.reject(new Error("offline"));
    await expect(
      draftWriteProblem({
        port: reactor.port,
        documentId: draft,
        what: "This draft",
        driveId: null,
        location: "device",
        record: device,
        organizationDriveId: ORG_DRIVE,
        remotes: [org],
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      }),
    ).rejects.toThrow(/offline/);
  });

  it("allows a personal draft only with the confirmed endpoint, in no other drive", async () => {
    const reactor = memoryReactor();
    const draft = reactor.plantInvoice(PERSONAL.driveId, "Personal");
    const check = (
      remotes: { driveId: string; url: string | null }[],
      record: typeof personal | typeof device = personal,
    ) =>
      draftWriteProblem({
        port: reactor.port,
        documentId: draft,
        what: "This draft",
        driveId: PERSONAL.driveId,
        location: "personal",
        record,
        organizationDriveId: ORG_DRIVE,
        remotes,
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      });
    const mine = { driveId: PERSONAL.driveId, url: PERSONAL.graphqlEndpoint };
    expect(await check([org, mine])).toBeNull();
    expect(await check([org])).toBeNull(); // sync stopped: writes stay on the device
    expect(
      await check([org, mine, { driveId: PERSONAL.driveId, url: ORG_URL }]),
    ).toMatch(/connected to "https:\/\/org\.example\/graphql" instead of/);
    expect(await check([org, mine], device)).toMatch(
      /no longer your personal drive/,
    );
    // The personal host turns out to serve the organization (trailing dot too).
    expect(
      await check([
        { driveId: ORG_DRIVE, url: "https://ALICE.example.:443/graphql" },
        mine,
      ]),
    ).toMatch(/serves your organization's billing drive/);
    reactor.addParent(draft, LEDGER);
    expect(await check([org, mine])).toMatch(/another drive or document, so/);
  });

  it("closes the open space when a retired drive or the personal drive gains a remote it must not have", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    reactor.remotes.push(org);
    const old = reactor.oldDeviceDrive(account);
    await resetPrivateSpace({ account, registry });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.retiredDriveIds).toEqual([old.driveId]);
    const problem = () =>
      privateSpaceProblem({
        view,
        organizationDriveId: ORG_DRIVE,
        remotes: reactor.port.listRemotes(),
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      });
    expect(problem()).toBeNull();
    reactor.remotes.push({ driveId: old.driveId, url: ORG_URL });
    expect(problem()).toMatch(/reset earlier/);
    reactor.dropRemotes(old.driveId);
    expect(problem()).toBeNull();
    reactor.port.listRemotes = () => null;
    expect(problem()).toMatch(/cannot keep a draft on this device/);
  });
});

describe("a private document that also sits in another drive (L-a)", () => {
  it("refuses a device index that another drive also lists", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await registry.ensureIndex(account);
    const [{ documentId }] = reactor.anchors.list(account);
    reactor.addParent(documentId, LEDGER);
    const view = await load();
    expect(view).toMatchObject({ kind: "refused", recovery: "connect" });
    expect(view.kind === "refused" && view.reason).toMatch(
      /private-draft settings has been added to another drive or document, so/,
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
      /another drive or document, so/,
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
    ownDevice(reactor, [
      indexActions.connectPersonalDrive({ ...PERSONAL, ...onOrgA }),
    ]);
    reactor.drives.set("local-1", { extra: [] });
    reactor.drives.set(PERSONAL.driveId, { extra: [] });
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
      await draftWriteProblem({
        port: reactor.port,
        documentId: "draft-1",
        what: "This draft",
        driveId: PERSONAL.driveId,
        location: "personal",
        record: {
          version: 1,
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
    reactor.ownIndex(null, accountOf(ALICE), [
      indexActions.connectPersonalDrive(PERSONAL),
    ]);
    reactor.oldDeviceDrive(accountOf(ALICE), { driveId: "local-1" });
    reactor.drives.set(PERSONAL.driveId, {});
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
      const got = await loadPrivateWorkspace({
        shellAddress: ALICE,
        user: { address: ALICE, chainId: 1 },
        organizationDriveId: opened,
        registry,
        port: reactor.port,
      });
      expect(got).toMatchObject({ kind: "refused" });
    }
    expect(reactor.anchors.organizationHosts()).toEqual({
      driveIds: [],
      origins: [],
    });
  });

  it("refuses another account opening Alice's confirmed personal drive without misclassifying it as an organization drive (M4)", async () => {
    const reactor = memoryReactor();
    const ctx = (org = ORG_DRIVE, address = ALICE) => ({
      shellAddress: address,
      user: { address, chainId: 1 },
      organizationDriveId: org,
      port: reactor.port,
      registry: createIndexRegistry({
        port: reactor.port,
        anchors: reactor.anchors,
        organizationDriveId: org,
      }),
    });
    reactor.plantInvoice(PERSONAL.driveId);
    await connectPersonalDrive({
      ...ctx(),
      account: accountOf(ALICE),
      verified: PERSONAL,
      now: new Date(AT),
    });
    expect((await loadPrivateWorkspace(ctx())).kind).toBe("ready");
    expect((await loadPrivateWorkspace(ctx(PERSONAL.driveId))).kind).toBe(
      "refused",
    );

    const bobsView = await loadPrivateWorkspace(ctx(PERSONAL.driveId, BOB));
    expect(bobsView).toMatchObject({
      kind: "refused",
      recovery: "none",
    });
    expect(bobsView.kind === "refused" && bobsView.reason).not.toContain(ALICE);
    expect(reactor.anchors.organizationHosts().driveIds).not.toContain(
      PERSONAL.driveId,
    );

    // Alice's normal load still works, and the personal drive stays recognized even after Reset.
    expect((await loadPrivateWorkspace(ctx())).kind).toBe("ready");
    await resetPrivateSpace({
      account: accountOf(ALICE),
      registry: ctx().registry,
    });
    expect((await loadPrivateWorkspace(ctx(PERSONAL.driveId, BOB))).kind).toBe(
      "refused",
    );
  });

  it("repairs a personal drive that was previously misclassified as an organization drive using verified provenance (M4)", async () => {
    const reactor = memoryReactor();
    const account = accountOf(ALICE);
    reactor.drives.set(PERSONAL.driveId, {});
    reactor.remotes.push(
      { driveId: ORG_DRIVE, url: ORG_URL },
      { driveId: PERSONAL.driveId, url: PERSONAL.graphqlEndpoint },
    );
    reactor.ownIndex(null, account, [
      indexActions.connectPersonalDrive(PERSONAL),
    ]);
    // Simulate a legacy misclassified entry before this fix.
    reactor.anchors.rememberOrganizationDrive({
      driveId: PERSONAL.driveId,
      origins: [PERSONAL.origin],
    });
    expect(reactor.anchors.organizationHosts().driveIds).toContain(
      PERSONAL.driveId,
    );

    const view = await loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId: ORG_DRIVE,
      registry: registryFor(reactor),
      port: reactor.port,
    });
    expect(view.kind).toBe("ready");
    expect(reactor.anchors.organizationHosts().driveIds).not.toContain(
      PERSONAL.driveId,
    );
    expect(reactor.anchors.organizationHosts().origins).not.toContain(
      PERSONAL.origin,
    );
    expect(reactor.anchors.isPersonalDrive(PERSONAL.driveId)).toBe(true);
  });

  it("reports missing browser storage before classifying the open drive as private (L1)", async () => {
    const reactor = memoryReactor();
    const registry = createIndexRegistry({
      port: reactor.port,
      anchors: null,
      organizationDriveId: ORG_DRIVE,
    });
    const view = await loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId: ORG_DRIVE,
      registry,
      port: reactor.port,
    });
    expect(view).toMatchObject({
      kind: "refused",
      recovery: "none",
      reason: expect.stringMatching(/keeps nothing for this site/i) as unknown,
    });
    expect(view.kind === "refused" && view.reason).not.toMatch(
      /holds private drafts/,
    );
  });

  it("creates an empty draft before applying profile prefill so a failed isolation check stores no profile data (H4)", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: { name: "Private issuer", currency: "EUR" },
      now: AT,
    });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    const realListParents = reactor.port.listParents.bind(reactor.port);
    reactor.port.listParents = async (id) => {
      if (reactor.invoices.has(id)) throw new Error("offline");
      return realListParents(id);
    };
    await expect(view.create()).rejects.toThrow("offline");
    for (const entry of reactor.invoices.values()) {
      expect(JSON.stringify(entry.doc.state.global.issuer)).not.toContain(
        "Private issuer",
      );
      expect(entry.doc.state.global.currency).not.toBe("EUR");
    }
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
    // The index names the profile before it is stored; no drive is made.
    expect(reactor.writes).toEqual([
      "index:loose",
      "index-ops:loose",
      "index-ops:loose",
      "profile:loose",
      "profile-ops:loose",
    ]);
    expect(reactor.driveIds()).toEqual([ORG_DRIVE]);
    const [profileId] = reactor.profiles.keys();
    expect(reactor.profiles.get(profileId)?.driveId).toBeNull();
    expect(await reactor.port.listParents(profileId)).toEqual([]);
    const [anchor] = reactor.anchors.list(account);
    expect(reactor.indexState(anchor.documentId).profileIds).toEqual([
      profileId,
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
      id: { taxId: null, corpRegId: "NL123" },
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
    expect(reactor.writes.slice(-2)).toEqual([
      "invoice:loose",
      "invoice-ops:loose",
    ]);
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
    reactor.drives.set("personal-drive", { extra: [] });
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
    expect(reactor.driveIds().sort()).toEqual([ORG_DRIVE, "personal-drive"]);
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

  it("refuses to save the profile once it has been added to a drive, and writes nothing (ADR 0021)", async () => {
    const { reactor, registry, account } = aliceSetup();
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: PROFILE,
      now: AT,
    });
    const [profileId] = reactor.profiles.keys();
    reactor.addParent(profileId, ORG_DRIVE);
    reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    const before = reactor.writes.length;
    await expect(
      savePrivateProfile({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        values: PROFILE,
        now: LATER,
      }),
    ).rejects.toThrow(/added to another drive or document, so/);
    expect(reactor.writes).toHaveLength(before);
  });

  it("refuses to save the personal profile while the personal drive syncs with the organization's host", async () => {
    const { reactor, registry, account } = aliceSetup();
    await connectPersonalDrive({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      verified,
      now: new Date("2026-12-15T12:00:00Z"),
    });
    reactor.drives.set("personal-drive", { extra: [] });
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: PROFILE,
      now: AT,
    });
    reactor.remotes.push({
      driveId: ORG_DRIVE,
      url: "https://alice.example/graphql",
    });
    const before = reactor.writes.length;
    await expect(
      savePrivateProfile({
        account,
        registry,
        port: reactor.port,
        organizationDriveId: ORG_DRIVE,
        values: PROFILE,
        now: LATER,
      }),
    ).rejects.toThrow(/organization's billing drive/);
    expect(reactor.writes).toHaveLength(before);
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
    first.reactor.drives.set("personal-drive", { extra: [] });
    const view1 = await first.load();
    if (view1.kind !== "ready") throw new Error(view1.reason);
    const draftId = await view1.create();

    // Device 2 is a fresh reactor for the same account. Sync brings it the
    // draft and device 1's index, which it must ignore.
    const second = aliceSetup();
    plantedDevice(second.reactor, "personal-drive", [
      indexActions.connectPersonalDrive(PERSONAL),
    ]);
    const synced = first.reactor.invoices.get(draftId);
    if (!synced) throw new Error("no draft");
    second.reactor.invoices.set(draftId, synced);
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

describe("organization billing details payer prefill (ADR 0022)", () => {
  const AT = "2026-12-16T10:00:00.000Z";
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
    paymentRouting: null,
  };
  const ORG_BILLING_DETAILS = {
    legalName: "Acme Foundation AG",
    taxId: "CHE-123.456.789",
    corpRegId: "CH-020.3.123.456-7",
    address: {
      streetAddress: "Bahnhofstrasse 10",
      extendedAddress: "Floor 3",
      city: "Zurich",
      stateProvince: "ZH",
      postalCode: "8001",
      country: "CH",
    },
    email: "billing@acme.example",
    tel: "+41 44 555 0100",
  };

  it("prefills payer from organization billing details and issuer from private profile", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: PROFILE,
      now: AT,
    });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);

    const draftId = await view.create({
      organizationBillingDetails: ORG_BILLING_DETAILS,
    });
    const draftState = reactor.invoices.get(draftId)?.doc.state.global;

    expect(draftState?.issuer).toMatchObject({
      name: "Alice Consulting",
      id: { taxId: null, corpRegId: "NL123" },
      country: "NL",
      contactInfo: { email: "alice@example.com", tel: "+31 20 555 0100" },
    });
    expect(draftState?.payer).toEqual({
      id: { taxId: "CHE-123.456.789", corpRegId: null },
      name: "Acme Foundation AG",
      address: {
        streetAddress: "Bahnhofstrasse 10",
        extendedAddress: "Floor 3",
        city: "Zurich",
        stateProvince: "ZH",
        postalCode: "8001",
        country: "CH",
      },
      contactInfo: {
        email: "billing@acme.example",
        tel: "+41 44 555 0100",
      },
      country: "CH",
      paymentRouting: null,
    });
  });

  it("starts a draft with the invoice number and issue date it is given, and leaves both empty otherwise", async () => {
    const { reactor, load } = aliceSetup();
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);

    const numbered = await view.create({
      invoiceNo: " INV-2026-0003 ",
      dateIssued: "2026-12-17",
    });
    const state = reactor.invoices.get(numbered)?.doc.state.global;
    expect(state?.invoiceNo).toBe("INV-2026-0003");
    expect(state?.dateIssued).toContain("2026-12-17");
    expect(state?.status).toBe("DRAFT");

    const plain = await view.create();
    const empty = reactor.invoices.get(plain)?.doc.state.global;
    expect(empty?.invoiceNo ?? "").toBe("");
    expect(empty?.dateIssued ?? "").toBe("");
  });

  it("falls back to corpRegId when taxId is null, matching issuer prefill", async () => {
    const { reactor, load } = aliceSetup();
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);

    const draftId = await view.create({
      organizationBillingDetails: {
        ...ORG_BILLING_DETAILS,
        taxId: null,
        corpRegId: "REG-999",
      },
    });
    const draftState = reactor.invoices.get(draftId)?.doc.state.global;
    expect(draftState?.payer.id).toEqual({
      taxId: "REG-999",
      corpRegId: null,
    });
  });

  it("leaves payer empty when organization billing details are null", async () => {
    const { reactor, registry, account, load } = aliceSetup();
    await savePrivateProfile({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      values: PROFILE,
      now: AT,
    });
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);

    const draftId = await view.create({ organizationBillingDetails: null });
    const draftState = reactor.invoices.get(draftId)?.doc.state.global;
    expect(draftState?.issuer.name).toBe("Alice Consulting");
    expect(draftState?.payer).toEqual({
      id: null,
      name: null,
      address: null,
      contactInfo: null,
      country: null,
      paymentRouting: null,
    });
  });

  it("does not touch existing drafts when organization billing details change later", async () => {
    const { reactor, load } = aliceSetup();
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);

    const firstId = await view.create({
      organizationBillingDetails: ORG_BILLING_DETAILS,
    });
    const firstBefore = structuredClone(
      reactor.invoices.get(firstId)?.doc.state.global.payer,
    );
    const firstRevision =
      reactor.invoices.get(firstId)?.doc.header.revision.global;

    const secondId = await view.create({
      organizationBillingDetails: {
        ...ORG_BILLING_DETAILS,
        legalName: "Updated Org GmbH",
        email: "new@acme.example",
      },
    });

    expect(reactor.invoices.get(firstId)?.doc.state.global.payer).toEqual(
      firstBefore,
    );
    expect(reactor.invoices.get(firstId)?.doc.header.revision.global).toBe(
      firstRevision,
    );
    expect(reactor.invoices.get(secondId)?.doc.state.global.payer.name).toBe(
      "Updated Org GmbH",
    );
    expect(
      reactor.invoices.get(secondId)?.doc.state.global.payer.contactInfo?.email,
    ).toBe("new@acme.example");
  });

  it("creates an empty draft first and skips payer prefill if isolation fails", async () => {
    const { reactor, load } = aliceSetup();
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);

    const origCreate = reactor.port.createInvoice.bind(reactor.port);
    reactor.port.createInvoice = async (input) => {
      const id = await origCreate(input);
      // Simulate an unexpected parent appearing right after empty creation.
      reactor.addParent(id, ORG_DRIVE);
      return id;
    };

    await expect(
      view.create({ organizationBillingDetails: ORG_BILLING_DETAILS }),
    ).rejects.toThrow();

    const [created] = [...reactor.invoices.values()];
    expect(created.doc.state.global.payer.name).toBeNull();
  });
});
