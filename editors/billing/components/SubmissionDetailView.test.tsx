import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindPHStoreToWindow,
  createPHStore,
  subscribePHStore,
} from "@powerhousedao/reactor-browser";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";
import type * as EditorGuards from "../private/editor-guards.js";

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

// The real guard (useEditorGuards -> holdPrivateAttachmentService) stands in
// for PublishedInvoice, so the hold/swap ordering is the production one. Only
// the heavy invoice editor it embeds is left out.
vi.mock("../private/index.js", async () => {
  const guards = await vi.importActual<typeof EditorGuards>(
    "../private/editor-guards.js",
  );
  return {
    PublishedInvoice: () => {
      guards.useEditorGuards();
      return <div data-testid="published-invoice" />;
    },
  };
});

import { SubmissionDetailView } from "./SubmissionDetailView.js";

const HASH_A = "a".repeat(64);
const REF_A = `attachment://v1:${HASH_A}`;

function makeDetail(): SubmissionDetail {
  return {
    id: "sub-detail-1",
    documentId: "inv-doc-99",
    contributor: {
      address: "0x1111111111111111111111111111111111111111",
      name: "Alice",
    },
    invoiceNo: "INV-099",
    issuerName: "Alice Consulting",
    currency: "USD",
    total: 1000,
    status: "ISSUED",
    submittedAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    payAfter: null,
    rejection: null,
    replaces: null,
    replacedBy: null,
    can: [],
    invoice: {
      invoiceNo: "INV-099",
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
          description: "Work",
          quantity: 1,
          currency: "USD",
          taxPercent: 0,
          unitPriceTaxExcl: 1000,
          unitPriceTaxIncl: 1000,
          totalPriceTaxExcl: 1000,
          totalPriceTaxIncl: 1000,
          lineItemTag: [],
          receipts: [],
        },
      ],
      totalPriceTaxExcl: 1000,
      totalPriceTaxIncl: 1000,
      baseInvoice: REF_A,
      timeTrackingReport: null,
    },
    evidence: [{ ref: REF_A, kind: "baseInvoice", label: "Invoice-099.pdf" }],
    payments: [],
    history: [],
  };
}

function renderDetail(endpointUrl: string, strict: boolean) {
  const tree = (
    <SubmissionDetailView
      detail={makeDetail()}
      organizationName="Powerhouse"
      endpointUrl={endpointUrl}
      meAddress="0x1111111111111111111111111111111111111111"
      meRoles={["contributor"]}
      loading={false}
      onBack={vi.fn()}
      onRunCommand={vi.fn(() => Promise.resolve())}
    />
  );
  return mountReact(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

function button(tree: MountedTree, text: string) {
  return tree.container.findOne(
    (el) => el.tagName === "BUTTON" && el.textContent.includes(text),
  );
}

describe("SubmissionDetailView (organization attachments scoped to Shared files)", () => {
  let mounted: MountedTree | null = null;
  const initialService = {
    name: "initial-service",
    reserve: vi.fn(),
    stat: vi.fn(),
    get: vi.fn(),
    getDownloadTarget: vi.fn(),
  };
  let seen: unknown[] = [];
  let unsubscribe: () => void = () => undefined;
  let store: ReturnType<typeof createPHStore>;

  beforeEach(() => {
    store = createPHStore({
      attachmentService: initialService,
    });
    bindPHStoreToWindow(store);
    seen = [store.attachmentService];
    unsubscribe = subscribePHStore(
      store,
      () => seen.push(store.attachmentService),
      "attachmentService",
    );
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    unsubscribe();
  });

  for (const strict of [false, true]) {
    it(`never installs the organization service globally; the private guard holds from mount to unmount (${strict ? "StrictMode" : "plain"})`, async () => {
      mounted = renderDetail("https://org.example/graphql/billing-api", strict);

      expect(mounted.container.textContent).toContain("Shared files");
      expect(mounted.container.textContent).toContain("Invoice-099.pdf");
      // Every value the global slot ever held is the original service or the
      // refusing private guard, never an organization service.
      const guard = store.attachmentService;
      expect(guard).not.toBe(initialService);
      expect(new Set(seen.filter((v) => v !== initialService))).toEqual(
        new Set([guard]),
      );
      // The guard still refuses; Shared files got a working scoped client.
      await expect(
        (guard as typeof initialService).reserve({
          clientHash: "a".repeat(64),
          sizeBytes: 1,
          mimeType: "application/pdf",
          fileName: "x.pdf",
        }),
      ).rejects.toThrow(/private drafts/i);
      expect(button(mounted, "Download")?.disabled).toBe(false);

      mounted.unmount();
      mounted = null;
      expect(store.attachmentService).toBe(initialService);
    });
  }

  it("gives Shared files no client at all when the endpoint is untrusted", () => {
    mounted = renderDetail(
      "http://untrusted.example/graphql/billing-api",
      false,
    );

    expect(button(mounted, "Download")?.disabled).toBe(true);
    expect(mounted.container.textContent).toContain(
      "Connect to the organization Switchboard",
    );
    // Not even the global service is used as a fallback.
    expect(store.attachmentService).not.toBe(initialService);
    expect(
      seen.every((v) => v === initialService || v === store.attachmentService),
    ).toBe(true);
  });
});
