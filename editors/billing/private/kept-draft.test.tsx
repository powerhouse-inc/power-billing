/**
 * One draft of this device as the editor uses it, with two tabs on the same
 * storage (ADR 0029).
 */
import { actions as invoiceActions } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { IDBFactory } from "fake-indexeddb";
import { act, useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as KeptDocumentsModule from "./kept-documents.js";
import { useKeptDraft } from "./kept-draft.js";
import type { KeptDraft } from "./kept-draft.js";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";

const tabs = vi.hoisted(() => ({
  here: null as KeptDocumentsModule.KeptDocuments | null,
}));

vi.mock("./kept-documents.js", async (importOriginal) => ({
  ...(await importOriginal<typeof KeptDocumentsModule>()),
  browserKeptDocuments: () => tabs.here,
}));

/** Two tabs: the same rows, and each hears what the other changed. */
async function twoTabs() {
  const { createKeptDocuments, indexedDbKeptBackend } =
    await import("./kept-documents.js");
  const factory = new IDBFactory();
  const ears = new Set<(id: string) => void>();
  const tab = () => {
    let own: ((id: string) => void) | null = null;
    return createKeptDocuments(indexedDbKeptBackend(factory), {
      send: (id) => {
        for (const ear of ears) if (ear !== own) ear(id);
      },
      listen: (ear) => {
        own = ear;
        ears.add(ear);
      },
    });
  };
  tabs.here = tab();
  return { here: tabs.here, other: tab() };
}

async function newDraft(kept: KeptDocumentsModule.KeptDocuments) {
  const { createInvoiceDocument } =
    await import("@powerhousedao/invoice/document-models/invoice");
  const document = createInvoiceDocument();
  await kept.add(document);
  return document.header.id;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

describe("a draft of this device in the editor (ADR 0029)", () => {
  let mounted: MountedTree | null = null;
  let seen: KeptDraft | null = null;

  function Draft({ id }: { id: string }) {
    const draft = useKeptDraft(id);
    useEffect(() => {
      seen = draft;
    });
    return null;
  }

  const stateNow = () =>
    (seen?.document as InvoiceDocument | undefined)?.state.global;
  const numberNow = () => stateNow()?.invoiceNo;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    seen = null;
  });

  it("shows what this tab and another tab change, and loses neither", async () => {
    const { here, other } = await twoTabs();
    const id = await newDraft(here);
    mounted = mountReact(<Draft id={id} />);
    expect(seen?.document).toBeUndefined();
    await settle();

    seen?.dispatch(invoiceActions.editInvoice({ invoiceNo: "HERE-1" }));
    await settle();
    expect(numberNow()).toBe("HERE-1");

    await other.apply(id, [invoiceActions.editInvoice({ notes: "There" })]);
    await settle();
    expect(stateNow()).toMatchObject({
      invoiceNo: "HERE-1",
      notes: "There",
    });

    await other.remove(id);
    await settle();
    expect(seen?.document).toBeNull();
  });

  it("says when a change could not be saved, and no longer once one is", async () => {
    const { here } = await twoTabs();
    const id = await newDraft(here);
    mounted = mountReact(<Draft id={id} />);
    await settle();
    const full = vi
      .spyOn(here, "apply")
      .mockRejectedValueOnce(new Error("There is no room left."));
    const onErrors = vi.fn();
    seen?.dispatch(invoiceActions.editInvoice({ invoiceNo: "LOST" }), onErrors);
    await settle();
    expect(seen?.problem).toContain("There is no room left.");
    expect(onErrors).toHaveBeenCalledTimes(1);
    expect(numberNow()).not.toBe("LOST");

    full.mockRestore();
    seen?.dispatch(invoiceActions.editInvoice({ invoiceNo: "SAVED" }));
    await settle();
    expect(seen?.problem).toBeNull();
    expect(numberNow()).toBe("SAVED");
  });
});
