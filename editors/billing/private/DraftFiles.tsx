/**
 * The files kept with a private draft (ADR 0020): what the invoice refers
 * to, where each is kept, and a download. The invoice editor's own buttons
 * attach, view, replace and remove them; this list adds what it lacks: the
 * whole set in one place, and which files are not on this device.
 */
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { Download, FileText, LoaderCircle, Paperclip } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { extractCandidateEvidence } from "../lib/draftLinks.js";
import { evidenceKindLabel, formatFileSize } from "../lib/evidence.js";
import type { AttachmentService } from "./attachments.js";
import {
  FILE_NOT_ON_DEVICE,
  FILE_NOT_ON_PERSONAL,
  readDraftFile,
} from "./draft-files.js";
import type { DraftLocation } from "./workspace.js";

type FileStatus =
  | { kind: "loading" }
  | { kind: "kept"; fileName: string; sizeBytes: number }
  | { kind: "missing" };

const LOOK_AGAIN_MS = [500, 2_000, 5_000, 30_000];
/** Until then a file that isn't there yet is on its way, not missing. */
const ROUNDS_IT_MAY_TAKE = 3;

export interface DraftFilesProps {
  draftId: string;
  state: InvoiceState;
  location: DraftLocation;
  /** The draft's private store, or null when files can't be kept here. */
  attachments: AttachmentService | null;
}

function saveFile(file: File): void {
  const url = URL.createObjectURL(file);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = file.name;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function DraftFiles({
  draftId,
  state,
  location,
  attachments,
}: DraftFilesProps) {
  const items = useMemo(() => extractCandidateEvidence(state), [state]);
  const refsKey = items.map((item) => item.ref).join("\n");
  const [statuses, setStatuses] = useState<Record<string, FileStatus>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const missingText =
    location === "device" ? FILE_NOT_ON_DEVICE : FILE_NOT_ON_PERSONAL;

  useEffect(() => {
    if (!attachments || refsKey === "") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refs = [...new Set(refsKey.split("\n"))];

    const statusOf = async (ref: string): Promise<FileStatus> => {
      try {
        const { fileName, sizeBytes } = await attachments.stat(
          ref as Parameters<AttachmentService["stat"]>[0],
          { documentId: draftId },
        );
        return { kind: "kept", fileName, sizeBytes };
      } catch {
        return { kind: "missing" };
      }
    };
    const look = async (round: number) => {
      const found = await Promise.all(refs.map(statusOf));
      if (cancelled) return;
      // A personal drive gives a file only once the change that names it has
      // arrived there, which is a moment after the file itself.
      const again =
        location === "personal" && found.some(({ kind }) => kind === "missing")
          ? (LOOK_AGAIN_MS[round] ?? LOOK_AGAIN_MS.at(-1))
          : undefined;
      const isComing = again !== undefined && round < ROUNDS_IT_MAY_TAKE;
      setStatuses(
        Object.fromEntries(
          found.map((status, n) => [
            refs[n],
            status.kind === "missing" && isComing
              ? { kind: "loading" as const }
              : status,
          ]),
        ),
      );
      if (again !== undefined)
        timer = setTimeout(() => void look(round + 1), again);
    };
    void look(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [attachments, draftId, location, refsKey]);

  async function download(ref: string) {
    if (!attachments) return;
    setProblem(null);
    const read = await readDraftFile(attachments, ref, draftId, location);
    if (read.kind === "found") saveFile(read.file);
    else setProblem(read.reason);
  }

  const where =
    location === "device" ? "on this device" : "on your personal drive";

  return (
    <section className="bp-draft-files" aria-labelledby={`files-${draftId}`}>
      <h3 id={`files-${draftId}`} className="bp-row">
        <Paperclip className="bp-icon" aria-hidden />
        Files in this draft
      </h3>
      {attachments ? (
        <p className="bp-muted">
          Files are kept {where} and stay private. When you submit, you choose
          which ones the organization gets.
        </p>
      ) : (
        <p className="bp-muted">
          This browser can&rsquo;t keep files with drafts. Add files when you
          submit.
        </p>
      )}
      {items.length === 0 ? (
        <p className="bp-muted">
          No files yet. Use the invoice&rsquo;s buttons to attach the base
          invoice, timesheet or receipts.
        </p>
      ) : (
        <ul className="bp-draft-list">
          {items.map((item) => {
            const status: FileStatus = attachments
              ? (statuses[item.ref] ?? { kind: "loading" })
              : { kind: "missing" };
            const name = status.kind === "kept" ? status.fileName : item.label;
            return (
              <li key={item.key} className="bp-draft-item">
                <span className="bp-row">
                  <FileText className="bp-icon" aria-hidden />
                  <span>
                    <span className="bp-draft-item-name">{name}</span>
                    <br />
                    <span className="bp-muted">
                      {evidenceKindLabel(item.kind)}
                      {status.kind === "kept"
                        ? ` · ${formatFileSize(status.sizeBytes)}`
                        : ""}
                    </span>
                    {status.kind === "missing" ? (
                      <>
                        <br />
                        <span className="bp-field-error">{missingText}</span>
                      </>
                    ) : null}
                  </span>
                </span>
                {status.kind === "loading" ? (
                  <span className="bp-row bp-muted" role="status">
                    <LoaderCircle className="bp-icon bp-spin" aria-hidden />
                    Checking…
                  </span>
                ) : status.kind === "kept" ? (
                  <button
                    type="button"
                    className="bp-button"
                    data-variant="quiet"
                    aria-label={`Download ${name}`}
                    onClick={() => void download(item.ref)}
                  >
                    <Download className="bp-icon" aria-hidden />
                    Download
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {problem ? (
        <p className="bp-field-error" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
