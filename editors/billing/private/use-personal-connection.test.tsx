import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";
import { usePersonalConnection } from "./use-personal-connection.js";

const PERSONAL = {
  driveId: "p1",
  graphqlEndpoint: "https://alice.example/graphql",
};

let mounted: MountedTree | null = null;
let down = true;
let away = true;
const port = {
  isRemoteDown: () => down,
  restartRemote: vi.fn(() => {
    if (away) return Promise.reject(new Error("fetch failed"));
    down = false;
    return Promise.resolve();
  }),
};

function Probe({ personal }: { personal: typeof PERSONAL | null }) {
  return <p>{usePersonalConnection(port, personal) ? "down" : "up"}</p>;
}
const after = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  port.restartRemote.mockClear();
  [down, away] = [true, true];
});
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.useRealTimers();
});

it("starts a dropped connection again as soon as the host is back, and asks less often while it is away", async () => {
  mounted = mountReact(<Probe personal={PERSONAL} />);
  await after(60_000);
  expect(mounted.container.textContent).toBe("down");
  const asked = port.restartRemote.mock.calls.length;
  expect(asked).toBeGreaterThan(2);
  expect(asked).toBeLessThan(8);

  away = false;
  await after(64_000);
  expect(mounted.container.textContent).toBe("up");
  expect(port.restartRemote).toHaveBeenLastCalledWith(PERSONAL);

  const done = port.restartRemote.mock.calls.length;
  await after(120_000);
  expect(port.restartRemote).toHaveBeenCalledTimes(done);
});

it("does nothing without a personal drive", async () => {
  mounted = mountReact(<Probe personal={null} />);
  await after(30_000);
  expect(mounted.container.textContent).toBe("up");
  expect(port.restartRemote).not.toHaveBeenCalled();
});
