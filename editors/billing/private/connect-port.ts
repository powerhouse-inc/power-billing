/**
 * Billing's port onto Connect's local reactor: the personal drive a
 * contributor connected, the sync remotes, and the device-only documents that
 * older versions of Billing kept there. Those of today are in
 * `kept-documents.ts` (ADR 0029); `private-port.ts` puts the two together.
 *
 * Uses documented `@powerhousedao/reactor-browser` and reactor client APIs
 * (`getFullReactorClient`, `DriveCollectionId`, `addDocument`, `read.find`,
 * relationship reads), gated by `verifyLocalReactor` so writes never route to a
 * remote or multi-reactor router and the client, sync manager and
 * authoritative relationship check always come from the same verified local
 * module at call time. When Connect has no verified local reactor,
 * `listRemotes` answers null and the workspace refuses to open.
 *
 * It never creates, deletes, detaches or adopts a drive (ADR 0021).
 */
import { isInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import {
  PROFILE_DOCUMENT_TYPE,
  ContributorProfile,
  ContributorProfileRefusedError,
} from "./contributor-profile-model.js";
import { creationState } from "document-model";
import type { Action, Operation, PHDocument } from "document-model";
import {
  addDocument,
  DriveCollectionId,
  getFullReactorClient,
  waitForDocumentReady,
} from "@powerhousedao/reactor-browser";
import { hiddenParentReason, syncingLooseDocumentReason } from "./isolation.js";
import {
  downRemotes,
  forgetDownRemote,
  getVerifiedAuthoritativeParentCheck,
  getVerifiedLocalSync,
  restartDownRemote,
  verifyLocalReactor,
} from "./local-reactor.js";
import type {
  AuthoritativeParentCheck,
  ConnectSyncManager,
  LocalReactor,
  RemoteRecord,
} from "./local-reactor.js";
import { attachmentHashesIn } from "./draft-files.js";
import type { RemoteRegistration } from "./personal-endpoint.js";
import type {
  ContributorProfileAction,
  ContributorProfileEntry,
} from "./contributor-profile-model.js";
import { INVOICE_DOCUMENT_TYPE } from "./invoice-document-type.js";
import { PrivateSpaceRefusal } from "./registry.js";
import type { PrivateStoragePort } from "./workspace.js";

export type ConnectClient = NonNullable<
  ReturnType<typeof getFullReactorClient>
>;
export type { ConnectSyncManager };

export interface ConnectPortDeps {
  getClient: () => ConnectClient | undefined;
  getLocalSync: (client: ConnectClient) => ConnectSyncManager | undefined;
  getAuthoritativeParentCheck?: (
    client: ConnectClient,
  ) => AuthoritativeParentCheck | undefined;
  addDriveDocument: (
    driveId: string,
    name: string,
    documentType: string,
    parentFolder?: string,
    document?: PHDocument,
  ) => Promise<{ id: string }>;
}

const DEFAULT_DEPS: ConnectPortDeps = {
  getClient: getFullReactorClient,
  getLocalSync: getVerifiedLocalSync,
  getAuthoritativeParentCheck: getVerifiedAuthoritativeParentCheck,
  addDriveDocument: addDocument,
};

const MAX_PAGES = 10_000;
const DRIVE_ARRIVES_MS = 30_000;

/** A document in the personal drive, or a device-only one of an older version. */
export interface ConnectPort extends Pick<
  PrivateStoragePort,
  | "listRemotes"
  | "driveExists"
  | "driveArrives"
  | "listParents"
  | "hasUnexpectedParent"
  | "hasSyncStatus"
  | "addRemote"
  | "removeRemote"
  | "isRemoteDown"
  | "restartRemote"
  | "listInvoices"
  | "listProfiles"
  | "readInvoiceFileHashes"
  | "readInvoiceOperations"
  | "deleteInvoice"
> {
  createInvoice(input: { driveId: string; name: string }): Promise<string>;
  createProfile(input: { driveId: string }): Promise<string>;
  executeInvoice(
    documentId: string,
    actions: readonly Action[],
    allowedParent: string,
  ): Promise<void>;
  executeProfile(
    documentId: string,
    actions: readonly ContributorProfileAction[],
    allowedParent: string,
  ): Promise<void>;
  /** The documents of `type` among `ids`, as they are now. */
  find(type: string, ids: readonly string[]): Promise<PHDocument[]>;
  /** The document with its whole history and the state it started from. */
  withHistory(document: PHDocument): Promise<PHDocument>;
}

/** Connect's verified on-device reactor, or why there is none Billing may use. */
export function resolveLocalReactor(
  deps: Pick<ConnectPortDeps, "getClient" | "getLocalSync"> = DEFAULT_DEPS,
): LocalReactor<ConnectClient, ConnectSyncManager> {
  return verifyLocalReactor({
    client: deps.getClient(),
    getLocalSync: deps.getLocalSync,
  });
}

function channelUrl(parameters: Record<string, unknown>): string | null {
  return typeof parameters.url === "string" ? parameters.url : null;
}

function isRemote(
  { collectionId, channelConfig }: Omit<RemoteRecord, "name">,
  remote: { driveId: string; graphqlEndpoint: string },
): boolean {
  return (
    collectionId.driveId === remote.driveId &&
    channelUrl(channelConfig.parameters) === remote.graphqlEndpoint
  );
}

export function createConnectStoragePort(
  deps: ConnectPortDeps = DEFAULT_DEPS,
): ConnectPort {
  const localReactor = () => resolveLocalReactor(deps);
  const getAuthoritativeCheck =
    deps.getAuthoritativeParentCheck ?? getVerifiedAuthoritativeParentCheck;

  function requireLocalReactor() {
    const local = localReactor();
    if (local.kind === "unavailable") throw new Error(local.reason);
    return local;
  }

  /**
   * Every page of a document's operations from the verified local client,
   * oldest first. Stops with `stuck` when a cursor repeats or there are more
   * than MAX_PAGES pages, so a broken reader cannot loop for ever.
   */
  async function readOperationPages(
    documentId: string,
    view: { branch: string; scopes: string[] } | undefined,
    stuck: string,
    onPage: (operations: Operation[]) => void,
  ): Promise<void> {
    const { client } = requireLocalReactor();
    const seenCursors = new Set<string>();
    let page = await client.read.getOperations(documentId, view);
    for (let count = 0; ; count += 1) {
      onPage(page.results);
      if (!page.nextCursor) return;
      if (seenCursors.has(page.nextCursor) || count >= MAX_PAGES) {
        throw new Error(stuck);
      }
      seenCursors.add(page.nextCursor);
      const pageOptions = (page as { options?: { limit?: number } }).options;
      const limit =
        typeof pageOptions?.limit === "number" ? pageOptions.limit : 100;
      page =
        typeof page.next === "function"
          ? await page.next()
          : await client.read.getOperations(documentId, view, undefined, {
              cursor: page.nextCursor,
              limit,
            });
    }
  }

  async function hasUnexpectedParent(
    documentId: string,
    allowedParent: string | null,
  ): Promise<boolean> {
    const { client } = requireLocalReactor();
    const check = getAuthoritativeCheck(client);
    if (!check) {
      throw new Error(
        "Billing could not check that this is still private, so it stopped.",
      );
    }
    return check(documentId, allowedParent);
  }

  function hasSyncStatus(documentId: string): boolean {
    const { sync } = requireLocalReactor();
    const getStatus = (
      sync as { getSyncStatus?: (id: string) => unknown } | undefined
    )?.getSyncStatus;
    return typeof getStatus === "function"
      ? getStatus.call(sync, documentId) !== undefined
      : false;
  }

  async function assertAuthoritativeBeforeWrite(
    documentId: string,
    what: string,
    allowedParent: string | null,
  ): Promise<void> {
    if (await hasUnexpectedParent(documentId, allowedParent)) {
      throw new PrivateSpaceRefusal(hiddenParentReason(what), "connect");
    }
    if (allowedParent === null && hasSyncStatus(documentId)) {
      throw new PrivateSpaceRefusal(
        syncingLooseDocumentReason(what),
        "connect",
      );
    }
  }

  async function listParents(documentId: string): Promise<string[]> {
    // Every drive (or other document) with a relationship to this one, of
    // any type: the reactor adds a document to the sync collection of any
    // drive that adds a relationship to it, whatever its type.
    const { client } = requireLocalReactor();
    const parents = new Set<string>();
    const seenCursors = new Set<string>();
    let page = await client.read.getIncomingRelationshipEdges(documentId);
    for (let count = 0; ; count += 1) {
      for (const edge of page.results) parents.add(edge.sourceId);
      if (!page.nextCursor) break;
      if (seenCursors.has(page.nextCursor) || count >= MAX_PAGES) {
        throw new Error(
          "Billing could not check every link to this draft. Please try again.",
        );
      }
      seenCursors.add(page.nextCursor);
      const pageOptions = (page as { options?: { limit?: number } }).options;
      const limit =
        typeof pageOptions?.limit === "number" ? pageOptions.limit : 100;
      page =
        typeof page.next === "function"
          ? await page.next()
          : await client.read.getIncomingRelationshipEdges(
              documentId,
              undefined,
              undefined,
              { cursor: page.nextCursor, limit },
            );
    }
    return [...parents];
  }

  async function executeDocument(
    documentId: string,
    actions: readonly Action[],
    Refused: new (message: string) => Error,
    what: string,
    allowedParent: string | null,
  ): Promise<void> {
    const { client } = requireLocalReactor();
    await assertAuthoritativeBeforeWrite(documentId, what, allowedParent);
    const handle = await client.write.execute(documentId, "main", [...actions]);
    const { job } = await handle.readable;
    const outcomes = job.result?.actions;
    if (!outcomes || outcomes.length !== actions.length) {
      throw new Error(
        "We couldn't confirm that every change was saved. Please try again.",
      );
    }
    for (const outcome of outcomes) {
      if (outcome.kind === "reducer-error") {
        throw new Refused(outcome.message);
      }
      if (outcome.kind === "denied") throw new Error(outcome.reason);
    }
  }

  /** Every document of `type` that `search` names, page by page. */
  async function findAll(search: {
    type: string;
    parentId?: string;
    ids?: string[];
  }): Promise<PHDocument[]> {
    const { client } = requireLocalReactor();
    const documents: PHDocument[] = [];
    const seenCursors = new Set<string>();
    let page = await client.read.find(search);
    for (let count = 0; ; count += 1) {
      documents.push(...page.results);
      if (!page.nextCursor) break;
      if (seenCursors.has(page.nextCursor) || count >= MAX_PAGES) {
        throw new Error(
          "We couldn't read all your drafts on this device. Please try again.",
        );
      }
      seenCursors.add(page.nextCursor);
      const pageOptions = (page as { options?: { limit?: number } }).options;
      const limit =
        typeof pageOptions?.limit === "number" ? pageOptions.limit : 100;
      page =
        typeof page.next === "function"
          ? await page.next()
          : await client.read.find(search, undefined, {
              cursor: page.nextCursor,
              limit,
            });
    }
    return documents;
  }

  function profileEntries(
    documents: readonly PHDocument[],
    driveId: string,
  ): ContributorProfileEntry[] {
    return documents.flatMap((document) =>
      ContributorProfile.utils.isDocumentOfType(document)
        ? [
            {
              driveId,
              documentId: document.header.id,
              state: document.state.global,
            },
          ]
        : [],
    );
  }

  return {
    listRemotes(): RemoteRegistration[] | null {
      const local = localReactor();
      if (local.kind === "unavailable") return null;
      // One that is down is still this drive's connection, and starts again.
      return [
        ...local.sync.list().map((remote) => remote.meta),
        ...downRemotes(local.sync),
      ].map((remote) => ({
        driveId: remote.collectionId.driveId,
        url: channelUrl(remote.channelConfig.parameters),
      }));
    },

    isRemoteDown(remote) {
      const local = localReactor();
      return (
        local.kind === "local" &&
        downRemotes(local.sync).some((down) => isRemote(down, remote))
      );
    },

    async restartRemote(remote) {
      const { sync } = requireLocalReactor();
      for (const down of downRemotes(sync)) {
        if (isRemote(down, remote)) await restartDownRemote(sync, down.name);
      }
    },

    async driveExists(driveId) {
      const local = localReactor();
      if (local.kind === "unavailable") return false;
      try {
        return await local.client.read.isServed(driveId);
      } catch {
        return false;
      }
    },

    async driveArrives(driveId) {
      const { client } = requireLocalReactor();
      try {
        await waitForDocumentReady(client.read, driveId, {
          timeoutMs: DRIVE_ARRIVES_MS,
        });
        return true;
      } catch {
        return false;
      }
    },

    listParents,
    hasUnexpectedParent,
    hasSyncStatus,

    async addRemote({ driveId, graphqlEndpoint }) {
      const { sync } = requireLocalReactor();
      await sync.add(crypto.randomUUID(), DriveCollectionId.forDrive(driveId), {
        type: "gql",
        parameters: { url: graphqlEndpoint },
      });
    },

    async removeRemote({ driveId, graphqlEndpoint }) {
      const { sync } = requireLocalReactor();
      const remote = { driveId, graphqlEndpoint };
      const up = sync.list().filter(({ meta }) => isRemote(meta, remote));
      const down = downRemotes(sync).filter((meta) => isRemote(meta, remote));
      for (const { meta } of up) await sync.remove(meta.name);
      for (const { name } of down) await forgetDownRemote(sync, name);
    },

    async listInvoices(driveId) {
      const documents = await findAll({
        type: INVOICE_DOCUMENT_TYPE,
        parentId: driveId,
      });
      return documents.filter(isInvoiceDocument);
    },

    find: async (type, ids) =>
      ids.length === 0 ? [] : findAll({ type, ids: [...ids] }),

    async withHistory(document) {
      const operations: Record<string, Operation[]> = {};
      for (const scope of Object.keys(document.state)) operations[scope] = [];
      await readOperationPages(
        document.header.id,
        undefined,
        "We couldn't read the whole history of this draft. Please try again.",
        (page) => {
          for (const operation of page) {
            (operations[operation.action.scope] ??= []).push(operation);
          }
        },
      );
      return {
        ...document,
        initialState:
          creationState(operations.document ?? []) ?? document.initialState,
        operations,
        clipboard: [],
      };
    },

    async listProfiles(driveId) {
      return profileEntries(
        await findAll({ type: PROFILE_DOCUMENT_TYPE, parentId: driveId }),
        driveId,
      );
    },

    async createProfile({ driveId }) {
      requireLocalReactor();
      const created = await deps.addDriveDocument(
        driveId,
        "My profile",
        PROFILE_DOCUMENT_TYPE,
      );
      return created.id;
    },

    executeProfile: (documentId, actions, allowedParent) =>
      executeDocument(
        documentId,
        actions,
        ContributorProfileRefusedError,
        "Your private profile",
        allowedParent,
      ),

    async createInvoice({ driveId, name }) {
      // Always creates an empty draft first; sensitive profile prefill is
      // applied afterwards through the guarded `executeInvoice` path (ADR 0021).
      const { client } = requireLocalReactor();
      const document: PHDocument = await client.read.newDocument(
        INVOICE_DOCUMENT_TYPE,
        { name },
      );
      const created = await deps.addDriveDocument(
        driveId,
        name,
        INVOICE_DOCUMENT_TYPE,
        undefined,
        document,
      );
      return created.id;
    },

    async readInvoiceFileHashes(documentId) {
      const { client } = requireLocalReactor();
      if (!(await client.read.isServed(documentId))) return [];
      const document = await client.read.get(documentId);
      // `get` may leave out the history; a removed file is only there.
      const hashes = new Set(attachmentHashesIn(document.state));
      await readOperationPages(
        documentId,
        undefined,
        "Could not read the whole history of this draft. Nothing was deleted.",
        (operations) => {
          for (const hash of attachmentHashesIn(operations)) hashes.add(hash);
        },
      );
      return [...hashes];
    },

    async readInvoiceOperations(documentId, scope) {
      const { client } = requireLocalReactor();
      if (!(await client.read.isServed(documentId))) {
        throw new Error("This draft is no longer on this device.");
      }
      const operations: Operation[] = [];
      await readOperationPages(
        documentId,
        { branch: "main", scopes: [scope] },
        "Could not read the whole history of this draft.",
        (page) => {
          operations.push(...page);
        },
      );
      return operations;
    },

    async deleteInvoice(documentId, driveId) {
      const { client } = requireLocalReactor();
      // Already gone: a repeated delete has nothing left to write.
      if (!(await client.read.isServed(documentId))) return;
      await assertAuthoritativeBeforeWrite(
        documentId,
        "Your private draft",
        driveId,
      );
      // A loose draft has no parent; a personal one leaves its drive's node
      // list too (Manage drive nodes: removeNode deletes a file's document).
      const handle =
        driveId === null
          ? await client.write.deleteDocument(documentId)
          : await client.write.drives.removeNode(driveId, documentId);
      await handle.readable;
    },

    executeInvoice: (documentId, actions, allowedParent) =>
      executeDocument(
        documentId,
        actions,
        Error,
        "Your private draft",
        allowedParent,
      ),
  };
}
