/**
 * Whether Connect is running a reactor on this device that Billing may use for
 * private drafts.
 *
 * The active client comes from documented `getFullReactorClient()`
 * (03-documents-and-drives/02-reactor-client-reference.md). To guarantee that
 * the client, its sync manager and its unfiltered relationship/collection check
 * all come from the same on-device module at the same moment, these helpers
 * read Connect's `reactorClientModule` only when `getFullReactorClient()` is
 * that exact module's client.
 *
 * Only Connect's in-process or worker mode qualifies. In router mode
 * (`?reactorClient=router` or host config), `getFullReactorClient()` is a
 * multi-reactor router whose new drives can land on a Switchboard even though a
 * local module and sync manager exist alongside it. Remote-only Connect has no
 * local module at all.
 */
import { DriveCollectionId, getPHStore } from "@powerhousedao/reactor-browser";
import type { useSync } from "@powerhousedao/reactor-browser";

export type ConnectSyncManager = NonNullable<ReturnType<typeof useSync>>;

/**
 * Authoritative local check for whether `documentId` has ANY incoming
 * relationship or active sync collection membership outside `allowedParent`,
 * independent of read-gate visibility. Returns only a boolean so hidden parent
 * identities or metadata are never disclosed.
 */
export type AuthoritativeParentCheck = (
  documentId: string,
  allowedParent: string | null,
) => Promise<boolean>;

interface IncomingEdgePage {
  results: readonly { sourceId: string }[];
  nextCursor?: string;
  options?: { limit?: number };
  next?: () => Promise<IncomingEdgePage>;
}

interface RawDocumentIndexer {
  getIncoming(
    documentId: string,
    types?: string[],
    paging?: { cursor?: string; limit?: number },
  ): Promise<IncomingEdgePage>;
}

interface RawOperationIndex {
  getCollectionsForDocuments(
    documentIds: string[],
  ): Promise<Record<string, readonly string[]>>;
}

interface WorkerInspector {
  queryReactorDb?: (sql: string, params?: unknown[]) => Promise<unknown[]>;
}

export interface LocalClientStore<TSync = ConnectSyncManager> {
  reactorClientModule?: {
    kind?: string;
    client?: unknown;
    inspector?: WorkerInspector;
    reactorModule?: {
      syncModule?: {
        syncManager?: TSync;
      };
      documentIndexer?: RawDocumentIndexer;
      operationIndex?: RawOperationIndex;
    };
  };
}

export type LocalReactor<TClient, TSync> =
  | { kind: "local"; client: TClient; sync: TSync }
  | { kind: "unavailable"; reason: string };

/** Connect has to run its own reactor, in the page or in a worker. */
export const NO_LOCAL_REACTOR_REASON =
  "This Connect does not keep drafts only on this device, so a private draft could be stored somewhere else. Private drafts are not available here.";

const MAX_RELATIONSHIP_PAGES = 10_000;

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

/** What Connect keeps of one drive's connection, whether it is up or down. */
export interface RemoteRecord {
  name: string;
  collectionId: { driveId: string };
  channelConfig: { parameters: Record<string, unknown> };
}

/** The parts of Connect's sync manager that only a connection that is down needs. */
interface RemoteKeeper {
  list: () => readonly { meta: { name: string } }[];
  records?: ReadonlyMap<string, RemoteRecord>;
  remoteStorage?: { remove: (name: string) => Promise<void> };
  cursorStorage?: { remove: (name: string) => Promise<void> };
  forgetRemote?: (name: string) => Promise<void>;
  resetChannel?: (name: string) => Promise<void>;
}

/**
 * The connections Connect has on record but dropped for as long as this page
 * is open, because their host didn't answer when the page started.
 *
 * Undocumented Connect internal (6.3.21): `list()` names only the connections
 * that are up, and nothing starts the others again but a reload, or
 * `resetChannel`, which needs the name. Without `records` (Connect's worker
 * mode) there are none to tell of.
 */
export function downRemotes(sync: ConnectSyncManager): RemoteRecord[] {
  const keeper = sync as unknown as RemoteKeeper;
  const up = new Set(keeper.list().map((remote) => remote.meta.name));
  return [...(keeper.records?.values() ?? [])].filter(
    (record) => !up.has(record.name),
  );
}

/** Starts a connection that is down; rejects while its host doesn't answer. */
export async function restartDownRemote(
  sync: ConnectSyncManager,
  name: string,
): Promise<void> {
  await (sync as unknown as RemoteKeeper).resetChannel?.(name);
}

/** Removes a connection that is down: Connect's own `remove` refuses those. */
export async function forgetDownRemote(
  sync: ConnectSyncManager,
  name: string,
): Promise<void> {
  const keeper = sync as unknown as RemoteKeeper;
  await keeper.remoteStorage?.remove(name);
  await keeper.cursorStorage?.remove(name);
  await keeper.forgetRemote?.(name);
}

/**
 * Authoritative unfiltered incoming-relationship and collection-membership
 * check bound to the exact verified local `reactorClientModule` for `client`.
 *
 * - In-process / browser mode: reads `documentIndexer.getIncoming` (the raw
 *   `document-indexer` read model, bypassing the read gate) and
 *   `operationIndex.getCollectionsForDocuments` (`document_collections`).
 * - Connect worker mode: runs existence-only parameterized SQL via
 *   `inspector.queryReactorDb` against `"reactor"."DocumentRelationship"`
 *   and `"reactor"."document_collections"`. The reactor keeps its tables
 *   in the `reactor` schema (REACTOR_SCHEMA) and the inspector runs SQL on
 *   the raw store, so the schema must be named.
 * - Returns `undefined` when neither authoritative surface is available so
 *   callers fail closed.
 */
export function getVerifiedAuthoritativeParentCheck(
  client: unknown,
  store: LocalClientStore | undefined = getPHStore(),
): AuthoritativeParentCheck | undefined {
  const module = store?.reactorClientModule;
  if (module?.client === undefined || client !== module.client) {
    return undefined;
  }
  const indexer = module.reactorModule?.documentIndexer;
  const operationIndex = module.reactorModule?.operationIndex;
  if (indexer && typeof indexer.getIncoming === "function") {
    return async (documentId, allowedParent) => {
      const seenCursors = new Set<string>();
      let page = await indexer.getIncoming(documentId, undefined, {
        limit: 100,
      });
      for (let count = 0; ; count += 1) {
        for (const edge of page.results) {
          if (edge.sourceId !== allowedParent) return true;
        }
        if (!page.nextCursor) break;
        if (
          seenCursors.has(page.nextCursor) ||
          count >= MAX_RELATIONSHIP_PAGES
        ) {
          throw new Error(
            "Billing could not check every link to this draft. Please try again.",
          );
        }
        seenCursors.add(page.nextCursor);
        page =
          typeof page.next === "function"
            ? await page.next()
            : await indexer.getIncoming(documentId, undefined, {
                cursor: page.nextCursor,
                limit: page.options?.limit ?? 100,
              });
      }
      if (
        operationIndex &&
        typeof operationIndex.getCollectionsForDocuments === "function"
      ) {
        const memberships = await operationIndex.getCollectionsForDocuments([
          documentId,
        ]);
        const allowedCollection =
          allowedParent !== null
            ? DriveCollectionId.forDrive(allowedParent).key
            : null;
        const collections = memberships[documentId] ?? [];
        if (collections.some((c) => c !== allowedCollection)) return true;
      }
      return false;
    };
  }
  const queryReactorDb = module.inspector?.queryReactorDb;
  if (typeof queryReactorDb === "function") {
    return async (documentId, allowedParent) => {
      const relRows =
        allowedParent === null
          ? await queryReactorDb(
              'SELECT 1 FROM "reactor"."DocumentRelationship" WHERE "targetId" = $1 LIMIT 1',
              [documentId],
            )
          : await queryReactorDb(
              'SELECT 1 FROM "reactor"."DocumentRelationship" WHERE "targetId" = $1 AND "sourceId" <> $2 LIMIT 1',
              [documentId, allowedParent],
            );
      if (relRows.length > 0) return true;
      const allowedCollection =
        allowedParent !== null
          ? DriveCollectionId.forDrive(allowedParent).key
          : null;
      const colRows =
        allowedCollection === null
          ? await queryReactorDb(
              'SELECT 1 FROM "reactor"."document_collections" WHERE "documentId" = $1 AND "leftOrdinal" IS NULL LIMIT 1',
              [documentId],
            )
          : await queryReactorDb(
              'SELECT 1 FROM "reactor"."document_collections" WHERE "documentId" = $1 AND "leftOrdinal" IS NULL AND "collectionId" <> $2 LIMIT 1',
              [documentId, allowedCollection],
            );
      return colRows.length > 0;
    };
  }
  return undefined;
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
