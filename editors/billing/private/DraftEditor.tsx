/**
 * A private draft in the real @powerhousedao/invoice editor.
 *
 * Billing adds only a bar (back, where the draft lives, submit) and the
 * guards: content edits reach the draft, status and payment actions do not,
 * the editor's add-on requests (PDF extraction, Request Finance, Safe) are
 * blocked, and attachments are refused rather than uploaded to the
 * organization. Right before each write, the draft's drive is checked
 * against the sync remotes as they are then: once it syncs somewhere it must
 * not (a device-only drive with any remote, the personal drive with another
 * host), nothing more is written and the editor closes with the reason. The
 * shell owns the submission confirmation.
 */
import { isInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { Invoice } from "@powerhousedao/invoice/editors";
import {
  ToolbarRedoButton,
  ToolbarUndoButton,
} from "@powerhousedao/design-system/connect";
import {
  EditorDocumentProvider,
  useDocumentById,
} from "@powerhousedao/reactor-browser";
import {
  ArrowLeft,
  Cloud,
  LoaderCircle,
  Monitor,
  Send,
  TriangleAlert,
} from "lucide-react";
import { Suspense, useMemo, useState } from "react";
import { DeviceOnlyWarning } from "./DeviceOnlyWarning.js";
import {
  DownloadDraftButton,
  DownloadErrorCallout,
} from "./DownloadDraftButton.js";
import { useDraftAccess } from "./draft-index.js";
import { EditorBoundary, useEditorGuards } from "./editor-guards.js";
import { guardDraftDispatch } from "./guards.js";
import type { DraftLocation } from "./workspace.js";

export interface DraftEditorProps {
  id: string;
  /** When embedded inside DraftPageShell, omit the duplicate Back button, title, and primary submit button. */
  embedded?: boolean;
  onBack: () => void;
  onSubmit: (state: InvoiceState) => Promise<void>;
}

const InvoiceEditor = Invoice.Component;

export function DraftEditor({
  id,
  embedded = false,
  onBack,
  onSubmit,
}: DraftEditorProps) {
  const access = useDraftAccess(id);
  useEditorGuards();
  return (
    <section className="bp-draft" aria-label="Private invoice draft">
      {access.kind === "closed" ? (
        <Notice
          title="Billing stopped editing this draft"
          body={access.reason}
          onBack={onBack}
        />
      ) : access.kind === "missing" ? (
        <Notice
          title="This draft is not in your private workspace"
          body="It may belong to another account, or this device stopped syncing it. Nothing was opened."
          onBack={onBack}
        />
      ) : (
        <EditorBoundary
          fallback={(error) => (
            <Notice
              title="The invoice editor could not open this draft"
              body={error.message}
              onBack={onBack}
            />
          )}
        >
          <Suspense fallback={<Loading />}>
            <GuardedDraft
              id={id}
              embedded={embedded}
              location={access.location}
              checkWrite={access.checkWrite}
              onBack={onBack}
              onSubmit={onSubmit}
            />
          </Suspense>
        </EditorBoundary>
      )}
    </section>
  );
}

function GuardedDraft({
  id,
  embedded,
  location,
  checkWrite,
  onBack,
  onSubmit,
}: DraftEditorProps & {
  embedded: boolean;
  location: DraftLocation;
  checkWrite: () => string | null;
}) {
  const [document, dispatch] = useDocumentById(id);
  const guarded = useMemo(
    () => guardDraftDispatch(dispatch, checkWrite),
    [dispatch, checkWrite],
  );
  if (!isInvoiceDocument(document)) {
    return (
      <Notice
        title="This document is not an invoice"
        body="Nothing was opened."
        onBack={onBack}
      />
    );
  }
  const state = document.state.global;
  const title = state.invoiceNo || document.header.name || "Untitled invoice";
  return (
    <EditorDocumentProvider document={document} dispatch={guarded}>
      <DraftBar
        id={id}
        embedded={embedded}
        title={title}
        location={location}
        state={state}
        onBack={onBack}
        onSubmit={onSubmit}
      />
      {/* Scrolls sideways on narrow screens below the toolbar, so the
          toolbar's sticky position still follows the page scroll (C14). */}
      <div className="bp-draft-body">
        {location === "device" ? (
          <div className="bp-draft-warning">
            <DeviceOnlyWarning scope="draft" />
          </div>
        ) : null}
        <InvoiceEditor document={document} dispatch={guarded} />
      </div>
    </EditorDocumentProvider>
  );
}

function DraftBar({
  id,
  embedded,
  title,
  location,
  state,
  onBack,
  onSubmit,
}: {
  id: string;
  embedded: boolean;
  title: string;
  location: DraftLocation;
  state: InvoiceState;
  onBack: () => void;
  onSubmit: (state: InvoiceState) => Promise<void>;
}) {
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const isDraft = state.status === "DRAFT";

  async function submit() {
    setSubmitting(true);
    setProblem(null);
    try {
      await onSubmit(state);
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : "The submission did not go through.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="bp-draft-bar">
      {!embedded ? (
        <button
          type="button"
          className="bp-button"
          data-variant="quiet"
          onClick={onBack}
        >
          <ArrowLeft className="bp-icon" aria-hidden />
          Back
        </button>
      ) : null}
      <div className="bp-title">
        {!embedded ? <h2>{title}</h2> : null}
        <span className="bp-row bp-muted">
          {!embedded ? <span className="bp-badge">Private draft</span> : null}
          {location === "device" ? (
            <>
              <Monitor className="bp-icon" aria-hidden /> Saved on this device
              only
            </>
          ) : (
            <>
              <Cloud className="bp-icon" aria-hidden /> Synced to your personal
              Switchboard
            </>
          )}
        </span>
      </div>
      <div className="bp-actions">
        <ToolbarUndoButton />
        <ToolbarRedoButton />
        <DownloadDraftButton id={id} onError={setDownloadError} />
        {!embedded ? (
          <button
            type="button"
            className="bp-button"
            data-variant="primary"
            disabled={!isDraft || submitting}
            aria-describedby={!isDraft ? "bp-submit-hint" : undefined}
            onClick={() => void submit()}
          >
            {submitting ? (
              <LoaderCircle className="bp-icon bp-spin" aria-hidden />
            ) : (
              <Send className="bp-icon" aria-hidden />
            )}
            Submit for payment
          </button>
        ) : null}
      </div>
      {downloadError ? <DownloadErrorCallout message={downloadError} /> : null}
      {!isDraft ? (
        <p id="bp-submit-hint" className="bp-muted bp-bar-note">
          Only a draft can be submitted. This copy is{" "}
          {state.status.toLowerCase()}.
        </p>
      ) : null}
      {problem ? (
        <p className="bp-field-error bp-bar-note" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function Loading() {
  return (
    <p className="bp-notice bp-row bp-muted" role="status">
      <LoaderCircle className="bp-icon bp-spin" aria-hidden />
      Opening the draft…
    </p>
  );
}

function Notice({
  title,
  body,
  onBack,
}: {
  title: string;
  body: string;
  onBack: () => void;
}) {
  return (
    <div className="bp-notice" role="alert">
      <h2 className="bp-row">
        <TriangleAlert className="bp-icon" aria-hidden />
        {title}
      </h2>
      <p>{body}</p>
      <button type="button" className="bp-button" onClick={onBack}>
        <ArrowLeft className="bp-icon" aria-hidden />
        Back
      </button>
    </div>
  );
}
