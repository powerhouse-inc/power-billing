import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { BillingCommandError } from "../lib/billingClient.js";
import type { LockedSubmission } from "../lib/evidence.js";
import type { OrgAttachmentClient } from "../lib/orgAttachments.js";
import { SubmitConfirmationDialog } from "./SubmitConfirmationDialog.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

const HASH_A = "a".repeat(64);
const REF_A = `attachment://v1:${HASH_A}`;

function makeDraftState(): InvoiceState {
  return {
    status: "DRAFT",
    invoiceNo: "INV-07G-1",
    dateIssued: "2026-12-15",
    dateDue: null,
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
        description: "Engineering work",
        quantity: 8,
        currency: "USD",
        taxPercent: 0,
        unitPriceTaxExcl: 250,
        unitPriceTaxIncl: 250,
        totalPriceTaxExcl: 2000,
        totalPriceTaxIncl: 2000,
        lineItemTag: [],
        receipts: [],
      },
    ],
    totalPriceTaxExcl: 2000,
    totalPriceTaxIncl: 2000,
    notes: "Private note that must never leak",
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

function makeFakeAttachmentClient(): {
  client: OrgAttachmentClient;
  preprocess: ReturnType<typeof vi.fn>;
  upload: ReturnType<typeof vi.fn>;
} {
  const preprocess = vi.fn((file: Blob) =>
    Promise.resolve({
      ref: REF_A,
      hash: HASH_A,
      sizeBytes: file.size,
      options: {
        clientHash: HASH_A,
        sizeBytes: file.size,
        mimeType: file.type || "application/octet-stream",
        fileName: file instanceof File ? file.name : "file.pdf",
      },
      blob: file,
    }),
  );
  const upload = vi.fn(
    (
      _input: unknown,
      opts?: { onProgress?: (p: Record<string, unknown>) => void },
    ) => {
      opts?.onProgress?.({
        stage: "uploading",
        loaded: 10,
        total: 10,
        indeterminate: false,
      });
      return Promise.resolve({
        hash: HASH_A,
        ref: REF_A,
        header: {
          hash: HASH_A,
          mimeType: "application/pdf",
          fileName: "Invoice.pdf",
          sizeBytes: 10,
          extension: "pdf",
          status: "available",
          source: "local",
          createdAtUtc: "2026-12-15T22:00:00.000Z",
          lastAccessedAtUtc: "2026-12-15T22:00:00.000Z",
          expiresAtUtc: null,
        },
      });
    },
  );
  return {
    client: { preprocess, upload } as unknown as OrgAttachmentClient,
    preprocess,
    upload,
  };
}

const realSetTimeout = globalThis.setTimeout;

async function waitUntil(check: () => boolean, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) break;
    await new Promise<void>((resolve) => realSetTimeout(resolve, 5));
  }
}

async function flushAsync() {
  await new Promise<void>((resolve) => realSetTimeout(resolve, 25));
}

describe("SubmitConfirmationDialog (evidence upload + EVIDENCE_PENDING retry)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.useRealTimers();
  });

  it("uploads picked files only on Submit (never on file pick) and sends uploaded refs in submit", async () => {
    const { client, preprocess, upload } = makeFakeAttachmentClient();
    const onConfirm = vi.fn((_input: unknown) => Promise.resolve());
    const onClose = vi.fn();

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-1"
        draftRevision={3}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );

    const fileInput = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("aria-label") === "Choose base invoice file",
    );
    expect(fileInput).not.toBeNull();

    const pdf = new File(["%PDF-1.7-test"], "Invoice-07G.pdf", {
      type: "application/pdf",
    });

    // Picking a file must NOT trigger any upload while still reviewing
    act(() => {
      fileInput?.selectFiles([pdf]);
    });
    expect(preprocess).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(mounted.container.textContent).toContain("Invoice-07G.pdf");

    // Click Submit for payment
    const submitBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Submit for payment"),
    );
    expect(submitBtn).not.toBeNull();

    await act(async () => {
      submitBtn?.click();
      await flushAsync();
    });

    expect(preprocess).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const call = onConfirm.mock.calls[0]?.[0] as {
      draftId: string;
      submissionKey: string;
      evidence: Array<{ ref: string; kind: string; label: string }>;
      invoice: { baseInvoice?: string | null };
    };
    expect(call.draftId).toBe("draft-1");
    expect(call.submissionKey).toMatch(/^sub-[0-9a-f]{64}$/);
    expect(call.evidence).toEqual([
      { ref: REF_A, kind: "baseInvoice", label: "Invoice-07G.pdf" },
    ]);
    expect(call.invoice.baseInvoice).toBe(REF_A);
  });

  it("keeps the dialog open on EVIDENCE_PENDING and retries automatically with the exact same submissionKey", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { client, upload } = makeFakeAttachmentClient();
    const seenKeys: string[] = [];
    const onConfirm = vi
      .fn()
      .mockImplementationOnce((payload: { submissionKey: string }) => {
        seenKeys.push(payload.submissionKey);
        return Promise.reject(
          new BillingCommandError({
            code: "EVIDENCE_PENDING",
            message: "Evidence file is not available on the server yet.",
          }),
        );
      })
      .mockImplementationOnce((payload: { submissionKey: string }) => {
        seenKeys.push(payload.submissionKey);
        return Promise.resolve();
      });

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-retry"
        draftRevision={5}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        pendingRetryDelaysMs={[50, 100]}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    const fileInput = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("aria-label") === "Choose base invoice file",
    );
    act(() => {
      fileInput?.selectFiles([
        new File(["bytes"], "Invoice.pdf", { type: "application/pdf" }),
      ]);
    });

    const submitBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Submit for payment"),
    );

    await act(async () => {
      submitBtn?.click();
      await flushAsync();
    });

    // Dialog stays open in waiting/retrying state
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(mounted.container.textContent).toContain(
      "Finishing file verification",
    );
    expect(mounted.container.textContent).toContain("no duplicate invoice");

    // Advance timer for automatic retry
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60);
      await flushAsync();
    });

    expect(onConfirm).toHaveBeenCalledTimes(2);
    // File was NOT re-uploaded on EVIDENCE_PENDING retry
    expect(upload).toHaveBeenCalledTimes(1);
    // Exact same submissionKey was sent on both attempts
    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[0]).toBe(seenKeys[1]);
  });

  it("falls back to manual Retry submission with the same submissionKey after automatic retries exhaust", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { client } = makeFakeAttachmentClient();
    const seenKeys: string[] = [];
    const pendingError = new BillingCommandError({
      code: "EVIDENCE_PENDING",
      message: "Still waiting on evidence bytes.",
    });

    const onConfirm = vi
      .fn()
      .mockImplementationOnce((payload: { submissionKey: string }) => {
        seenKeys.push(payload.submissionKey);
        return Promise.reject(pendingError);
      })
      .mockImplementationOnce((payload: { submissionKey: string }) => {
        seenKeys.push(payload.submissionKey);
        return Promise.reject(pendingError);
      })
      .mockImplementationOnce((payload: { submissionKey: string }) => {
        seenKeys.push(payload.submissionKey);
        return Promise.resolve();
      });

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-manual-retry"
        draftRevision={2}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        pendingRetryDelaysMs={[25]}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    const submitBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Submit for payment"),
    );

    await act(async () => {
      submitBtn?.click();
      await waitUntil(() => onConfirm.mock.calls.length >= 1);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);

    // Exhaust the 1 auto-retry
    await act(async () => {
      await vi.advanceTimersByTimeAsync(35);
      await waitUntil(() => onConfirm.mock.calls.length >= 2);
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);

    const retryBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Retry submission"),
    );
    expect(retryBtn).not.toBeNull();
    expect(retryBtn?.disabled).toBe(false);

    // Click manual Retry submission
    await act(async () => {
      retryBtn?.click();
      await waitUntil(() => onConfirm.mock.calls.length >= 3);
    });

    expect(onConfirm).toHaveBeenCalledTimes(3);
    expect(seenKeys).toHaveLength(3);
    expect(new Set(seenKeys).size).toBe(1);
  });

  it("uploads nothing when the contributor goes back before Submit, and says what happens to files a refused submission leaves behind (L2)", async () => {
    const { client, preprocess, upload } = makeFakeAttachmentClient();
    const onConfirm = vi.fn((_input: unknown) => Promise.resolve());
    const onClose = vi.fn();

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-back"
        draftRevision={1}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("only when you select Submit for payment");
    expect(text).toContain(
      "If Powerhouse refuses the submission, files already uploaded stay stored with Powerhouse",
    );
    expect(text).toContain("Billing cannot delete them");

    const fileInput = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("aria-label") === "Choose base invoice file",
    );
    act(() => {
      fileInput?.selectFiles([
        new File(["secret"], "Private.pdf", { type: "application/pdf" }),
      ]);
    });
    const back = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Back to draft"),
    );
    expect(back).not.toBeNull();
    await act(async () => {
      back?.click();
      await flushAsync();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(preprocess).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("never uploads unchecked files", async () => {
    const { client, preprocess, upload } = makeFakeAttachmentClient();
    const onConfirm = vi.fn((_input: unknown) => Promise.resolve());

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-unchecked"
        draftRevision={1}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    const fileInput = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("aria-label") === "Choose base invoice file",
    );
    act(() => {
      fileInput?.selectFiles([
        new File(["secret"], "Private.pdf", { type: "application/pdf" }),
      ]);
    });

    const checkbox = mounted.container.findOne(
      (el) => el.tagName === "INPUT" && el.type === "checkbox",
    );
    expect(checkbox).not.toBeNull();
    act(() => {
      checkbox?.click();
    });

    const submitBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Submit for payment"),
    );
    await act(async () => {
      submitBtn?.click();
      await flushAsync();
    });

    expect(preprocess).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const call = onConfirm.mock.calls[0]?.[0] as { evidence: unknown[] };
    expect(call.evidence).toEqual([]);
  });

  it("refuses to upload if no trusted organization Switchboard endpoint is available", async () => {
    const onConfirm = vi.fn((_input: unknown) => Promise.resolve());

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-local-only"
        draftRevision={1}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl={null}
        rejectedSubmissions={[]}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    const fileInput = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("aria-label") === "Choose base invoice file",
    );
    act(() => {
      fileInput?.selectFiles([
        new File(["bytes"], "Invoice.pdf", { type: "application/pdf" }),
      ]);
    });

    const submitBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Submit for payment"),
    );

    await act(async () => {
      submitBtn?.click();
      await Promise.resolve();
    });

    expect(onConfirm).not.toHaveBeenCalled();
    expect(mounted.container.textContent).toContain(
      "this drive isn't connected to your organization",
    );
  });

  function pickBaseInvoice(tree: MountedTree, name = "Invoice.pdf") {
    const fileInput = tree.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("aria-label") === "Choose base invoice file",
    );
    act(() => {
      fileInput?.selectFiles([
        new File(["bytes"], name, { type: "application/pdf" }),
      ]);
    });
  }

  function clickButton(tree: MountedTree, text: string) {
    return tree.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent.includes(text),
    );
  }

  function fileInputs(tree: MountedTree) {
    return tree.container.findAll(
      (el) => el.tagName === "INPUT" && el.type === "file",
    );
  }

  it("locks the evidence once EVIDENCE_PENDING left a claimed key, and retries with the first payload", async () => {
    const { client, upload } = makeFakeAttachmentClient();
    const sent: Array<{
      submissionKey: string;
      evidence: unknown;
      invoice: unknown;
    }> = [];
    const onConfirm = vi
      .fn()
      .mockImplementationOnce((payload: (typeof sent)[number]) => {
        sent.push(payload);
        return Promise.reject(
          new BillingCommandError({
            code: "EVIDENCE_PENDING",
            message: "Evidence file is not available on the server yet.",
          }),
        );
      })
      .mockImplementationOnce((payload: (typeof sent)[number]) => {
        sent.push(payload);
        return Promise.resolve();
      });

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-lock"
        draftRevision={7}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        pendingRetryDelaysMs={[]}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );
    pickBaseInvoice(mounted);
    await act(async () => {
      clickButton(mounted as MountedTree, "Submit for payment")?.click();
      await flushAsync();
    });

    expect(mounted.container.textContent).toContain("Retry submission");
    // No way left to change what was sent under this key.
    expect(fileInputs(mounted)).toHaveLength(0);
    expect(
      mounted.container.findAll(
        (el) => el.tagName === "INPUT" && el.type === "checkbox",
      ),
    ).toHaveLength(0);
    expect(mounted.container.textContent).toContain("edit the draft");
    expect(mounted.container.textContent).toContain("Invoice.pdf");

    await act(async () => {
      clickButton(mounted as MountedTree, "Retry submission")?.click();
      await flushAsync();
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("keeps the lock after closing and reopening the dialog for the same draft revision", async () => {
    const { client, upload } = makeFakeAttachmentClient();
    const sent: Array<{ submissionKey: string; evidence: unknown }> = [];
    let remembered: LockedSubmission | null = null;
    const onConfirm = vi.fn((payload: (typeof sent)[number]) => {
      sent.push(payload);
      return sent.length === 1
        ? Promise.reject(
            new BillingCommandError({
              code: "EVIDENCE_PENDING",
              message: "Still waiting on evidence bytes.",
            }),
          )
        : Promise.resolve();
    });
    const renderDialog = (locked: LockedSubmission | null) => (
      <SubmitConfirmationDialog
        draftId="draft-reopen"
        draftRevision={4}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        pendingRetryDelaysMs={[]}
        lockedSubmission={locked}
        onSubmissionLocked={(l) => {
          remembered = l;
        }}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />
    );

    mounted = mountReact(renderDialog(null));
    pickBaseInvoice(mounted, "First.pdf");
    await act(async () => {
      clickButton(mounted as MountedTree, "Submit for payment")?.click();
      await flushAsync();
    });
    expect(remembered).not.toBeNull();

    // Close, then reopen for the same draft revision.
    mounted.unmount();
    mounted = mountReact(renderDialog(remembered));

    expect(fileInputs(mounted)).toHaveLength(0);
    expect(mounted.container.textContent).toContain("edit the draft");
    expect(mounted.container.textContent).toContain("First.pdf");

    await act(async () => {
      clickButton(mounted as MountedTree, "Resume submission")?.click();
      await flushAsync();
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("sends a single submit when Submit is double-clicked with nothing to upload", async () => {
    const onConfirm = vi.fn(
      (_input: unknown) =>
        new Promise<void>((resolve) => realSetTimeout(resolve, 20)),
    );
    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-double"
        draftRevision={1}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );
    await act(async () => {
      const btn = clickButton(mounted as MountedTree, "Submit for payment");
      btn?.click();
      btn?.click();
      await flushAsync();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("never shares a draft attachment ref without its bytes: a draft that is not open in Billing has none here", async () => {
    const { client, upload } = makeFakeAttachmentClient();
    const onConfirm = vi.fn((_input: unknown) => Promise.resolve());
    const state = { ...makeDraftState(), baseInvoice: REF_A } as InvoiceState;
    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-bare-ref"
        draftRevision={1}
        state={state}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );
    await act(async () => {
      await flushAsync();
    });
    expect(mounted.container.textContent).toContain(
      "Open the draft in Billing to use its files.",
    );
    const checkbox = mounted.container.findOne(
      (el) => el.tagName === "INPUT" && el.type === "checkbox",
    );
    expect(checkbox?.checked).toBe(false);
    // It can't be checked without a file, so no ref without bytes is sent.
    act(() => {
      checkbox?.click();
    });
    expect(checkbox?.checked).toBe(false);
    await act(async () => {
      clickButton(mounted as MountedTree, "Submit for payment")?.click();
      await flushAsync();
    });
    expect(upload).not.toHaveBeenCalled();
    const call = onConfirm.mock.calls[0]?.[0] as {
      evidence: unknown[];
      invoice: { baseInvoice: string | null };
    };
    expect(call.evidence).toEqual([]);
    expect(call.invoice.baseInvoice).toBeNull();
  });

  it("requires a one-line Change note for Resubmit correction and sends it in onConfirm (ADR 0007)", async () => {
    const onConfirm = vi.fn((_input: unknown) => Promise.resolve());
    const returnedSub = {
      id: "sub-returned-1",
      contributor: {
        address: "0x1111111111111111111111111111111111111111",
        name: "Alice",
      },
      invoiceNo: "INV-07G-1",
      issuerName: "Alice Consulting",
      currency: "USD",
      total: 2500,
      status: "REJECTED" as const,
      submittedAt: "2026-12-14T10:00:00.000Z",
      updatedAt: "2026-12-14T11:00:00.000Z",
      payAfter: null,
      rejection: { reason: "Reduce hours from 10 to 8", final: false },
      replaces: null,
      replacedBy: null,
      can: [],
    };

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-corr-1"
        draftRevision={2}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[returnedSub]}
        initialReplacesId="sub-returned-1"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    expect(mounted.container.textContent).toContain(
      "Reduce hours from 10 to 8",
    );
    expect(mounted.container.textContent).toContain("Change note");
    // D14: the file disclosure names the button the contributor will press.
    expect(mounted.container.textContent).toContain(
      "only when you select Resubmit correction",
    );
    expect(mounted.container.textContent).not.toContain("Submit for payment");

    const resubmitBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Resubmit correction"),
    );
    expect(resubmitBtn).not.toBeNull();
    // Disabled until Change note is entered
    expect(resubmitBtn?.disabled).toBe(true);

    const noteInput = mounted.container.findOne(
      (el) => el.tagName === "INPUT" && el.type === "text",
    );
    expect(noteInput).not.toBeNull();
    act(() => {
      noteInput?.setInputValue("Updated hours from 10 to 8");
    });

    expect(resubmitBtn?.disabled).toBe(false);
    await act(async () => {
      resubmitBtn?.click();
      await flushAsync();
    });

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        replaces: "sub-returned-1",
        changeNote: "Updated hours from 10 to 8",
      }),
    );
  });

  it("blocks Resubmit correction when the draft invoice number does not match the returned invoice", () => {
    const state: InvoiceState = {
      ...makeDraftState(),
      invoiceNo: "INV-DIFFERENT",
    };
    const returnedSub = {
      id: "sub-returned-2",
      contributor: {
        address: "0x1111111111111111111111111111111111111111",
        name: "Alice",
      },
      invoiceNo: "INV-07G-1",
      issuerName: "Alice Consulting",
      currency: "USD",
      total: 2500,
      status: "REJECTED" as const,
      submittedAt: "2026-12-14T10:00:00.000Z",
      updatedAt: "2026-12-14T11:00:00.000Z",
      payAfter: null,
      rejection: { reason: "Wrong date", final: false },
      replaces: null,
      replacedBy: null,
      can: [],
    };

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-corr-2"
        draftRevision={2}
        state={state}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[returnedSub]}
        initialReplacesId="sub-returned-2"
        onConfirm={vi.fn(() => Promise.resolve())}
        onClose={vi.fn()}
      />,
    );

    expect(mounted.container.textContent).toContain(
      "A correction must keep invoice number INV-07G-1.",
    );
    const resubmitBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Resubmit correction"),
    );
    expect(resubmitBtn?.disabled).toBe(true);
  });

  it("stays editable after a refusal before any claim (INVALID_INPUT, DUPLICATE_INVOICE) and sends the edited payload (C3, ticket 21)", async () => {
    const { client } = makeFakeAttachmentClient();
    const sent: Array<{ submissionKey: string; changeNote?: string | null }> =
      [];
    const onConfirm = vi
      .fn()
      .mockImplementationOnce((payload: (typeof sent)[number]) => {
        sent.push(payload);
        return Promise.reject(
          new BillingCommandError({
            code: "INVALID_INPUT",
            field: "changeNote",
            message: "Say what changed.",
          }),
        );
      })
      .mockImplementationOnce((payload: (typeof sent)[number]) => {
        sent.push(payload);
        return Promise.reject(
          new BillingCommandError({
            code: "DUPLICATE_INVOICE",
            message: "This invoice number is already used.",
          }),
        );
      })
      .mockImplementationOnce((payload: (typeof sent)[number]) => {
        sent.push(payload);
        return Promise.resolve();
      });
    const unlocked: number[] = [];
    const returnedSub = {
      id: "sub-returned-c3",
      contributor: {
        address: "0x1111111111111111111111111111111111111111",
        name: "Alice",
      },
      invoiceNo: "INV-07G-1",
      issuerName: "Alice Consulting",
      currency: "USD",
      total: 2000,
      status: "REJECTED" as const,
      submittedAt: "2026-12-14T10:00:00.000Z",
      updatedAt: "2026-12-14T11:00:00.000Z",
      payAfter: null,
      rejection: { reason: "Clarify scope", final: false },
      replaces: null,
      replacedBy: null,
      can: [],
    };

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-c3"
        draftRevision={5}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[returnedSub]}
        initialReplacesId="sub-returned-c3"
        attachmentClientOverride={client}
        pendingRetryDelaysMs={[]}
        onSubmissionLocked={vi.fn()}
        onSubmissionUnlocked={(revision) => unlocked.push(revision)}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );
    const noteInput = () =>
      mounted?.container.findOne(
        (el) => el.tagName === "INPUT" && el.type === "text",
      );
    act(() => {
      noteInput()?.setInputValue("Fixed");
    });
    await act(async () => {
      clickButton(mounted as MountedTree, "Resubmit correction")?.click();
      await flushAsync();
    });

    expect(mounted.container.textContent).toContain("Say what changed.");
    expect(mounted.container.textContent).not.toContain("Resume submission");
    expect(noteInput()?.disabled).toBe(false);
    expect(fileInputs(mounted).length).toBeGreaterThan(0);
    expect(unlocked).toEqual([5]);

    act(() => {
      noteInput()?.setInputValue("Fixed the hours on line 1");
    });
    await act(async () => {
      clickButton(mounted as MountedTree, "Resubmit correction")?.click();
      await flushAsync();
    });
    expect(sent[1]?.changeNote).toBe("Fixed the hours on line 1");
    expect(sent[1]?.submissionKey).toBe(sent[0]?.submissionKey);
    // DUPLICATE_INVOICE is refused before the claim too.
    expect(noteInput()?.disabled).toBe(false);
    expect(fileInputs(mounted).length).toBeGreaterThan(0);
    expect(unlocked).toEqual([5, 5]);

    await act(async () => {
      clickButton(mounted as MountedTree, "Resubmit correction")?.click();
      await flushAsync();
    });
    expect(onConfirm).toHaveBeenCalledTimes(3);
  });

  it("stays locked when a claim may exist (UNAVAILABLE), even if a later retry is refused (C3, ticket 21)", async () => {
    const { client } = makeFakeAttachmentClient();
    const onConfirm = vi
      .fn()
      .mockImplementationOnce(() =>
        Promise.reject(
          new BillingCommandError({
            code: "UNAVAILABLE",
            message: "The invoice could not be published yet.",
          }),
        ),
      )
      .mockImplementationOnce(() =>
        Promise.reject(
          new BillingCommandError({
            code: "INVALID_INPUT",
            message: "Refused.",
          }),
        ),
      );
    const onSubmissionUnlocked = vi.fn();

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-c3-lock"
        draftRevision={2}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[]}
        attachmentClientOverride={client}
        pendingRetryDelaysMs={[]}
        onSubmissionUnlocked={onSubmissionUnlocked}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );
    await act(async () => {
      clickButton(mounted as MountedTree, "Submit for payment")?.click();
      await flushAsync();
    });
    expect(mounted.container.textContent).toContain("Resume submission");
    expect(fileInputs(mounted)).toHaveLength(0);

    await act(async () => {
      clickButton(mounted as MountedTree, "Resume submission")?.click();
      await flushAsync();
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(mounted.container.textContent).toContain("Resume submission");
    expect(fileInputs(mounted)).toHaveLength(0);
    expect(onSubmissionUnlocked).not.toHaveBeenCalled();
  });

  it("shows server INVALID_INPUT on changeNote inline and keeps counter outside the label via aria-describedby (M5, L2)", async () => {
    const onConfirm = vi.fn(() =>
      Promise.reject(
        new BillingCommandError({
          code: "INVALID_INPUT",
          field: "changeNote",
          message: "Server refused change note format.",
        }),
      ),
    );
    const returnedSub = {
      id: "sub-returned-3",
      contributor: {
        address: "0x1111111111111111111111111111111111111111",
        name: "Alice",
      },
      invoiceNo: "INV-07G-1",
      issuerName: "Alice Consulting",
      currency: "USD",
      total: 2500,
      status: "REJECTED" as const,
      submittedAt: "2026-12-14T10:00:00.000Z",
      updatedAt: "2026-12-14T11:00:00.000Z",
      payAfter: null,
      rejection: { reason: "Clarify scope", final: false },
      replaces: null,
      replacedBy: null,
      can: [],
    };

    mounted = mountReact(
      <SubmitConfirmationDialog
        draftId="draft-corr-err"
        draftRevision={3}
        state={makeDraftState()}
        organizationName="Powerhouse"
        sourceLabel="Saved on this device"
        endpointUrl="https://org.example/graphql/billing-api"
        rejectedSubmissions={[returnedSub]}
        initialReplacesId="sub-returned-3"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    const noteInput = mounted.container.findOne(
      (el) => el.tagName === "INPUT" && el.type === "text",
    );
    expect(noteInput).not.toBeNull();
    const labelForNote = mounted.container.findOne(
      (el) =>
        el.tagName === "LABEL" && el.getAttribute("for") === noteInput?.id,
    );
    // L2: label does not include the dynamic counter
    expect(labelForNote?.textContent).toBe("Change note");
    expect(noteInput?.getAttribute("aria-describedby")).toBeTruthy();

    act(() => {
      noteInput?.setInputValue("Updated line item descriptions");
    });

    const resubmitBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Resubmit correction"),
    );
    await act(async () => {
      resubmitBtn?.click();
      await flushAsync();
    });

    expect(noteInput?.getAttribute("aria-invalid")).toBe("true");
    expect(mounted.container.textContent).toContain(
      "Server refused change note format.",
    );
  });
});
