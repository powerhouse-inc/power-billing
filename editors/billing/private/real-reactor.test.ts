/**
 * The private space beside a real reactor (ticket 10 fix; ADR 0021, ADR 0029):
 * an in-process reactor with its real sync manager, bound to the PH store as
 * Connect binds it, the real `createConnectStoragePort` with its default
 * dependencies (`getFullReactorClient`, the verified local sync manager,
 * `addDocument`), and the browser's own storage on a real IndexedDB
 * implementation. No test double stands between Billing and either here.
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
import type { Action } from "document-model";
import { PGlite } from "@electric-sql/pglite";
import { IDBFactory } from "fake-indexeddb";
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
import { createKeptDocuments, indexedDbKeptBackend } from "./kept-documents.js";
import type { KeptDocuments } from "./kept-documents.js";
import { getVerifiedAuthoritativeParentCheck } from "./local-reactor.js";
import { BillingPrivateIndex } from "./private-index-model.js";
import { createPrivatePort } from "./private-port.js";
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
let kept: KeptDocuments;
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
  kept = createKeptDocuments(indexedDbKeptBackend(new IDBFactory()));
  port = createPrivatePort(createConnectStoragePort(), kept);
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

/** Stores a loose document in Connect, as Billing did before ADR 0029. */
async function oldLoose(
  type: string,
  actions: Action[],
  rules = 2,
): Promise<string> {
  const { client } = local();
  const made = await client.read.newDocument(type, { name: "Old" });
  const { header } = made;
  const document = {
    ...made,
    header: {
      ...header,
      protocolVersions: { ...header.protocolVersions, "base-reducer": rules },
    },
  };
  await (
    await client.write.create(document)
  ).readable;
  const { id } = document.header;
  await changeOld(id, actions);
  return id;
}

/** What an older version of Billing, open in another tab, still does. */
async function changeOld(id: string, actions: Action[]): Promise<void> {
  // One at a time: a batch runs by time, not in the order given.
  for (const action of actions) {
    await (
      await local().client.write.execute(id, "main", [action])
    ).readable;
  }
}

/** The private space of ALICE as the version before ADR 0029 left it. */
async function oldPrivateSpace(
  storage: ReturnType<typeof memoryStorage>,
  rules?: number,
) {
  const draftId = await oldLoose(
    "powerhouse/invoice",
    [
      Invoice.actions.editInvoice({ invoiceNo: "OLD-1" }),
      Invoice.actions.editInvoice({ invoiceNo: "OLD-2" }),
      Invoice.actions.editInvoice({ invoiceNo: "OLD-3" }),
    ],
    rules,
  );
  await (
    await local().client.write.undo(draftId, "global")
  ).readable;
  const profileId = await oldLoose("billing/contributor-profile", [
    ContributorProfile.actions.saveProfile({ name: "Old Alice", at: AT }),
  ]);
  const indexId = await oldLoose("billing/private-index", [
    BillingPrivateIndex.actions.initializeIndex({ account, at: AT }),
    BillingPrivateIndex.actions.recordDraft({ draftId, at: AT }),
    BillingPrivateIndex.actions.recordProfile({ profileId, at: AT }),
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
  const anchors = storageDeviceAnchors(storage);
  anchors.add(account, { documentId: indexId, driveId: null });
  anchors.bindDocument(account, draftId, "draft");
  anchors.bindDocument(account, profileId, "profile");
  return { draftId, profileId, indexId };
}

async function openSpace(load: ReturnType<typeof loader>) {
  const view = await load();
  if (view.kind !== "ready") throw new Error(view.reason);
  return view;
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

  it("keeps the profile, drafts, index and links in this browser only: Connect has none of them, and no drive changes (ADR 0021, ADR 0029)", async () => {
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
      expect(await local().client.read.isServed(id)).toBe(false);
      expect(await local().client.write.isDocumentIdTaken(id)).toBe(false);
      expect(port.hasSyncStatus(id)).toBe(false);
    }
    // Nothing private in the app drive.
    expect(await port.listInvoices(organizationDriveId)).toEqual([]);
    expect(await port.listProfiles(organizationDriveId)).toEqual([]);
  }, 15_000);

  // Powerhouse notes an undo in one of two ways, depending on its settings.
  it.each([
    [2, "NOOP"],
    [3, "RETRACT"],
  ])(
    "takes over what an older version kept in Connect, whole, and leaves that copy as it was (ADR 0029, undo of kind %i)",
    async (rules, undoMark) => {
      const storage = memoryStorage();
      const old = await oldPrivateSpace(storage, rules);
      const load = loader(registry(storage));
      const view = await openSpace(load);

      expect(view.drafts.map((d) => d.document.header.id)).toEqual([
        old.draftId,
      ]);
      expect(view.drafts[0]?.document.state.global.invoiceNo).toBe("OLD-2");
      expect(view.profile?.state.name).toBe("Old Alice");
      expect(view.links.map((link) => link.submissionId)).toEqual(["sub-old"]);
      const history = await port.readInvoiceOperations(old.draftId, "global");
      expect(history.map(({ action }) => action.type)).toEqual([
        "EDIT_INVOICE",
        "EDIT_INVOICE",
        "EDIT_INVOICE",
        undoMark,
      ]);
      const stateNow = async () =>
        (await kept.read([old.draftId]))[0]?.state as unknown;
      // Only the newer way still says what was undone in the older version.
      await kept.redo(old.draftId);
      expect(await stateNow()).toMatchObject({
        global: { invoiceNo: undoMark === "RETRACT" ? "OLD-3" : "OLD-2" },
      });
      if (undoMark === "RETRACT") await kept.undo(old.draftId);

      // Its history goes on here, and not in Connect.
      await kept.undo(old.draftId);
      await port.executeInvoice(old.draftId, [
        Invoice.actions.editInvoice({ notes: "New here" }),
      ]);
      const { invoiceNo, notes } = (await openSpace(load)).drafts[0]!.document
        .state.global;
      expect([invoiceNo, notes]).toEqual(["OLD-1", "New here"]);
      const inConnect = await local().client.read.get(old.draftId);
      expect(inConnect.state).toMatchObject({ global: { invoiceNo: "OLD-2" } });
    },
    20_000,
  );

  it.each([2, 3])(
    "adds what an older version in another tab changes after that, once (ADR 0029, undo of kind %i)",
    async (rules) => {
      const storage = memoryStorage();
      const old = await oldPrivateSpace(storage, rules);
      const load = loader(registry(storage));
      await openSpace(load);
      await port.executeInvoice(old.draftId, [
        Invoice.actions.editInvoice({ notes: "From the new tab" }),
      ]);
      const late = await oldLoose("powerhouse/invoice", [
        Invoice.actions.editInvoice({ invoiceNo: "LATE-1" }),
      ]);
      storageDeviceAnchors(storage).bindDocument(account, late, "draft");
      await changeOld(old.indexId, [
        BillingPrivateIndex.actions.recordDraft({ draftId: late, at: AT }),
      ]);
      await changeOld(old.draftId, [
        Invoice.actions.editInvoice({ invoiceNo: "OLD-4" }),
        Invoice.actions.editInvoice({ invoiceNo: "OLD-5" }),
      ]);
      await (
        await local().client.write.undo(old.draftId, "global")
      ).readable;

      for (const _visit of ["first", "again"]) {
        const { drafts } = await openSpace(load);
        expect(
          drafts.map(({ document: { state } }) => [
            state.global.invoiceNo,
            state.global.notes ?? "",
          ]),
        ).toEqual([
          ["OLD-4", "From the new tab"],
          ["LATE-1", ""],
        ]);
      }
      const history = await port.readInvoiceOperations(old.draftId, "global");
      expect(history).toHaveLength(8);
    },
    20_000,
  );

  it("leaves a document that was added to a drive where it is and stays closed until the link is gone (guarantee 2)", async () => {
    const storage = memoryStorage();
    const old = await oldPrivateSpace(storage);
    const load = loader(registry(storage));
    const { client } = local();
    const drive = await createDrive("Someone's drive");
    for (const id of [old.indexId, old.draftId]) {
      await (
        await client.write.addRelationship(drive, id, "child")
      ).readable;
      expect(await load()).toMatchObject({
        kind: "refused",
        recovery: "connect",
        reason: expect.stringMatching(
          /added to another drive or document/,
        ) as unknown,
      });
      expect(await kept.read([id])).toEqual([]);
      await (
        await client.write.removeRelationship(drive, id, "child")
      ).readable;
    }
    expect((await openSpace(load)).drafts).toHaveLength(1);
  }, 20_000);

  it("stops writing to a personal draft once another drive has it too (guarantee 2)", async () => {
    const personal = await createDrive("Personal drive");
    const other = await createDrive("Someone's drive");
    const id = await port.createInvoice({ driveId: personal, name: "Mine" });
    const edit = [Invoice.actions.editInvoice({ invoiceNo: "P-1" })];
    await port.executeInvoice(id, edit, personal);
    await (
      await local().client.write.addRelationship(other, id, "child")
    ).readable;
    await expect(port.executeInvoice(id, edit, personal)).rejects.toThrow(
      /linked to a drive or another place/,
    );
  }, 15_000);

  it("never reads an index this device did not anchor, even a loose one or one in an unsynced drive", async () => {
    const drive = await createDrive("Arrived by sync");
    const { id: inDrive } = await addDocument(
      drive,
      "Billing private index",
      "billing/private-index",
    );
    const initialize = BillingPrivateIndex.actions.initializeIndex({
      account,
      at: "2000-01-01T00:00:00.000Z",
    });
    await changeOld(inDrive, [initialize]);
    await oldLoose("billing/private-index", [initialize]);
    const here = await port.createPrivateIndex();
    await port.executePrivateIndex(here, [initialize]);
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
  it("stays closed when an old private index is linked from a drive hidden by a private read policy (H2)", async () => {
    const { client, sync } = local();
    const storage = memoryStorage();
    const { indexId } = await oldPrivateSpace(storage);
    const reg = registry(storage);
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
      expect(await kept.read([indexId])).toEqual([]);
    } finally {
      await port.removeRemote({ driveId, graphqlEndpoint: ORG_URL });
    }
  }, 15_000);

  it("stays closed when a custom read gate hides the link of an old private index (H2)", async () => {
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
    const customConnect = createConnectStoragePort({
      getClient: () => mod.client,
      getLocalSync: () => mod.reactorModule!.syncModule!.syncManager,
      getAuthoritativeParentCheck: () => async (docId, allowed) => {
        const page = await indexer.getIncoming(docId);
        return page.results.some((edge) => edge.sourceId !== allowed);
      },
      addDriveDocument: () => Promise.reject(new Error("unexpected")),
    });
    const customPort = createPrivatePort(
      customConnect,
      createKeptDocuments(indexedDbKeptBackend(new IDBFactory())),
    );
    const anchors = storageDeviceAnchors(memoryStorage());
    const reg = createIndexRegistry({
      port: customPort,
      anchors,
      organizationDriveId,
    });
    const index = await mod.client.read.newDocument("billing/private-index", {
      name: "Old",
    });
    await (
      await mod.write.create(index)
    ).readable;
    const indexId = index.header.id;
    await (
      await mod.write.execute(indexId, "main", [
        BillingPrivateIndex.actions.initializeIndex({ account, at: AT }),
      ])
    ).readable;
    anchors.add(account, { documentId: indexId, driveId: null });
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

  it("refuses an old private document that retains sync status even after its temporary link is removed (H2)", async () => {
    const id = await oldLoose("powerhouse/invoice", []);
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
    await port.executePrivateIndex(aliceIndexId, [
      BillingPrivateIndex.actions.recordDraft({
        draftId: bobDraftId,
        at: AT,
      }),
      BillingPrivateIndex.actions.recordProfile({
        profileId: bobProfileId,
        at: AT,
      }),
    ]);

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
    const attached = `attachment://v1:${"1".repeat(64)}` as const;
    const removed = `attachment://v1:${"2".repeat(64)}` as const;
    // A file still attached, and one removed earlier (only in the history).
    await port.executeInvoice(
      gone,
      [
        Invoice.actions.setBaseInvoice({ baseInvoice: removed }),
        Invoice.actions.setBaseInvoice({ baseInvoice: attached }),
      ],
      null,
    );
    await port.executeInvoice(
      stays,
      [Invoice.actions.setBaseInvoice({ baseInvoice: attached })],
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
    expect(await kept.read([gone])).toEqual([]);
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

  it("deletes the copy an older version left in Connect too, and the draft stays gone", async () => {
    const storage = memoryStorage();
    const old = await oldPrivateSpace(storage);
    const reg = registry(storage);
    const load = loader(reg);
    await openSpace(load);
    await deletePrivateDraft({
      account,
      registry: reg,
      port,
      organizationDriveId,
      draftId: old.draftId,
      deviceFiles: null,
    });
    expect(await local().client.read.isServed(old.draftId)).toBe(false);
    expect((await openSpace(load)).drafts).toEqual([]);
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
