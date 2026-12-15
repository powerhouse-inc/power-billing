import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  UseAttachmentPreviewInput,
  UseAttachmentPreviewReturn,
} from "@powerhousedao/reactor-browser";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import type { OrgAttachmentClient } from "../lib/orgAttachments.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

const mockSaveAttachment = vi.fn();
let mockAttachmentsClient: OrgAttachmentClient | undefined;
const mockPreviewCalls: UseAttachmentPreviewInput[] = [];
let mockPreviewReturn: UseAttachmentPreviewReturn;

vi.mock("@powerhousedao/reactor-browser", () => ({
  useAttachments: () => mockAttachmentsClient,
  useAttachmentPreview: (input: UseAttachmentPreviewInput) => {
    mockPreviewCalls.push(input);
    return mockPreviewReturn;
  },
}));

import { EvidenceSection } from "./EvidenceSection.js";

const HASH_A = "a".repeat(64);
const REF_A = `attachment://v1:${HASH_A}`;

function makeSubmissionDetail(
  overrides?: Partial<SubmissionDetail>,
): SubmissionDetail {
  return {
    id: "sub-1",
    documentId: "inv-doc-42",
    contributor: {
      address: "0x1111111111111111111111111111111111111111",
      name: "Alice",
    },
    invoiceNo: "INV-008",
    issuerName: "Alice Consulting",
    currency: "USD",
    total: 3250,
    status: "ISSUED",
    submittedAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    payAfter: null,
    rejection: null,
    replaces: null,
    replacedBy: null,
    can: ["accept", "reject"],
    invoice: {
      invoiceNo: "INV-008",
      dateIssued: "2026-12-15",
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
        name: "Powerhouse",
        address: null,
        contactInfo: null,
        paymentRouting: null,
        country: null,
      },
      currency: "USD",
      lineItems: [
        {
          id: "line-1",
          description: "Design review",
          quantity: 5,
          currency: "USD",
          taxPercent: 0,
          unitPriceTaxExcl: 650,
          unitPriceTaxIncl: 650,
          totalPriceTaxExcl: 3250,
          totalPriceTaxIncl: 3250,
          lineItemTag: [],
          receipts: [],
        },
      ],
      totalPriceTaxExcl: 3250,
      totalPriceTaxIncl: 3250,
      baseInvoice: REF_A,
      timeTrackingReport: null,
    },
    evidence: [
      {
        ref: REF_A,
        kind: "baseInvoice",
        label: "Invoice-008.pdf",
      },
    ],
    payments: [],
    history: [],
    ...overrides,
  };
}

describe("EvidenceSection (submission detail download & preview)", () => {
  let mounted: MountedTree | null = null;

  beforeEach(() => {
    mockSaveAttachment.mockReset();
    mockSaveAttachment.mockResolvedValue(undefined);
    mockAttachmentsClient = {
      saveAttachment: mockSaveAttachment,
    } as unknown as OrgAttachmentClient;
    mockPreviewCalls.length = 0;
    mockPreviewReturn = {
      url: "blob:https://connect.example/pdf-1",
      header: {
        hash: HASH_A,
        mimeType: "application/pdf",
        fileName: "Invoice-008.pdf",
        sizeBytes: 24576,
        extension: "pdf",
        status: "available",
        source: "sync",
        createdAtUtc: "2026-12-15T10:00:00.000Z",
        lastAccessedAtUtc: "2026-12-15T10:00:00.000Z",
        expiresAtUtc: null,
      },
      loading: false,
      error: undefined,
      stage: "done",
      progress: {
        percent: 100,
        loaded: 24576,
        total: 24576,
        indeterminate: false,
      },
      attempt: 1,
      maxAttempts: 3,
      lastError: undefined,
    };
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("downloads via useAttachments().saveAttachment with detail.documentId and ev.label", async () => {
    mounted = mountReact(<EvidenceSection detail={makeSubmissionDetail()} />);

    const downloadBtn = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Download"),
    );
    expect(downloadBtn).not.toBeNull();
    expect(downloadBtn?.disabled).toBe(false);

    await act(async () => {
      downloadBtn?.click();
      await Promise.resolve();
    });

    expect(mockSaveAttachment).toHaveBeenCalledTimes(1);
    expect(mockSaveAttachment).toHaveBeenCalledWith(
      { documentId: "inv-doc-42", ref: REF_A },
      { fileName: "Invoice-008.pdf" },
    );
  });

  it("opens inline PDF preview lazily via useAttachmentPreview with documentId", () => {
    mounted = mountReact(<EvidenceSection detail={makeSubmissionDetail()} />);

    // Does not eagerly download previews before user asks
    expect(mockPreviewCalls).toHaveLength(0);

    const previewBtn = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Preview"),
    );
    expect(previewBtn).not.toBeNull();

    act(() => {
      previewBtn?.click();
    });

    expect(mockPreviewCalls).toHaveLength(1);
    expect(mockPreviewCalls[0]).toMatchObject({
      documentId: "inv-doc-42",
      ref: REF_A,
    });

    const iframe = mounted.container.findOne((el) => el.tagName === "IFRAME");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("src")).toBe(
      "blob:https://connect.example/pdf-1",
    );
    expect(mounted.container.textContent).toContain("24.0 KB");
  });

  it('shows "This file is not available to you." on refusal without revealing existence', async () => {
    const refusalError = Object.assign(
      new Error("Attachment not found: secret-hash"),
      { name: "AttachmentNotFound" },
    );
    mockSaveAttachment.mockRejectedValueOnce(refusalError);
    mockPreviewReturn = {
      ...mockPreviewReturn,
      url: undefined,
      header: undefined,
      error: refusalError,
      stage: "error",
    };

    mounted = mountReact(<EvidenceSection detail={makeSubmissionDetail()} />);

    // Download refusal
    const downloadBtn = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Download"),
    );
    await act(async () => {
      downloadBtn?.click();
      await Promise.resolve();
    });

    const downloadAlert = mounted.container.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(downloadAlert?.textContent).toContain(
      "This file is not available to you.",
    );
    expect(downloadAlert?.textContent).not.toMatch(
      /not found|exist|secret-hash/i,
    );

    // Preview refusal
    const previewBtn = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Preview"),
    );
    act(() => {
      previewBtn?.click();
    });

    const alerts = mounted.container.findAll(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alerts.length).toBeGreaterThanOrEqual(2);
    for (const alert of alerts) {
      expect(alert.textContent).toContain("This file is not available to you.");
      expect(alert.textContent).not.toMatch(/not found|exist/i);
    }
  });

  it("disables download and preview cleanly when detail.documentId is null", () => {
    mounted = mountReact(
      <EvidenceSection detail={makeSubmissionDetail({ documentId: null })} />,
    );

    const buttons = mounted.container.findAll((el) => el.tagName === "BUTTON");
    expect(buttons.length).toBe(2);
    for (const btn of buttons) {
      expect(btn.disabled).toBe(true);
    }
    expect(mounted.container.textContent).toContain(
      "not available until this submission is linked",
    );
  });
});
