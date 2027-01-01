import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ambientRenownTokenProvider,
  useSwitchboards,
  useSync,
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
import { downRemotes } from "../private/local-reactor.js";

export interface UseBillingWorkspaceResult {
  workspace: Workspace | null;
  loading: boolean;
  refreshing: boolean;
  error: BillingError | null;
  endpointUrl: string | null;
  endpointSource: string | null;
  /** Client ISO timestamp of the last successful workspace response. */
  lastRefreshedAt: string | null;
  readWorkspace: () => Promise<Workspace>;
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

const LOOK_EVERY_MS = 2_000;

/**
 * The address of this drive when Connect dropped its connection, which it does
 * for as long as the page is open when the host didn't answer as the page
 * started (ADR 0030). Without it, the organization's drive looks like one that
 * was never connected: no invoices, and not a word about it.
 */
function useDroppedChannelUrl(
  driveId: string,
  syncedChannelUrl: string | null,
): string | null {
  const sync = useSync();
  const [dropped, setDropped] = useState({ driveId: "", url: "" });
  const url =
    !syncedChannelUrl && dropped.driveId === driveId && dropped.url
      ? dropped.url
      : null;
  const isSettled = Boolean(syncedChannelUrl ?? url);

  useEffect(() => {
    if (!sync || isSettled) return;
    const look = () => {
      const record = downRemotes(sync).find(
        ({ collectionId }) => collectionId.driveId === driveId,
      );
      const found = record?.channelConfig.parameters.url;
      if (typeof found === "string") setDropped({ driveId, url: found.trim() });
    };
    look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [sync, driveId, isSettled]);

  return url;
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
  failed: boolean;
}

/**
 * Manages the authenticated organization Billing API connection for one (driveId, address).
 * - Derives the endpoint strictly from the Switchboard serving `driveId` (plus optional loopback dev override in config.ts).
 * - Scopes all state by drive, address and endpoint so drive/account switches never expose stale data.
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
    failed: false,
  });

  const syncedChannelUrl = useMemo(
    () => findSyncedChannelUrlForDrive(remotes, driveId),
    [remotes, driveId],
  );
  const droppedChannelUrl = useDroppedChannelUrl(driveId, syncedChannelUrl);

  // Locate the Switchboard serving this drive via Connect's SwitchboardDirectory
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function locate() {
      let resolvedUrl: string | null = null;
      let failed = false;
      try {
        if (switchboards && driveId) {
          const entry = await switchboards.locate(driveId, controller.signal);
          resolvedUrl = entry?.graphqlUrl ?? null;
        }
      } catch {
        failed = true;
      }
      if (!cancelled) {
        setLocateState({ driveId, url: resolvedUrl, done: true, failed });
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
      syncedDriveChannelUrl: syncedChannelUrl ?? droppedChannelUrl,
      localDevOverride: billingLocalApiOverride,
      pageOrigin,
    });
  }, [locatedUrl, syncedChannelUrl, droppedChannelUrl]);

  const client = useMemo(() => {
    if (!endpointResolution.ok) return null;
    return new BillingApiClient({
      endpoint: endpointResolution.url,
      getToken: ambientRenownTokenProvider,
    });
  }, [endpointResolution]);

  const sessionKey = JSON.stringify([
    driveId,
    address?.toLowerCase(),
    endpointResolution.ok ? endpointResolution.url : null,
  ]);
  const session = useRef<{ key: string; signal: AbortSignal } | null>(null);
  const sequence = useRef(0);
  const applied = useRef(0);
  const pendingLiveRefreshRef = useRef(false);
  /** Something changed while the tab was hidden. */
  const pendingVisibleRefreshRef = useRef(false);
  /** The server tells of changes, so asking is only for safety. */
  const liveRef = useRef(false);
  useLayoutEffect(() => {
    applied.current = ++sequence.current;
    pendingLiveRefreshRef.current = false;
    pendingVisibleRefreshRef.current = false;
    const controller = new AbortController();
    session.current = { key: sessionKey, signal: controller.signal };
    return () => {
      pendingLiveRefreshRef.current = false;
      pendingVisibleRefreshRef.current = false;
      session.current = null;
      controller.abort();
    };
  }, [sessionKey]);

  const [wsState, setWsState] = useState<ScopedWorkspaceState>({
    sessionKey,
    workspace: null,
    error: null,
    lastRefreshedAt: null,
    loaded: false,
  });
  const [refreshing, setRefreshing] = useState(false);

  const requestsInFlightRef = useRef(0);
  const lastAutoRefreshAtRef = useRef(0);

  // The token provider is ambient. A wallet change can reach it before
  // Connect re-renders the editor. Never display that other account's reply.
  const foreignReply = useCallback(
    (workspace: Workspace | null): BillingError | null =>
      !workspace ||
      workspace.driveId !== driveId ||
      workspace.me.address.toLowerCase() !== address?.toLowerCase()
        ? {
            code: "UNAUTHENTICATED",
            message: "Account or drive changed. Sign in again.",
          }
        : null,
    [address, driveId],
  );

  const applyWorkspace = useCallback(
    (
      order: number,
      workspace: Workspace | null,
      error: BillingError | null,
    ) => {
      if (!error) {
        error = foreignReply(workspace);
        if (error) workspace = null;
      }
      applied.current = order;
      const refreshedAt = workspace ? new Date().toISOString() : null;
      const clear = error && shouldClearWorkspaceOnError(error.code, "fetch");
      setWsState((prev) => {
        const keep = !clear && prev.sessionKey === sessionKey;
        return {
          sessionKey,
          workspace: workspace ?? (keep ? prev.workspace : null),
          error,
          lastRefreshedAt: refreshedAt ?? (keep ? prev.lastRefreshedAt : null),
          loaded: true,
        };
      });
      return error;
    },
    [foreignReply, sessionKey],
  );

  const fetchAndApply = useCallback(
    async (signal?: AbortSignal) => {
      const active = session.current;
      if (!address || !client || active?.key !== sessionKey) return;
      const order = ++sequence.current;
      const result = await client.fetchWorkspace(driveId, signal);
      if (signal?.aborted || active.signal.aborted || order < applied.current)
        return;
      applyWorkspace(
        order,
        result.ok ? result.data : null,
        result.ok ? null : result.error,
      );
    },
    [address, client, driveId, sessionKey, applyWorkspace],
  );

  const refetchRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const canAutoRefreshRef = useRef(false);

  const finishInFlight = useCallback(() => {
    requestsInFlightRef.current -= 1;
    if (
      requestsInFlightRef.current === 0 &&
      pendingLiveRefreshRef.current &&
      canAutoRefreshRef.current &&
      session.current?.key === sessionKey
    ) {
      pendingLiveRefreshRef.current = false;
      void refetchRef.current();
    }
  }, [sessionKey]);

  useEffect(() => {
    if (locating || !address || !client) return;
    const controller = new AbortController();
    requestsInFlightRef.current += 1;
    void fetchAndApply(controller.signal).finally(() => {
      finishInFlight();
    });
    return () => controller.abort();
  }, [locating, address, client, fetchAndApply, finishInFlight]);

  /** A re-read after a command or live change event, counted so requests never overlap. */
  const refetch = useCallback(async () => {
    requestsInFlightRef.current += 1;
    try {
      await fetchAndApply();
    } finally {
      finishInFlight();
    }
  }, [fetchAndApply, finishInFlight]);

  useEffect(() => {
    refetchRef.current = refetch;
  }, [refetch]);

  const refresh = useCallback(async () => {
    if (locating) return;
    requestsInFlightRef.current += 1;
    setRefreshing(true);
    try {
      await fetchAndApply();
    } finally {
      setRefreshing(false);
      finishInFlight();
    }
  }, [locating, fetchAndApply, finishInFlight]);

  const runCommand = useCallback(
    async (command: Command): Promise<BillingResult<CommandOutput>> => {
      if (!address || session.current?.key !== sessionKey) {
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
                message: "We couldn't complete your request. Please try again.",
              }
            : endpointResolution.error,
        };
      }

      requestsInFlightRef.current += 1;
      const order = ++sequence.current;
      const { signal } = session.current;
      const result = await (async () => {
        try {
          return await client.executeCommand(driveId, command, signal);
        } finally {
          finishInFlight();
        }
      })();
      if (signal.aborted) {
        return {
          ok: false,
          error: {
            code: "UNAVAILABLE",
            message:
              "Your account or the drive changed in the meantime. Please try again.",
          },
        };
      }

      if (order < applied.current) {
        // A newer reply already landed: keep its workspace, never this one.
        // That read could have started before this command committed, so
        // re-read. The command's own result (a submission, history) is still
        // valid for its caller, so a committed command is not reported failed.
        void refetch();
        if (result.ok) {
          const foreign = foreignReply(result.data.workspace);
          if (foreign) return { ok: false, error: foreign };
        }
        return result;
      }
      if (result.ok) {
        const error = applyWorkspace(order, result.data.workspace, null);
        if (error) return { ok: false, error };
      } else if (shouldClearWorkspaceOnError(result.error.code, "command")) {
        applyWorkspace(order, null, result.error);
      } else if (
        result.error.code === "FORBIDDEN" ||
        result.error.code === "STALE_REVISION" ||
        result.error.code === "ALREADY_CONFIGURED" ||
        result.error.code === "INVALID_STATE" ||
        result.error.code === "NOT_FOUND"
      ) {
        void refetch();
      }

      return result;
    },
    [
      address,
      client,
      driveId,
      endpointResolution,
      foreignReply,
      refetch,
      sessionKey,
      applyWorkspace,
      finishInFlight,
    ],
  );

  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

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
    const LIVE_REFRESH_INTERVAL_MS = 300_000;
    lastAutoRefreshAtRef.current = 0;

    const maybeRefresh = (atLeast = AUTO_REFRESH_THROTTLE_MS) => {
      if (document.visibilityState !== "visible") return;
      if (!canAutoRefreshRef.current) return;
      if (pendingVisibleRefreshRef.current) {
        pendingVisibleRefreshRef.current = false;
        lastAutoRefreshAtRef.current = Date.now();
        if (requestsInFlightRef.current > 0) {
          pendingLiveRefreshRef.current = true;
          return;
        }
        void refetchRef.current();
        return;
      }
      if (requestsInFlightRef.current > 0) return;
      const now = Date.now();
      if (now - lastAutoRefreshAtRef.current < atLeast) return;
      lastAutoRefreshAtRef.current = now;
      void refreshRef.current();
    };

    const onSeen = () => maybeRefresh();
    document.addEventListener("visibilitychange", onSeen);
    window.addEventListener("focus", onSeen);
    const intervalId = setInterval(
      () =>
        maybeRefresh(
          liveRef.current ? LIVE_REFRESH_INTERVAL_MS : AUTO_REFRESH_THROTTLE_MS,
        ),
      AUTO_REFRESH_INTERVAL_MS,
    );

    return () => {
      document.removeEventListener("visibilitychange", onSeen);
      window.removeEventListener("focus", onSeen);
      clearInterval(intervalId);
    };
  }, [sessionKey]);

  const isCurrentSession = wsState.sessionKey === sessionKey;
  // A local Billing drive has no organization endpoint. A failed lookup,
  // malformed remote or rejected override must still surface its error.
  const local =
    !locating &&
    !locateState.failed &&
    !locatedUrl &&
    !billingLocalApiOverride &&
    !droppedChannelUrl &&
    !remotes.some((remote) => remote.meta.collectionId.driveId === driveId);
  const derivedError: BillingError | null = !address
    ? {
        code: "UNAUTHENTICATED",
        message: "Sign in with Renown to access Billing.",
      }
    : locating || local
      ? null
      : !client
        ? endpointResolution.ok
          ? {
              code: "UNAVAILABLE",
              message: "We couldn't load your invoices. Please try again.",
            }
          : endpointResolution.error
        : isCurrentSession
          ? wsState.error
          : null;

  const workspace =
    address && client && isCurrentSession ? wsState.workspace : null;
  const eligibleForLiveUpdates = Boolean(
    !locating &&
    address &&
    client &&
    workspace &&
    (workspace.me.roles.length > 0 || workspace.me.former === true),
  );

  useEffect(() => {
    if (!eligibleForLiveUpdates || !client) return;
    const triggerLiveRefresh = () => {
      if (!canAutoRefreshRef.current) return;
      if (session.current?.key !== sessionKey) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        pendingVisibleRefreshRef.current = true;
        return;
      }
      if (requestsInFlightRef.current > 0) {
        pendingLiveRefreshRef.current = true;
        return;
      }
      void refetchRef.current();
    };
    const stop = client.subscribeChanges(driveId, {
      onChange: triggerLiveRefresh,
      onComplete: triggerLiveRefresh,
      onLive: (live) => {
        liveRef.current = live;
      },
    });
    return () => {
      liveRef.current = false;
      stop();
    };
  }, [eligibleForLiveUpdates, client, driveId, sessionKey]);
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
    async readWorkspace() {
      const active = session.current;
      if (!client || active?.key !== sessionKey)
        throw new Error("Session ended");
      const result = await client.fetchWorkspace(driveId, active.signal);
      if (active.signal.aborted || !result.ok || foreignReply(result.data))
        throw new Error("Workspace unavailable");
      return result.data;
    },
    refresh,
    runCommand,
  };
}
