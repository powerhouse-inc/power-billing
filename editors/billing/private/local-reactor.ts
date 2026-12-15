/**
 * Whether Connect is running a reactor on this device that Billing may use for
 * private drafts.
 *
 * The active client comes from documented `getFullReactorClient()`
 * (03-documents-and-drives/02-reactor-client-reference.md). To guarantee that
 * both the client and its sync manager come from the same on-device module at
 * the same moment, `getVerifiedLocalSync` reads Connect's `reactorClientModule`
 * and returns its sync manager only when `getFullReactorClient()` is that exact
 * module's client.
 *
 * Only Connect's in-process or worker mode qualifies. In router mode
 * (`?reactorClient=router` or host config), `getFullReactorClient()` is a
 * multi-reactor router whose new drives can land on a Switchboard even though a
 * local module and sync manager exist alongside it. Remote-only Connect has no
 * local module at all.
 */
import { getPHStore } from "@powerhousedao/reactor-browser";
import type { useSync } from "@powerhousedao/reactor-browser";

export type ConnectSyncManager = NonNullable<ReturnType<typeof useSync>>;

export interface LocalClientStore<TSync = ConnectSyncManager> {
  reactorClientModule?: {
    client?: unknown;
    reactorModule?: {
      syncModule?: {
        syncManager?: TSync;
      };
    };
  };
}

export type LocalReactor<TClient, TSync> =
  | { kind: "local"; client: TClient; sync: TSync }
  | { kind: "unavailable"; reason: string };

export const NO_LOCAL_REACTOR_REASON =
  "This Connect does not keep drives only on this device, so a private draft could be stored on a server. Private drafts need Connect's local storage (in-process or worker mode).";

/**
 * Undocumented Connect internal: `@powerhousedao/reactor-browser` documents
 * `getFullReactorClient()` and `useSync()`, but exposes no documented API to
 * ask whether the active client is the on-device reactor rather than a
 * multi-reactor router or remote client, or to read that same module's sync
 * manager synchronously alongside the client. Reading both from the same
 * `reactorClientModule` prevents pairing a call-time client with a stale React
 * `useSync()` snapshot across a hot reload or module swap. Replace this one
 * function once Connect exports a documented local-reactor / verified-sync API.
 */
export function getVerifiedLocalSync<TSync = ConnectSyncManager>(
  client: unknown,
  store: LocalClientStore<TSync> | undefined = getPHStore() as
    | LocalClientStore<TSync>
    | undefined,
): TSync | undefined {
  const module = store?.reactorClientModule;
  if (module?.client === undefined || client !== module.client) {
    return undefined;
  }
  return module.reactorModule?.syncModule?.syncManager;
}

export function verifyLocalReactor<TClient, TSync>({
  client,
  getLocalSync,
}: {
  client: TClient | undefined;
  getLocalSync: (client: TClient) => TSync | undefined;
}): LocalReactor<TClient, TSync> {
  if (!client) {
    return { kind: "unavailable", reason: NO_LOCAL_REACTOR_REASON };
  }
  const sync = getLocalSync(client);
  if (!sync) {
    return { kind: "unavailable", reason: NO_LOCAL_REACTOR_REASON };
  }
  return { kind: "local", client, sync };
}
