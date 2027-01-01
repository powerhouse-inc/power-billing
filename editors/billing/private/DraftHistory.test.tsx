/**
 * The history of changes of a private draft (ticket 43), with the real
 * design-system RevisionHistory fed by the storage that keeps the drafts of
 * this device: no test double between the view and the storage.
 */
import { actions as invoiceActions } from "@powerhousedao/invoice/document-models/invoice";
import type { Operation, PHDocument } from "document-model";
import { IDBFactory } from "fake-indexeddb";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftHistory } from "./DraftHistory.js";
import { installEditorNetworkGuard } from "./guards.js";
import type { GuardTarget } from "./guards.js";
import { createKeptDocuments, indexedDbKeptBackend } from "./kept-documents.js";
import { createPrivatePort } from "./private-port.js";
import type { ConnectPort } from "./connect-port.js";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";

const kept = createKeptDocuments(indexedDbKeptBackend(new IDBFactory()));
const port = createPrivatePort(
  {
    find: () => Promise.resolve([]),
    listParents: () => Promise.resolve([]),
  } as unknown as ConnectPort,
  kept,
);

const draftNow = async (id: string): Promise<PHDocument> => {
  const [document] = await kept.read([id]);
  if (!document) throw new Error("the draft is gone");
  return document;
};

/** A draft kept on this device only, with two edits. */
async function deviceDraft(): Promise<string> {
  const id = await port.createInvoice({
    driveId: null,
    name: "History draft",
  });
  for (const invoiceNo of ["INV-1", "INV-2"]) {
    await kept.apply(id, [invoiceActions.editInvoice({ invoiceNo })]);
  }
  return id;
}

/** Every request the page makes, and the ones that got past the guard. */
function watchNetwork() {
  const attempted: string[] = [];
  const sent: string[] = [];
  const target: GuardTarget = {
    location: { href: "https://connect.example/d/billing" },
    fetch: (input: RequestInfo | URL) => {
      sent.push(String(input instanceof Request ? input.url : input));
      return Promise.reject(new Error("no network in this test"));
    },
  };
  const release = installEditorNetworkGuard(target);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    attempted.push(String(input instanceof Request ? input.url : input));
    return target.fetch(input, init);
  });
  return { attempted, sent, release };
}

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe("the history of changes of a private draft (ticket 43)", () => {
  let mounted: MountedTree | null = null;
  let releaseNetwork: (() => void) | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    releaseNetwork?.();
    releaseNetwork = null;
    vi.unstubAllGlobals();
  });

  it("shows the draft's own operations, newest first, and follows an edit and an undo, with no network call", async () => {
    const network = watchNetwork();
    releaseNetwork = network.release;
    const id = await deviceDraft();
    const reads: string[] = [];
    const readHistory = (scope: string) => {
      reads.push(scope);
      return port.readInvoiceOperations(id, scope);
    };
    const view = (document: PHDocument) => (
      <DraftHistory
        document={document}
        readHistory={readHistory}
        onClose={() => undefined}
      />
    );
    mounted = mountReact(view(await draftNow(id)));
    await settle();
    // "Revision 2.EDIT_INVOICE", as the view lists them, top to bottom.
    const revisions = () =>
      [
        ...(mounted?.container.textContent ?? "").matchAll(
          /Revision (\d+)\.([A-Z_]+)/g,
        ),
      ].map(([, revision, type]) => `${revision} ${type}`);
    expect(reads).toEqual(["global"]);
    expect(mounted.container.textContent).toContain("History draft");
    expect(revisions()).toEqual(["2 EDIT_INVOICE", "1 EDIT_INVOICE"]);
    // Every scope the draft has is offered; the global one is shown.
    expect(mounted.container.textContent).toContain("Global scope");
    expect(mounted.container.textContent).toContain("Local scope");

    // An undo while the view is open: it reads again and shows it on top.
    // (An undo is a change of its own, a NOOP; the undone edit is left out.)
    await kept.undo(id);
    mounted.rerender(view(await draftNow(id)));
    await settle();
    expect(reads).toEqual(["global", "global"]);
    expect(revisions()).toEqual(["3 NOOP", "1 EDIT_INVOICE"]);

    // A new edit too.
    await kept.apply(id, [invoiceActions.editInvoice({ invoiceNo: "INV-3" })]);
    mounted.rerender(view(await draftNow(id)));
    await settle();
    expect(reads).toEqual(["global", "global", "global"]);
    expect(revisions()).toEqual(["4 EDIT_INVOICE", "3 NOOP", "1 EDIT_INVOICE"]);

    expect(network.attempted).toEqual([]);
    expect(network.sent).toEqual([]);
  }, 20_000);

  it("refuses the view's signer lookup for a signed operation, so nothing leaves the device", async () => {
    const network = watchNetwork();
    releaseNetwork = network.release;
    const id = await deviceDraft();
    const address = "0x1234567890abcdef1234567890abcdef12345678";
    // As Connect stores an action signed by a signed-in user.
    const readHistory = async (scope: string) =>
      (await port.readInvoiceOperations(id, scope)).map(
        (operation): Operation => ({
          ...operation,
          action: {
            ...operation.action,
            context: {
              signer: {
                user: { address, networkId: "eip155", chainId: 1 },
                app: { name: "Connect", key: "did:key:app" },
                signatures: [],
              },
            },
          },
        }),
      );
    mounted = mountReact(
      <DraftHistory
        document={await draftNow(id)}
        readHistory={readHistory}
        onClose={() => undefined}
      />,
    );
    await settle();
    expect(mounted.container.textContent).toContain("0x12345...45678");
    expect(network.attempted).toEqual([`https://api.ensdata.net/${address}`]);
    expect(network.sent).toEqual([]);
  }, 20_000);
});
