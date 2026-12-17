import {
  ApprovalCard,
  type PendingApproval,
} from "@powerhousedao/reactor-browser/ai";
import type { Conversation } from "./session.js";
import type { BillingEntry } from "../types.js";

export function Switch({
  label,
  checked,
  toggle,
}: {
  label: string;
  checked: boolean;
  toggle: () => void;
}) {
  return (
    <div className="bl-between">
      <strong>{label}</strong>
      <button
        type="button"
        className="bm-switch"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        onClick={toggle}
      >
        <span className="bm-switch-thumb" aria-hidden="true" />
      </button>
    </div>
  );
}

function Details({ value }: { value: unknown }) {
  if (value === null) return <>None</>;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return <>{String(value)}</>;
  if (typeof value !== "object") return null;
  return (
    <dl className="ba-details">
      {Object.entries(value as Record<string, unknown>).map(
        ([field, child]) => (
          <div key={field}>
            <dt>
              {Array.isArray(value)
                ? Number(field) + 1
                : field.replace(/([A-Z])/g, " $1")}
            </dt>
            <dd>
              <Details value={child} />
            </dd>
          </div>
        ),
      )}
    </dl>
  );
}

// The stock card truncates long arguments. Show the complete fields separately.
export function Review({
  approval,
  chat,
  entries,
}: {
  approval: PendingApproval;
  chat: Conversation;
  entries: readonly BillingEntry[];
}) {
  const args = approval.args as Record<string, unknown>;
  const id = args.documentId ?? args.draftId ?? args.submissionId;
  const invoice = entries.find((entry) => entry.id === id);
  return (
    <section className="bl-panel bl-stack ba-review">
      {invoice && (
        <strong>
          {invoice.invoiceNo} · {invoice.amount} {invoice.currency}
        </strong>
      )}
      {approval.name === "submit" && (
        <p>Publish all invoice fields without files to this organization.</p>
      )}
      {approval.name === "deleteDocument" && (
        <p role="alert">
          Delete this private draft and its local files permanently.
        </p>
      )}
      <Details value={args} />
      <ApprovalCard
        approval={{ ...approval, args: null }}
        onApprove={(call) => chat.approve(call)}
        onApproveAll={() => chat.approveAll()}
        onReject={(call) => chat.reject(call)}
      />
      <p className="bl-note">Approve all applies to the rest of this turn.</p>
    </section>
  );
}
