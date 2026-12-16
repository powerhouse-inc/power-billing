/**
 * Test double of Connect's local reactor for the private space: drives, their
 * invoices, Billing Private Index documents reduced with the real model, and
 * sync remotes, plus this browser's device anchors. Every write is logged in
 * `writes`, by drive. `real-reactor.test.ts` runs the same flows on a real
 * reactor.
 */
import { storageDeviceAnchors } from "./device-anchor.js";
import {
  BillingPrivateIndex,
  PrivateIndexRefusedError,
} from "./private-index-model.js";
import type {
  PrivateIndexAction,
  PrivateIndexEntry,
} from "./private-index-model.js";
import { accountKeyFor } from "./registry.js";
import type { AccountKey } from "./registry.js";
import type { PrivateStoragePort } from "./workspace.js";

export const ALICE = "0x1111111111111111111111111111111111111111";
export const BOB = "0x2222222222222222222222222222222222222222";
export const ORG_DRIVE = "org-drive";

export function accountOf(address: string, chainId = 1): AccountKey {
  const key = accountKeyFor({ address, chainId });
  if (!key) throw new Error("test address must be valid");
  return key;
}

type IndexDocument = ReturnType<
  typeof BillingPrivateIndex.utils.createDocument
>;

export function memoryReactor() {
  const drives = new Map<string, string[]>([[ORG_DRIVE, []]]);
  const indexes = new Map<string, { driveId: string; doc: IndexDocument }>();
  const remotes: { driveId: string; url: string | null }[] = [];
  const writes: string[] = [];
  /** Extra parents of a document, beyond the drive it was created in. */
  const extraParents = new Map<string, string[]>();
  let next = 0;
  /** Makes the index write number `call` (from 1) fail, as a rejected job would. */
  const failures = { executeIndexCall: null as number | null, calls: 0 };

  const port: PrivateStoragePort = {
    listRemotes: () => remotes,
    driveExists: (driveId) => Promise.resolve(drives.has(driveId)),
    listParents: (documentId) => {
      const own =
        indexes.get(documentId)?.driveId ??
        [...drives.entries()].find(([, ids]) => ids.includes(documentId))?.[0];
      return Promise.resolve([
        ...(own ? [own] : []),
        ...(extraParents.get(documentId) ?? []),
      ]);
    },
    createLocalDrive: () => {
      const id = `local-${++next}`;
      drives.set(id, []);
      writes.push(`drive:${id}`);
      return Promise.resolve(id);
    },
    addRemote: ({ driveId, graphqlEndpoint }) => {
      remotes.push({ driveId, url: graphqlEndpoint });
      return Promise.resolve();
    },
    removeRemote: ({ driveId, graphqlEndpoint }) => {
      remotes.splice(
        0,
        remotes.length,
        ...remotes.filter(
          (r) => r.driveId !== driveId || r.url !== graphqlEndpoint,
        ),
      );
      return Promise.resolve();
    },
    listInvoices: (driveId) =>
      Promise.resolve(
        (drives.get(driveId) ?? []).map((id) => ({ header: { id } }) as never),
      ),
    createInvoice: ({ driveId }) => {
      const invoices = drives.get(driveId);
      if (!invoices) return Promise.reject(new Error(`no drive ${driveId}`));
      const id = `invoice-${++next}`;
      invoices.push(id);
      writes.push(`invoice:${driveId}`);
      return Promise.resolve(id);
    },
    listPrivateIndexes: (inDrive) =>
      Promise.resolve(
        [...indexes.entries()]
          .filter(
            ([, { driveId }]) => driveId === inDrive && drives.has(driveId),
          )
          .map(([documentId, { driveId, doc }]): PrivateIndexEntry => ({
            driveId,
            documentId,
            state: doc.state.global,
          })),
      ),
    createPrivateIndex: (driveId) => {
      if (!drives.has(driveId)) {
        return Promise.reject(new Error(`no drive ${driveId}`));
      }
      const id = `index-${++next}`;
      indexes.set(id, {
        driveId,
        doc: BillingPrivateIndex.utils.createDocument(),
      });
      writes.push(`index:${driveId}`);
      return Promise.resolve(id);
    },
    executePrivateIndex: (documentId, actions) => {
      const entry = indexes.get(documentId);
      if (!entry) return Promise.reject(new Error(`no index ${documentId}`));
      failures.calls += 1;
      if (failures.executeIndexCall === failures.calls) {
        return Promise.reject(new Error("Job failed"));
      }
      for (const action of actions) {
        entry.doc = BillingPrivateIndex.reducer(entry.doc, action);
        const error = entry.doc.operations.global.at(-1)?.error;
        if (error) return Promise.reject(new PrivateIndexRefusedError(error));
      }
      writes.push(`index-ops:${entry.driveId}`);
      return Promise.resolve();
    },
  };

  /** Puts an index straight into a drive, as another device or host might. */
  function plantIndex(driveId: string, actions: PrivateIndexAction[]): string {
    if (!drives.has(driveId)) drives.set(driveId, []);
    const id = `planted-${++next}`;
    let doc = BillingPrivateIndex.utils.createDocument();
    for (const action of actions)
      doc = BillingPrivateIndex.reducer(doc, action);
    indexes.set(id, { driveId, doc });
    return id;
  }

  /**
   * An index this device created earlier: initialized for `account`, then
   * `then`, and anchored in this browser's storage.
   */
  function ownIndex(
    driveId: string,
    account: AccountKey,
    then: PrivateIndexAction[] = [],
    at = "2026-12-15T12:00:00.000Z",
  ): string {
    const id = plantIndex(driveId, [
      BillingPrivateIndex.actions.initializeIndex({ account, at }),
      ...then,
    ]);
    anchors.add(account, { documentId: id, driveId });
    return id;
  }

  function indexState(documentId: string) {
    const entry = indexes.get(documentId);
    if (!entry) throw new Error(`no index ${documentId}`);
    return entry.doc.state.global;
  }

  /** This browser's storage, where the device anchors live. */
  const storage = memoryStorage();
  const anchors = storageDeviceAnchors(storage);

  /** Another drive adds a relationship to the document, as a synced drive could. */
  function addParent(documentId: string, driveId: string): void {
    extraParents.set(documentId, [
      ...(extraParents.get(documentId) ?? []),
      driveId,
    ]);
  }

  /** Removes a sync remote outside Billing (Connect's drive settings). */
  function dropRemotes(driveId: string): void {
    remotes.splice(
      0,
      remotes.length,
      ...remotes.filter((r) => r.driveId !== driveId),
    );
  }

  return {
    port,
    anchors,
    storage,
    dropRemotes,
    addParent,
    drives,
    indexes,
    remotes,
    writes,
    failures,
    plantIndex,
    ownIndex,
    indexState,
  };
}

export type MemoryReactor = ReturnType<typeof memoryReactor>;

export const PERSONAL = {
  driveId: "personal-drive",
  name: "Alice private billing",
  url: "https://alice.example/d/personal-drive",
  origin: "https://alice.example",
  graphqlEndpoint: "https://alice.example/graphql",
  confirmedAt: "2026-12-15T12:00:00.000Z",
};

export const { actions: indexActions } = BillingPrivateIndex;

export function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map<string, string>(Object.entries(initial));
  return {
    items,
    get length() {
      return items.size;
    },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}
