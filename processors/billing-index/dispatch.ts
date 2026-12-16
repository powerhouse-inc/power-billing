/**
 * ADR 0018: the processor's write path, handed to billing-api's background
 * repair. A subgraph has no document write client outside a request
 * (06-subgraphs/03 "Share code between resolvers and setup"); a processor
 * writes through `module.dispatch` (07-processors/01). The billing index
 * factory builder runs once per Switchboard process and leaves the dispatch
 * here, and billing-api's sweep timer uses it to repair idle organizations.
 *
 * Kept on `globalThis` under a registered symbol, so a bundle that loads
 * the processor and the subgraph as separate chunks still shares one value.
 */
import type { IProcessorHostModule } from "@powerhousedao/reactor-browser";

export type RepairDispatch = IProcessorHostModule["dispatch"];

const KEY = Symbol.for("billing.repairDispatch");
type Holder = { [KEY]?: RepairDispatch };

/** Leaves Switchboard's processor dispatch for the repair; Connect's is ignored. */
export function shareRepairDispatch(
  module: Pick<IProcessorHostModule, "dispatch" | "processorApp">,
): void {
  if (module.processorApp !== "switchboard") return;
  (globalThis as Holder)[KEY] = module.dispatch;
}

/** The dispatch the processor left, or undefined before it started. */
export function repairDispatch(): RepairDispatch | undefined {
  return (globalThis as Holder)[KEY];
}

/** Tests only: forget the shared dispatch. */
export function clearRepairDispatch(): void {
  delete (globalThis as Holder)[KEY];
}
