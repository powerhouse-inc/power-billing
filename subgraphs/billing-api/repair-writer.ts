/**
 * ADR 0018: the write client of the background repair. It writes through the
 * Switchboard processor's `module.dispatch` (07-processors/01), which signs
 * as the host, as a command's write client does. `dispatch.execute` answers
 * once the job is accepted; this waits until the job's operations are
 * readable, as a command's `write.readable` does, so the repair reads the
 * same per-action outcomes. The repair never creates a document.
 */
import type { IProcessorHostModule } from "@powerhousedao/reactor-browser";
import type { ExecuteHandle, SwitchboardDocumentsDeps } from "./documents.js";

type RepairWrites = ReturnType<SwitchboardDocumentsDeps["clientsOf"]>["write"];
type JobState = {
  status: string;
  error?: { message?: string } | null;
} & Awaited<ExecuteHandle["readable"]>["job"];

export type RepairWriterDeps = {
  dispatch: Pick<IProcessorHostModule["dispatch"], "execute">;
  /** The reactor's job state (the host read client's `getJobStatus`). */
  jobStatus: (jobId: string) => Promise<JobState>;
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for a job to become readable (default 30 s). */
  timeoutMs?: number;
  /** The pause between two job reads (default 100 ms). */
  pollMs?: number;
};

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const NO_CREATE = () =>
  Promise.reject(new Error("billing-api: the repair creates no documents"));

export function createRepairWriter(deps: RepairWriterDeps): RepairWrites {
  const sleep = deps.sleep ?? realSleep;
  const timeoutMs = deps.timeoutMs ?? 30_000;
  const pollMs = deps.pollMs ?? 100;

  async function readable(jobId: string): Promise<{ job: JobState }> {
    for (let waited = 0; ; waited += pollMs) {
      const job = await deps.jobStatus(jobId);
      if (job.status === "READ_READY") return { job };
      if (job.status === "FAILED") {
        const error = new Error(job.error?.message ?? `Job ${jobId} failed.`);
        error.name = "JobFailedError";
        throw error;
      }
      // Not known to have failed: the next sweep reads what became of it.
      if (waited >= timeoutMs) {
        throw new Error(`Job ${jobId} is not readable yet.`);
      }
      await sleep(pollMs);
    }
  }

  return {
    create: NO_CREATE,
    drives: { addFile: NO_CREATE },
    async execute(documentId, branch, actions, signal) {
      const job = await deps.dispatch.execute(
        documentId,
        branch,
        actions,
        signal,
      );
      return { jobId: job.id, readable: readable(job.id) };
    },
  };
}
