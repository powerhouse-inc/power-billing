/**
 * Whether Connect is running a reactor on this device that Billing may use for
 * private drafts.
 *
 * Only Connect's in-process or worker mode qualifies. In those modes Connect
 * leaves `fullReactorClient` unset and the local module's client is the app's
 * client. In router mode (`?reactorClient=router` or host config),
 * `fullReactorClient` is a multi-reactor router: a sync manager still exists,
 * but a new drive can be routed to a Switchboard, so a "device-only" drive
 * might not be on the device. Remote-only Connect has no local module at all.
 */
export interface LocalReactorStore<TClient, TSync> {
  fullReactorClient?: unknown;
  reactorClientModule?: {
    client?: TClient;
    reactorModule?: { syncModule?: { syncManager?: TSync } };
  };
}

export type LocalReactor<TClient, TSync> =
  | { kind: "local"; client: TClient; sync: TSync }
  | { kind: "unavailable"; reason: string };

export const NO_LOCAL_REACTOR_REASON =
  "This Connect does not keep drives only on this device, so a private draft could be stored on a server. Private drafts need Connect's local storage (in-process or worker mode).";

export function localReactorOf<TClient, TSync>(
  store: LocalReactorStore<TClient, TSync> | undefined,
): LocalReactor<TClient, TSync> {
  const module = store?.reactorClientModule;
  const client = module?.client;
  const sync = module?.reactorModule?.syncModule?.syncManager;
  if (!client || !sync)
    return { kind: "unavailable", reason: NO_LOCAL_REACTOR_REASON };
  if (
    store?.fullReactorClient !== undefined &&
    store.fullReactorClient !== client
  ) {
    return { kind: "unavailable", reason: NO_LOCAL_REACTOR_REASON };
  }
  return { kind: "local", client, sync };
}
