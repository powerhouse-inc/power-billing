import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { SubmissionSummary } from "../../../billing/protocol.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

vi.mock("../private/index.js", () => ({
  DraftEditor: () => <div data-testid="draft-editor-stub" />,
}));

import { DraftPageShell } from "./DraftPageShell.js";

function makeReturnedSubmission(): SubmissionSummary {
  return {
    id: "sub-ret-1",
    contributor: {
      address: "0x1111111111111111111111111111111111111111",
      name: "Alice",
    },
    invoiceNo: "INV-042",
    issuerName: "Alice Consulting",
    currency: "USD",
    total: 1200,
    status: "REJECTED",
    submittedAt: "2026-12-14T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    payAfter: null,
    rejection: { reason: "Hours should match the timesheet.", final: false },
    replaces: null,
    replacedBy: null,
    can: [],
  };
}

describe("DraftPageShell (closed private space title & returner name)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("keeps showing the last known invoice title when the private space closes instead of 'Untitled draft'", () => {
    mounted = mountReact(
      <DraftPageShell
        draftId="draft-1"
        draftDoc={undefined}
        draftLocationLabel="This device"
        lastKnownTitle="INV-008"
        privateClosed={true}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        canSubmitToOrg={true}
        linkedSubmission={null}
        rejectedSubmissions={[]}
        onBack={vi.fn()}
        onOpenSubmission={vi.fn()}
        onSubmitDraft={vi.fn(() => Promise.resolve())}
      />,
    );

    const h1 = mounted.container.findOne((el) => el.tagName === "H1");
    expect(h1?.textContent).toBe("INV-008");
    expect(mounted.container.textContent).not.toContain("Untitled draft");
    expect(mounted.container.textContent).toContain("Unavailable");
  });

  it("shows a neutral 'Draft unavailable' header when the private space closes with no prior title", () => {
    mounted = mountReact(
      <DraftPageShell
        draftId="draft-2"
        draftDoc={undefined}
        draftLocationLabel="This device"
        lastKnownTitle={null}
        privateClosed={true}
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        canSubmitToOrg={true}
        linkedSubmission={null}
        rejectedSubmissions={[]}
        onBack={vi.fn()}
        onOpenSubmission={vi.fn()}
        onSubmitDraft={vi.fn(() => Promise.resolve())}
      />,
    );

    const h1 = mounted.container.findOne((el) => el.tagName === "H1");
    expect(h1?.textContent).toBe("Draft unavailable");
    expect(mounted.container.textContent).not.toContain("Untitled draft");
  });

  it("shows who returned the invoice alongside the return reason on a correction draft (L9 / ADR 0007 §2)", () => {
    const doc = createInvoiceDocument({
      global: { invoiceNo: "INV-042", currency: "USD" },
    });

    mounted = mountReact(
      <DraftPageShell
        draftId={doc.header.id}
        draftDoc={doc}
        draftLocationLabel="This device"
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        canSubmitToOrg={true}
        linkedSubmission={null}
        rejectedSubmissions={[makeReturnedSubmission()]}
        initialReplacesId="sub-ret-1"
        returnedBy="Fiona Reviewer"
        onBack={vi.fn()}
        onOpenSubmission={vi.fn()}
        onSubmitDraft={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("INV-042");
    expect(text).toContain("returned by Fiona Reviewer");
    expect(text).toContain("Hours should match the timesheet.");
  });

  it("reopens a draft whose invoice was returned as Returned, with reason, returner and the correction pre-selected (ADR 0007 §2, ticket 21)", async () => {
    const doc = createInvoiceDocument({
      global: { invoiceNo: "INV-042", currency: "USD" },
    });
    const onOpenSubmission = vi.fn();
    const returned: SubmissionSummary = {
      ...makeReturnedSubmission(),
      rejection: {
        reason: "Hours should match the timesheet.",
        final: false,
        by: "0x4444444444444444444444444444444444444444",
        byName: "Rita Reviewer",
      },
    };

    mounted = mountReact(
      <DraftPageShell
        draftId={doc.header.id}
        draftDoc={doc}
        draftLocationLabel="This device"
        organizationName="Powerhouse"
        endpointUrl="https://org.example/graphql/billing-api"
        canSubmitToOrg={true}
        linkedSubmission={{
          draftId: doc.header.id,
          submissionId: "sub-ret-1",
          submissionKey: "sub-key-1",
          submittedAt: "2026-12-14T10:00:00.000Z",
          revision: 1,
        }}
        rejectedSubmissions={[returned]}
        onBack={vi.fn()}
        onOpenSubmission={onOpenSubmission}
        onSubmitDraft={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Returned");
    expect(text).toContain("returned by Rita Reviewer");
    expect(text).toContain("Hours should match the timesheet.");
    // Not the "already submitted" notice of a live submission.
    expect(text).not.toContain("This draft was submitted on");

    mounted.container
      .findOne(
        (el) =>
          el.tagName === "BUTTON" &&
          el.textContent.includes("View returned invoice"),
      )
      ?.click();
    expect(onOpenSubmission).toHaveBeenCalledWith("sub-ret-1");

    await act(async () => {
      mounted?.container
        .findOne(
          (el) =>
            el.tagName === "BUTTON" &&
            el.textContent.includes("Review submission"),
        )
        ?.click();
      await Promise.resolve();
    });
    // The dialog submits a correction of the returned invoice.
    expect(mounted.container.textContent).toContain("Resubmit correction");
  });

  it("uses sentence-cased 'Stays on this device' and 'View published invoice' copy (issue 8)", () => {
    const doc = createInvoiceDocument({
      global: { invoiceNo: "INV-050", currency: "USD" },
    });

    mounted = mountReact(
      <DraftPageShell
        draftId={doc.header.id}
        draftDoc={doc}
        draftLocationLabel="This device"
        organizationName="Acme Operations"
        endpointUrl="https://org.example/graphql/billing-api"
        canSubmitToOrg={true}
        linkedSubmission={{
          draftId: doc.header.id,
          submissionId: "sub-50",
          submissionKey: "sub-key-50",
          submittedAt: "2026-12-16T00:00:00.000Z",
          revision: 1,
        }}
        rejectedSubmissions={[]}
        onBack={vi.fn()}
        onOpenSubmission={vi.fn()}
        onSubmitDraft={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Stays on this device until you submit it.");
    expect(text).not.toContain("Stays on This device");
    expect(text).toContain("View published invoice");
    expect(text).not.toContain("View published copy");
  });
});
