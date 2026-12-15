import { describe, expect, it } from "vitest";
import {
  getVerifiedLocalSync,
  NO_LOCAL_REACTOR_REASON,
  verifyLocalReactor,
} from "./local-reactor.js";

const localClient = { name: "local reactor client" };
const routerClient = { name: "multi-reactor router" };
const sync = { name: "sync manager" };
const localModule = {
  client: localClient,
  reactorModule: { syncModule: { syncManager: sync } },
};

describe("verifyLocalReactor", () => {
  it("accepts Connect's in-process or worker reactor when the active client owns the local module", () => {
    expect(
      verifyLocalReactor({
        client: localClient,
        getLocalSync: (candidate) =>
          getVerifiedLocalSync(candidate, { reactorClientModule: localModule }),
      }),
    ).toEqual({
      kind: "local",
      client: localClient,
      sync,
    });
  });

  it("refuses router mode, where new drives can be routed to a Switchboard although a sync manager exists", () => {
    expect(
      verifyLocalReactor({
        client: routerClient,
        getLocalSync: (candidate) =>
          getVerifiedLocalSync(candidate, { reactorClientModule: localModule }),
      }),
    ).toEqual({
      kind: "unavailable",
      reason: NO_LOCAL_REACTOR_REASON,
    });
  });

  it("refuses remote-only Connect, which has no local module or sync manager", () => {
    expect(
      verifyLocalReactor({
        client: { name: "remote" },
        getLocalSync: (candidate) => getVerifiedLocalSync(candidate, {}),
      }).kind,
    ).toBe("unavailable");
  });

  it("refuses when Connect has not initialized a client yet", () => {
    expect(
      verifyLocalReactor({
        client: undefined,
        getLocalSync: () => sync,
      }).kind,
    ).toBe("unavailable");
  });
});

describe("getVerifiedLocalSync", () => {
  it("returns the module's sync manager only when the candidate client is that module's client", () => {
    const store = { reactorClientModule: localModule };
    expect(getVerifiedLocalSync(localClient, store)).toBe(sync);
    expect(getVerifiedLocalSync(routerClient, store)).toBeUndefined();
  });

  it("returns undefined when the local module, sync manager, or client is missing", () => {
    expect(getVerifiedLocalSync(localClient, {})).toBeUndefined();
    expect(
      getVerifiedLocalSync(localClient, { reactorClientModule: {} }),
    ).toBeUndefined();
    expect(
      getVerifiedLocalSync(localClient, {
        reactorClientModule: { client: localClient },
      }),
    ).toBeUndefined();
    expect(
      getVerifiedLocalSync(undefined, { reactorClientModule: localModule }),
    ).toBeUndefined();
  });
});
