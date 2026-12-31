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
import { initializeAuth } from "@powerhousedao/shared/document-model";
import { PGlite } from "@electric-sql/pglite";
import { CompiledQuery, Kysely } from "kysely";
import { PGliteDialect } from "kysely-pglite-dialect";
import { beforeAll, describe, expect, it } from "vitest";
import { documentModels } from "../../../document-models/document-models.js";
import {
  createConnectStoragePort,
  resolveLocalReactor,
} from "./connect-port.js";
import { ContributorProfile } from "./contributor-profile-model.js";
import { deviceAnchorKey, storageDeviceAnchors } from "./device-anchor.js";
import { documentInDriveReason } from "./isolation.js";
import { getVerifiedAuthoritativeParentCheck } from "./local-reactor.js";
import { NO_KNOWN_ORGANIZATION_HOSTS } from "./personal-endpoint.js";
import { BillingPrivateIndex } from "./private-index-model.js";
import { createIndexRegistry } from "./registry.js";
import { ALICE, BOB, accountOf, memoryStorage } from "./test-reactor.js";
import {
  deletePrivateDraft,
  draftWriteProblem,
  loadPrivateWorkspace,
  savePrivateProfile,
} from "./workspace.js";
import { Invoice } from "@powerhousedao/invoice/document-models/invoice";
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
  await (
    await local().client.write.execute(profileId, "main", [
      ContributorProfile.actions.saveProfile({ name: "Old Alice", at: AT }),
    ])
  ).readable;
  await (
    await local().client.write.execute(indexId, "main", [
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
    ])
  ).readable;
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
      await (
        await local().client.write.execute(planted, "main", [
          BillingPrivateIndex.actions.initializeIndex({
            account,
            at: "2000-01-01T00:00:00.000Z",
          }),
        ])
      ).readable;
    }
    expect(await registry().read(account)).toMatchObject({ kind: "empty" });
  });
});

describe("legacy device drives are not migrated and opening one refuses (ADR 0021)", () => {
  it("refuses Billing opened on a legacy device drive without deleting or detaching it", async () => {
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
    expect(await port.listParents(old.draftId)).toEqual([old.driveId]);
  });

  it("leaves a legacy anchored device drive untouched on open and directs Reset", async () => {
    const storage = memoryStorage();
    const old = await oldDeviceDrive(storage);
    const view = await loader(registry(storage))();
    expect(view).toMatchObject({ kind: "refused", recovery: "reset" });
    expect(await port.driveExists(old.driveId)).toBe(true);
    expect(await port.listParents(old.draftId)).toEqual([old.driveId]);
    expect(await port.listParents(old.profileId)).toEqual([old.driveId]);
  });
});

describe("hardened isolation, ownership and recovery guarantees on a real reactor (ticket 34b)", () => {
  it("refuses load and writes when a private index is linked from a drive hidden by a private read policy (H2)", async () => {
    const { client, sync } = local();
    const reg = registry();
    const indexId = await reg.ensureIndex(account);
    const doc = await client.read.newDocument("powerhouse/document-drive", {
      name: "Hidden policy drive",
    });
    const created = await client.write.create(doc);
    await created.readable;
    const driveId = created.documentId;
    await (
      await client.write.addRelationship(driveId, indexId, "child")
    ).readable;
    const policy = initializeAuth({
      version: 1,
      grants: [
        {
          id: "owner",
          description: "drive owner",
          effect: "allow",
          principal: { address: ALICE },
          capability: { can: "execute" },
        },
      ],
    });
    await (
      await client.write.execute(driveId, "main", [policy])
    ).readable;
    // The read-gated client hides the parent edge.
    expect(await port.listParents(indexId)).toEqual([]);
    // The authoritative check catches it without exposing the hidden drive id.
    expect(await port.hasUnexpectedParent(indexId, null)).toBe(true);

    await port.addRemote({ driveId, graphqlEndpoint: ORG_URL });
    try {
      const remote = sync
        .list()
        .find((r) => r.meta.collectionId.driveId === driveId);
      if (remote) {
        await sync.setPeerManifest(remote.meta.id, sync.localManifest());
      }
      const view = await loader(reg)();
      expect(view).toMatchObject({ kind: "refused", recovery: "connect" });
      expect(view.kind === "refused" && view.reason).not.toContain(driveId);
      await expect(
        reg.recordDraft(account, "should-not-record"),
      ).rejects.toThrow(/Do not delete the file or drive/);
      expect(
        (await port.readPrivateIndex(indexId))?.state.draftIds ?? [],
      ).not.toContain("should-not-record");
    } finally {
      await port.removeRemote({ driveId, graphqlEndpoint: ORG_URL });
    }
  }, 15_000);

  it("refuses writes when a custom read gate hides an incoming relationship (H2)", async () => {
    let hidden = "";
    const mod = await new ReactorClientBuilder()
      .withCreateSignaturePolicy("legacy")
      .withReadGate({
        scopePredicate: (d) => Promise.resolve(() => d.header.id !== hidden),
      })
      .withReactorBuilder(
        new ReactorBuilder()
          .withDocumentModelSources([
            driveDocumentModelModule,
            ...documentModels,
          ] as never)
          .withSync(new SyncBuilder().withChannelFactory(gqlWithoutNetwork)),
      )
      .buildModule();
    const indexer = mod.reactorModule!.documentIndexer;
    const customPort = createConnectStoragePort({
      getClient: () => mod.client,
      getLocalSync: () => mod.reactorModule!.syncModule!.syncManager,
      getAuthoritativeParentCheck: () => async (docId, allowed) => {
        const page = await indexer.getIncoming(docId);
        return page.results.some((edge) => edge.sourceId !== allowed);
      },
      addDriveDocument: () => Promise.reject(new Error("unexpected")),
    });
    const reg = createIndexRegistry({
      port: customPort,
      anchors: storageDeviceAnchors(memoryStorage()),
      organizationDriveId,
    });
    const indexId = await reg.ensureIndex(account);
    const driveHandle = await mod.write.drives.create({
      global: { name: "Gated" },
    });
    await driveHandle.readable;
    await (
      await mod.write.addRelationship(driveHandle.documentId, indexId, "child")
    ).readable;
    hidden = driveHandle.documentId;
    expect(await customPort.listParents(indexId)).toEqual([]);
    await expect(reg.recordDraft(account, "blocked")).rejects.toThrow(
      /linked to a drive or another place/,
    );
    expect(
      (await customPort.readPrivateIndex(indexId))?.state.draftIds ?? [],
    ).not.toContain("blocked");
  }, 15_000);

  it("refuses a loose private document that retains sync status even after its temporary link is removed (H2)", async () => {
    const id = await port.createInvoice({ driveId: null, name: "Only here" });
    const driveId = await createDrive("Temporary");
    await (
      await local().client.write.addRelationship(driveId, id, "child")
    ).readable;
    await (
      await local().client.write.removeRelationship(driveId, id, "child")
    ).readable;
    expect(await port.listParents(id)).toEqual([]);
    const { sync } = local();
    const seen = new Set<string>();
    const stop = sync.onSyncStatusChange((docId) => seen.add(docId));
    try {
      await port.addRemote({ driveId, graphqlEndpoint: ORG_URL });
      const remote = sync
        .list()
        .find((r) => r.meta.collectionId.driveId === driveId)!;
      await sync.setPeerManifest(remote.meta.id, sync.localManifest());
      await expect.poll(() => seen.has(id)).toBe(true);
      expect(port.hasSyncStatus(id)).toBe(true);
      const problem = await draftWriteProblem({
        port,
        documentId: id,
        driveId: null,
        location: "device",
        record: { version: 1, destination: "device", personal: null },
        organizationDriveId,
        remotes: port.listRemotes(),
        known: { driveIds: [], origins: [] },
        what: "Draft",
      });
      expect(problem).toMatch(/looks connected to another place/);
    } finally {
      stop();
      await port.removeRemote({ driveId, graphqlEndpoint: ORG_URL });
    }
  }, 15_000);

  it("blocks saving a private profile when a link is added while listParents is in flight (H4)", async () => {
    const reg = registry();
    const load = loader(reg);
    const base = { registry: reg, account, organizationDriveId, port };
    await savePrivateProfile({ ...base, values: { name: "Before" } });
    const initial = await load();
    if (initial.kind !== "ready") throw new Error(initial.reason);
    const id = initial.profile!.documentId;
    const { client, sync } = local();
    const remote = sync
      .list()
      .find((r) => r.meta.collectionId.driveId === organizationDriveId)!;
    await sync.setPeerManifest(remote.meta.id, sync.localManifest());
    const intercepted: PrivateStoragePort = {
      ...port,
      async listParents(doc: string) {
        const before = await port.listParents(doc);
        if (doc === id) {
          await (
            await client.write.addRelationship(organizationDriveId, id, "child")
          ).readable;
        }
        return before;
      },
    };
    await expect(
      savePrivateProfile({
        ...base,
        port: intercepted,
        values: { name: "After" },
      }),
    ).rejects.toThrow(/Billing stopped saving/);
    expect((await port.readProfiles([id]))[0]?.state.name).toBe("Before");
    const queued = JSON.stringify(
      remote.channel.outbox.items
        .filter((i) => i.documentId === id)
        .map((i) => i.operations),
    );
    expect(queued).not.toContain("After");
  }, 15_000);

  it("rejects another account's loose draft and profile even if added directly to Alice's index (M2)", async () => {
    const storage = memoryStorage();
    const reg = registry(storage);
    const bob = accountOf(BOB);
    await savePrivateProfile({
      account: bob,
      registry: reg,
      port,
      organizationDriveId,
      values: { name: "Bob only" },
    });
    const bobsView = await loadPrivateWorkspace({
      shellAddress: BOB,
      user: { address: BOB, chainId: 1 },
      organizationDriveId,
      registry: reg,
      port,
    });
    if (bobsView.kind !== "ready") throw new Error(bobsView.reason);
    const bobDraftId = await bobsView.create();
    const bobProfileId = bobsView.profile!.documentId;

    const aliceIndexId = await reg.ensureIndex(account);
    await (
      await local().client.write.execute(aliceIndexId, "main", [
        BillingPrivateIndex.actions.recordDraft({
          draftId: bobDraftId,
          at: AT,
        }),
        BillingPrivateIndex.actions.recordProfile({
          profileId: bobProfileId,
          at: AT,
        }),
      ])
    ).readable;

    // Alice's workspace refuses rather than listing or overwriting Bob's documents.
    expect(await loader(reg)()).toMatchObject({
      kind: "refused",
      recovery: "reset",
    });
    await expect(
      savePrivateProfile({
        account,
        registry: reg,
        port,
        organizationDriveId,
        values: { name: "Alice overwrite attempt" },
      }),
    ).rejects.toThrow(/not created by this account/);
    expect((await port.readProfiles([bobProfileId]))[0]?.state.name).toBe(
      "Bob only",
    );
  }, 15_000);

  it("warns against deleting the file or drive in Connect so users do not lose data (M8)", () => {
    const reason = documentInDriveReason("Your private draft");
    expect(reason).not.toContain("Remove it from there in Connect");
    expect(reason).toMatch(/Do not delete the file or drive in Connect/i);
    expect(reason).toMatch(/disconnect/i);
    expect(reason).toMatch(/backup/i);
    expect(reason).toMatch(/remove only the link/i);
  });
});

describe("the worker-mode parent check on the reactor's real store", () => {
  it("finds the relationship and collection tables in the reactor schema, and sees a parent once a drive links the document", async () => {
    // Connect's worker runs inspector SQL on the raw store, not on the
    // reactor's schema-scoped connection: unqualified table names fail there.
    const db = new Kysely<unknown>({
      dialect: new PGliteDialect(new PGlite()),
    });
    const mod = await new ReactorClientBuilder()
      .withCreateSignaturePolicy("legacy")
      .withReactorBuilder(
        new ReactorBuilder()
          .withKysely(db as never)
          .withDocumentModelSources([
            driveDocumentModelModule,
            ...documentModels,
          ] as never)
          .withSync(new SyncBuilder().withChannelFactory(gqlWithoutNetwork)),
      )
      .buildModule();
    const queryReactorDb = async (text: string, params: unknown[]) =>
      (await db.executeQuery(CompiledQuery.raw(text, params))).rows;
    const check = getVerifiedAuthoritativeParentCheck(mod.client, {
      reactorClientModule: {
        client: mod.client,
        inspector: { queryReactorDb },
      },
    } as never);
    expect(check).toBeDefined();

    const loose = await mod.client.read.newDocument(
      "billing/contributor-profile",
      { name: "My profile" },
    );
    await (
      await mod.write.create(loose)
    ).readable;
    const looseId = loose.header.id;
    expect(await check!(looseId, null)).toBe(false);

    const drive = await mod.write.drives.create({ global: { name: "Linked" } });
    await drive.readable;
    await (
      await mod.write.addRelationship(drive.documentId, looseId, "child")
    ).readable;
    expect(await check!(looseId, null)).toBe(true);
    expect(await check!(looseId, drive.documentId)).toBe(false);
  }, 30_000);
});

describe("deleting a private draft on a real reactor (ticket 41)", () => {
  it("deletes the loose draft and its files, forgets it in the index, and touches no drive", async () => {
    const drivesBefore = await allDriveIds();
    const organizationInvoices = async () =>
      (await port.listInvoices(organizationDriveId)).map((d) => [
        d.header.id,
        d.header.revision,
      ]);
    const organizationBefore = await organizationInvoices();
    const storage = memoryStorage();
    const reg = registry(storage);
    const load = loader(reg);
    const first = await load();
    if (first.kind !== "ready") throw new Error(first.reason);
    const gone = await first.create();
    const stays = await first.create();
    const kept = `attachment://v1:${"1".repeat(64)}` as const;
    const removed = `attachment://v1:${"2".repeat(64)}` as const;
    // A file still attached, and one removed earlier (only in the history).
    await port.executeInvoice(
      gone,
      [
        Invoice.actions.setBaseInvoice({ baseInvoice: removed }),
        Invoice.actions.setBaseInvoice({ baseInvoice: kept }),
      ],
      null,
    );
    await port.executeInvoice(
      stays,
      [Invoice.actions.setBaseInvoice({ baseInvoice: kept })],
      null,
    );
    await reg.recordSubmissions(account, [
      {
        organizationDriveId,
        draftId: gone,
        submissionId: "sub-gone",
        submissionKey: "key-gone",
        submittedAt: AT,
        revision: 1,
      },
    ]);
    expect((await port.readInvoiceFileHashes(gone)).sort()).toEqual([
      "1".repeat(64),
      "2".repeat(64),
    ]);

    const deleted: string[] = [];
    await deletePrivateDraft({
      account,
      registry: reg,
      port,
      organizationDriveId,
      draftId: gone,
      deviceFiles: {
        delete: (hash) => {
          deleted.push(hash);
          return Promise.resolve();
        },
      },
    });

    // The shared file stays for the other draft; the other one goes.
    expect(deleted).toEqual(["2".repeat(64)]);
    expect(await local().client.read.isServed(gone)).toBe(false);
    expect(await local().client.write.isDocumentIdTaken(gone)).toBe(true);
    expect(await port.readInvoiceFileHashes(gone)).toEqual([]);
    const after = await load();
    if (after.kind !== "ready") throw new Error(after.reason);
    expect(after.drafts.map((d) => d.document.header.id)).toEqual([stays]);
    expect(after.links).toEqual([]);
    expect(
      storageDeviceAnchors(storage).isOwnedDocument(account, gone, "draft"),
    ).toBe(false);
    expect(await allDriveIds()).toEqual(drivesBefore);
    expect(await organizationInvoices()).toEqual(organizationBefore);
    // Deleting it again writes nothing to the document.
    await port.deleteInvoice(gone, null);
  }, 20_000);

  it("deletes a draft in a drive with its node, and the drive keeps its other files", async () => {
    const driveId = await createDrive("Stand-in personal drive");
    const gone = await port.createInvoice({ driveId, name: "Personal" });
    const stays = await port.createInvoice({ driveId, name: "Other" });
    await port.deleteInvoice(gone, driveId);
    expect((await port.listInvoices(driveId)).map((d) => d.header.id)).toEqual([
      stays,
    ]);
    const nodes = await local().client.read.drives.listNodes(driveId);
    expect(nodes.results.map((node) => node.id)).toEqual([stays]);
  }, 20_000);
});
