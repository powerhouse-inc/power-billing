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
  DriveCollectionId,
  getFullReactorClient,
  getPHStore,
} from "@powerhousedao/reactor-browser";
import { setDriveName } from "@powerhousedao/shared/document-drive";
import { localReactorOf, NO_LOCAL_REACTOR_REASON } from "./local-reactor.js";
import type { RemoteRegistration } from "./personal-endpoint.js";
import type { PrivateStoragePort } from "./workspace.js";

export const INVOICE_DOCUMENT_TYPE = "powerhouse/invoice";
const DRIVE_DOCUMENT_TYPE = "powerhouse/document-drive";
/** The drive app private drives open in, so Connect never shows them in an unguarded editor. */
const BILLING_APP_ID = "billing";

/** Connect's on-device reactor, or why there is none Billing may use. */
export function localReactor() {
  return localReactorOf(getPHStore());
}

function requireLocalReactor() {
  const local = localReactor();
  if (local.kind === "unavailable") throw new Error(local.reason);
  return local;
}

function channelUrl(parameters: Record<string, unknown>): string | null {
  return typeof parameters.url === "string" ? parameters.url : null;
}

export function createConnectStoragePort(): PrivateStoragePort {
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
      // Written through the verified on-device client, not the app's global
      // client, so the drive cannot be routed to a server.
      const { client } = requireLocalReactor();
      const drive = await client.read.newDocument(DRIVE_DOCUMENT_TYPE);
      drive.header.name = name;
      drive.header.meta = {
        ...drive.header.meta,
        preferredEditor: BILLING_APP_ID,
      };
      const created = await (await client.write.create(drive)).document();
      const driveId = created.header.id;
      await (
        await client.write.execute(driveId, "main", [setDriveName({ name })])
      ).readable;
      return driveId;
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
      const { client } = requireLocalReactor();
      // addDocument writes through getFullReactorClient(); only proceed when
      // that is the verified on-device client.
      if (getFullReactorClient() !== client)
        throw new Error(NO_LOCAL_REACTOR_REASON);
      const created = await addDocument(driveId, name, INVOICE_DOCUMENT_TYPE);
      return created.id;
    },
  };
}
