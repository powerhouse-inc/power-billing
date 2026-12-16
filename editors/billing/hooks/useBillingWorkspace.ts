import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ambientRenownTokenProvider,
  useSwitchboards,
  useSyncList,
} from "@powerhousedao/reactor-browser";
import type {
  BillingError,
  BillingResult,
  Command,
  CommandOutput,
  Workspace,
} from "../../../billing/protocol.js";
import { billingLocalApiOverride } from "../config.js";
import {
  BillingApiClient,
  deriveBillingEndpoint,
  shouldClearWorkspaceOnError,
} from "../lib/billingClient.js";

export interface UseBillingWorkspaceResult {
  workspace: Workspace | null;
  loading: boolean;
  refreshing: boolean;
  error: BillingError | null;
  endpointUrl: string | null;
  endpointSource: string | null;
  /** Client ISO timestamp of the last successful workspace response. */
  lastRefreshedAt: string | null;
  refresh: () => Promise<void>;
  runCommand: (command: Command) => Promise<BillingResult<CommandOutput>>;
}

function findSyncedChannelUrlForDrive(
  remotes: ReturnType<typeof useSyncList>,
  driveId: string,
): string | null {
  for (const remote of remotes) {
    const collection = remote.meta.collectionId;
    if (collection.driveId === driveId) {
      const urlParam = remote.meta.channelConfig.parameters.url;
      if (typeof urlParam === "string" && urlParam.trim()) {
        return urlParam.trim();
      }
    }
  }
  return null;
}

interface ScopedWorkspaceState {
  sessionKey: string;
  workspace: Workspace | null;
  error: BillingError | null;
  lastRefreshedAt: string | null;
  loaded: boolean;
}

interface LocateState {
  driveId: string;
  url: string | null;
  done: boolean;
}

/**
 * Manages the authenticated organization Billing API connection for one (driveId, address).
 * - Derives the endpoint strictly from the Switchboard serving `driveId` (plus optional loopback dev override in config.ts).
 * - Scopes all state by `(driveId, address)` so drive/account switches never expose stale data.
 */
export function useBillingWorkspace({
  driveId,
  address,
}: {
  driveId: string;
  address: string | undefined;
}): UseBillingWorkspaceResult {
  const switchboards = useSwitchboards();
  const remotes = useSyncList();

  const [locateState, setLocateState] = useState<LocateState>({
    driveId: "",
    url: null,
    done: false,
  });

  const sessionKey = `${driveId}:${address?.toLowerCase() ?? ""}`;
  const sessionKeyRef = useRef(sessionKey);
  useEffect(() => {
    sessionKeyRef.current = sessionKey;
  }, [sessionKey]);

  const [wsState, setWsState] = useState<ScopedWorkspaceState>({
    sessionKey,
    workspace: null,
    error: null,
    lastRefreshedAt: null,
    loaded: false,
  });
  const [refreshing, setRefreshing] = useState(false);

  const syncedChannelUrl = useMemo(
    () => findSyncedChannelUrlForDrive(remotes, driveId),
    [remotes, driveId],
  );

  // Locate the Switchboard serving this drive via Connect's SwitchboardDirectory
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function locate() {
      let resolvedUrl: string | null = null;
      try {
        if (switchboards && driveId) {
          const entry = await switchboards.locate(driveId, controller.signal);
          resolvedUrl = entry?.graphqlUrl ?? null;
        }
      } catch {
        resolvedUrl = null;
      }
      if (!cancelled) {
        setLocateState({ driveId, url: resolvedUrl, done: true });
      }
    }

    void locate();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [switchboards, driveId]);

  const locating = locateState.driveId !== driveId || !locateState.done;
  const locatedUrl = locateState.driveId === driveId ? locateState.url : null;

  const endpointResolution = useMemo(() => {
    const pageOrigin =
      typeof window !== "undefined" ? window.location.origin : null;
    return deriveBillingEndpoint({
      locatedSwitchboardUrl: locatedUrl,
      syncedDriveChannelUrl: syncedChannelUrl,
      localDevOverride: billingLocalApiOverride,
      pageOrigin,
    });
  }, [locatedUrl, syncedChannelUrl]);

  const client = useMemo(() => {
    if (!endpointResolution.ok) return null;
    return new BillingApiClient({
      endpoint: endpointResolution.url,
      getToken: ambientRenownTokenProvider,
    });
  }, [endpointResolution]);

  const requestsInFlightRef = useRef(0);
  const lastAutoRefreshAtRef = useRef(0);

  const fetchAndApply = useCallback(
    async (signal?: AbortSignal) => {
      const requestSession = sessionKey;
      if (!address || !client) return;

      const result = await client.fetchWorkspace(driveId, signal);
      if (signal?.aborted || sessionKeyRef.current !== requestSession) {
        return;
      }

      if (result.ok) {
        setWsState({
          sessionKey: requestSession,
          workspace: result.data,
          error: null,
          lastRefreshedAt: new Date().toISOString(),
          loaded: true,
        });
      } else {
        const shouldClear = shouldClearWorkspaceOnError(
          result.error.code,
          "fetch",
        );
        setWsState((prev) => ({
          sessionKey: requestSession,
          workspace:
            shouldClear || prev.sessionKey !== requestSession
              ? null
              : prev.workspace,
          error: result.error,
          lastRefreshedAt:
            shouldClear || prev.sessionKey !== requestSession
              ? null
              : prev.lastRefreshedAt,
          loaded: true,
        }));
      }
    },
    [address, client, driveId, sessionKey],
  );

  useEffect(() => {
    if (locating || !address || !client) return;
    const controller = new AbortController();
    const requestSession = sessionKey;

    requestsInFlightRef.current += 1;
    void client
      .fetchWorkspace(driveId, controller.signal)
      .then((result) => {
        if (
          controller.signal.aborted ||
          sessionKeyRef.current !== requestSession
        ) {
          return;
        }
        if (result.ok) {
          setWsState({
            sessionKey: requestSession,
            workspace: result.data,
            error: null,
            lastRefreshedAt: new Date().toISOString(),
            loaded: true,
          });
        } else {
          const shouldClear = shouldClearWorkspaceOnError(
            result.error.code,
            "fetch",
          );
          setWsState((prev) => ({
            sessionKey: requestSession,
            workspace:
              shouldClear || prev.sessionKey !== requestSession
                ? null
                : prev.workspace,
            error: result.error,
            lastRefreshedAt:
              shouldClear || prev.sessionKey !== requestSession
                ? null
                : prev.lastRefreshedAt,
            loaded: true,
          }));
        }
      })
      .finally(() => {
        requestsInFlightRef.current -= 1;
      });

    return () => controller.abort();
  }, [locating, address, client, driveId, sessionKey]);

  const refresh = useCallback(async () => {
    if (locating) return;
    requestsInFlightRef.current += 1;
    setRefreshing(true);
    try {
      await fetchAndApply();
    } finally {
      requestsInFlightRef.current -= 1;
      setRefreshing(false);
    }
  }, [locating, fetchAndApply]);

  const runCommand = useCallback(
    async (command: Command): Promise<BillingResult<CommandOutput>> => {
      const requestSession = sessionKeyRef.current;

      if (!address) {
        return {
          ok: false,
          error: {
            code: "UNAUTHENTICATED",
            message: "Sign in with Renown to continue.",
          },
        };
      }

      if (!client) {
        return {
          ok: false,
          error: endpointResolution.ok
            ? {
                code: "UNAVAILABLE",
                message: "No trusted Billing API endpoint is available.",
              }
            : endpointResolution.error,
        };
      }

      requestsInFlightRef.current += 1;
      const result = await (async () => {
        try {
          return await client.executeCommand(driveId, command);
        } finally {
          requestsInFlightRef.current -= 1;
        }
      })();
      if (sessionKeyRef.current !== requestSession) {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message: "Account or drive changed while the request was running.",
          },
        };
      }

      if (result.ok) {
        setWsState({
          sessionKey: requestSession,
          workspace: result.data.workspace,
          error: null,
          lastRefreshedAt: new Date().toISOString(),
          loaded: true,
        });
      } else if (shouldClearWorkspaceOnError(result.error.code, "command")) {
        setWsState({
          sessionKey: requestSession,
          workspace: null,
          error: result.error,
          lastRefreshedAt: null,
          loaded: true,
        });
      } else if (
        result.error.code === "STALE_REVISION" ||
        result.error.code === "ALREADY_CONFIGURED" ||
        result.error.code === "INVALID_STATE" ||
        result.error.code === "NOT_FOUND"
      ) {
        void fetchAndApply();
      }

      return result;
    },
    [address, client, driveId, endpointResolution, fetchAndApply],
  );

  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  const canAutoRefreshRef = useRef(false);
  useEffect(() => {
    canAutoRefreshRef.current =
      !locating && Boolean(address) && Boolean(client);
  }, [locating, address, client]);

  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }
    const AUTO_REFRESH_THROTTLE_MS = 15_000;
    const AUTO_REFRESH_INTERVAL_MS = 60_000;
    lastAutoRefreshAtRef.current = 0;

    const maybeRefresh = () => {
      if (document.visibilityState !== "visible") return;
      if (!canAutoRefreshRef.current) return;
      if (requestsInFlightRef.current > 0) return;
      const now = Date.now();
      if (now - lastAutoRefreshAtRef.current < AUTO_REFRESH_THROTTLE_MS) return;
      lastAutoRefreshAtRef.current = now;
      void refreshRef.current();
    };

    document.addEventListener("visibilitychange", maybeRefresh);
    window.addEventListener("focus", maybeRefresh);
    const intervalId = setInterval(maybeRefresh, AUTO_REFRESH_INTERVAL_MS);

    return () => {
      document.removeEventListener("visibilitychange", maybeRefresh);
      window.removeEventListener("focus", maybeRefresh);
      clearInterval(intervalId);
    };
  }, [sessionKey]);

  const isCurrentSession = wsState.sessionKey === sessionKey;
  const derivedError: BillingError | null = !address
    ? {
        code: "UNAUTHENTICATED",
        message: "Sign in with Renown to access Billing.",
      }
    : locating
      ? null
      : !client
        ? endpointResolution.ok
          ? {
              code: "UNAVAILABLE",
              message: "No trusted Billing API endpoint is available.",
            }
          : endpointResolution.error
        : isCurrentSession
          ? wsState.error
          : null;

  const workspace =
    address && client && isCurrentSession ? wsState.workspace : null;
  const lastRefreshedAt =
    address && client && isCurrentSession ? wsState.lastRefreshedAt : null;
  const error = derivedError;
  const loading =
    locating ||
    (Boolean(address && client) && (!isCurrentSession || !wsState.loaded));

  return {
    workspace,
    loading,
    refreshing,
    error,
    endpointUrl: endpointResolution.ok ? endpointResolution.url : null,
    endpointSource: endpointResolution.ok ? endpointResolution.source : null,
    lastRefreshedAt,
    refresh,
    runCommand,
  };
}
