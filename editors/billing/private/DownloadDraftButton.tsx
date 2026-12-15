import { useDownloadDocument } from "@powerhousedao/reactor-browser";
import { Download, LoaderCircle, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";

const downloadIcon = <Download className="bp-icon" aria-hidden />;
const spinnerIcon = (
  <span className="bp-spin" aria-hidden>
    <LoaderCircle className="bp-icon" aria-hidden />
  </span>
);
const errorIcon = <TriangleAlert className="bp-icon" aria-hidden />;

export function DownloadErrorCallout({ message }: { message: string }) {
  return (
    <div className="bp-callout bp-bar-note" data-tone="red" role="alert">
      {errorIcon}
      <span>{message}</span>
    </div>
  );
}

export interface DownloadDraftButtonProps {
  id: string;
  /**
   * Optional error callback when the parent wants to position the red callout
   * (for example, spanning the full width of the draft toolbar). When omitted,
   * the button renders `DownloadErrorCallout` itself on failure.
   */
  onError?: (message: string | null) => void;
}

/**
 * Exports a single private draft as an importable `.phd` file using Connect's
 * documented `useDownloadDocument` hook, with progress indication and inline
 * error reporting so a failed backup is never lost silently.
 */
export function DownloadDraftButton({ id, onError }: DownloadDraftButtonProps) {
  const downloadDocument = useDownloadDocument(id);
  const inFlight = useRef(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDownload() {
    if (inFlight.current) return;
    inFlight.current = true;
    setDownloading(true);
    setError(null);
    onError?.(null);
    try {
      await downloadDocument();
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : "Could not download this draft as a .phd file.";
      setError(message);
      onError?.(message);
    } finally {
      inFlight.current = false;
      setDownloading(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="bp-button"
        disabled={downloading}
        aria-busy={downloading || undefined}
        onClick={() => void handleDownload()}
      >
        {downloading ? spinnerIcon : downloadIcon}
        {downloading ? "Downloading…" : "Download .phd"}
      </button>
      {!onError && error ? <DownloadErrorCallout message={error} /> : null}
    </>
  );
}
