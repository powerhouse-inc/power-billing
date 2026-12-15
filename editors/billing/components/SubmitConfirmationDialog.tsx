import { useMemo, useState } from "react";
import { ArrowLeft, LockKeyhole, Send } from "lucide-react";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import type {
  Evidence,
  InvoiceSnapshot,
  SubmissionSummary,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import {
  buildSubmissionPayload,
  extractCandidateEvidence,
} from "../lib/draftLinks.js";
import { formatDisplayDate, formatMoney } from "../vocabulary.js";
import { Button, Dialog } from "./Primitives.js";

function summarizePaymentRouting(state: InvoiceState): string {
  const wallet = state.issuer.paymentRouting?.wallet;
  const bank = state.issuer.paymentRouting?.bank;
  if (wallet?.address) {
    const chain = wallet.chainName ? ` (${wallet.chainName})` : "";
    return `Wallet ${wallet.address.slice(0, 8)}…${wallet.address.slice(-6)}${chain}`;
  }
  if (bank?.name) {
    return `Bank · ${bank.name}`;
  }
  return "Not specified on draft";
}

export function SubmitConfirmationDialog({
  draftId,
  state,
  organizationName,
  sourceLabel,
  rejectedSubmissions,
  initialReplacesId,
  onConfirm,
  onClose,
}: {
  draftId: string;
  state: InvoiceState;
  organizationName: string;
  sourceLabel: string;
  rejectedSubmissions: readonly SubmissionSummary[];
  initialReplacesId?: string | null;
  onConfirm: (payload: {
    draftId: string;
    invoice: InvoiceSnapshot;
    evidence: Evidence[];
    replaces: string | null;
  }) => Promise<void>;
  onClose: () => void;
}) {
  const candidates = useMemo(() => extractCandidateEvidence(state), [state]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(
    () =>
      new Set(candidates.filter((c) => c.defaultSelected).map((c) => c.key)),
  );
  const [replacesId, setReplacesId] = useState<string>(initialReplacesId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const currency = (state.currency || "USD").trim().toUpperCase();
  const total = Number.isFinite(state.totalPriceTaxIncl)
    ? state.totalPriceTaxIncl
    : 0;
  const invoiceNo = state.invoiceNo.trim();
  const validationIssue = !invoiceNo
    ? "Add an invoice number before submitting."
    : state.lineItems.length === 0
      ? "Add at least one line item before submitting."
      : total <= 0
        ? "Invoice total must be greater than zero."
        : null;

  function toggleEvidence(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleSubmit() {
    if (validationIssue || busy) return;
    setBusy(true);
    setError("");
    try {
      const selectedEvidence: Evidence[] = candidates
        .filter((c) => selectedKeys.has(c.key))
        .map((c) => ({
          ref: c.ref,
          kind: c.kind,
          ...(c.lineItemId ? { lineItemId: c.lineItemId } : {}),
          label: c.label,
        }));

      const { invoice, evidence } = buildSubmissionPayload(
        state,
        selectedEvidence,
      );

      await onConfirm({
        draftId,
        invoice,
        evidence,
        replaces: replacesId.trim() || null,
      });
    } catch (err) {
      if (err instanceof BillingCommandError && err.field) {
        setError(`${err.message} (${err.field})`);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Unable to submit this invoice. Your private draft was not changed.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Review submission"
      close={() => {
        if (!busy) onClose();
      }}
      wide
    >
      <div className="bl-stack">
        <div className="bl-between">
          <div className="bl-money" style={{ fontSize: "var(--bl-heading)" }}>
            {formatMoney(total, currency)}
          </div>
          <span className="bl-badge" data-tone="slate">
            <LockKeyhole aria-hidden="true" />
            {sourceLabel}
          </span>
        </div>

        <dl className="bl-properties">
          <div>
            <dt>Invoice number</dt>
            <dd>{invoiceNo || "Missing"}</dd>
          </div>
          <div>
            <dt>Recipient organization</dt>
            <dd>{organizationName}</dd>
          </div>
          {state.payer.name ? (
            <div>
              <dt>Payer on invoice</dt>
              <dd>{state.payer.name}</dd>
            </div>
          ) : null}
          <div>
            <dt>Issuer</dt>
            <dd>{state.issuer.name || "Not specified"}</dd>
          </div>
          <div>
            <dt>Invoice date</dt>
            <dd>
              {formatDisplayDate(
                state.dateIssued ?? new Date().toISOString().slice(0, 10),
              )}
            </dd>
          </div>
          <div>
            <dt>Line items</dt>
            <dd>
              {state.lineItems.length}{" "}
              {state.lineItems.length === 1 ? "item" : "items"}
            </dd>
          </div>
          <div>
            <dt>Payment destination</dt>
            <dd>{summarizePaymentRouting(state)}</dd>
          </div>
        </dl>

        {rejectedSubmissions.length > 0 ? (
          <label>
            Resubmission link (optional)
            <select
              value={replacesId}
              disabled={busy}
              onChange={(e) => setReplacesId(e.target.value)}
            >
              <option value="">Submit as a new invoice</option>
              {rejectedSubmissions.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  Replace returned {sub.invoiceNo} (
                  {formatMoney(sub.total, sub.currency)})
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <div>
          <h3>Files to share with {organizationName}</h3>
          {candidates.length > 0 ? (
            <>
              {candidates.map((item) => (
                <label className="bl-check" key={item.key}>
                  <input
                    type="checkbox"
                    checked={selectedKeys.has(item.key)}
                    disabled={busy}
                    onChange={() => toggleEvidence(item.key)}
                  />
                  <span>{item.label}</span>
                </label>
              ))}
              <p className="bl-note">
                Only checked attachments are included in the published copy.
                Unchecked attachments stay private.
              </p>
            </>
          ) : (
            <p className="bl-note">
              No attachments on this draft. Finance will receive the
              allow-listed invoice fields only.
            </p>
          )}
        </div>

        <div className="bl-callout" data-tone="blue">
          <Send aria-hidden="true" />
          Finance receives a separate published copy with only the approved
          fields and checked files. Your private drive, notes, and draft edit
          history stay private.
        </div>

        {validationIssue ? (
          <p role="alert" className="bl-callout" data-tone="amber">
            {validationIssue}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="bl-callout" data-tone="red">
            {error}
          </p>
        ) : null}

        <div className="bl-actions">
          <Button disabled={busy} onClick={onClose}>
            <ArrowLeft aria-hidden="true" />
            Back to draft
          </Button>
          <Button
            kind="primary"
            disabled={busy || Boolean(validationIssue)}
            onClick={() => void handleSubmit()}
          >
            {busy ? "Submitting…" : "Submit for payment"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
