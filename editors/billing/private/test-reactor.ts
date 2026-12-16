/**
 * Test double of Connect's local reactor for the private space: drives (the
 * personal drive, old device drives), loose documents in no drive (ADR 0021),
 * invoices, Billing Private Index and Contributor Profile documents reduced
 * with the real models, relationships, and sync remotes, plus this browser's
 * device anchors. Every write is logged in `writes`. `real-reactor.test.ts`
 * runs the same flows on a real reactor.
 */
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { deviceAnchorKey, storageDeviceAnchors } from "./device-anchor.js";
import {
  ContributorProfile,
  ContributorProfileRefusedError,
} from "./contributor-profile-model.js";
import type {
  ContributorProfileAction,
  ContributorProfileEntry,
} from "./contributor-profile-model.js";
import {
  BillingPrivateIndex,
  PrivateIndexRefusedError,
} from "./private-index-model.js";
import type { PrivateIndexAction } from "./private-index-model.js";
import { accountKeyFor } from "./registry.js";
import type { AccountKey } from "./registry.js";
import type { DriveNode, PrivateStoragePort } from "./workspace.js";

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
type ProfileDocument = ReturnType<
  typeof ContributorProfile.utils.createDocument
>;

/** A stored document: `driveId` is the drive whose "child" link it has, or null. */
interface Stored<TDoc> {
  driveId: string | null;
  doc: TDoc;
}

export function memoryReactor() {
  const drives = new Map<string, { extra: DriveNode[] }>([
    [ORG_DRIVE, { extra: [] }],
  ]);
  const deletedDrives = new Set<string>();
  const indexes = new Map<string, Stored<IndexDocument>>();
  const invoices = new Map<string, Stored<InvoiceDocument>>();
  const profiles = new Map<string, Stored<ProfileDocument>>();
  const remotes: { driveId: string; url: string | null }[] = [];
  const writes: string[] = [];
  /** Extra parents of a document, beyond the drive it was created in. */
  const extraParents = new Map<string, string[]>();
  let next = 0;
  /** Makes the index write number `call` (from 1) fail, as a rejected job would. */
  const failures = {
    executeIndexCall: null as number | null,
    calls: 0,
    deleteDrive: false,
  };

  const where = (driveId: string | null) => driveId ?? "loose";
  const stored = (id: string) =>
    indexes.get(id) ?? invoices.get(id) ?? profiles.get(id);
  const inDrive = <T>(map: Map<string, Stored<T>>, driveId: string) =>
    [...map.entries()].filter(
      ([, entry]) => entry.driveId === driveId && drives.has(driveId),
    );

  const port: PrivateStoragePort = {
    listRemotes: () => remotes,
    driveExists: (driveId) => Promise.resolve(drives.has(driveId)),
    listParents: (documentId) => {
      // A deleted drive keeps its "child" links until they are removed, as
      // the real reactor's relationship index does.
      const own = stored(documentId)?.driveId;
      return Promise.resolve([
        ...(own ? [own] : []),
        ...(extraParents.get(documentId) ?? []),
      ]);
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
      Promise.resolve(inDrive(invoices, driveId).map(([, { doc }]) => doc)),
    readInvoices: (ids) =>
      Promise.resolve(
        ids.flatMap((id) => {
          const entry = invoices.get(id);
          return entry ? [entry.doc] : [];
        }),
      ),
    createInvoice: async ({ driveId, name, issuer, currency, beforeStore }) => {
      if (driveId !== null && !drives.has(driveId))
        throw new Error(`no drive ${driveId}`);
      const base = createInvoiceDocument(
        issuer || currency
          ? {
              global: {
                ...(issuer ? { issuer } : {}),
                ...(currency ? { currency } : {}),
              },
            }
          : undefined,
      );
      const doc: InvoiceDocument = {
        ...base,
        header: { ...base.header, name },
      };
      const id = doc.header.id;
      if (driveId === null) await beforeStore?.(id);
      invoices.set(id, { driveId, doc });
      writes.push(`invoice:${where(driveId)}`);
      return id;
    },
    readPrivateIndex: (documentId) => {
      const entry = indexes.get(documentId);
      return Promise.resolve(
        entry ? { documentId, state: entry.doc.state.global } : null,
      );
    },
    createPrivateIndex: () => {
      const id = `index-${++next}`;
      indexes.set(id, {
        driveId: null,
        doc: BillingPrivateIndex.utils.createDocument(),
      });
      writes.push("index:loose");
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
      writes.push(`index-ops:${where(entry.driveId)}`);
      return Promise.resolve();
    },
    listProfiles: (driveId) =>
      Promise.resolve(
        inDrive(profiles, driveId).map(
          ([documentId, { doc }]): ContributorProfileEntry => ({
            driveId,
            documentId,
            state: doc.state.global,
          }),
        ),
      ),
    readProfiles: (ids) =>
      Promise.resolve(
        ids.flatMap((documentId): ContributorProfileEntry[] => {
          const entry = profiles.get(documentId);
          return entry
            ? [{ driveId: null, documentId, state: entry.doc.state.global }]
            : [];
        }),
      ),
    createProfile: async ({ driveId, beforeStore }) => {
      if (driveId !== null && !drives.has(driveId)) {
        throw new Error(`no drive ${driveId}`);
      }
      const id = `profile-${++next}`;
      if (driveId === null) await beforeStore?.(id);
      profiles.set(id, {
        driveId,
        doc: ContributorProfile.utils.createDocument(),
      });
      writes.push(`profile:${where(driveId)}`);
      return id;
    },
    executeProfile: (
      documentId,
      actions: readonly ContributorProfileAction[],
    ) => {
      const entry = profiles.get(documentId);
      if (!entry) return Promise.reject(new Error(`no profile ${documentId}`));
      for (const action of actions) {
        entry.doc = ContributorProfile.reducer(entry.doc, action);
        const error = entry.doc.operations.global.at(-1)?.error;
        if (error) {
          return Promise.reject(new ContributorProfileRefusedError(error));
        }
      }
      writes.push(`profile-ops:${where(entry.driveId)}`);
      return Promise.resolve();
    },
    listDriveNodes: (driveId) => {
      const files = (
        [
          [invoices, "powerhouse/invoice"],
          [profiles, "billing/contributor-profile"],
          [indexes, "billing/private-index"],
        ] as const
      ).flatMap(([map, documentType]) =>
        (
          [...(map as Map<string, Stored<unknown>>).entries()] as [
            string,
            Stored<unknown>,
          ][]
        )
          .filter(([, entry]) => entry.driveId === driveId)
          .map(([id]): DriveNode => ({ id, kind: "file", documentType })),
      );
      return Promise.resolve([...files, ...(drives.get(driveId)?.extra ?? [])]);
    },
    listChildren: (driveId) =>
      Promise.resolve(
        [...indexes.entries(), ...invoices.entries(), ...profiles.entries()]
          .filter(([, entry]) => entry.driveId === driveId)
          .map(([id]) => id),
      ),
    detachChild: (driveId, documentId) => {
      const entry = stored(documentId);
      if (entry?.driveId === driveId) entry.driveId = null;
      writes.push(`detach:${driveId}`);
      return Promise.resolve();
    },
    deleteDrive: (driveId) => {
      if (failures.deleteDrive) return Promise.reject(new Error("Job failed"));
      if (!drives.has(driveId)) {
        return Promise.reject(new Error(`Document ${driveId} was deleted`));
      }
      drives.delete(driveId);
      deletedDrives.add(driveId);
      writes.push(`delete-drive:${driveId}`);
      return Promise.resolve();
    },
  };

  function plantProfile(
    driveId: string | null,
    actions: ContributorProfileAction[],
  ): string {
    if (driveId !== null && !drives.has(driveId)) {
      drives.set(driveId, { extra: [] });
    }
    const id = `planted-profile-${++next}`;
    let doc = ContributorProfile.utils.createDocument();
    for (const action of actions) {
      doc = ContributorProfile.reducer(doc, action);
    }
    profiles.set(id, { driveId, doc });
    return id;
  }

  /** Puts an invoice straight into a drive (or loose), as old code or sync might. */
  function plantInvoice(driveId: string | null, name = "Planted"): string {
    if (driveId !== null && !drives.has(driveId)) {
      drives.set(driveId, { extra: [] });
    }
    const base = createInvoiceDocument();
    const doc: InvoiceDocument = { ...base, header: { ...base.header, name } };
    invoices.set(doc.header.id, { driveId, doc });
    return doc.header.id;
  }

  /** Puts an index straight into a drive (or loose), as another device or host might. */
  function plantIndex(
    driveId: string | null,
    actions: PrivateIndexAction[],
  ): string {
    if (driveId !== null && !drives.has(driveId)) {
      drives.set(driveId, { extra: [] });
    }
    const id = `planted-${++next}`;
    let doc = BillingPrivateIndex.utils.createDocument();
    for (const action of actions)
      doc = BillingPrivateIndex.reducer(doc, action);
    indexes.set(id, { driveId, doc });
    return id;
  }

  /**
   * An index this device created earlier: initialized for `account`, then
   * `then`, and anchored in this browser's storage. With a drive, it is an
   * index the code before ADR 0021 made in a device-only drive, anchored
   * under the v1 key as that code did.
   */
  function ownIndex(
    driveId: string | null,
    account: AccountKey,
    then: PrivateIndexAction[] = [],
    at = "2026-12-15T12:00:00.000Z",
  ): string {
    const id = plantIndex(driveId, [
      BillingPrivateIndex.actions.initializeIndex({ account, at }),
      ...then,
    ]);
    if (driveId === null) {
      anchors.add(account, { documentId: id, driveId: null });
    } else {
      const key = deviceAnchorKey(account);
      const known = JSON.parse(storage.getItem(key) ?? "[]") as unknown[];
      storage.setItem(
        key,
        JSON.stringify([...known, { documentId: id, driveId }]),
      );
    }
    return id;
  }

  /**
   * A device-only drafts drive as the code before ADR 0021 left it: its
   * anchored index, `drafts` invoices and, when asked, a profile.
   */
  function oldDeviceDrive(
    account: AccountKey,
    {
      driveId = `old-drive-${++next}`,
      drafts = 1,
      profile = false,
      then = [],
    }: {
      driveId?: string;
      drafts?: number;
      profile?: boolean;
      then?: PrivateIndexAction[];
    } = {},
  ) {
    drives.set(driveId, { extra: [] });
    const indexId = ownIndex(driveId, account, then);
    const draftIds = Array.from({ length: drafts }, (_, i) =>
      plantInvoice(driveId, `Old draft ${i + 1}`),
    );
    const profileId = profile
      ? plantProfile(driveId, [
          ContributorProfile.actions.saveProfile({
            name: "Old Alice",
            currency: "EUR",
            at: "2026-12-15T12:00:00.000Z",
          }),
        ])
      : null;
    return { driveId, indexId, draftIds, profileId };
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

  function removeParent(documentId: string, driveId: string): void {
    extraParents.set(
      documentId,
      (extraParents.get(documentId) ?? []).filter((id) => id !== driveId),
    );
  }

  /** Removes a sync remote outside Billing (Connect's drive settings). */
  function dropRemotes(driveId: string): void {
    remotes.splice(
      0,
      remotes.length,
      ...remotes.filter((r) => r.driveId !== driveId),
    );
  }

  /** Every drive this reactor holds, the organization drive included. */
  function driveIds(): string[] {
    return [...drives.keys()];
  }

  return {
    port,
    anchors,
    storage,
    dropRemotes,
    addParent,
    removeParent,
    drives,
    deletedDrives,
    driveIds,
    indexes,
    invoices,
    profiles,
    remotes,
    writes,
    failures,
    plantIndex,
    plantInvoice,
    ownIndex,
    oldDeviceDrive,
    indexState,
    plantProfile,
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
