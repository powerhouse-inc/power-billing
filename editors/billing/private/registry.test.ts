import { describe, expect, it, vi } from "vitest";
import {
  accountKeyFor,
  browserLock,
  createIndexRegistry,
  DEVICE_DRIVE_SYNCING_REASON,
  PrivateSpaceRefusal,
  recordOf,
  tabLock,
} from "./registry.js";
import type { Lock, PrivateDraftLink } from "./registry.js";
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

type OldDrive = ReturnType<MemoryReactor["oldDeviceDrive"]>;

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
      foldedDriveIds: [],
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
    await expect(registry.ensureIndex(account)).rejects.toThrow(
      /browser storage/,
    );
    await registry.fold(account);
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
    const bobs = reactor.ownIndex(null, accountOf(BOB));
    reactor.anchors.add(account, { documentId: bobs, driveId: null });
    expect(await registry.read(account)).toMatchObject({
      kind: "refused",
      recovery: "reset",
    });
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

  it("adopts the old device drive named by this browser's oldest settings and folds it in at once, refusing one that syncs", async () => {
    const { reactor, registry, account } = setup();
    const old = reactor.plantInvoice("old-local", "Old");
    const indexId = await registry.ensureIndex(account, {
      adoptDriveId: "old-local",
    });
    expect(reactor.anchors.list(account)).toEqual([
      { documentId: indexId, driveId: "old-local" },
    ]);
    expect(reactor.writes).toEqual([
      "index:loose",
      "index-ops:loose",
      "index-ops:loose",
      "detach:old-local",
      "delete-drive:old-local",
    ]);
    expect(reactor.indexState(indexId).draftIds).toEqual([old]);
    expect(await registry.read(account)).toMatchObject({
      kind: "ok",
      draftIds: [old],
      foldedDriveIds: ["old-local"],
    });

    // A drive that cannot be folded stays, and the space stays closed.
    const folder = setup();
    folder.reactor.plantInvoice("old-local", "Old");
    folder.reactor.drives
      .get("old-local")
      ?.extra.push({ id: "f", kind: "folder", documentType: null });
    await folder.registry.ensureIndex(folder.account, {
      adoptDriveId: "old-local",
    });
    expect(folder.reactor.drives.has("old-local")).toBe(true);
    expect(await folder.registry.read(folder.account)).toMatchObject({
      kind: "refused",
      recovery: "reset",
    });

    const syncing = setup();
    syncing.reactor.drives.set("old-local", { extra: [] });
    syncing.reactor.remotes.push({
      driveId: "old-local",
      url: "https://somewhere.example/graphql",
    });
    await expect(
      syncing.registry.ensureIndex(syncing.account, {
        adoptDriveId: "old-local",
      }),
    ).rejects.toThrow(DEVICE_DRIVE_SYNCING_REASON);
    expect(syncing.reactor.writes).toEqual([]);

    for (const adoptDriveId of ["missing", ORG_DRIVE]) {
      const other = setup();
      const id = await other.registry.ensureIndex(other.account, {
        adoptDriveId,
      });
      expect(other.reactor.anchors.list(other.account)).toEqual([
        { documentId: id, driveId: null },
      ]);
    }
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
      /added to another drive.*some-drive/,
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
    await registry.fold(account);
    expect(await registry.read(account)).toMatchObject({
      kind: "refused",
      recovery: "connect",
    });
    registry.retire(account);
    expect(await registry.read(account)).toEqual({
      kind: "empty",
      foldedDriveIds: [],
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

describe("folding an old device drive into the loose space (ADR 0021)", () => {
  it("records its documents in its index, detaches them, deletes only the empty drive, and lists them after", async () => {
    const { reactor, registry, account } = setup();
    const old = reactor.oldDeviceDrive(account, {
      drafts: 2,
      profile: true,
      then: [
        indexActions.recordSubmission({
          id: "l",
          organizationDriveId: ORG_DRIVE,
          draftId: "kept-link",
          submissionId: "sub-1",
          submissionKey: "k",
          submittedAt: AT,
          revision: 1,
          at: AT,
        }),
      ],
    });
    await registry.fold(account);
    expect(reactor.drives.has(old.driveId)).toBe(false);
    expect(reactor.writes).toEqual([
      "index-ops:" + old.driveId,
      ...Array.from({ length: 4 }, () => `detach:${old.driveId}`),
      `delete-drive:${old.driveId}`,
    ]);
    for (const id of [old.indexId, ...old.draftIds, old.profileId ?? ""]) {
      expect(await reactor.port.listParents(id)).toEqual([]);
    }
    expect(reactor.invoices.size).toBe(2);
    expect(await registry.read(account)).toMatchObject({
      kind: "ok",
      draftIds: old.draftIds,
      profileIds: [old.profileId],
      indexDocumentIds: [old.indexId],
      links: [expect.objectContaining({ draftId: "kept-link" })],
      foldedDriveIds: [old.driveId],
    });
    // A second run changes nothing.
    const writes = reactor.writes.length;
    await registry.fold(account);
    expect(reactor.writes).toHaveLength(writes);
  });

  it("also folds a drive Reset retired, into its own (still unread) index", async () => {
    const { reactor, registry, account } = setup();
    const old = reactor.oldDeviceDrive(account);
    registry.retire(account);
    await registry.fold(account);
    expect(reactor.drives.has(old.driveId)).toBe(false);
    expect(reactor.indexState(old.indexId).draftIds).toEqual(old.draftIds);
    expect(await registry.read(account)).toEqual({
      kind: "empty",
      foldedDriveIds: [old.driveId],
      retiredDriveIds: [],
    });
  });

  it.each<[string, (r: MemoryReactor, old: OldDrive) => void, RegExp]>([
    [
      "it syncs with the organization's host",
      (r, old) =>
        r.remotes.push({
          driveId: old.driveId,
          url: "https://org.example/graphql",
        }),
      /started syncing/,
    ],
    [
      "it syncs anywhere",
      (r, old) =>
        r.remotes.push({
          driveId: old.driveId,
          url: "https://elsewhere.example/graphql",
        }),
      /started syncing/,
    ],
    [
      "another drive links to it",
      (r, old) => r.addParent(old.driveId, "parent-drive"),
      /added to another drive/,
    ],
    [
      "its index also sits in another drive",
      (r, old) => r.addParent(old.indexId, "parent-drive"),
      /added to another drive/,
    ],
    [
      "it holds a folder",
      (r, old) =>
        r.drives
          .get(old.driveId)
          ?.extra.push({ id: "folder", kind: "folder", documentType: null }),
      /did not put there/,
    ],
    [
      "it holds a document of another type",
      (r, old) =>
        r.drives.get(old.driveId)?.extra.push({
          id: "doc",
          kind: "file",
          documentType: "acme/other",
        }),
      /did not put there/,
    ],
    [
      "it holds a second index",
      (r, old) => {
        r.plantIndex(old.driveId, []);
      },
      /did not put there/,
    ],
    [
      "its index belongs to another account",
      (r, old) => {
        r.indexes.delete(old.indexId);
      },
      /cannot find this device's private-draft settings/,
    ],
  ])(
    "leaves the drive alone and refuses when %s",
    async (_, change, reason) => {
      const { reactor, registry, account } = setup();
      const old = reactor.oldDeviceDrive(account, { profile: true });
      change(reactor, old);
      reactor.writes.length = 0;
      await registry.fold(account);
      expect(reactor.drives.has(old.driveId)).toBe(true);
      expect(reactor.writes).toEqual([]);
      const read = await registry.read(account);
      expect(read.kind === "refused" && read.reason).toMatch(reason);
    },
  );

  it("never folds a drive that is not in this device's anchors, the app drive, or a remembered organization drive", async () => {
    const { reactor, registry, account } = setup();
    // Not anchored: another account's drive, and one nobody anchored.
    const bobs = reactor.oldDeviceDrive(accountOf(BOB));
    reactor.plantInvoice("stranger", "Not ours");
    // Anchored, but the drive Billing is open on, or a remembered organization drive.
    reactor.anchors.add(account, { documentId: "x", driveId: ORG_DRIVE });
    reactor.anchors.rememberOrganizationDrive({
      driveId: "org-b",
      origins: [],
    });
    reactor.plantInvoice("org-b", "Org B");
    reactor.anchors.add(account, { documentId: "y", driveId: "org-b" });
    reactor.writes.length = 0;
    await registry.fold(account);
    expect(reactor.writes).toEqual([]);
    for (const drive of [bobs.driveId, "stranger", ORG_DRIVE, "org-b"]) {
      expect(reactor.drives.has(drive)).toBe(true);
    }
  });

  it("finishes on the next open when it stopped half way, and never deletes a document", async () => {
    const { reactor, registry, account } = setup();
    const old = reactor.oldDeviceDrive(account, { drafts: 2 });
    // The drive could not be deleted: the documents are recorded and detached.
    reactor.failures.deleteDrive = true;
    await expect(registry.fold(account)).rejects.toThrow(/Job failed/);
    expect(reactor.drives.has(old.driveId)).toBe(true);
    expect(reactor.indexState(old.indexId).draftIds).toEqual(old.draftIds);
    const read = await registry.read(account);
    expect(read.kind === "refused" && read.reason).toMatch(
      /not finished moving/,
    );
    reactor.failures.deleteDrive = false;
    await registry.fold(account);
    expect(reactor.drives.has(old.driveId)).toBe(false);
    expect(reactor.invoices.size).toBe(2);
    expect(await registry.read(account)).toMatchObject({
      kind: "ok",
      draftIds: old.draftIds,
    });
  });

  it("is safe when two tabs fold at once without a shared lock", async () => {
    const reactor = memoryReactor();
    const account = accountOf(ALICE);
    const old = reactor.oldDeviceDrive(account, { drafts: 2, profile: true });
    const unlocked: Lock = (_name, run) => run();
    const tab = () =>
      createIndexRegistry({
        port: reactor.port,
        anchors: reactor.anchors,
        organizationDriveId: ORG_DRIVE,
        lock: unlocked,
        now: () => AT,
      });
    await Promise.all([tab().fold(account), tab().fold(account)]);
    expect(reactor.drives.has(old.driveId)).toBe(false);
    expect(reactor.invoices.size).toBe(2);
    expect(reactor.indexState(old.indexId).draftIds).toEqual(old.draftIds);
    expect(await tab().read(account)).toMatchObject({ kind: "ok" });
  });

  it("closes the space when a folded drive's id gains a sync remote", async () => {
    const { reactor, registry, account } = setup();
    const old = reactor.oldDeviceDrive(account);
    await registry.fold(account);
    reactor.remotes.push({ driveId: old.driveId, url: "https://x.example/g" });
    const read = await registry.read(account);
    expect(read).toMatchObject({ kind: "refused", recovery: "connect" });
    expect(read.kind === "refused" && read.reason).toMatch(/folded/);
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
