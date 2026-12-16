import { describe, expect, it, vi } from "vitest";
import {
  browserDeviceAnchors,
  deviceAnchorKey,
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
    expect(storage.items.get(deviceAnchorKey(alice))).toBe(
      JSON.stringify(anchors.list(alice)),
    );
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
    const before = storage.items.get(deviceAnchorKey(alice));
    anchors.retire(alice);
    expect(storage.items.get(deviceAnchorKey(alice))).toBe(before);
    expect(anchors.list(alice)).toEqual([]);
    anchors.add(alice, { documentId: "i3", driveId: "d3" });
    expect(anchors.list(alice)).toEqual([{ documentId: "i3", driveId: "d3" }]);
    expect(anchors.listRetired(alice)).toHaveLength(2);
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
      browserDeviceAnchors()?.add(alice, { documentId: "i", driveId: "d" });
      expect(localStorage.items.has(deviceAnchorKey(alice))).toBe(true);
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
