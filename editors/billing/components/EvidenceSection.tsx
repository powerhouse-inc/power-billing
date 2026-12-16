import { useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  AlertCircle,
  Clock,
  Download,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  Receipt,
  X,
} from "lucide-react";
import {
  useAttachmentPreview,
  useAttachments,
} from "@powerhousedao/reactor-browser";
import type {
  EvidenceKind,
  SubmissionDetail,
} from "../../../billing/protocol.js";
import type { AttachmentRefString } from "../lib/evidence.js";
import {
  downloadFileName,
  evidenceKindLabel,
  formatFileSize,
  getEvidenceDownloadEligibility,
  getPreviewMode,
  mapAttachmentReadError,
} from "../lib/evidence.js";
import { Button } from "./Primitives.js";
import { ZoomableImage } from "./ZoomableImage.js";

function EvidenceIcon({ kind }: { kind: EvidenceKind }) {
  switch (kind) {
    case "baseInvoice":
      return <FileText aria-hidden="true" />;
    case "timeTrackingReport":
      return <Clock aria-hidden="true" />;
    case "receipt":
      return <Receipt aria-hidden="true" />;
  }
}

function EvidencePreviewPane({
  documentId,
  refString,
  label,
  downloading,
  onDownload,
  onClose,
}: {
  documentId: string;
  refString: AttachmentRefString;
  label: string;
  downloading: boolean;
  onDownload: () => void;
  onClose: () => void;
}) {
  const { url, header, loading, error, progress, attempt, maxAttempts } =
    useAttachmentPreview({
      documentId,
      ref: refString,
      retries: 2,
      retryDelayMs: 2000,
    });

  const previewMode = getPreviewMode(header?.mimeType);
  const sizeLabel = formatFileSize(header?.sizeBytes);

  // Escape closes the preview, not the invoice around it.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };

  return (
    <div
      className="bl-evidence-preview"
      role="region"
      aria-label={`Preview of ${label}`}
      onKeyDown={handleKeyDown}
    >
      <div className="bl-evidence-preview-head">
        <div className="bl-row">
          <span className="bl-evidence-preview-title">{label}</span>
          {sizeLabel ? <span className="bl-note">{sizeLabel}</span> : null}
        </div>
        <div className="bl-row">
          <Button
            kind="quiet"
            disabled={downloading}
            onClick={onDownload}
            aria-label={`Download ${label}`}
          >
            <Download aria-hidden="true" />
            Download
          </Button>
          <Button
            kind="quiet"
            aria-label={`Close preview of ${label}`}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="bl-evidence-preview-status" role="status">
          <span className="bl-spin" aria-hidden="true">
            <Loader2 aria-hidden="true" />
          </span>
          <div className="bl-evidence-preview-status-copy">
            <span>
              {attempt > 1
                ? `Checking file availability (attempt ${attempt} of ${maxAttempts})…`
                : `Loading ${label}…`}
            </span>
            {!progress.indeterminate && progress.percent > 0 ? (
              <progress
                className="bl-progress"
                max={100}
                value={progress.percent}
              />
            ) : null}
          </div>
        </div>
      ) : error || !url ? (
        <div className="bl-callout" role="alert" data-tone="amber">
          <AlertCircle aria-hidden="true" />
          <span>{mapAttachmentReadError(error)}</span>
        </div>
      ) : previewMode === "image" ? (
        <ZoomableImage url={url} label={label} />
      ) : previewMode === "pdf" ? (
        <div className="bl-evidence-preview-body">
          <iframe
            src={url}
            title={label}
            className="bl-evidence-preview-frame"
          />
        </div>
      ) : (
        <div className="bl-evidence-preview-fallback">
          <p className="bl-note">
            Inline preview is not available for this file type. Download the
            file to open it on your device.
          </p>
          <Button disabled={downloading} onClick={onDownload}>
            <Download aria-hidden="true" />
            Download {label}
          </Button>
        </div>
      )}
    </div>
  );
}

export function EvidenceSection({ detail }: { detail: SubmissionDetail }) {
  const attachments = useAttachments();
  const [openPreviewKey, setOpenPreviewKey] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadErrors, setDownloadErrors] = useState<Record<string, string>>(
    {},
  );
  const previewButtons = useRef(new Map<string, HTMLButtonElement>());

  /** Closes the open preview and returns focus to the button that opened it. */
  function closePreview(itemKey: string) {
    setOpenPreviewKey(null);
    previewButtons.current.get(itemKey)?.focus();
  }

  const lineDescriptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const [idx, item] of detail.invoice.lineItems.entries()) {
      const desc = item.description.trim();
      map.set(item.id, desc ? `Line ${idx + 1}: ${desc}` : `Line ${idx + 1}`);
    }
    return map;
  }, [detail.invoice.lineItems]);

  if (detail.evidence.length === 0) return null;

  const missingDocumentId = !detail.documentId?.trim();

  async function handleDownload(
    itemKey: string,
    documentId: string,
    refString: AttachmentRefString,
    fileName: string,
  ) {
    if (!attachments || downloadingKey === itemKey) return;
    setDownloadingKey(itemKey);
    setDownloadErrors((prev) => {
      if (!(itemKey in prev)) return prev;
      const next = { ...prev };
      delete next[itemKey];
      return next;
    });
    try {
      await attachments.saveAttachment(
        { documentId, ref: refString },
        // Only a name with an extension; otherwise the client uses the stored one.
        { fileName: downloadFileName(fileName) },
      );
    } catch (err) {
      setDownloadErrors((prev) => ({
        ...prev,
        [itemKey]: mapAttachmentReadError(err),
      }));
    } finally {
      setDownloadingKey((curr) => (curr === itemKey ? null : curr));
    }
  }

  return (
    <section className="bl-panel bl-stack" aria-label="Shared files">
      <div className="bl-between">
        <h3>Shared files</h3>
        <span className="bl-note">
          {detail.evidence.length}{" "}
          {detail.evidence.length === 1 ? "file" : "files"}
        </span>
      </div>

      {missingDocumentId ? (
        <p className="bl-note">
          File download and preview are not available until this submission is
          linked to its organization invoice document.
        </p>
      ) : null}

      <ul className="bl-evidence-list">
        {detail.evidence.map((ev, idx) => {
          const itemKey = `${ev.kind}:${ev.lineItemId ?? ""}:${ev.ref}:${idx}`;
          const eligibility = getEvidenceDownloadEligibility({
            documentId: detail.documentId,
            ref: ev.ref,
            hasAttachmentClient: Boolean(attachments),
          });
          const isPreviewOpen = openPreviewKey === itemKey;
          const isDownloading = downloadingKey === itemKey;
          const itemError = downloadErrors[itemKey];
          const lineCaption = ev.lineItemId
            ? lineDescriptions.get(ev.lineItemId)
            : undefined;

          return (
            <li className="bl-evidence-item" key={itemKey}>
              <div className="bl-evidence-row">
                <div className="bl-evidence-meta">
                  <EvidenceIcon kind={ev.kind} />
                  <div className="bl-evidence-text">
                    <span className="bl-evidence-name">{ev.label}</span>
                    <span className="bl-note">
                      {evidenceKindLabel(ev.kind)}
                      {lineCaption ? ` · ${lineCaption}` : ""}
                    </span>
                  </div>
                </div>

                <div className="bl-evidence-actions">
                  <Button
                    kind="quiet"
                    ref={(node) => {
                      if (node) previewButtons.current.set(itemKey, node);
                      else previewButtons.current.delete(itemKey);
                    }}
                    disabled={!eligibility.eligible}
                    aria-expanded={isPreviewOpen}
                    onClick={() =>
                      setOpenPreviewKey((curr) =>
                        curr === itemKey ? null : itemKey,
                      )
                    }
                  >
                    {isPreviewOpen ? (
                      <EyeOff aria-hidden="true" />
                    ) : (
                      <Eye aria-hidden="true" />
                    )}
                    {isPreviewOpen ? "Hide preview" : "Preview"}
                  </Button>
                  <Button
                    disabled={!eligibility.eligible || isDownloading}
                    aria-busy={isDownloading || undefined}
                    onClick={() => {
                      if (!eligibility.eligible) return;
                      void handleDownload(
                        itemKey,
                        eligibility.documentId,
                        eligibility.ref,
                        ev.label,
                      );
                    }}
                  >
                    {isDownloading ? (
                      <span className="bl-spin" aria-hidden="true">
                        <Loader2 aria-hidden="true" />
                      </span>
                    ) : (
                      <Download aria-hidden="true" />
                    )}
                    {isDownloading ? "Downloading…" : "Download"}
                  </Button>
                </div>
              </div>

              {!eligibility.eligible && !missingDocumentId ? (
                <p className="bl-note">{eligibility.message}</p>
              ) : null}

              {itemError ? (
                <div className="bl-callout" role="alert" data-tone="amber">
                  <AlertCircle aria-hidden="true" />
                  <span>{itemError}</span>
                </div>
              ) : null}

              {isPreviewOpen && eligibility.eligible ? (
                <EvidencePreviewPane
                  documentId={eligibility.documentId}
                  refString={eligibility.ref}
                  label={ev.label}
                  downloading={isDownloading}
                  onDownload={() =>
                    void handleDownload(
                      itemKey,
                      eligibility.documentId,
                      eligibility.ref,
                      ev.label,
                    )
                  }
                  onClose={() => closePreview(itemKey)}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
