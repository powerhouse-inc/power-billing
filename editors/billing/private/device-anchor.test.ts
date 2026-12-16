import { describe, expect, it, vi } from "vitest";
import {
  browserDeviceAnchors,
  deviceAnchorKey,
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
