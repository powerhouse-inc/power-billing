import { useId, useState } from "react";
import { RotateCcw, XCircle } from "lucide-react";
import type {
  ClosureReason,
  Command,
  SubmissionDetail,
} from "../../../billing/protocol.js";
import { CLOSURE_REASON_OPTIONS } from "../lib/correctionComparison.js";
import { formatMoney } from "../vocabulary.js";
import { Button } from "./Primitives.js";

/**
 * Inline confirmation panel for Finance's "Pay again" action (ADR 0004).
 */
export function PayAgainPanel({
  detail,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  detail: SubmissionDetail;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSubmit: (command: Command, successMessage: string) => Promise<void>;
}) {
  return (
    <section className="bl-panel bl-stack" aria-label="Pay again">
      <h3>Pay again</h3>
      <p className="bl-note">
        Returns {detail.invoiceNo} ({formatMoney(detail.total, detail.currency)}
        ) to Accepted so a payment operator can schedule payment again. No money
        moves.
      </p>
      {error ? (
        <p role="alert" className="bl-callout" data-tone="red">
          {error}
        </p>
      ) : null}
      <div className="bl-actions">
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          kind="primary"
          disabled={busy}
          onClick={() =>
            void onSubmit(
              { type: "payAgain", submissionId: detail.id },
              `${detail.invoiceNo} returned to Accepted. Schedule payment when ready.`,
            )
          }
        >
          <RotateCcw aria-hidden="true" />
          {busy ? "Updating…" : "Pay again"}
        </Button>
      </div>
    </section>
  );
}

/**
 * Inline form for Finance's "Close payment" action with Underpaid, Overpaid,
 * or Cancelled reason (ADR 0004).
 */
export function ClosePaymentPanel({
  detail,
  busy,
  error,
  fieldError,
  onClearFieldError,
  onCancel,
  onSubmit,
}: {
  detail: SubmissionDetail;
  busy: boolean;
  error: string;
  fieldError: { field: string; message: string } | null;
  onClearFieldError: () => void;
  onCancel: () => void;
  onSubmit: (command: Command, successMessage: string) => Promise<void>;
}) {
  const [reason, setReason] = useState<ClosureReason | "">("");
  const radioName = useId();
  const legendId = useId();
  const fieldErrId = useId();
  const hasReasonError = fieldError?.field === "reason";

  return (
    <section className="bl-panel bl-stack" aria-label="Close payment">
      <h3>Close payment</h3>
      <p className="bl-note">
        Closing ends payment tracking for {detail.invoiceNo} (
        {formatMoney(detail.total, detail.currency)}). Closing does not prove
        receipt, and a payment operator can use Pay again later to return it to
        Accepted.
      </p>

      <fieldset className="bl-radio-group">
        <legend id={legendId}>Reason for closing payment</legend>
        <div
          role="radiogroup"
          aria-labelledby={legendId}
          aria-invalid={hasReasonError || undefined}
          aria-describedby={hasReasonError ? fieldErrId : undefined}
          className="bl-radio-group-list"
        >
          {CLOSURE_REASON_OPTIONS.map((opt) => (
            <label key={opt.value} className="bl-radio-card">
              <input
                type="radio"
                name={radioName}
                value={opt.value}
                checked={reason === opt.value}
                disabled={busy}
                aria-describedby={hasReasonError ? fieldErrId : undefined}
                onChange={() => {
                  setReason(opt.value);
                  if (hasReasonError) onClearFieldError();
                }}
              />
              <span className="bl-radio-card-text">
                <strong>{opt.label}</strong>
                <span className="bl-note">{opt.description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {hasReasonError ? (
        <span id={fieldErrId} role="alert" className="bl-field-error">
          {fieldError.message}
        </span>
      ) : null}

      {error ? (
        <p role="alert" className="bl-callout" data-tone="red">
          {error}
        </p>
      ) : null}

      <div className="bl-actions">
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          kind="danger"
          disabled={busy || !reason}
          onClick={() => {
            if (!reason) return;
            const label =
              CLOSURE_REASON_OPTIONS.find((o) => o.value === reason)?.label ??
              reason;
            void onSubmit(
              {
                type: "closePayment",
                submissionId: detail.id,
                reason,
              },
              `Closed payment on ${detail.invoiceNo} (${label}). Find it under Payments · Closed.`,
            );
          }}
        >
          <XCircle aria-hidden="true" />
          {busy ? "Closing…" : "Close payment"}
        </Button>
      </div>
    </section>
  );
}
