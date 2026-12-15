import {
  BILLING_COMMAND_MUTATION,
  BILLING_WORKSPACE_QUERY,
  decodeBillingResult,
  encodeBillingCommand,
} from "../../../billing/protocol.js";
import type {
  BillingError,
  BillingErrorCode,
  BillingResult,
  Command,
  CommandOutput,
  Workspace,
} from "../../../billing/protocol.js";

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
    return {
      ok: false,
      error: {
        code: "UNAVAILABLE",
        message:
          "The Switchboard URL for this drive is not a trusted HTTPS or local endpoint.",
      },
    };
  }

  if (hasSynced && !parsedSynced) {
    return {
      ok: false,
      error: {
        code: "UNAVAILABLE",
        message:
          "The synced Switchboard channel URL for this drive is not a trusted HTTPS or local endpoint.",
      },
    };
  }

  if (
    parsedLocated &&
    parsedSynced &&
    parsedLocated.origin !== parsedSynced.origin
  ) {
    return {
      ok: false,
      error: {
        code: "UNAVAILABLE",
        message:
          "The located Switchboard origin does not match the opened drive's synced Switchboard.",
      },
    };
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
      return {
        ok: false,
        error: {
          code: "UNAVAILABLE",
          message:
            "A local development Billing API override is only permitted when both Connect and the target Switchboard run on localhost.",
        },
      };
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
        "Billing needs the organization drive. Open a drive served by your organization Switchboard.",
    },
  };
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type TokenProvider = () => Promise<string | undefined>;

export interface BillingClientOptions {
  endpoint: string;
  getToken: TokenProvider;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

interface GraphQLEnvelope<TData> {
  data?: TData | null;
  errors?: Array<{
    message?: string;
    extensions?: Record<string, unknown>;
  }>;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isGraphQLEnvelope<TData>(
  value: unknown,
): value is GraphQLEnvelope<TData> {
  return isObjectRecord(value);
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
    return this.request<Workspace, { billingWorkspace?: unknown }>(
      BILLING_WORKSPACE_QUERY,
      { driveId },
      (data) => data.billingWorkspace,
      signal,
    );
  }

  async executeCommand(
    driveId: string,
    command: Command,
    signal?: AbortSignal,
  ): Promise<BillingResult<CommandOutput>> {
    return this.request<CommandOutput, { billingCommand?: unknown }>(
      BILLING_COMMAND_MUTATION,
      {
        driveId,
        command: encodeBillingCommand(command),
      },
      (data) => data.billingCommand,
      signal,
    );
  }

  private async request<TResult, TData extends Record<string, unknown>>(
    query: string,
    variables: Record<string, unknown>,
    selectPayload: (data: TData) => unknown,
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
          message: "Unable to verify your Renown session. Sign in again.",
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
        body: JSON.stringify({ query, variables }),
        credentials: "same-origin",
        redirect: "error",
        signal: controller.signal,
      });

      // Switchboard REQUIRE_AUTHENTICATED_CALLER returns HTTP 401 on expired/invalid bearer.
      if (response.status === 401) {
        return {
          ok: false,
          error: {
            code: "UNAUTHENTICATED",
            message:
              "Your Renown session was not accepted by this Switchboard. Sign in again.",
          },
        };
      }

      // All other non-OK HTTP statuses (including proxy/WAF 403) map to UNAVAILABLE so cached data stays intact.
      // Domain FORBIDDEN comes back inside HTTP 200 BillingResult JSON.
      if (!response.ok) {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: `The Billing API returned HTTP ${response.status}. Try again shortly.`,
          },
        };
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: "The Billing API returned an unreadable response.",
          },
        };
      }

      if (!isGraphQLEnvelope<TData>(body)) {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: "Unexpected response format from the Billing API.",
          },
        };
      }

      // Per api.md: domain/auth failures come inside BillingResult JSON;
      // GraphQL errors indicate transport/host failure -> UNAVAILABLE.
      if (Array.isArray(body.errors) && body.errors.length > 0) {
        const firstMessage = body.errors[0]?.message;
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message:
              typeof firstMessage === "string" && firstMessage.trim()
                ? `Billing API error: ${firstMessage.trim()}`
                : "The Billing API could not complete the request.",
          },
        };
      }

      if (!body.data || !isObjectRecord(body.data)) {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: "The Billing API returned no data.",
          },
        };
      }

      const rawJson = selectPayload(body.data);
      if (typeof rawJson !== "string") {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: "The Billing API returned an unexpected payload type.",
          },
        };
      }

      return decodeBillingResult<TResult>(rawJson);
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
          message: isAbort
            ? "The Billing API timed out. Check your connection and try again."
            : "Could not reach the Billing API for this drive.",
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
