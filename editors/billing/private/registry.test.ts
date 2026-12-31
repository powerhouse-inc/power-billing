import { describe, expect, it, vi } from "vitest";
import {
  accountKeyFor,
  browserLock,
  createIndexRegistry,
  LEGACY_DRIVE_NOT_MIGRATED_REASON,
  PrivateSpaceRefusal,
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

/** The index documents in `driveId` (null: loose), by state. */
function indexesIn(reactor: MemoryReactor, driveId: string | null) {
  return [...reactor.indexes.values()]
    .filter((entry) => entry.driveId === driveId)
    .map((entry) => entry.doc.state.global);
}

const looseIndexes = (reactor: MemoryReactor) => indexesIn(reactor, null);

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
    await registry.ensureIndex(account);
    expect(await registry.read(account)).toMatchObject({ kind: "ok" });
    expect(await registry.read(accountOf(BOB))).toMatchObject({
      kind: "empty",
    });
    expect(await registry.read(accountOf(ALICE, 10))).toEqual({
      kind: "empty",
      retiredDriveIds: [],
    });
  });

  it("creates the device index as a loose document, in no drive, and never creates a drive (ADR 0021)", async () => {
    const { reactor, registry, account } = setup();
    const indexId = await registry.ensureIndex(account);
    expect(await registry.ensureIndex(account)).toBe(indexId);
    expect(reactor.driveIds()).toEqual([ORG_DRIVE]);
    expect(await reactor.port.listParents(indexId)).toEqual([]);
    expect(reactor.writes).toEqual(["index:loose", "index-ops:loose"]);
    // Anchored under the new key; the old key stays untouched.
    expect(reactor.anchors.list(account)).toEqual([
      { documentId: indexId, driveId: null },
    ]);
    expect(
      reactor.storage.items.has(`ph-billing:device-index:v1:${account}`),
    ).toBe(false);
  });

  it("refuses when Connect has no local reactor", async () => {
    const { reactor, registry, account } = setup();
    reactor.port.listRemotes = () => null;
    expect(await registry.read(account)).toMatchObject({ kind: "refused" });
    await expect(registry.ensureIndex(account)).rejects.toThrow(
      /cannot keep a draft on this device/,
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
    expect(read.kind === "refused" && read.reason).toMatch(
      /keeps nothing for this site/,
    );
    registry.retire(account);
    await expect(registry.ensureIndex(account)).rejects.toThrow(
      /keeps nothing for this site/,
    );
    expect(reactor.writes).toEqual([]);
  });

  it("links a draft in the device index, replacing it with a later revision", async () => {
    const { reactor, registry, account } = setup();
    await registry.recordSubmissions(account, [link()]);
    await registry.recordSubmissions(account, [
      link({ submissionId: "sub-2", revision: 2 }),
    ]);
    const [device] = looseIndexes(reactor);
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

  it("records drafts and profiles in the device index, once each", async () => {
    const { registry, account } = setup();
    await registry.recordDraft(account, "draft-1");
    await registry.recordDraft(account, "draft-1");
    await registry.recordProfile(account, "profile-1");
    expect(await registry.read(account)).toMatchObject({
      kind: "ok",
      draftIds: ["draft-1"],
      profileIds: ["profile-1"],
    });
  });

  it("keeps a personal draft's link on the device: nothing about submissions reaches the personal drive", async () => {
    const { reactor, registry, account } = setup();
    reactor.drives.set("personal-drive", { extra: [] });
    reactor.remotes.push({
      driveId: "personal-drive",
      url: PERSONAL.graphqlEndpoint,
    });
    await registry.connect(account, PERSONAL);
    await registry.recordSubmissions(account, [link()]);
    expect(indexesIn(reactor, "personal-drive")).toEqual([]);
    expect(looseIndexes(reactor)[0].links).toHaveLength(1);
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
    const own = await registry.ensureIndex(account);
    for (const where of ["personal-drive", null]) {
      reactor.plantIndex(where, [
        indexActions.initializeIndex({ account, at: "2000-01-01T00:00:00Z" }),
        indexActions.recordDraft({ draftId: "planted", at: AT }),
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
    }
    const read = await registry.read(account);
    expect(read).toMatchObject({
      kind: "ok",
      links: [],
      draftIds: [],
      indexDocumentIds: [own],
    });
  });

  it("starts again when this device's index is gone", async () => {
    const { reactor, registry, account } = setup();
    const first = await registry.ensureIndex(account);
    reactor.indexes.delete(first);
    expect(await registry.read(account)).toMatchObject({ kind: "empty" });
    const second = await registry.ensureIndex(account);
    expect(second).not.toBe(first);
    expect(reactor.anchors.list(account).map((a) => a.documentId)).toEqual([
      first,
      second,
    ]);
  });

  it("refuses an anchored index that belongs to another account", async () => {
    const { reactor, registry, account } = setup();
    const bobs = reactor.plantIndex(null, [
      indexActions.initializeIndex({ account: accountOf(BOB), at: AT }),
    ]);
    reactor.anchors.add(account, { documentId: bobs, driveId: null });
    expect(await registry.read(account)).toMatchObject({
      kind: "refused",
      recovery: "reset",
    });
  });

  it("rejects anchoring an index already anchored to another account (M2)", () => {
    const { reactor, account } = setup();
    const bobs = reactor.ownIndex(null, accountOf(BOB));
    expect(() =>
      reactor.anchors.add(account, { documentId: bobs, driveId: null }),
    ).toThrow(/another account/);
  });

  it("refuses an anchor that names the app drive", async () => {
    const { reactor, registry, account } = setup();
    reactor.anchors.add(account, { documentId: "x", driveId: ORG_DRIVE });
    expect(await registry.read(account)).toMatchObject({ kind: "refused" });
  });

  it("does not anchor an index whose setup failed, so it is never read", async () => {
    const { reactor, registry, account } = setup();
    reactor.failures.executeIndexCall = 1;
    await expect(registry.ensureIndex(account)).rejects.toThrow(/Job failed/);
    expect(reactor.anchors.list(account)).toEqual([]);
    expect(await registry.read(account)).toMatchObject({ kind: "empty" });
  });

  it("leaves legacy device drives untouched and refuses with a reset explanation (ADR 0021)", async () => {
    const { reactor, registry, account } = setup();
    const old = reactor.oldDeviceDrive(account);
    reactor.writes.length = 0;
    const read = await registry.read(account);
    expect(read).toEqual({
      kind: "refused",
      reason: LEGACY_DRIVE_NOT_MIGRATED_REASON,
      recovery: "reset",
    });
    expect(reactor.drives.has(old.driveId)).toBe(true);
    expect(reactor.writes).toEqual([]);
  });

  it("sets up a new device index with old settings: personal drive kept, new drafts on the device", async () => {
    const { reactor, registry, account } = setup();
    await registry.ensureIndex(account);
    await registry.restoreSettings(account, PERSONAL, "device");
    const [state] = looseIndexes(reactor);
    expect(state).toMatchObject({
      destination: "DEVICE",
      personalDrive: PERSONAL,
    });
  });

  it("checks right before each index write that the index is still in no drive (ADR 0021)", async () => {
    // Someone adds the new index to a drive while it is set up.
    const created = setup();
    const createdPort = { ...created.reactor.port };
    created.reactor.port.createPrivateIndex = async () => {
      const id = await createdPort.createPrivateIndex();
      created.reactor.addParent(id, "some-drive");
      return id;
    };
    await expect(created.registry.ensureIndex(created.account)).rejects.toThrow(
      /added to another drive or document, so/,
    );
    expect(
      created.reactor.writes.filter((w) => w.startsWith("index-ops")),
    ).toEqual([]);

    // And later, before a link is recorded.
    const later = setup();
    const indexId = await later.registry.ensureIndex(later.account);
    later.reactor.addParent(indexId, ORG_DRIVE);
    const before = later.reactor.writes.length;
    const refused = later.registry.recordSubmissions(later.account, [link()]);
    await expect(refused).rejects.toBeInstanceOf(PrivateSpaceRefusal);
    await expect(refused).rejects.toMatchObject({ recovery: "connect" });
    expect(later.reactor.writes).toHaveLength(before);
    expect(later.reactor.indexState(indexId).links).toEqual([]);
  });

  it("refuses settings writes when the device index cannot be found after creating it", async () => {
    const { reactor, registry, account } = setup();
    reactor.anchors.add = () => undefined;
    await expect(registry.disconnect(account)).rejects.toThrow(/not open/);
  });

  it("retires this device's indexes without reading them, and keeps watching their old drives", async () => {
    const { reactor, registry, account } = setup();
    const old = reactor.oldDeviceDrive(account);
    reactor.remotes.push({ driveId: old.driveId, url: null });
    expect(await registry.read(account)).toMatchObject({
      kind: "refused",
      recovery: "connect",
    });
    registry.retire(account);
    expect(await registry.read(account)).toEqual({
      kind: "empty",
      retiredDriveIds: [old.driveId],
    });
    expect(reactor.drives.has(old.driveId)).toBe(true);
  });

  it("maps a device index to the record the workspace reads", () => {
    const base = {
      account: `eip155:1:${ALICE}`,
      initializedAt: AT,
      settingsUpdatedAt: AT,
      links: [],
      draftIds: [],
      profileIds: [],
    };
    expect(
      recordOf({
        documentId: "i",
        state: { ...base, destination: "PERSONAL", personalDrive: PERSONAL },
      }),
    ).toEqual({ version: 1, destination: "personal", personal: PERSONAL });
    expect(
      recordOf({
        documentId: "i",
        state: { ...base, destination: "DEVICE", personalDrive: null },
      }),
    ).toEqual({ version: 1, destination: "device", personal: null });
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
