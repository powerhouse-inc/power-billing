import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  UseAttachmentPreviewInput,
  UseAttachmentPreviewReturn,
} from "@powerhousedao/reactor-browser";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import type { OrgAttachmentClient } from "../lib/orgAttachments.js";
import {
  HASH_A,
  REF_A,
  findButton,
  findByLabel,
  makeDetail,
  mount,
} from "./test-fixtures.js";
import type { FakeElement } from "./testDom.js";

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

function makeSubmissionDetail(
  overrides?: Partial<SubmissionDetail>,
): SubmissionDetail {
  return makeDetail({
    documentId: "inv-doc-42",
    evidence: [{ ref: REF_A, kind: "baseInvoice", label: "Invoice-008.pdf" }],
    ...overrides,
  });
}

describe("EvidenceSection (submission detail download & preview)", () => {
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

  it("downloads via useAttachments().saveAttachment with detail.documentId and ev.label", async () => {
    const mounted = mount(<EvidenceSection detail={makeSubmissionDetail()} />);

    const downloadBtn = findButton(mounted, "Download");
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
    const mounted = mount(<EvidenceSection detail={makeSubmissionDetail()} />);

    // Does not eagerly download previews before user asks
    expect(mockPreviewCalls).toHaveLength(0);

    const previewBtn = findButton(mounted, "Preview");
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

    const mounted = mount(<EvidenceSection detail={makeSubmissionDetail()} />);

    // Download refusal
    const downloadBtn = findButton(mounted, "Download");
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
    const previewBtn = findButton(mounted, "Preview");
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

  describe("image zoom (ticket 40)", () => {
    const IMAGE_URL = "blob:https://connect.example/receipt-1";

    function openImagePreview() {
      mockPreviewReturn = {
        ...mockPreviewReturn,
        url: IMAGE_URL,
        header: {
          ...mockPreviewReturn.header!,
          mimeType: "image/png",
          fileName: "receipt.png",
          extension: "png",
        },
      };
      const mounted = mount(
        <EvidenceSection
          detail={makeSubmissionDetail({
            evidence: [{ ref: REF_A, kind: "receipt", label: "receipt.png" }],
          })}
        />,
      );
      act(() => findButton(mounted, "Preview")?.click());
      return mounted;
    }

    const image = (mounted: ReturnType<typeof mount>) =>
      mounted.container.findOne((el) => el.tagName === "IMG");

    /** The image reports its size, as a browser does once it has loaded. */
    function loadImage(mounted: ReturnType<typeof mount>, w = 800, h = 600) {
      const img = image(mounted)!;
      Object.assign(img, { naturalWidth: w, naturalHeight: h });
      act(() => {
        img.dispatchEvent(new Event("load") as never);
      });
    }

    const scaleOf = (mounted: ReturnType<typeof mount>) =>
      image(mounted)?.style.transform ?? "";

    function fire(
      target: FakeElement,
      type: string,
      init: Record<string, unknown>,
    ) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true });
      Object.assign(event, init);
      act(() => {
        target.dispatchEvent(event as never);
      });
      return event;
    }

    it("shows the fetched image in a fixed frame with zoom in, zoom out and reset that change the scale", () => {
      const mounted = openImagePreview();
      expect(image(mounted)?.getAttribute("src")).toBe(IMAGE_URL);
      expect(mockPreviewCalls).toHaveLength(1);
      loadImage(mounted);

      const frame = mounted.container.findOne((el) =>
        el.className.includes("bl-zoom-frame"),
      )!;
      // 800×600 fits a 480px-high frame at 640×480 and keeps that size.
      expect(frame.style.width).toBe("640px");
      expect(frame.style.height).toBe("480px");
      expect(scaleOf(mounted)).toContain("scale(1)");

      const zoomIn = findByLabel(mounted, "Zoom in")!;
      const zoomOut = findByLabel(mounted, "Zoom out")!;
      expect(zoomOut.disabled).toBe(true);

      act(() => zoomIn.click());
      act(() => zoomIn.click());
      expect(scaleOf(mounted)).toContain("scale(1.5)");
      expect(findByLabel(mounted, "Reset zoom, now 150%")).not.toBeNull();
      expect(zoomOut.disabled).toBe(false);

      act(() => zoomOut.click());
      expect(scaleOf(mounted)).toContain("scale(1.25)");

      act(() => findByLabel(mounted, "Reset zoom, now 125%")?.click());
      expect(scaleOf(mounted)).toContain("translate(0px, 0px) scale(1)");
      // The frame never changed size.
      expect(frame.style.width).toBe("640px");

      for (let i = 0; i < 20; i += 1) act(() => zoomIn.click());
      expect(scaleOf(mounted)).toContain("scale(5)");
      expect(zoomIn.disabled).toBe(true);
    });

    it("zooms with the wheel or a pinch over the image and pans by dragging, within the frame", () => {
      const mounted = openImagePreview();
      loadImage(mounted);
      const frame = mounted.container.findOne((el) =>
        el.className.includes("bl-zoom-frame"),
      )!;
      Object.assign(frame, {
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 640,
          height: 480,
        }),
      });

      // Wheel up (or a pinch out) over the centre zooms in and is kept from scrolling the page.
      const wheel = fire(frame, "wheel", {
        deltaY: -120,
        clientX: 320,
        clientY: 240,
      });
      expect(wheel.defaultPrevented).toBe(true);
      expect(scaleOf(mounted)).toMatch(/scale\(1\.19\d*\)/);

      act(() => findByLabel(mounted, "Zoom in")?.click());
      expect(frame.getAttribute("data-zoomed")).toBe("true");
      const before = scaleOf(mounted);

      fire(frame, "mousedown", { clientX: 300, clientY: 200 });
      expect(frame.getAttribute("data-zoomed")).toBe("dragging");
      fire(frame, "mousemove", { clientX: 340, clientY: 230 });
      expect(scaleOf(mounted)).not.toBe(before);
      expect(scaleOf(mounted)).toMatch(/^translate\(40px, 30px\)/);
      // Dragging far stops at the image's edge.
      fire(frame, "mousemove", { clientX: 5000, clientY: 5000 });
      const match = /translate\(([\d.]+)px, ([\d.]+)px\)/.exec(
        scaleOf(mounted),
      );
      expect(Number(match?.[1])).toBeLessThan(640);
      expect(Number(match?.[2])).toBeLessThan(480);
      fire(frame, "mouseup", {});
      expect(frame.getAttribute("data-zoomed")).toBe("true");

      // Wheel down all the way returns to 100% and centres the image.
      for (let i = 0; i < 20; i += 1) {
        fire(frame, "wheel", { deltaY: 120, clientX: 0, clientY: 0 });
      }
      expect(scaleOf(mounted)).toBe("translate(0px, 0px) scale(1)");
    });

    it("gives a PDF preview no zoom controls", () => {
      const mounted = mount(
        <EvidenceSection detail={makeSubmissionDetail()} />,
      );
      act(() => findButton(mounted, "Preview")?.click());
      expect(
        mounted.container.findOne((el) => el.tagName === "IFRAME"),
      ).not.toBeNull();
      expect(findByLabel(mounted, "Zoom in")).toBeNull();
      expect(findByLabel(mounted, "Zoom out")).toBeNull();
      expect(mounted.container.textContent).not.toContain("100%");
    });

    it("closes the preview with Escape and returns focus to its Preview button", () => {
      const mounted = openImagePreview();
      const zoomIn = findByLabel(mounted, "Zoom in")!;
      zoomIn.focus();
      const event = new Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(event, { key: "Escape" });
      act(() => {
        zoomIn.dispatchEvent(event as never);
      });

      expect(event.defaultPrevented).toBe(true);
      expect(findByLabel(mounted, "Preview of receipt.png")).toBeNull();
      const previewButton = findButton(mounted, "Preview");
      expect(previewButton?.ownerDocument?.activeElement).toBe(previewButton);
    });
  });

  it("disables download and preview cleanly when detail.documentId is null", () => {
    const mounted = mount(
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
