import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { utils } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type * as ReactorBrowser from "@powerhousedao/reactor-browser";
import type { DocumentDispatch } from "@powerhousedao/reactor-browser";
import { act } from "react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";
import type { DraftLocation } from "./workspace.js";

const mockDownloadIds: (string | undefined)[] = [];
let mockDownloadFn = vi.fn<() => Promise<void>>(() => Promise.resolve());
const mockDocumentById =
  vi.fn<(id: string) => [InvoiceDocument, DocumentDispatch]>();
const mockUndo = vi.fn((_id: string) => Promise.resolve());
const mockRedo = vi.fn((_id: string) => Promise.resolve());
const mockSave: { problem: string | null } = { problem: null };
const mockDraftLocations = new Map<string, DraftLocation>();
const mockDraftAttachments = new Map<string, unknown>();
const mockSpace: { closed: string | null; writeProblem: string | null } = {
  closed: null,
  writeProblem: null,
};
const mockEditorDispatch: { current: DocumentDispatch | null } = {
  current: null,
};
const mockReadHistory = vi.fn((_scope: string) =>
  Promise.resolve([] as unknown[]),
);
const mockRevisionHistory: {
  props: {
    operations: readonly unknown[];
    isLoading: boolean;
    scope: string;
    scopes: readonly string[];
    onClose: () => void;
  } | null;
} = { props: null };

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
          readHistory: mockReadHistory,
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

vi.mock("./kept-draft.js", () => ({
  useKeptDraft: (id: string) => {
    const [document, dispatch] = mockDocumentById(id);
    return {
      document,
      dispatch,
      problem: mockSave.problem,
      undo: () => mockUndo(id),
      redo: () => mockRedo(id),
    };
  },
  saveDraftFile: (document: InvoiceDocument) => {
    mockDownloadIds.push(document.header.id);
    return mockDownloadFn();
  },
}));

vi.mock("./kept-documents.js", () => ({
  undoRedoOf: () => ({ canUndo: true, canRedo: true }),
}));

vi.mock("@powerhousedao/design-system/connect", () => ({
  Icon: () => null,
  ToolbarButton: (props: ComponentProps<"button">) => (
    <button type="button" {...props} />
  ),
  ToolbarHistoryButton: (props: {
    document?: InvoiceDocument;
    onClick?: () => void;
  }) => (
    <button
      type="button"
      aria-label="Open document revision history"
      disabled={!props.document}
      onClick={props.onClick}
    >
      History
    </button>
  ),
  RevisionHistory: (props: NonNullable<typeof mockRevisionHistory.props>) => {
    mockRevisionHistory.props = props;
    return (
      <div data-testid="mock-revision-history">
        <button
          type="button"
          aria-label="Close history"
          onClick={props.onClose}
        >
          Close
        </button>
        {props.operations.length} operations
      </div>
    );
  },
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
    mockSave.problem = null;
    mockUndo.mockClear();
    mockRedo.mockClear();
    mockEditorDispatch.current = null;
    mockReadHistory.mockReset();
    mockReadHistory.mockImplementation(() => Promise.resolve([]));
    mockRevisionHistory.props = null;
  });

  it("opens the history of changes in place of the form from the bar, and the form comes back on close (ticket 43)", async () => {
    const draft = makeInvoiceDraft("draft-ops-1", "INV-303");
    mockDraftLocations.set("draft-ops-1", "device");
    mockDocumentById.mockReturnValue([draft, vi.fn()]);
    const operations = [
      { index: 0, action: { type: "EDIT_INVOICE" } },
      { index: 1, action: { type: "UNDO" } },
    ];
    mockReadHistory.mockImplementation(() => Promise.resolve(operations));
    mounted = mountReact(
      <DraftEditor
        id="draft-ops-1"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    const container = mounted.container;
    const editor = () =>
      container.findOne(
        (el) => el.getAttribute("data-testid") === "mock-invoice-editor",
      );
    const view = () =>
      container.findOne(
        (el) => el.getAttribute("data-testid") === "mock-revision-history",
      );
    const historyButton = container.findOne(
      (el) =>
        el.getAttribute("aria-label") === "Open document revision history",
    );
    // In the bar, after undo and redo and before Download .phd.
    const actions = container.findOne((el) => el.className === "bp-actions");
    const labels = (
      actions?.findAll((el) => el.tagName === "BUTTON") ?? []
    ).map((el) => el.getAttribute("aria-label") ?? el.textContent);
    expect(labels.slice(0, 3)).toEqual([
      "Undo",
      "Redo",
      "Open document revision history",
    ]);
    expect(labels[3]).toContain("Download .phd");
    expect(historyButton?.disabled).toBe(false);
    expect(editor()).not.toBeNull();
    expect(view()).toBeNull();

    await act(async () => {
      historyButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(editor()).toBeNull();
    expect(view()).not.toBeNull();
    expect(mockReadHistory).toHaveBeenCalledWith("global");
    expect(mockRevisionHistory.props).toMatchObject({
      operations,
      isLoading: false,
      scope: "global",
    });
    expect(mockRevisionHistory.props?.scopes).toContain("global");
    // The device-only warning stays above the history.
    expect(container.textContent).toContain("only on this device");

    // The view's own close button brings the form back.
    await act(async () => {
      container
        .findOne((el) => el.getAttribute("aria-label") === "Close history")
        ?.click();
      await Promise.resolve();
    });
    expect(view()).toBeNull();
    expect(editor()).not.toBeNull();

    // The bar's button opens and closes it too.
    await act(async () => {
      historyButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(view()).not.toBeNull();
    await act(async () => {
      historyButton?.click();
      await Promise.resolve();
    });
    expect(view()).toBeNull();
    expect(editor()).not.toBeNull();
  });

  it("reads the history again after an edit, an undo or a redo changes the draft (ticket 43)", async () => {
    const first = makeInvoiceDraft("draft-ops-2", "INV-1");
    mockDraftLocations.set("draft-ops-2", "personal");
    mockDocumentById.mockReturnValue([first, vi.fn()]);
    mockReadHistory.mockImplementation(() =>
      Promise.resolve([{ index: 0, action: { type: "EDIT_INVOICE" } }]),
    );
    const element = (
      <DraftEditor
        id="draft-ops-2"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />
    );
    mounted = mountReact(element);
    await act(async () => {
      mounted?.container
        .findOne(
          (el) =>
            el.getAttribute("aria-label") === "Open document revision history",
        )
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(mockReadHistory).toHaveBeenCalledTimes(1);
    expect(mockRevisionHistory.props?.operations).toHaveLength(1);

    // An undo adds an operation: the revision moves and the view reads again.
    const undone = {
      ...first,
      header: {
        ...first.header,
        revision: { ...first.header.revision, global: 2 },
        lastModifiedAtUtcIso: "2026-12-17T10:00:00.000Z",
      },
    };
    mockDocumentById.mockReturnValue([undone, vi.fn()]);
    mockReadHistory.mockImplementation(() =>
      Promise.resolve([
        { index: 0, action: { type: "EDIT_INVOICE" } },
        { index: 1, action: { type: "UNDO" } },
      ]),
    );
    await act(async () => {
      mounted?.rerender(
        <DraftEditor
          id="draft-ops-2"
          onBack={vi.fn()}
          onSubmit={vi.fn(() => Promise.resolve())}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(mockReadHistory).toHaveBeenCalledTimes(2);
    expect(mockRevisionHistory.props?.operations).toHaveLength(2);
  });

  it.each(["device", "personal"] as const)(
    "offers Undo and Redo for a draft kept in the %s place, and guards both (M5)",
    async (location) => {
      const draft = makeInvoiceDraft("draft-history-1", "INV-202");
      mockDraftLocations.set("draft-history-1", location);
      mockDocumentById.mockReturnValue([draft, vi.fn()]);
      const inConnect = { undo: vi.fn(), redo: vi.fn() };
      for (const write of [inConnect.undo, inConnect.redo]) {
        write.mockResolvedValue({ readable: Promise.resolve({}) });
      }
      const { undo, redo } =
        location === "device" ? { undo: mockUndo, redo: mockRedo } : inConnect;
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
          client: { write: inConnect },
          reactorModule: { syncModule: { syncManager: {} } },
        },
      };
      try {
        const press = () =>
          act(async () => {
            for (const label of ["Undo", "Redo"]) {
              const button = mounted?.container.findOne(
                (el) => el.getAttribute("aria-label") === label,
              );
              expect(button?.disabled).toBe(false);
              button?.click();
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          });
        await press();
        expect(undo.mock.calls.map(([id]: unknown[]) => id)).toEqual([
          "draft-history-1",
        ]);
        expect(redo).toHaveBeenCalledTimes(1);
        // Connect has nothing of a draft that is kept on this device.
        expect(inConnect.undo).toHaveBeenCalledTimes(
          location === "device" ? 0 : 1,
        );

        // When the draft write check refuses, neither runs and the reason is shown.
        mockSpace.writeProblem =
          "Your private draft is linked to another drive.";
        await press();
        expect(undo).toHaveBeenCalledTimes(1);
        expect(redo).toHaveBeenCalledTimes(1);
        expect(mounted.container.textContent).toContain(
          "Your private draft is linked to another drive.",
        );
      } finally {
        if (prevPh === undefined) delete win.ph;
        else win.ph = prevPh;
      }
    },
  );

  it("says when a change could not be saved on this device, and keeps the form open (ADR 0029)", () => {
    mockDraftLocations.set("draft-full", "device");
    mockDocumentById.mockReturnValue([
      makeInvoiceDraft("draft-full", "INV-9"),
      vi.fn(),
    ]);
    mockSave.problem = "There is no room left on this device.";
    mounted = mountReact(
      <DraftEditor
        id="draft-full"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    const alert = mounted.container.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alert?.textContent).toContain("There is no room left");
    expect(
      mounted.container.findOne(
        (el) => el.getAttribute("data-testid") === "mock-invoice-editor",
      ),
    ).not.toBeNull();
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
    expect(mockDownloadIds).toContain("draft-device-1");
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
    expect(text).toContain("Kept on your personal drive");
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
      delete: (hash) => {
        files.delete(hash);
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

describe("DraftEditor styling contract and portalled panel scoping (ticket 39)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    mockDraftLocations.clear();
    mockSpace.closed = null;
  });

  function bodyClasses(
    el: { className: string } = (
      globalThis as unknown as { document: { body: { className: string } } }
    ).document.body,
  ): string[] {
    return el.className.split(/\s+/).filter(Boolean);
  }

  it("marks document.body with bp-draft-open only while an invoice draft is open, and removes it on unmount", () => {
    const draft = makeInvoiceDraft("draft-body-1", "INV-39");
    mockDraftLocations.set("draft-body-1", "device");
    mockDocumentById.mockReturnValue([draft, vi.fn()]);

    mounted = mountReact(
      <DraftEditor
        id="draft-body-1"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    const bodyEl = (
      globalThis as unknown as { document: { body: { className: string } } }
    ).document.body;
    expect(bodyClasses(bodyEl)).toContain("bp-draft-open");

    mounted.unmount();
    mounted = null;
    expect(bodyClasses(bodyEl)).not.toContain("bp-draft-open");
  });

  it("keeps bp-draft-open until the last mounted draft unmounts, and omits it on notices", () => {
    // Missing draft renders a Notice, not the invoice editor: no body class.
    mockDraftLocations.clear();
    mounted = mountReact(
      <DraftEditor
        id="missing-draft"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    const missingBody = (
      globalThis as unknown as { document: { body: { className: string } } }
    ).document.body;
    expect(bodyClasses(missingBody)).not.toContain("bp-draft-open");
    mounted.unmount();
    mounted = null;

    // Two overlapping drafts: removing one keeps the class until the second unmounts.
    const d1 = makeInvoiceDraft("draft-a", "INV-A");
    const d2 = makeInvoiceDraft("draft-b", "INV-B");
    mockDraftLocations.set("draft-a", "device");
    mockDraftLocations.set("draft-b", "device");
    mockDocumentById.mockImplementation((id) => [
      id === "draft-a" ? d1 : d2,
      vi.fn(),
    ]);

    mounted = mountReact(
      <>
        <DraftEditor
          id="draft-a"
          onBack={vi.fn()}
          onSubmit={vi.fn(() => Promise.resolve())}
        />
        <DraftEditor
          id="draft-b"
          onBack={vi.fn()}
          onSubmit={vi.fn(() => Promise.resolve())}
        />
      </>,
    );
    const bodyEl = (
      globalThis as unknown as { document: { body: { className: string } } }
    ).document.body;
    expect(bodyClasses(bodyEl)).toContain("bp-draft-open");

    mounted.rerender(
      <DraftEditor
        id="draft-b"
        onBack={vi.fn()}
        onSubmit={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(bodyClasses(bodyEl)).toContain("bp-draft-open");

    mounted.unmount();
    mounted = null;
    expect(bodyClasses(bodyEl)).not.toContain("bp-draft-open");
  });

  it("styles embedded invoice fields, triggers, date pickers and line-item table in both themes with ticket 33 tokens", () => {
    const privateCss = readFileSync(
      resolve(import.meta.dirname, "../../../design-system/private.css"),
      "utf8",
    );
    const normalized = privateCss.replace(/\s+/g, " ");
    const billingCss = readFileSync(
      resolve(import.meta.dirname, "../../../design-system/billing.css"),
      "utf8",
    );

    // .bp-draft exposes the --bp-* token bridge and dark color-scheme.
    expect(normalized).toMatch(/\.bp-draft[,{].*--bp-surface:/);
    expect(normalized).toMatch(/\.dark \.bp-draft[,{\s]/);

    // Text inputs, textarea, select triggers and date picker input use ticket 33 tokens in both themes.
    expect(normalized).toMatch(
      /\.bp-draft \.invoice-editor input:not\([^)]*\)[^{]*\{[^}]*background:\s*var\(--bp-surface\)\s*!important/,
    );
    expect(normalized).toMatch(
      /\.bp-draft \.invoice-editor textarea[^{]*\{[^}]*border:\s*1px solid var\(--bp-field\)\s*!important/,
    );
    expect(normalized).toMatch(
      /\.bp-draft \.invoice-editor button\[role="combobox"\][^{]*\{[^}]*background:\s*var\(--bp-surface\)\s*!important/,
    );
    expect(normalized).toContain(
      '.bp-draft .invoice-editor button[role="combobox"]:hover:not(:disabled)',
    );
    expect(normalized).toContain(
      ".bp-draft .invoice-editor .base-picker__input",
    );
    expect(normalized).toMatch(
      /\.bp-draft \.invoice-editor \.base-picker__input input[^{]*\{[^}]*background:\s*transparent\s*!important/,
    );

    // Labels, checkboxes, validation messages and line-item table are styled.
    expect(normalized).toMatch(
      /\.bp-draft \.invoice-editor label[^{]*\{[^}]*color:\s*var\(--bp-text\)\s*!important/,
    );
    expect(normalized).toContain(".bp-draft .invoice-editor table");
    expect(normalized).toContain(".bp-draft .invoice-editor thead tr");
    expect(normalized).toContain(".bp-draft .invoice-editor tbody tr:hover");
    expect(normalized).toContain(
      '.bp-draft .invoice-editor [data-type="warning"]',
    );

    // Old dark-only --bl-rail/--bl-line overrides in billing.css are removed so they don't beat private.css.
    expect(billingCss).not.toContain("dark:bg-charcoal-900");
  });

  it("scopes portalled select and date-picker panels to body.bp-draft-open without leaking globally", () => {
    const privateCss = readFileSync(
      resolve(import.meta.dirname, "../../../design-system/private.css"),
      "utf8",
    );
    const normalized = privateCss.replace(/\s+/g, " ");

    const selectPanelSelector =
      'body.bp-draft-open [data-radix-popper-content-wrapper] > [role="dialog"]:has(.select__content)';
    const datePanelSelector = "body.bp-draft-open .base-picker__popover";

    // The draft's select and country panels share every My profile panel
    // rule (ticket 33), so both get the same values in both themes.
    const rules = [
      ...privateCss
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\s+/g, " ")
        .matchAll(/([^{}]+)\{([^}]*)\}/g),
    ].map((m) => ({
      selectors: m[1].split(/,(?![^(]*\))/).map((s) => s.trim()),
      body: m[2],
    }));
    const profilePanelRules = rules.filter((r) =>
      r.selectors.some((s) => /^(\.dark )?\.bp-select-panel\b/.test(s)),
    );
    expect(profilePanelRules.length).toBeGreaterThanOrEqual(10);
    for (const r of profilePanelRules) {
      const dark = r.selectors.some((s) => s.startsWith(".dark .bp-select"));
      expect(
        r.selectors.some((s) =>
          s.startsWith(
            dark ? `.dark ${selectPanelSelector}` : selectPanelSelector,
          ),
        ),
        r.selectors.join(", "),
      ).toBe(true);
    }
    const panel = rules.find((r) => r.selectors.includes(selectPanelSelector));
    expect(panel?.body).toContain(
      "background: var(--popover, #ffffff) !important",
    );
    expect(panel?.selectors).toContain(".bp-select-panel");
    for (const part of [
      ".select__list",
      ".select__search",
      "[cmdk-empty]",
      ":is(.select__list-item, .select__list-item-favorite)",
    ]) {
      expect(normalized).toContain(`${selectPanelSelector} ${part}`);
    }

    // Date picker popover rules (light + dark fallback + calendar parts).
    const dateAt = normalized.indexOf(`${datePanelSelector} {`);
    expect(dateAt).toBeGreaterThan(-1);
    const dateRule = normalized.slice(dateAt, normalized.indexOf("}", dateAt));
    expect(dateRule).toContain("var(--popover");
    expect(dateRule).toContain("var(--popover-foreground");
    expect(dateRule).toContain("var(--border");
    expect(dateRule).toContain("!important");
    expect(normalized).toContain(`.dark ${datePanelSelector}`);
    expect(normalized).toContain(`${datePanelSelector} .date-picker__calendar`);
    expect(normalized).toContain(
      `${datePanelSelector} .date-picker__day-button`,
    );
    expect(normalized).toContain(
      `${datePanelSelector} .date-picker__date-footer`,
    );

    // No selector in private.css may target portalled panels without .bp-select-panel, .bp-draft, or body.bp-draft-open.
    for (const { selectors } of rules) {
      for (const selector of selectors) {
        if (
          /select__content|select__list|select__search|base-picker__popover|date-picker__|data-radix-popper-content-wrapper/.test(
            selector,
          )
        ) {
          expect(selector).toMatch(
            /^(?:\.dark\s+)?(?:\.bp-select-panel|\.bp-draft\b|body\.bp-draft-open\b)/,
          );
        }
      }
    }
  });
});
