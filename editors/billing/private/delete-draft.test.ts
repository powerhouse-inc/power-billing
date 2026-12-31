/**
 * Ticket 41: deleting a private draft removes its document, its files on
 * this device, its id and links in the private index, and its ownership
 * binding, in an order that never hides anything private when a step fails.
 */
import { describe, expect, it } from "vitest";
import { ownedDocumentsKey } from "./device-anchor.js";
import { createIndexRegistry } from "./registry.js";
import {
  accountOf,
  ALICE,
  indexActions,
  memoryReactor,
  ORG_DRIVE,
  PERSONAL,
} from "./test-reactor.js";
import type { MemoryReactor } from "./test-reactor.js";
import { BillingPrivateIndex } from "./private-index-model.js";
import type { StoredFile } from "./draft-files.js";
import { deletePrivateDraft, loadPrivateWorkspace } from "./workspace.js";

const AT = "2026-12-15T12:00:00.000Z";
const ORG_URL = "https://org.example/graphql";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const refOf = (hash: string) => `attachment://v1:${hash}`;

function setup(reactor: MemoryReactor = memoryReactor()) {
  const account = accountOf(ALICE);
  const registry = createIndexRegistry({
    port: reactor.port,
    anchors: reactor.anchors,
    organizationDriveId: ORG_DRIVE,
    now: () => AT,
    newId: () => "link-id",
  });
  const files = new Map<string, StoredFile>();
  const deleted: string[] = [];
  let failFileDelete = false;
  const deviceFiles = {
    delete: (hash: string) => {
      if (failFileDelete) {
        failFileDelete = false;
        return Promise.reject(new Error("Browser storage failed."));
      }
      deleted.push(hash);
      files.delete(hash);
      return Promise.resolve();
    },
  };
  const keep = (...hashes: string[]) => {
    for (const hash of hashes) {
      files.set(hash, {
        blob: new Blob([hash]),
        fileName: `${hash.slice(0, 4)}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: hash.length,
        createdAtUtc: AT,
      });
    }
  };
  const load = () =>
    loadPrivateWorkspace({
      shellAddress: ALICE,
      user: { address: ALICE, chainId: 1 },
      organizationDriveId: ORG_DRIVE,
      registry,
      port: reactor.port,
    });
  const remove = (draftId: string) =>
    deletePrivateDraft({
      account,
      registry,
      port: reactor.port,
      organizationDriveId: ORG_DRIVE,
      draftId,
      deviceFiles,
    });
  return {
    reactor,
    account,
    registry,
    files,
    deleted,
    keep,
    load,
    remove,
    failNextFileDelete: () => {
      failFileDelete = true;
    },
  };
}

/** Alice's device index, made earlier on this device. */
function ownIndex(
  reactor: MemoryReactor,
  then: Parameters<MemoryReactor["ownIndex"]>[2] = [],
) {
  return reactor.ownIndex(null, accountOf(ALICE), then);
}

/** A device-only draft Alice made: loose, bound to her, named by `indexId`. */
function ownDraft(
  reactor: MemoryReactor,
  indexId: string,
  name: string,
  hashes: string[] = [],
) {
  const id = reactor.plantInvoice(null, name);
  const index = reactor.indexes.get(indexId);
  if (!index) throw new Error("no index");
  index.doc = BillingPrivateIndex.reducer(
    index.doc,
    indexActions.recordDraft({ draftId: id, at: AT }),
  );
  reactor.anchors.bindDocument(accountOf(ALICE), id, "draft");
  attach(reactor, id, hashes);
  return id;
}

/** Puts file references in a draft's state, as its file buttons would. */
function attach(reactor: MemoryReactor, draftId: string, hashes: string[]) {
  const entry = reactor.invoices.get(draftId);
  if (!entry || hashes.length === 0) return;
  const [base, ...receipts] = hashes.map(refOf);
  entry.doc = {
    ...entry.doc,
    state: {
      ...entry.doc.state,
      global: {
        ...entry.doc.state.global,
        notes: `${base} ${receipts.join(" ")}`,
      },
    },
  };
}

function link(draftId: string, submissionId: string) {
  return indexActions.recordSubmission({
    id: `link-${submissionId}`,
    organizationDriveId: ORG_DRIVE,
    draftId,
    submissionId,
    submissionKey: `key-${submissionId}`,
    submittedAt: AT,
    revision: 1,
    at: AT,
  });
}

async function draftIdsListed(load: ReturnType<typeof setup>["load"]) {
  const view = await load();
  if (view.kind !== "ready") throw new Error(view.reason);
  return view.drafts.map((draft) => draft.document.header.id);
}

describe("deleting a device-only draft (ticket 41)", () => {
  it("removes the document, its files, its id and links, and its binding, and nothing else", async () => {
    const s = setup();
    const indexId = ownIndex(s.reactor);
    const gone = ownDraft(s.reactor, indexId, "Gone", [HASH_A, HASH_B]);
    const stays = ownDraft(s.reactor, indexId, "Stays", [HASH_C]);
    const index = s.reactor.indexes.get(indexId);
    if (!index) throw new Error("no index");
    index.doc = BillingPrivateIndex.reducer(index.doc, link(gone, "sub-1"));
    index.doc = BillingPrivateIndex.reducer(index.doc, link(stays, "sub-2"));
    s.keep(HASH_A, HASH_B, HASH_C);
    s.reactor.writes.length = 0;

    await s.remove(gone);

    expect(s.reactor.invoices.has(gone)).toBe(false);
    expect(s.reactor.deletedInvoices.has(gone)).toBe(true);
    expect([...s.files.keys()]).toEqual([HASH_C]);
    const state = s.reactor.indexState(indexId);
    expect(state.draftIds).toEqual([stays]);
    expect(state.links.map((l) => l.draftId)).toEqual([stays]);
    expect(s.reactor.anchors.isOwnedDocument(s.account, gone, "draft")).toBe(
      false,
    );
    expect(s.reactor.anchors.isOwnedDocument(s.account, stays, "draft")).toBe(
      true,
    );
    // Writes only on this device: the draft, then the index. No drive.
    expect(s.reactor.writes).toEqual([
      "invoice-delete:loose",
      "index-ops:loose",
    ]);
    expect(await draftIdsListed(s.load)).toEqual([stays]);
  });

  it("keeps a file another draft uses, now or only in its history", async () => {
    const s = setup();
    const indexId = ownIndex(s.reactor);
    const gone = ownDraft(s.reactor, indexId, "Gone", [HASH_A, HASH_B]);
    ownDraft(s.reactor, indexId, "Same receipt", [HASH_A]);
    const other = ownDraft(s.reactor, indexId, "Undo could bring it back");
    const entry = s.reactor.invoices.get(other);
    if (!entry) throw new Error("no draft");
    // A removed file is only in the history; Undo can bring it back.
    const history = [
      ...entry.doc.operations.global,
      { action: { type: "SET_BASE_INVOICE", input: { ref: refOf(HASH_B) } } },
    ];
    entry.doc = {
      ...entry.doc,
      operations: { ...entry.doc.operations, global: history as never },
    };
    s.keep(HASH_A, HASH_B);

    await s.remove(gone);

    expect(s.deleted).toEqual([]);
    expect([...s.files.keys()].sort()).toEqual([HASH_A, HASH_B]);
  });

  it("a second delete of the same draft changes nothing and does not fail", async () => {
    const s = setup();
    const indexId = ownIndex(s.reactor);
    const gone = ownDraft(s.reactor, indexId, "Gone", [HASH_A]);
    await s.remove(gone);
    s.reactor.writes.length = 0;
    await expect(s.remove(gone)).rejects.toThrow(
      "That draft is not in your private workspace.",
    );
    expect(s.reactor.writes).toEqual([]);
  });

  it("refuses an id that is not one of the account's drafts, and writes nothing", async () => {
    const s = setup();
    ownIndex(s.reactor);
    const stranger = s.reactor.plantInvoice(null, "Not mine");
    const inOrg = s.reactor.plantInvoice(ORG_DRIVE, "Organization's");
    for (const id of [stranger, inOrg, "no-such-draft"]) {
      await expect(s.remove(id)).rejects.toThrow(
        "That draft is not in your private workspace.",
      );
    }
    expect(s.reactor.invoices.has(stranger)).toBe(true);
    expect(s.reactor.invoices.has(inOrg)).toBe(true);
    expect(s.reactor.writes).toEqual([]);
    expect(s.deleted).toEqual([]);
  });

  it("refuses, deleting nothing, when the draft was added to a drive", async () => {
    const s = setup();
    const indexId = ownIndex(s.reactor);
    const draft = ownDraft(s.reactor, indexId, "Linked", [HASH_A]);
    s.keep(HASH_A);
    s.reactor.drives.set("ledger", {});
    s.reactor.addParent(draft, "ledger");
    await expect(s.remove(draft)).rejects.toThrow(/another drive/);
    expect(s.reactor.invoices.has(draft)).toBe(true);
    expect(s.files.has(HASH_A)).toBe(true);
    expect(s.reactor.indexState(indexId).draftIds).toEqual([draft]);
  });

  it("refuses, deleting nothing, when another account owns the id", async () => {
    const s = setup();
    const indexId = ownIndex(s.reactor);
    const draft = ownDraft(s.reactor, indexId, "Shared id");
    // Another account's binding of the same id, as a planted entry would be.
    s.reactor.storage.setItem(
      ownedDocumentsKey(
        accountOf("0x2222222222222222222222222222222222222222"),
      ),
      JSON.stringify({ drafts: [draft], profiles: [] }),
    );
    await expect(s.remove(draft)).rejects.toThrow(
      /not created by this account/,
    );
    expect(s.reactor.invoices.has(draft)).toBe(true);
  });

  it("forgets the draft in both indexes when two tabs once made two", async () => {
    const s = setup();
    const first = ownIndex(s.reactor);
    const second = ownIndex(s.reactor);
    const draft = ownDraft(s.reactor, first, "Twice");
    const index = s.reactor.indexes.get(second);
    if (!index) throw new Error("no index");
    index.doc = BillingPrivateIndex.reducer(index.doc, link(draft, "sub-1"));
    await s.remove(draft);
    expect(s.reactor.indexState(first).draftIds).toEqual([]);
    expect(s.reactor.indexState(second).links).toEqual([]);
  });
});

describe("a delete that fails half-way leaves the draft listed (ticket 41)", () => {
  it("files: the draft and its document stay; a retry finishes", async () => {
    const s = setup();
    const indexId = ownIndex(s.reactor);
    const draft = ownDraft(s.reactor, indexId, "Retry", [HASH_A, HASH_B]);
    s.keep(HASH_A, HASH_B);
    s.failNextFileDelete();
    await expect(s.remove(draft)).rejects.toThrow("Browser storage failed.");
    expect(s.reactor.invoices.has(draft)).toBe(true);
    expect(await draftIdsListed(s.load)).toEqual([draft]);

    await s.remove(draft);
    expect(s.files.size).toBe(0);
    expect(s.reactor.invoices.has(draft)).toBe(false);
    expect(await draftIdsListed(s.load)).toEqual([]);
  });

  it("document: the draft stays listed and open; a retry finishes", async () => {
    const s = setup();
    const indexId = ownIndex(s.reactor);
    const draft = ownDraft(s.reactor, indexId, "Retry", [HASH_A]);
    s.keep(HASH_A);
    s.reactor.failures.deleteInvoice = true;
    await expect(s.remove(draft)).rejects.toThrow("Job failed");
    // Its files went first; the draft is still there to delete again.
    expect(s.files.size).toBe(0);
    expect(await draftIdsListed(s.load)).toEqual([draft]);
    expect(s.reactor.indexState(indexId).draftIds).toEqual([draft]);

    await s.remove(draft);
    expect(s.reactor.invoices.has(draft)).toBe(false);
    expect(s.reactor.indexState(indexId).draftIds).toEqual([]);
  });

  it("listing: the loader skips the gone document, keeps the binding, and a retry finishes", async () => {
    const s = setup();
    const indexId = ownIndex(s.reactor);
    const draft = ownDraft(s.reactor, indexId, "Retry");
    const other = ownDraft(s.reactor, indexId, "Other");
    s.reactor.failures.calls = 0;
    s.reactor.failures.executeIndexCall = 1;
    await expect(s.remove(draft)).rejects.toThrow("Job failed");
    expect(s.reactor.invoices.has(draft)).toBe(false);
    expect(s.reactor.indexState(indexId).draftIds).toEqual([draft, other]);
    // Still bound: a listed id that no account owns would close the space.
    expect(s.reactor.anchors.isOwnedDocument(s.account, draft, "draft")).toBe(
      true,
    );
    expect(await draftIdsListed(s.load)).toEqual([other]);

    s.reactor.writes.length = 0;
    await s.remove(draft);
    expect(s.reactor.writes).toEqual(["index-ops:loose"]);
    expect(s.reactor.indexState(indexId).draftIds).toEqual([other]);
    expect(s.reactor.anchors.isOwnedDocument(s.account, draft, "draft")).toBe(
      false,
    );
  });
});

describe("deleting a draft in the personal Switchboard drive (ticket 41)", () => {
  function personal(syncing: boolean) {
    const s = setup();
    const indexId = ownIndex(s.reactor, [
      indexActions.connectPersonalDrive(PERSONAL),
    ]);
    s.reactor.drives.set(PERSONAL.driveId, {});
    s.reactor.remotes.push({ driveId: ORG_DRIVE, url: ORG_URL });
    if (syncing) {
      s.reactor.remotes.push({
        driveId: PERSONAL.driveId,
        url: PERSONAL.graphqlEndpoint,
      });
    }
    const draft = s.reactor.plantInvoice(PERSONAL.driveId, "Personal");
    attach(s.reactor, draft, [HASH_A]);
    s.keep(HASH_A);
    return { ...s, indexId, draft };
  }

  it("removes it from the personal drive and forgets its links; files stay on that Switchboard", async () => {
    const s = personal(true);
    const index = s.reactor.indexes.get(s.indexId);
    if (!index) throw new Error("no index");
    index.doc = BillingPrivateIndex.reducer(index.doc, link(s.draft, "sub-1"));
    s.reactor.writes.length = 0;
    await s.remove(s.draft);
    expect(s.reactor.invoices.has(s.draft)).toBe(false);
    expect(s.reactor.writes).toEqual([
      "invoice-delete:personal-drive",
      "index-ops:loose",
    ]);
    expect(s.reactor.indexState(s.indexId).links).toEqual([]);
    // Device bytes are never a personal draft's; nothing is removed here.
    expect(s.deleted).toEqual([]);
  });

  it("refuses while the personal drive is not syncing, so it cannot stay on the Switchboard", async () => {
    const s = personal(false);
    await expect(s.remove(s.draft)).rejects.toThrow(
      /not connected on this device/,
    );
    expect(s.reactor.invoices.has(s.draft)).toBe(true);
  });

  it("refuses, deleting nothing, when the personal drive also syncs with the organization's host", async () => {
    const s = personal(true);
    s.reactor.remotes.push({ driveId: PERSONAL.driveId, url: ORG_URL });
    await expect(s.remove(s.draft)).rejects.toThrow();
    expect(s.reactor.invoices.has(s.draft)).toBe(true);
    expect(s.reactor.writes).toEqual([]);
  });
});
