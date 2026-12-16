import { actions } from "@powerhousedao/invoice/document-models/invoice";
import { describe, expect, it } from "vitest";
import {
  assertPrivateIndexTarget,
  DraftWriteStoppedError,
  guardDraftDispatch,
  installEditorNetworkGuard,
  PrivateIndexTargetError,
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

describe("assertPrivateIndexTarget (the device index never reaches a host)", () => {
  const ORG = "app-drive";
  const orgRemote = { driveId: ORG, url: "https://org.example/graphql" };
  const personalRemote = {
    driveId: "personal-drive",
    url: "https://alice.example/graphql",
  };

  function check(
    input: Partial<Parameters<typeof assertPrivateIndexTarget>[0]>,
  ) {
    return () =>
      assertPrivateIndexTarget({
        driveId: "local-1",
        organizationDriveId: ORG,
        remotes: [orgRemote, personalRemote],
        ...input,
      });
  }

  it("allows a drive with no sync remote", () => {
    expect(check({})).not.toThrow();
  });

  it.each<
    [string, Partial<Parameters<typeof assertPrivateIndexTarget>[0]>, RegExp]
  >([
    ["the app drive", { driveId: ORG }, /app drive/],
    ["no drive", { driveId: "" }, /app drive/],
    ["no local reactor", { remotes: null }, /no local reactor/],
    [
      "another drive on the organization's host",
      {
        driveId: "ledger",
        remotes: [
          orgRemote,
          { driveId: "ledger", url: "https://org.example/graphql/other" },
        ],
      },
      /organization's host/,
    ],
    [
      "a drive on the organization's host written with a trailing dot (L-b)",
      {
        remotes: [
          orgRemote,
          { driveId: "local-1", url: "https://ORG.example.:443/graphql" },
        ],
      },
      /organization's host/,
    ],
    [
      "a drive syncing with an unknown host",
      { remotes: [orgRemote, { driveId: "local-1", url: null }] },
      /organization's host/,
    ],
    [
      "the personal drive, even syncing with its own Switchboard",
      { driveId: "personal-drive" },
      /started syncing/,
    ],
    [
      "a device drive that started syncing",
      {
        remotes: [
          orgRemote,
          { driveId: "local-1", url: "https://somewhere.example/graphql" },
        ],
      },
      /started syncing/,
    ],
  ])("refuses %s", (_name, input, reason) => {
    expect(check(input)).toThrow(PrivateIndexTargetError);
    expect(check(input)).toThrow(reason);
  });

  it("treats an organization remote with an unreadable URL as no origin", () => {
    expect(
      check({
        remotes: [
          { driveId: ORG, url: "not a url" },
          { driveId: ORG, url: null },
        ],
      }),
    ).not.toThrow();
  });
});
