import { useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Ban,
  CalendarClock,
  CheckCheck,
  CircleCheck,
  FilePlus2,
  LockKeyhole,
  PencilLine,
  RotateCcw,
  Send,
  Undo2,
  XCircle,
} from "lucide-react";
import type {
  Command,
  HistoryKind,
  Role,
  SubmissionDetail,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import { formatClosureReason } from "../lib/correctionComparison.js";
import { getSubmissionActions } from "../lib/roleViewModel.js";
import { PublishedInvoice } from "../private/index.js";
import { submissionDetailToInvoiceState } from "../types.js";
import {
  formatDisplayDate,
  formatInlineDates,
  formatMoney,
  getStageMeta,
  getSubmissionStageMessage,
  hasRecordedPaymentAmount,
  isFinalRejection,
  isPaymentStage,
  shortAddress,
} from "../vocabulary.js";
import { CorrectionComparison } from "./CorrectionComparison.js";
import { EvidenceSection } from "./EvidenceSection.js";
import { ExportPdfButton } from "./ExportPdfButton.js";
import { OrgAttachmentScope } from "./OrgAttachmentScope.js";
import { PaymentConfirmationSummary } from "./PaymentConfirmationSummary.js";
import { ClosePaymentPanel, PayAgainPanel } from "./PaymentProblemPanels.js";
import { Button, Status } from "./Primitives.js";

const HISTORY_LABELS: Record<HistoryKind, string> = {
  SUBMITTED: "Submitted for review",
  ACCEPTED: "Accepted",
  REJECTED: "Returned for correction",
  PAYMENT_SCHEDULED: "Payment scheduled",
  PAYMENT_RECORDED: "Payment sent",
  PAYMENT_ISSUE: "Payment problem reported",
  PAYMENT_REAPPROVED: "Pay again",
  PAYMENT_CLOSED: "Payment closed",
  RECEIPT_CONFIRMED: "Receipt confirmed",
};

type ActiveActionForm =
  | "accept"
  | "reject"
  | "schedule"
  | "record"
  | "issue"
  | "confirm"
  | "payAgain"
  | "closePayment";

/** Fields that each inline action panel renders an inline field error for (M2). */
const RENDERED_FORM_FIELDS: Readonly<
  Record<ActiveActionForm, ReadonlySet<string>>
> = {
  accept: new Set(["payAfter"]),
  reject: new Set(["reason"]),
  schedule: new Set(["processorRef"]),
  record: new Set(["txRef"]),
  issue: new Set(["issue"]),
  confirm: new Set(["amount"]),
  payAgain: new Set(),
  closePayment: new Set(["reason"]),
};

function findReturnerLabel(detail: SubmissionDetail): string | null {
  for (let i = detail.history.length - 1; i >= 0; i -= 1) {
    const entry = detail.history[i];
    if ((entry.kind ?? entry.action) === "REJECTED") {
      return entry.actorName?.trim() || shortAddress(entry.actor);
    }
  }
  return null;
}

export function SubmissionDetailView({
  detail,
  organizationName,
  endpointUrl,
  meAddress,
  meRoles,
  separateApproverAndPayer = null,
  notice = "",
  loading,
  onBack,
  onRunCommand,
  onStartCorrectionDraft,
  hasLinkedDraft = false,
  onOpenSubmission,
}: {
  detail: SubmissionDetail;
  organizationName: string | null;
  endpointUrl: string | null;
  meAddress: string;
  meRoles: readonly Role[];
  /** Authoritative policy value from `workspace.policies?.separateApproverAndPayer` (H2). */
  separateApproverAndPayer?: boolean | null;
  /** Result announcement rendered in a `role="status"` live region (M3). */
  notice?: string;
  loading: boolean;
  onBack: () => void;
  onRunCommand: (command: Command, successMessage: string) => Promise<void>;
  onStartCorrectionDraft?: (
    replacesSubmissionId: string,
    returnedBy?: string | null,
  ) => void;
  /** True when the private draft this invoice was submitted from is on this device (ADR 0007 §2). */
  hasLinkedDraft?: boolean;
  onOpenSubmission?: (submissionId: string) => void;
}) {
  const [activeForm, setActiveForm] = useState<ActiveActionForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState<{
    field: string;
    message: string;
  } | null>(null);
  const fieldErrId = useId();
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  // Accept form
  const [payAfter, setPayAfter] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  // Reject form
  const [rejectReason, setRejectReason] = useState("");
  const [rejectFinal, setRejectFinal] = useState(false);
  // Schedule form
  const [processorRef, setProcessorRef] = useState("");
  const [paymentDate, setPaymentDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  // Record payment / issue / confirm forms
  const latestPayment =
    detail.payments.length > 0
      ? detail.payments[detail.payments.length - 1]
      : null;
  const defaultConfirmAmount =
    latestPayment && hasRecordedPaymentAmount(latestPayment)
      ? latestPayment.amount
      : detail.total;
  const [txRef, setTxRef] = useState("");
  const [issueText, setIssueText] = useState("");
  const [confirmAmount, setConfirmAmount] = useState(() =>
    String(defaultConfirmAmount),
  );

  const permissions = useMemo(
    () => getSubmissionActions(detail, meAddress, meRoles),
    [detail, meAddress, meRoles],
  );
  const invoiceState = useMemo(
    () => submissionDetailToInvoiceState(detail),
    [detail],
  );

  const normalizedMe = meAddress.toLowerCase();
  const isOwner = detail.contributor.address.toLowerCase() === normalizedMe;
  const isFinallyRejected = isFinalRejection(detail);
  const canCorrectAndResubmit =
    isOwner &&
    meRoles.includes("contributor") &&
    detail.status === "REJECTED" &&
    !isFinallyRejected &&
    detail.rejection !== null &&
    !detail.replacedBy &&
    Boolean(onStartCorrectionDraft);

  const has = (action: SubmissionDetail["can"][number]) =>
    permissions.actions.includes(action);
  const hasProblem = (
    action: NonNullable<SubmissionDetail["problemActions"]>[number],
  ) => permissions.problemActions.includes(action);

  const canReportProblem =
    Boolean(latestPayment) &&
    (has("reportPaymentIssue") || hasProblem("reportPaymentIssue"));

  // H2: Show the separation-policy notice ONLY when the server's authoritative
  // `workspace.policies.separateApproverAndPayer` policy is explicitly true.
  const isPaymentsOperator = !isOwner && meRoles.includes("payments");
  const isApproverOfThis =
    separateApproverAndPayer === true &&
    isPaymentsOperator &&
    detail.history.some(
      (entry) =>
        (entry.kind ?? entry.action) === "ACCEPTED" &&
        entry.actor.toLowerCase() === normalizedMe,
    );
  const separationBlocked =
    separateApproverAndPayer === true &&
    isApproverOfThis &&
    (isPaymentStage(detail.status) || detail.status === "PAYMENTCLOSED") &&
    permissions.actions.length === 0 &&
    permissions.problemActions.length === 0;

  const closureLabel = formatClosureReason(detail.closureReason);
  const round = detail.round ?? 1;
  const returnedBy = useMemo(() => findReturnerLabel(detail), [detail]);

  // Fallback for older servers without `HistoryEntry.final`
  let lastRejectedIdx = -1;
  if (isFinallyRejected) {
    for (let i = detail.history.length - 1; i >= 0; i -= 1) {
      if (
        (detail.history[i]?.kind ?? detail.history[i]?.action) === "REJECTED"
      ) {
        lastRejectedIdx = i;
        break;
      }
    }
  }

  const stageMessage = getSubmissionStageMessage({
    status: detail.status,
    finalRejection: isFinallyRejected,
    isOwner,
    isReviewer: meRoles.includes("reviewer"),
    isPayments: meRoles.includes("payments"),
    replacedBy: detail.replacedBy,
  });

  async function submitAction(command: Command, message: string) {
    setBusy(true);
    setError("");
    setFieldError(null);
    try {
      await onRunCommand(command, message);
      setActiveForm(null);
      setRejectReason("");
      setRejectFinal(false);
      setProcessorRef("");
      setTxRef("");
      setIssueText("");
      // M3: Move focus to the heading when the inline panel unmounts so focus never drops to <body>.
      const focusHeading = () => {
        headingRef.current?.focus({ preventScroll: true });
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(focusHeading);
      } else {
        focusHeading();
      }
    } catch (err) {
      if (
        err instanceof BillingCommandError &&
        err.field &&
        activeForm !== null &&
        RENDERED_FORM_FIELDS[activeForm].has(err.field)
      ) {
        setFieldError({ field: err.field, message: err.message });
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Could not complete this action.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  function toggleForm(next: NonNullable<typeof activeForm>) {
    setError("");
    setFieldError(null);
    setActiveForm((prev) => (prev === next ? null : next));
  }

  return (
    <div className="bl-doc-shell">
      <div className="bl-doc-header">
        <div className="bl-row">
          <Button kind="quiet" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            Back
          </Button>
          <div>
            <div className="bl-row bl-wrap">
              <h1 ref={headingRef} tabIndex={-1}>
                {detail.invoiceNo || detail.id}
              </h1>
              <Status
                value={detail.status}
                finalRejection={isFinallyRejected}
              />
              {round > 1 ? (
                <span className="bl-badge" data-tone="blue">
                  Correction · round {round}
                </span>
              ) : null}
              {detail.returned?.byYou ? (
                <span className="bl-badge" data-tone="amber">
                  Returned by you
                </span>
              ) : null}
            </div>
            <p className="bl-note">
              {organizationName ? `${organizationName} · ` : ""}
              {detail.contributor.name} (
              {shortAddress(detail.contributor.address)}) · Submitted{" "}
              {formatDisplayDate(detail.submittedAt)}
            </p>
          </div>
        </div>
        <div className="bl-money bl-doc-total">
          {formatMoney(detail.total, detail.currency)}
        </div>
      </div>

      <div role="status" aria-live="polite">
        {notice ? (
          <div className="bl-callout" data-tone="green">
            <CircleCheck aria-hidden="true" />
            {notice}
          </div>
        ) : null}
      </div>

      {detail.rejection ? (
        <div
          className="bl-callout"
          data-tone={isFinallyRejected ? "red" : "amber"}
        >
          {isFinallyRejected ? (
            <Ban aria-hidden="true" />
          ) : (
            <Undo2 aria-hidden="true" />
          )}
          <div>
            <strong>
              {isFinallyRejected
                ? "Rejected for good"
                : "Returned for correction"}
              :
            </strong>{" "}
            {detail.rejection.reason}
          </div>
        </div>
      ) : null}

      {detail.status === "PAYMENTCLOSED" || closureLabel ? (
        <div className="bl-callout" data-tone="slate">
          <Archive aria-hidden="true" />
          <div>
            <strong>
              Payment closed{closureLabel ? ` (${closureLabel})` : ""}.
            </strong>{" "}
            Closing does not prove receipt.
            {hasProblem("payAgain")
              ? " Use Pay again to return this invoice to Accepted."
              : " A payment operator can use Pay again to return it to Accepted."}
          </div>
        </div>
      ) : null}

      {detail.replacedBy ? (
        <div className="bl-callout" data-tone="slate">
          <div className="bl-between bl-flex-1">
            <span>
              Replaced by a newer correction. This version stays read-only as
              evidence, and only the newest version can be paid.
            </span>
            {onOpenSubmission ? (
              <Button
                kind="quiet"
                onClick={() => onOpenSubmission(detail.replacedBy!)}
              >
                Open newer version
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {permissions.selfActionBlocked ? (
        <div className="bl-callout" data-tone="amber">
          <LockKeyhole aria-hidden="true" />
          You submitted this invoice. Another reviewer or payment operator must
          accept, schedule, record, or resolve payment for it.
        </div>
      ) : null}

      {separationBlocked ? (
        <div className="bl-callout" data-tone="amber">
          <LockKeyhole aria-hidden="true" />
          Payment must be made by someone other than the approver. You accepted
          this invoice, so another payment operator has to do this.
        </div>
      ) : null}

      <div className="bl-doc-actions-bar">
        <div>
          <p className="bl-muted">{stageMessage}</p>
          {detail.payAfter ? (
            <p className="bl-note">
              Pay-after date: {formatDisplayDate(detail.payAfter)}
            </p>
          ) : null}
        </div>
        <div className="bl-row bl-wrap">
          {/* Every status, for everyone who can open this invoice (ticket 40). */}
          <ExportPdfButton invoice={invoiceState} />

          {canCorrectAndResubmit && onStartCorrectionDraft ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => onStartCorrectionDraft(detail.id, returnedBy)}
            >
              {hasLinkedDraft ? (
                <PencilLine aria-hidden="true" />
              ) : (
                <FilePlus2 aria-hidden="true" />
              )}
              {hasLinkedDraft
                ? "Open draft to correct"
                : "Create corrected draft"}
            </Button>
          ) : null}

          {has("reject") ? (
            <Button
              disabled={busy || loading}
              onClick={() => toggleForm("reject")}
            >
              Return for correction
            </Button>
          ) : null}

          {has("accept") ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => toggleForm("accept")}
            >
              <CircleCheck aria-hidden="true" />
              Accept invoice
            </Button>
          ) : null}

          {hasProblem("closePayment") ? (
            <Button
              kind="danger"
              disabled={busy || loading}
              onClick={() => toggleForm("closePayment")}
            >
              <XCircle aria-hidden="true" />
              Close payment
            </Button>
          ) : null}

          {hasProblem("payAgain") ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => toggleForm("payAgain")}
            >
              <RotateCcw aria-hidden="true" />
              Pay again
            </Button>
          ) : null}

          {has("schedulePayment") ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => toggleForm("schedule")}
            >
              <CalendarClock aria-hidden="true" />
              Schedule external payment
            </Button>
          ) : null}

          {has("recordPayment") && latestPayment ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => toggleForm("record")}
            >
              <Send aria-hidden="true" />
              Record external payment
            </Button>
          ) : null}

          {canReportProblem ? (
            <Button
              kind={isOwner ? "secondary" : "danger"}
              disabled={busy || loading}
              onClick={() => toggleForm("issue")}
            >
              <AlertTriangle aria-hidden="true" />
              Report a problem
            </Button>
          ) : null}

          {has("confirmReceipt") && latestPayment ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => {
                setConfirmAmount(String(defaultConfirmAmount));
                toggleForm("confirm");
              }}
            >
              <CheckCheck aria-hidden="true" />
              Confirm receipt
            </Button>
          ) : null}
        </div>
      </div>

      {activeForm === "accept" ? (
        <section className="bl-panel bl-stack" aria-label="Accept invoice">
          <h3>Accept invoice for payment</h3>
          <p className="bl-note">
            Accepts {formatMoney(detail.total, detail.currency)} for{" "}
            {detail.contributor.name}. Acceptance alone moves no funds.
          </p>
          <label>
            Pay-after date
            <input
              type="date"
              value={payAfter}
              disabled={busy}
              aria-invalid={fieldError?.field === "payAfter"}
              aria-describedby={
                fieldError?.field === "payAfter" ? fieldErrId : undefined
              }
              onChange={(e) => {
                setPayAfter(e.target.value);
                if (fieldError?.field === "payAfter") setFieldError(null);
              }}
            />
            {fieldError?.field === "payAfter" ? (
              <span id={fieldErrId} role="alert" className="bl-field-error">
                {fieldError.message}
              </span>
            ) : null}
          </label>
          {error ? (
            <p role="alert" className="bl-callout" data-tone="red">
              {error}
            </p>
          ) : null}
          <div className="bl-actions">
            <Button disabled={busy} onClick={() => setActiveForm(null)}>
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={busy}
              onClick={() =>
                void submitAction(
                  {
                    type: "accept",
                    submissionId: detail.id,
                    payAfter: payAfter
                      ? `${payAfter}T00:00:00.000Z`
                      : undefined,
                  },
                  `Accepted ${detail.invoiceNo}. Find it under Payments.`,
                )
              }
            >
              {busy ? "Accepting…" : "Confirm acceptance"}
            </Button>
          </div>
        </section>
      ) : null}

      {activeForm === "reject" ? (
        <section
          className="bl-panel bl-stack"
          aria-label={rejectFinal ? "Reject for good" : "Return for correction"}
        >
          <h3>{rejectFinal ? "Reject for good" : "Return for correction"}</h3>
          <label>
            Reason
            <textarea
              rows={3}
              maxLength={1000}
              value={rejectReason}
              disabled={busy}
              placeholder="Explain what needs to change or why this invoice is rejected"
              aria-invalid={fieldError?.field === "reason"}
              aria-describedby={
                fieldError?.field === "reason" ? fieldErrId : undefined
              }
              onChange={(e) => {
                setRejectReason(e.target.value);
                if (fieldError?.field === "reason") setFieldError(null);
              }}
            />
            {fieldError?.field === "reason" ? (
              <span id={fieldErrId} role="alert" className="bl-field-error">
                {fieldError.message}
              </span>
            ) : null}
          </label>
          <label className="bl-check">
            <input
              type="checkbox"
              checked={rejectFinal}
              disabled={busy}
              onChange={(e) => setRejectFinal(e.target.checked)}
            />
            <span>
              Reject for good (closes invoice number permanently; cannot be
              submitted again)
            </span>
          </label>
          {error ? (
            <p role="alert" className="bl-callout" data-tone="red">
              {error}
            </p>
          ) : null}
          <div className="bl-actions">
            <Button disabled={busy} onClick={() => setActiveForm(null)}>
              Cancel
            </Button>
            <Button
              kind={rejectFinal ? "danger" : "primary"}
              disabled={busy || !rejectReason.trim()}
              onClick={() =>
                void submitAction(
                  {
                    type: "reject",
                    submissionId: detail.id,
                    reason: rejectReason.trim(),
                    final: rejectFinal,
                  },
                  rejectFinal
                    ? `Rejected ${detail.invoiceNo} for good.`
                    : `Returned ${detail.invoiceNo} for correction.`,
                )
              }
            >
              {busy
                ? rejectFinal
                  ? "Rejecting…"
                  : "Returning…"
                : rejectFinal
                  ? "Reject for good"
                  : "Return for correction"}
            </Button>
          </div>
        </section>
      ) : null}

      {activeForm === "payAgain" ? (
        <PayAgainPanel
          detail={detail}
          busy={busy}
          error={error}
          onCancel={() => setActiveForm(null)}
          onSubmit={submitAction}
        />
      ) : null}

      {activeForm === "closePayment" ? (
        <ClosePaymentPanel
          detail={detail}
          busy={busy}
          error={error}
          fieldError={fieldError}
          onClearFieldError={() => setFieldError(null)}
          onCancel={() => setActiveForm(null)}
          onSubmit={submitAction}
        />
      ) : null}

      {activeForm === "schedule" ? (
        <section
          className="bl-panel bl-stack"
          aria-label="Schedule external payment"
        >
          <h3>Schedule external payment</h3>
          <p className="bl-note">
            Record an externally arranged payment for{" "}
            {formatMoney(detail.total, detail.currency)} to{" "}
            {detail.contributor.name}. Billing does not initiate bank transfers
            or on-chain transactions.
          </p>
          <PaymentConfirmationSummary detail={detail} checkEligibility />
          <label>
            External processor reference (e.g. Safe queue ID, Request ID, or
            bank batch)
            <input
              value={processorRef}
              disabled={busy}
              placeholder="e.g. safe-tx-42 or bank-batch-2026-12"
              aria-invalid={fieldError?.field === "processorRef"}
              aria-describedby={
                fieldError?.field === "processorRef" ? fieldErrId : undefined
              }
              onChange={(e) => {
                setProcessorRef(e.target.value);
                if (fieldError?.field === "processorRef") setFieldError(null);
              }}
            />
            {fieldError?.field === "processorRef" ? (
              <span id={fieldErrId} role="alert" className="bl-field-error">
                {fieldError.message}
              </span>
            ) : null}
          </label>
          <label>
            Planned payment date
            <input
              type="date"
              value={paymentDate}
              disabled={busy}
              onChange={(e) => setPaymentDate(e.target.value)}
            />
          </label>
          {error ? (
            <p role="alert" className="bl-callout" data-tone="red">
              {error}
            </p>
          ) : null}
          <div className="bl-actions">
            <Button disabled={busy} onClick={() => setActiveForm(null)}>
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={busy || !processorRef.trim()}
              onClick={() =>
                void submitAction(
                  {
                    type: "schedulePayment",
                    submissionId: detail.id,
                    processorRef: processorRef.trim(),
                    paymentDate: paymentDate
                      ? `${paymentDate}T00:00:00.000Z`
                      : undefined,
                  },
                  `Scheduled external payment for ${detail.invoiceNo}. No funds moved.`,
                )
              }
            >
              {busy ? "Scheduling…" : "Schedule payment"}
            </Button>
          </div>
        </section>
      ) : null}

      {activeForm === "record" && latestPayment ? (
        <section
          className="bl-panel bl-stack"
          aria-label="Record external payment"
        >
          <h3>Record external transfer reference</h3>
          <p className="bl-note">
            Record the verified external transaction hash or wire reference for
            payment <span className="bl-mono">{latestPayment.id}</span>. The
            owner will then confirm receipt or report a problem.
          </p>
          <PaymentConfirmationSummary detail={detail} />
          <label>
            Transaction hash or bank transfer reference
            <input
              value={txRef}
              disabled={busy}
              placeholder="e.g. 0x… or WIRE-2026-1215"
              aria-invalid={fieldError?.field === "txRef"}
              aria-describedby={
                fieldError?.field === "txRef" ? fieldErrId : undefined
              }
              onChange={(e) => {
                setTxRef(e.target.value);
                if (fieldError?.field === "txRef") setFieldError(null);
              }}
            />
            {fieldError?.field === "txRef" ? (
              <span id={fieldErrId} role="alert" className="bl-field-error">
                {fieldError.message}
              </span>
            ) : null}
          </label>
          {error ? (
            <p role="alert" className="bl-callout" data-tone="red">
              {error}
            </p>
          ) : null}
          <div className="bl-actions">
            <Button disabled={busy} onClick={() => setActiveForm(null)}>
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={busy || !txRef.trim()}
              onClick={() =>
                void submitAction(
                  {
                    type: "recordPayment",
                    submissionId: detail.id,
                    paymentId: latestPayment.id,
                    txRef: txRef.trim(),
                    timestamp: new Date().toISOString(),
                  },
                  `Recorded external payment for ${detail.invoiceNo}. Awaiting contributor confirmation.`,
                )
              }
            >
              {busy ? "Recording…" : "Record payment"}
            </Button>
          </div>
        </section>
      ) : null}

      {activeForm === "issue" && latestPayment ? (
        <section className="bl-panel bl-stack" aria-label="Report a problem">
          <h3>Report a problem</h3>
          <p className="bl-note">
            {isOwner
              ? "Tell finance if the amount received did not match the invoice total or the transfer did not arrive."
              : "Flag a payment problem so finance can pay again or close the payment."}
          </p>
          <label>
            Problem details
            <textarea
              rows={3}
              maxLength={1000}
              value={issueText}
              disabled={busy}
              placeholder={
                isOwner
                  ? "Describe the missing transfer or amount mismatch"
                  : "Describe the transfer discrepancy or block"
              }
              aria-invalid={fieldError?.field === "issue"}
              aria-describedby={
                fieldError?.field === "issue" ? fieldErrId : undefined
              }
              onChange={(e) => {
                setIssueText(e.target.value);
                if (fieldError?.field === "issue") setFieldError(null);
              }}
            />
            {fieldError?.field === "issue" ? (
              <span id={fieldErrId} role="alert" className="bl-field-error">
                {fieldError.message}
              </span>
            ) : null}
          </label>
          {error ? (
            <p role="alert" className="bl-callout" data-tone="red">
              {error}
            </p>
          ) : null}
          <div className="bl-actions">
            <Button disabled={busy} onClick={() => setActiveForm(null)}>
              Cancel
            </Button>
            <Button
              kind="danger"
              disabled={busy || !issueText.trim()}
              onClick={() =>
                void submitAction(
                  {
                    type: "reportPaymentIssue",
                    submissionId: detail.id,
                    paymentId: latestPayment.id,
                    issue: issueText.trim(),
                  },
                  `Reported a payment problem on ${detail.invoiceNo}.`,
                )
              }
            >
              {busy ? "Reporting…" : "Report a problem"}
            </Button>
          </div>
        </section>
      ) : null}

      {activeForm === "confirm" && latestPayment ? (
        <section className="bl-panel bl-stack" aria-label="Confirm receipt">
          <h3>Confirm receipt</h3>
          <p className="bl-note">
            Verify that the exact invoice total arrived in your account before
            confirming. If you received a different amount, use Report a problem
            instead.
            {latestPayment.txnRef ? (
              <>
                {" "}
                Transfer reference:{" "}
                <span className="bl-mono">{latestPayment.txnRef}</span>
              </>
            ) : null}
          </p>
          <label>
            Amount received ({detail.currency})
            <input
              type="number"
              step="any"
              min="0"
              value={confirmAmount}
              disabled={busy}
              aria-invalid={fieldError?.field === "amount"}
              aria-describedby={
                fieldError?.field === "amount" ? fieldErrId : undefined
              }
              onChange={(e) => {
                setConfirmAmount(e.target.value);
                if (fieldError?.field === "amount") setFieldError(null);
              }}
            />
            {fieldError?.field === "amount" ? (
              <span id={fieldErrId} role="alert" className="bl-field-error">
                {fieldError.message}
              </span>
            ) : null}
          </label>
          {error ? (
            <p role="alert" className="bl-callout" data-tone="red">
              {error}
            </p>
          ) : null}
          <div className="bl-actions">
            <Button disabled={busy} onClick={() => setActiveForm(null)}>
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={
                busy ||
                !Number.isFinite(Number(confirmAmount)) ||
                Number(confirmAmount) <= 0
              }
              onClick={() =>
                void submitAction(
                  {
                    type: "confirmReceipt",
                    submissionId: detail.id,
                    paymentId: latestPayment.id,
                    amount: Number(confirmAmount),
                  },
                  `Receipt confirmed for ${detail.invoiceNo}.`,
                )
              }
            >
              {busy ? "Confirming…" : "Confirm receipt"}
            </Button>
          </div>
        </section>
      ) : null}

      {error && !activeForm ? (
        <p role="alert" className="bl-callout" data-tone="red">
          {error}
        </p>
      ) : null}

      <CorrectionComparison detail={detail} onOpenPrevious={onOpenSubmission} />

      <div className="bl-invoice-embed">
        <PublishedInvoice state={invoiceState} />
      </div>

      <OrgAttachmentScope endpointUrl={endpointUrl}>
        <EvidenceSection detail={detail} />
      </OrgAttachmentScope>

      {detail.payments.length > 0 ? (
        <section className="bl-panel bl-stack" aria-label="Payment records">
          <h3>Payment records</h3>
          <dl className="bl-properties">
            {detail.payments.map((p) => (
              <div key={p.id}>
                <dt>
                  <div>{p.processorRef || p.id}</div>
                  {p.txnRef ? (
                    <span className="bl-mono">{p.txnRef}</span>
                  ) : null}
                  {p.issue ? (
                    <div className="bl-note">Problem: {p.issue}</div>
                  ) : null}
                </dt>
                <dd>
                  {hasRecordedPaymentAmount(p) ? (
                    <div className="bl-money">
                      {formatMoney(p.amount, detail.currency)}
                    </div>
                  ) : (
                    <div className="bl-note">Amount not recorded</div>
                  )}
                  <div className="bl-note">
                    {p.confirmed
                      ? "Confirmed"
                      : formatDisplayDate(p.paymentDate)}
                  </div>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      {detail.history.length > 0 ? (
        <section className="bl-panel bl-stack" aria-label="Activity">
          <h3>Activity</h3>
          <dl className="bl-properties">
            {detail.history.map((entry, idx) => {
              const eventKind: HistoryKind = entry.kind ?? entry.action;
              const isFinalRejectionEntry =
                eventKind === "REJECTED" &&
                (typeof entry.final === "boolean"
                  ? entry.final
                  : idx === lastRejectedIdx);
              const eventLabel = isFinalRejectionEntry
                ? "Rejected for good"
                : HISTORY_LABELS[eventKind];
              const fallbackStatusLabel = getStageMeta(
                entry.status,
                isFinalRejectionEntry,
              )[0];
              const eventDetail =
                eventKind === "PAYMENT_CLOSED"
                  ? (formatClosureReason(entry.detail) ??
                    (entry.detail
                      ? formatInlineDates(entry.detail)
                      : fallbackStatusLabel))
                  : entry.detail
                    ? formatInlineDates(entry.detail)
                    : fallbackStatusLabel;

              return (
                <div key={`${entry.at}-${idx}`}>
                  <dt>
                    <div>{eventLabel}</div>
                    <span className="bl-note">
                      {entry.actorName || shortAddress(entry.actor)} ·{" "}
                      {formatDisplayDate(entry.at)}
                    </span>
                  </dt>
                  <dd>{eventDetail}</dd>
                </div>
              );
            })}
          </dl>
        </section>
      ) : null}
    </div>
  );
}
