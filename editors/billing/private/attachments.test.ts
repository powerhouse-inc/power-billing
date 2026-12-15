import { describe, expect, it } from "vitest";
import { holdPrivateAttachmentService } from "./attachments.js";
import type { AttachmentServiceSlot } from "./attachments.js";

function slot(initial: unknown) {
  let value = initial;
  const s: AttachmentServiceSlot = {
    get: () => value as never,
    set: (next) => {
      value = next;
    },
  };
  return { s, current: () => value };
}

describe("holdPrivateAttachmentService", () => {
  it("refuses attachment uploads and reads while a private draft is open, then restores the organization service", async () => {
    const organization = { name: "organization attachment service" };
    const { s, current } = slot(organization);
    const release = holdPrivateAttachmentService(s);
    const held = current() as {
      reserve: (o: unknown) => Promise<unknown>;
      get: (r: unknown) => Promise<unknown>;
    };
    expect(held).not.toBe(organization);
    await expect(held.reserve({})).rejects.toThrow(/private/i);
    await expect(held.get("attachment://x")).rejects.toThrow(/private/i);
    release();
    expect(current()).toBe(organization);
  });

  it("leaves a service someone else installed later in place", () => {
    const { s, current } = slot(undefined);
    const release = holdPrivateAttachmentService(s);
    const replacement = { name: "installed by another view" };
    s.set(replacement as never);
    release();
    expect(current()).toBe(replacement);
  });
});
