/**
 * The private workspace's port onto Connect's local reactor.
 *
 * Uses documented `@powerhousedao/reactor-browser` APIs (`getFullReactorClient`,
 * `DriveCollectionId`, `addDocument`, `write.drives.create`), gated by
 * `verifyLocalReactor` so writes never route to a remote or multi-reactor
 * router and the client and sync manager always come from the same verified
 * local module at call time. When Connect has no verified local reactor,
 * `listRemotes` answers null and the workspace refuses to open.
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
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { Action, PHDocument } from "document-model";
import {
  addDocument,
  DriveCollectionId,
  getFullReactorClient,
} from "@powerhousedao/reactor-browser";
import { BILLING_DRIVE_ICON } from "../lib/billing-icon.js";
import { getVerifiedLocalSync, verifyLocalReactor } from "./local-reactor.js";
import type { ConnectSyncManager, LocalReactor } from "./local-reactor.js";
import type { RemoteRegistration } from "./personal-endpoint.js";
import type { PrivateIndexEntry } from "./private-index-model.js";
import type { ContributorProfileEntry } from "./contributor-profile-model.js";
import type { PrivateStoragePort } from "./workspace.js";

export const INVOICE_DOCUMENT_TYPE = "powerhouse/invoice";
/** The drive app private drives open in, so Connect never shows them in an unguarded editor. */
const BILLING_APP_ID = "billing";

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

    async createLocalDrive(name) {
      // Written through the verified on-device client, not a router or remote
      // client, so the drive stays on this device.
      const { client } = requireLocalReactor();
      const handle = await client.write.drives.create({
        global: { name, icon: BILLING_DRIVE_ICON },
        preferredEditor: BILLING_APP_ID,
      });
      await handle.readable;
      return handle.documentId;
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
      const { client } = requireLocalReactor();
      const invoices: InvoiceDocument[] = [];
      let page = await client.read.find({
        type: INVOICE_DOCUMENT_TYPE,
        parentId: driveId,
      });
      for (;;) {
        for (const document of page.results) {
          if (isInvoiceDocument(document)) invoices.push(document);
        }
        if (!page.next || !page.nextCursor) break;
        page = await page.next();
      }
      return invoices;
    },

    async listPrivateIndexes(driveId) {
      const { client } = requireLocalReactor();
      const entries: PrivateIndexEntry[] = [];
      let page = await client.read.find({
        type: PRIVATE_INDEX_DOCUMENT_TYPE,
        parentId: driveId,
      });
      for (;;) {
        for (const document of page.results) {
          if (BillingPrivateIndex.utils.isDocumentOfType(document)) {
            entries.push({
              driveId,
              documentId: document.header.id,
              state: document.state.global,
            });
          }
        }
        if (!page.next || !page.nextCursor) break;
        page = await page.next();
      }
      return entries;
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
      const { client } = requireLocalReactor();
      const entries: ContributorProfileEntry[] = [];
      let page = await client.read.find({
        type: PROFILE_DOCUMENT_TYPE,
        parentId: driveId,
      });
      for (;;) {
        for (const document of page.results) {
          if (ContributorProfile.utils.isDocumentOfType(document)) {
            entries.push({
              driveId,
              documentId: document.header.id,
              state: document.state.global,
            });
          }
        }
        if (!page.next || !page.nextCursor) break;
        page = await page.next();
      }
      return entries;
    },

    async createPrivateIndex(driveId) {
      // Same verified on-device client as createInvoice: never a router.
      requireLocalReactor();
      const created = await deps.addDriveDocument(
        driveId,
        "Billing private index",
        PRIVATE_INDEX_DOCUMENT_TYPE,
      );
      return created.id;
    },

    executePrivateIndex: (documentId, actions) =>
      executeDocument(documentId, actions, PrivateIndexRefusedError),

    async createProfile(driveId) {
      requireLocalReactor();
      const created = await deps.addDriveDocument(
        driveId,
        "My profile",
        PROFILE_DOCUMENT_TYPE,
      );
      return created.id;
    },

    executeProfile: (documentId, actions) =>
      executeDocument(documentId, actions, ContributorProfileRefusedError),

    async createInvoice({ driveId, name, issuer, currency }) {
      // addDocument reads getFullReactorClient() synchronously;
      // requireLocalReactor() already verified it is the on-device client.
      const { client } = requireLocalReactor();
      const document: PHDocument | undefined =
        issuer || currency
          ? await client.read.newDocument(INVOICE_DOCUMENT_TYPE, {
              name,
              // The reactor client types `initialState` as auth/document only,
              // but hands it to the model's createDocument, which fills the
              // model's global scope from a partial state.
              initialState: {
                global: {
                  ...(issuer ? { issuer } : {}),
                  ...(currency ? { currency } : {}),
                },
              } as never,
            })
          : undefined;
      const created = document
        ? await deps.addDriveDocument(
            driveId,
            name,
            INVOICE_DOCUMENT_TYPE,
            undefined,
            document,
          )
        : await deps.addDriveDocument(driveId, name, INVOICE_DOCUMENT_TYPE);
      return created.id;
    },
  };
}
