/**
 * How often one call reads the workspace document and checks its host
 * records. Each read is the whole document, so these numbers are what
 * billing-api costs the shared host.
 */
import { parse, subscribe } from "graphql";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BILLING_CHANGED_SUBSCRIPTION } from "../../../billing/protocol.js";
import { sharedRead } from "../live.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  REVIEWER,
  activeTeam,
  as,
  ok,
  submitCommand,
} from "./harness.js";

type Team = Awaited<ReturnType<typeof activeTeam>>;

afterEach(() => {
  vi.useRealTimers();
});

/** Counts the reads `run` makes; `inspect` reads the workspace too. */
async function reads(t: Team, run: () => Promise<unknown>) {
  const spies = {
    inspect: vi.spyOn(t.documents, "inspectWorkspace"),
    revision: vi.spyOn(t.documents, "readWorkspaceRevision"),
    state: vi.spyOn(t.documents, "readWorkspace"),
    drive: vi.spyOn(t.documents, "canReadDrive"),
  };
  await run();
  const counts = Object.fromEntries(
    Object.entries(spies).map(([name, spy]) => {
      const { length } = spy.mock.calls;
      spy.mockRestore();
      return [name, length];
    }),
  );
  return counts;
}

describe("what a call reads", () => {
  it("reads the workspace once for a query, in the check that finds it", async () => {
    const t = await activeTeam();
    expect(await reads(t, async () => ok(await t.workspace(ALICE)))).toEqual({
      inspect: 1,
      revision: 0,
      state: 0,
      drive: 0,
    });
  });

  it("doesn't look the workspace up again to answer a command", async () => {
    const t = await activeTeam();
    const sent = ok(await t.command(ALICE, submitCommand("k1"))).submission!;
    const accept = await reads(t, async () =>
      ok(await t.command(REVIEWER, { type: "accept", submissionId: sent.id })),
    );
    expect(accept).toMatchObject({ inspect: 1, revision: 0 });
  });

  it("asks once who may read the drive, for all members together", async () => {
    const t = await activeTeam();
    await t.api.sweep();
    ok(await t.command(ALICE, submitCommand("k1")));
    const counts = await reads(t, () => t.api.sweep());
    expect(counts.drive).toBeLessThanOrEqual(2);
  });

  it("goes over the readers once in a sweep that changes nothing", async () => {
    const t = await activeTeam();
    ok(await t.command(ALICE, submitCommand("k1")));
    await t.api.sweep();
    await t.api.sweep();
    expect(await reads(t, () => t.api.sweep())).toMatchObject({
      inspect: 1,
      drive: 1,
    });
  });

  it("reads the workspace once for all who are told of one change", async () => {
    vi.useFakeTimers();
    const t = await activeTeam(undefined, DRIVE, { coalesceMs: 300 });
    const open = await Promise.all(
      [ADMIN, BOB, REVIEWER].map(async (who) => {
        const request = as(who);
        t.documents.markQuery(request);
        const stream = await subscribe({
          schema: t.schema,
          document: parse(BILLING_CHANGED_SUBSCRIPTION),
          variableValues: { driveId: DRIVE },
          contextValue: request,
        });
        if (!(Symbol.asyncIterator in stream)) throw new Error("refused");
        return stream;
      }),
    );
    ok(await t.command(ALICE, submitCommand("k1")));
    const counts = await reads(t, async () => {
      const told = open.map((stream) => stream.next());
      await vi.advanceTimersByTimeAsync(300);
      for (const { done } of await Promise.all(told)) expect(done).toBe(false);
    });
    expect(counts).toMatchObject({ inspect: 1, revision: 0 });
    await Promise.all(open.map((stream) => stream.return()));
  });
});

describe("sharedRead", () => {
  it("answers those who ask together, and reads again for one who comes later", async () => {
    let now = 0;
    let read = 0;
    const once = sharedRead(() => now);
    const ask = () => once(() => Promise.resolve((read += 1)));
    expect(await Promise.all([ask(), ask()])).toEqual([1, 1]);
    now = 1_000;
    expect(await ask()).toBe(1);
    now = 1_001;
    expect(await ask()).toBe(2);
  });
});
