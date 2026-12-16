/**
 * The private space on a real reactor (ticket 10 fix): an in-process reactor
 * with its real sync manager, bound to the PH store as Connect binds it, and
 * the real `createConnectStoragePort` with its default dependencies
 * (`getFullReactorClient`, the verified local sync manager, `addDocument`).
 * No test double stands between Billing and the reactor here.
 *
 * Sync remotes use a channel that never calls out (the server-side polling
 * channel, registered for "gql"), so `sync.add`, `sync.list` and
 * `sync.remove` run for real without a network.
 */
import {
  createForwardingLogger,
  GqlResponseChannelFactory,
  ReactorBuilder,
  ReactorClientBuilder,
  SyncBuilder,
} from "@powerhousedao/reactor";
import {
  bindPHStoreToWindow,
  createPHStore,
} from "@powerhousedao/reactor-browser";
import { isInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { driveDocumentModelModule } from "@powerhousedao/shared/document-drive";
import { beforeAll, describe, expect, it } from "vitest";
import { documentModels } from "../../../document-models/document-models.js";
import {
  createConnectStoragePort,
  resolveLocalReactor,
} from "./connect-port.js";
import { storageDeviceAnchors } from "./device-anchor.js";
import { NO_KNOWN_ORGANIZATION_HOSTS } from "./personal-endpoint.js";
import { PrivateIndexTargetError } from "./guards.js";
import { BillingPrivateIndex } from "./private-index-model.js";
import { createIndexRegistry } from "./registry.js";
import { ALICE, accountOf, memoryStorage } from "./test-reactor.js";
import {
  loadPrivateWorkspace,
  privateSpaceProblem,
  savePrivateProfile,
} from "./workspace.js";
import type { PrivateStoragePort } from "./workspace.js";

const ORG_URL = "https://org.example/graphql";
const account = accountOf(ALICE);

const quiet = new GqlResponseChannelFactory(
  createForwardingLogger(() => undefined, "error"),
);
const gqlWithoutNetwork = {
  channelTypes: ["gql"],
  instance: (...args: Parameters<typeof quiet.instance>) =>
    quiet.instance(...args),
};

let port: PrivateStoragePort;
let organizationDriveId: string;

beforeAll(async () => {
  const module = await new ReactorClientBuilder()
    .withCreateSignaturePolicy("legacy")
    .withReactorBuilder(
      new ReactorBuilder()
        .withDocumentModelSources([
          driveDocumentModelModule,
          ...documentModels,
        ] as never)
        .withSync(new SyncBuilder().withChannelFactory(gqlWithoutNetwork)),
    )
    .buildModule();
  // As Connect does: the store's reactor client module is the local one.
  bindPHStoreToWindow(createPHStore({ reactorClientModule: module } as never));
  port = createConnectStoragePort();
  // The app drive, syncing with the organization's host.
  organizationDriveId = await port.createLocalDrive("Organization billing");
  await port.addRemote({
    driveId: organizationDriveId,
    graphqlEndpoint: ORG_URL,
  });
}, 60_000);

function registry(anchors = storageDeviceAnchors(memoryStorage())) {
  return createIndexRegistry({ port, anchors, organizationDriveId });
}

describe("private space on a real reactor", () => {
  it("uses the verified local reactor and lists its real sync remotes", () => {
    expect(port.listRemotes()).toEqual([
      { driveId: organizationDriveId, url: ORG_URL },
    ]);
  });

  it("creates the device index in a new device-only drive, reads it back, and creates a draft there", async () => {
    const reg = registry();
    const load = () =>
      loadPrivateWorkspace({
        shellAddress: ALICE,
        user: { address: ALICE, chainId: 1 },
        organizationDriveId,
        registry: reg,
        port,
      });
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    const draftId = await first.create();

    const read = await reg.read(account);
    if (read.kind !== "ok") throw new Error("device index not read back");
    const [deviceDrive] = read.deviceDriveIds;
    expect(deviceDrive).not.toBe(organizationDriveId);
    expect(port.listRemotes()?.some((r) => r.driveId === deviceDrive)).toBe(
      false,
    );
    const [index] = await port.listPrivateIndexes(deviceDrive);
    expect(index.state).toMatchObject({ account, destination: "DEVICE" });
    expect(await port.listPrivateIndexes(organizationDriveId)).toEqual([]);

    await reg.recordSubmissions(account, [
      {
        organizationDriveId,
        draftId,
        submissionId: "sub-1",
        submissionKey: "key-1",
        submittedAt: "2026-12-15T12:00:00.000Z",
        revision: 1,
      },
    ]);
    const again = await load();
    if (again.kind !== "ready") throw new Error(again.reason);
    expect(again.drafts.map((d) => d.document.header.id)).toEqual([draftId]);
    expect(again.links.map((l) => l.draftId)).toEqual([draftId]);
  });

  it("refuses to write an index into the app drive or a drive syncing with the organization's host", async () => {
    const reg = registry();
    const appDrive = createIndexRegistry({
      port: {
        ...port,
        createLocalDrive: () => Promise.resolve(organizationDriveId),
      },
      anchors: storageDeviceAnchors(memoryStorage()),
      organizationDriveId,
    });
    await expect(appDrive.ensureDeviceDrive(account)).rejects.toBeInstanceOf(
      PrivateIndexTargetError,
    );
    expect(await port.listPrivateIndexes(organizationDriveId)).toEqual([]);

    const deviceDrive = await reg.ensureDeviceDrive(account);
    await port.addRemote({ driveId: deviceDrive, graphqlEndpoint: ORG_URL });
    try {
      const read = await reg.read(account);
      expect(read.kind === "refused" && read.reason).toMatch(
        /organization's host/,
      );
      await expect(
        reg.recordSubmissions(account, [
          {
            organizationDriveId,
            draftId: "d",
            submissionId: "s",
            submissionKey: "k",
            submittedAt: "2026-12-15T12:00:00.000Z",
            revision: 1,
          },
        ]),
      ).rejects.toThrow(/organization's host/);
      const [index] = await port.listPrivateIndexes(deviceDrive);
      expect(index.state.links).toEqual([]);
    } finally {
      await port.removeRemote({
        driveId: deviceDrive,
        graphqlEndpoint: ORG_URL,
      });
    }
    expect(port.listRemotes()).toEqual([
      { driveId: organizationDriveId, url: ORG_URL },
    ]);
  });

  it("never reads an index this device did not anchor, even in an unsynced drive", async () => {
    const drive = await port.createLocalDrive("Arrived by sync");
    const planted = await port.createPrivateIndex(drive);
    await port.executePrivateIndex(planted, [
      BillingPrivateIndex.actions.initializeIndex({
        account,
        at: "2000-01-01T00:00:00.000Z",
      }),
    ]);
    expect(await registry().read(account)).toMatchObject({ kind: "empty" });
  });

  it("lists a document's parents from real relationships (L-a)", async () => {
    const reg = registry();
    const deviceDrive = await reg.ensureDeviceDrive(account);
    const read = await reg.read(account);
    if (read.kind !== "ok") throw new Error("device index not read back");
    const [indexId] = read.indexDocumentIds;
    expect(await port.listParents(indexId)).toEqual([deviceDrive]);
    const draftId = await port.createInvoice({
      driveId: deviceDrive,
      name: "Draft",
    });
    expect(await port.listParents(draftId)).toEqual([deviceDrive]);
  });

  it("closes an open space when its drive gains a remote: the remote list at once, a sync status once the host is heard (M-a)", async () => {
    const local = resolveLocalReactor();
    if (local.kind !== "local") throw new Error(local.reason);
    const reg = registry();
    const view0 = await loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId,
      registry: reg,
      port,
    });
    if (view0.kind !== "ready") throw new Error(view0.reason);
    const draftId = await view0.create();
    const view = await loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId,
      registry: reg,
      port,
    });
    if (view.kind !== "ready") throw new Error(view.reason);
    const [deviceDrive] = view.privateDriveIds;

    const seen = new Set<string>();
    let problemAtEvent: string | null = null;
    const unsubscribe = local.sync.onSyncStatusChange((documentId) => {
      seen.add(documentId);
      problemAtEvent ??= privateSpaceProblem({
        view,
        organizationDriveId,
        remotes: port.listRemotes(),
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      });
    });
    try {
      await port.addRemote({ driveId: deviceDrive, graphqlEndpoint: ORG_URL });
      // The remote list changes at once; the write check and the periodic
      // check read it (a silent peer gets nothing yet: the reactor holds the
      // drive's documents until the peer announces what it runs).
      expect(
        privateSpaceProblem({
          view,
          organizationDriveId,
          remotes: port.listRemotes(),
          known: NO_KNOWN_ORGANIZATION_HOSTS,
        }),
      ).toMatch(/organization's host/);
      // The host announces itself, as a Switchboard does on first contact:
      // the documents go to the outbox and each reports a sync status.
      const remote = local.sync
        .list()
        .find(
          (candidate) => candidate.meta.collectionId.driveId === deviceDrive,
        );
      if (!remote) throw new Error("remote not listed");
      await local.sync.setPeerManifest(
        remote.meta.id,
        local.sync.localManifest(),
      );
      await expect
        .poll(() => seen.has(draftId) || seen.has(deviceDrive), {
          timeout: 4_000,
        })
        .toBe(true);
      expect(problemAtEvent).toMatch(/organization's host/);
    } finally {
      unsubscribe();
      await port.removeRemote({
        driveId: deviceDrive,
        graphqlEndpoint: ORG_URL,
      });
    }
  }, 15_000);

  it("saves a private profile and prefills a new draft issuer and payment routing on the real reactor", async () => {
    const reg = registry();
    await savePrivateProfile({
      account,
      registry: reg,
      port,
      organizationDriveId,
      values: {
        name: "Alice Consulting",
        id: { taxId: "NL123", corpRegId: null },
        contactInfo: { email: "alice@example.com", tel: null },
        country: "NL",
        currency: "EUR",
        paymentRouting: {
          wallet: {
            chainName: "Ethereum",
            chainId: "1",
            rpc: "https://ethereum-rpc.publicnode.com",
            address: "0x1111111111111111111111111111111111111111",
          },
        },
      },
      now: "2026-12-16T10:00:00.000Z",
    });
    const view = await loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId,
      registry: reg,
      port,
    });
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(view.profile?.state.name).toBe("Alice Consulting");
    const draftId = await view.create();
    const local = resolveLocalReactor();
    if (local.kind !== "local") throw new Error(local.reason);
    const document = await local.client.read.get(draftId);
    if (!isInvoiceDocument(document)) throw new Error("not an invoice");
    expect(document.state.global.currency).toBe("EUR");
    expect(document.state.global.issuer).toMatchObject({
      name: "Alice Consulting",
      id: { taxId: "NL123", corpRegId: null },
      contactInfo: { email: "alice@example.com", tel: null },
      country: "NL",
      paymentRouting: {
        wallet: {
          chainName: "Ethereum",
          chainId: "1",
          rpc: "https://ethereum-rpc.publicnode.com",
          address: "0x1111111111111111111111111111111111111111",
        },
      },
    });
  }, 15_000);
});
