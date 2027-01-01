/**
 * A private draft in the real @powerhousedao/invoice editor.
 *
 * Billing adds only a bar (back, where the draft lives, undo, redo, the
 * history of changes, download, submit) and the guards: content edits reach
 * the draft, status and payment actions do not,
 * the editor's add-on requests (PDF extraction, Request Finance, Safe) are
 * blocked, and the editor's file buttons keep files in the draft's private
 * store (this browser or the personal Switchboard, ADR 0020), never on the
 * organization's host. Right before each write, the draft is checked against
 * the sync remotes and its parents as they are then: once it could sync
 * somewhere it must not (a device-only draft added to any drive, the personal
 * drive syncing with another host), nothing more is written and the editor
 * closes with the reason. The shell owns the submission confirmation.
 */
import { isInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type {
  InvoiceDocument,
  InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import { Invoice } from "@powerhousedao/invoice/editors";
import {
  Icon,
  ToolbarButton,
  ToolbarHistoryButton,
  ToolbarRedoButton,
  ToolbarUndoButton,
} from "@powerhousedao/design-system/connect";
import {
  EditorDocumentProvider,
  useDocumentById,
} from "@powerhousedao/reactor-browser";
import type { DocumentDispatch } from "@powerhousedao/reactor-browser";
import type { Action, PHDocument } from "document-model";
import {
  ArrowLeft,
  Cloud,
  LoaderCircle,
  Monitor,
  Send,
  TriangleAlert,
} from "lucide-react";
import { Suspense, useLayoutEffect, useMemo, useState } from "react";
import { openDraftAttachments } from "./attachments.js";
import type { AttachmentService } from "./attachments.js";
import { DeviceOnlyWarning } from "./DeviceOnlyWarning.js";
import { DraftFiles } from "./DraftFiles.js";
import { DraftHistory } from "./DraftHistory.js";
import {
  DownloadDraftButton,
  DownloadErrorCallout,
} from "./DownloadDraftButton.js";
import { resolveLocalReactor } from "./connect-port.js";
import { useDraftAccess } from "./draft-index.js";
import { EditorBoundary, useEditorGuards } from "./editor-guards.js";
import { createGuardedDraftQueue, holdDeviceDraft } from "./guards.js";
import { useKeptDraft } from "./kept-draft.js";
import { KeptDraftStore } from "./KeptDraftStore.js";
import { undoRedoOf } from "./kept-documents.js";
import type { DraftAccess } from "./draft-index.js";
import type { DraftLocation } from "./workspace.js";
import { plainError } from "../lib/plain-error.js";

export interface DraftEditorProps {
  id: string;
  /** When embedded inside DraftPageShell, omit the duplicate Back button, title, and primary submit button. */
  embedded?: boolean;
  onBack: () => void;
  onSubmit: (state: InvoiceState) => Promise<void>;
}

const InvoiceEditor = Invoice.Component;

/** On <body> while an invoice draft is open (see useDraftBodyClass). */
const DRAFT_OPEN_BODY_CLASS = "bp-draft-open";
const openDrafts = new WeakMap<HTMLElement, number>();

/**
 * The invoice package's select, country and date panels are portalled to
 * <body>, outside `.bp-draft`, and take no class from Billing. While an
 * invoice draft is open, <body> carries `bp-draft-open`, so private.css can
 * theme those panels like My profile's; the last draft to close removes it,
 * so Connect and other editors never see the rules.
 */
function useDraftBodyClass(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    const { body } = globalThis.document;
    openDrafts.set(body, (openDrafts.get(body) ?? 0) + 1);
    body.classList.toggle(DRAFT_OPEN_BODY_CLASS, true);
    return () => {
      const left = (openDrafts.get(body) ?? 1) - 1;
      openDrafts.set(body, left);
      if (left <= 0) body.classList.toggle(DRAFT_OPEN_BODY_CLASS, false);
    };
  }, [active]);
}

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
          body="It may have been deleted, it may belong to another account, or this device is no longer connected to where it is kept. Nothing was opened."
          onBack={onBack}
        />
      ) : (
        <EditorBoundary
          fallback={(error) => (
            <Notice
              title="The invoice editor could not open this draft"
              body={plainError(error, "open this draft")}
              onBack={onBack}
            />
          )}
        >
          <Suspense fallback={<Loading />}>
            <OpenDraft
              key={id}
              id={id}
              embedded={embedded}
              location={access.location}
              checkWrite={access.checkWrite}
              attachments={access.attachments ?? null}
              readHistory={access.readHistory}
              onBack={onBack}
              onSubmit={onSubmit}
            />
          </Suspense>
        </EditorBoundary>
      )}
    </section>
  );
}

type OpenDraftProps = DraftEditorProps & {
  embedded: boolean;
  location: DraftLocation;
  checkWrite: () => Promise<string | null>;
  attachments: AttachmentService | null;
  readHistory: Extract<DraftAccess, { kind: "open" }>["readHistory"];
};

/** The draft as its editor uses it, wherever it is kept. */
interface DraftSource {
  document: PHDocument | undefined;
  dispatch: DocumentDispatch<Action>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  /** Why the last change was not saved, or null. */
  problem: string | null;
}

function OpenDraft(props: OpenDraftProps) {
  return props.location === "device" ? (
    <DeviceDraft {...props} />
  ) : (
    <PersonalDraft {...props} />
  );
}

function DeviceDraft(props: OpenDraftProps) {
  const { document, ...ways } = useKeptDraft(props.id);
  if (document === undefined && ways.problem === null) return <Loading />;
  if (!document) {
    return (
      <Notice
        title="We couldn't open this draft"
        body={
          ways.problem ?? "It was deleted here or in another tab or window."
        }
        onBack={props.onBack}
      />
    );
  }
  return <GuardedDraft {...props} source={{ document, ...ways }} />;
}

async function personalHistory(
  kind: "undo" | "redo",
  id: string,
): Promise<void> {
  const local = resolveLocalReactor();
  if (local.kind !== "local") throw new Error(local.reason);
  const handle = await local.client.write[kind](id, "global");
  await handle.readable;
}

function PersonalDraft(props: OpenDraftProps) {
  const { id } = props;
  const [document, dispatch] = useDocumentById(id);
  return (
    <GuardedDraft
      {...props}
      source={{
        document,
        dispatch,
        undo: () => personalHistory("undo", id),
        redo: () => personalHistory("redo", id),
        problem: null,
      }}
    />
  );
}

function GuardedDraft({
  id,
  embedded,
  location,
  checkWrite,
  attachments,
  readHistory,
  onBack,
  onSubmit,
  source,
}: OpenDraftProps & { source: DraftSource }) {
  const { document, dispatch } = source;
  // The history of changes shows in place of the form, as in Connect.
  const [historyOpen, setHistoryOpen] = useState(false);
  useDraftBodyClass(isInvoiceDocument(document));
  // The editor's file buttons use this draft's private store while it is
  // open; a layout effect, so it is in place before the editor's handlers.
  useLayoutEffect(
    () =>
      attachments
        ? openDraftAttachments({ draftId: id, location, service: attachments })
        : undefined,
    [id, location, attachments],
  );
  // A device-only draft is never written to a server, whoever sends it.
  useLayoutEffect(
    () => (location === "device" ? holdDeviceDraft(id) : undefined),
    [id, location],
  );
  const guardedQueue = useMemo(
    () => createGuardedDraftQueue(dispatch, checkWrite),
    [dispatch, checkWrite],
  );
  const guarded = guardedQueue.dispatch;
  const runHistory = (
    kind: "undo" | "redo",
    onError: (message: string) => void,
  ) => {
    guardedQueue.run(source[kind], (error) =>
      onError(plainError(error, kind === "undo" ? "undo that" : "redo that")),
    );
  };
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
        document={document}
        embedded={embedded}
        title={title}
        location={location}
        state={state}
        onBack={onBack}
        onSubmit={onSubmit}
        onUndo={(onError) => runHistory("undo", onError)}
        onRedo={(onError) => runHistory("redo", onError)}
        onToggleHistory={() => setHistoryOpen((open) => !open)}
      />
      {source.problem ? (
        <div className="bp-callout bp-bar-note" data-tone="red" role="alert">
          <TriangleAlert className="bp-icon" aria-hidden />
          <span>{source.problem}</span>
        </div>
      ) : null}
      {/* Scrolls sideways on narrow screens below the toolbar, so the
          toolbar's sticky position still follows the page scroll (C14). */}
      <div className="bp-draft-body">
        {location === "device" ? (
          <div className="bp-draft-warning">
            <DeviceOnlyWarning scope="draft" />
          </div>
        ) : null}
        {historyOpen ? (
          <DraftHistory
            document={document}
            readHistory={readHistory}
            onClose={() => setHistoryOpen(false)}
          />
        ) : (
          <>
            {location === "device" ? (
              <KeptDraftStore key={id} document={document}>
                <InvoiceEditor document={document} dispatch={guarded} />
              </KeptDraftStore>
            ) : (
              <InvoiceEditor document={document} dispatch={guarded} />
            )}
            <DraftFiles
              draftId={id}
              state={state}
              location={location}
              attachments={attachments}
            />
          </>
        )}
      </div>
    </EditorDocumentProvider>
  );
}

function DraftBar({
  id,
  document,
  embedded,
  title,
  location,
  state,
  onBack,
  onSubmit,
  onUndo,
  onRedo,
  onToggleHistory,
}: {
  id: string;
  document: InvoiceDocument;
  embedded: boolean;
  title: string;
  location: DraftLocation;
  state: InvoiceState;
  onBack: () => void;
  onSubmit: (state: InvoiceState) => Promise<void>;
  onUndo: (onError: (message: string) => void) => void;
  onRedo: (onError: (message: string) => void) => void;
  onToggleHistory: () => void;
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
      setProblem(plainError(error, "submit this invoice"));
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
              <Cloud className="bp-icon" aria-hidden /> Kept on your personal
              drive
            </>
          )}
        </span>
      </div>
      <div className="bp-actions">
        <UndoRedo
          document={document}
          location={location}
          onUndo={() => {
            setProblem(null);
            onUndo(setProblem);
          }}
          onRedo={() => {
            setProblem(null);
            onRedo(setProblem);
          }}
        />
        {/* Our own click: the default opens Connect's view, not this one. */}
        <ToolbarHistoryButton document={document} onClick={onToggleHistory} />
        <DownloadDraftButton
          id={id}
          document={location === "device" ? document : undefined}
          onError={setDownloadError}
        />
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

/**
 * Undo and redo. Connect's own buttons ask Connect for the draft, which has
 * none of this device's, so those have the same buttons on their own history.
 */
function UndoRedo({
  document,
  location,
  onUndo,
  onRedo,
}: {
  document: InvoiceDocument;
  location: DraftLocation;
  onUndo: () => void;
  onRedo: () => void;
}) {
  if (location === "personal") {
    return (
      <>
        <ToolbarUndoButton document={document} onClick={onUndo} />
        <ToolbarRedoButton document={document} onClick={onRedo} />
      </>
    );
  }
  const { canUndo, canRedo } = undoRedoOf(document);
  return (
    <>
      <ToolbarButton aria-label="Undo" disabled={!canUndo} onClick={onUndo}>
        <Icon name="ArrowCouterclockwise" size={16} />
      </ToolbarButton>
      <ToolbarButton aria-label="Redo" disabled={!canRedo} onClick={onRedo}>
        <Icon name="ArrowCouterclockwise" className="-scale-x-100" size={16} />
      </ToolbarButton>
    </>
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
