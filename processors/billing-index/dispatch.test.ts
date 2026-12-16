/**
 * ADR 0018: the billing index factory builder leaves Switchboard's processor
 * dispatch for billing-api's background repair, and never Connect's.
 */
import type { IProcessorHostModule } from "@powerhousedao/reactor-browser";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearRepairDispatch,
  repairDispatch,
  shareRepairDispatch,
} from "./dispatch.js";
import { createBillingIndexFactoryBuilder } from "./factory.js";

const dispatch = () =>
  ({
    execute: () => Promise.resolve({ id: "job", status: "PENDING" }),
  }) as unknown as IProcessorHostModule["dispatch"];

afterEach(() => clearRepairDispatch());

describe("repair dispatch (ADR 0018)", () => {
  it("is left by the billing index factory builder on Switchboard", async () => {
    const shared = dispatch();
    expect(repairDispatch()).toBeUndefined();
    const builder = createBillingIndexFactoryBuilder(() => Promise.resolve([]));
    await builder({
      processorApp: "switchboard",
      dispatch: shared,
      host: { key: "did:key:host", address: null, requiresPerson: true },
    } as unknown as IProcessorHostModule);
    expect(repairDispatch()).toBe(shared);
  });

  it("ignores Connect's dispatch", () => {
    shareRepairDispatch({ processorApp: "connect", dispatch: dispatch() });
    expect(repairDispatch()).toBeUndefined();
  });

  it("a later Switchboard module replaces the earlier one", () => {
    const first = dispatch();
    const second = dispatch();
    shareRepairDispatch({ processorApp: "switchboard", dispatch: first });
    shareRepairDispatch({ processorApp: "switchboard", dispatch: second });
    expect(repairDispatch()).toBe(second);
  });
});
