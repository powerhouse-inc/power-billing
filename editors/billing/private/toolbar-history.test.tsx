import { act, Suspense } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  ToolbarRedoButton,
  ToolbarUndoButton,
} from "@powerhousedao/design-system/connect";
import {
  actions as invoiceActions,
  isInvoiceDocument,
} from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { ReactorBuilder, ReactorClientBuilder } from "@powerhousedao/reactor";
import {
  bindPHStoreToWindow,
  createPHStore,
  EditorDocumentProvider,
  PHStoreProvider,
} from "@powerhousedao/reactor-browser";
import { driveDocumentModelModule } from "@powerhousedao/shared/document-drive";
import { documentModels } from "../../../document-models/document-models.js";
import { createGuardedDraftQueue } from "./guards.js";
import { mountReact } from "./test-dom.js";

describe("real design-system toolbar Undo and Redo controls (M5)", () => {
  it("enables both real controls for a live reactor draft and routes clicks through the guarded queue", async () => {
    const module = await new ReactorClientBuilder()
      .withCreateSignaturePolicy("legacy")
      .withReactorBuilder(
        new ReactorBuilder().withDocumentModelSources([
          driveDocumentModelModule,
          ...documentModels,
        ] as never),
      )
      .buildModule();

    // Create a real draft, edit it twice, and undo once so BOTH undo and redo are available.
    const fresh = await module.client.read.newDocument("powerhouse/invoice", {
      name: "History draft",
    });
    const created = await module.client.write.create(fresh);
    await created.readable;
    const id = created.documentId;
    await (
      await module.client.write.execute(id, "main", [
        invoiceActions.editInvoice({ invoiceNo: "INV-1" }),
      ])
    ).readable;
    await (
      await module.client.write.execute(id, "main", [
        invoiceActions.editInvoice({ invoiceNo: "INV-2" }),
      ])
    ).readable;
    await (
      await module.client.write.undo(id, "global")
    ).readable;
    const doc = (await module.client.read.get(id)) as InvoiceDocument;
    const docPromise = Object.assign(Promise.resolve(doc), {
      status: "fulfilled" as const,
      value: doc,
    });
    const documentCache = {
      get: (targetId: string) => (targetId === id ? docPromise : undefined),
      subscribe: () => () => undefined,
    };
    const store = createPHStore({
      reactorClientModule: module,
      reactorClient: module.client,
      reactor: { read: module.client.read, write: module.client.write },
      documentCache,
    } as never);

    const dispatch = vi.fn();
    let problem: string | null = null;
    const queue = createGuardedDraftQueue(dispatch, () =>
      Promise.resolve(problem),
    );
    const ran: string[] = [];
    const errors: string[] = [];

    function Harness() {
      // test-dom installs globalThis.window right before rendering.
      bindPHStoreToWindow(store);
      return (
        <PHStoreProvider store={store}>
          <Suspense fallback={<div>loading</div>}>
            <EditorDocumentProvider document={doc} dispatch={queue.dispatch}>
              <ToolbarUndoButton
                document={doc}
                onClick={() =>
                  queue.run(
                    async () => {
                      await (
                        await module.client.write.undo(id, "global")
                      ).readable;
                      ran.push("undo");
                    },
                    (err) => errors.push(err.message),
                  )
                }
              />
              <ToolbarRedoButton
                document={doc}
                onClick={() =>
                  queue.run(
                    async () => {
                      await (
                        await module.client.write.redo(id, "global")
                      ).readable;
                      ran.push("redo");
                    },
                    (err) => errors.push(err.message),
                  )
                }
              />
            </EditorDocumentProvider>
          </Suspense>
        </PHStoreProvider>
      );
    }

    const tree = mountReact(<Harness />);

    try {
      for (let i = 0; i < 10; i += 1) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        const u = tree.container.findOne(
          (el) => el.getAttribute("aria-label") === "Undo",
        );
        const r = tree.container.findOne(
          (el) => el.getAttribute("aria-label") === "Redo",
        );
        if (u && r && !u.disabled && !r.disabled) break;
      }

      const undoBtn = tree.container.findOne(
        (el) => el.getAttribute("aria-label") === "Undo",
      );
      const redoBtn = tree.container.findOne(
        (el) => el.getAttribute("aria-label") === "Redo",
      );
      expect(undoBtn?.disabled).toBe(false);
      expect(redoBtn?.disabled).toBe(false);

      // Clicking Undo runs through the guarded queue and undoes INV-1 -> empty.
      await act(async () => {
        undoBtn?.click();
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      expect(ran).toEqual(["undo"]);
      const afterUndo = await module.client.read.get(id);
      expect(
        isInvoiceDocument(afterUndo) ? afterUndo.state.global.invoiceNo : null,
      ).toBe("");

      // Clicking Redo runs through the guarded queue and reapplies INV-1.
      await act(async () => {
        redoBtn?.click();
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      expect(ran).toEqual(["undo", "redo"]);
      const afterRedo = await module.client.read.get(id);
      expect(
        isInvoiceDocument(afterRedo) ? afterRedo.state.global.invoiceNo : null,
      ).toBe("INV-1");

      // Once checkWrite refuses, clicks are blocked and never call the reactor.
      problem = "Draft linked to another drive";
      await act(async () => {
        undoBtn?.click();
        redoBtn?.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(ran).toEqual(["undo", "redo"]);
      expect(errors).toEqual([
        "Draft linked to another drive",
        "Draft linked to another drive",
      ]);
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      tree.unmount();
    }
  }, 20_000);
});
