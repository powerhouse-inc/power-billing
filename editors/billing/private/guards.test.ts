import { actions } from "@powerhousedao/invoice/document-models/invoice";
import { describe, expect, it } from "vitest";
import {
  DraftWriteStoppedError,
  guardDraftDispatch,
  holdDeviceDraft,
  holdDraftHistory,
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

  it("checks the drive right before each write and writes nothing when it names a problem", () => {
    const real = spyDispatch();
    let problem: string | null = null;
    let checks = 0;
    const guarded = guardDraftDispatch(real.dispatch, () => {
      checks += 1;
      return problem;
    });
    const edit = actions.editInvoice({ invoiceNo: "INV-006" });
    guarded(edit);
    expect(real.received).toEqual([edit]);
    problem = "Your device-only drafts drive has started syncing.";
    const errors: Error[][] = [];
    guarded(edit, (e) => errors.push(e));
    expect(real.received).toEqual([edit]);
    expect(errors[0][0]).toBeInstanceOf(DraftWriteStoppedError);
    expect(errors[0][0].message).toBe(problem);
    // A blocked action is refused before the drive is checked.
    guarded(actions.editStatus({ status: "ACCEPTED" }), () => undefined);
    expect(checks).toBe(2);
  });

  it("waits for an async check before each write, keeps the order, and writes nothing after a problem (ADR 0021)", async () => {
    const real = spyDispatch();
    const answers: ((problem: string | null) => void)[] = [];
    const guarded = guardDraftDispatch(
      real.dispatch,
      () => new Promise<string | null>((resolve) => answers.push(resolve)),
    );
    const first = actions.editInvoice({ invoiceNo: "INV-1" });
    const second = actions.editInvoice({ invoiceNo: "INV-2" });
    const third = actions.editInvoice({ invoiceNo: "INV-3" });
    const errors: Error[][] = [];
    guarded(first);
    guarded(second);
    guarded(third, (e) => errors.push(e));
    // Nothing is written until its check answers; one check at a time.
    expect(real.received).toEqual([]);
    expect(answers).toHaveLength(1);
    answers[0](null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(real.received).toEqual([first]);
    // Each write is checked when it is its turn, not when it was queued.
    expect(answers).toHaveLength(2);
    answers[1](null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(real.received).toEqual([first, second]);
    answers[2]("This draft has been added to another drive or document.");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(real.received).toEqual([first, second]);
    expect(errors[0][0]).toBeInstanceOf(DraftWriteStoppedError);
  });

  it("fails closed when the check itself fails", async () => {
    const real = spyDispatch();
    const guarded = guardDraftDispatch(real.dispatch, () =>
      Promise.reject(new Error("reactor gone")),
    );
    const errors: Error[][] = [];
    guarded(actions.editInvoice({ invoiceNo: "INV-1" }), (e) => errors.push(e));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(real.received).toEqual([]);
    expect(errors[0][0]).toBeInstanceOf(DraftWriteStoppedError);
    expect(errors[0][0].message).toMatch(
      /couldn't check this draft, so nothing was saved/,
    );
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

  it("passes chat with an open draft ID unless the body also contains mutation", async () => {
    const { sent, target } = fakeWindow();
    const release = installEditorNetworkGuard(target);
    const close = holdDeviceDraft("draft-xyz");
    try {
      const url = "http://localhost:11434/v1/chat/completions";
      const chat = (content: string) =>
        target.fetch(url, {
          method: "POST",
          body: JSON.stringify({ messages: [{ role: "user", content }] }),
        });
      await chat("read draft-xyz");
      await expect(chat("mutation draft-xyz")).rejects.toThrow(
        "Billing stopped",
      );
      expect(sent).toEqual([url]);
    } finally {
      close();
      release();
    }
  });
  it("refuses a GraphQL write that names an open device-only draft, on any host, and lets its reads through", async () => {
    const { sent, target } = fakeWindow();
    const release = installEditorNetworkGuard(target);
    const releaseDraft = holdDeviceDraft("draft-xyz");
    const post = (query: string, id: string) =>
      target.fetch("https://org-switchboard.example/graphql/r", {
        method: "POST",
        body: JSON.stringify({ query, variables: { idOrSlug: id } }),
      });
    const write =
      "mutation MutateDocument($idOrSlug: String!, $actions: [JSONObject!]!) { mutateDocument(documentIdentifier: $idOrSlug, actions: $actions) { id } }";
    const read =
      "query GetDocument($idOrSlug: String!) { document(idOrSlug: $idOrSlug) { document { id } } }";

    // Another app rerouted the editor's dispatch to a Switchboard.
    await expect(post(write, "draft-xyz")).rejects.toThrow(
      'Billing stopped a private draft from being sent to "https://org-switchboard.example/graphql/r"',
    );
    await post(read, "draft-xyz"); // the id only: how that app learns the draft is not the server's
    await post(write, "another-document");
    expect(sent).toHaveLength(2);

    releaseDraft();
    releaseDraft(); // idempotent
    await post(write, "draft-xyz"); // closed: no longer a draft this editor holds
    expect(sent).toHaveLength(3);
    release();
  });

  it("refuses the history view's signer lookups while a history is open, and only then", async () => {
    const { sent, target } = fakeWindow();
    const release = installEditorNetworkGuard(target);
    const address = "0x1234567890abcdef1234567890abcdef12345678";
    await target.fetch(`https://api.ensdata.net/${address}`);
    expect(sent).toHaveLength(1);

    const releaseHistory = holdDraftHistory();
    await expect(
      target.fetch(`https://api.ensdata.net/${address}`),
    ).rejects.toThrow(
      'Billing stopped the history view from looking up a signer at "https://api.ensdata.net',
    );
    await target.fetch("https://alice.example/graphql");
    expect(sent).toEqual([
      `https://api.ensdata.net/${address}`,
      "https://alice.example/graphql",
    ]);

    releaseHistory();
    releaseHistory(); // idempotent
    await target.fetch(`https://api.ensdata.net/${address}`);
    expect(sent).toHaveLength(3);
    release();
  });

  it("refuses a Renown profile request while a history is open, whichever Renown it is", async () => {
    const { sent, target } = fakeWindow();
    const release = installEditorNetworkGuard(target);
    const ask = (url: string) =>
      target.fetch(url, {
        method: "POST",
        body: JSON.stringify({
          ethAddress: "0x1234567890abcdef1234567890abcdef12345678",
        }),
      });
    await ask("https://www.renown.id/api/profile");
    expect(sent).toHaveLength(1);

    const releaseHistory = holdDraftHistory();
    for (const url of [
      "https://www.renown.id/api/profile",
      "https://renown.example/base/api/profile/",
    ]) {
      await expect(ask(url)).rejects.toThrow(
        `Billing stopped the history view from looking up a signer at "${url}"`,
      );
    }
    // Signing in goes on: only the profile is refused.
    await ask("https://www.renown.id/api/auth/credential");
    expect(sent).toHaveLength(2);

    releaseHistory();
    await ask("https://www.renown.id/api/profile");
    expect(sent).toHaveLength(3);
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
