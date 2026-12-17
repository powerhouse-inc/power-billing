/**
 * The private workspace's port onto Connect's local reactor.
 *
 * Uses documented `@powerhousedao/reactor-browser` and reactor client APIs
 * (`getFullReactorClient`, `DriveCollectionId`, `addDocument`, `write.create`,
 * `read.find`, relationship reads), gated by `verifyLocalReactor` so writes
 * never route to a remote or multi-reactor router and the client, sync manager
 * and authoritative relationship check always come from the same verified local
 * module at call time. When Connect has no verified local reactor,
 * `listRemotes` answers null and the workspace refuses to open.
 *
 * It never creates, deletes, detaches or adopts a drive (ADR 0021).
 * Device-only private documents are created with `write.create(document)` and
 * no parent: loose documents in no drive and no sync collection. Only a
 * personal drive receives documents through `addDocument`.
 */
import { isInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import {
  BillingPrivateIndex,
  PRIVATE_INDEX_DOCUMENT_TYPE,
  PrivateIndexRefusedError,
} from "./private-index-model.js";
import {
  PROFILE_DOCUMENT_TYPE,
  ContributorProfile,
  ContributorProfileRefusedError,
} from "./contributor-profile-model.js";
import type { Action, Operation, PHDocument } from "document-model";
import {
  addDocument,
  DriveCollectionId,
  getFullReactorClient,
} from "@powerhousedao/reactor-browser";
import {
  hiddenParentReason,
  isolationProblem,
  syncingLooseDocumentReason,
} from "./isolation.js";
import {
  getVerifiedAuthoritativeParentCheck,
  getVerifiedLocalSync,
  verifyLocalReactor,
} from "./local-reactor.js";
import type {
  AuthoritativeParentCheck,
  ConnectSyncManager,
  LocalReactor,
} from "./local-reactor.js";
import { attachmentHashesIn } from "./draft-files.js";
import type { RemoteRegistration } from "./personal-endpoint.js";
import type { ContributorProfileEntry } from "./contributor-profile-model.js";
import { PrivateSpaceRefusal } from "./registry.js";
import type { PrivateStoragePort } from "./workspace.js";

export const INVOICE_DOCUMENT_TYPE = "powerhouse/invoice";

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

export function createConnectStoragePort(
  deps: ConnectPortDeps = DEFAULT_DEPS,
): PrivateStoragePort {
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
        "Billing could not verify unfiltered parent relationships on this local reactor.",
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
          "Could not read the complete incoming relationship list for this document.",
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
        "The reactor did not confirm every private change. Try again.",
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
          "Could not read the complete document list from the local reactor.",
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

  /**
   * Stores a new document with no parent: in no drive and no sync collection.
   * Checks id availability and authoritative isolation (without needing a
   * document-view entry yet) before `beforeStore` and again right before
   * `write.create`.
   */
  async function createLoose(
    document: PHDocument,
    what: string,
    beforeStore?: (id: string) => Promise<void>,
  ): Promise<string> {
    const { client } = requireLocalReactor();
    const id = document.header.id;
    const isTaken = (
      client.write as {
        isDocumentIdTaken?: (docId: string) => Promise<boolean>;
      }
    ).isDocumentIdTaken;
    if (
      typeof isTaken === "function" &&
      (await isTaken.call(client.write, id))
    ) {
      throw new Error(
        "That private document id is already in use on this device.",
      );
    }
    // Check raw relationship/collection state before the document exists in document-view.
    await assertAuthoritativeBeforeWrite(id, what, null);
    await beforeStore?.(id);
    await assertAuthoritativeBeforeWrite(id, what, null);
    const handle = await client.write.create(document);
    await handle.readable;
    const afterProblem = await isolationProblem(
      { listParents, hasUnexpectedParent, hasSyncStatus },
      { documentId: id, what, allowedParent: null },
    );
    if (afterProblem) {
      throw new PrivateSpaceRefusal(afterProblem.reason, afterProblem.recovery);
    }
    return handle.documentId;
  }

  function profileEntries(
    documents: readonly PHDocument[],
    driveId: string | null,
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
      return local.sync.list().map((remote) => ({
        driveId: remote.meta.collectionId.driveId,
        url: channelUrl(remote.meta.channelConfig.parameters),
      }));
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
      const names = sync
        .list()
        .filter(
          (remote) =>
            remote.meta.collectionId.driveId === driveId &&
            channelUrl(remote.meta.channelConfig.parameters) ===
              graphqlEndpoint,
        )
        .map((remote) => remote.meta.name);
      for (const name of names) await sync.remove(name);
    },

    async listInvoices(driveId) {
      const documents = await findAll({
        type: INVOICE_DOCUMENT_TYPE,
        parentId: driveId,
      });
      return documents.filter(isInvoiceDocument);
    },

    async readInvoices(ids) {
      if (ids.length === 0) return [];
      const documents = await findAll({
        type: INVOICE_DOCUMENT_TYPE,
        ids: [...ids],
      });
      return documents.filter(isInvoiceDocument);
    },

    async readPrivateIndex(documentId) {
      const document = (
        await findAll({ type: PRIVATE_INDEX_DOCUMENT_TYPE, ids: [documentId] })
      ).at(0);
      return document && BillingPrivateIndex.utils.isDocumentOfType(document)
        ? { documentId, state: document.state.global }
        : null;
    },

    async listProfiles(driveId) {
      return profileEntries(
        await findAll({ type: PROFILE_DOCUMENT_TYPE, parentId: driveId }),
        driveId,
      );
    },

    async readProfiles(ids) {
      if (ids.length === 0) return [];
      return profileEntries(
        await findAll({ type: PROFILE_DOCUMENT_TYPE, ids: [...ids] }),
        null,
      );
    },

    async createPrivateIndex() {
      // Same verified on-device client as createInvoice: never a router.
      const { client } = requireLocalReactor();
      const document = await client.read.newDocument(
        PRIVATE_INDEX_DOCUMENT_TYPE,
        { name: "Billing private index" },
      );
      return createLoose(document, "This device's private-draft settings");
    },

    executePrivateIndex: (documentId, actions) =>
      executeDocument(
        documentId,
        actions,
        PrivateIndexRefusedError,
        "This device's private-draft settings",
        null,
      ),

    async createProfile({ driveId, beforeStore }) {
      const { client } = requireLocalReactor();
      if (driveId === null) {
        const document = await client.read.newDocument(PROFILE_DOCUMENT_TYPE, {
          name: "My profile",
        });
        return createLoose(document, "Your private profile", beforeStore);
      }
      const created = await deps.addDriveDocument(
        driveId,
        "My profile",
        PROFILE_DOCUMENT_TYPE,
      );
      return created.id;
    },

    executeProfile: (documentId, actions, allowedParent = null) =>
      executeDocument(
        documentId,
        actions,
        ContributorProfileRefusedError,
        "Your private profile",
        allowedParent,
      ),

    async createInvoice({ driveId, name, beforeStore }) {
      // Always creates an empty draft first; sensitive profile prefill is
      // applied afterwards through the guarded `executeInvoice` path (ADR 0021).
      const { client } = requireLocalReactor();
      const document: PHDocument = await client.read.newDocument(
        INVOICE_DOCUMENT_TYPE,
        { name },
      );
      if (driveId === null) {
        return createLoose(document, "Your new private draft", beforeStore);
      }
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

    executeInvoice: (documentId, actions, allowedParent = null) =>
      executeDocument(
        documentId,
        actions,
        Error,
        "Your private draft",
        allowedParent,
      ),
  };
}
