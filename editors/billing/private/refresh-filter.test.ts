import { afterEach, describe, expect, it, vi } from "vitest";
import { concernsPrivateSpace, debounce } from "./refresh-filter.js";

const scope = {
  documentIds: new Set(["draft-1", "index-1"]),
  driveIds: new Set(["local-1", "personal-drive"]),
};
const doc = (id: string) => ({ header: { id } });

describe("concernsPrivateSpace", () => {
  it.each([
    [
      "an edit to a private draft",
      { type: "updated", documents: [doc("draft-1")] },
    ],
    [
      "an edit to this device's index",
      { type: "updated", documents: [doc("x"), doc("index-1")] },
    ],
    [
      "a deleted private draft",
      { type: "deleted", documents: [], context: { childId: "draft-1" } },
    ],
    [
      "a draft arriving in the personal drive",
      {
        type: "child_added",
        documents: [],
        context: { parentId: "personal-drive", childId: "new" },
      },
    ],
    [
      "a draft leaving a device-only drive",
      {
        type: "child_removed",
        documents: [],
        context: { parentId: "local-1", childId: "draft-1" },
      },
    ],
    [
      "a loose private draft added to any drive (ADR 0021)",
      {
        type: "child_added",
        documents: [],
        context: { parentId: "someone-elses-drive", childId: "draft-1" },
      },
    ],
    [
      "the index added to the app drive (ADR 0021)",
      {
        type: "child_added",
        documents: [],
        context: { parentId: "app-drive", childId: "index-1" },
      },
    ],
  ])("reloads for %s", (_name, event) => {
    expect(concernsPrivateSpace(event, scope)).toBe(true);
  });

  it("reloads for a draft that reaches this device after its personal drive named it", () => {
    const withPersonal = { ...scope, newIds: new Set<string>() };
    const edit = { type: "updated", documents: [doc("late")] };
    expect(concernsPrivateSpace(edit, withPersonal)).toBe(false);
    expect(
      concernsPrivateSpace(
        { type: "created", documents: [doc("late")] },
        withPersonal,
      ),
    ).toBe(true);
    // Its content comes as further changes, maybe before it is listed.
    expect(concernsPrivateSpace(edit, withPersonal)).toBe(true);
  });

  it("reloads for any unlink only while the space waits for one (ADR 0021)", () => {
    const unlink = {
      type: "child_removed",
      documents: [],
      context: { parentId: "app-drive", childId: "sub-1" },
    };
    expect(concernsPrivateSpace(unlink, scope)).toBe(false);
    expect(
      concernsPrivateSpace(unlink, { ...scope, reopenOnUnlink: true }),
    ).toBe(true);
  });

  it.each([
    [
      "an organization submission edited",
      { type: "updated", documents: [doc("sub-1")] },
    ],
    [
      "a document deleted elsewhere",
      { type: "deleted", documents: [], context: { childId: "sub-1" } },
    ],
    ["a deletion without a child", { type: "deleted", documents: [] }],
    [
      "a submission added to the app drive",
      {
        type: "child_added",
        documents: [],
        context: { parentId: "app-drive", childId: "sub-1" },
      },
    ],
    ["a relationship without a parent", { type: "child_added", documents: [] }],
    [
      "a creation, without a personal drive",
      { type: "created", documents: [doc("draft-1")] },
    ],
  ])("does not reload for %s", (_name, event) => {
    expect(concernsPrivateSpace(event, scope)).toBe(false);
  });
});

describe("debounce", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs once after a burst, and not after cancel", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const later = debounce(run, 250);
    later.call();
    vi.advanceTimersByTime(200);
    later.call();
    later.call();
    vi.advanceTimersByTime(249);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    later.call();
    later.cancel();
    later.cancel();
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
