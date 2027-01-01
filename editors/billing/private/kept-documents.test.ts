/**
 * The private documents in this browser's storage (ADR 0029), on a real
 * IndexedDB implementation, with two tabs on one database.
 */
import { IDBFactory } from "fake-indexeddb";
import {
  editInvoice,
  reducer,
  utils,
} from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { baseLoadFromInput, createZip } from "document-model";
import type { PHDocument } from "document-model";
import { describe, expect, it } from "vitest";
import {
  createKeptDocuments,
  indexedDbKeptBackend,
  KEPT_DATABASE,
  NO_DEVICE_STORAGE,
  NO_ROOM_ON_DEVICE,
  NOT_ON_DEVICE,
  undoRedoOf,
} from "./kept-documents.js";
import type { KeptSignal } from "./kept-documents.js";

/** What a BroadcastChannel does: each tab hears the others, never itself. */
function signals() {
  const heard: ((id: string) => void)[] = [];
  return (): KeptSignal => {
    let own: ((id: string) => void) | null = null;
    return {
      send: (id) => {
        for (const listener of heard) if (listener !== own) listener(id);
      },
      listen: (onChange) => {
        own = onChange;
        heard.push(onChange);
      },
    };
  };
}

function browser() {
  const factory = new IDBFactory();
  const signal = signals();
  return {
    factory,
    tab: () => createKeptDocuments(indexedDbKeptBackend(factory), signal()),
  };
}

const number = (invoiceNo: string) => editInvoice({ invoiceNo });
const newDraft = () => utils.createDocument();
const numberOf = (document: PHDocument | undefined) =>
  (document as InvoiceDocument | undefined)?.state.global.invoiceNo;

describe("private documents in this browser", () => {
  it("keeps what two open tabs save, whichever tab saves last", async () => {
    const { tab } = browser();
    const [older, newer] = [tab(), tab()];
    const first = newDraft();
    await older.add(first);
    await older.read([first.header.id]);

    // The newer tab makes a draft that the older one never read.
    const second = newDraft();
    await newer.add(second);
    await newer.apply(second.header.id, [number("2")]);
    await older.apply(first.header.id, [number("1")]);

    for (const reader of [older, newer, tab()]) {
      const found = await reader.read([first.header.id, second.header.id]);
      expect(found.map(numberOf)).toEqual(["1", "2"]);
    }
  });

  it("adds the changes of two tabs to one draft, and tells each about the other's", async () => {
    const { tab } = browser();
    const [one, two] = [tab(), tab()];
    const draft = newDraft();
    const { id } = draft.header;
    await one.add(draft);
    const heard: string[] = [];
    two.subscribe((changed) => heard.push(changed));

    await Promise.all([
      one.apply(id, [number("A-1")]),
      two.apply(id, [editInvoice({ currency: "EUR" })]),
      one.apply(id, [editInvoice({ notes: "From the first tab" })]),
    ]);

    const [kept] = (await two.read([id])) as InvoiceDocument[];
    expect(kept?.state.global).toMatchObject({
      invoiceNo: "A-1",
      currency: "EUR",
      notes: "From the first tab",
    });
    expect(kept?.operations.global.map(({ index }) => index)).toEqual([
      0, 1, 2,
    ]);
    expect(kept?.header.revision.global).toBe(3);
    expect(heard.filter((changed) => changed === id).length).toBe(3);
  });

  it("undoes and redoes, also in another tab, until something new is changed", async () => {
    const { tab } = browser();
    const [one, two] = [tab(), tab()];
    const draft = newDraft();
    const { id } = draft.header;
    await one.add(draft);
    const now = async () => (await one.read([id]))[0]!;
    expect(undoRedoOf(await now())).toEqual({ canUndo: false, canRedo: false });

    await one.apply(id, [number("1"), number("2"), number("3")]);
    await one.undo(id);
    await two.undo(id);
    expect(numberOf(await now())).toBe("1");
    expect(undoRedoOf(await now())).toEqual({ canUndo: true, canRedo: true });
    await one.redo(id);
    expect(numberOf(await now())).toBe("2");
    await two.redo(id);
    expect(numberOf(await now())).toBe("3");
    expect(undoRedoOf(await now()).canRedo).toBe(false);

    await one.undo(id);
    await one.apply(id, [number("4")]);
    expect(undoRedoOf(await now()).canRedo).toBe(false);
    await one.undo(id);
    await one.undo(id);
    await one.undo(id);
    expect(numberOf(await now())).toBe("");
    // Nothing is left to undo: pressing it again changes nothing.
    const before = await now();
    await one.undo(id);
    expect(await now()).toEqual(before);
  });

  it("leaves out an action the draft's rules refuse, and keeps the others", async () => {
    const { tab } = browser();
    const kept = tab();
    const draft = newDraft();
    const { id } = draft.header;
    await kept.add(draft);
    const wrong = {
      ...editInvoice({ invoiceNo: "x" }),
      type: "DELETE_LINE_ITEM",
      input: { id: "no-such-item" },
    };
    const { document, refused } = await kept.apply(id, [
      number("1"),
      { ...wrong, input: { wrong: true } },
      editInvoice({ notes: "after" }),
    ]);
    expect(refused.map(({ index }) => index)).toEqual([1]);
    expect(document.operations.global?.length).toBe(2);
    expect((document as InvoiceDocument).state.global.notes).toBe("after");
  });

  it("never brings a deleted draft back, and refuses to change it", async () => {
    const { tab } = browser();
    const [one, two] = [tab(), tab()];
    const draft = newDraft();
    const { id } = draft.header;
    await one.add(draft);
    await two.remove(id);
    expect(await one.read([id])).toEqual([]);
    expect(await one.add(draft)).toBe(false);
    await expect(one.apply(id, [number("1")])).rejects.toThrow(NOT_ON_DEVICE);
  });

  it("says so when the device has no room, and keeps the draft as it was", async () => {
    const { factory, tab } = browser();
    const kept = tab();
    const draft = newDraft();
    const { id } = draft.header;
    await kept.add(draft);
    await kept.apply(id, [number("1")]);

    const full = {
      open: (name: string, version: number) => {
        const request = factory.open(name, version);
        request.addEventListener("success", () => {
          const db = request.result;
          const transaction = db.transaction.bind(db);
          db.transaction = ((...args: Parameters<typeof transaction>) => {
            const opened = transaction(...args);
            const store = opened.objectStore.bind(opened);
            opened.objectStore = (of) => {
              const found = store(of);
              found.put = () => {
                throw new DOMException("", "QuotaExceededError");
              };
              return found;
            };
            return opened;
          }) as typeof db.transaction;
        });
        return request;
      },
    } as unknown as IDBFactory;
    const inFullBrowser = createKeptDocuments(indexedDbKeptBackend(full));
    await expect(inFullBrowser.apply(id, [number("2")])).rejects.toThrow(
      NO_ROOM_ON_DEVICE,
    );
    expect(numberOf((await kept.read([id]))[0])).toBe("1");
  });

  it("says so in a browser that keeps nothing", async () => {
    const nowhere = createKeptDocuments(indexedDbKeptBackend(undefined));
    await expect(nowhere.read(["x"])).rejects.toThrow(NO_DEVICE_STORAGE);
  });

  it("gives a draft whose file holds the same invoice and its history", async () => {
    const { tab } = browser();
    const kept = tab();
    const draft = newDraft();
    const { id } = draft.header;
    await kept.add(draft);
    await kept.apply(id, [number("1"), number("2"), number("3")]);
    await kept.undo(id);
    const [document] = (await kept.read([id])) as InvoiceDocument[];
    const file = await createZip(document!);
    const opened = (await baseLoadFromInput(
      file as never,
      reducer as never,
    )) as unknown as InvoiceDocument;
    expect(opened.state.global).toEqual(document!.state.global);
    expect(opened.state.global.invoiceNo).toBe("2");
  });

  it("has a name that Connect's own clean-up passes over", () => {
    expect(KEPT_DATABASE).not.toMatch(/pglite|reactor/i);
  });
});
