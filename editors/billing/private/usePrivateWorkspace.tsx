import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import {
  ambientRenownTokenProvider,
  useReactorClient,
  useSync,
  useUser,
  waitForDocumentReady,
} from "@powerhousedao/reactor-browser";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  createConnectStoragePort,
  INVOICE_DOCUMENT_TYPE,
  resolveLocalReactor,
} from "./connect-port.js";
import { publishDraftIndex } from "./draft-index.js";
import {
  discoverPersonalDrive,
  organizationOriginsOf,
} from "./personal-endpoint.js";
import type { ParsedDriveUrl } from "./personal-endpoint.js";
import { PrivateWorkspaceSettings } from "./PrivateWorkspaceSettings.js";
import type { SettingsModel } from "./PrivateWorkspaceSettings.js";
import { createWorkspaceRegistry } from "./registry.js";
import type { WorkspaceRegistry } from "./registry.js";
import {
  connectPersonalDrive,
  disconnectPersonalDrive,
  loadPrivateWorkspace,
  setDraftDestination,
} from "./workspace.js";
import type {
  DraftLocation,
  PrivateStoragePort,
  PrivateWorkspaceView,
} from "./workspace.js";

export interface PrivateWorkspace {
  /** This account's private invoices on this device: device-only and synced personal drafts. */
  drafts: InvoiceDocument[];
  /** Where each draft lives, by document id. */
  locations: Readonly<Record<string, DraftLocation>>;
  loading: boolean;
  /** Why the private workspace is closed, or null. When set, `drafts` is empty and `create` rejects. */
  error: string | null;
  /** Creates a new private draft where the contributor chose; resolves with its id. */
  create: () => Promise<string>;
  /** Where new drafts are saved, e.g. "This device" or "Personal Switchboard · alice.example". */
  sourceLabel: string;
  /** The Settings > Private workspace panel (no heading: the shell owns it). */
  settings: ReactNode;
}

let registrySingleton: WorkspaceRegistry | null = null;

function deviceRegistry(): WorkspaceRegistry | null {
  if (typeof window === "undefined") return null;
  registrySingleton ??= createWorkspaceRegistry(window.localStorage);
  return registrySingleton;
}

const LOADING_LABEL = "Private drafts";
const INITIAL_SYNC_TIMEOUT_MS = 30_000;

function messageOf(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Something went wrong with the private workspace.";
}

/**
 * The signed-in contributor's private workspace for the organization drive
 * `driveId`. Drafts never go to `driveId`; they live in a device-only drive or
 * in a personal Switchboard drive the contributor deliberately connected.
 */
export function usePrivateWorkspace({
  address,
  driveId,
}: {
  address: string;
  driveId: string;
}): PrivateWorkspace {
  const user = useUser();
  const reactorReady = useReactorClient() !== undefined;
  // Subscribe to sync availability so effects re-run when Connect boots or swaps
  // its reactor module; `connect-port` reads client and sync atomically at call time.
  const sync = useSync();
  const port = useMemo(() => createConnectStoragePort(), []);
  const [revision, refresh] = useReducer((n: number) => n + 1, 0);
  const userAddress = user?.address;
  const userChainId = user?.chainId;
  const identityKey = `${address}|${userAddress ?? ""}|${userChainId ?? ""}|${driveId}`;
  const latestIdentity = useRef(identityKey);
  useLayoutEffect(() => {
    latestIdentity.current = identityKey;
  }, [identityKey]);

  const [loaded, setLoaded] = useState<{
    key: string;
    view: PrivateWorkspaceView;
  } | null>(null);

  useEffect(() => {
    const registry = deviceRegistry();
    if (!registry || !reactorReady) return;
    let cancelled = false;
    const renownUser =
      userAddress && userChainId !== undefined
        ? { address: userAddress, chainId: userChainId }
        : undefined;
    void loadPrivateWorkspace({
      shellAddress: address,
      user: renownUser,
      organizationDriveId: driveId,
      registry,
      port,
    })
      .catch((error: unknown): PrivateWorkspaceView => ({
        kind: "refused",
        reason: messageOf(error),
        account: null,
      }))
      .then((view) => {
        if (!cancelled) setLoaded({ key: identityKey, view });
      });
    return () => {
      cancelled = true;
    };
  }, [
    address,
    driveId,
    userAddress,
    userChainId,
    identityKey,
    reactorReady,
    sync,
    port,
    revision,
  ]);

  // Refresh when any invoice changes in the local reactor (edits, sync arrivals).
  useEffect(() => {
    if (!reactorReady) return;
    const local = resolveLocalReactor();
    if (local.kind === "unavailable") return;
    return local.client.read.subscribe({ type: INVOICE_DOCUMENT_TYPE }, () =>
      refresh(),
    );
  }, [reactorReady, sync]);

  // Derived during render: a view loaded for another identity is never shown.
  const view = loaded?.key === identityKey ? loaded.view : null;

  useEffect(() => {
    publishDraftIndex(
      view?.kind === "ready"
        ? new Map(
            view.drafts.map((draft) => [
              draft.document.header.id,
              draft.location,
            ]),
          )
        : null,
    );
  }, [view]);

  const create = useCallback(async () => {
    if (!view) throw new Error("Your private workspace is still loading.");
    if (view.kind === "refused") throw new Error(view.reason);
    if (latestIdentity.current !== identityKey) {
      throw new Error("The signed-in account changed. Try again.");
    }
    const id = await view.create();
    refresh();
    return id;
  }, [view, identityKey]);

  const model = useSettingsModel({
    view,
    organizationDriveId: driveId,
    identityKey,
    latestIdentity,
    port,
    refresh,
  });

  return useMemo(() => {
    const ready = view?.kind === "ready" ? view : null;
    const locations: Record<string, DraftLocation> = {};
    for (const draft of ready?.drafts ?? [])
      locations[draft.document.header.id] = draft.location;
    return {
      drafts: ready ? ready.drafts.map((draft) => draft.document) : [],
      locations,
      loading: view === null,
      error: view?.kind === "refused" ? view.reason : null,
      create,
      sourceLabel: ready ? destinationLabel(ready) : LOADING_LABEL,
      settings: <PrivateWorkspaceSettings model={model} />,
    };
  }, [view, create, model]);
}

function destinationLabel(
  view: Extract<PrivateWorkspaceView, { kind: "ready" }>,
): string {
  const { record } = view;
  if (record.destination === "personal") {
    return `Personal Switchboard · ${new URL(record.personal.origin).host}`;
  }
  return "This device";
}

function useSettingsModel({
  view,
  organizationDriveId,
  identityKey,
  latestIdentity,
  port,
  refresh,
}: {
  view: PrivateWorkspaceView | null;
  organizationDriveId: string;
  identityKey: string;
  latestIdentity: { readonly current: string };
  port: PrivateStoragePort;
  refresh: () => void;
}): SettingsModel {
  return useMemo((): SettingsModel => {
    const registry = deviceRegistry();
    const account =
      view?.kind === "ready" ? view.account : (view?.account ?? null);
    const assertCurrent = ({ needsOpen }: { needsOpen: boolean }) => {
      if (latestIdentity.current !== identityKey) {
        throw new Error("The signed-in account changed. Reopen Settings.");
      }
      if (!registry || !account || (needsOpen && view?.kind !== "ready")) {
        throw new Error("Your private workspace is not open.");
      }
      return { account, registry };
    };
    return {
      view,
      connect: async ({ drive, trustedOrigin, expectedDriveId }) => {
        const { account: key, registry: reg } = assertCurrent({
          needsOpen: true,
        });
        // Hosts that serve the organisation drive are never a private
        // destination. Without the sync list we cannot tell, so stop here
        // rather than send a token anywhere.
        const remotes = port.listRemotes();
        if (remotes === null) {
          throw new Error(
            "This device cannot list its sync channels, so a personal drive cannot be checked safely.",
          );
        }
        const verified = await discoverPersonalDrive({
          drive,
          trustedOrigin,
          expectedDriveId: expectedDriveId || undefined,
          organizationDriveId,
          organizationOrigins: organizationOriginsOf({
            remotes,
            organizationDriveId,
          }),
          fetchFn: window.fetch.bind(window),
          tokenProvider: ambientRenownTokenProvider,
        });
        if (!verified.ok) throw new Error(verified.error);
        assertCurrent({ needsOpen: true });
        await connectPersonalDrive({
          account: key,
          registry: reg,
          port,
          organizationDriveId,
          verified: verified.value,
          now: new Date(),
        });
        refresh();
        const local = resolveLocalReactor();
        if (local.kind === "local") {
          try {
            await waitForDocumentReady(
              local.client.read,
              verified.value.driveId,
              {
                timeoutMs: INITIAL_SYNC_TIMEOUT_MS,
              },
            );
          } catch {
            refresh();
            return { kind: "pending" as const };
          }
        }
        refresh();
        return { kind: "synced" as const };
      },
      disconnect: async () => {
        const current = assertCurrent({ needsOpen: false });
        await disconnectPersonalDrive({
          account: current.account,
          registry: current.registry,
          port,
        });
        refresh();
      },
      choose: (destination) => {
        const current = assertCurrent({ needsOpen: true });
        setDraftDestination({
          account: current.account,
          registry: current.registry,
          destination,
        });
        refresh();
      },
      reset: () => {
        const current = assertCurrent({ needsOpen: false });
        current.registry.clear(current.account);
        refresh();
      },
    };
  }, [view, organizationDriveId, identityKey, latestIdentity, port, refresh]);
}

export type { ParsedDriveUrl };
