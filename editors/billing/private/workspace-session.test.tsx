import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  draftAccessOf,
  publishDraftIndex,
  revokeDraftIndex,
} from "./draft-index.js";
import { guardDraftDispatch } from "./guards.js";
import { mountReact } from "./test-dom.js";
import {
  accountOf,
  ALICE,
  indexActions,
  memoryReactor,
  ORG_DRIVE,
} from "./test-reactor.js";
import type * as DeviceAnchorModule from "./device-anchor.js";
import { usePrivateWorkspace } from "./usePrivateWorkspace.js";

const fixture = memoryReactor();
const sync = { onSyncStatusChange: () => () => {} };

vi.mock("@powerhousedao/reactor-browser", () => ({
  useUser: () => ({ address: ALICE, chainId: 1 }),
  useSync: () => sync,
  useReactorClient: () => ({}),
}));

vi.mock("./PrivateWorkspaceSettings.js", () => ({
  PrivateWorkspaceSettings: () => null,
}));

vi.mock("./connect-port.js", () => ({
  createConnectStoragePort: () => ({}),
  INVOICE_DOCUMENT_TYPE: "powerhouse/invoice",
  resolveLocalReactor: () => ({
    kind: "local",
    sync,
    client: { read: { subscribe: () => () => {} } },
  }),
}));

vi.mock("./private-port.js", () => ({
  createPrivatePort: () => fixture.port,
}));

vi.mock("./device-anchor.js", async (importOriginal) => ({
  ...(await importOriginal<typeof DeviceAnchorModule>()),
  browserDeviceAnchors: () => fixture.anchors,
}));

function App({ address = ALICE }: { address?: string }) {
  const ws = usePrivateWorkspace({ address, driveId: ORG_DRIVE });
  return <div>{ws.drafts.length}</div>;
}

describe("private workspace session lifecycle (M6)", () => {
  it("revokes draft access and blocks a pending guarded edit when the workspace unmounts on sign-out", async () => {
    const id = fixture.plantInvoice(null);
    fixture.ownIndex(null, accountOf(ALICE), [
      indexActions.recordDraft({ draftId: id, at: new Date().toISOString() }),
    ]);
    const tree = mountReact(<App />);
    await act(async () => {});
    const access = draftAccessOf(id);
    expect(access.kind).toBe("open");
    if (access.kind !== "open") throw new Error("expected open access");

    const originalListParents = (docId: string) =>
      fixture.port.listParents(docId);
    const restoreListParents = fixture.port.listParents.bind(fixture.port);
    void originalListParents;
    let resolveParents!: (parents: string[]) => void;
    fixture.port.listParents = () =>
      new Promise((resolve) => {
        resolveParents = resolve;
      });
    try {
      const write = vi.fn();
      const errors = vi.fn();
      guardDraftDispatch(write, access.checkWrite)(
        { type: "EDIT_INVOICE", input: {}, scope: "global" },
        errors,
      );
      tree.unmount();
      resolveParents([]);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(draftAccessOf(id).kind).toBe("missing");
      expect(write).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalled();
    } finally {
      fixture.port.listParents = restoreListParents;
      publishDraftIndex(null);
    }
  });

  it("never lets an older mount's revocation clear a newer account's publication", () => {
    const aliceOwner = { account: "alice" };
    const bobOwner = { account: "bob" };
    publishDraftIndex(
      {
        kind: "open",
        drafts: new Map([
          ["alice-draft", { location: "device", driveId: null }],
        ]),
        writeProblem: () => Promise.resolve(null),
        onWriteStopped: () => undefined,
      },
      aliceOwner,
    );
    publishDraftIndex(
      {
        kind: "open",
        drafts: new Map([["bob-draft", { location: "device", driveId: null }]]),
        writeProblem: () => Promise.resolve(null),
        onWriteStopped: () => undefined,
      },
      bobOwner,
    );
    // Stale unmount cleanup for Alice must not clear Bob's active publication.
    revokeDraftIndex(aliceOwner);
    expect(draftAccessOf("bob-draft").kind).toBe("open");
    expect(draftAccessOf("alice-draft").kind).toBe("missing");
    revokeDraftIndex(bobOwner);
    expect(draftAccessOf("bob-draft").kind).toBe("missing");
  });
});
