import { useId, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCheck,
  CircleCheck,
  FilePlus2,
  FileText,
  LockKeyhole,
  Send,
  Undo2,
} from "lucide-react";
import type {
  Command,
  Role,
  SubmissionDetail,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import { getSubmissionActions } from "../lib/roleViewModel.js";
import { PublishedInvoice } from "../private/index.js";
import { submissionDetailToInvoiceState } from "../types.js";
import {
  formatDisplayDate,
  formatMoney,
  shortAddress,
  stages,
} from "../vocabulary.js";
import { Button, Status } from "./Primitives.js";

const HISTORY_LABELS: Record<
  SubmissionDetail["history"][number]["action"],
  string
> = {
  SUBMITTED: "Submitted for review",
  ACCEPTED: "Accepted for payment",
  REJECTED: "Returned for changes",
  PAYMENT_SCHEDULED: "External payment scheduled",
  PAYMENT_RECORDED: "External payment recorded",
  PAYMENT_ISSUE: "Payment issue reported",
  RECEIPT_CONFIRMED: "Receipt confirmed",
};

export function SubmissionDetailView({
  detail,
  organizationName,
  meAddress,
  meRoles,
  loading,
  onBack,
  onRunCommand,
  onStartCorrectionDraft,
}: {
  detail: SubmissionDetail;
  organizationName: string;
  meAddress: string;
  meRoles: readonly Role[];
  loading: boolean;
  onBack: () => void;
  onRunCommand: (command: Command, successMessage: string) => Promise<void>;
  onStartCorrectionDraft?: (replacesSubmissionId: string) => void;
}) {
  const [activeForm, setActiveForm] = useState<
    null | "accept" | "reject" | "schedule" | "record" | "issue" | "confirm"
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState<{
    field: string;
    message: string;
  } | null>(null);
  const fieldErrId = useId();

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
  const [txRef, setTxRef] = useState("");
  const [issueText, setIssueText] = useState("");
  const [confirmAmount, setConfirmAmount] = useState(() =>
    String(latestPayment?.amount ?? detail.total),
  );

  const permissions = useMemo(
    () => getSubmissionActions(detail, meAddress, meRoles),
    [detail, meAddress, meRoles],
  );
  const invoiceState = useMemo(
    () => submissionDetailToInvoiceState(detail),
    [detail],
  );

  const isOwner =
    detail.contributor.address.toLowerCase() === meAddress.toLowerCase();
  const canCorrectAndResubmit =
    isOwner &&
    meRoles.includes("contributor") &&
    detail.status === "REJECTED" &&
    detail.rejection &&
    !detail.rejection.final &&
    !detail.replacedBy &&
    Boolean(onStartCorrectionDraft);

  async function submitAction(command: Command, message: string) {
    setBusy(true);
    setError("");
    setFieldError(null);
    try {
      await onRunCommand(command, message);
      setActiveForm(null);
      setRejectReason("");
      setProcessorRef("");
      setTxRef("");
      setIssueText("");
    } catch (err) {
      if (err instanceof BillingCommandError && err.field) {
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

  const has = (action: SubmissionDetail["can"][number]) =>
    permissions.actions.includes(action);

  return (
    <div className="bl-doc-shell">
      <div className="bl-doc-header">
        <div className="bl-row">
          <Button kind="quiet" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            Back
          </Button>
          <div>
            <div className="bl-row">
              <h1 tabIndex={-1}>{detail.invoiceNo || detail.id}</h1>
              <Status value={detail.status} />
            </div>
            <p className="bl-note">
              {organizationName} · {detail.contributor.name} (
              {shortAddress(detail.contributor.address)}) · Submitted{" "}
              {formatDisplayDate(detail.submittedAt)}
            </p>
          </div>
        </div>
        <div className="bl-money" style={{ fontSize: "var(--bl-title)" }}>
          {formatMoney(detail.total, detail.currency)}
        </div>
      </div>

      {detail.rejection ? (
        <div
          className="bl-callout"
          data-tone={detail.rejection.final ? "red" : "amber"}
        >
          <Undo2 aria-hidden="true" />
          <div>
            <strong>
              {detail.rejection.final
                ? "Final rejection"
                : "Returned for correction"}
              :
            </strong>{" "}
            {detail.rejection.reason}
          </div>
        </div>
      ) : null}

      {detail.replacedBy ? (
        <div className="bl-callout" data-tone="slate">
          Replaced by a newer submission ({detail.replacedBy}). Only the latest
          active submission is payable.
        </div>
      ) : null}

      {permissions.selfActionBlocked ? (
        <div className="bl-callout" data-tone="amber">
          <LockKeyhole aria-hidden="true" />
          You submitted this invoice. Another reviewer or payment operator must
          approve, schedule, or record payment for it.
        </div>
      ) : null}

      <div className="bl-doc-actions-bar">
        <div>
          <p className="bl-muted">{stages[detail.status][3]}</p>
          {detail.payAfter ? (
            <p className="bl-note">
              Pay after: {formatDisplayDate(detail.payAfter)}
            </p>
          ) : null}
        </div>
        <div className="bl-row" style={{ flexWrap: "wrap" }}>
          {canCorrectAndResubmit && onStartCorrectionDraft ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => onStartCorrectionDraft(detail.id)}
            >
              <FilePlus2 aria-hidden="true" />
              Create corrected draft
            </Button>
          ) : null}

          {has("reject") ? (
            <Button
              disabled={busy || loading}
              onClick={() => {
                setError("");
                setActiveForm(activeForm === "reject" ? null : "reject");
              }}
            >
              Return for changes
            </Button>
          ) : null}

          {has("accept") ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => {
                setError("");
                setActiveForm(activeForm === "accept" ? null : "accept");
              }}
            >
              <CircleCheck aria-hidden="true" />
              Accept invoice
            </Button>
          ) : null}

          {has("schedulePayment") ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => {
                setError("");
                setActiveForm(activeForm === "schedule" ? null : "schedule");
              }}
            >
              <CalendarClock aria-hidden="true" />
              Schedule external payment
            </Button>
          ) : null}

          {has("recordPayment") && latestPayment ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => {
                setError("");
                setActiveForm(activeForm === "record" ? null : "record");
              }}
            >
              <Send aria-hidden="true" />
              Record external payment
            </Button>
          ) : null}

          {has("reportPaymentIssue") && latestPayment ? (
            <Button
              kind="danger"
              disabled={busy || loading}
              onClick={() => {
                setError("");
                setActiveForm(activeForm === "issue" ? null : "issue");
              }}
            >
              <AlertTriangle aria-hidden="true" />
              Report payment issue
            </Button>
          ) : null}

          {has("confirmReceipt") && latestPayment ? (
            <Button
              kind="primary"
              disabled={busy || loading}
              onClick={() => {
                setError("");
                setConfirmAmount(String(latestPayment.amount ?? detail.total));
                setActiveForm(activeForm === "confirm" ? null : "confirm");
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
            Acceptance approves {formatMoney(detail.total, detail.currency)} for{" "}
            {detail.contributor.name}. Acceptance does not transfer funds.
          </p>
          <label>
            Eligible to pay on or after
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
        <section className="bl-panel bl-stack" aria-label="Return invoice">
          <h3>Return invoice for changes</h3>
          <label>
            What needs to change?
            <textarea
              rows={3}
              maxLength={1000}
              value={rejectReason}
              disabled={busy}
              placeholder="Explain the missing details or correction needed"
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
            <span>Final rejection (prevents linked resubmission)</span>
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
              disabled={busy || !rejectReason.trim()}
              onClick={() =>
                void submitAction(
                  {
                    type: "reject",
                    submissionId: detail.id,
                    reason: rejectReason.trim(),
                    final: rejectFinal,
                  },
                  `Returned ${detail.invoiceNo} to ${detail.contributor.name}.`,
                )
              }
            >
              {busy ? "Returning…" : "Return invoice"}
            </Button>
          </div>
        </section>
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
            contributor will then confirm receipt.
          </p>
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
        <section
          className="bl-panel bl-stack"
          aria-label="Report payment issue"
        >
          <h3>Report a payment issue</h3>
          <label>
            Issue details
            <textarea
              rows={3}
              value={issueText}
              disabled={busy}
              placeholder="Describe the transfer discrepancy or block"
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
                  `Flagged payment issue on ${detail.invoiceNo}.`,
                )
              }
            >
              {busy ? "Reporting…" : "Report issue"}
            </Button>
          </div>
        </section>
      ) : null}

      {activeForm === "confirm" && latestPayment ? (
        <section className="bl-panel bl-stack" aria-label="Confirm receipt">
          <h3>Confirm payment receipt</h3>
          <p className="bl-note">
            Verify that the funds arrived in your account before confirming.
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
                  `Receipt confirmed for ${detail.invoiceNo}. Find it under Receipts.`,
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

      <div className="bl-invoice-embed">
        <PublishedInvoice state={invoiceState} />
      </div>

      {detail.evidence.length > 0 ? (
        <section className="bl-panel bl-stack" aria-label="Shared files">
          <h3>Shared files</h3>
          <dl className="bl-properties">
            {detail.evidence.map((ev) => (
              <div key={`${ev.kind}:${ev.ref}`}>
                <dt className="bl-row">
                  <FileText aria-hidden="true" />
                  {ev.label}
                </dt>
                <dd className="bl-mono">{ev.kind}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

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
                    <div className="bl-note">Issue: {p.issue}</div>
                  ) : null}
                </dt>
                <dd>
                  <div className="bl-money">
                    {p.amount !== null
                      ? formatMoney(p.amount, detail.currency)
                      : "Pending"}
                  </div>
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
        <section className="bl-panel bl-stack" aria-label="Audit history">
          <h3>Activity</h3>
          <dl className="bl-properties">
            {detail.history.map((entry, idx) => (
              <div key={`${entry.at}-${idx}`}>
                <dt>
                  <div>{HISTORY_LABELS[entry.action]}</div>
                  <span className="bl-note">
                    {entry.actorName || shortAddress(entry.actor)} ·{" "}
                    {formatDisplayDate(entry.at)}
                  </span>
                </dt>
                <dd>{entry.detail || stages[entry.status][0]}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </div>
  );
}
