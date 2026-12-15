import { describe, expect, it } from "vitest";
import { localReactorOf } from "./local-reactor.js";

const localClient = { name: "local reactor client" };
const sync = { name: "sync manager" };
const module = {
  client: localClient,
  reactorModule: { syncModule: { syncManager: sync } },
};

describe("localReactorOf", () => {
  it("accepts Connect's in-process or worker reactor", () => {
    expect(localReactorOf({ reactorClientModule: module })).toEqual({
      kind: "local",
      client: localClient,
      sync,
    });
  });

  it("refuses router mode, where new drives can be routed to a Switchboard although a sync manager exists", () => {
    const router = { name: "multi-reactor router" };
    expect(
      localReactorOf({ fullReactorClient: router, reactorClientModule: module })
        .kind,
    ).toBe("unavailable");
  });

  it("refuses remote-only Connect, which has no local reactor", () => {
    expect(localReactorOf({ fullReactorClient: { name: "remote" } }).kind).toBe(
      "unavailable",
    );
    expect(localReactorOf(undefined).kind).toBe("unavailable");
  });
});
