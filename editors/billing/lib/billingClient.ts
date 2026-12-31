import {
  billingCommandRequest,
  billingWorkspaceRequest,
  readBillingResponse,
  type BillingRequestBody,
} from "../../../billing/protocol.js";
import type {
  BillingError,
  BillingErrorCode,
  BillingResult,
  Command,
  CommandOutput,
  Workspace,
} from "../../../billing/protocol.js";
import {
  deriveBillingSubscriptionsEndpoint,
  subscribeBillingChanges,
  type BillingSubscriptionHandlers,
} from "./billingSubscription.js";
import { plainError } from "./plain-error.js";

export { deriveBillingSubscriptionsEndpoint };
export type { BillingSubscriptionHandlers };

const BILLING_SUBGRAPH_SUFFIX = "/graphql/billing-api";
const DEFAULT_TIMEOUT_MS = 20_000;

export interface BillingEndpointSources {
  /** Switchboard URL located by `SwitchboardDirectory.locate(driveId)` for the opened drive. */
  locatedSwitchboardUrl?: string | null;
  /** Sync channel URL of the remote bound to the opened drive (e.g. `https://org.example/graphql/r`). */
  syncedDriveChannelUrl?: string | null;
  /** Explicit trusted local-dev override (only accepted when both pageOrigin and override are loopback). */
  localDevOverride?: string | null;
  /** Current page origin, e.g. `window.location.origin`. */
  pageOrigin?: string | null;
}

export type EndpointResolution =
  | {
      ok: true;
      url: string;
      source: "located-switchboard" | "synced-drive" | "local-dev-override";
    }
  | {
      ok: false;
      error: BillingError;
    };

/**
 * Typed error thrown by UI command handlers so form dialogs can preserve
 * `code` and `field` for inline field-level error messages.
 */
export class BillingCommandError extends Error {
  readonly code: BillingErrorCode;
  readonly field?: string;

  constructor(error: BillingError) {
    super(error.message);
    this.name = "BillingCommandError";
    this.code = error.code;
    this.field = error.field;
  }
}

/**
 * Whether an API error should clear the cached workspace snapshot.
 * - `UNAUTHENTICATED`: always clear (session rejected/expired).
 * - `FORBIDDEN` on workspace fetch: clear (caller lost drive/workspace read access).
 * - `FORBIDDEN` on a command: keep cached workspace (role-refused action or stale `can`).
 * - `UNAVAILABLE` and other domain errors: keep cached workspace.
 */
export function shouldClearWorkspaceOnError(
  code: BillingErrorCode,
  source: "fetch" | "command",
): boolean {
  if (code === "UNAUTHENTICATED") return true;
  if (code === "FORBIDDEN" && source === "fetch") return true;
  return false;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]"
  );
}

function parseTrustedSwitchboardUrl(
  raw: string,
  requireLoopback: boolean,
): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const loopback = isLoopbackHost(parsed.hostname);
  if (requireLoopback && !loopback) {
    return null;
  }

  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && loopback)
  ) {
    return null;
  }

  // Reject embedded credentials, query parameters, or fragments
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }

  return parsed;
}

function toBillingSubgraphUrl(parsed: URL): string {
  let pathname = parsed.pathname.replace(/\/+$/, "");

  if (pathname.endsWith(BILLING_SUBGRAPH_SUFFIX)) {
    return `${parsed.origin}${pathname}`;
  }

  const graphqlIndex = pathname.indexOf("/graphql");
  if (graphqlIndex >= 0) {
    const prefix = pathname.slice(0, graphqlIndex);
    return `${parsed.origin}${prefix}${BILLING_SUBGRAPH_SUFFIX}`;
  }

  const driveIndex = pathname.indexOf("/d/");
  if (driveIndex >= 0) {
    pathname = pathname.slice(0, driveIndex);
  }

  return `${parsed.origin}${pathname}${BILLING_SUBGRAPH_SUFFIX}`;
}

/** The cause goes to the console; a person can only ask for help with it. */
function refuseAndLog(cause: string): EndpointResolution {
  console.error(`Billing can't use this drive's address: ${cause}`);
  return {
    ok: false,
    error: {
      code: "UNAVAILABLE",
      message:
        "Billing can't connect to this drive safely. Ask whoever looks after your workspace.",
    },
  };
}

/**
 * Derive the trusted `billing-api` GraphQL endpoint strictly from the
 * Switchboard serving the opened drive (or an explicit loopback-only local dev override).
 * Rejects free-form endpoints, insecure non-loopback HTTP URLs, credentialed URLs,
 * cross-host overrides, and origin mismatches between located and synced Switchboards.
 */
export function deriveBillingEndpoint(
  sources: BillingEndpointSources,
): EndpointResolution {
  const hasLocated = Boolean(sources.locatedSwitchboardUrl?.trim());
  const hasSynced = Boolean(sources.syncedDriveChannelUrl?.trim());

  const parsedLocated = hasLocated
    ? parseTrustedSwitchboardUrl(sources.locatedSwitchboardUrl ?? "", false)
    : null;
  const parsedSynced = hasSynced
    ? parseTrustedSwitchboardUrl(sources.syncedDriveChannelUrl ?? "", false)
    : null;

  if (hasLocated && !parsedLocated) {
    return refuseAndLog(
      "The Switchboard URL for this drive is not a trusted HTTPS or local endpoint.",
    );
  }

  if (hasSynced && !parsedSynced) {
    return refuseAndLog(
      "The synced Switchboard channel URL for this drive is not a trusted HTTPS or local endpoint.",
    );
  }

  if (
    parsedLocated &&
    parsedSynced &&
    parsedLocated.origin !== parsedSynced.origin
  ) {
    return refuseAndLog(
      "The located Switchboard origin does not match the opened drive's synced Switchboard.",
    );
  }

  if (parsedLocated) {
    return {
      ok: true,
      url: toBillingSubgraphUrl(parsedLocated),
      source: "located-switchboard",
    };
  }

  if (parsedSynced) {
    return {
      ok: true,
      url: toBillingSubgraphUrl(parsedSynced),
      source: "synced-drive",
    };
  }

  if (sources.localDevOverride) {
    const pageUrl = sources.pageOrigin
      ? parseTrustedSwitchboardUrl(sources.pageOrigin, true)
      : null;
    const overrideUrl = parseTrustedSwitchboardUrl(
      sources.localDevOverride,
      true,
    );
    if (!pageUrl || !overrideUrl) {
      return refuseAndLog(
        "A local development Billing API override is only permitted when both Connect and the target Switchboard run on localhost.",
      );
    }
    return {
      ok: true,
      url: toBillingSubgraphUrl(overrideUrl),
      source: "local-dev-override",
    };
  }

  return {
    ok: false,
    error: {
      code: "UNAVAILABLE",
      message:
        "Billing can't find your organization here. Open your organization's Billing drive, or try again.",
    },
  };
}

/** What a person was doing, for "We couldn't …" */
const DOING: Partial<Record<Command["type"], string>> = {
  submit: "submit this invoice",
  getSubmission: "load this invoice",
  directoryHistory: "load the change history",
};

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type TokenProvider = () => Promise<string | undefined>;

export interface BillingClientOptions {
  endpoint: string;
  getToken: TokenProvider;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export class BillingApiClient {
  private readonly endpoint: string;
  private readonly getToken: TokenProvider;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: BillingClientOptions) {
    const validated = parseTrustedSwitchboardUrl(options.endpoint, false);
    if (!validated || !validated.pathname.endsWith(BILLING_SUBGRAPH_SUFFIX)) {
      throw new Error(
        "BillingApiClient requires a validated /graphql/billing-api endpoint URL.",
      );
    }
    this.endpoint = validated.toString();
    this.getToken = options.getToken;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async fetchWorkspace(
    driveId: string,
    signal?: AbortSignal,
  ): Promise<BillingResult<Workspace>> {
    return this.request<Workspace>(
      billingWorkspaceRequest(driveId),
      "billingWorkspace",
      "load your invoices",
      signal,
    );
  }

  /** Runs `command` as its own `billing<Command>` mutation (billing/protocol.ts). */
  async executeCommand(
    driveId: string,
    command: Command,
    signal?: AbortSignal,
  ): Promise<BillingResult<CommandOutput>> {
    const { field, ...body } = billingCommandRequest(driveId, command);
    return this.request<CommandOutput>(
      body,
      field,
      DOING[command.type] ?? "complete your request",
      signal,
    );
  }

  /**
   * Opens a live `billingChanged(driveId)` subscription over `graphql-ws` at
   * the same Switchboard host with the same bearer token provider (ADR 0023).
   */
  subscribeChanges(
    driveId: string,
    handlers: BillingSubscriptionHandlers,
  ): () => void {
    return subscribeBillingChanges({
      endpoint: this.endpoint,
      driveId,
      getToken: this.getToken,
      ...handlers,
    });
  }

  private async request<TResult>(
    requestBody: BillingRequestBody,
    field: string,
    what: string,
    externalSignal?: AbortSignal,
  ): Promise<BillingResult<TResult>> {
    let token: string | undefined;
    try {
      token = await this.getToken();
    } catch {
      return {
        ok: false,
        error: {
          code: "UNAUTHENTICATED",
          message: "We couldn't check your sign-in. Please sign in again.",
        },
      };
    }

    if (!token || !token.trim()) {
      return {
        ok: false,
        error: {
          code: "UNAUTHENTICATED",
          message: "Sign in with Renown to access Billing.",
        },
      };
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: "Request was cancelled.",
          },
        };
      }
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify(requestBody),
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: controller.signal,
      });

      // Switchboard REQUIRE_AUTHENTICATED_CALLER returns HTTP 401 on expired/invalid bearer.
      if (response.status === 401) {
        return {
          ok: false,
          error: {
            code: "UNAUTHENTICATED",
            message: "Your sign-in wasn't accepted. Please sign in again.",
          },
        };
      }

      // A GraphQL server answers a request it cannot run (validation,
      // variable coercion) with HTTP 400 and a GraphQL body; read it below.
      // Every other non-OK status (including a proxy/WAF 403) maps to
      // UNAVAILABLE so cached data stays intact. Domain errors, FORBIDDEN
      // included, come back with HTTP 200 as GraphQL errors.
      if (!response.ok && response.status !== 400) {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: plainError({ status: response.status }, what),
          },
        };
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        return {
          ok: false,
          error: { code: "UNAVAILABLE", message: plainError(error, what) },
        };
      }

      // The first GraphQL error by its extensions.code (a BillingErrorCode;
      // anything else is UNAVAILABLE), or the typed object under `field`.
      const result = readBillingResponse<TResult>(body, field);
      // An unexpected failure comes with its raw text; a refusal is written
      // for people.
      return result.ok || result.error.code !== "UNAVAILABLE"
        ? result
        : {
            ok: false,
            error: {
              ...result.error,
              message: plainError(result.error.message, what),
            },
          };
    } catch (err) {
      if (externalSignal?.aborted) {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: "Request was cancelled.",
          },
        };
      }
      const isAbort = err instanceof DOMException && err.name === "AbortError";
      return {
        ok: false,
        error: {
          code: "UNAVAILABLE",
          message: plainError(
            isAbort
              ? {
                  name: "TimeoutError",
                  message: `No answer after ${this.timeoutMs} ms`,
                }
              : err,
            what,
          ),
        },
      };
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }
}
