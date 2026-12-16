/**
 * The private space on a real reactor (ticket 10 fix; ADR 0021): an
 * in-process reactor with its real sync manager, bound to the PH store as
 * Connect binds it, and the real `createConnectStoragePort` with its default
 * dependencies (`getFullReactorClient`, the verified local sync manager,
 * `addDocument`). No test double stands between Billing and the reactor here.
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
  addDocument,
  bindPHStoreToWindow,
  createPHStore,
} from "@powerhousedao/reactor-browser";
import { driveDocumentModelModule } from "@powerhousedao/shared/document-drive";
import { beforeAll, describe, expect, it } from "vitest";
import { documentModels } from "../../../document-models/document-models.js";
import {
  createConnectStoragePort,
  resolveLocalReactor,
} from "./connect-port.js";
import { ContributorProfile } from "./contributor-profile-model.js";
import { deviceAnchorKey, storageDeviceAnchors } from "./device-anchor.js";
import { NO_KNOWN_ORGANIZATION_HOSTS } from "./personal-endpoint.js";
import { BillingPrivateIndex } from "./private-index-model.js";
import { createIndexRegistry } from "./registry.js";
import { ALICE, accountOf, memoryStorage } from "./test-reactor.js";
import {
  draftWriteProblem,
  loadPrivateWorkspace,
  privateSpaceProblem,
  savePrivateProfile,
} from "./workspace.js";
import type { PrivateStoragePort } from "./workspace.js";

const ORG_URL = "https://org.example/graphql";
const AT = "2026-12-15T12:00:00.000Z";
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

function local() {
  const reactor = resolveLocalReactor();
  if (reactor.kind !== "local") throw new Error(reactor.reason);
  return reactor;
}

/** A drive made the way Connect (or Billing before ADR 0021) makes one. */
async function createDrive(name: string): Promise<string> {
  const handle = await local().client.write.drives.create({
    global: { name },
    preferredEditor: "billing",
  });
  await handle.readable;
  return handle.documentId;
}

/** Every drive in the local reactor. */
async function allDriveIds(): Promise<string[]> {
  const ids: string[] = [];
  let page = await local().client.read.find({
    type: "powerhouse/document-drive",
  });
  for (;;) {
    ids.push(...page.results.map((document) => document.header.id));
    if (!page.next || !page.nextCursor) break;
    page = await page.next();
  }
  return ids.sort();
}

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
  organizationDriveId = await createDrive("Organization billing");
  await port.addRemote({
    driveId: organizationDriveId,
    graphqlEndpoint: ORG_URL,
  });
}, 60_000);

function registry(storage = memoryStorage()) {
  return createIndexRegistry({
    port,
    anchors: storageDeviceAnchors(storage),
    organizationDriveId,
  });
}

function loader(
  reg: ReturnType<typeof registry>,
  opened = organizationDriveId,
) {
  return () =>
    loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId: opened,
      registry: reg,
      port,
    });
}

/**
 * A device drive as Billing made it before ADR 0021: the drive, its index
 * (anchored under the old key), a draft, a profile and a submission link.
 */
async function oldDeviceDrive(storage: ReturnType<typeof memoryStorage>) {
  const driveId = await createDrive("Billing · private drafts (this device)");
  const { id: indexId } = await addDocument(
    driveId,
    "Billing private index",
    "billing/private-index",
  );
  const draftId = await port.createInvoice({ driveId, name: "Old draft" });
  const { id: profileId } = await addDocument(
    driveId,
    "My profile",
    "billing/contributor-profile",
  );
  await port.executeProfile(profileId, [
    ContributorProfile.actions.saveProfile({ name: "Old Alice", at: AT }),
  ]);
  await port.executePrivateIndex(indexId, [
    BillingPrivateIndex.actions.initializeIndex({ account, at: AT }),
    BillingPrivateIndex.actions.recordSubmission({
      id: "link-1",
      organizationDriveId,
      draftId,
      submissionId: "sub-old",
      submissionKey: "key-old",
      submittedAt: AT,
      revision: 1,
      at: AT,
    }),
  ]);
  storage.setItem(
    deviceAnchorKey(account),
    JSON.stringify([{ documentId: indexId, driveId }]),
  );
  return { driveId, indexId, draftId, profileId };
}

describe("private space on a real reactor", () => {
  it("uses the verified local reactor and lists its real sync remotes", () => {
    expect(port.listRemotes()).toEqual([
      { driveId: organizationDriveId, url: ORG_URL },
    ]);
  });

  it("creates no drive for the profile, drafts, index or links: each is a loose document with no parent (ADR 0021, guarantees 1 and 2)", async () => {
    const drivesBefore = await allDriveIds();
    const reg = registry();
    const load = loader(reg);
    await savePrivateProfile({
      account,
      registry: reg,
      port,
      organizationDriveId,
      values: { name: "Alice Consulting", currency: "EUR" },
      now: "2026-12-16T10:00:00.000Z",
    });
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    const draftId = await first.create();
    await reg.recordSubmissions(account, [
      {
        organizationDriveId,
        draftId,
        submissionId: "sub-1",
        submissionKey: "key-1",
        submittedAt: AT,
        revision: 1,
      },
    ]);
    const again = await load();
    if (again.kind !== "ready") throw new Error(again.reason);

    expect(await allDriveIds()).toEqual(drivesBefore);
    expect(again.drafts.map((d) => [d.document.header.id, d.driveId])).toEqual([
      [draftId, null],
    ]);
    expect(again.links.map((l) => l.draftId)).toEqual([draftId]);
    expect(again.profile).toMatchObject({ driveId: null, location: "device" });
    const [indexId] = again.indexDocumentIds;
    for (const id of [indexId, draftId, again.profile?.documentId ?? ""]) {
      expect(await port.listParents(id)).toEqual([]);
    }
    expect(again.looseDocumentIds.sort()).toEqual(
      [indexId, draftId, again.profile?.documentId ?? ""].sort(),
    );
    // Nothing private in the app drive.
    expect(await port.listInvoices(organizationDriveId)).toEqual([]);
    expect(await port.listProfiles(organizationDriveId)).toEqual([]);
  }, 15_000);

  it("stops every write once a private document is added to a drive, and the reactor says so (guarantee 2)", async () => {
    const reg = registry();
    const load = loader(reg);
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    const draftId = await first.create();
    const { client } = local();
    const events: { type: string; childId?: string }[] = [];
    const stop = client.read.subscribe(
      { type: "powerhouse/invoice" },
      (event) =>
        events.push({ type: event.type, childId: event.context?.childId }),
    );
    const drive = await createDrive("Someone's drive");
    try {
      await (
        await client.write.addRelationship(drive, draftId, "child")
      ).readable;
      expect(await port.listParents(draftId)).toEqual([drive]);
      await expect
        .poll(() =>
          events.some((e) => e.type === "child_added" && e.childId === draftId),
        )
        .toBe(true);
      expect(
        await draftWriteProblem({
          port,
          documentId: draftId,
          what: "This draft",
          driveId: null,
          location: "device",
          record: first.record,
          organizationDriveId,
          remotes: port.listRemotes(),
          known: NO_KNOWN_ORGANIZATION_HOSTS,
        }),
      ).toMatch(/added to another drive or document/);
      expect(await load()).toMatchObject({
        kind: "refused",
        recovery: "connect",
      });
      // The index too: no link is recorded while it sits in a drive.
      const [indexId] = first.indexDocumentIds.length
        ? first.indexDocumentIds
        : ((await reg.read(account)) as { indexDocumentIds: string[] })
            .indexDocumentIds;
      await (
        await client.write.removeRelationship(drive, draftId, "child")
      ).readable;
      await (
        await client.write.addRelationship(drive, indexId, "child")
      ).readable;
      await expect(
        reg.recordSubmissions(account, [
          {
            organizationDriveId,
            draftId,
            submissionId: "s",
            submissionKey: "k",
            submittedAt: AT,
            revision: 1,
          },
        ]),
      ).rejects.toThrow(/added to another drive or document/);
      await (
        await client.write.removeRelationship(drive, indexId, "child")
      ).readable;
      expect((await load()).kind).toBe("ready");
    } finally {
      stop();
    }
  }, 15_000);

  it("never reports a sync status for a private document while every drive syncs, and only an organization document syncs (guarantee 3)", async () => {
    const { sync } = local();
    const reg = registry();
    const load = loader(reg);
    const seen = new Set<string>();
    const unsubscribe = sync.onSyncStatusChange((documentId) =>
      seen.add(documentId),
    );
    try {
      // The organization's host announces itself: its drive's documents go
      // to the outbox and report a sync status.
      const remote = sync
        .list()
        .find((r) => r.meta.collectionId.driveId === organizationDriveId);
      if (!remote) throw new Error("remote not listed");
      await sync.setPeerManifest(remote.meta.id, sync.localManifest());

      await savePrivateProfile({
        account,
        registry: reg,
        port,
        organizationDriveId,
        values: { name: "Alice Consulting" },
        now: "2026-12-16T10:00:00.000Z",
      });
      const view = await load();
      if (view.kind !== "ready") throw new Error(view.reason);
      const draftId = await view.create();
      await reg.recordSubmissions(account, [
        {
          organizationDriveId,
          draftId,
          submissionId: "sub-3",
          submissionKey: "key-3",
          submittedAt: AT,
          revision: 1,
        },
      ]);
      // Control: a document in the organization drive does sync.
      const orgDocument = await port.createInvoice({
        driveId: organizationDriveId,
        name: "Submitted copy",
      });
      await expect
        .poll(() => seen.has(orgDocument), { timeout: 4_000 })
        .toBe(true);
      const after = await load();
      if (after.kind !== "ready") throw new Error(after.reason);
      for (const id of after.looseDocumentIds) expect(seen.has(id)).toBe(false);
    } finally {
      unsubscribe();
    }
  }, 15_000);

  it("never reads an index this device did not anchor, even a loose one or one in an unsynced drive", async () => {
    const drive = await createDrive("Arrived by sync");
    const { id: inDrive } = await addDocument(
      drive,
      "Billing private index",
      "billing/private-index",
    );
    const loose = await port.createPrivateIndex();
    for (const planted of [inDrive, loose]) {
      await port.executePrivateIndex(planted, [
        BillingPrivateIndex.actions.initializeIndex({
          account,
          at: "2000-01-01T00:00:00.000Z",
        }),
      ]);
    }
    expect(await registry().read(account)).toMatchObject({ kind: "empty" });
  });
});

describe("folding an old device drive into the loose space on a real reactor (ADR 0021, guarantee 5)", () => {
  it("records, detaches and deletes only the drive: the draft, profile and link stay, with no parent, and a second load changes nothing", async () => {
    const storage = memoryStorage();
    const old = await oldDeviceDrive(storage);
    expect(await port.listParents(old.draftId)).toEqual([old.driveId]);
    const load = loader(registry(storage));

    const view = await load();
    if (view.kind !== "ready") throw new Error(view.reason);
    expect(await port.driveExists(old.driveId)).toBe(false);
    expect(await allDriveIds()).not.toContain(old.driveId);
    expect(view.drafts.map((d) => [d.document.header.id, d.driveId])).toEqual([
      [old.draftId, null],
    ]);
    expect(view.profile).toMatchObject({
      documentId: old.profileId,
      driveId: null,
      state: { name: "Old Alice" },
    });
    expect(view.links.map((l) => l.submissionId)).toEqual(["sub-old"]);
    expect(view.foldedDriveIds).toEqual([old.driveId]);
    for (const id of [old.indexId, old.draftId, old.profileId]) {
      expect(await port.listParents(id)).toEqual([]);
    }

    const again = await load();
    if (again.kind !== "ready") throw new Error(again.reason);
    expect(again.drafts.map((d) => d.document.header.id)).toEqual([
      old.draftId,
    ]);
    // A new draft is loose too, and the folded drive is not recreated.
    await again.create();
    expect(await port.driveExists(old.driveId)).toBe(false);

    // A sync remote for the folded drive's id closes the space.
    await port.addRemote({ driveId: old.driveId, graphqlEndpoint: ORG_URL });
    try {
      expect(
        privateSpaceProblem({
          view: again,
          organizationDriveId,
          remotes: port.listRemotes(),
          known: NO_KNOWN_ORGANIZATION_HOSTS,
        }),
      ).toMatch(/folded/);
      expect((await load()).kind).toBe("refused");
    } finally {
      await port.removeRemote({
        driveId: old.driveId,
        graphqlEndpoint: ORG_URL,
      });
    }
  }, 20_000);

  it("leaves a syncing old drive, or one holding a folder, as it is and keeps refusing", async () => {
    const syncing = memoryStorage();
    const a = await oldDeviceDrive(syncing);
    await port.addRemote({
      driveId: a.driveId,
      graphqlEndpoint: "https://elsewhere.example/graphql",
    });
    try {
      expect(await loader(registry(syncing))()).toMatchObject({
        kind: "refused",
      });
      expect(await port.driveExists(a.driveId)).toBe(true);
      expect(await port.listParents(a.draftId)).toEqual([a.driveId]);
    } finally {
      await port.removeRemote({
        driveId: a.driveId,
        graphqlEndpoint: "https://elsewhere.example/graphql",
      });
    }

    const folder = memoryStorage();
    const b = await oldDeviceDrive(folder);
    await local().client.write.drives.addFolder(b.driveId, "Mine");
    expect(await loader(registry(folder))()).toMatchObject({
      kind: "refused",
      recovery: "reset",
    });
    expect(await port.driveExists(b.driveId)).toBe(true);
    expect(await port.listParents(b.draftId)).toEqual([b.driveId]);
  }, 20_000);

  it("refuses Billing opened on an old device drive, and does not fold it while it is open (guarantee 7)", async () => {
    const storage = memoryStorage();
    const old = await oldDeviceDrive(storage);
    const reg = createIndexRegistry({
      port,
      anchors: storageDeviceAnchors(storage),
      organizationDriveId: old.driveId,
    });
    const view = await loader(reg, old.driveId)();
    expect(view).toMatchObject({ kind: "refused", recovery: "none" });
    expect(view.kind === "refused" && view.reason).toMatch(
      /holds private drafts, not your organization's billing/,
    );
    expect(await port.driveExists(old.driveId)).toBe(true);
  });
});
