import { utils } from "@powerhousedao/invoice/document-models/invoice";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AttachmentService } from "./attachments.js";
import { DraftFiles } from "./DraftFiles.js";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";
import type { DraftLocation } from "./workspace.js";

const REF = `attachment://v1:${"a".repeat(64)}` as const;
let mounted: MountedTree | null = null;
let isThere = false;
const stat = vi.fn(() =>
  isThere
    ? Promise.resolve({ fileName: "receipt.pdf", sizeBytes: 2048 })
    : Promise.reject(new Error("404")),
);

const show = (location: DraftLocation) => {
  mounted = mountReact(
    <DraftFiles
      draftId="draft-1"
      state={{
        ...utils.createDocument().state.global,
        baseInvoice: REF,
      }}
      location={location}
      attachments={{ stat } as unknown as AttachmentService}
    />,
  );
};
const after = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const text = () => mounted!.container.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  stat.mockClear();
  isThere = false;
});
afterEach(() => {
  mounted?.unmount();
  vi.useRealTimers();
});

it("finds a file on the personal drive that is there a moment after it was attached", async () => {
  show("personal");
  await after(0);
  expect(text()).toContain("Checking…");
  isThere = true;
  await after(600);
  expect(text()).toContain("receipt.pdf");
  const asked = stat.mock.calls.length;
  await after(120_000);
  expect(stat).toHaveBeenCalledTimes(asked);
});

it("says so when it stays away, and shows it once the drive answers again", async () => {
  show("personal");
  await after(10_000);
  expect(text()).toContain("We can't load this file");
  expect(text()).not.toContain("Checking…");
  isThere = true;
  await after(31_000);
  expect(text()).toContain("receipt.pdf");
});

it("asks once for a file on this device", async () => {
  show("device");
  await after(60_000);
  expect(stat).toHaveBeenCalledTimes(1);
  expect(text()).not.toContain("Checking…");
});
