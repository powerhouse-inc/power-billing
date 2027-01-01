import { act, createElement, useLayoutEffect } from "react";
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
  /** What Connect keeps of connections, whether they are up or down */
  records: new Map<string, unknown>(),
  subscribeChanges:
    vi.fn<
      (
        driveId: string,
        handlers: {
          onChange: () => void;
          onComplete?: () => void;
          onLive?: (live: boolean) => void;
        },
      ) => () => void
    >(),
}));

vi.mock("@powerhousedao/reactor-browser", () => {
  const switchboards = { locate: mocks.locate };
  const remotes: unknown[] = [];
  const sync = { list: () => [], records: mocks.records };
  return {
    ambientRenownTokenProvider: vi.fn(() => Promise.resolve("token")),
    useSwitchboards: () => switchboards,
    useSync: () => sync,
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
      subscribeChanges(
        driveId: string,
        handlers: {
          onChange: () => void;
          onComplete?: () => void;
          onLive?: (live: boolean) => void;
        },
      ) {
        return mocks.subscribeChanges(driveId, handlers);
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

let current: ReturnType<typeof useBillingWorkspace>;

function HookProbe({
  driveId,
  address,
}: {
  driveId: string;
  address: string | undefined;
}) {
  const state = useBillingWorkspace({ driveId, address });
  useLayoutEffect(() => {
    current = state;
  });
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
    mocks.records.clear();
    mocks.subscribeChanges.mockReset();
    mocks.subscribeChanges.mockReturnValue(() => undefined);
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

  it("opens a local drive without an organization error or API requests", async () => {
    mocks.locate.mockResolvedValue(undefined);
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    expect(current).toMatchObject({
      workspace: null,
      endpointUrl: null,
      error: null,
      loading: false,
    });
    await current.refresh();
    expect((await current.runCommand({ type: "directoryHistory" })).ok).toBe(
      false,
    );
    expect(mocks.fetchWorkspace).not.toHaveBeenCalled();
    expect(mocks.executeCommand).not.toHaveBeenCalled();
  });

  it("finds the organization although Connect dropped its connection, and says so while it is away", async () => {
    mocks.locate.mockResolvedValue(undefined);
    mocks.fetchWorkspace.mockResolvedValueOnce({
      ok: false,
      error: { code: "UNAVAILABLE", message: "We couldn't load it." },
    });
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    expect(current.error).toBeNull();

    // Connect gives up on the connection a moment after the page started.
    mocks.records.set("org", {
      name: "org",
      collectionId: { driveId: DRIVE_ID },
      channelConfig: {
        parameters: { url: "https://switchboard.example/graphql/r" },
      },
    });
    act(() => vi.advanceTimersByTime(2_000));
    await flushMicrotasks();
    expect(current.endpointSource).toBe("synced-drive");
    expect(current.error?.message).toBe("We couldn't load it.");

    setVisibility(document, "visible");
    act(() => vi.advanceTimersByTime(60_000));
    await flushMicrotasks();
    expect(current.error).toBeNull();
    expect(current.workspace).toEqual(makeWorkspace());
  });

  it("still reports a rejected remote URL and sends it no requests", async () => {
    mocks.locate.mockResolvedValue({
      graphqlUrl: "http://insecure.example/graphql",
    });
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    expect(current.error?.code).toBe("UNAVAILABLE");
    expect(mocks.fetchWorkspace).not.toHaveBeenCalled();
  });

  it("does not restore an outdated workspace after a newer authentication refusal", async () => {
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    expect(current.workspace).toEqual(makeWorkspace());
    let release!: () => void;
    mocks.fetchWorkspace.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () => resolve({ ok: true, data: makeWorkspace() });
      }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = current.refresh();
    });
    mocks.executeCommand.mockResolvedValueOnce({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Expired" },
    });
    await act(async () => {
      await current.runCommand({ type: "directoryHistory" });
    });
    await act(async () => {
      release();
      await pending;
    });
    expect(current.workspace).toBeNull();
    expect(current.error?.code).toBe("UNAUTHENTICATED");
  });

  it("returns a superseded command's own success and keeps the newest workspace", async () => {
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    const named = (name: string): Workspace => ({
      ...makeWorkspace(),
      organization: { name, active: true },
    });
    let release!: () => void;
    mocks.executeCommand.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () =>
          resolve({ ok: true, data: { workspace: named("Stale") } });
      }),
    );
    let pending!: Promise<BillingResult<CommandOutput>>;
    act(() => {
      pending = current.runCommand({ type: "directoryHistory" });
    });
    // A later refresh lands first.
    mocks.fetchWorkspace.mockResolvedValueOnce({
      ok: true,
      data: named("Newer"),
    });
    await act(async () => {
      await current.refresh();
    });
    expect(current.workspace?.organization?.name).toBe("Newer");
    const fetches = mocks.fetchWorkspace.mock.calls.length;
    mocks.fetchWorkspace.mockResolvedValueOnce({
      ok: true,
      data: named("Refetched"),
    });
    let result!: BillingResult<CommandOutput>;
    await act(async () => {
      release();
      result = await pending;
    });
    // The command committed: the caller sees success, not a failure.
    expect(result.ok).toBe(true);
    expect(current.error).toBeNull();
    expect(current.workspace?.organization?.name).not.toBe("Stale");
    await flushMicrotasks();
    // The workspace comes from a re-read newer than both replies.
    expect(mocks.fetchWorkspace.mock.calls.length).toBe(fetches + 1);
    expect(current.workspace?.organization?.name).toBe("Refetched");
  });

  it("rejects a superseded reply for another account", async () => {
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    let release!: () => void;
    mocks.executeCommand.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () =>
          resolve({
            ok: true,
            data: { workspace: { ...makeWorkspace(), driveId: "other" } },
          });
      }),
    );
    let pending!: Promise<BillingResult<CommandOutput>>;
    act(() => {
      pending = current.runCommand({ type: "directoryHistory" });
    });
    await act(async () => {
      await current.refresh();
    });
    let result!: BillingResult<CommandOutput>;
    await act(async () => {
      release();
      result = await pending;
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });
  });

  it("rejects foreign wallet and drive replies, including command data", async () => {
    const other = makeWorkspace();
    other.me.address = "0x2222222222222222222222222222222222222222";
    mocks.fetchWorkspace.mockResolvedValueOnce({ ok: true, data: other });
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    expect(current.workspace).toBeNull();
    mocks.executeCommand.mockResolvedValueOnce({
      ok: true,
      data: { workspace: { ...makeWorkspace(), driveId: "other" } },
    });
    await act(async () => {
      expect((await current.runCommand({ type: "directoryHistory" })).ok).toBe(
        false,
      );
    });
    expect(current.workspace).toBeNull();
  });

  it("refreshes permissions after a forbidden command and blocks detached callbacks", async () => {
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    mocks.executeCommand.mockResolvedValueOnce({
      ok: false,
      error: { code: "FORBIDDEN", message: "Lost access" },
    });
    mocks.fetchWorkspace.mockResolvedValueOnce({
      ok: false,
      error: { code: "FORBIDDEN", message: "Lost access" },
    });
    await act(async () => {
      await current.runCommand({ type: "directoryHistory" });
    });
    expect(current.workspace).toBeNull();
    const detached = current.runCommand;
    mounted.unmount();
    mounted = null;
    expect((await detached({ type: "directoryHistory" })).ok).toBe(false);
    expect(mocks.executeCommand).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending command when its session ends and discards a late reply", async () => {
    mounted = mountWorkspace(ALICE).mounted;
    await flushMicrotasks();
    mocks.executeCommand.mockResolvedValueOnce({
      ok: true,
      data: { workspace: makeWorkspace() },
    });
    const result = current.runCommand({ type: "directoryHistory" });
    const signal = mocks.executeCommand.mock.calls[0][2];
    expect(signal?.aborted).toBe(false);
    mounted.unmount();
    mounted = null;
    expect(signal?.aborted).toBe(true);
    expect((await result).ok).toBe(false);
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

  it("reloads the workspace on live change events and respects in-flight requests", async () => {
    const stop = vi.fn();
    let handlers: {
      onChange: () => void;
      onComplete?: () => void;
      onLive?: (live: boolean) => void;
    } | null = null;
    mocks.subscribeChanges.mockImplementation((_driveId, h) => {
      handlers = h;
      return stop;
    });

    const session = mountWorkspace(ALICE);
    mounted = session.mounted;
    await flushMicrotasks();

    expect(mocks.subscribeChanges).toHaveBeenCalledTimes(1);
    expect(mocks.subscribeChanges).toHaveBeenCalledWith(
      DRIVE_ID,
      expect.any(Object),
    );
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);
    mocks.fetchWorkspace.mockClear();

    // Live event reloads workspace immediately.
    await act(async () => {
      handlers?.onChange();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);
    mocks.fetchWorkspace.mockClear();

    // Respect the in-flight request rule: while a refresh is running, a live
    // event does not start a second concurrent fetch, and triggers one
    // follow-up fetch once the in-flight request settles.
    let release!: () => void;
    mocks.fetchWorkspace.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () => resolve({ ok: true, data: makeWorkspace() });
      }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = current.refresh();
    });
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);

    act(() => {
      handlers?.onChange();
    });
    // Still only the one in-flight request.
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);

    await act(async () => {
      release();
      await pending;
    });
    await flushMicrotasks();
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(2);
  });

  it("reads what changed meanwhile once when a hidden tab is looked at again", async () => {
    let handlers: { onChange: () => void } | null = null;
    mocks.subscribeChanges.mockImplementation((_driveId, h) => {
      handlers = h;
      return vi.fn();
    });
    const session = mountWorkspace(ALICE);
    mounted = session.mounted;
    await flushMicrotasks();
    mocks.fetchWorkspace.mockClear();

    setVisibility(session.doc, "hidden");
    await act(async () => {
      for (let i = 0; i < 5; i += 1) handlers?.onChange();
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(mocks.fetchWorkspace).not.toHaveBeenCalled();

    setVisibility(session.doc, "visible");
    await act(async () => {
      session.doc.dispatchEvent(new Event("visibilitychange"));
      session.win.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);
  });

  it("asks every five minutes while the server tells of changes, and every minute otherwise", async () => {
    let handlers: { onLive?: (live: boolean) => void } | null = null;
    mocks.subscribeChanges.mockImplementation((_driveId, h) => {
      handlers = h;
      return vi.fn();
    });
    const session = mountWorkspace(ALICE);
    mounted = session.mounted;
    await flushMicrotasks();
    setVisibility(session.doc, "visible");
    const after = async (minutes: number) => {
      mocks.fetchWorkspace.mockClear();
      for (let i = 0; i < minutes; i += 1)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60_000);
        });
      return mocks.fetchWorkspace.mock.calls.length;
    };

    handlers!.onLive?.(true);
    await after(1);
    expect(await after(10)).toBe(2);
    handlers!.onLive?.(false);
    expect(await after(10)).toBe(10);
  });

  it("closes the live subscription on sign-out, account switch, and unmount", async () => {
    const stops: ReturnType<typeof vi.fn>[] = [];
    mocks.subscribeChanges.mockImplementation(() => {
      const stop = vi.fn();
      stops.push(stop);
      return stop;
    });

    const session = mountWorkspace(ALICE);
    mounted = session.mounted;
    await flushMicrotasks();
    expect(stops).toHaveLength(1);
    expect(stops[0]).not.toHaveBeenCalled();

    // Sign-out closes the active subscription.
    session.mounted.rerender(
      createElement(Harness, { ready: true, address: undefined }),
    );
    await flushMicrotasks();
    expect(stops[0]).toHaveBeenCalledTimes(1);

    // Signing in as another account opens a new subscription.
    const BOB = "0x2222222222222222222222222222222222222222";
    const bobWorkspace = makeWorkspace();
    bobWorkspace.me.address = BOB;
    mocks.fetchWorkspace.mockResolvedValue({ ok: true, data: bobWorkspace });
    session.mounted.rerender(
      createElement(Harness, { ready: true, address: BOB }),
    );
    await flushMicrotasks();
    expect(stops).toHaveLength(2);
    expect(stops[1]).not.toHaveBeenCalled();

    // Unmount closes the second subscription.
    session.mounted.unmount();
    mounted = null;
    expect(stops[1]).toHaveBeenCalledTimes(1);
  });
});
