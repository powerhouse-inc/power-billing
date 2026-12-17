/**
 * Ticket 27 / ADR 0020: on Submit, every file attached to the private draft
 * is listed checked with its bytes from private storage; the contributor can
 * untick any; exactly the checked files upload and appear on the published
 * invoice; a file whose bytes are not on this device never blocks the others.
 */
import { createHash } from "node:crypto";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { invoiceActions } from "../../../subgraphs/billing-api/invoice.js";
import {
  evidence as validateEvidence,
  invoiceSnapshot,
} from "../../../subgraphs/billing-api/validation.js";
import type { DraftFileReadResult } from "../lib/evidence.js";
import type { OrgAttachmentClient } from "../lib/orgAttachments.js";
import { openDraftAttachments } from "../private/attachments.js";
import {
  FILE_NOT_ON_DEVICE,
  createDeviceAttachmentService,
} from "../private/draft-files.js";
import type { FileBytesBackend, StoredFile } from "../private/draft-files.js";
import { SubmitConfirmationDialog } from "./SubmitConfirmationDialog.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

const realSetTimeout = globalThis.setTimeout;
const flush = (ms = 30) =>
  new Promise<void>((resolve) => realSetTimeout(resolve, ms));

const hashOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const refOf = (text: string) => `attachment://v1:${hashOf(text)}` as const;

const BASE = "%PDF-base-invoice";
const TIME = "day,hours\nMon,8";
const RECEIPT = "png-receipt-bytes";

function draftState(): InvoiceState {
  const party = {
    id: null,
    name: "Alice",
    address: null,
    contactInfo: null,
    paymentRouting: null,
    country: null,
  };
  return {
    status: "DRAFT",
    invoiceNo: "INV-27-1",
    dateIssued: "2026-12-16",
    dateDue: null,
    dateDelivered: null,
    issuer: party,
    payer: { ...party, name: "Powerhouse" },
    currency: "USD",
    lineItems: [
      {
        id: "line-1",
        description: "Travel",
        quantity: 1,
        currency: "USD",
        taxPercent: 0,
        unitPriceTaxExcl: 100,
        unitPriceTaxIncl: 100,
        totalPriceTaxExcl: 100,
        totalPriceTaxIncl: 100,
        lineItemTag: [],
        receipts: [refOf(RECEIPT)],
      },
    ],
    totalPriceTaxExcl: 100,
    totalPriceTaxIncl: 100,
    notes: "",
    rejections: [],
    payments: [],
    payAfter: null,
    invoiceTags: [],
    exported: { timestamp: null, exportedLineItems: [] },
    closureReason: null,
    baseInvoice: refOf(BASE),
    timeTrackingReport: refOf(TIME),
  };
}

const RECEIPT_FILE = new File([RECEIPT], "taxi.png", { type: "image/png" });
const FILES = new Map<string, File>([
  [refOf(BASE), new File([BASE], "invoice.pdf", { type: "application/pdf" })],
  [refOf(TIME), new File([TIME], "hours.csv", { type: "text/csv" })],
  [refOf(RECEIPT), RECEIPT_FILE],
]);

/** The organization's attachment client: real hashes, records each upload. */
function orgClient() {
  const uploaded: string[] = [];
  const preprocess = vi.fn(async (file: File) => {
    const hash = createHash("sha256")
      .update(new Uint8Array(await file.arrayBuffer()))
      .digest("hex");
    return {
      ref: `attachment://v1:${hash}`,
      hash,
      sizeBytes: file.size,
      options: {
        clientHash: hash,
        sizeBytes: file.size,
        mimeType: file.type,
        fileName: file.name,
      },
      blob: file,
    };
  });
  const upload = vi.fn(
    (input: { preprocessed: { ref: string; hash: string; blob: File } }) => {
      uploaded.push(input.preprocessed.blob.name);
      return Promise.resolve({
        hash: input.preprocessed.hash,
        ref: input.preprocessed.ref,
        header: {},
      });
    },
  );
  return {
    client: { preprocess, upload } as unknown as OrgAttachmentClient,
    preprocess,
    upload,
    uploaded,
  };
}

type Confirmed = {
  evidence: Array<{ ref: string; kind: string; lineItemId?: string }>;
  invoice: Record<string, unknown> & {
    baseInvoice: string | null;
    timeTrackingReport: string | null;
    lineItems: Array<{ receipts: string[] }>;
  };
};

/** The published invoice's file refs, as billing-api builds them. */
function publishedRefs(payload: Confirmed): string[] {
  const invoice = invoiceSnapshot(payload.invoice);
  const evidence = validateEvidence(
    payload.evidence,
    invoice.lineItems.map((line) => line.id),
  );
  return invoiceActions(invoice, evidence, "2026-12-16").flatMap((action) => {
    const input = action.input as Record<string, unknown>;
    return [input.baseInvoice, input.timeTrackingReport, input.receipt].filter(
      (value): value is string => typeof value === "string",
    );
  });
}

function checkboxes(tree: MountedTree) {
  return tree.container.findAll(
    (el) => el.tagName === "INPUT" && el.type === "checkbox",
  );
}

function submitButton(tree: MountedTree) {
  return tree.container.findOne(
    (el) =>
      el.tagName === "BUTTON" && el.textContent.includes("Submit for payment"),
  );
}

function mount(
  props: {
    readDraftFile?: (ref: string) => Promise<DraftFileReadResult>;
    client?: OrgAttachmentClient;
    onConfirm?: (payload: unknown) => Promise<void>;
    draftId?: string;
  } = {},
) {
  return mountReact(
    <SubmitConfirmationDialog
      draftId={props.draftId ?? "draft-27"}
      draftRevision={4}
      state={draftState()}
      organizationName="Powerhouse"
      sourceLabel="Saved on this device"
      endpointUrl="https://org.example/graphql/billing-api"
      rejectedSubmissions={[]}
      attachmentClientOverride={props.client ?? orgClient().client}
      {...(props.readDraftFile ? { readDraftFile: props.readDraftFile } : {})}
      onConfirm={props.onConfirm ?? (() => Promise.resolve())}
      onClose={vi.fn()}
    />,
  );
}

const readAll = (ref: string): Promise<DraftFileReadResult> => {
  const file = FILES.get(ref);
  return Promise.resolve(
    file
      ? { kind: "found", file }
      : { kind: "missing", reason: FILE_NOT_ON_DEVICE },
  );
};

describe("Submit dialog: files in the private draft (ticket 27, ADR 0020)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("lists every file attached to the invoice checked by default, and publishes all of them", async () => {
    const org = orgClient();
    const onConfirm = vi.fn((_payload: unknown) => Promise.resolve());
    mounted = mount({ readDraftFile: readAll, client: org.client, onConfirm });
    await act(async () => {
      await flush();
    });

    const boxes = checkboxes(mounted);
    expect(boxes).toHaveLength(3);
    expect(boxes.every((box) => box.checked)).toBe(true);
    expect(mounted.container.textContent).toContain("invoice.pdf");
    expect(mounted.container.textContent).toContain("taxi.png");
    expect(mounted.container.textContent).toContain("3 files selected");
    // Reading the draft's files uploads nothing to the organization.
    expect(org.preprocess).not.toHaveBeenCalled();
    expect(org.upload).not.toHaveBeenCalled();

    await act(async () => {
      submitButton(mounted as MountedTree)?.click();
      await flush();
    });
    expect(org.uploaded.sort()).toEqual([
      "hours.csv",
      "invoice.pdf",
      "taxi.png",
    ]);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const payload = onConfirm.mock.calls[0]?.[0] as Confirmed;
    expect(payload.invoice.baseInvoice).toBe(refOf(BASE));
    expect(payload.invoice.timeTrackingReport).toBe(refOf(TIME));
    expect(payload.invoice.lineItems[0]?.receipts).toEqual([refOf(RECEIPT)]);
    expect(publishedRefs(payload).sort()).toEqual(
      [refOf(BASE), refOf(TIME), refOf(RECEIPT)].sort(),
    );
  });

  it("an unticked file is neither uploaded nor on the published invoice", async () => {
    const org = orgClient();
    const onConfirm = vi.fn((_payload: unknown) => Promise.resolve());
    mounted = mount({ readDraftFile: readAll, client: org.client, onConfirm });
    await act(async () => {
      await flush();
    });
    const timeBox = checkboxes(mounted).find((box) =>
      box.parentNode?.textContent.includes("hours.csv"),
    );
    act(() => {
      timeBox?.click();
    });
    expect(timeBox?.checked).toBe(false);

    await act(async () => {
      submitButton(mounted as MountedTree)?.click();
      await flush();
    });
    expect(org.uploaded.sort()).toEqual(["invoice.pdf", "taxi.png"]);
    const payload = onConfirm.mock.calls[0]?.[0] as Confirmed;
    expect(payload.evidence.map((e) => e.ref)).not.toContain(refOf(TIME));
    expect(payload.invoice.timeTrackingReport).toBeNull();
    expect(publishedRefs(payload)).not.toContain(refOf(TIME));
    expect(publishedRefs(payload).sort()).toEqual(
      [refOf(BASE), refOf(RECEIPT)].sort(),
    );
  });

  it("shows a file whose bytes are not on this device as unchecked, and it never blocks the others", async () => {
    const org = orgClient();
    const onConfirm = vi.fn((_payload: unknown) => Promise.resolve());
    const readSome = (ref: string): Promise<DraftFileReadResult> =>
      ref === refOf(RECEIPT)
        ? Promise.resolve({ kind: "missing", reason: FILE_NOT_ON_DEVICE })
        : readAll(ref);
    mounted = mount({ readDraftFile: readSome, client: org.client, onConfirm });
    await act(async () => {
      await flush();
    });

    expect(mounted.container.textContent).toContain(
      "File not on this device. Attach it again.",
    );
    const receiptBox = checkboxes(mounted).find((box) =>
      box.parentNode?.textContent.includes("File not on this device"),
    );
    expect(receiptBox?.checked).toBe(false);
    expect(receiptBox?.disabled).toBe(true);
    // Clicking it does not check it without a file.
    act(() => {
      receiptBox?.click();
    });
    expect(receiptBox?.checked).toBe(false);

    await act(async () => {
      submitButton(mounted as MountedTree)?.click();
      await flush();
    });
    expect(org.uploaded.sort()).toEqual(["hours.csv", "invoice.pdf"]);
    const payload = onConfirm.mock.calls[0]?.[0] as Confirmed;
    expect(payload.invoice.lineItems[0]?.receipts).toEqual([]);
    expect(publishedRefs(payload)).not.toContain(refOf(RECEIPT));
  });

  it("checks a missing file once the contributor attaches it again", async () => {
    mounted = mount({
      readDraftFile: () =>
        Promise.resolve({ kind: "missing", reason: FILE_NOT_ON_DEVICE }),
    });
    await act(async () => {
      await flush();
    });
    expect(checkboxes(mounted).every((box) => !box.checked)).toBe(true);
    const chooser = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.type === "file" &&
        (el.getAttribute("aria-label") ?? "").startsWith(
          "Choose file for Line 1",
        ),
    );
    act(() => {
      chooser?.selectFiles([RECEIPT_FILE]);
    });
    const receiptBox = checkboxes(mounted).find((box) =>
      box.parentNode?.textContent.includes("taxi.png"),
    );
    expect(receiptBox?.checked).toBe(true);
    expect(receiptBox?.disabled).toBe(false);
    expect(receiptBox?.parentNode?.textContent).not.toContain(
      "File not on this device",
    );
  });

  it("does not submit while the draft's files are still being read", async () => {
    const onConfirm = vi.fn((_payload: unknown) => Promise.resolve());
    mounted = mount({
      readDraftFile: () => new Promise<DraftFileReadResult>(() => undefined),
      onConfirm,
    });
    await act(async () => {
      await flush();
    });
    expect(mounted.container.textContent).toContain("Loading file…");
    expect(submitButton(mounted)?.disabled).toBe(true);
    await act(async () => {
      submitButton(mounted as MountedTree)?.click();
      await flush();
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("reads the bytes from the private store of the draft open in Billing", async () => {
    const files = new Map<string, StoredFile>();
    const backend: FileBytesBackend = {
      get: (hash) => Promise.resolve(files.get(hash)),
      put: (hash, file) => {
        files.set(hash, file);
        return Promise.resolve();
      },
      delete: (hash) => {
        files.delete(hash);
        return Promise.resolve();
      },
    };
    const service = createDeviceAttachmentService(backend);
    for (const text of [BASE, TIME]) {
      const upload = await service.reserve({
        clientHash: hashOf(text),
        sizeBytes: new Blob([text]).size,
        mimeType: "application/pdf",
        fileName: text === BASE ? "kept-invoice.pdf" : "kept-hours.csv",
      });
      await upload.send(new Blob([text]));
    }
    const release = openDraftAttachments({
      draftId: "draft-open",
      location: "device",
      service,
    });
    try {
      const org = orgClient();
      const onConfirm = vi.fn((_payload: unknown) => Promise.resolve());
      mounted = mount({ draftId: "draft-open", client: org.client, onConfirm });
      await act(async () => {
        await flush();
      });
      expect(mounted.container.textContent).toContain("kept-invoice.pdf");
      expect(mounted.container.textContent).toContain(
        "File not on this device. Attach it again.",
      );
      expect(org.upload).not.toHaveBeenCalled();
      await act(async () => {
        submitButton(mounted as MountedTree)?.click();
        await flush();
      });
      expect(org.uploaded.sort()).toEqual([
        "kept-hours.csv",
        "kept-invoice.pdf",
      ]);
      const payload = onConfirm.mock.calls[0]?.[0] as Confirmed;
      expect(payload.invoice.baseInvoice).toBe(refOf(BASE));
    } finally {
      release();
    }
  });
});
