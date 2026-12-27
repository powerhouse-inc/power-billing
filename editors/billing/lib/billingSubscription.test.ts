import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BILLING_CHANGED_SUBSCRIPTION } from "../../../billing/protocol.js";
import {
  backoffDelayMs,
  deriveBillingSubscriptionsEndpoint,
  subscribeBillingChanges,
} from "./billingSubscription.js";

type Listener = (event: unknown) => void;

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readonly protocol: string;
  readyState = FakeWebSocket.CONNECTING;
  sent: Record<string, unknown>[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  onopen: Listener | null = null;
  onmessage: Listener | null = null;
  onclose: Listener | null = null;
  onerror: Listener | null = null;
  private listeners = new Map<string, Set<Listener>>();

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocol = Array.isArray(protocols)
      ? (protocols[0] ?? "")
      : (protocols ?? "");
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener) {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.closedWith = { code, reason };
    this.emit("close", { code, reason, wasClean: code === 1000 });
  }

  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open", {});
  }

  serverMessage(payload: Record<string, unknown>) {
    this.emit("message", { data: JSON.stringify(payload) });
  }

  serverClose(code: number, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.closedWith = { code, reason };
    this.emit("close", { code, reason, wasClean: code === 1000 });
  }

  private emit(type: "open" | "message" | "close" | "error", event: unknown) {
    const prop =
      type === "open"
        ? this.onopen
        : type === "message"
          ? this.onmessage
          : type === "close"
            ? this.onclose
            : this.onerror;
    prop?.(event);
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe("deriveBillingSubscriptionsEndpoint", () => {
  it.each([
    [
      "https://billing.powerhouse.inc/graphql/billing-api",
      "wss://billing.powerhouse.inc/graphql/subscriptions",
    ],
    [
      "https://billing.powerhouse.inc/base/graphql/billing-api",
      "wss://billing.powerhouse.inc/graphql/subscriptions",
    ],
    [
      "http://127.0.0.1:7292/graphql/billing-api",
      "ws://127.0.0.1:7292/graphql/subscriptions",
    ],
  ])("maps %s to %s", (endpoint, expected) => {
    expect(deriveBillingSubscriptionsEndpoint(endpoint)).toBe(expected);
  });

  it("refuses untrusted HTTP or non-billing-api URLs", () => {
    expect(() =>
      deriveBillingSubscriptionsEndpoint(
        "http://org.example/graphql/billing-api",
      ),
    ).toThrow();
    expect(() =>
      deriveBillingSubscriptionsEndpoint("https://org.example/graphql/r"),
    ).toThrow();
  });
});

describe("backoffDelayMs", () => {
  it("grows exponentially and caps at 30 s plus bounded jitter", () => {
    expect(backoffDelayMs(0, () => 0)).toBe(1_000);
    expect(backoffDelayMs(1, () => 0)).toBe(2_000);
    expect(backoffDelayMs(2, () => 0)).toBe(4_000);
    expect(backoffDelayMs(10, () => 0)).toBe(30_000);
    expect(backoffDelayMs(20, () => 0.5)).toBe(31_500);
  });
});

describe("subscribeBillingChanges", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("connects to /graphql/subscriptions with bearer token and fires onChange on events", async () => {
    const onChange = vi.fn();
    const getToken = vi.fn(() => Promise.resolve("jwt-token-1"));

    const stop = subscribeBillingChanges({
      endpoint: "https://org.example/graphql/billing-api",
      driveId: "drive-1",
      getToken,
      onChange,
      webSocketImpl: FakeWebSocket,
      retryDelayMs: (n) => (n + 1) * 1_000,
    });

    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe("wss://org.example/graphql/subscriptions");

    ws.serverOpen();
    await flushMicrotasks();
    expect(ws.sent[0]).toEqual({
      type: "connection_init",
      payload: { authorization: "Bearer jwt-token-1" },
    });

    ws.serverMessage({ type: "connection_ack" });
    await flushMicrotasks();
    const subMsg = ws.sent.find((m) => m.type === "subscribe");
    expect(subMsg).toBeDefined();
    expect(subMsg?.payload).toEqual({
      query: BILLING_CHANGED_SUBSCRIPTION,
      variables: { driveId: "drive-1" },
    });

    ws.serverMessage({
      id: subMsg?.id,
      type: "next",
      payload: {
        data: { billingChanged: { seq: 1, at: "2026-12-16T12:00:00.000Z" } },
      },
    });
    await flushMicrotasks();
    expect(onChange).toHaveBeenCalledTimes(1);

    stop();
    await flushMicrotasks();
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("says whether the server tells of changes: from the connection until it ends or refuses", async () => {
    const onLive = vi.fn();
    const stop = subscribeBillingChanges({
      endpoint: "https://org.example/graphql/billing-api",
      driveId: "drive-1",
      getToken: () => Promise.resolve("jwt"),
      onChange: vi.fn(),
      onLive,
      webSocketImpl: FakeWebSocket,
      retryDelayMs: () => 1_000,
    });
    await flushMicrotasks();
    const ws = FakeWebSocket.instances[0];
    ws.serverOpen();
    await flushMicrotasks();
    expect(onLive).not.toHaveBeenCalled();
    ws.serverMessage({ type: "connection_ack" });
    await flushMicrotasks();
    expect(onLive).toHaveBeenLastCalledWith(true);

    const { id } = ws.sent.find((m) => m.type === "subscribe")!;
    ws.serverMessage({
      id,
      type: "error",
      payload: [{ message: "no", extensions: { code: "FORBIDDEN" } }],
    });
    await flushMicrotasks();
    expect(onLive).toHaveBeenLastCalledWith(false);
    stop();
  });

  it("reconnects with backoff using a fresh bearer token and reloads after reconnect", async () => {
    const onChange = vi.fn();
    let tokenSeq = 0;
    const getToken = vi.fn(() => Promise.resolve(`jwt-token-${++tokenSeq}`));
    const delays: number[] = [];

    const stop = subscribeBillingChanges({
      endpoint: "https://org.example/graphql/billing-api",
      driveId: "drive-1",
      getToken,
      onChange,
      webSocketImpl: FakeWebSocket,
      retryDelayMs: (retries) => {
        const ms = 1_000 * 2 ** retries;
        delays.push(ms);
        return ms;
      },
    });

    await flushMicrotasks();
    const ws1 = FakeWebSocket.instances[0];
    ws1.serverOpen();
    await flushMicrotasks();
    ws1.serverMessage({ type: "connection_ack" });
    await flushMicrotasks();

    // Simulate abnormal network drop.
    ws1.serverClose(1006, "Abnormal Closure");
    await flushMicrotasks();
    expect(delays).toEqual([1_000]);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // Wait out the backoff delay.
    await vi.advanceTimersByTimeAsync(1_000);
    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(2);

    const ws2 = FakeWebSocket.instances[1];
    ws2.serverOpen();
    await flushMicrotasks();
    expect(ws2.sent[0]).toEqual({
      type: "connection_init",
      payload: { authorization: "Bearer jwt-token-2" },
    });

    // Reconnection triggers a catch-up reload.
    ws2.serverMessage({ type: "connection_ack" });
    await flushMicrotasks();
    expect(onChange).toHaveBeenCalledTimes(1);

    stop();
    await flushMicrotasks();
  });

  it("stops retrying on Switchboard 4403 auth refusal and when stopped during backoff", async () => {
    const onChange = vi.fn();
    const stop1 = subscribeBillingChanges({
      endpoint: "https://org.example/graphql/billing-api",
      driveId: "drive-1",
      getToken: () => Promise.resolve("expired-jwt"),
      onChange,
      webSocketImpl: FakeWebSocket,
      retryDelayMs: () => 500,
    });

    await flushMicrotasks();
    const ws1 = FakeWebSocket.instances[0];
    ws1.serverOpen();
    await flushMicrotasks();
    ws1.serverClose(4403, "bearer-rejected");
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(1);
    stop1();

    // Stop while waiting in retry backoff must not open another socket.
    FakeWebSocket.instances = [];
    const stop2 = subscribeBillingChanges({
      endpoint: "https://org.example/graphql/billing-api",
      driveId: "drive-1",
      getToken: () => Promise.resolve("valid-jwt"),
      onChange,
      webSocketImpl: FakeWebSocket,
      retryDelayMs: () => 2_000,
    });

    await flushMicrotasks();
    const ws2 = FakeWebSocket.instances[0];
    ws2.serverOpen();
    await flushMicrotasks();
    ws2.serverMessage({ type: "connection_ack" });
    await flushMicrotasks();
    ws2.serverClose(1006, "Drop");
    await flushMicrotasks();

    stop2();
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  /** Opens the socket of the newest instance and returns its subscribe message. */
  async function ackLatest(): Promise<{
    ws: FakeWebSocket;
    id: unknown;
  }> {
    await flushMicrotasks();
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    if (ws.readyState === FakeWebSocket.CONNECTING) {
      ws.serverOpen();
      await flushMicrotasks();
      ws.serverMessage({ type: "connection_ack" });
      await flushMicrotasks();
    }
    const subscribes = ws.sent.filter((m) => m.type === "subscribe");
    return { ws, id: subscribes[subscribes.length - 1]?.id };
  }

  const subscribeCount = () =>
    FakeWebSocket.instances
      .flatMap((ws) => ws.sent)
      .filter((m) => m.type === "subscribe").length;

  it("subscribes again after the server ends the stream or refuses it for a passing reason", async () => {
    const onChange = vi.fn();
    const onComplete = vi.fn();
    const stop = subscribeBillingChanges({
      endpoint: "https://org.example/graphql/billing-api",
      driveId: "drive-1",
      getToken: () => Promise.resolve("jwt"),
      onChange,
      onComplete,
      webSocketImpl: FakeWebSocket,
      retryDelayMs: () => 1_000,
    });

    const first = await ackLatest();
    expect(subscribeCount()).toBe(1);
    // The server ends the subscription (a removed member, a restarted subgraph).
    first.ws.serverMessage({ id: first.id, type: "complete" });
    await flushMicrotasks();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(subscribeCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1_000);
    const second = await ackLatest();
    expect(subscribeCount()).toBe(2);

    // UNAVAILABLE (index catching up) or LIMIT_REACHED: try again later.
    second.ws.serverMessage({
      id: second.id,
      type: "error",
      payload: [{ message: "busy", extensions: { code: "UNAVAILABLE" } }],
    });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(1_000);
    await ackLatest();
    expect(subscribeCount()).toBe(3);

    stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(subscribeCount()).toBe(3);
  });

  it("stops for good when the server refuses the caller", async () => {
    for (const code of ["FORBIDDEN", "UNAUTHENTICATED"]) {
      FakeWebSocket.instances = [];
      const onError = vi.fn();
      const stop = subscribeBillingChanges({
        endpoint: "https://org.example/graphql/billing-api",
        driveId: "drive-1",
        getToken: () => Promise.resolve("jwt"),
        onChange: vi.fn(),
        onError,
        webSocketImpl: FakeWebSocket,
        retryDelayMs: () => 1_000,
      });
      const { ws, id } = await ackLatest();
      ws.serverMessage({
        id,
        type: "error",
        payload: [{ message: "no", extensions: { code } }],
      });
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(10_000);
      await flushMicrotasks();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(subscribeCount()).toBe(1);
      expect(
        FakeWebSocket.instances.every(
          (socket) => socket.readyState === FakeWebSocket.CLOSED,
        ),
      ).toBe(true);
      stop();
    }
  });
});
