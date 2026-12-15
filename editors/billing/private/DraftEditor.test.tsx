import { utils } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { DocumentDispatch } from "@powerhousedao/reactor-browser";
import { act } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";
import type { DraftLocation } from "./workspace.js";

const mockDownloadIds: (string | undefined)[] = [];
let mockDownloadFn = vi.fn<() => Promise<void>>(() => Promise.resolve());
const mockDocumentById =
  vi.fn<(id: string) => [InvoiceDocument, DocumentDispatch]>();
const mockDraftLocations = new Map<string, DraftLocation>();

vi.mock("./draft-index.js", () => ({
  useDraftLocation: (id: string) => mockDraftLocations.get(id) ?? null,
}));

vi.mock("./editor-guards.js", () => ({
  EditorBoundary: ({ children }: { children: ReactNode }) => children,
  useEditorGuards: () => undefined,
}));

vi.mock("@powerhousedao/reactor-browser", () => ({
  EditorDocumentProvider: ({ children }: { children: ReactNode }) => children,
  useDocumentById: (id: string) => mockDocumentById(id),
  useDownloadDocument: (id: string | undefined) => {
    mockDownloadIds.push(id);
    return mockDownloadFn;
  },
}));

vi.mock("@powerhousedao/design-system/connect", () => ({
  ToolbarUndoButton: () => null,
  ToolbarRedoButton: () => null,
}));

vi.mock("@powerhousedao/invoice/editors", () => ({
  Invoice: {
    Component: () => <div data-testid="mock-invoice-editor" />,
  },
}));

import { DraftEditor } from "./DraftEditor.js";

function makeInvoiceDraft(id: string, invoiceNo: string): InvoiceDocument {
  const doc = utils.createDocument();
  return {
    ...doc,
    header: {
      ...doc.header,
      id,
      name: invoiceNo || "New invoice",
    },
    state: {
      ...doc.state,
      global: {
        ...doc.state.global,
        invoiceNo,
      },
    },
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("DraftEditor (ADR 0005 warning and .phd download)", () => {
  let mounted: MountedTree | null = null;

  beforeEach(() => {
    mockDownloadIds.length = 0;
    mockDownloadFn = vi.fn(() => Promise.resolve());
    mockDocumentById.mockReset();
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    mockDraftLocations.clear();
  });

  it("shows the full device-only warning and runs .phd export with progress and re-enable on click", async () => {
    const draft = makeInvoiceDraft("draft-device-1", "INV-101");
    mockDraftLocations.set("draft-device-1", "device");
    mockDocumentById.mockReturnValue([draft, vi.fn()]);

    const pending = deferred();
    mockDownloadFn = vi.fn(() => pending.promise);

    mounted = mountReact(
      <DraftEditor
        id="draft-device-1"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("only on this device");
    expect(text).toContain("not moved automatically");
    expect(text).toContain("ledger");
    expect(
      mounted.container.findOne((el) => el.tagName === "STYLE"),
    ).toBeNull();
    expect(mockDownloadIds).toContain("draft-device-1");

    const downloadButton = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Download .phd"),
    );
    expect(downloadButton).not.toBeNull();
    expect(downloadButton?.disabled).toBe(false);

    // Click Download .phd: export runs and button shows progress while pending.
    act(() => {
      downloadButton?.click();
    });
    expect(mockDownloadFn).toHaveBeenCalledTimes(1);
    expect(downloadButton?.disabled).toBe(true);
    expect(downloadButton?.getAttribute("aria-busy")).toBe("true");
    expect(
      downloadButton?.findOne((el) => el.className.includes("bp-spin")),
    ).not.toBeNull();

    // Resolving the export re-enables the button and restores its idle label.
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(downloadButton?.disabled).toBe(false);
    expect(downloadButton?.getAttribute("aria-busy")).toBeNull();
    expect(downloadButton?.textContent).toContain("Download .phd");
    expect(
      mounted.container.findOne(
        (el) =>
          el.className.includes("bp-callout") &&
          el.getAttribute("data-tone") === "red",
      ),
    ).toBeNull();
  });

  it("shows a red callout and re-enables the button when .phd export fails (L1)", async () => {
    const draft = makeInvoiceDraft("draft-device-err", "INV-102");
    mockDraftLocations.set("draft-device-err", "device");
    mockDocumentById.mockReturnValue([draft, vi.fn()]);
    mockDownloadFn = vi.fn(() =>
      Promise.reject(new Error("Browser blocked the download.")),
    );

    mounted = mountReact(
      <DraftEditor
        id="draft-device-err"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );

    const downloadButton = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Download .phd"),
    );
    expect(downloadButton).not.toBeNull();

    await act(async () => {
      downloadButton?.click();
      await Promise.resolve();
    });

    expect(mockDownloadFn).toHaveBeenCalledTimes(1);
    expect(downloadButton?.disabled).toBe(false);
    const errorCallout = mounted.container.findOne(
      (el) =>
        el.className.includes("bp-callout") &&
        el.getAttribute("data-tone") === "red",
    );
    expect(errorCallout).not.toBeNull();
    expect(errorCallout?.getAttribute("role")).toBe("alert");
    expect(errorCallout?.textContent).toContain(
      "Browser blocked the download.",
    );
  });

  it("offers .phd download for a personal Switchboard draft without the device-only warning callout", () => {
    const draft = makeInvoiceDraft("draft-personal-1", "INV-202");
    mockDraftLocations.set("draft-personal-1", "personal");
    mockDocumentById.mockReturnValue([draft, vi.fn()]);

    mounted = mountReact(
      <DraftEditor
        id="draft-personal-1"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Synced to your personal Switchboard");
    expect(text).toContain("Download .phd");
    expect(text).not.toContain("not moved automatically");
    expect(
      mounted.container.findOne((el) =>
        el.className.includes("bp-draft-warning"),
      ),
    ).toBeNull();
    expect(
      mounted.container.findOne(
        (el) =>
          el.className.includes("bp-callout") &&
          el.getAttribute("data-tone") === "amber",
      ),
    ).toBeNull();
    expect(mockDownloadIds).toContain("draft-personal-1");
  });

  it("refuses to open or export a document that is not in the current account's private workspace", () => {
    mockDraftLocations.clear();

    mounted = mountReact(
      <DraftEditor
        id="org-doc-1"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("This draft is not in your private workspace");
    expect(text).not.toContain("Download .phd");
    expect(mockDownloadIds).toEqual([]);
  });
});
