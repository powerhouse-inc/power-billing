import { describe, expect, it, vi } from "vitest";
import {
  browserDeviceAnchors,
  deviceAnchorKey,
  looseAnchorKey,
  ORGANIZATION_HOSTS_KEY,
  storageDeviceAnchors,
} from "./device-anchor.js";
import { accountOf, ALICE, BOB, memoryStorage } from "./test-reactor.js";

const alice = accountOf(ALICE);
const bob = accountOf(BOB);

describe("device anchors", () => {
  it("keeps each account's indexes in order, once each, and retires them on Reset", () => {
    const storage = memoryStorage();
    const anchors = storageDeviceAnchors(storage);
    expect(anchors.list(alice)).toEqual([]);
    anchors.add(alice, { documentId: "i1", driveId: "d1" });
    anchors.add(alice, { documentId: "i2", driveId: "d2" });
    anchors.add(alice, { documentId: "i1", driveId: "d1" });
    anchors.add(bob, { documentId: "b1", driveId: "db" });
    expect(anchors.list(alice)).toEqual([
      { documentId: "i1", driveId: "d1" },
      { documentId: "i2", driveId: "d2" },
    ]);
    expect(storage.items.get(looseAnchorKey(alice))).toBe(
      JSON.stringify(anchors.list(alice)),
    );
    expect(storage.items.has(deviceAnchorKey(alice))).toBe(false);
    anchors.retire(alice);
    expect(anchors.list(alice)).toEqual([]);
    expect(anchors.listRetired(alice)).toEqual([
      { documentId: "i1", driveId: "d1" },
      { documentId: "i2", driveId: "d2" },
    ]);
    expect(anchors.list(bob)).toHaveLength(1);
    expect(anchors.listRetired(bob)).toEqual([]);
    // A retired index is never anchored again, and a second Reset changes nothing.
    anchors.add(alice, { documentId: "i1", driveId: "d1" });
    const before = storage.items.get(looseAnchorKey(alice));
    anchors.retire(alice);
    expect(storage.items.get(looseAnchorKey(alice))).toBe(before);
    expect(anchors.list(alice)).toEqual([]);
    anchors.add(alice, { documentId: "i3", driveId: "d3" });
    expect(anchors.list(alice)).toEqual([{ documentId: "i3", driveId: "d3" }]);
    expect(anchors.listRetired(alice)).toHaveLength(2);
  });

  it("reads the old drive anchors first, keeps new loose anchors under their own key, and an old tab's rewrite never drops them (ADR 0021)", () => {
    const storage = memoryStorage({
      [deviceAnchorKey(alice)]: JSON.stringify([
        { documentId: "old", driveId: "old-drive" },
      ]),
    });
    const anchors = storageDeviceAnchors(storage);
    anchors.add(alice, { documentId: "new", driveId: null });
    anchors.add(alice, { documentId: "old", driveId: null });
    expect(anchors.list(alice)).toEqual([
      { documentId: "old", driveId: "old-drive" },
      { documentId: "new", driveId: null },
    ]);
    // An old tab writes the v1 key the way old code did.
    storage.setItem(
      deviceAnchorKey(alice),
      JSON.stringify([
        { documentId: "old", driveId: "old-drive" },
        { documentId: "old-tab", driveId: "tab-drive" },
      ]),
    );
    expect(anchors.list(alice).map((a) => a.documentId)).toEqual([
      "old",
      "old-tab",
      "new",
    ]);
    expect(anchors.isDeviceDrive("tab-drive")).toBe(true);
    expect(anchors.isDeviceDrive("old-drive")).toBe(true);
    expect(anchors.isDeviceDrive("other")).toBe(false);
    anchors.retire(alice);
    expect(anchors.list(alice)).toEqual([]);
    expect(anchors.listRetired(alice)).toHaveLength(3);
    // A retired drive is still recognised: Billing never opens on it.
    expect(anchors.isDeviceDrive("tab-drive")).toBe(true);
  });

  it("records the old drive a loose index adopted, and recognises it", () => {
    const storage = memoryStorage();
    const anchors = storageDeviceAnchors(storage);
    anchors.add(alice, { documentId: "i", driveId: "adopted" });
    expect(anchors.list(alice)).toEqual([
      { documentId: "i", driveId: "adopted" },
    ]);
    expect(anchors.isDeviceDrive("adopted")).toBe(true);
  });

  it.each([
    "{oops",
    JSON.stringify({ documentId: "x" }),
    JSON.stringify([{ documentId: "", driveId: "d" }]),
  ])("reads damaged storage (%s) as no anchors", (raw) => {
    const storage = memoryStorage({ [deviceAnchorKey(alice)]: raw });
    expect(storageDeviceAnchors(storage).list(alice)).toEqual([]);
  });

  it("remembers every organization drive and host Billing opened, for every account, and never forgets one", () => {
    const storage = memoryStorage();
    const anchors = storageDeviceAnchors(storage);
    expect(anchors.organizationHosts()).toEqual({ driveIds: [], origins: [] });
    anchors.rememberOrganizationDrive({
      driveId: "org-a",
      origins: ["https://Org-A.example./graphql/r", "not a url"],
    });
    anchors.rememberOrganizationDrive({
      driveId: "org-b",
      origins: ["https://org-b.example"],
    });
    anchors.rememberOrganizationDrive({
      driveId: "org-a",
      origins: ["https://org-a.example"],
    });
    // Ids and origins only, device-wide: not per account.
    expect(anchors.organizationHosts()).toEqual({
      driveIds: ["org-a", "org-b"],
      origins: ["https://org-a.example", "https://org-b.example"],
    });
    expect(JSON.parse(storage.items.get(ORGANIZATION_HOSTS_KEY)!)).toEqual(
      anchors.organizationHosts(),
    );
    // Reset retires an account's indexes, never the organization hosts.
    anchors.retire(alice);
    expect(storageDeviceAnchors(storage).organizationHosts().origins).toEqual([
      "https://org-a.example",
      "https://org-b.example",
    ]);
  });

  it("keeps the hosts it could read when the stored list is damaged", () => {
    const storage = memoryStorage({ [ORGANIZATION_HOSTS_KEY]: "{oops" });
    const anchors = storageDeviceAnchors(storage);
    expect(anchors.organizationHosts()).toEqual({ driveIds: [], origins: [] });
    anchors.rememberOrganizationDrive({
      driveId: "org-a",
      origins: ["https://org-a.example"],
    });
    expect(anchors.organizationHosts().origins).toEqual([
      "https://org-a.example",
    ]);
  });

  it("has no anchors outside a browser, or where storage is blocked", () => {
    expect(browserDeviceAnchors()).toBeNull();
    const localStorage = memoryStorage();
    vi.stubGlobal("window", { localStorage });
    try {
      browserDeviceAnchors()?.add(alice, { documentId: "i", driveId: null });
      expect(localStorage.items.has(looseAnchorKey(alice))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("SecurityError");
      },
    });
    try {
      expect(browserDeviceAnchors()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("unbinding a deleted draft (ticket 41)", () => {
  it("drops only that draft of that account, and can run again", () => {
    const anchors = storageDeviceAnchors(memoryStorage());
    anchors.bindDocument(alice, "draft-1", "draft");
    anchors.bindDocument(alice, "draft-2", "draft");
    anchors.bindDocument(alice, "profile-1", "profile");
    anchors.bindDocument(bob, "draft-3", "draft");
    anchors.unbindDocument(alice, "draft-1", "draft");
    anchors.unbindDocument(alice, "draft-1", "draft");
    anchors.unbindDocument(alice, "draft-3", "draft");
    expect(anchors.isOwnedDocument(alice, "draft-1", "draft")).toBe(false);
    expect(anchors.isOwnedDocument(alice, "draft-2", "draft")).toBe(true);
    expect(anchors.isOwnedDocument(alice, "profile-1", "profile")).toBe(true);
    expect(anchors.isOwnedDocument(bob, "draft-3", "draft")).toBe(true);
  });
});
