import { act } from "react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { SubmissionSummary } from "../../../billing/protocol.js";
import {
  ORG_ENDPOINT,
  findButton,
  makeSummary,
  mount,
} from "./test-fixtures.js";

vi.mock("../private/index.js", () => ({
  DraftEditor: () => <div data-testid="draft-editor-stub" />,
}));

import { DraftPageShell } from "./DraftPageShell.js";

const RETURN_REASON = "Hours should match the timesheet.";

function makeReturnedSubmission(
  rejection: NonNullable<SubmissionSummary["rejection"]> = {
    reason: RETURN_REASON,
    final: false,
  },
): SubmissionSummary {
  return makeSummary({
    id: "sub-ret-1",
    invoiceNo: "INV-042",
    status: "REJECTED",
    submittedAt: "2026-12-14T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    rejection,
  });
}

function makeDraft(invoiceNo: string) {
  return createInvoiceDocument({ global: { invoiceNo, currency: "USD" } });
}

function link(draftId: string, submissionId: string, submittedAt: string) {
  return {
    draftId,
    submissionId,
    submissionKey: `key-${submissionId}`,
    submittedAt,
    revision: 1,
  };
}

/** The draft page of an open draft on this device, unless `props` say otherwise. */
function shell(props: Partial<ComponentProps<typeof DraftPageShell>>) {
  const doc = props.draftDoc ?? makeDraft("INV-042");
  return (
    <DraftPageShell
      draftId={doc.header.id}
      draftDoc={doc}
      draftLocationLabel="This device"
      organizationName="Powerhouse"
      endpointUrl={ORG_ENDPOINT}
      canSubmitToOrg={true}
      linkedSubmission={null}
      rejectedSubmissions={[]}
      onBack={vi.fn()}
      onOpenSubmission={vi.fn()}
      onSubmitDraft={vi.fn(() => Promise.resolve())}
      {...props}
    />
  );
}

describe("DraftPageShell (closed private space title & returner name)", () => {
  it.each([
    { lastKnownTitle: "INV-008", heading: "INV-008" },
    { lastKnownTitle: null, heading: "Draft unavailable" },
  ])(
    "titles a draft whose private space closed '$heading' (last known title $lastKnownTitle), never 'Untitled draft'",
    ({ lastKnownTitle, heading }) => {
      const mounted = mount(
        shell({
          draftId: "draft-1",
          draftDoc: undefined,
          lastKnownTitle,
          privateClosed: true,
        }),
      );

      const h1 = mounted.container.findOne((el) => el.tagName === "H1");
      expect(h1?.textContent).toBe(heading);
      expect(mounted.container.textContent).not.toContain("Untitled draft");
      if (lastKnownTitle) {
        expect(mounted.container.textContent).toContain("Unavailable");
      }
    },
  );

  it("shows who returned the invoice alongside the return reason on a correction draft (ADR 0007 §2)", () => {
    const mounted = mount(
      shell({
        rejectedSubmissions: [makeReturnedSubmission()],
        initialReplacesId: "sub-ret-1",
        returnedBy: "Fiona Reviewer",
      }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("INV-042");
    expect(text).toContain("returned by Fiona Reviewer");
    expect(text).toContain(RETURN_REASON);
  });

  it("reopens a draft whose invoice was returned as Returned, with reason, returner and the correction pre-selected (ADR 0007 §2)", async () => {
    const doc = makeDraft("INV-042");
    const onOpenSubmission = vi.fn();
    const returned = makeReturnedSubmission({
      reason: RETURN_REASON,
      final: false,
      by: "0x4444444444444444444444444444444444444444",
      byName: "Rita Reviewer",
    });
    const mounted = mount(
      shell({
        draftDoc: doc,
        linkedSubmission: link(
          doc.header.id,
          "sub-ret-1",
          "2026-12-14T10:00:00.000Z",
        ),
        rejectedSubmissions: [returned],
        onOpenSubmission,
      }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Returned");
    expect(text).toContain("returned by Rita Reviewer");
    expect(text).toContain(RETURN_REASON);
    // Not the "already submitted" notice of a live submission.
    expect(text).not.toContain("This draft was submitted on");

    findButton(mounted, "View returned invoice")?.click();
    expect(onOpenSubmission).toHaveBeenCalledWith("sub-ret-1");

    await act(async () => {
      findButton(mounted, "Review submission")?.click();
      await Promise.resolve();
    });
    // The dialog submits a correction of the returned invoice.
    expect(mounted.container.textContent).toContain("Resubmit correction");
  });

  it("uses sentence-cased 'Stays on this device' and 'View published invoice' copy", () => {
    const doc = makeDraft("INV-050");
    const mounted = mount(
      shell({
        draftDoc: doc,
        organizationName: "Acme Operations",
        linkedSubmission: link(
          doc.header.id,
          "sub-50",
          "2026-12-16T00:00:00.000Z",
        ),
      }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Stays on this device until you submit it.");
    expect(text).not.toContain("Stays on This device");
    expect(text).toContain("View published invoice");
    expect(text).not.toContain("View published copy");
  });
});
