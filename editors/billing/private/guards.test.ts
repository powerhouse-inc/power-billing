import { actions } from "@powerhousedao/invoice/document-models/invoice";
import { describe, expect, it } from "vitest";
import {
  guardDraftDispatch,
  installEditorNetworkGuard,
  readOnlyDispatch,
} from "./guards.js";

function spyDispatch() {
  const received: unknown[] = [];
  const dispatch = (actionOrActions: unknown) => {
    received.push(actionOrActions);
  };
  return { received, dispatch };
}

describe("guardDraftDispatch", () => {
  it("passes content edits to the document", () => {
    const real = spyDispatch();
    const guarded = guardDraftDispatch(real.dispatch);
    const edit = actions.editInvoice({ invoiceNo: "INV-005" });
    guarded(edit);
    expect(real.received).toEqual([edit]);
  });

  it.each([
    [
      "issuing",
      () => actions.issue({ invoiceNo: "INV-005", dateIssued: "2026-12-15" }),
    ],
    ["editing the status", () => actions.editStatus({ status: "ACCEPTED" })],
    [
      "scheduling a payment",
      () => actions.schedulePayment({ id: "p1", processorRef: "safe-tx" }),
    ],
  ])("never lets %s reach a private draft", (_case, make) => {
    const real = spyDispatch();
    const errors: Error[][] = [];
    const guarded = guardDraftDispatch(real.dispatch);
    guarded([actions.editInvoice({ invoiceNo: "INV-005" }), make()], (e) =>
      errors.push(e),
    );
    expect(real.received).toEqual([]);
    expect(errors).toHaveLength(1);
  });
});

describe("readOnlyDispatch", () => {
  it("refuses every action on a published snapshot", () => {
    const errors: Error[][] = [];
    readOnlyDispatch(actions.editInvoice({ invoiceNo: "X" }), (e) =>
      errors.push(e),
    );
    expect(errors).toHaveLength(1);
  });
});

describe("installEditorNetworkGuard", () => {
  function fakeWindow() {
    const sent: string[] = [];
    const target = {
      location: { href: "https://connect.example/d/billing" },
      fetch: (input: RequestInfo | URL, _init?: RequestInit) => {
        sent.push(String(input instanceof Request ? input.url : input));
        return Promise.resolve(new Response("ok"));
      },
    };
    return { sent, target };
  }

  it("blocks the invoice add-on on any host and lets other requests through", async () => {
    const { sent, target } = fakeWindow();
    const release = installEditorNetworkGuard(target);
    await expect(
      target.fetch("https://org-switchboard.example/graphql/invoice-addon", {
        method: "POST",
      }),
    ).rejects.toThrow();
    await expect(target.fetch("/graphql/invoice-addon/")).rejects.toThrow();
    await expect(
      target.fetch(new Request("http://localhost:4001/GRAPHQL/Invoice-Addon")),
    ).rejects.toThrow();
    await target.fetch("https://alice.example/graphql");
    expect(sent).toEqual(["https://alice.example/graphql"]);
    release();
  });

  it("stays on until the last guarded editor closes, then restores fetch", async () => {
    const { target } = fakeWindow();
    const original = target.fetch;
    const releaseDraft = installEditorNetworkGuard(target);
    const releaseSnapshot = installEditorNetworkGuard(target);
    releaseDraft();
    await expect(
      target.fetch("https://x.example/graphql/invoice-addon"),
    ).rejects.toThrow();
    releaseSnapshot();
    releaseSnapshot();
    expect(target.fetch).toBe(original);
  });
});
