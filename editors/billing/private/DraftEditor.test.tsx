import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { utils } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type * as ReactorBrowser from "@powerhousedao/reactor-browser";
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
const mockDraftAttachments = new Map<string, unknown>();
const mockSpace: { closed: string | null; writeProblem: string | null } = {
  closed: null,
  writeProblem: null,
};
const mockEditorDispatch: { current: DocumentDispatch | null } = {
  current: null,
};

vi.mock("./draft-index.js", () => ({
  useDraftAccess: (id: string) => {
    if (mockSpace.closed !== null) {
      return { kind: "closed", reason: mockSpace.closed };
    }
    const location = mockDraftLocations.get(id);
    return location
      ? {
          kind: "open",
          location,
          checkWrite: () => mockSpace.writeProblem,
          attachments: mockDraftAttachments.get(id) ?? null,
        }
      : { kind: "missing" };
  },
}));

vi.mock("./editor-guards.js", () => ({
  EditorBoundary: ({ children }: { children: ReactNode }) => children,
  useEditorGuards: () => undefined,
}));

vi.mock("@powerhousedao/reactor-browser", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactorBrowser>();
  return {
    ...actual,
    EditorDocumentProvider: ({ children }: { children: ReactNode }) => children,
    useDocumentById: (id: string) => mockDocumentById(id),
    useDownloadDocument: (id: string | undefined) => {
      mockDownloadIds.push(id);
      return mockDownloadFn;
    },
  };
});

vi.mock("@powerhousedao/design-system/connect", () => ({
  ToolbarUndoButton: (props: {
    document?: InvoiceDocument;
    onClick?: () => void;
  }) => (
    <button
      type="button"
      aria-label="Undo"
      disabled={!props.document}
      onClick={props.onClick}
    >
      Undo
    </button>
  ),
  ToolbarRedoButton: (props: {
    document?: InvoiceDocument;
    onClick?: () => void;
  }) => (
    <button
      type="button"
      aria-label="Redo"
      disabled={!props.document}
      onClick={props.onClick}
    >
      Redo
    </button>
  ),
}));

vi.mock("@powerhousedao/invoice/editors", () => ({
  Invoice: {
    Component: ({ dispatch }: { dispatch: DocumentDispatch }) => {
      mockEditorDispatch.current = dispatch;
      return <div data-testid="mock-invoice-editor" />;
    },
  },
}));

import { readOpenDraftFile } from "./attachments.js";
import { createDeviceAttachmentService } from "./draft-files.js";
import type { StoredFile } from "./draft-files.js";
import { DraftEditor } from "./DraftEditor.js";
import { DraftWriteStoppedError } from "./guards.js";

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
    mockSpace.closed = null;
    mockSpace.writeProblem = null;
    mockEditorDispatch.current = null;
  });

  it("enables toolbar Undo and Redo with the draft document and guards both through the verified local client queue (M5)", async () => {
    const draft = makeInvoiceDraft("draft-history-1", "INV-202");
    mockDraftLocations.set("draft-history-1", "device");
    mockDocumentById.mockReturnValue([draft, vi.fn()]);
    const undo = vi.fn(() =>
      Promise.resolve({ readable: Promise.resolve({}) }),
    );
    const redo = vi.fn(() =>
      Promise.resolve({ readable: Promise.resolve({}) }),
    );
    const client = { write: { undo, redo } };
    mounted = mountReact(
      <DraftEditor
        id="draft-history-1"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    const win = globalThis.window as unknown as { ph?: unknown };
    const prevPh = win.ph;
    win.ph = {
      reactorClientModule: {
        client,
        reactorModule: { syncModule: { syncManager: {} } },
      },
    };
    try {
      const undoBtn = mounted.container.findOne(
        (el) => el.getAttribute("aria-label") === "Undo",
      );
      const redoBtn = mounted.container.findOne(
        (el) => el.getAttribute("aria-label") === "Redo",
      );
      expect(undoBtn?.disabled).toBe(false);
      expect(redoBtn?.disabled).toBe(false);

      // Allowed clicks run version-aware undo/redo through the verified local client.
      await act(async () => {
        undoBtn?.click();
        redoBtn?.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(undo).toHaveBeenCalledWith("draft-history-1", "global");
      expect(redo).toHaveBeenCalledWith("draft-history-1", "global");

      // When the draft write check refuses, neither undo nor redo runs and the reason is shown.
      mockSpace.writeProblem = "Draft linked to another drive";
      await act(async () => {
        undoBtn?.click();
        redoBtn?.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(undo).toHaveBeenCalledTimes(1);
      expect(redo).toHaveBeenCalledTimes(1);
      expect(mounted.container.textContent).toContain(
        "Draft linked to another drive",
      );
    } finally {
      if (prevPh === undefined) delete win.ph;
      else win.ph = prevPh;
    }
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

  it("keeps the toolbar outside the sideways-scrolling body so it stays sticky above the invoice editor (C14)", () => {
    const draft = makeInvoiceDraft("draft-sticky-1", "INV-303");
    mockDraftLocations.set("draft-sticky-1", "device");
    mockDocumentById.mockReturnValue([draft, vi.fn()]);

    mounted = mountReact(
      <DraftEditor
        id="draft-sticky-1"
        embedded
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );

    const body = mounted.container.findOne(
      (el) => el.className === "bp-draft-body",
    );
    const bar = mounted.container.findOne(
      (el) => el.className === "bp-draft-bar",
    );
    expect(body).not.toBeNull();
    expect(bar).not.toBeNull();
    expect(body!.contains(bar)).toBe(false);
    expect(
      body!.findOne(
        (el) => el.getAttribute("data-testid") === "mock-invoice-editor",
      ),
    ).not.toBeNull();

    const css = readFileSync(
      resolve(import.meta.dirname, "../../../design-system/billing.css"),
      "utf8",
    );
    const embed =
      /\.billing \.bl-invoice-embed \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(embed).toContain("overflow: clip;");
    expect(embed).not.toMatch(/overflow-(x|y):/);
    expect(css).toMatch(
      /\.billing \.bl-invoice-embed \.bp-draft-body \{[^}]*overflow-x: auto;/,
    );
    // The approved full-width, no-wrap layout stays (commit cacd90e).
    expect(css).toMatch(
      /\.billing \.bl-invoice-embed button \{\s*white-space: nowrap;/,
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

  it("checks the drive right before each edit and writes nothing once it syncs somewhere it must not (M-a)", () => {
    const draft = makeInvoiceDraft("draft-device-2", "INV-103");
    mockDraftLocations.set("draft-device-2", "device");
    const dispatch = vi.fn();
    mockDocumentById.mockReturnValue([draft, dispatch]);
    mounted = mountReact(
      <DraftEditor
        id="draft-device-2"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    const edit = { type: "EDIT_INVOICE", input: { invoiceNo: "INV-104" } };
    const onErrors = vi.fn();
    mockEditorDispatch.current?.(edit as never, onErrors);
    expect(dispatch).toHaveBeenCalledTimes(1);

    mockSpace.writeProblem =
      "Your device-only drafts drive has started syncing with your organization's host (https://org.example).";
    mockEditorDispatch.current?.(edit as never, onErrors);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const [[errors]] = onErrors.mock.calls as [[Error[]]];
    expect(errors[0]).toBeInstanceOf(DraftWriteStoppedError);
    expect(errors[0].message).toMatch(/organization's host/);
  });

  it("closes the draft with the reason when the private space closes", () => {
    mockDraftLocations.set("draft-device-3", "device");
    mockSpace.closed =
      "Your device-only drafts drive has started syncing with your organization's host (https://org.example).";
    mounted = mountReact(
      <DraftEditor
        id="draft-device-3"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    const text = mounted.container.textContent;
    expect(text).toContain("Billing stopped editing this draft");
    expect(text).toContain("organization's host");
    expect(text).not.toContain("Download .phd");
    expect(mockEditorDispatch.current).toBeNull();
  });

  it("omits duplicate Back button, title, and submit button when embedded inside DraftPageShell (issue 8)", () => {
    const draft = makeInvoiceDraft("draft-embedded-1", "INV-303");
    mockDraftLocations.set("draft-embedded-1", "device");
    mockDocumentById.mockReturnValue([draft, vi.fn()]);

    mounted = mountReact(
      <DraftEditor
        id="draft-embedded-1"
        embedded
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );

    expect(
      mounted.container.findOne(
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Back"),
      ),
    ).toBeNull();
    expect(
      mounted.container.findOne(
        (el) =>
          el.tagName === "BUTTON" &&
          el.textContent.includes("Submit for payment"),
      ),
    ).toBeNull();
    expect(mounted.container.findOne((el) => el.tagName === "H2")).toBeNull();
    expect(mounted.container.textContent).toContain("Download .phd");
    expect(mounted.container.textContent).toContain(
      "Saved on this device only",
    );
  });
});

describe("DraftEditor files (ticket 27, ADR 0020)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    mockDraftLocations.clear();
    mockDraftAttachments.clear();
  });

  async function deviceStoreWith(text: string, fileName: string) {
    const files = new Map<string, StoredFile>();
    const service = createDeviceAttachmentService({
      get: (hash) => Promise.resolve(files.get(hash)),
      put: (hash, file) => {
        files.set(hash, file);
        return Promise.resolve();
      },
    });
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hash = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const upload = await service.reserve({
      clientHash: hash,
      sizeBytes: bytes.length,
      mimeType: "application/pdf",
      fileName,
    });
    await upload.send(new Blob([bytes]));
    return {
      service,
      ref: `attachment://v1:${hash}` as const,
    };
  }

  it("gives the editor's file buttons the draft's private store while it is open, and lists its files", async () => {
    const { service, ref } = await deviceStoreWith("%PDF-kept", "kept.pdf");
    const getSpy = vi.spyOn(service, "get");
    const draft = makeInvoiceDraft("draft-files", "INV-27");
    draft.state.global = {
      ...draft.state.global,
      baseInvoice: ref,
      timeTrackingReport: `attachment://v1:${"f".repeat(64)}`,
    };
    mockDraftLocations.set("draft-files", "device");
    mockDraftAttachments.set("draft-files", service);
    mockDocumentById.mockReturnValue([draft, vi.fn()]);

    mounted = mountReact(
      <DraftEditor
        id="draft-files"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    expect((await readOpenDraftFile("draft-files", ref)).kind).toBe("found");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const text = mounted.container.textContent;
    expect(text).toContain("Files in this draft");
    expect(text).toContain("kept.pdf");
    expect(text).toContain("File not on this device. Attach it again.");

    const download = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.getAttribute("aria-label") === "Download kept.pdf",
    );
    expect(download).not.toBeNull();
    await act(async () => {
      download?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(getSpy).toHaveBeenCalledWith(ref, { documentId: "draft-files" });

    mounted.unmount();
    mounted = null;
    expect((await readOpenDraftFile("draft-files", ref)).kind).toBe("missing");
  });

  it("says when files can't be kept with the draft in this browser", () => {
    mockDraftLocations.set("draft-nofiles", "device");
    mockDocumentById.mockReturnValue([
      makeInvoiceDraft("draft-nofiles", "INV-28"),
      vi.fn(),
    ]);
    mounted = mountReact(
      <DraftEditor
        id="draft-nofiles"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(mounted.container.textContent).toContain(
      "This browser can\u2019t keep files with drafts.",
    );
  });
});
