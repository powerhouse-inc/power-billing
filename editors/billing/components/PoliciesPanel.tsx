import { useId, useRef, useState } from "react";
import { AlertCircle, Check, ShieldCheck } from "lucide-react";
import type { Policies, PolicyName } from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import {
  POLICY_LIST,
  formatPolicyToggleNotice,
  togglePolicyValue,
} from "../lib/policiesAndHistory.js";

/**
 * Editable organization policy switches for administrators (`workspace.can` includes `setPolicies`).
 * Uses native `button[role="switch"]` with `aria-checked`, preserves focus on the toggled switch
 * after save, announces results in a `role="status"` live region, and reloads on `STALE_REVISION`.
 */
export function AdminPoliciesPanel({
  policies,
  revision,
  onSetPolicies,
  onReloadWorkspace,
}: {
  policies: Policies;
  revision: number;
  onSetPolicies: (revision: number, next: Policies) => Promise<void>;
  onReloadWorkspace?: () => Promise<void>;
}) {
  const [busyPolicy, setBusyPolicy] = useState<PolicyName | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const switchRefs = useRef<
    Partial<Record<PolicyName, HTMLButtonElement | null>>
  >({});
  const baseId = useId();

  async function handleToggle(policy: PolicyName) {
    if (busyPolicy !== null) return;
    const nextValue = !policies[policy];
    const nextPolicies = togglePolicyValue(policies, policy, nextValue);
    setBusyPolicy(policy);
    setError("");
    setNotice("");

    try {
      await onSetPolicies(revision, nextPolicies);
      setNotice(formatPolicyToggleNotice(policy, nextValue));
    } catch (err) {
      if (err instanceof BillingCommandError && err.code === "STALE_REVISION") {
        if (onReloadWorkspace) {
          await onReloadWorkspace();
        }
        setError(
          "Settings or access changed since you loaded them. The latest settings have been reloaded — review and try again.",
        );
      } else {
        setError(
          err instanceof Error ? err.message : "Unable to save policy changes.",
        );
      }
    } finally {
      setBusyPolicy(null);
      const restore = () => {
        switchRefs.current[policy]?.focus({ preventScroll: true });
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(restore);
      } else {
        restore();
      }
    }
  }

  return (
    <div className="bl-stack">
      <div role="status" aria-live="polite">
        {notice ? (
          <p className="bl-callout" data-tone="green">
            <Check aria-hidden="true" />
            {notice}
          </p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="bl-callout" data-tone="red">
          <AlertCircle aria-hidden="true" />
          {error}
        </p>
      ) : null}

      <div className="bm-list" role="region" aria-label="Organization policies">
        <div className="bl-between">
          <b className="bl-row">
            <ShieldCheck aria-hidden="true" />
            Policies
          </b>
          <span className="bl-note">
            Every change is recorded in directory history
          </span>
        </div>

        {POLICY_LIST.map((item) => {
          const checked = policies[item.key];
          const labelId = `${baseId}-${item.key}-label`;
          const descId = `${baseId}-${item.key}-desc`;
          const isSavingThis = busyPolicy === item.key;

          return (
            <div key={item.key} className="bm-policy-row">
              <div className="bm-policy-copy">
                <span id={labelId} className="bm-policy-label">
                  {item.label}
                </span>
                <p id={descId} className="bl-note">
                  {item.description}
                </p>
              </div>

              <div className="bm-policy-control">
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
                  aria-describedby={descId}
                  aria-busy={isSavingThis || undefined}
                  disabled={busyPolicy !== null}
                  className="bm-switch"
                  onClick={() => void handleToggle(item.key)}
                >
                  <span className="bm-switch-thumb" aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Read-only policies view shown to all organization members in Settings → Organization.
 */
export function ReadOnlyPoliciesPanel({
  policies,
  onManagePolicies,
}: {
  policies: Policies;
  onManagePolicies?: () => void;
}) {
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

      <dl className="bl-properties bm-policy-readonly">
        {POLICY_LIST.map((item) => {
          const enabled = policies[item.key];
          return (
            <div key={item.key}>
              <dt>
                <div>{item.label}</div>
                <span className="bl-note">{item.description}</span>
              </dt>
              <dd>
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
