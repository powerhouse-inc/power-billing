import { afterEach, describe, expect, it, vi } from "vitest";
import { draftAccessOf, publishDraftIndex } from "./draft-index.js";
import type { DraftEntry } from "./draft-index.js";

const REASON =
  "Your device-only drafts drive has started syncing with your organization's host (https://org.example).";

function open(
  writeProblem: (id: string, entry: DraftEntry) => Promise<string | null>,
) {
  const onWriteStopped = vi.fn();
  publishDraftIndex({
    kind: "open",
    drafts: new Map([["d1", { location: "device", driveId: null }]]),
    writeProblem,
    onWriteStopped,
  });
  return onWriteStopped;
}

describe("draft index (who may open and write a private draft)", () => {
  afterEach(() => publishDraftIndex(null));

  it("opens only listed drafts, and closes every draft with the reason when the space is refused", () => {
    expect(draftAccessOf("d1")).toEqual({ kind: "missing" });
    open(() => Promise.resolve(null));
    expect(draftAccessOf("d1")).toMatchObject({
      kind: "open",
      location: "device",
    });
    expect(draftAccessOf("org-doc")).toEqual({ kind: "missing" });
    // A stable snapshot between publications (useSyncExternalStore).
    expect(draftAccessOf("d1")).toBe(draftAccessOf("d1"));
    publishDraftIndex({ kind: "closed", reason: REASON });
    expect(draftAccessOf("d1")).toEqual({ kind: "closed", reason: REASON });
  });

  it("checks the draft right before each write, then closes at once and asks for a reload", async () => {
    let parented = false;
    const seen: [string, DraftEntry][] = [];
    const onWriteStopped = open((id, entry) => {
      seen.push([id, entry]);
      return Promise.resolve(parented ? REASON : null);
    });
    const access = draftAccessOf("d1");
    if (access.kind !== "open") throw new Error("not open");
    expect(await access.checkWrite()).toBeNull();
    expect(seen).toEqual([["d1", { location: "device", driveId: null }]]);

    parented = true;
    expect(await access.checkWrite()).toBe(REASON);
    expect(onWriteStopped).toHaveBeenCalledTimes(1);
    expect(draftAccessOf("d1")).toEqual({ kind: "closed", reason: REASON });
    // A handler kept from before still refuses, without asking again.
    expect(await access.checkWrite()).toBe(REASON);
    expect(onWriteStopped).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the check cannot run (ADR 0021)", async () => {
    const onWriteStopped = open(() => Promise.reject(new Error("no reactor")));
    const access = draftAccessOf("d1");
    if (access.kind !== "open") throw new Error("not open");
    expect(await access.checkWrite()).toMatch(
      /could not check this draft before saving: no reactor/,
    );
    expect(onWriteStopped).toHaveBeenCalledTimes(1);
    expect(draftAccessOf("d1").kind).toBe("closed");
  });

  it("asks the newest index when the space was reloaded during a check", async () => {
    let release: (value: string | null) => void = () => undefined;
    open(() => new Promise((resolve) => (release = resolve)));
    const access = draftAccessOf("d1");
    if (access.kind !== "open") throw new Error("not open");
    const pending = access.checkWrite();
    publishDraftIndex({
      kind: "open",
      drafts: new Map(),
      writeProblem: () => Promise.resolve(null),
      onWriteStopped: () => undefined,
    });
    release(null);
    expect(await pending).toMatch(/no longer in your private workspace/);
  });

  it("uses the latest index for a handler kept across a reload", async () => {
    open(() => Promise.resolve(null));
    const access = draftAccessOf("d1");
    if (access.kind !== "open") throw new Error("not open");
    publishDraftIndex({
      kind: "open",
      drafts: new Map(),
      writeProblem: () => Promise.resolve(null),
      onWriteStopped: () => undefined,
    });
    expect(await access.checkWrite()).toMatch(
      /no longer in your private workspace/,
    );
    publishDraftIndex(null);
    expect(await access.checkWrite()).toMatch(/still loading/);
  });

  it("gives an open draft the private store for its files, with its own write check (ADR 0020)", async () => {
    const store = { name: "device store" };
    const attachmentsFor = vi.fn(
      (_entry: DraftEntry, _check: () => Promise<string | null>) =>
        store as never,
    );
    let problem: string | null = null;
    publishDraftIndex({
      kind: "open",
      drafts: new Map([["d1", { location: "device", driveId: null }]]),
      writeProblem: () => Promise.resolve(problem),
      onWriteStopped: vi.fn(),
      attachmentsFor,
    });
    const access = draftAccessOf("d1");
    if (access.kind !== "open") throw new Error("not open");
    expect(access.attachments).toBe(store);
    expect(attachmentsFor.mock.calls[0]?.[0]).toEqual({
      location: "device",
      driveId: null,
    });
    const check = attachmentsFor.mock.calls[0][1];
    expect(await check()).toBeNull();
    problem = REASON;
    expect(await check()).toBe(REASON);
    // Without a store the draft has none, so the guard keeps refusing.
    open(() => Promise.resolve(null));
    const plain = draftAccessOf("d1");
    expect(plain.kind === "open" ? plain.attachments : "closed").toBeNull();
  });
});
