/**
 * Live workspace change subscription over Switchboard's `/graphql/subscriptions`
 * WebSocket endpoint using `graphql-ws` (ADR 0023).
 *
 * Uses the same trusted Switchboard origin and Renown bearer token provider as
 * HTTP queries, reconnects with capped exponential backoff on transient socket
 * drops, and stops retrying on Switchboard 4403 auth refusals or explicit stop.
 */
import { createClient } from "graphql-ws";
import {
  BILLING_CHANGED_SUBSCRIPTION,
  type BillingChangeEvent,
} from "../../../billing/protocol.js";

const BILLING_SUBGRAPH_SUFFIX = "/graphql/billing-api";
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const MAX_JITTER_MS = 3_000;

/**
 * Switchboard 4403 WebSocket close reasons for rejected credentials
 * (`@powerhousedao/reactor-api` `WS_AUTH_CLOSE_REASONS`).
 */
const AUTH_REFUSAL_CLOSE_REASONS = [
  "authentication-required",
  "bearer-rejected",
];

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]"
  );
}

function isLikeCloseEvent(
  value: unknown,
): value is { code: number; reason: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "reason" in value
  );
}

function isAuthRefusalClose(error: unknown): boolean {
  return (
    isLikeCloseEvent(error) &&
    AUTH_REFUSAL_CLOSE_REASONS.includes(String(error.reason))
  );
}

/**
 * Derives the organization Switchboard's `/graphql/subscriptions` WebSocket URL
 * from a validated `/graphql/billing-api` HTTP(S) endpoint URL.
 *
 * The WebSocket stays at `/graphql/subscriptions` on the same origin even when
 * Switchboard runs with a `BASE_PATH` (Powerhouse docs, Switchboard endpoints),
 * so any path prefix before `/graphql` is dropped. Converts `https:` to `wss:`
 * and validated loopback `http:` to `ws:`, and refuses untrusted non-loopback
 * HTTP URLs, embedded credentials, query strings, or other paths.
 */
export function deriveBillingSubscriptionsEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      "deriveBillingSubscriptionsEndpoint requires a validated /graphql/billing-api endpoint URL.",
    );
  }
  const loopback = isLoopbackHost(parsed.hostname);
  const trustedProtocol =
    parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback);
  if (
    !trustedProtocol ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !parsed.pathname.endsWith(BILLING_SUBGRAPH_SUFFIX)
  ) {
    throw new Error(
      "deriveBillingSubscriptionsEndpoint requires a validated /graphql/billing-api endpoint URL.",
    );
  }
  const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  return `${wsProtocol}//${parsed.host}/graphql/subscriptions`;
}

/** Capped exponential backoff (1 s -> 30 s) with bounded jitter. */
export function backoffDelayMs(
  retries: number,
  random: () => number = Math.random,
): number {
  const base = Math.min(
    RETRY_BASE_MS * 2 ** Math.min(Math.max(0, retries), 10),
    RETRY_MAX_MS,
  );
  const jitter = Math.floor(random() * Math.min(base * 0.25, MAX_JITTER_MS));
  return base + jitter;
}

export type BillingSubscriptionHandlers = {
  onChange: () => void;
  onComplete?: () => void;
  onError?: (error: unknown) => void;
  /** Whether changes are being told, so that nobody needs to ask for them. */
  onLive?: (live: boolean) => void;
};

export type SubscribeBillingChangesOptions = BillingSubscriptionHandlers & {
  endpoint: string;
  driveId: string;
  getToken: () => Promise<string | undefined>;
  webSocketImpl?: unknown;
  retryDelayMs?: (retries: number) => number;
};

/**
 * Billing error codes that end live updates for good: the caller is not, or no
 * longer, allowed to subscribe. Any other refusal (`UNAVAILABLE`,
 * `LIMIT_REACHED`, an unknown error) is retried with backoff.
 */
const TERMINAL_ERROR_CODES = ["UNAUTHENTICATED", "FORBIDDEN"];

function isTerminalOperationError(error: unknown): boolean {
  if (isLikeCloseEvent(error)) return isAuthRefusalClose(error);
  if (!Array.isArray(error)) return false;
  return error.some((item: unknown) => {
    const code = (item as { extensions?: { code?: unknown } } | null)
      ?.extensions?.code;
    return typeof code === "string" && TERMINAL_ERROR_CODES.includes(code);
  });
}

/**
 * Opens one `billingChanged(driveId)` subscription over `graphql-ws`.
 *
 * The socket reconnects with backoff on drops (graphql-ws resubscribes on its
 * own). When the server ends the subscription (a removed member, a restarted
 * subgraph) or refuses it for a passing reason, it is opened again after a
 * backoff; `FORBIDDEN`, `UNAUTHENTICATED` and a 4403 auth refusal stop it.
 * Returns an idempotent `stop()` that unsubscribes, cancels any pending retry
 * and closes the WebSocket.
 */
export function subscribeBillingChanges(
  options: SubscribeBillingChangesOptions,
): () => void {
  const wsUrl = deriveBillingSubscriptionsEndpoint(options.endpoint);
  if (!options.webSocketImpl && typeof globalThis.WebSocket === "undefined") {
    return () => undefined;
  }
  let stopped = false;
  const abortController = new AbortController();
  const delayFor = (retries: number) =>
    options.retryDelayMs?.(retries) ?? backoffDelayMs(retries);

  const retryWait = (retries: number) =>
    new Promise<void>((resolve) => {
      if (stopped || abortController.signal.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        abortController.signal.removeEventListener("abort", onAbort);
        resolve();
      }, delayFor(retries));
      abortController.signal.addEventListener("abort", onAbort, { once: true });
    });

  const client = createClient({
    url: wsUrl,
    connectionParams: async () => {
      const token = await options.getToken();
      if (!token || !token.trim()) {
        throw new Error("Missing Renown bearer token");
      }
      return { authorization: `Bearer ${token.trim()}` };
    },
    retryAttempts: Infinity,
    retryWait,
    shouldRetry: (errOrCloseEvent) =>
      !stopped &&
      isLikeCloseEvent(errOrCloseEvent) &&
      !isAuthRefusalClose(errOrCloseEvent),
    on: {
      connected: (_socket, _payload, wasRetry) => {
        // Changes made while the socket was down: reload once.
        if (!stopped && wasRetry) {
          options.onChange();
        }
        if (!stopped) options.onLive?.(true);
      },
      closed: () => {
        if (!stopped) options.onLive?.(false);
      },
    },
    ...(options.webSocketImpl ? { webSocketImpl: options.webSocketImpl } : {}),
  });

  let unsubscribe: () => void = () => undefined;
  let resubscribeTimer: ReturnType<typeof setTimeout> | undefined;
  let resubscribes = 0;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(resubscribeTimer);
    unsubscribe();
    abortController.abort();
    void Promise.resolve(client.dispose()).catch(() => undefined);
  };

  const resubscribeLater = () => {
    if (stopped) return;
    clearTimeout(resubscribeTimer);
    resubscribeTimer = setTimeout(open, delayFor(resubscribes));
    resubscribes += 1;
  };

  function open(): void {
    if (stopped) return;
    let ended = false;
    unsubscribe = client.subscribe<{
      billingChanged?: BillingChangeEvent;
    }>(
      {
        query: BILLING_CHANGED_SUBSCRIPTION,
        variables: { driveId: options.driveId },
      },
      {
        next: (result) => {
          if (stopped || ended || !result.data?.billingChanged) return;
          resubscribes = 0;
          options.onChange();
        },
        error: (error) => {
          if (stopped || ended) return;
          ended = true;
          options.onLive?.(false);
          options.onError?.(error);
          if (isTerminalOperationError(error)) stop();
          else resubscribeLater();
        },
        complete: () => {
          if (stopped || ended) return;
          ended = true;
          options.onLive?.(false);
          options.onComplete?.();
          resubscribeLater();
        },
      },
    );
  }

  open();
  return stop;
}
