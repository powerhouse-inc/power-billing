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

  it("shows every field a reviewer and payer need: parties, bank and wallet, unit prices, tax, subtotals and tags (ticket 20)", () => {
    mounted = mountReact(
      <PublishedInvoice
        state={makePublishedState({
          currency: "EUR",
          issuer: {
            id: { taxId: "NL123456789B01", corpRegId: "KVK-778899" },
            name: "Alice Consulting",
            address: {
              streetAddress: "Keizersgracht 1",
              extendedAddress: null,
              city: "Amsterdam",
              postalCode: "1015 CJ",
              country: "NL",
              stateProvince: null,
            },
            contactInfo: { email: "alice@example.org", tel: "+31 20 555 0101" },
            country: "NL",
            paymentRouting: {
              bank: {
                name: "ING Bank",
                accountNum: "NL91INGB0417164300",
                accountType: "CHECKING",
                beneficiary: "Alice Consulting BV",
                BIC: "INGBNL2A",
                SWIFT: null,
                ABA: null,
                memo: "ALI-2026-006",
                address: {
                  streetAddress: "Bijlmerdreef 106",
                  extendedAddress: null,
                  city: "Amsterdam",
                  postalCode: "1102 CT",
                  country: "NL",
                  stateProvince: null,
                },
                intermediaryBank: null,
              },
              wallet: {
                chainName: "Base",
                chainId: "8453",
                address: "0x2222222222222222222222222222222222222222",
                rpc: null,
              },
            },
          },
          payer: {
            id: { taxId: "CH-999.888.777", corpRegId: null },
            name: "Acme Foundation",
            address: {
              streetAddress: "Bahnhofstrasse 2",
              extendedAddress: null,
              city: "Zug",
              postalCode: "6300",
              country: "CH",
              stateProvince: null,
            },
            contactInfo: null,
            paymentRouting: null,
            country: "CH",
          },
          lineItems: [
            {
              id: "line-1",
              description: "Design work",
              quantity: 8,
              currency: "EUR",
              taxPercent: 21,
              unitPriceTaxExcl: 500,
              unitPriceTaxIncl: 605,
              totalPriceTaxExcl: 4000,
              totalPriceTaxIncl: 4840,
              lineItemTag: [
                { dimension: "project", value: "P-7", label: "Website" },
              ],
              receipts: [],
            },
          ],
          totalPriceTaxExcl: 4000,
          totalPriceTaxIncl: 4840,
          invoiceTags: [{ dimension: "budget", value: "Q4", label: null }],
        })}
      />,
    );

    const text = mounted.container.textContent;
    // Issuer and payer legal entities
    expect(text).toContain("NL123456789B01");
    expect(text).toContain("KVK-778899");
    expect(text).toContain("Keizersgracht 1, 1015 CJ Amsterdam, NL");
    expect(text).toContain("alice@example.org");
    expect(text).toContain("+31 20 555 0101");
    expect(text).toContain("CH-999.888.777");
    expect(text).toContain("Bahnhofstrasse 2, 6300 Zug, CH");
    // Payment routing: bank and wallet
    expect(text).toContain("Pay to");
    expect(text).toContain("Alice Consulting BV");
    expect(text).toContain("ING Bank");
    expect(text).toContain("NL91INGB0417164300");
    expect(text).toContain("INGBNL2A");
    expect(text).toContain("Checking");
    expect(text).toContain("Bijlmerdreef 106");
    expect(text).toContain("Base");
    expect(text).toContain("8453");
    expect(text).toContain("0x2222222222222222222222222222222222222222");
    // Line unit price, tax %, line totals, subtotals and tags
    expect(text).toContain("€500.00");
    expect(text).toContain("21%");
    expect(text).toContain("€4,000.00");
    expect(text).toContain("€4,840.00");
    expect(text).toContain("€840.00");
    expect(text).toContain("project: Website");
    expect(text).toContain("budget: Q4");

    // Read-only: no form controls and nothing to dispatch.
    const controls = mounted.container.findAll(
      (el) =>
        el.tagName === "INPUT" ||
        el.tagName === "TEXTAREA" ||
        el.tagName === "SELECT" ||
        el.tagName === "BUTTON",
    );
    expect(controls).toHaveLength(0);
    expect(mockDocumentToolbar).not.toHaveBeenCalled();
  });

  it("says plainly when the invoice has no bank account or wallet (ticket 20)", () => {
    mounted = mountReact(<PublishedInvoice state={makePublishedState()} />);
    expect(mounted.container.textContent).toContain(
      "No bank account or wallet on this invoice.",
    );
  });
});
