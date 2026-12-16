/**
 * ADR 0018: the background repair's write client over the processor
 * dispatch. It answers like a command's write client: the job's per-action
 * outcomes once its operations are readable.
 */
import type { Action } from "document-model";
import { describe, expect, it } from "vitest";
import { createRepairWriter } from "../repair-writer.js";

const ACTION = { type: "COMPLETE_TRANSITION" } as unknown as Action;
const applied = {
  actions: [{ actionId: "a", scope: "global", index: 3, kind: "applied" }],
  allApplied: true,
};

function writer(statuses: object[], options = {}) {
  const sent: unknown[][] = [];
  const reads: string[] = [];
  const slept: number[] = [];
  const write = createRepairWriter({
    dispatch: {
      execute: (...args: unknown[]) => {
        sent.push(args);
        return Promise.resolve({ id: "job-1", status: "PENDING" });
      },
    },
    jobStatus: (jobId) => {
      reads.push(jobId);
      return Promise.resolve(
        (statuses.shift() ?? { status: "RUNNING" }) as never,
      );
    },
    sleep: (ms) => {
      slept.push(ms);
      return Promise.resolve();
    },
    ...options,
  });
  return { write, sent, reads, slept };
}

describe("repair writer (ADR 0018)", () => {
  it("dispatches through the processor and waits until the job is readable", async () => {
    const { write, sent, reads, slept } = writer([
      { status: "PENDING" },
      { status: "WRITE_READY" },
      { status: "READ_READY", result: applied },
    ]);
    const handle = await write.execute("ws-1", "main", [ACTION]);
    expect(handle.jobId).toBe("job-1");
    expect((await handle.readable).job.result).toEqual(applied);
    expect(sent).toEqual([["ws-1", "main", [ACTION], undefined]]);
    expect(reads).toEqual(["job-1", "job-1", "job-1"]);
    expect(slept).toEqual([100, 100]);
  });

  it("a failed job rejects as JobFailedError with the reactor's message", async () => {
    const { write } = writer([
      { status: "FAILED", error: { message: "Stale revision" } },
    ]);
    const handle = await write.execute("ws-1", "main", [ACTION]);
    await expect(handle.readable).rejects.toMatchObject({
      name: "JobFailedError",
      message: "Stale revision",
    });
    const bare = writer([{ status: "FAILED" }]);
    await expect(
      (await bare.write.execute("ws-1", "main", [ACTION])).readable,
    ).rejects.toThrow("Job job-1 failed.");
  });

  it("gives up after its timeout without calling the job failed", async () => {
    const { write, slept } = writer([], { timeoutMs: 300, pollMs: 100 });
    const handle = await write.execute("ws-1", "main", [ACTION]);
    await expect(handle.readable).rejects.toThrow(
      "Job job-1 is not readable yet.",
    );
    expect(slept).toEqual([100, 100, 100]);
  });

  it("creates no documents", async () => {
    const { write } = writer([]);
    await expect(write.create({} as never)).rejects.toThrow(
      "creates no documents",
    );
    await expect(write.drives.addFile("drive", {} as never)).rejects.toThrow(
      "creates no documents",
    );
  });
});
