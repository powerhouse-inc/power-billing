import { useRef, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import type { DraftBillingEntry } from "../types.js";
import { Button, Dialog } from "./Primitives.js";

/** What deleting removes, in plain words, by where the draft is kept. */
export function deleteDraftMessage(
  entry: Pick<DraftBillingEntry, "invoiceNo" | "location">,
): string {
  const name = `"${entry.invoiceNo}"`;
  switch (entry.location) {
    case "device":
      return `${name} and its files will be removed from this device. This cannot be undone.`;
    case "personal":
      return `${name} will be removed from your personal Switchboard. This cannot be undone. Files attached to it stay stored on that Switchboard; Billing cannot delete them there.`;
    default:
      return `${name} and its files will be removed from where it is kept. This cannot be undone.`;
  }
}

/**
 * Asks before deleting a private draft (ticket 41). Cancel, Escape and the
 * close button change nothing. A failure is shown here and the draft stays.
 */
export function DeleteDraftDialog({
  entry,
  onConfirm,
  onClose,
}: {
  entry: DraftBillingEntry;
  /** Deletes the draft; rejects with a message to show. */
  onConfirm: () => Promise<void>;
  /** Closes the dialog, after Cancel or after a delete that worked. */
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  const close = () => {
    if (!running.current) onClose();
  };

  const confirm = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      running.current = false;
      onClose();
    } catch (err) {
      running.current = false;
      setBusy(false);
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Billing could not delete this draft. Try again.",
      );
    }
  };

  return (
    <Dialog title="Delete this draft?" close={close}>
      <div className="bl-stack">
        <p>{deleteDraftMessage(entry)}</p>
        {entry.linkedSubmissionId ? (
          <p className="bl-note">
            The invoice you submitted from it stays with your organization. Only
            your private draft is deleted.
          </p>
        ) : null}
        <p className="bl-note">
          To keep a copy, open the draft and use Download .phd first.
        </p>
        {error ? (
          <p role="alert" className="bl-callout" data-tone="red">
            {error}
          </p>
        ) : null}
        <div className="bl-actions">
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            kind="danger"
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            onClick={() => void confirm()}
          >
            {busy ? (
              <span className="bl-spin" aria-hidden="true">
                <Loader2 aria-hidden="true" />
              </span>
            ) : (
              <Trash2 aria-hidden="true" />
            )}
            {busy ? "Deleting…" : "Delete draft"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
