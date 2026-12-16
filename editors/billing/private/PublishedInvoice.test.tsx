import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";

const {
  mockEditorDocumentProvider,
  mockUseDocumentById,
  mockUseDocument,
  mockDocumentToolbar,
  mockToolbarUndoButton,
  mockStore,
} = vi.hoisted(() => {
  const mockStore: { attachmentService: unknown } = {
    attachmentService: null,
  };
  return {
    mockEditorDocumentProvider: vi.fn(() => {
      throw new Error(
        "EditorDocumentProvider must not mount on PublishedInvoice",
      );
    }),
    mockUseDocumentById: vi.fn(() => {
      throw new Error(
        "DocumentNotFoundError: local reactor must not be queried",
      );
    }),
    mockUseDocument: vi.fn(() => {
      throw new Error(
        "DocumentNotFoundError: local reactor must not be queried",
      );
    }),
    mockDocumentToolbar: vi.fn(() => {
      throw new Error("DocumentToolbar must not mount on PublishedInvoice");
    }),
    mockToolbarUndoButton: vi.fn(() => {
      throw new Error("ToolbarUndoButton must not mount on PublishedInvoice");
    }),
    mockStore,
  };
});

vi.mock("@powerhousedao/reactor-browser", () => ({
  EditorDocumentProvider: mockEditorDocumentProvider,
  useDocumentById: mockUseDocumentById,
  useDocument: mockUseDocument,
  getPHStore: () => mockStore,
  setAttachmentService: (service: unknown) => {
    mockStore.attachmentService = service;
  },
}));

vi.mock("@powerhousedao/design-system/connect", () => ({
  DocumentToolbar: mockDocumentToolbar,
  ToolbarUndoButton: mockToolbarUndoButton,
}));

vi.mock("@powerhousedao/invoice/editors", () => ({
  Invoice: {
    Component: () => {
      throw new Error(
        "Invoice.Component must not mount on PublishedInvoice (it mounts DocumentToolbar)",
      );
    },
  },
}));

import { PublishedInvoice } from "./PublishedInvoice.js";

function makePublishedState(
  overrides: Partial<InvoiceState> = {},
): InvoiceState {
  return {
    status: "ACCEPTED",
    invoiceNo: "ALI-2026-006",
    dateIssued: "2026-12-16T00:00:00.000Z",
    dateDue: "2026-12-30T00:00:00.000Z",
    dateDelivered: null,
    issuer: {
      id: null,
      name: "Alice Consulting",
      address: null,
      contactInfo: null,
      paymentRouting: null,
      country: null,
    },
    payer: {
      id: null,
      name: "Acme Foundation",
      address: null,
      contactInfo: null,
      paymentRouting: null,
      country: null,
    },
    currency: "USD",
    lineItems: [
      {
        id: "line-1",
        description: "Design work",
        quantity: 8,
        currency: "USD",
        taxPercent: 0,
        unitPriceTaxExcl: 500,
        unitPriceTaxIncl: 500,
        totalPriceTaxExcl: 4000,
        totalPriceTaxIncl: 4000,
        lineItemTag: [],
        receipts: [],
      },
    ],
    totalPriceTaxExcl: 4000,
    totalPriceTaxIncl: 4000,
    notes: null,
    rejections: [],
    payments: [],
    payAfter: null,
    invoiceTags: [],
    exported: { timestamp: null, exportedLineItems: [] },
    closureReason: null,
    baseInvoice: null,
    timeTrackingReport: null,
    ...overrides,
  };
}

describe("PublishedInvoice (issue 5 dates & issue 9 no Connect DocumentNotFoundError)", () => {
  let mounted: MountedTree | null = null;
  const initialService = { name: "initial-service" };

  beforeEach(() => {
    mockStore.attachmentService = initialService;
    mockEditorDocumentProvider.mockClear();
    mockUseDocumentById.mockClear();
    mockUseDocument.mockClear();
    mockDocumentToolbar.mockClear();
    mockToolbarUndoButton.mockClear();
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("renders outside Connect's EditorDocumentProvider and DocumentToolbar without querying the local reactor (issue 9)", () => {
    mounted = mountReact(<PublishedInvoice state={makePublishedState()} />);

    expect(mockEditorDocumentProvider).not.toHaveBeenCalled();
    expect(mockUseDocumentById).not.toHaveBeenCalled();
    expect(mockUseDocument).not.toHaveBeenCalled();
    expect(mockDocumentToolbar).not.toHaveBeenCalled();
    expect(mockToolbarUndoButton).not.toHaveBeenCalled();

    const text = mounted.container.textContent;
    expect(text).toContain("ALI-2026-006");
    expect(text).toContain("Alice Consulting");
    expect(text).toContain("Acme Foundation");
    expect(text).toContain("Design work");
    expect(text).toContain("$4,000.00");

    // Editor guards remain armed while mounted and restore on unmount.
    expect(mockStore.attachmentService).not.toBe(initialService);
    mounted.unmount();
    mounted = null;
    expect(mockStore.attachmentService).toBe(initialService);
  });

  it("formats Issued and optional Due/Delivered ISO timestamps consistently with no raw ISO strings (issue 5)", () => {
    mounted = mountReact(
      <PublishedInvoice
        state={makePublishedState({
          dateIssued: "2026-12-16T00:00:00.000Z",
          dateDue: "2026-12-30T00:00:00.000Z",
          dateDelivered: "2026-12-15T14:30:00.000Z",
        })}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("16 Dec 2026");
    expect(text).toContain("30 Dec 2026");
    expect(text).toContain("15 Dec 2026");
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  });
});
