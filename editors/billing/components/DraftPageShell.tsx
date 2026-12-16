import { useCallback, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, LockKeyhole, Send } from "lucide-react";
import type {
  InvoiceDocument,
  InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import type {
  Evidence,
  InvoiceSnapshot,
  SubmissionSummary,
} from "../../../billing/protocol.js";
import { lockedSubmissionId } from "../lib/evidence.js";
import {
  findReturnedSubmission,
  formatReturner,
} from "../lib/roleViewModel.js";
import type { LockedSubmission } from "../lib/evidence.js";
import { resolveDraftHeaderTitle } from "../lib/policiesAndHistory.js";
import { DraftEditor } from "../private/index.js";
import type { DraftSubmissionLink } from "../types.js";
import {
  formatDisplayDate,
  formatDraftStayNotice,
  formatMoney,
} from "../vocabulary.js";
import { Button, Status } from "./Primitives.js";
import { SubmitConfirmationDialog } from "./SubmitConfirmationDialog.js";

export function DraftPageShell({
  draftId,
  draftDoc,
  draftLocationLabel,
  lastKnownTitle = null,
  privateClosed = false,
  organizationName,
  endpointUrl,
  canSubmitToOrg,
  linkedSubmission,
  rejectedSubmissions,
  initialReplacesId,
  returnedBy = null,
  onBack,
  onOpenSubmission,
  onSubmitDraft,
}: {
  draftId: string;
  draftDoc: InvoiceDocument | undefined;
  draftLocationLabel: string;
  /** Last known invoice number for this draft so closing the private space does not flash "Untitled draft". */
  lastKnownTitle?: string | null;
  /** True when the private workspace refused/closed. */
  privateClosed?: boolean;
  organizationName: string;
  endpointUrl: string | null;
  canSubmitToOrg: boolean;
  linkedSubmission: DraftSubmissionLink | null;
  rejectedSubmissions: readonly SubmissionSummary[];
  initialReplacesId?: string | null;
  /** Reviewer who returned the invoice (ADR 0007 §2). */
  returnedBy?: string | null;
  onBack: () => void;
  onOpenSubmission: (submissionId: string) => void;
  onSubmitDraft: (payload: {
    draftId: string;
    revision: number;
    submissionKey?: string;
    invoice: InvoiceSnapshot;
    evidence: Evidence[];
    replaces: string | null;
    changeNote?: string | null;
  }) => Promise<void>;
}) {
  const [pendingState, setPendingState] = useState<InvoiceState | null>(null);
  const submitResolverRef = useRef<(() => void) | null>(null);
  // What each draft revision's first submit sent. Closing and reopening the
  // dialog must not unlock the evidence once the server holds a claim for it.
  const [lockedSubmissions, setLockedSubmissions] = useState<
    Readonly<Record<string, LockedSubmission>>
  >({});

  const openConfirmForState = useCallback(
    (state: InvoiceState) => {
      if (!canSubmitToOrg) {
        return Promise.reject(
          new Error(
            `Only active Contributors can submit invoices to ${organizationName}.`,
          ),
        );
      }
      return new Promise<void>((resolve) => {
        submitResolverRef.current = resolve;
        setPendingState(state);
      });
    },
    [canSubmitToOrg, organizationName],
  );

  const closeConfirm = useCallback(() => {
    setPendingState(null);
    const resolve = submitResolverRef.current;
    submitResolverRef.current = null;
    resolve?.();
  }, []);

  const draftRevision = draftDoc?.header.revision.global ?? 0;

  const handleConfirmSubmit = useCallback(
    async (payload: {
      draftId: string;
      revision: number;
      submissionKey: string;
      invoice: InvoiceSnapshot;
      evidence: Evidence[];
      replaces: string | null;
      changeNote?: string | null;
    }) => {
      await onSubmitDraft(payload);
      setPendingState(null);
      const resolve = submitResolverRef.current;
      submitResolverRef.current = null;
      resolve?.();
    },
    [onSubmitDraft],
  );

  // ADR 0007 §2: a draft whose submission was returned is open for the
  // correction again, whether it was opened from the invoice or from Drafts.
  const returnedSubmission = findReturnedSubmission(
    linkedSubmission?.submissionId,
    rejectedSubmissions,
  );
  const replacesId = initialReplacesId || returnedSubmission?.id || null;
  const replacingSubmission = replacesId
    ? (rejectedSubmissions.find((s) => s.id === replacesId) ?? null)
    : null;
  const returnerLabel =
    returnedBy || formatReturner(replacingSubmission?.rejection ?? null);

  const currentGlobal = draftDoc?.state.global;
  const isDraftUnavailable = !draftDoc;
  const displayNo = resolveDraftHeaderTitle({
    invoiceNo: currentGlobal?.invoiceNo,
    hasDraftDoc: Boolean(draftDoc),
    lastKnownTitle,
    privateClosed,
  });
  const displayAmount = currentGlobal
    ? formatMoney(
        Number.isFinite(currentGlobal.totalPriceTaxIncl)
          ? currentGlobal.totalPriceTaxIncl
          : 0,
        currentGlobal.currency || "USD",
      )
    : null;

  return (
    <div className="bl-doc-shell bl-doc-shell-wide">
      <div className="bl-doc-header">
        <div className="bl-row">
          <Button kind="quiet" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            Back
          </Button>
          <div>
            <div className="bl-row bl-wrap">
              <h1 tabIndex={-1}>{displayNo}</h1>
              {isDraftUnavailable && privateClosed ? (
                <span className="bl-badge" data-tone="slate">
                  Unavailable
                </span>
              ) : replacingSubmission ? (
                <Status value="REJECTED" />
              ) : (
                <Status value="DRAFT" />
              )}
              {!privateClosed ? (
                <span className="bl-badge" data-tone="slate">
                  <LockKeyhole aria-hidden="true" />
                  {draftLocationLabel}
                </span>
              ) : null}
            </div>
            <p className="bl-note">
              {privateClosed
                ? "Private draft · Editing stopped while your private workspace is closed."
                : formatDraftStayNotice(draftLocationLabel)}
            </p>
          </div>
        </div>
        <div className="bl-row">
          {displayAmount ? (
            <span className="bl-money bl-doc-total bl-mr-2">
              {displayAmount}
            </span>
          ) : null}
          {canSubmitToOrg && currentGlobal ? (
            <Button
              kind="primary"
              onClick={() => void openConfirmForState(currentGlobal)}
            >
              <Send aria-hidden="true" />
              Review submission
              <ChevronRight aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      {replacingSubmission ? (
        <div className="bl-callout" data-tone="amber">
          <div className="bl-between bl-flex-1">
            <span>
              <strong>
                Correcting returned invoice {replacingSubmission.invoiceNo}
                {returnerLabel ? ` (returned by ${returnerLabel})` : ""}:
              </strong>{" "}
              {replacingSubmission.rejection?.reason ||
                "Update this draft keeping the same invoice number, then resubmit with a one-line change note."}
            </span>
            <Button
              kind="quiet"
              onClick={() => onOpenSubmission(replacingSubmission.id)}
            >
              View returned invoice
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}

      {linkedSubmission && !returnedSubmission ? (
        <div className="bl-callout" data-tone="blue">
          <Send aria-hidden="true" />
          <div className="bl-between bl-flex-1">
            <span>
              This draft was submitted on{" "}
              {formatDisplayDate(linkedSubmission.submittedAt)}. Further edits
              to this private draft do not change the published invoice.
            </span>
            <Button
              kind="quiet"
              onClick={() => onOpenSubmission(linkedSubmission.submissionId)}
            >
              View published invoice
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}

      {!canSubmitToOrg ? (
        <div className="bl-callout" data-tone="slate">
          <LockKeyhole aria-hidden="true" />
          Private drafting is available now. Submission to {
            organizationName
          }{" "}
          requires an active Contributor role in this organization.
        </div>
      ) : null}

      <div className="bl-invoice-embed">
        <DraftEditor
          id={draftId}
          embedded
          onBack={onBack}
          onSubmit={openConfirmForState}
        />
      </div>

      {pendingState ? (
        <SubmitConfirmationDialog
          draftId={draftId}
          draftRevision={draftRevision}
          state={pendingState}
          organizationName={organizationName}
          sourceLabel={draftLocationLabel}
          endpointUrl={endpointUrl}
          rejectedSubmissions={rejectedSubmissions}
          initialReplacesId={replacesId}
          lockedSubmission={
            lockedSubmissions[lockedSubmissionId(draftId, draftRevision)] ??
            null
          }
          onSubmissionLocked={(locked) =>
            setLockedSubmissions((prev) => ({
              ...prev,
              [lockedSubmissionId(draftId, locked.revision)]: locked,
            }))
          }
          onSubmissionUnlocked={(revision) =>
            setLockedSubmissions((prev) => {
              const next = { ...prev };
              delete next[lockedSubmissionId(draftId, revision)];
              return next;
            })
          }
          onConfirm={handleConfirmSubmit}
          onClose={closeConfirm}
        />
      ) : null}
    </div>
  );
}
