import { afterEach, describe, expect, it, vi } from "vitest";
import { draftAccessOf, publishDraftIndex } from "./draft-index.js";
import type { DraftEntry } from "./draft-index.js";

const REASON =
  "Your device-only drafts drive has started syncing with your organization's host (https://org.example).";

function open(writeProblem: (entry: DraftEntry) => string | null) {
  const onWriteStopped = vi.fn();
  publishDraftIndex({
    kind: "open",
    drafts: new Map([["d1", { location: "device", driveId: "local-1" }]]),
    writeProblem,
    onWriteStopped,
  });
  return onWriteStopped;
}

describe("draft index (who may open and write a private draft)", () => {
  afterEach(() => publishDraftIndex(null));

  it("opens only listed drafts, and closes every draft with the reason when the space is refused", () => {
    expect(draftAccessOf("d1")).toEqual({ kind: "missing" });
    open(() => null);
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

  it("checks the drive right before each write, then closes at once and asks for a reload", () => {
    let remotes: string[] = [];
    const seen: DraftEntry[] = [];
    const onWriteStopped = open((entry) => {
      seen.push(entry);
      return remotes.includes(entry.driveId) ? REASON : null;
    });
    const access = draftAccessOf("d1");
    if (access.kind !== "open") throw new Error("not open");
    expect(access.checkWrite()).toBeNull();
    expect(seen).toEqual([{ location: "device", driveId: "local-1" }]);

    remotes = ["local-1"];
    expect(access.checkWrite()).toBe(REASON);
    expect(onWriteStopped).toHaveBeenCalledTimes(1);
    expect(draftAccessOf("d1")).toEqual({ kind: "closed", reason: REASON });
    // A handler kept from before still refuses, without asking again.
    expect(access.checkWrite()).toBe(REASON);
    expect(onWriteStopped).toHaveBeenCalledTimes(1);
  });

  it("uses the latest index for a handler kept across a reload", () => {
    open(() => null);
    const access = draftAccessOf("d1");
    if (access.kind !== "open") throw new Error("not open");
    publishDraftIndex({
      kind: "open",
      drafts: new Map(),
      writeProblem: () => null,
      onWriteStopped: () => undefined,
    });
    expect(access.checkWrite()).toMatch(/no longer in your private workspace/);
    publishDraftIndex(null);
    expect(access.checkWrite()).toMatch(/still loading/);
  });

  it("gives an open draft the private store for its files, with its own write check (ADR 0020)", () => {
    const store = { name: "device store" };
    const attachmentsFor = vi.fn(
      (_entry: DraftEntry, _check: () => string | null) => store as never,
    );
    let problem: string | null = null;
    publishDraftIndex({
      kind: "open",
      drafts: new Map([["d1", { location: "device", driveId: "local-1" }]]),
      writeProblem: () => problem,
      onWriteStopped: vi.fn(),
      attachmentsFor,
    });
    const access = draftAccessOf("d1");
    if (access.kind !== "open") throw new Error("not open");
    expect(access.attachments).toBe(store);
    expect(attachmentsFor.mock.calls[0]?.[0]).toEqual({
      location: "device",
      driveId: "local-1",
    });
    const check = attachmentsFor.mock.calls[0][1];
    expect(check()).toBeNull();
    problem = REASON;
    expect(check()).toBe(REASON);
    // Without a store the draft has none, so the guard keeps refusing.
    open(() => null);
    const plain = draftAccessOf("d1");
    expect(plain.kind === "open" ? plain.attachments : "closed").toBeNull();
  });
});
