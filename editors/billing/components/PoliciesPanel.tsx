import { useEffect, useId, useRef, useState } from "react";
import { AlertCircle, Check, Clock3, ShieldCheck } from "lucide-react";
import type {
  Policies,
  PolicyName,
  PolicyRequest,
  PolicyTurnOff,
  WorkspaceAbility,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import {
  POLICY_LIST,
  POLICY_META,
  buildSinglePolicyTurnOff,
  formatHistoryDateTime,
  formatPolicyCommandError,
  formatPolicyNames,
  formatPolicyToggleNotice,
  policyNamesFromTurnOff,
  togglePolicyValue,
} from "../lib/policiesAndHistory.js";
import { Button, Dialog } from "./Primitives.js";

function focusLater(getElement: () => HTMLElement | null | undefined) {
  const run = () => {
    getElement()?.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run);
  } else {
    run();
  }
}

function RequestPolicyOffDialog({
  policy,
  busy,
  onConfirm,
  onClose,
}: {
  policy: PolicyName;
  busy: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const meta = POLICY_META[policy];

  useEffect(() => {
    cancelRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <Dialog
      title="Ask another administrator to turn this off"
      close={() => {
        if (!busy) onClose();
      }}
    >
      <div className="bl-stack">
        <p>
          Turning off <strong>&ldquo;{meta.label}&rdquo;</strong> weakens an
          organization safeguard, so another administrator must confirm it
          before it takes effect.
        </p>
        <p className="bl-note">
          The policy stays on until another administrator confirms the request.
          Your request will be recorded in directory history.
        </p>
        <div className="bl-actions">
          <Button ref={cancelRef} disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            kind="primary"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void onConfirm()}
          >
            {busy ? "Sending request…" : "Ask another administrator"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function ConfirmPolicyOffDialog({
  request,
  policiesToTurnOff,
  busy,
  onConfirm,
  onClose,
}: {
  request: PolicyRequest;
  policiesToTurnOff: readonly PolicyName[];
  busy: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const multiple = policiesToTurnOff.length > 1;

  useEffect(() => {
    cancelRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <Dialog
      title={multiple ? "Turn off policies?" : "Turn off policy?"}
      close={() => {
        if (!busy) onClose();
      }}
    >
      <div className="bl-stack">
        <p>
          Confirming {request.requestedByName}&rsquo;s request will immediately
          turn off {multiple ? "these policies" : "this policy"}:
        </p>
        <ul className="bm-policy-confirm-list">
          {policiesToTurnOff.map((key) => (
            <li key={key}>
              <strong>{POLICY_META[key].label}</strong>
              <span className="bl-note">{POLICY_META[key].description}</span>
            </li>
          ))}
        </ul>
        <p className="bl-note">
          Requested on{" "}
          <time dateTime={request.requestedAt}>
            {formatHistoryDateTime(request.requestedAt)}
          </time>
          . This change is recorded in directory history.
        </p>
        <div className="bl-actions">
          <Button ref={cancelRef} disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            kind="danger"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void onConfirm()}
          >
            {busy ? "Confirming…" : "Confirm turn off"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function OpenPolicyRequestCard({
  request,
  policiesToTurnOff,
  isRequester,
  canConfirm,
  canCancel,
  busyAction,
  onRequestConfirm,
  onCancelRequest,
}: {
  request: PolicyRequest;
  policiesToTurnOff: readonly PolicyName[];
  isRequester: boolean;
  canConfirm: boolean;
  canCancel: boolean;
  busyAction: "toggle" | "request" | "confirm" | "cancel" | null;
  onRequestConfirm: () => void;
  onCancelRequest: () => Promise<void>;
}) {
  const names = formatPolicyNames(policiesToTurnOff);
  const formattedTime = formatHistoryDateTime(request.requestedAt);
  const isBusy = busyAction !== null;

  return (
    <section
      className="bl-callout bm-policy-request"
      data-tone="amber"
      aria-label="Open policy-off request"
    >
      <Clock3 aria-hidden="true" />
      <div className="bm-policy-request-body">
        <div className="bm-policy-request-copy">
          {isRequester ? (
            <>
              <strong>Waiting for another administrator to confirm</strong>
              <span>
                You asked to turn off {names}. Asked{" "}
                <time dateTime={request.requestedAt}>{formattedTime}</time>.
              </span>
            </>
          ) : (
            <>
              <strong>
                {request.requestedByName} asked to turn off {names}
              </strong>
              <span>
                Asked{" "}
                <time dateTime={request.requestedAt}>{formattedTime}</time>.
                {canConfirm || canCancel
                  ? " The policy stays on until another administrator confirms."
                  : " Waiting for another administrator to confirm."}
              </span>
            </>
          )}
        </div>

        {canConfirm || canCancel ? (
          <div className="bm-policy-request-actions">
            {canConfirm ? (
              <Button
                kind="primary"
                disabled={isBusy}
                onClick={onRequestConfirm}
              >
                Confirm
              </Button>
            ) : null}
            {canCancel ? (
              <Button
                disabled={isBusy}
                aria-busy={busyAction === "cancel" || undefined}
                onClick={() => void onCancelRequest()}
              >
                {busyAction === "cancel"
                  ? isRequester
                    ? "Withdrawing…"
                    : "Declining…"
                  : isRequester
                    ? "Withdraw"
                    : "Decline"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * Editable organization policy switches and two-administrator turn-off requests
 * (ADR 0002, 0003, 0013).
 *
 * Every button and control is driven strictly by `can` from the server:
 * - Turning a policy on calls `onSetPolicies` at once (requires `setPolicies`).
 * - Turning a policy off opens a confirmation dialog and calls `onRequestPolicyOff`
 *   (requires `requestPolicyOff`).
 * - Open requests show Confirm (`confirmPolicyOff`, with a confirm dialog) and
 *   Withdraw/Decline (`cancelPolicyOff`).
 * - Reloads the workspace after every command, whether it succeeds or is refused.
 */
export function AdminPoliciesPanel({
  policies,
  policyRequest = null,
  revision,
  me,
  can,
  onSetPolicies,
  onRequestPolicyOff,
  onConfirmPolicyOff,
  onCancelPolicyOff,
  onReloadWorkspace,
}: {
  policies: Policies;
  policyRequest?: PolicyRequest | null;
  revision: number;
  me?: string;
  can?: readonly WorkspaceAbility[];
  onSetPolicies: (revision: number, next: Policies) => Promise<void>;
  onRequestPolicyOff?: (turnOff: PolicyTurnOff) => Promise<void>;
  onConfirmPolicyOff?: (requestId: string) => Promise<void>;
  onCancelPolicyOff?: (requestId: string) => Promise<void>;
  onReloadWorkspace?: () => Promise<void>;
}) {
  const [busyAction, setBusyAction] = useState<
    "toggle" | "request" | "confirm" | "cancel" | null
  >(null);
  const [busyPolicy, setBusyPolicy] = useState<PolicyName | null>(null);
  const [pendingOffPolicy, setPendingOffPolicy] = useState<PolicyName | null>(
    null,
  );
  const [confirmingRequest, setConfirmingRequest] = useState<string | null>(
    null,
  );
  const [notice, setNotice] = useState<{
    text: string;
    hideWithOpenRequest?: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  const [inlineRefusal, setInlineRefusal] = useState<{
    policy: PolicyName;
    message: string;
  } | null>(null);

  const switchRefs = useRef<
    Partial<Record<PolicyName, HTMLButtonElement | null>>
  >({});
  const headingRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();

  const abilities = can ?? [];
  const canSetPolicies = abilities.includes("setPolicies");
  const canRequestPolicyOff =
    abilities.includes("requestPolicyOff") && Boolean(onRequestPolicyOff);
  const canConfirmPolicyOff =
    abilities.includes("confirmPolicyOff") && Boolean(onConfirmPolicyOff);
  const canCancelPolicyOff =
    abilities.includes("cancelPolicyOff") && Boolean(onCancelPolicyOff);

  const requestedPolicies = policyRequest
    ? policyNamesFromTurnOff(policyRequest.turnOff)
    : [];
  const isRequester = Boolean(
    policyRequest &&
    (me !== undefined
      ? policyRequest.requestedBy.toLowerCase() === me.toLowerCase()
      : !canConfirmPolicyOff && canCancelPolicyOff),
  );
  const isBusy = busyAction !== null;

  async function reloadWorkspaceSafely() {
    if (!onReloadWorkspace) return;
    try {
      await onReloadWorkspace();
    } catch {
      // Preserve the command notice or refusal message if reload fails.
    }
  }

  async function handleTurnOn(policy: PolicyName) {
    if (isBusy || !canSetPolicies) return;
    const nextPolicies = togglePolicyValue(policies, policy, true);
    setBusyAction("toggle");
    setBusyPolicy(policy);
    setError("");
    setNotice(null);
    setInlineRefusal(null);

    try {
      await onSetPolicies(revision, nextPolicies);
      setNotice({ text: formatPolicyToggleNotice(policy, true) });
    } catch (err) {
      setError(formatPolicyCommandError(err));
    } finally {
      await reloadWorkspaceSafely();
      setBusyAction(null);
      setBusyPolicy(null);
      focusLater(() => switchRefs.current[policy]);
    }
  }

  function handleSwitchClick(policy: PolicyName) {
    if (isBusy) return;
    const checked = policies[policy];
    if (!checked) {
      void handleTurnOn(policy);
      return;
    }
    if (policyRequest || !canRequestPolicyOff) {
      return;
    }
    setError("");
    setNotice(null);
    setInlineRefusal(null);
    setPendingOffPolicy(policy);
  }

  async function handleSubmitPolicyOffRequest(policy: PolicyName) {
    if (isBusy || !onRequestPolicyOff) return;
    setBusyAction("request");
    setBusyPolicy(policy);
    setError("");
    setNotice(null);
    setInlineRefusal(null);

    try {
      await onRequestPolicyOff(buildSinglePolicyTurnOff(policy));
      setPendingOffPolicy(null);
      setNotice({
        text: `Asked another administrator to turn off "${POLICY_META[policy].label}".`,
        hideWithOpenRequest: true,
      });
    } catch (err) {
      setPendingOffPolicy(null);
      const message = formatPolicyCommandError(err);
      setError(message);
      if (
        err instanceof BillingCommandError &&
        err.code === "SECOND_ADMIN_REQUIRED"
      ) {
        setInlineRefusal({ policy, message });
      }
    } finally {
      await reloadWorkspaceSafely();
      setBusyAction(null);
      setBusyPolicy(null);
      focusLater(() => headingRef.current);
    }
  }

  async function handleConfirmRequest() {
    if (
      isBusy ||
      !policyRequest ||
      confirmingRequest !== policyRequest.id ||
      !canConfirmPolicyOff ||
      !onConfirmPolicyOff
    )
      return;
    const names = formatPolicyNames(requestedPolicies);
    setBusyAction("confirm");
    setError("");
    setNotice(null);
    setInlineRefusal(null);

    try {
      await onConfirmPolicyOff(policyRequest.id);
      setConfirmingRequest(null);
      setNotice({ text: `Turned off ${names}.` });
    } catch (err) {
      setConfirmingRequest(null);
      setError(formatPolicyCommandError(err));
    } finally {
      await reloadWorkspaceSafely();
      setBusyAction(null);
      focusLater(() => headingRef.current);
    }
  }

  async function handleCancelRequest() {
    if (isBusy || !policyRequest || !onCancelPolicyOff) return;
    const names = formatPolicyNames(requestedPolicies);
    const withdrawing = isRequester;
    setBusyAction("cancel");
    setError("");
    setNotice(null);
    setInlineRefusal(null);

    try {
      await onCancelPolicyOff(policyRequest.id);
      setNotice({
        text: withdrawing
          ? `Withdrew the request to turn off ${names}.`
          : `Declined ${policyRequest.requestedByName}'s request to turn off ${names}.`,
      });
    } catch (err) {
      setError(formatPolicyCommandError(err));
    } finally {
      await reloadWorkspaceSafely();
      setBusyAction(null);
      focusLater(() => headingRef.current);
    }
  }

  const visibleNotice =
    notice && !(notice.hideWithOpenRequest && policyRequest) ? notice : null;

  return (
    <div className="bl-stack">
      <div role="status" aria-live="polite">
        {visibleNotice ? (
          <p className="bl-callout" data-tone="green">
            <Check aria-hidden="true" />
            {visibleNotice.text}
          </p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="bl-callout" data-tone="red">
          <AlertCircle aria-hidden="true" />
          {error}
        </p>
      ) : null}

      {policyRequest ? (
        <OpenPolicyRequestCard
          request={policyRequest}
          policiesToTurnOff={requestedPolicies}
          isRequester={isRequester}
          canConfirm={canConfirmPolicyOff}
          canCancel={canCancelPolicyOff}
          busyAction={busyAction}
          onRequestConfirm={() => {
            setError("");
            setNotice(null);
            setConfirmingRequest(policyRequest.id);
          }}
          onCancelRequest={handleCancelRequest}
        />
      ) : null}

      <div className="bm-list" role="region" aria-label="Organization policies">
        <div className="bl-between">
          <div ref={headingRef} tabIndex={-1} className="bl-row">
            <ShieldCheck aria-hidden="true" />
            <b>Policies</b>
          </div>
          <span className="bl-note">
            Every change is recorded in directory history
          </span>
        </div>

        {POLICY_LIST.map((item) => {
          const checked = policies[item.key];
          const labelId = `${baseId}-${item.key}-label`;
          const descId = `${baseId}-${item.key}-desc`;
          const hintId = `${baseId}-${item.key}-hint`;
          const isSavingThis = busyPolicy === item.key;
          const isRequestedOff = Boolean(policyRequest?.turnOff[item.key]);
          const rowInlineError =
            inlineRefusal?.policy === item.key ? inlineRefusal.message : null;
          const needsSecondAdminHint =
            !rowInlineError &&
            checked &&
            !policyRequest &&
            canSetPolicies &&
            !canRequestPolicyOff;
          const otherRequestWaitingHint =
            !rowInlineError &&
            checked &&
            Boolean(policyRequest) &&
            !isRequestedOff;

          const switchHintText = rowInlineError
            ? rowInlineError
            : needsSecondAdminHint
              ? "Turning a policy off needs another administrator to confirm. Add another administrator first."
              : otherRequestWaitingHint
                ? isRequester
                  ? `Your request to turn off ${formatPolicyNames(requestedPolicies)} is waiting for another administrator. Withdraw it first to change this policy.`
                  : "Another policy-off request is waiting. Confirm or cancel it first."
                : isRequestedOff
                  ? "Turn-off requested — stays on until another administrator confirms."
                  : null;

          const canToggleThis = checked
            ? !policyRequest && canRequestPolicyOff
            : canSetPolicies;

          return (
            <div key={item.key} className="bm-policy-row">
              <div className="bm-policy-copy">
                <span id={labelId} className="bm-policy-label">
                  {item.label}
                </span>
                <p id={descId} className="bl-note">
                  {item.description}
                </p>
                {switchHintText ? (
                  <p
                    id={hintId}
                    className={
                      rowInlineError || needsSecondAdminHint
                        ? "bm-policy-hint bm-policy-hint-warn"
                        : "bm-policy-hint"
                    }
                  >
                    {switchHintText}
                  </p>
                ) : null}
              </div>

              <div className="bm-policy-control">
                {isRequestedOff ? (
                  <span className="bl-badge" data-tone="amber">
                    Turn-off requested
                  </span>
                ) : null}
                <span className="bl-note" aria-hidden="true">
                  {isSavingThis ? "Saving…" : checked ? "On" : "Off"}
                </span>
                <button
                  ref={(el) => {
                    switchRefs.current[item.key] = el;
                  }}
                  type="button"
                  role="switch"
                  aria-checked={checked}
                  aria-labelledby={labelId}
                  aria-describedby={
                    switchHintText ? `${descId} ${hintId}` : descId
                  }
                  aria-busy={isSavingThis || undefined}
                  disabled={isBusy || !canToggleThis}
                  className="bm-switch"
                  onClick={() => handleSwitchClick(item.key)}
                >
                  <span className="bm-switch-thumb" aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {pendingOffPolicy ? (
        <RequestPolicyOffDialog
          policy={pendingOffPolicy}
          busy={busyAction === "request"}
          onConfirm={() => handleSubmitPolicyOffRequest(pendingOffPolicy)}
          onClose={() => setPendingOffPolicy(null)}
        />
      ) : null}

      {policyRequest &&
      confirmingRequest === policyRequest.id &&
      canConfirmPolicyOff ? (
        <ConfirmPolicyOffDialog
          request={policyRequest}
          policiesToTurnOff={requestedPolicies}
          busy={busyAction === "confirm"}
          onConfirm={handleConfirmRequest}
          onClose={() => setConfirmingRequest(null)}
        />
      ) : null}
    </div>
  );
}

/**
 * Read-only policies view shown to all organization members in Settings -> Organization.
 * Also displays any open policy-off request read-only (no action buttons).
 */
export function ReadOnlyPoliciesPanel({
  policies,
  policyRequest = null,
  onManagePolicies,
}: {
  policies: Policies;
  policyRequest?: PolicyRequest | null;
  onManagePolicies?: () => void;
}) {
  const requestedPolicies = policyRequest
    ? policyNamesFromTurnOff(policyRequest.turnOff)
    : [];

  return (
    <section className="bl-panel bl-stack" aria-label="Organization policies">
      <div className="bl-between">
        <div className="bl-row">
          <ShieldCheck aria-hidden="true" />
          <h2>Policies</h2>
        </div>
        {onManagePolicies ? (
          <button
            type="button"
            className="bl-btn"
            data-kind="quiet"
            onClick={onManagePolicies}
          >
            Manage policies
          </button>
        ) : (
          <span className="bl-note">Read-only</span>
        )}
      </div>

      {policyRequest ? (
        <div
          className="bl-callout"
          data-tone="amber"
          role="region"
          aria-label="Open policy-off request"
        >
          <Clock3 aria-hidden="true" />
          <div className="bm-policy-request-copy">
            <strong>
              {policyRequest.requestedByName} asked to turn off{" "}
              {formatPolicyNames(requestedPolicies)}
            </strong>
            <span>
              Asked{" "}
              <time dateTime={policyRequest.requestedAt}>
                {formatHistoryDateTime(policyRequest.requestedAt)}
              </time>
              . Waiting for another administrator to confirm. The policy stays
              on until then.
            </span>
          </div>
        </div>
      ) : null}

      <dl className="bl-properties bm-policy-readonly">
        {POLICY_LIST.map((item) => {
          const enabled = policies[item.key];
          const isRequestedOff = Boolean(policyRequest?.turnOff[item.key]);
          return (
            <div key={item.key}>
              <dt>
                <span className="bm-policy-label">{item.label}</span>
                <span className="bl-note">{item.description}</span>
              </dt>
              <dd className="bm-policy-readonly-badges">
                {isRequestedOff ? (
                  <span className="bl-badge" data-tone="amber">
                    Turn-off requested
                  </span>
                ) : null}
                <span
                  className="bl-badge"
                  data-tone={enabled ? "blue" : "slate"}
                >
                  {enabled ? "On" : "Off"}
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
