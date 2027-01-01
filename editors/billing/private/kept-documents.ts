/**
 * The private documents of this browser (ADR 0029): device-only drafts, the
 * contributor's profile and the private index, each whole with its history.
 *
 * They are kept in a database of their own that every tab of this browser
 * shares, never in Connect's: there each open tab holds the whole database in
 * memory and writes its own state back, so an older tab takes away what a
 * newer one saved. Here a change reads the stored document, applies itself and
 * stores the result in one step, with no other tab in between.
 */
import {
  Invoice,
  InvoiceV1,
} from "@powerhousedao/invoice/document-models/invoice";
import {
  capabilitiesFor,
  capabilitiesOf,
  garbageCollect,
  garbageCollectV2,
  generateActionId,
  redo as redoAction,
  requireStateReducer,
  sortOperations,
  undo as undoAction,
  undoRedoActions,
  undoRedoTargetsOf,
} from "document-model";
import type { Action, Operation, PHDocument } from "document-model";
import { ContributorProfile } from "./contributor-profile-model.js";
import { BillingPrivateIndex } from "./private-index-model.js";

/** How far a copy had come in Connect's own database when it was taken from there. */
export interface TakenOver {
  /** The number of changes it had. */
  revision: number;
  /** The id of the last one, so another history of the same length is not mistaken for it. */
  lastActionId: string | null;
}

export interface KeptEntry {
  document: PHDocument;
  takenOver?: TakenOver;
}

/** A deleted document leaves its id, so an older copy never brings it back. */
export type KeptRow = KeptEntry | { deleted: true };

/** Where the rows are. `change` runs alone among all tabs of this browser. */
export interface KeptBackend {
  read(ids: readonly string[]): Promise<(KeptRow | undefined)[]>;
  change(
    id: string,
    next: (row: KeptRow | undefined) => KeptRow | undefined,
  ): Promise<void>;
}

/** Tells the other tabs which document changed; null where there are none. */
export interface KeptSignal {
  send(id: string): void;
  listen(onChange: (id: string) => void): void;
}

/** An action that the document's own rules refused. */
export interface Refusal {
  action: Action;
  index: number;
  why: string;
}

export interface Applied {
  document: PHDocument;
  refused: Refusal[];
}

export interface KeptDocuments {
  rows(ids: readonly string[]): Promise<(KeptRow | undefined)[]>;
  /** The documents among `ids` that are kept here. */
  read(ids: readonly string[]): Promise<PHDocument[]>;
  /** Keeps a new document; false when its id was used before. */
  add(document: PHDocument, takenOver?: TakenOver): Promise<boolean>;
  /** Applies actions in the order given. A refused one is left out. */
  apply(id: string, actions: readonly Action[]): Promise<Applied>;
  undo(id: string): Promise<void>;
  redo(id: string): Promise<void>;
  /**
   * Adds what an older version of Billing, still open in another tab, changed
   * in Connect's copy since `from`. Does nothing when another tab did it first.
   */
  follow(
    id: string,
    from: TakenOver,
    operations: readonly Operation[],
    to: TakenOver,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  /** Called with the id of each changed document, in this tab or another. */
  subscribe(onChange: (id: string, document?: PHDocument) => void): () => void;
}

export const NOT_ON_DEVICE = "This draft is no longer on this device.";
export const NO_ROOM_ON_DEVICE =
  "This device has no room left, so your last change was not saved. Free some space and make the change again.";
export const NO_DEVICE_STORAGE =
  "This browser keeps nothing for this site, so your private drafts can't be kept here. Allow this site to store data, then reload.";

type Reducer = (document: PHDocument, action: Action) => PHDocument;

/** One reducer for each version of each private document. */
const REDUCERS = new Map<string, Reducer>(
  [Invoice, InvoiceV1, BillingPrivateIndex, ContributorProfile].map(
    (module) => [
      `${module.documentModel.global.id}@${module.version ?? 1}`,
      module.reducer as unknown as Reducer,
    ],
  ),
);

function reducerOf(document: PHDocument): Reducer {
  const key = `${document.header.documentType}@${document.state.document.version || 1}`;
  const reducer = REDUCERS.get(key);
  if (!reducer) throw new Error(`No rules for a private document of ${key}`);
  return reducer;
}

function rowsOf(document: PHDocument, scope: string): Operation[] {
  return sortOperations(document.operations[scope] ?? []);
}

/** The changes that count now: without the undone ones and their undo marks. */

type Reduced = { ok: true; document: PHDocument } | { ok: false; why: string };

function reduce(document: PHDocument, action: Action): Reduced {
  let next: PHDocument;
  try {
    next = reducerOf(document)(document, action);
  } catch (error) {
    return {
      ok: false,
      why: error instanceof Error ? error.message : String(error),
    };
  }
  const last = rowsOf(next, action.scope).at(-1);
  if (last?.error !== undefined) return { ok: false, why: last.error };
  return {
    ok: true,
    document: {
      ...next,
      header: {
        ...next.header,
        revision: {
          ...next.header.revision,
          [action.scope]: last ? last.index + 1 : 0,
        },
      },
    },
  };
}

function applyAll(document: PHDocument, actions: readonly Action[]): Applied {
  const refused: Refusal[] = [];
  let next = document;
  for (const [index, action] of actions.entries()) {
    const result = reduce(next, action);
    // A new change ends what could still be redone.
    if (result.ok) next = { ...result.document, clipboard: [] };
    else refused.push({ action, index, why: result.why });
  }
  return { document: next, refused };
}

const undoModel = (document: PHDocument) =>
  capabilitiesFor(document.header.protocolVersions) ?? capabilitiesOf(1);

/** The changes that count now: without the undone ones and their undo marks. */
function inEffect(document: PHDocument): Operation[] {
  const collect =
    undoModel(document).undo === "skip" ? garbageCollect : garbageCollectV2;
  return collect(rowsOf(document, "global")).filter(
    (operation) => operation.action.type !== "NOOP",
  );
}

function targetsOf(document: PHDocument) {
  return undoRedoTargetsOf(
    document,
    undoModel(document),
    "global",
    requireStateReducer(
      reducerOf(document) as never,
      document.header.documentType,
    ) as never,
  );
}

/** Whether the draft has a change to undo, and an undone one to redo. */
export function undoRedoOf(document: PHDocument): {
  canUndo: boolean;
  canRedo: boolean;
} {
  if (undoModel(document).undo === "retraction") {
    const { undoTarget, redoTarget } = targetsOf(document);
    return {
      canUndo: undoTarget !== undefined,
      canRedo: redoTarget !== undefined,
    };
  }
  return {
    canUndo: inEffect(document).length > 0,
    canRedo: document.clipboard.length > 0,
  };
}

function must(result: Reduced): PHDocument {
  if (!result.ok) throw new Error(result.why);
  return result.document;
}

function undone(document: PHDocument): PHDocument {
  const caps = undoModel(document);
  if (!undoRedoOf(document).canUndo) return document;
  switch (caps.undo) {
    case "noop-chain": {
      // This kind of history has no list of undone changes of its own.
      const last = inEffect(document).at(-1);
      return {
        ...must(reduce(document, undoAction(1, "global"))),
        clipboard: last ? [...document.clipboard, last] : document.clipboard,
      };
    }
    case "skip":
      return must(reduce(document, undoAction(1, "global")));
    default:
      return undoRedoActions(
        caps,
        "UNDO",
        "global",
        targetsOf(document),
      ).reduce((next, action) => must(reduce(next, action)), document);
  }
}

function redone(document: PHDocument): PHDocument {
  const caps = undoModel(document);
  if (!undoRedoOf(document).canRedo) return document;
  switch (caps.undo) {
    case "noop-chain": {
      const last = document.clipboard.at(-1);
      if (!last) return document;
      const again: Action = {
        id: generateActionId(),
        timestampUtcMs: new Date().toISOString(),
        type: last.action.type,
        input: last.action.input,
        scope: last.action.scope,
      };
      return {
        ...must(reduce(document, again)),
        clipboard: document.clipboard.slice(0, -1),
      };
    }
    case "skip":
      return must(reduce(document, redoAction(1, "global")));
    default:
      return undoRedoActions(
        caps,
        "REDO",
        "global",
        targetsOf(document),
      ).reduce((next, action) => must(reduce(next, action)), document);
  }
}

/** The same entry when its document stays as it is, so nothing is written. */
const to =
  (next: (document: PHDocument) => PHDocument) =>
  (entry: KeptEntry): KeptEntry => {
    const document = next(entry.document);
    return document === entry.document ? entry : { ...entry, document };
  };

const isKept = (row: KeptRow | undefined): row is KeptEntry =>
  row !== undefined && "document" in row;

const sameTakeOver = (a: TakenOver | undefined, b: TakenOver) =>
  a?.revision === b.revision && a.lastActionId === b.lastActionId;

export function createKeptDocuments(
  backend: KeptBackend,
  signal: KeptSignal | null = null,
): KeptDocuments {
  const listeners = new Set<(id: string, document?: PHDocument) => void>();
  const tell = (id: string, document?: PHDocument) => {
    for (const listener of listeners) listener(id, document);
  };
  signal?.listen((id) => tell(id));

  /** Changes a document that is here, and tells everybody who shows it. */
  async function change(
    id: string,
    next: (entry: KeptEntry) => KeptEntry,
  ): Promise<PHDocument> {
    let stored: KeptEntry | null = null;
    let same = false;
    await backend.change(id, (row) => {
      if (!isKept(row)) throw new Error(NOT_ON_DEVICE);
      stored = next(row);
      same = stored === row;
      return stored;
    });
    const { document } = stored as unknown as KeptEntry;
    if (!same) {
      tell(id, document);
      signal?.send(id);
    }
    return document;
  }

  return {
    rows: (ids) => backend.read(ids),

    async read(ids) {
      return (await backend.read(ids)).flatMap((row) =>
        isKept(row) ? [row.document] : [],
      );
    },

    async add(document, takenOver) {
      const { id } = document.header;
      let added = false;
      await backend.change(id, (row) => {
        added = row === undefined;
        return added ? { document, ...(takenOver ? { takenOver } : {}) } : row;
      });
      if (added) {
        tell(id, document);
        signal?.send(id);
      }
      return added;
    },

    async apply(id, actions) {
      let refused: Refusal[] = [];
      const document = await change(
        id,
        to((before) => {
          const applied = applyAll(before, actions);
          refused = applied.refused;
          return applied.document;
        }),
      );
      return { document, refused };
    },

    undo: async (id) => void (await change(id, to(undone))),
    redo: async (id) => void (await change(id, to(redone))),

    async follow(id, from, operations, to) {
      await change(id, (entry) => {
        if (!sameTakeOver(entry.takenOver, from)) return entry;
        const document = operations.reduce(
          (next, operation) =>
            operation.skip > 0
              ? undone(next)
              : applyAll(next, [operation.action]).document,
          entry.document,
        );
        return { document, takenOver: to };
      });
    },

    async remove(id) {
      await backend.change(id, () => ({ deleted: true }));
      tell(id);
      signal?.send(id);
    },

    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
}

/** Connect's "Clear Storage" deletes databases by words this name must not hold. */
export const KEPT_DATABASE = "ph-billing:private-documents:v1";
const STORE = "documents";

function plainStorageError(error: unknown): unknown {
  return (error as { name?: unknown } | null)?.name === "QuotaExceededError"
    ? new Error(NO_ROOM_ON_DEVICE)
    : (error ?? new Error(NO_DEVICE_STORAGE));
}

export function indexedDbKeptBackend(
  factory: IDBFactory | undefined = (globalThis as { indexedDB?: IDBFactory })
    .indexedDB,
): KeptBackend {
  let opened: Promise<IDBDatabase> | null = null;
  const open = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (!factory) throw new Error(NO_DEVICE_STORAGE);
      const request = factory.open(KEPT_DATABASE, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => {
        const db = request.result;
        // The browser closes it when the site's data is cleared.
        db.onclose = () => (opened = null);
        db.onversionchange = () => {
          db.close();
          opened = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(plainStorageError(request.error));
    }).catch((error: unknown) => {
      opened = null;
      throw error;
    }));

  return {
    async read(ids) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, "readonly");
        const store = transaction.objectStore(STORE);
        const requests = ids.map(
          (id) => store.get(id) as IDBRequest<KeptRow | undefined>,
        );
        transaction.oncomplete = () =>
          resolve(requests.map((request) => request.result));
        transaction.onabort = () =>
          reject(plainStorageError(transaction.error));
      });
    },

    async change(id, next) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, "readwrite");
        const store = transaction.objectStore(STORE);
        let refused: unknown;
        const request = store.get(id) as IDBRequest<KeptRow | undefined>;
        request.onsuccess = () => {
          try {
            const row = next(request.result);
            if (row !== undefined && row !== request.result) store.put(row, id);
          } catch (error) {
            refused = error;
            transaction.abort();
          }
        };
        transaction.oncomplete = () => resolve();
        transaction.onabort = () =>
          reject(plainStorageError(refused ?? transaction.error));
      });
    },
  };
}

function tabSignal(): KeptSignal | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const channel = new BroadcastChannel(KEPT_DATABASE);
  return {
    send: (id) => channel.postMessage(id),
    listen(onChange) {
      channel.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (typeof data === "string") onChange(data);
      };
    },
  };
}

let ofThisBrowser: KeptDocuments | null = null;

/** So that the browser doesn't clear them when the disk is full. It may refuse. */
function askToStay(): void {
  const { storage } = navigator as Partial<Navigator>;
  void storage
    ?.persisted?.()
    .then((isLasting) => isLasting || storage.persist())
    .catch(() => undefined);
}

/** The private documents of this browser; one and the same for the whole page. */
export function browserKeptDocuments(): KeptDocuments {
  if (!ofThisBrowser) {
    const kept = createKeptDocuments(indexedDbKeptBackend(), tabSignal());
    ofThisBrowser = {
      ...kept,
      add: (document, takenOver) => {
        askToStay();
        return kept.add(document, takenOver);
      },
    };
  }
  return ofThisBrowser;
}
