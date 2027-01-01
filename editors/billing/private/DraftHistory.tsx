/**
 * The history of changes of a private draft: the platform's revision history
 * view, shown in place of the invoice form (as Connect's own document view
 * does), fed from Billing's private storage port.
 *
 * The operations come from `readHistory` (DraftAccess), which reads the
 * storage of this device (ADR 0029) or, for the personal drive, the verified
 * local reactor, never `window.ph.reactorClient` or a server.
 * The view reloads each time the scope's revision or the document changes, so
 * it follows edits, undo and redo while it is open. While it is open, the
 * network guard refuses the view's signer lookups (`holdDraftHistory`).
 */
import { RevisionHistory } from "@powerhousedao/design-system/connect";
import type { Operation, PHDocument } from "document-model";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { holdDraftHistory } from "./guards.js";

export interface DraftHistoryProps {
  document: PHDocument;
  /** One scope's operations, oldest first, from the private storage port. */
  readHistory: (scope: string) => Promise<Operation[]>;
  onClose: () => void;
}

/** The whole history arrives in one read, so there is never a next page. */
const noNextPage = () => undefined;

function defaultScope(scopes: readonly string[]): string {
  return scopes.includes("global") ? "global" : (scopes[0] ?? "global");
}

interface Loaded {
  /** The scope and document version these operations were read for. */
  key: string;
  operations: Operation[];
  error?: Error;
}

/** One scope's operations, read again whenever `version` changes. */
export function useDraftOperations(
  readHistory: (scope: string) => Promise<Operation[]>,
  scope: string,
  version: string,
): { operations: Operation[]; isLoading: boolean; error?: Error } {
  const key = `${scope}\n${version}`;
  const [loaded, setLoaded] = useState<Loaded>({ key: "", operations: [] });
  useEffect(() => {
    let live = true;
    readHistory(scope).then(
      (operations) => {
        if (live) setLoaded({ key, operations });
      },
      (error: unknown) => {
        if (!live) return;
        setLoaded({
          key,
          operations: [],
          error:
            error instanceof Error
              ? error
              : new Error("Could not read the history of this draft."),
        });
      },
    );
    return () => {
      live = false;
    };
  }, [readHistory, scope, key]);
  // While a newer version loads, the last list of the same scope stays on
  // screen; another scope's list never shows.
  const sameScope = loaded.key.startsWith(`${scope}\n`);
  return {
    operations: sameScope ? loaded.operations : [],
    isLoading: loaded.key !== key,
    error: loaded.key === key ? loaded.error : undefined,
  };
}

export function DraftHistory({
  document,
  readHistory,
  onClose,
}: DraftHistoryProps) {
  const { id, name, revision, lastModifiedAtUtcIso } = document.header;
  const scopeList = Object.keys(revision).join("\n");
  const scopes = useMemo(
    () => (scopeList ? scopeList.split("\n") : ["global"]),
    [scopeList],
  );
  const [chosen, setChosen] = useState(() => defaultScope(scopes));
  const scope = scopes.includes(chosen) ? chosen : defaultScope(scopes);
  const { operations, isLoading, error } = useDraftOperations(
    readHistory,
    scope,
    `${revision[scope] ?? 0}\n${lastModifiedAtUtcIso}`,
  );
  // Before the view's first effect, so its signer lookups are refused.
  useLayoutEffect(() => holdDraftHistory(), []);
  return (
    <div className="bp-draft-history">
      <RevisionHistory
        documentTitle={name}
        documentId={id}
        operations={operations}
        isLoading={isLoading}
        hasNextPage={false}
        onLoadNextPage={noNextPage}
        error={error}
        scopes={scopes}
        scope={scope}
        onScopeChange={setChosen}
        onClose={onClose}
        documentState={document.state}
      />
    </div>
  );
}
