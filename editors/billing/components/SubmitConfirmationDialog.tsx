import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  LockKeyhole,
  Paperclip,
  Receipt,
  RefreshCw,
  Send,
  Trash2,
  Upload,
} from "lucide-react";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { useAttachments } from "@powerhousedao/reactor-browser";
import type {
  BillingErrorCode,
  Evidence,
  EvidenceKind,
  InvoiceSnapshot,
  SubmissionSummary,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import { validateChangeNote } from "../lib/correctionComparison.js";
import {
  buildSubmissionPayload,
  computeSubmissionKey,
} from "../lib/draftLinks.js";
import {
  EVIDENCE_LOCKED_MESSAGE,
  applyDraftFileReads,
  buildEvidenceUploadPlan,
  buildInitialEvidenceItems,
  createInitialSubmitFlowState,
  evidenceKindLabel,
  formatFileSize,
  reduceSubmitFlowState,
  sanitizeEvidenceLabel,
} from "../lib/evidence.js";
import type {
  DraftEvidenceItem,
  DraftFileReadResult,
  LockedSubmission,
  UploadItemProgress,
} from "../lib/evidence.js";
import { uploadEvidencePlan } from "../lib/orgAttachments.js";
import type { OrgAttachmentClient } from "../lib/orgAttachments.js";
import { readOpenDraftFile } from "../private/attachments.js";
import { formatDisplayDate, formatMoney } from "../vocabulary.js";
import { OrgAttachmentScope } from "./OrgAttachmentScope.js";
import { Button, Dialog } from "./Primitives.js";

const DEFAULT_PENDING_RETRY_DELAYS_MS: readonly number[] = [1500, 3000, 5000];

/**
 * Refusals the server makes before it claims a submission key (design 07 D7:
 * the claim's dry run), so nothing is held for the key afterwards.
 */
const PRE_CLAIM_REFUSALS: ReadonlySet<BillingErrorCode> = new Set([
  "INVALID_INPUT",
  "DUPLICATE_INVOICE",
]);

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

/**
 * A draft file without its bytes on this device can't be checked until a
 * file is chosen for it, so it never blocks the others.
 */
function canToggle(item: DraftEvidenceItem): boolean {
  return !(item.loading || (item.missingReason && !item.file));
}

function EvidenceKindIcon({ kind }: { kind: EvidenceKind }) {
  switch (kind) {
    case "baseInvoice":
      return <FileText aria-hidden="true" />;
    case "timeTrackingReport":
      return <Clock aria-hidden="true" />;
    case "receipt":
      return <Receipt aria-hidden="true" />;
  }
}

function UploadProgressBadge({ progress }: { progress: UploadItemProgress }) {
  if (progress.stage === "done") {
    return (
      <span className="bl-badge" data-tone="green">
        <CheckCircle2 aria-hidden="true" />
        Uploaded
      </span>
    );
  }
  if (progress.stage === "error") {
    return (
      <span className="bl-badge" data-tone="red">
        <AlertCircle aria-hidden="true" />
        Upload failed
      </span>
    );
  }
  const label =
    progress.stage === "queued"
      ? "Queued"
      : progress.stage === "hashing"
        ? "Hashing…"
        : progress.stage === "reserving"
          ? "Reserving…"
          : progress.indeterminate
            ? "Uploading…"
            : `Uploading ${progress.percent}%`;

  return (
    <span className="bl-evidence-upload-status">
      <span className="bl-spin" aria-hidden="true">
        <Loader2 aria-hidden="true" />
      </span>
      <span>{label}</span>
    </span>
  );
}

export interface SubmitConfirmationDialogProps {
  draftId: string;
  draftRevision: number;
  state: InvoiceState;
  organizationName: string;
  sourceLabel: string;
  endpointUrl: string | null;
  rejectedSubmissions: readonly SubmissionSummary[];
  initialReplacesId?: string | null;
  /** Test seam: provide a fake Connect attachment client instead of resolving one from the org Switchboard. */
  attachmentClientOverride?: OrgAttachmentClient | null;
  /**
   * Reads a file attached to the draft from its private store (ADR 0020).
   * Defaults to the draft open in Billing; never the organization's host.
   */
  readDraftFile?: (ref: string) => Promise<DraftFileReadResult>;
  /** Test seam: customize EVIDENCE_PENDING auto-retry delays. */
  pendingRetryDelaysMs?: readonly number[];
  /** What an earlier submit for this draft revision sent. When set, the evidence is fixed to it. */
  lockedSubmission?: LockedSubmission | null;
  /** Called once, right before the first `submit` call for this draft revision. */
  onSubmissionLocked?: (locked: LockedSubmission) => void;
  /**
   * Called when the server refused that first `submit` before claiming
   * anything (`INVALID_INPUT`, `DUPLICATE_INVOICE`), so the lock is released.
   */
  onSubmissionUnlocked?: (revision: number) => void;
  onConfirm: (payload: {
    draftId: string;
    revision: number;
    submissionKey: string;
    invoice: InvoiceSnapshot;
    evidence: Evidence[];
    replaces: string | null;
    changeNote?: string | null;
  }) => Promise<void>;
  onClose: () => void;
}

export function SubmitConfirmationDialog(props: SubmitConfirmationDialogProps) {
  return (
    <OrgAttachmentScope endpointUrl={props.endpointUrl}>
      <SubmitConfirmationDialogBody {...props} />
    </OrgAttachmentScope>
  );
}

function SubmitConfirmationDialogBody({
  draftId,
  draftRevision,
  state,
  organizationName,
  sourceLabel,
  rejectedSubmissions,
  initialReplacesId,
  attachmentClientOverride,
  readDraftFile,
  pendingRetryDelaysMs = DEFAULT_PENDING_RETRY_DELAYS_MS,
  lockedSubmission,
  onSubmissionLocked,
  onSubmissionUnlocked,
  onConfirm,
  onClose,
}: SubmitConfirmationDialogProps) {
  // The client is bound to the organization Switchboard by the surrounding
  // OrgAttachmentScope; there is none without a trusted endpoint.
  const scopedClient = useAttachments();
  const [items, setItems] = useState<DraftEvidenceItem[]>(() =>
    buildInitialEvidenceItems(state),
  );
  const [receiptLineId, setReceiptLineId] = useState<string>(
    () => state.lineItems[0]?.id ?? "",
  );
  const [replacesId, setReplacesId] = useState<string>(initialReplacesId ?? "");
  const [changeNote, setChangeNote] = useState<string>(
    lockedSubmission?.changeNote ?? "",
  );
  const [changeNoteError, setChangeNoteError] = useState<string | null>(null);
  const [locked, setLocked] = useState<LockedSubmission | null>(
    lockedSubmission ?? null,
  );
  const changeNoteId = useId();
  const changeNoteHintId = useId();
  const changeNoteErrId = useId();
  const [flow, setFlow] = useState(() => ({
    ...createInitialSubmitFlowState(),
    submissionKey: lockedSubmission?.submissionKey ?? null,
  }));

  const nextIdRef = useRef(1);
  const abortRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockedRef = useRef<LockedSubmission | null>(lockedSubmission ?? null);
  // True once a `submit` under the locked key may have left a server claim:
  // a lock handed back from an earlier dialog, or an attempt that ended in
  // EVIDENCE_PENDING, UNAVAILABLE or any other answer that is not a
  // refusal before the claim.
  const claimMayExistRef = useRef(lockedSubmission != null);
  const inFlightRef = useRef(false);
  const onConfirmRef = useRef(onConfirm);
  useEffect(() => {
    onConfirmRef.current = onConfirm;
  });
  const pendingAttemptRef = useRef(0);
  const mountedRef = useRef(true);

  const baseInputRef = useRef<HTMLInputElement | null>(null);
  const timeInputRef = useRef<HTMLInputElement | null>(null);
  const receiptInputRef = useRef<HTMLInputElement | null>(null);
  const receiptSelectId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      abortRef.current?.abort();
    };
  }, []);

  // Read every file attached to the draft from private storage once, so it
  // is listed checked with its bytes, or unchecked when it is not here.
  const initialItemsRef = useRef(items);
  const readDraftFileRef = useRef(readDraftFile);
  useEffect(() => {
    const pending = initialItemsRef.current.filter(
      (item) => item.loading && item.existingRef,
    );
    if (pending.length === 0) return;
    const read =
      readDraftFileRef.current ??
      ((ref: string) => readOpenDraftFile(draftId, ref));
    let cancelled = false;
    void Promise.all(
      pending.map(async (item): Promise<[string, DraftFileReadResult]> => [
        item.id,
        await read(item.existingRef ?? "").catch((): DraftFileReadResult => ({
          kind: "missing",
          reason: "Could not load this file. Attach it again.",
        })),
      ]),
    ).then((entries) => {
      if (cancelled) return;
      const reads = new Map(entries);
      setItems((prev) => applyDraftFileReads(prev, reads));
    });
    return () => {
      cancelled = true;
    };
  }, [draftId]);

  const lineDescriptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const [idx, line] of state.lineItems.entries()) {
      const desc = line.description.trim();
      map.set(
        line.id,
        desc ? `Line ${idx + 1}: ${desc.slice(0, 40)}` : `Line ${idx + 1}`,
      );
    }
    return map;
  }, [state.lineItems]);

  const currency = (state.currency || "USD").trim().toUpperCase();
  const total = Number.isFinite(state.totalPriceTaxIncl)
    ? state.totalPriceTaxIncl
    : 0;
  const invoiceNo = state.invoiceNo.trim();
  const effectiveReplacesId = (locked?.replaces ?? replacesId).trim();
  const isCorrection = effectiveReplacesId.length > 0;
  const replacedSubmission = isCorrection
    ? (rejectedSubmissions.find((sub) => sub.id === effectiveReplacesId) ??
      null)
    : null;
  const numberMismatch =
    isCorrection &&
    replacedSubmission !== null &&
    invoiceNo.length > 0 &&
    invoiceNo !== replacedSubmission.invoiceNo;
  const changeNoteValidation = isCorrection
    ? validateChangeNote(locked?.changeNote ?? changeNote)
    : null;

  const validationIssue = !invoiceNo
    ? "Add an invoice number before submitting."
    : state.lineItems.length === 0
      ? "Add at least one line item before submitting."
      : total <= 0
        ? "Invoice total must be greater than zero."
        : numberMismatch
          ? `A correction must keep invoice number ${replacedSubmission.invoiceNo}.`
          : null;

  const uploadPlan = useMemo(() => buildEvidenceUploadPlan(items), [items]);
  const selectedCount =
    uploadPlan.uploads.length +
    uploadPlan.ready.length +
    uploadPlan.missingFileItems.length;

  const filesLoading = items.some((item) => item.loading);

  const isBusy =
    flow.phase === "uploading" ||
    flow.phase === "submitting" ||
    flow.phase === "evidence-pending";
  const isWaitingEvidence =
    flow.phase === "evidence-pending" ||
    flow.phase === "evidence-pending-manual";

  const hasBaseItem = items.some((i) => i.kind === "baseInvoice");
  const hasTimeItem = items.some((i) => i.kind === "timeTrackingReport");

  function clearPendingRetry() {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    pendingAttemptRef.current = 0;
  }

  function resetIdleIfEditable() {
    clearPendingRetry();
    setFlow((prev) =>
      prev.phase === "idle" ? prev : createInitialSubmitFlowState(),
    );
  }

  // Once a submission key has been used, the evidence, invoice and replaced
  // submission are what the server holds for it. They cannot change here.
  const isLocked = locked !== null;

  function toggleItem(itemId: string) {
    if (isBusy || isLocked) return;
    resetIdleIfEditable();
    setItems((prev) =>
      prev.map((item) =>
        item.id === itemId && canToggle(item)
          ? { ...item, selected: !item.selected }
          : item,
      ),
    );
  }

  function attachFileToSingletonSlot(
    kind: "baseInvoice" | "timeTrackingReport",
    file: File | null,
  ) {
    if (!file || isBusy || isLocked) return;
    resetIdleIfEditable();
    const label = sanitizeEvidenceLabel(file.name, evidenceKindLabel(kind));
    setItems((prev) => {
      const existingIdx = prev.findIndex((item) => item.kind === kind);
      if (existingIdx >= 0) {
        return prev.map((item, idx) =>
          idx === existingIdx
            ? {
                ...item,
                label,
                selected: true,
                file,
                loading: false,
                missingReason: undefined,
                uploadedRef: undefined,
              }
            : item,
        );
      }
      const id = `picked-${kind}-${nextIdRef.current++}`;
      return [
        ...prev,
        {
          id,
          kind,
          label,
          selected: true,
          file,
        },
      ];
    });
  }

  function attachReceiptFile(file: File | null) {
    if (!file || isBusy || isLocked) return;
    const targetLineId = receiptLineId || state.lineItems[0]?.id;
    if (!targetLineId) return;
    resetIdleIfEditable();
    const id = `picked-receipt-${nextIdRef.current++}`;
    const label = sanitizeEvidenceLabel(
      file.name,
      evidenceKindLabel("receipt"),
    );
    setItems((prev) => [
      ...prev,
      {
        id,
        kind: "receipt",
        lineItemId: targetLineId,
        label,
        selected: true,
        file,
      },
    ]);
  }

  function replaceItemFile(itemId: string, file: File | null) {
    if (!file || isBusy || isLocked) return;
    resetIdleIfEditable();
    setItems((prev) =>
      prev.map((item) =>
        item.id === itemId
          ? {
              ...item,
              label: sanitizeEvidenceLabel(
                file.name,
                evidenceKindLabel(item.kind),
              ),
              selected: true,
              file,
              loading: false,
              missingReason: undefined,
              uploadedRef: undefined,
            }
          : item,
      ),
    );
  }

  function removeItem(itemId: string) {
    if (isBusy || isLocked) return;
    resetIdleIfEditable();
    setItems((prev) => prev.filter((item) => item.id !== itemId));
  }

  async function executeSubmitAttempt(payload: LockedSubmission) {
    if (lockedRef.current === null) {
      lockedRef.current = payload;
      setLocked(payload);
      onSubmissionLocked?.(payload);
    }
    setFlow((prev) =>
      reduceSubmitFlowState(prev, {
        type: "start-submit",
        submissionKey: payload.submissionKey,
      }),
    );

    try {
      await onConfirmRef.current({
        draftId,
        revision: payload.revision,
        submissionKey: payload.submissionKey,
        invoice: payload.invoice,
        evidence: payload.evidence,
        replaces: payload.replaces,
        ...(payload.replaces && payload.changeNote
          ? { changeNote: payload.changeNote }
          : {}),
      });
      if (!mountedRef.current) return;
      clearPendingRetry();
      setFlow((prev) =>
        reduceSubmitFlowState(prev, { type: "submit-success" }),
      );
    } catch (err) {
      if (!mountedRef.current) return;

      if (
        err instanceof BillingCommandError &&
        err.code === "EVIDENCE_PENDING"
      ) {
        claimMayExistRef.current = true;
        const maxAutoRetries = pendingRetryDelaysMs.length + 1;
        const nextAttempt = pendingAttemptRef.current + 1;
        pendingAttemptRef.current = nextAttempt;
        const canAutoRetry = nextAttempt < maxAutoRetries;

        setFlow((prev) =>
          reduceSubmitFlowState(prev, {
            type: "submit-evidence-pending",
            message: err.message,
            maxAutoRetries,
          }),
        );

        if (canAutoRetry) {
          const delayMs =
            pendingRetryDelaysMs[
              Math.min(nextAttempt - 1, pendingRetryDelaysMs.length - 1)
            ] ?? 2000;
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            const retryPayload = lockedRef.current;
            if (!mountedRef.current || !retryPayload) return;
            void executeSubmitAttempt(retryPayload);
          }, delayMs);
        }
        return;
      }

      clearPendingRetry();
      if (
        err instanceof BillingCommandError &&
        PRE_CLAIM_REFUSALS.has(err.code) &&
        !claimMayExistRef.current
      ) {
        // Refused before any claim: nothing is held for this key, so the
        // contributor may fix the note, the replaced invoice or the files.
        lockedRef.current = null;
        setLocked(null);
        onSubmissionUnlocked?.(payload.revision);
      } else {
        claimMayExistRef.current = true;
      }
      if (err instanceof BillingCommandError) {
        if (err.field === "changeNote") {
          setChangeNoteError(err.message);
        }
        setFlow((prev) =>
          reduceSubmitFlowState(prev, {
            type: "submit-error",
            code: err.code,
            message: err.message,
            field: err.field,
          }),
        );
      } else {
        setFlow((prev) =>
          reduceSubmitFlowState(prev, {
            type: "submit-error",
            code: null,
            message:
              err instanceof Error
                ? err.message
                : "Unable to submit this invoice. Your private draft was not changed.",
          }),
        );
      }
    }
  }

  function resolveOrgAttachmentClient(): OrgAttachmentClient | null {
    if (attachmentClientOverride !== undefined) {
      return attachmentClientOverride;
    }
    return scopedClient ?? null;
  }

  async function handleSubmit() {
    if (validationIssue || isBusy || filesLoading || inFlightRef.current)
      return;
    inFlightRef.current = true;
    try {
      await runSubmit();
    } finally {
      inFlightRef.current = false;
    }
  }

  async function runSubmit() {
    // A key was already used: send exactly what it first sent (same key,
    // evidence, invoice, changeNote), never a recomputed payload.
    if (lockedRef.current) {
      await executeSubmitAttempt(lockedRef.current);
      return;
    }

    const replacesValue = replacesId.trim() || null;
    let validatedChangeNote: string | null = null;
    if (replacesValue) {
      const checked = validateChangeNote(changeNote);
      if (!checked.ok) {
        setChangeNoteError(checked.message);
        return;
      }
      validatedChangeNote = checked.value;
      setChangeNoteError(null);
    }

    const plan = buildEvidenceUploadPlan(items);
    if (plan.missingFileItems.length > 0) {
      setFlow((prev) =>
        reduceSubmitFlowState(prev, {
          type: "upload-failed",
          message:
            "Choose a file for every checked evidence item, or uncheck items you do not want to share.",
        }),
      );
      return;
    }

    let finalEvidence: Evidence[] = [...plan.ready];

    if (plan.uploads.length > 0) {
      const client = resolveOrgAttachmentClient();
      if (!client) {
        setFlow((prev) =>
          reduceSubmitFlowState(prev, {
            type: "upload-failed",
            message:
              "Cannot upload files right now: no trusted organization Switchboard is connected for this drive.",
          }),
        );
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;

      setFlow((prev) =>
        reduceSubmitFlowState(prev, {
          type: "start-upload",
          itemIds: plan.uploads.map((u) => u.itemId),
        }),
      );

      const uploadResult = await uploadEvidencePlan({
        client,
        plan,
        signal: controller.signal,
        onItemProgress: (event) => {
          if (!mountedRef.current) return;
          if (event.stage === "done" && event.ref) {
            const doneRef = event.ref;
            setFlow((prev) =>
              reduceSubmitFlowState(prev, {
                type: "item-done",
                itemId: event.itemId,
                ref: doneRef,
                deduped: event.deduped,
              }),
            );
          } else if (event.stage === "error") {
            setFlow((prev) =>
              reduceSubmitFlowState(prev, {
                type: "item-error",
                itemId: event.itemId,
                message: event.error ?? "Upload failed.",
              }),
            );
          } else if (
            event.stage === "hashing" ||
            event.stage === "reserving" ||
            event.stage === "uploading"
          ) {
            const activeStage = event.stage;
            setFlow((prev) =>
              reduceSubmitFlowState(prev, {
                type: "item-progress",
                itemId: event.itemId,
                stage: activeStage,
                percent: event.percent,
                indeterminate: event.indeterminate,
              }),
            );
          }
        },
      });

      if (!mountedRef.current) return;

      // Remember any uploaded refs so retries do not re-upload already committed files
      if (uploadResult.uploadedRefsByItemId.size > 0) {
        setItems((prev) =>
          prev.map((item) => {
            const uploadedRef = uploadResult.uploadedRefsByItemId.get(item.id);
            return uploadedRef ? { ...item, uploadedRef } : item;
          }),
        );
      }

      if (!uploadResult.ok) {
        setFlow((prev) =>
          reduceSubmitFlowState(prev, {
            type: "upload-failed",
            message: uploadResult.message,
          }),
        );
        return;
      }

      finalEvidence = uploadResult.evidence;
    }

    const { invoice, evidence } = buildSubmissionPayload(state, finalEvidence);
    const submissionKey = await computeSubmissionKey({
      draftId,
      revision: draftRevision,
      replaces: replacesValue,
    });

    if (!mountedRef.current) return;

    await executeSubmitAttempt({
      submissionKey,
      revision: draftRevision,
      invoice,
      evidence,
      replaces: replacesValue,
      ...(replacesValue ? { changeNote: validatedChangeNote } : {}),
    });
  }

  function handleCloseOrCancel() {
    if (flow.phase === "uploading" || flow.phase === "submitting") return;
    clearPendingRetry();
    abortRef.current?.abort();
    onClose();
  }

  const maxAutoRetries = pendingRetryDelaysMs.length + 1;
  const uploadEntries = Object.values(flow.items);
  const uploadSummary =
    flow.phase === "uploading"
      ? `Uploading files: ${
          uploadEntries.filter((i) => i.stage === "done").length
        } of ${uploadEntries.length} done.`
      : flow.phase === "evidence-pending"
        ? "Finishing file verification."
        : "";
  const primaryLabel =
    flow.phase === "uploading"
      ? "Uploading files…"
      : flow.phase === "submitting"
        ? "Submitting…"
        : flow.phase === "evidence-pending"
          ? "Waiting for server…"
          : flow.phase === "evidence-pending-manual"
            ? "Retry submission"
            : isLocked && flow.phase !== "done"
              ? "Resume submission"
              : isCorrection
                ? "Resubmit correction"
                : "Submit for payment";

  return (
    <Dialog title="Review submission" close={handleCloseOrCancel} wide>
      <div className="bl-stack">
        <div className="bl-between">
          <div className="bl-money bl-money-heading">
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
            Replace returned invoice (optional)
            <select
              value={replacesId}
              disabled={isBusy || isWaitingEvidence || isLocked}
              onChange={(e) => {
                resetIdleIfEditable();
                setReplacesId(e.target.value);
                setChangeNoteError(null);
              }}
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

        {isCorrection ? (
          <div className="bl-stack bl-correction-note-box">
            {replacedSubmission?.rejection?.reason ? (
              <div className="bl-callout" data-tone="amber">
                <div>
                  <strong>Returned for correction:</strong>{" "}
                  {replacedSubmission.rejection.reason}
                </div>
              </div>
            ) : null}
            <div className="bl-field">
              <label htmlFor={changeNoteId}>Change note</label>
              <input
                id={changeNoteId}
                type="text"
                maxLength={200}
                value={locked?.changeNote ?? changeNote}
                disabled={isBusy || isWaitingEvidence || isLocked}
                placeholder="e.g. Updated hours from 10 to 8 and attached revised timesheet"
                aria-required="true"
                aria-invalid={Boolean(changeNoteError)}
                aria-describedby={[
                  changeNoteHintId,
                  changeNoteError ? changeNoteErrId : null,
                ]
                  .filter(Boolean)
                  .join(" ")}
                onChange={(e) => {
                  resetIdleIfEditable();
                  const singleLine = e.target.value.replace(/[\r\n]+/g, " ");
                  setChangeNote(singleLine);
                  if (changeNoteError) setChangeNoteError(null);
                }}
              />
              <span id={changeNoteHintId} className="bl-note">
                Required, one line. Shown to reviewers alongside the previous
                version ({(locked?.changeNote ?? changeNote).trim().length}
                /200).
              </span>
              {changeNoteError ? (
                <span
                  id={changeNoteErrId}
                  role="alert"
                  className="bl-field-error"
                >
                  {changeNoteError}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="bl-stack bl-evidence-picker-section">
          <div className="bl-between">
            <h3>Files to share with {organizationName}</h3>
            {selectedCount > 0 ? (
              <span className="bl-note">
                {selectedCount} {selectedCount === 1 ? "file" : "files"}{" "}
                selected
              </span>
            ) : null}
          </div>

          {isLocked ? (
            <div className="bl-callout" data-tone="blue">
              <LockKeyhole aria-hidden="true" />
              {EVIDENCE_LOCKED_MESSAGE}
            </div>
          ) : null}

          {locked ? (
            <ul className="bl-evidence-list" aria-label="Files already sent">
              {locked.evidence.map((ev, idx) => (
                <li
                  className="bl-evidence-item"
                  key={`${ev.kind}:${ev.lineItemId ?? ""}:${ev.ref}:${idx}`}
                >
                  <div className="bl-evidence-row">
                    <div className="bl-evidence-meta">
                      <EvidenceKindIcon kind={ev.kind} />
                      <span className="bl-evidence-text">
                        <span className="bl-evidence-name">{ev.label}</span>
                        <span className="bl-note">
                          {evidenceKindLabel(ev.kind)}
                          {ev.lineItemId && lineDescriptions.get(ev.lineItemId)
                            ? ` · ${lineDescriptions.get(ev.lineItemId)}`
                            : ""}
                        </span>
                      </span>
                    </div>
                  </div>
                </li>
              ))}
              {locked.evidence.length === 0 ? (
                <li className="bl-note">
                  No files were sent with this submission.
                </li>
              ) : null}
            </ul>
          ) : null}

          {!isLocked ? (
            <div className="bl-evidence-picker-bar">
              <input
                ref={baseInputRef}
                type="file"
                className="bl-sr-only"
                aria-label="Choose base invoice file"
                disabled={isBusy}
                onChange={(e) => {
                  attachFileToSingletonSlot(
                    "baseInvoice",
                    e.target.files?.[0] ?? null,
                  );
                  e.target.value = "";
                }}
              />
              <Button
                disabled={isBusy}
                onClick={() => baseInputRef.current?.click()}
              >
                <Upload aria-hidden="true" />
                {hasBaseItem ? "Replace base invoice" : "Attach base invoice"}
              </Button>

              <input
                ref={timeInputRef}
                type="file"
                className="bl-sr-only"
                aria-label="Choose time tracking report file"
                disabled={isBusy}
                onChange={(e) => {
                  attachFileToSingletonSlot(
                    "timeTrackingReport",
                    e.target.files?.[0] ?? null,
                  );
                  e.target.value = "";
                }}
              />
              <Button
                disabled={isBusy}
                onClick={() => timeInputRef.current?.click()}
              >
                <Clock aria-hidden="true" />
                {hasTimeItem ? "Replace timesheet" : "Attach timesheet"}
              </Button>

              {state.lineItems.length > 0 ? (
                <div className="bl-evidence-receipt-picker">
                  {state.lineItems.length > 1 ? (
                    <select
                      id={receiptSelectId}
                      aria-label="Line item for receipt"
                      className="bl-evidence-line-select"
                      value={receiptLineId}
                      disabled={isBusy}
                      onChange={(e) => setReceiptLineId(e.target.value)}
                    >
                      {state.lineItems.map((line, idx) => (
                        <option key={line.id} value={line.id}>
                          Line {idx + 1}
                          {line.description.trim()
                            ? `: ${line.description.trim().slice(0, 28)}`
                            : ""}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  <input
                    ref={receiptInputRef}
                    type="file"
                    className="bl-sr-only"
                    aria-label="Choose line item receipt file"
                    disabled={isBusy}
                    onChange={(e) => {
                      attachReceiptFile(e.target.files?.[0] ?? null);
                      e.target.value = "";
                    }}
                  />
                  <Button
                    disabled={isBusy}
                    onClick={() => receiptInputRef.current?.click()}
                  >
                    <Paperclip aria-hidden="true" />
                    Add receipt
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {!isLocked && items.length > 0 ? (
            <ul className="bl-evidence-list">
              {items.map((item) => {
                const progress = flow.items[item.id] as
                  | UploadItemProgress
                  | undefined;
                const lineCaption = item.lineItemId
                  ? lineDescriptions.get(item.lineItemId)
                  : undefined;
                const fileSize = item.file
                  ? formatFileSize(item.file.size)
                  : "";

                return (
                  <li className="bl-evidence-item" key={item.id}>
                    <div className="bl-evidence-row">
                      <label className="bl-check bl-evidence-check">
                        <input
                          type="checkbox"
                          checked={item.selected}
                          disabled={isBusy || !canToggle(item)}
                          aria-describedby={
                            item.missingReason
                              ? `${item.id}-missing`
                              : undefined
                          }
                          onChange={() => toggleItem(item.id)}
                        />
                        <EvidenceKindIcon kind={item.kind} />
                        <span className="bl-evidence-text">
                          <span className="bl-evidence-name">{item.label}</span>
                          <span className="bl-note">
                            {evidenceKindLabel(item.kind)}
                            {lineCaption ? ` · ${lineCaption}` : ""}
                            {fileSize ? ` · ${fileSize}` : ""}
                            {item.loading ? " · Loading file…" : ""}
                          </span>
                          {item.missingReason && !item.file ? (
                            <span
                              id={`${item.id}-missing`}
                              className="bl-field-error"
                            >
                              {item.missingReason}
                            </span>
                          ) : null}
                        </span>
                      </label>

                      <div className="bl-evidence-actions">
                        {progress ? (
                          <UploadProgressBadge progress={progress} />
                        ) : null}

                        {!isBusy ? (
                          <>
                            <label className="bl-btn bl-evidence-file-btn">
                              <input
                                type="file"
                                className="bl-sr-only"
                                aria-label={`Choose file for ${item.label}`}
                                onChange={(e) => {
                                  replaceItemFile(
                                    item.id,
                                    e.target.files?.[0] ?? null,
                                  );
                                  e.target.value = "";
                                }}
                              />
                              {item.file ? "Replace" : "Choose file"}
                            </label>
                            {!item.existingRef ? (
                              <Button
                                kind="quiet"
                                aria-label={`Remove ${item.label}`}
                                onClick={() => removeItem(item.id)}
                              >
                                <Trash2 aria-hidden="true" />
                              </Button>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    </div>

                    {progress &&
                    (progress.stage === "hashing" ||
                      progress.stage === "reserving" ||
                      progress.stage === "uploading") ? (
                      <progress
                        className="bl-progress"
                        max={100}
                        value={
                          progress.indeterminate ? undefined : progress.percent
                        }
                      />
                    ) : null}

                    {progress?.stage === "error" && progress.error ? (
                      <p className="bl-field-error" role="alert">
                        {progress.error}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : isLocked ? null : (
            <p className="bl-note">
              No files selected yet. You can attach supporting PDFs or receipts
              above, or submit the invoice fields on their own.
            </p>
          )}
        </div>

        <div className="bl-callout" data-tone="blue">
          <Send aria-hidden="true" />
          <div>
            Files you choose and check are hashed and uploaded to{" "}
            {organizationName} only when you select{" "}
            {isCorrection ? "Resubmit correction" : "Submit for payment"}. Your
            private drive, notes, draft edit history, and unchecked files stay
            private.{" "}
            {`If ${organizationName} refuses the submission, files already uploaded stay on its Switchboard. No one can download them there, you included, unless a document there refers to them (as a later submission of the same file does), but Billing cannot delete them, and whoever runs that host can see its storage.`}
          </div>
        </div>

        {validationIssue ? (
          <p role="alert" className="bl-callout" data-tone="amber">
            {validationIssue}
          </p>
        ) : null}

        {flow.phase === "evidence-pending" ? (
          <div className="bl-callout" role="status" data-tone="blue">
            <span className="bl-spin" aria-hidden="true">
              <Loader2 aria-hidden="true" />
            </span>
            <div>
              <strong>Finishing file verification…</strong> Your uploaded files
              are still settling on {organizationName}&apos;s server. Retrying
              safely with the same submission (attempt {flow.pendingAttempt + 1}{" "}
              of {maxAutoRetries}) — no duplicate invoice will be created.
            </div>
          </div>
        ) : null}

        {flow.phase === "evidence-pending-manual" ? (
          <div className="bl-callout" role="alert" data-tone="amber">
            <RefreshCw aria-hidden="true" />
            <div>
              <strong>Files are still processing on the server.</strong>{" "}
              {flow.error ||
                "Select Retry submission to check again with the same submission key — no duplicate invoice will be created."}
            </div>
          </div>
        ) : null}

        {(flow.phase === "upload-error" || flow.phase === "submit-error") &&
        flow.error ? (
          <p role="alert" className="bl-callout" data-tone="red">
            {flow.error}
          </p>
        ) : null}

        <p className="bl-sr-only" role="status" aria-live="polite">
          {uploadSummary}
        </p>

        <div className="bl-actions">
          {flow.phase === "uploading" ? (
            <Button onClick={() => abortRef.current?.abort()}>
              Cancel upload
            </Button>
          ) : null}
          <Button
            disabled={flow.phase === "uploading" || flow.phase === "submitting"}
            onClick={handleCloseOrCancel}
          >
            <ArrowLeft aria-hidden="true" />
            {isWaitingEvidence ? "Cancel" : "Back to draft"}
          </Button>
          <Button
            kind="primary"
            disabled={
              Boolean(validationIssue) ||
              filesLoading ||
              (isCorrection &&
                !isLocked &&
                changeNoteValidation !== null &&
                !changeNoteValidation.ok)
            }
            aria-describedby={
              isCorrection &&
              !isLocked &&
              changeNoteValidation !== null &&
              !changeNoteValidation.ok
                ? changeNoteHintId
                : undefined
            }
            aria-disabled={isBusy || undefined}
            aria-busy={isBusy || undefined}
            onClick={() => void handleSubmit()}
          >
            {isBusy ? (
              <span className="bl-spin" aria-hidden="true">
                <Loader2 aria-hidden="true" />
              </span>
            ) : flow.phase === "evidence-pending-manual" ? (
              <RefreshCw aria-hidden="true" />
            ) : null}
            {primaryLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
