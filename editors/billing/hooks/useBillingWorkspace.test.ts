import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BILLING_PROTOCOL_VERSION } from "../../../billing/protocol.js";
import type {
  BillingResult,
  CommandOutput,
  Workspace,
} from "../../../billing/protocol.js";
import { mountReact } from "../components/testDom.js";
import type { MountedTree } from "../components/testDom.js";
import type * as BillingClientModule from "../lib/billingClient.js";

const mocks = vi.hoisted(() => ({
  fetchWorkspace:
    vi.fn<
      (
        driveId: string,
        signal?: AbortSignal,
      ) => Promise<BillingResult<Workspace>>
    >(),
  executeCommand:
    vi.fn<
      (
        driveId: string,
        command: unknown,
        signal?: AbortSignal,
      ) => Promise<BillingResult<CommandOutput>>
    >(),
  locate: vi.fn(),
}));

vi.mock("@powerhousedao/reactor-browser", () => {
  const switchboards = { locate: mocks.locate };
  const remotes: unknown[] = [];
  return {
    ambientRenownTokenProvider: vi.fn(() => Promise.resolve("token")),
    useSwitchboards: () => switchboards,
    useSyncList: () => remotes,
  };
});

vi.mock("../lib/billingClient.js", async (importOriginal) => {
  const actual = await importOriginal<typeof BillingClientModule>();
  return {
    ...actual,
    BillingApiClient: class {
      fetchWorkspace(driveId: string, signal?: AbortSignal) {
        return mocks.fetchWorkspace(driveId, signal);
      }
      executeCommand(driveId: string, command: unknown, signal?: AbortSignal) {
        return mocks.executeCommand(driveId, command, signal);
      }
    },
  };
});

import { useBillingWorkspace } from "./useBillingWorkspace.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const DRIVE_ID = "drive-org-1";

function makeWorkspace(): Workspace {
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId: DRIVE_ID,
    phase: "active",
    me: {
      address: ALICE,
      name: "Alice",
      roles: ["contributor"],
      canBootstrap: false,
    },
    organization: { name: "Powerhouse", active: true },
    directory: null,
    mine: [],
    review: [],
    payments: [],
    serverTime: "2026-12-15T20:00:00.000Z",
  };
}

function HookProbe({
  driveId,
  address,
}: {
  driveId: string;
  address: string | undefined;
}) {
  useBillingWorkspace({ driveId, address });
  return null;
}

function Harness({
  ready,
  address,
}: {
  ready: boolean;
  address: string | undefined;
}) {
  if (!ready) return null;
  return createElement(HookProbe, { driveId: DRIVE_ID, address });
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setVisibility(doc: Document, value: "visible" | "hidden") {
  (doc as unknown as { visibilityState: string }).visibilityState = value;
}

function mountWorkspace(address: string | undefined) {
  const element = (ready: boolean) =>
    createElement(Harness, { ready, address });

  // Mount an inert tree first so the fake DOM globals exist, then give the
  // fake window real listener/dispatch support before the hook subscribes.
  const mounted = mountReact(element(false));
  const win = window as unknown as {
    addEventListener: (type: string, listener: EventListener) => void;
    removeEventListener: (type: string, listener: EventListener) => void;
    dispatchEvent: (event: Event) => boolean;
  };
  const windowListeners = new Map<string, Set<EventListener>>();
  win.addEventListener = (type, listener) => {
    const listeners = windowListeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    windowListeners.set(type, listeners);
  };
  win.removeEventListener = (type, listener) => {
    windowListeners.get(type)?.delete(listener);
  };
  win.dispatchEvent = (event) => {
    for (const listener of windowListeners.get(event.type) ?? []) {
      listener(event);
    }
    return true;
  };

  mounted.rerender(element(true));
  return {
    mounted,
    doc: document,
    win,
    windowListeners,
  };
}

describe("useBillingWorkspace auto refresh", () => {
  let mounted: MountedTree | null = null;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    mocks.fetchWorkspace.mockReset();
    mocks.executeCommand.mockReset();
    mocks.locate.mockReset();
    mocks.fetchWorkspace.mockResolvedValue({
      ok: true,
      data: makeWorkspace(),
    } satisfies BillingResult<Workspace>);
    mocks.locate.mockResolvedValue({
      graphqlUrl: "https://switchboard.example/graphql",
    });
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.useRealTimers();
  });

  it("refreshes on visibilitychange to visible and throttles focus right after it", async () => {
    const session = mountWorkspace(ALICE);
    mounted = session.mounted;
    await flushMicrotasks();
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);
    mocks.fetchWorkspace.mockClear();

    setVisibility(session.doc, "hidden");
    act(() => {
      session.doc.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.fetchWorkspace).not.toHaveBeenCalled();

    setVisibility(session.doc, "visible");
    await act(async () => {
      session.doc.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);

    await act(async () => {
      session.win.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);
  });

  it("refreshes every 60 seconds while visible and not while hidden", async () => {
    const session = mountWorkspace(ALICE);
    mounted = session.mounted;
    await flushMicrotasks();
    mocks.fetchWorkspace.mockClear();

    setVisibility(session.doc, "visible");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);

    setVisibility(session.doc, "hidden");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);

    setVisibility(session.doc, "visible");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(2);
  });

  it("does not fetch without an address", async () => {
    const session = mountWorkspace(undefined);
    mounted = session.mounted;
    await flushMicrotasks();

    setVisibility(session.doc, "visible");
    await act(async () => {
      session.doc.dispatchEvent(new Event("visibilitychange"));
      session.win.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(mocks.fetchWorkspace).not.toHaveBeenCalled();
  });

  it("removes listeners and clears the interval on unmount", async () => {
    const session = mountWorkspace(ALICE);
    mounted = session.mounted;
    await flushMicrotasks();
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);
    mocks.fetchWorkspace.mockClear();

    const EventCtor = Event;
    setVisibility(session.doc, "visible");
    session.mounted.unmount();
    mounted = null;

    expect(session.windowListeners.get("focus")?.size ?? 0).toBe(0);
    await act(async () => {
      session.doc.dispatchEvent(new EventCtor("visibilitychange"));
      session.win.dispatchEvent(new EventCtor("focus"));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.fetchWorkspace).not.toHaveBeenCalled();
  });
});
