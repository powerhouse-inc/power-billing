/**
 * The history of changes of a private draft (ticket 43), with the real
 * design-system RevisionHistory fed by the real `createConnectStoragePort`
 * on an in-process reactor: no test double between the view and the reactor.
 */
import {
  createForwardingLogger,
  GqlResponseChannelFactory,
  ReactorBuilder,
  ReactorClientBuilder,
  SyncBuilder,
} from "@powerhousedao/reactor";
import { actions as invoiceActions } from "@powerhousedao/invoice/document-models/invoice";
import { driveDocumentModelModule } from "@powerhousedao/shared/document-drive";
import type { Operation, PHDocument } from "document-model";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { documentModels } from "../../../document-models/document-models.js";
import { createConnectStoragePort } from "./connect-port.js";
import { DraftHistory } from "./DraftHistory.js";
import { installEditorNetworkGuard } from "./guards.js";
import type { GuardTarget } from "./guards.js";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";
import type { PrivateStoragePort } from "./workspace.js";

const quiet = new GqlResponseChannelFactory(
  createForwardingLogger(() => undefined, "error"),
);
const gqlWithoutNetwork = {
  channelTypes: ["gql"],
  instance: (...args: Parameters<typeof quiet.instance>) =>
    quiet.instance(...args),
};

type Module = Awaited<ReturnType<ReactorClientBuilder["buildModule"]>>;
let module: Module;
let port: PrivateStoragePort;

beforeAll(async () => {
  module = await new ReactorClientBuilder()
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
  port = createConnectStoragePort({
    getClient: () => module.client,
    getLocalSync: () => module.reactorModule!.syncModule!.syncManager,
    addDriveDocument: () => Promise.reject(new Error("unexpected")),
  });
}, 60_000);

/** A loose draft, kept on this device only, with two edits. */
async function deviceDraft(): Promise<string> {
  const fresh = await module.client.read.newDocument("powerhouse/invoice", {
    name: "History draft",
  });
  const created = await module.client.write.create(fresh);
  await created.readable;
  const id = created.documentId;
  for (const invoiceNo of ["INV-1", "INV-2"]) {
    await (
      await module.client.write.execute(id, "main", [
        invoiceActions.editInvoice({ invoiceNo }),
      ])
    ).readable;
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
    mounted = mountReact(view(await module.client.read.get(id)));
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
    // (Undo writes a RETRACT operation on this reactor.)
    await (
      await module.client.write.undo(id, "global")
    ).readable;
    mounted.rerender(view(await module.client.read.get(id)));
    await settle();
    expect(reads).toEqual(["global", "global"]);
    expect(revisions()).toEqual([
      "3 RETRACT",
      "2 EDIT_INVOICE",
      "1 EDIT_INVOICE",
    ]);

    // A new edit too.
    await (
      await module.client.write.execute(id, "main", [
        invoiceActions.editInvoice({ invoiceNo: "INV-3" }),
      ])
    ).readable;
    mounted.rerender(view(await module.client.read.get(id)));
    await settle();
    expect(reads).toEqual(["global", "global", "global"]);
    expect(revisions()).toEqual([
      "4 EDIT_INVOICE",
      "3 RETRACT",
      "2 EDIT_INVOICE",
      "1 EDIT_INVOICE",
    ]);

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
        document={await module.client.read.get(id)}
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
