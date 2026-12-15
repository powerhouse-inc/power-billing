import { describe, expect, it } from "vitest";
import { accountKeyFor, createWorkspaceRegistry } from "./registry.js";
import type { WorkspaceRecord } from "./registry.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const deviceOnly: WorkspaceRecord = {
  version: 1,
  localDriveId: "local-alice",
  personal: null,
  destination: "device",
};

function key(address: string, chainId = 1) {
  const result = accountKeyFor({ address, chainId });
  if (!result) throw new Error("test address must be valid");
  return result;
}

describe("workspace registry", () => {
  it("keeps one account's private workspace invisible to another account on the same device", () => {
    const registry = createWorkspaceRegistry(memoryStorage());
    registry.write(key(ALICE), deviceOnly);
    expect(registry.read(key(ALICE))).toEqual({
      kind: "ok",
      record: deviceOnly,
    });
    expect(registry.read(key(BOB))).toEqual({ kind: "empty" });
  });

  it("separates the same wallet on different chains, ignoring address case", () => {
    const registry = createWorkspaceRegistry(memoryStorage());
    registry.write(key(ALICE.toUpperCase().replace("0X", "0x"), 1), deviceOnly);
    expect(registry.read(key(ALICE, 1)).kind).toBe("ok");
    expect(registry.read(key(ALICE, 10)).kind).toBe("empty");
  });

  it.each([
    ["is not JSON", "{not json"],
    [
      "sends new drafts to a personal drive it does not name",
      JSON.stringify({ ...deviceOnly, destination: "personal" }),
    ],
  ])(
    "reports an entry that %s as damaged instead of starting over",
    (_case, raw) => {
      const storage = memoryStorage();
      const registry = createWorkspaceRegistry(storage);
      registry.write(key(ALICE), deviceOnly);
      const [storedKey] = [...storage.items.keys()];
      storage.items.set(storedKey, raw);
      expect(registry.read(key(ALICE))).toEqual({ kind: "corrupt" });
    },
  );

  it("forgets one account's settings without touching another's", () => {
    const registry = createWorkspaceRegistry(memoryStorage());
    registry.write(key(ALICE), deviceOnly);
    registry.write(key(BOB), deviceOnly);
    registry.clear(key(ALICE));
    expect(registry.read(key(ALICE))).toEqual({ kind: "empty" });
    expect(registry.read(key(BOB)).kind).toBe("ok");
  });
});
