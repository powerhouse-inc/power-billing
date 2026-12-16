import { describe, expect, it } from "vitest";
import {
  browserLegacyStorage,
  dropLegacyStorage,
  legacyLinksKey,
  legacyRegistryKey,
  migrateLegacyStorage,
  readLegacyLinks,
  readLegacyRecord,
} from "./legacy-storage.js";
import { createIndexRegistry } from "./registry.js";
import {
  accountOf,
  ALICE,
  memoryReactor,
  memoryStorage,
  ORG_DRIVE,
  PERSONAL,
} from "./test-reactor.js";
import type { MemoryReactor } from "./test-reactor.js";
import {
  loadPrivateWorkspace,
  MIGRATION_FAILED_REASON,
  resetPrivateSpace,
} from "./workspace.js";

const AT = "2026-12-15T12:00:00.000Z";
const account = accountOf(ALICE);
const REGISTRY_KEY = legacyRegistryKey(account);
const LINKS_KEY = legacyLinksKey(
  ORG_DRIVE,
  ALICE.toUpperCase().replace("0X", "0x"),
);

function legacyLink(draftId: string, revision: number) {
  return {
    draftId,
    submissionId: `sub-${draftId}-${revision}`,
    submissionKey: `key-${draftId}-${revision}`,
    submittedAt: AT,
    revision,
  };
}

function setup(
  initial: Record<string, string>,
  reactor: MemoryReactor = memoryReactor(),
) {
  let n = 0;
  const registry = createIndexRegistry({
    port: reactor.port,
    anchors: reactor.anchors,
    organizationDriveId: ORG_DRIVE,
    now: () => AT,
    newId: () => `id-${++n}`,
  });
  const storage = memoryStorage(initial);
  const migrate = () =>
    migrateLegacyStorage({
      storage,
      account,
      address: ALICE,
      organizationDriveId: ORG_DRIVE,
      registry,
    });
  const load = () =>
    loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId: ORG_DRIVE,
      registry,
      port: reactor.port,
      legacy: storage,
    });
  return { reactor, registry, storage, migrate, load };
}

describe("legacy storage keys and parsing", () => {
  it("names the old keys as the old code wrote them", () => {
    expect(REGISTRY_KEY).toBe(
      `ph-billing:private-workspace:v1:eip155:1:${ALICE}`,
    );
    expect(LINKS_KEY).toBe(`billing:draft-links:v1:${ORG_DRIVE}:${ALICE}`);
  });

  it("drops unreadable settings and skips unreadable links, keeping each draft's latest", () => {
    expect(readLegacyRecord(null)).toBeNull();
    expect(readLegacyRecord("{not json")).toBeNull();
    expect(readLegacyRecord(JSON.stringify({ version: 2 }))).toBeNull();
    expect(readLegacyLinks(null, ORG_DRIVE)).toEqual([]);
    expect(readLegacyLinks("{}", ORG_DRIVE)).toEqual([]);
    expect(
      readLegacyLinks(
        JSON.stringify([
          legacyLink("a", 2),
          { draftId: "b" },
          legacyLink("a", 1),
          legacyLink("c", 1),
          legacyLink("c", 4),
        ]),
        ORG_DRIVE,
      ).map((l) => [l.draftId, l.revision, l.organizationDriveId]),
    ).toEqual([
      ["a", 2, ORG_DRIVE],
      ["c", 4, ORG_DRIVE],
    ]);
  });

  it("has no browser storage outside a browser", () => {
    expect(browserLegacyStorage()).toBeNull();
  });
});

describe("migrateLegacyStorage", () => {
  it("does nothing without old entries", async () => {
    const { reactor, migrate } = setup({});
    expect(await migrate()).toBe("none");
    expect(reactor.writes).toEqual([]);
  });

  it("moves settings and links into a loose device index once, folds the old device drive in, then clears the old keys (ADR 0021)", async () => {
    const reactor = memoryReactor();
    const draftA = reactor.plantInvoice("old-local", "Old draft");
    reactor.drives.set("personal-drive", { extra: [] });
    reactor.remotes.push({
      driveId: "personal-drive",
      url: PERSONAL.graphqlEndpoint,
    });
    const { storage, load } = setup(
      {
        [REGISTRY_KEY]: JSON.stringify({
          version: 1,
          localDriveId: "old-local",
          destination: "personal",
          personal: PERSONAL,
        }),
        [LINKS_KEY]: JSON.stringify([legacyLink("draft-a", 2)]),
        "unrelated-key": "kept",
      },
      reactor,
    );

    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.record).toEqual({
      version: 1,
      destination: "personal",
      personal: PERSONAL,
    });
    expect(
      view.drafts.map((d) => [d.document.header.id, d.location, d.driveId]),
    ).toEqual([[draftA, "device", null]]);
    expect(view.links).toEqual([
      { ...legacyLink("draft-a", 2), organizationDriveId: ORG_DRIVE },
    ]);
    expect([...storage.items.keys()]).toEqual(["unrelated-key"]);
    expect(reactor.writes).toEqual([
      "index:loose",
      "index-ops:loose", // initialize, then anchor (with the adopted drive)
      "index-ops:loose", // fold at once: the old drive's draft
      "detach:old-local",
      "delete-drive:old-local",
      "index-ops:loose", // the old settings
      "index-ops:loose", // the link
    ]);
    expect(reactor.drives.has("old-local")).toBe(false);
    expect(await reactor.port.listParents(draftA)).toEqual([]);

    // Once: the next load writes nothing.
    await load();
    expect(reactor.writes).toHaveLength(7);
  });

  it("is idempotent when the old keys come back: the index wins, stored links are skipped, newer ones move", async () => {
    const { reactor, storage, migrate, registry } = setup({
      [LINKS_KEY]: JSON.stringify([legacyLink("draft-a", 2)]),
    });
    expect(await migrate()).toBe("moved");
    const writes = reactor.writes.length;
    storage.items.set(
      REGISTRY_KEY,
      JSON.stringify({
        version: 1,
        localDriveId: "elsewhere",
        destination: "device",
        personal: null,
      }),
    );
    storage.items.set(
      LINKS_KEY,
      JSON.stringify([legacyLink("draft-a", 2), legacyLink("draft-b", 1)]),
    );
    expect(await migrate()).toBe("moved");
    expect(reactor.writes.slice(writes)).toEqual(["index-ops:loose"]);
    const read = await registry.read(account);
    expect(reactor.anchors.list(account)).toHaveLength(1);
    expect(read.kind === "ok" && read.links.map((l) => l.draftId)).toEqual([
      "draft-a",
      "draft-b",
    ]);
    expect(storage.items.size).toBe(0);
  });

  it("drops damaged old settings without writing anything", async () => {
    const { reactor, storage, migrate } = setup({ [REGISTRY_KEY]: "{oops" });
    expect(await migrate()).toBe("moved");
    expect(reactor.writes).toEqual([]);
    expect(storage.items.size).toBe(0);
  });

  it("leaves the old keys intact and closes the space when a write fails", async () => {
    const initial = {
      [REGISTRY_KEY]: JSON.stringify({
        version: 1,
        localDriveId: null,
        destination: "device",
        personal: null,
      }),
      [LINKS_KEY]: JSON.stringify([legacyLink("draft-a", 1)]),
    };
    const { reactor, storage, load } = setup(initial);
    // Settings move (write 1), then the links write fails (write 2).
    reactor.failures.executeIndexCall = 2;
    const view = await load();
    expect(view).toMatchObject({ kind: "refused", account });
    expect(view.kind === "refused" && view.reason).toContain(
      MIGRATION_FAILED_REASON,
    );
    expect(Object.fromEntries(storage.items)).toEqual(initial);

    // The next load retries and completes with one index and no drive.
    const again = await load();
    if (again.kind !== "ready") throw new Error(again.reason);
    expect(again.links.map((l) => l.draftId)).toEqual(["draft-a"]);
    expect(reactor.indexes.size).toBe(1);
    expect(reactor.driveIds()).toEqual([ORG_DRIVE]);
    expect(storage.items.size).toBe(0);
  });

  it("opens the space when an old key cannot be removed, and removes it on a later load", async () => {
    const { reactor, storage, load } = setup({
      [LINKS_KEY]: JSON.stringify([legacyLink("draft-a", 1)]),
    });
    const removeItem = storage.removeItem;
    storage.removeItem = () => {
      throw new Error("SecurityError");
    };
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.links.map((l) => l.draftId)).toEqual(["draft-a"]);
    expect(storage.items.has(LINKS_KEY)).toBe(true);
    const writes = reactor.writes.length;

    storage.removeItem = removeItem;
    expect((await load()).kind).toBe("ready");
    expect(reactor.writes).toHaveLength(writes);
    expect(storage.items.size).toBe(0);
  });

  it("leaves the old keys intact when the private space refuses", async () => {
    const initial = { [LINKS_KEY]: JSON.stringify([legacyLink("a", 1)]) };
    const { reactor, storage, migrate } = setup(initial);
    reactor.port.listRemotes = () => null;
    await expect(migrate()).rejects.toThrow(/local reactor/);
    expect(Object.fromEntries(storage.items)).toEqual(initial);
  });

  it("shares one move between loads that overlap", async () => {
    const { reactor, migrate } = setup({
      [LINKS_KEY]: JSON.stringify([legacyLink("a", 1)]),
    });
    const [first, second] = await Promise.all([migrate(), migrate()]);
    expect(first).toBe("moved");
    expect(second).toBe("moved");
    expect(reactor.indexes.size).toBe(1);
    expect(reactor.driveIds()).toEqual([ORG_DRIVE]);
  });

  it("moves the old settings on a later load when only their write failed (M-c)", async () => {
    const reactor = memoryReactor();
    reactor.drives.set("personal-drive", { extra: [] });
    reactor.remotes.push({
      driveId: "personal-drive",
      url: PERSONAL.graphqlEndpoint,
    });
    const initial = {
      [REGISTRY_KEY]: JSON.stringify({
        version: 1,
        localDriveId: null,
        destination: "device",
        personal: PERSONAL,
      }),
    };
    const { storage, load } = setup(initial, reactor);
    // Initialize (write 1) succeeds, the settings write (write 2) fails.
    reactor.failures.executeIndexCall = 2;
    expect(await load()).toMatchObject({ kind: "refused", recovery: "reset" });
    expect(Object.fromEntries(storage.items)).toEqual(initial);
    expect(reactor.anchors.list(account)).toHaveLength(1);

    const again = await load();
    if (again.kind !== "ready") throw new Error(again.reason);
    expect(again.record).toMatchObject({
      destination: "device",
      personal: PERSONAL,
    });
    expect(reactor.indexes.size).toBe(1);
    expect(reactor.driveIds().sort()).toEqual([ORG_DRIVE, "personal-drive"]);
    expect(storage.items.size).toBe(0);
  });

  it("drops a link the model refuses and moves the others (M-c)", async () => {
    const { reactor, storage, registry, migrate } = setup({
      [LINKS_KEY]: JSON.stringify([
        { ...legacyLink("draft-a", 1), submissionId: "   " },
        legacyLink("draft-b", 1),
      ]),
    });
    expect(await migrate()).toBe("moved");
    const read = await registry.read(account);
    expect(read.kind === "ok" && read.links.map((l) => l.draftId)).toEqual([
      "draft-b",
    ]);
    expect(reactor.indexes.size).toBe(1);
    expect(storage.items.size).toBe(0);
  });

  it("refuses with the right recovery when the old device drive now syncs, and Reset drops the old keys (M-c)", async () => {
    const reactor = memoryReactor();
    reactor.plantInvoice("old-local", "Old draft");
    reactor.remotes.push({
      driveId: ORG_DRIVE,
      url: "https://org.example/graphql",
    });
    reactor.remotes.push({
      driveId: "old-local",
      url: "https://alice.example/graphql",
    });
    const initial = {
      [REGISTRY_KEY]: JSON.stringify({
        version: 1,
        localDriveId: "old-local",
        destination: "device",
        personal: null,
      }),
      [LINKS_KEY]: JSON.stringify([legacyLink("draft-a", 1)]),
    };
    const { storage, registry, load } = setup(initial, reactor);
    expect(await load()).toMatchObject({ kind: "refused", recovery: "reset" });
    const refused = await load();
    expect(refused).toMatchObject({ kind: "refused", recovery: "reset" });
    expect(reactor.writes).toEqual([]);
    expect(Object.fromEntries(storage.items)).toEqual(initial);

    await resetPrivateSpace({
      account,
      registry,
      refusal: refused.kind === "refused" ? refused : null,
      legacy: { storage, organizationDriveId: ORG_DRIVE, address: ALICE },
    });
    expect(storage.items.size).toBe(0);
    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.drafts).toEqual([]);

    // With the organization's host instead, only removing that sync helps.
    const orgSynced = memoryReactor();
    const draftA = orgSynced.plantInvoice("old-local", "Old draft");
    orgSynced.remotes.push(
      { driveId: ORG_DRIVE, url: "https://org.example/graphql" },
      { driveId: "old-local", url: "https://org.example/graphql" },
    );
    const second = setup(initial, orgSynced);
    const orgRefused = await second.load();
    expect(orgRefused).toMatchObject({ kind: "refused", recovery: "connect" });
    await expect(
      resetPrivateSpace({
        account,
        registry: second.registry,
        refusal: orgRefused.kind === "refused" ? orgRefused : null,
        legacy: {
          storage: second.storage,
          organizationDriveId: ORG_DRIVE,
          address: ALICE,
        },
      }),
    ).rejects.toThrow(/organization's host/);
    expect(Object.fromEntries(second.storage.items)).toEqual(initial);
    orgSynced.dropRemotes("old-local");
    const reopened = await second.load();
    if (reopened.kind !== "ready") throw new Error(reopened.reason);
    expect(reopened.drafts.map((d) => d.document.header.id)).toEqual([draftA]);
    expect(orgSynced.drives.has("old-local")).toBe(false);
  });

  it("drops only this account's old keys on this app drive", () => {
    const storage = memoryStorage({
      [REGISTRY_KEY]: "x",
      [LINKS_KEY]: "y",
      [legacyLinksKey("other-drive", ALICE)]: "z",
    });
    dropLegacyStorage({
      storage,
      account,
      organizationDriveId: ORG_DRIVE,
      address: ALICE,
    });
    expect([...storage.items.keys()]).toEqual([
      legacyLinksKey("other-drive", ALICE),
    ]);
  });
});
