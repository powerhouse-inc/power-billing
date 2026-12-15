/**
 * The private workspace's port onto Connect's local reactor.
 *
 * Writes go only to drives the private workspace names, through Connect's full
 * local reactor. When Connect runs remote-only (no local reactor, or no sync
 * manager), `listRemotes` answers null and the workspace refuses to open,
 * because a "local" drive would then be created on a server.
 */
import {
  isInvoiceDocument,
  type InvoiceDocument,
} from "@powerhousedao/invoice/document-models/invoice";
import {
  addDocument,
  addDrive,
  DriveCollectionId,
  getFullReactorClient,
  getPHStore,
} from "@powerhousedao/reactor-browser";
import type { RemoteRegistration } from "./personal-endpoint.js";
import type { PrivateStoragePort } from "./workspace.js";

export const INVOICE_DOCUMENT_TYPE = "powerhouse/invoice";
/** The drive app private drives open in, so Connect never shows them in an unguarded editor. */
const BILLING_APP_ID = "billing";

function syncManager() {
  return getPHStore()?.reactorClientModule?.reactorModule?.syncModule
    ?.syncManager;
}

function requireLocalReactor() {
  const client = getFullReactorClient();
  const sync = syncManager();
  if (!client || !sync) {
    throw new Error(
      "This Connect has no local reactor. Private drafts need Connect's local storage.",
    );
  }
  return { client, sync };
}

function channelUrl(parameters: Record<string, unknown>): string | null {
  return typeof parameters.url === "string" ? parameters.url : null;
}

export function createConnectStoragePort(): PrivateStoragePort {
  return {
    listRemotes(): RemoteRegistration[] | null {
      if (!getFullReactorClient()) return null;
      const sync = syncManager();
      if (!sync) return null;
      return sync.list().map((remote) => ({
        driveId: remote.meta.collectionId.driveId,
        url: channelUrl(remote.meta.channelConfig.parameters),
      }));
    },

    async driveExists(driveId) {
      const client = getFullReactorClient();
      if (!client) return false;
      try {
        return await client.read.isServed(driveId);
      } catch {
        return false;
      }
    },

    async createLocalDrive(name) {
      requireLocalReactor();
      const drive = await addDrive(
        { global: { name }, preferredEditor: BILLING_APP_ID },
        BILLING_APP_ID,
      );
      return drive.header.id;
    },

    async addRemote({ driveId, graphqlEndpoint }) {
      const { sync } = requireLocalReactor();
      await sync.add(crypto.randomUUID(), DriveCollectionId.forDrive(driveId), {
        type: "gql",
        parameters: { url: graphqlEndpoint },
      });
    },

    async removeRemote(driveId) {
      const { sync } = requireLocalReactor();
      const names = sync
        .list()
        .filter((remote) => remote.meta.collectionId.driveId === driveId)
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

    async createInvoice({ driveId, name }) {
      requireLocalReactor();
      const created = await addDocument(driveId, name, INVOICE_DOCUMENT_TYPE);
      return created.id;
    },
  };
}
