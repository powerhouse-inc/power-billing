/** The export under the production React of a built Connect, which lacks what the PDF library's development half looks into. */
import { Document, Page, pdf, Text } from "@react-pdf/renderer";
import * as React from "react";
import { afterEach, expect, it } from "vitest";
import { lendActQueue } from "./reactForPdf.js";

const shared = (
  React as unknown as Record<string, { actQueue?: unknown } | undefined>
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;
const before = shared.actQueue;
afterEach(() => void (shared.actQueue = before));

const blob = async () =>
  pdf(
    <Document>
      <Page>
        <Text>Hi</Text>
      </Page>
    </Document>,
  ).toBlob();

it("makes a PDF where React has no queue for tests", async () => {
  delete shared.actQueue;
  await expect(blob()).rejects.toThrow();
  lendActQueue();
  expect((await blob()).size).toBeGreaterThan(500);
}, 30_000);

it("leaves a queue alone that is there", () => {
  const queue: unknown[] = [];
  shared.actQueue = queue;
  lendActQueue();
  expect(shared.actQueue).toBe(queue);
});
