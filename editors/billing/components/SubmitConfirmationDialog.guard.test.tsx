import { createHash } from "node:crypto";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindPHStoreToWindow,
  createPHStore,
} from "@powerhousedao/reactor-browser";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { holdPrivateAttachmentService } from "../private/attachments.js";
import { SubmitConfirmationDialog } from "./SubmitConfirmationDialog.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

// reactor-browser decides at import time whether it runs in a browser; give it
// a window so its store setters work under Vitest's Node environment.
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  g.window ??= {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    location: { href: "https://connect.example/" },
  };
});

const realSetTimeout = globalThis.setTimeout;
const flush = (ms = 60) =>
  new Promise<void>((resolve) => realSetTimeout(resolve, ms));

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
    invoiceNo: "INV-GUARD-1",
    dateIssued: "2026-12-15",
    dateDue: null,
    dateDelivered: null,
    issuer: party,
    payer: { ...party, name: "Powerhouse" },
    currency: "USD",
    lineItems: [
      {
        id: "line-1",
        description: "Work",
        quantity: 1,
        currency: "USD",
        taxPercent: 0,
        unitPriceTaxExcl: 100,
        unitPriceTaxIncl: 100,
        totalPriceTaxExcl: 100,
        totalPriceTaxIncl: 100,
        lineItemTag: [],
        receipts: [],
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
    baseInvoice: null,
    timeTrackingReport: null,
  };
}

describe("SubmitConfirmationDialog with the real private-draft guard held", () => {
  let mounted: MountedTree | null = null;
  const calls: Array<{ url: string; method: string }> = [];

  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method });
        if (method === "POST") {
          return new Response(JSON.stringify({ reservationId: "res-1" }), {
            status: 201,
          });
        }
        const bytes = new Uint8Array(
          await new Response(init?.body as Blob).arrayBuffer(),
        );
        const hash = createHash("sha256").update(bytes).digest("hex");
        return new Response(
          JSON.stringify({ hash, ref: `attachment://v1:${hash}` }),
          { status: 200 },
        );
      }),
    );
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.unstubAllGlobals();
  });

  it("uploads to the organization host with the locally computed ref and leaves the guard installed", async () => {
    const initial = {
      reserve: vi.fn(),
      stat: vi.fn(),
      get: vi.fn(),
      getDownloadTarget: vi.fn(),
    };
    const store = createPHStore({ attachmentService: initial });
    bindPHStoreToWindow(store);
    const release = holdPrivateAttachmentService();
    const guard = store.attachmentService;
    expect(guard).not.toBe(initial);

    const bytes = "%PDF-guard-test";
    const expectedHash = createHash("sha256").update(bytes).digest("hex");
    const onConfirm = vi.fn((_input: unknown) => Promise.resolve());

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-guard"
        draftRevision={1}
        state={draftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );
    // The guard is untouched on open.
    expect(store.attachmentService).toBe(guard);

    const input = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("aria-label") === "Choose base invoice file",
    );
    act(() => {
      input?.selectFiles([
        new File([bytes], "Invoice.pdf", { type: "application/pdf" }),
      ]);
    });
    const submit = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Submit for payment"),
    );
    await act(async () => {
      submit?.click();
      await flush();
    });

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const sent = onConfirm.mock.calls[0]?.[0] as {
      evidence: Array<{ ref: string }>;
    };
    expect(sent.evidence[0]?.ref).toBe(`attachment://v1:${expectedHash}`);
    // Every request went to the organization Switchboard, and only there.
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.url.startsWith("https://org.example/"))).toBe(
      true,
    );
    // The private guard is still the installed global service, and still refuses.
    expect(store.attachmentService).toBe(guard);
    await expect(
      guard?.reserve({
        clientHash: expectedHash,
        sizeBytes: 1,
        mimeType: "application/pdf",
        fileName: "x.pdf",
      }),
    ).rejects.toThrow(/private drafts/i);

    release();
    expect(store.attachmentService).toBe(initial);
  });
});
