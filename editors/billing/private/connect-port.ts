/**
 * The private workspace's port onto Connect's local reactor.
 *
 * Uses documented `@powerhousedao/reactor-browser` and reactor client APIs
 * (`getFullReactorClient`, `DriveCollectionId`, `addDocument`, `write.create`,
 * `read.find`, relationship reads, `write.deleteDocument`), gated by
 * `verifyLocalReactor` so writes never route to a remote or multi-reactor
 * router and the client and sync manager always come from the same verified
 * local module at call time. When Connect has no verified local reactor,
 * `listRemotes` answers null and the workspace refuses to open.
 *
 * It never creates a drive (ADR 0021). Device-only private documents are
 * created with `write.create(document)` and no parent: loose documents in no
 * drive and no sync collection. Only a personal drive receives documents
 * through `addDocument`.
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
import type { Action, PHDocument } from "document-model";
import {
  addDocument,
  DriveCollectionId,
  getFullReactorClient,
} from "@powerhousedao/reactor-browser";
import { getVerifiedLocalSync, verifyLocalReactor } from "./local-reactor.js";
import type { ConnectSyncManager, LocalReactor } from "./local-reactor.js";
import type { RemoteRegistration } from "./personal-endpoint.js";
import type { ContributorProfileEntry } from "./contributor-profile-model.js";
import type { DriveNode, PrivateStoragePort } from "./workspace.js";

export const INVOICE_DOCUMENT_TYPE = "powerhouse/invoice";

export type ConnectClient = NonNullable<
  ReturnType<typeof getFullReactorClient>
>;
export type { ConnectSyncManager };

export interface ConnectPortDeps {
  getClient: () => ConnectClient | undefined;
  getLocalSync: (client: ConnectClient) => ConnectSyncManager | undefined;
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
  addDriveDocument: addDocument,
};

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

  function requireLocalReactor() {
    const local = localReactor();
    if (local.kind === "unavailable") throw new Error(local.reason);
    return local;
  }

  async function executeDocument(
    documentId: string,
    actions: readonly Action[],
    Refused: new (message: string) => Error,
  ): Promise<void> {
    const { client } = requireLocalReactor();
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
    let page = await client.read.find(search);
    for (;;) {
      documents.push(...page.results);
      if (!page.next || !page.nextCursor) break;
      page = await page.next();
    }
    return documents;
  }

  /**
   * Stores a new document with no parent: in no drive and no sync collection.
   * `beforeStore` runs with its id first (the private index records it), so
   * the document never exists on this device unnamed by the index.
   */
  async function createLoose(
    document: PHDocument,
    beforeStore?: (id: string) => Promise<void>,
  ): Promise<string> {
    const { client } = requireLocalReactor();
    await beforeStore?.(document.header.id);
    const handle = await client.write.create(document);
    await handle.readable;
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

    async listParents(documentId) {
      // Every drive (or other document) with a relationship to this one, of
      // any type: the reactor adds a document to the sync collection of any
      // drive that adds a relationship to it, whatever its type.
      const { client } = requireLocalReactor();
      const parents = new Set<string>();
      let page = await client.read.getIncomingRelationshipEdges(documentId);
      for (;;) {
        for (const edge of page.results) parents.add(edge.sourceId);
        if (!page.next || !page.nextCursor) break;
        page = await page.next();
      }
      return [...parents];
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
      return createLoose(document);
    },

    executePrivateIndex: (documentId, actions) =>
      executeDocument(documentId, actions, PrivateIndexRefusedError),

    async createProfile({ driveId, beforeStore }) {
      const { client } = requireLocalReactor();
      if (driveId === null) {
        const document = await client.read.newDocument(PROFILE_DOCUMENT_TYPE, {
          name: "My profile",
        });
        return createLoose(document, beforeStore);
      }
      const created = await deps.addDriveDocument(
        driveId,
        "My profile",
        PROFILE_DOCUMENT_TYPE,
      );
      return created.id;
    },

    executeProfile: (documentId, actions) =>
      executeDocument(documentId, actions, ContributorProfileRefusedError),

    async createInvoice({ driveId, name, issuer, currency, beforeStore }) {
      // addDocument reads getFullReactorClient() synchronously;
      // requireLocalReactor() already verified it is the on-device client.
      const { client } = requireLocalReactor();
      const document: PHDocument = await client.read.newDocument(
        INVOICE_DOCUMENT_TYPE,
        {
          name,
          // The reactor client types `initialState` as auth/document only,
          // but hands it to the model's createDocument, which fills the
          // model's global scope from a partial state.
          ...(issuer || currency
            ? {
                initialState: {
                  global: {
                    ...(issuer ? { issuer } : {}),
                    ...(currency ? { currency } : {}),
                  },
                } as never,
              }
            : {}),
        },
      );
      if (driveId === null) return createLoose(document, beforeStore);
      const created = await deps.addDriveDocument(
        driveId,
        name,
        INVOICE_DOCUMENT_TYPE,
        undefined,
        document,
      );
      return created.id;
    },

    async listDriveNodes(driveId): Promise<DriveNode[]> {
      const { client } = requireLocalReactor();
      const nodes: DriveNode[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = await client.read.drives.listNodes(
          driveId,
          undefined,
          cursor ? { cursor, limit: 100 } : undefined,
        );
        for (const node of page.results) {
          nodes.push({
            id: node.id,
            kind: node.kind,
            documentType:
              "documentType" in node && typeof node.documentType === "string"
                ? node.documentType
                : null,
          });
        }
        if (!page.nextCursor || page.results.length === 0) break;
        cursor = page.nextCursor;
      }
      return nodes;
    },

    async listChildren(driveId) {
      const { client } = requireLocalReactor();
      const children = new Set<string>();
      let page = await client.read.getOutgoingRelationshipEdges(
        driveId,
        "child",
      );
      for (;;) {
        for (const edge of page.results) children.add(edge.targetId);
        if (!page.next || !page.nextCursor) break;
        page = await page.next();
      }
      return [...children];
    },

    async detachChild(driveId, documentId) {
      // The drive's "child" link only: the document stays, and leaves the
      // drive's sync collection (a deleted drive keeps both otherwise).
      const { client } = requireLocalReactor();
      const handle = await client.write.removeRelationship(
        driveId,
        documentId,
        "child",
      );
      await handle.readable;
    },

    async deleteDrive(driveId) {
      // No propagation argument: the reactor's default, PropagationMode.None,
      // so its documents stay ("Children stay"). Never Cascade, never
      // removeNode (that deletes the document). Not Connect's `deleteDrive`
      // either: it cascades.
      const { client } = requireLocalReactor();
      const handle = await client.write.deleteDocument(driveId);
      await handle.readable;
    },
  };
}
