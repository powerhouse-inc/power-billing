/**
 * Connect's real document bar, as the invoice form brings it, on a draft that
 * only this device has (ADR 0029).
 */
import { DocumentToolbar } from "@powerhousedao/design-system/connect";
import {
  actions as invoiceActions,
  createInvoiceDocument,
} from "@powerhousedao/invoice/document-models/invoice";
import {
  createPHStore,
  EditorDocumentProvider,
  PHStoreProvider,
  useDocumentById,
  usePHStore,
} from "@powerhousedao/reactor-browser";
import { IDBFactory } from "fake-indexeddb";
import { act, Suspense, useEffect } from "react";
import type { PHDocument } from "document-model";
import { describe, expect, it, vi } from "vitest";
import { createKeptDocuments, indexedDbKeptBackend } from "./kept-documents.js";
import { KeptDraftStore } from "./KeptDraftStore.js";
import { mountReact } from "./test-dom.js";

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

describe("the form's own document bar on a draft of this device (ADR 0029)", () => {
  it("finds the draft without Connect, follows its changes, and leaves the rest to Connect", async () => {
    const kept = createKeptDocuments(indexedDbKeptBackend(new IDBFactory()));
    const draft = createInvoiceDocument();
    const other = createInvoiceDocument();
    const { id } = draft.header;
    await kept.add(draft);
    const asked: string[] = [];
    const found = Object.assign(Promise.resolve(other), {
      status: "fulfilled" as const,
      value: other,
    });
    const connect = createPHStore({
      documentCache: {
        get: (one: string) => {
          asked.push(one);
          return one === other.header.id
            ? found
            : Promise.reject(new Error(`Document not found: ${one}`));
        },
        getBatch: () => Promise.resolve([]),
        subscribe: () => () => undefined,
      },
    } as never);

    let seen: unknown[] = [];
    function Reader() {
      const [mine] = useDocumentById(id);
      const [theirs] = useDocumentById(other.header.id);
      const store = usePHStore() as { selectedNodeId?: string } | undefined;
      useEffect(() => {
        seen = [
          mine?.header.revision.global,
          theirs?.header.id,
          store?.selectedNodeId,
        ];
      });
      return <DocumentToolbar />;
    }
    const view = (document: PHDocument) => (
      <PHStoreProvider store={connect}>
        <EditorDocumentProvider document={document} dispatch={vi.fn()}>
          <Suspense fallback={<p>loading</p>}>
            <KeptDraftStore document={document}>
              <Reader />
            </KeptDraftStore>
          </Suspense>
        </EditorDocumentProvider>
      </PHStoreProvider>
    );
    const tree = mountReact(view(draft));
    try {
      await settle();
      const undo = () =>
        tree.container.findOne(
          (el) => el.getAttribute("aria-label") === "Undo",
        );
      expect(undo()).not.toBeNull();
      expect(seen.slice(0, 2)).toEqual([0, other.header.id]);

      const { document } = await kept.apply(id, [
        invoiceActions.editInvoice({ invoiceNo: "INV-1" }),
      ]);
      (connect as { selectedNodeId?: string }).selectedNodeId = "node-1";
      tree.rerender(view(document));
      await settle();
      tree.rerender(view(document));
      expect(seen).toEqual([1, other.header.id, "node-1"]);
      expect(asked).not.toContain(id);
    } finally {
      tree.unmount();
    }
  });
});
