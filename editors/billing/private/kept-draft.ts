/**
 * One device-only draft as the editor uses it: the document as it is now,
 * also when another tab changes it, and the ways to change it.
 */
import { utils } from "@powerhousedao/invoice/document-models/invoice";
import { OperationRejectedError } from "@powerhousedao/reactor-browser";
import type { DocumentDispatch } from "@powerhousedao/reactor-browser";
import { baseSaveToFileHandle, createZip } from "document-model";
import type { Action, PHDocument } from "document-model";
import { useEffect, useMemo, useState } from "react";
import { plainError } from "../lib/plain-error.js";
import { browserKeptDocuments } from "./kept-documents.js";

export interface KeptDraft {
  /** Undefined while it loads; null when it is no longer on this device. */
  document: PHDocument | null | undefined;
  /** Why the last change was not saved, in words for people; null when it was. */
  problem: string | null;
  dispatch: DocumentDispatch<Action>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

const asError = (error: unknown) =>
  error instanceof Error ? error : new Error(String(error));

export function useKeptDraft(id: string): KeptDraft {
  const [document, setDocument] = useState<PHDocument | null>();
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const kept = browserKeptDocuments();
    let reads = 0;
    let live = true;
    const read = () => {
      const turn = ++reads;
      kept.read([id]).then(
        ([found]) => {
          if (live && turn === reads) setDocument(found ?? null);
        },
        (error: unknown) => {
          if (live) setProblem(plainError(error, "open this draft"));
        },
      );
    };
    const stop = kept.subscribe((changed, now) => {
      if (changed !== id) return;
      if (!now) return read();
      reads += 1;
      setDocument(now);
    });
    read();
    return () => {
      live = false;
      stop();
    };
  }, [id]);

  const ways = useMemo(() => {
    const kept = browserKeptDocuments();
    const dispatch: DocumentDispatch<Action> = (
      actionOrActions,
      onErrors,
      onSuccess,
    ) => {
      if (actionOrActions === undefined) return;
      const actions = Array.isArray(actionOrActions)
        ? (actionOrActions as Action[])
        : [actionOrActions];
      kept.apply(id, actions).then(
        ({ document: now, refused }) => {
          setProblem(null);
          const rejected = refused.flatMap(
            ({ action, index, why }) =>
              OperationRejectedError.fromResult(id, action.type, {
                kind: "reducer-error",
                message: why,
                actionId: action.id,
                scope: action.scope,
                index,
              }) ?? [],
          );
          if (rejected.length > 0) onErrors?.(rejected);
          onSuccess?.(now, { rejected });
        },
        (error: unknown) => {
          setProblem(plainError(error, "save your last change"));
          onErrors?.([asError(error)]);
        },
      );
    };
    return {
      dispatch,
      undo: () => kept.undo(id),
      redo: () => kept.redo(id),
    };
  }, [id]);

  return { document, problem, ...ways };
}

/** Saves a draft as the `.phd` file that Connect can import again. */
export async function saveDraftFile(document: PHDocument): Promise<void> {
  const extension = utils.fileExtension.replace(/^\.+|\.+$/g, "");
  const name = [document.header.name || "Untitled", extension, "phd"]
    .filter(Boolean)
    .join(".");
  const { showSaveFilePicker } = window as {
    showSaveFilePicker?: (options: {
      suggestedName: string;
    }) => Promise<FileSystemFileHandle>;
  };
  if (showSaveFilePicker) {
    try {
      const handle = await showSaveFilePicker.call(window, {
        suggestedName: name,
      });
      await baseSaveToFileHandle(document, handle);
    } catch (error) {
      // The person closed the window that asks where to save it.
      if ((error as { name?: unknown }).name !== "AbortError") throw error;
    }
    return;
  }
  const bytes = new Uint8Array(await createZip(document));
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/zip" }),
  );
  const link = window.document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
