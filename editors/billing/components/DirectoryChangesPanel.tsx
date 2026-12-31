import { useCallback, useEffect, useState } from "react";
import { AlertCircle, History, Loader2, RefreshCw } from "lucide-react";
import type {
  DirectoryHistoryEntry,
  DirectoryHistoryPage,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import {
  classifyDirectoryHistoryError,
  formatDirectoryHistoryEntry,
} from "../lib/policiesAndHistory.js";
import type { DirectoryHistoryErrorInfo } from "../lib/policiesAndHistory.js";
import { Button } from "./Primitives.js";
import { plainError } from "../lib/plain-error.js";

const DEFAULT_PAGE_LIMIT = 50;

interface HistoryLoadState {
  requestKey: string | null;
  entries: DirectoryHistoryEntry[];
  nextBefore: string | null;
  error: DirectoryHistoryErrorInfo | null;
}

/**
 * Read-only directory history ("Changes") for administrators (`workspace.can` includes `directoryHistory`).
 * Fetches pages newest-first via `directoryHistory`, supports "Load older" paging,
 * shows "Whoever runs your workspace" for null actors, and distinguishes the "too long" refusal.
 */
export function DirectoryChangesPanel({
  revision,
  policyRequestId = null,
  onLoadPage,
}: {
  revision: number;
  policyRequestId?: string | null;
  onLoadPage: (opts?: {
    before?: string | null;
    limit?: number;
  }) => Promise<DirectoryHistoryPage>;
}) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestKey = `${revision}:${policyRequestId ?? ""}:${reloadNonce}`;
  const [state, setState] = useState<HistoryLoadState>({
    requestKey: null,
    entries: [],
    nextBefore: null,
    error: null,
  });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadMoreError, setLoadMoreError] =
    useState<DirectoryHistoryErrorInfo | null>(null);

  useEffect(() => {
    let cancelled = false;

    void onLoadPage({ limit: DEFAULT_PAGE_LIMIT })
      .then((page) => {
        if (cancelled) return;
        setState({
          requestKey,
          entries: page.entries,
          nextBefore: page.nextBefore,
          error: null,
        });
        setLoadMoreError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const info =
          err instanceof BillingCommandError
            ? classifyDirectoryHistoryError({
                code: err.code,
                message: err.message,
              })
            : classifyDirectoryHistoryError({
                code: "UNAVAILABLE",
                message: plainError(err, "load the change history"),
              });
        setState({
          requestKey,
          entries: [],
          nextBefore: null,
          error: info,
        });
        setLoadMoreError(null);
      });

    return () => {
      cancelled = true;
    };
  }, [onLoadPage, requestKey]);

  const loading = state.requestKey !== requestKey;
  const entries = loading ? [] : state.entries;
  const nextBefore = loading ? null : state.nextBefore;
  const error = loading ? null : state.error;

  const handleLoadOlder = useCallback(async () => {
    if (!nextBefore || loadingOlder) return;
    setLoadingOlder(true);
    setLoadMoreError(null);
    try {
      const page = await onLoadPage({
        before: nextBefore,
        limit: DEFAULT_PAGE_LIMIT,
      });
      setState((prev) => {
        if (prev.requestKey !== requestKey) return prev;
        const seen = new Set(prev.entries.map((item) => item.id));
        const appended = page.entries.filter((item) => !seen.has(item.id));
        return {
          ...prev,
          entries: [...prev.entries, ...appended],
          nextBefore: page.nextBefore,
        };
      });
    } catch (err) {
      const info =
        err instanceof BillingCommandError
          ? classifyDirectoryHistoryError({
              code: err.code,
              message: err.message,
            })
          : classifyDirectoryHistoryError({
              code: "UNAVAILABLE",
              message: plainError(err, "load the change history"),
            });
      setLoadMoreError(info);
    } finally {
      setLoadingOlder(false);
    }
  }, [nextBefore, loadingOlder, onLoadPage, requestKey]);

  const formattedEntries = entries.map(formatDirectoryHistoryEntry);

  return (
    <div className="bm-list" role="region" aria-label="Directory history">
      <div className="bl-between">
        <b className="bl-row">
          <History aria-hidden="true" />
          Changes
          {!loading && !error ? ` · ${formattedEntries.length}` : ""}
        </b>
        <Button
          kind="quiet"
          disabled={loading || loadingOlder}
          onClick={() => setReloadNonce((n) => n + 1)}
        >
          <span className={loading ? "bl-spin" : undefined} aria-hidden="true">
            <RefreshCw aria-hidden="true" />
          </span>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      </div>

      {loading ? (
        <div className="bm-changes-state" role="status" aria-live="polite">
          <span className="bl-spin" aria-hidden="true">
            <Loader2 aria-hidden="true" />
          </span>
          <span>Loading directory history…</span>
        </div>
      ) : error ? (
        <div className="bm-changes-error">
          <div
            className="bl-callout"
            role="alert"
            data-tone={error.isTooLong ? "amber" : "red"}
          >
            <AlertCircle aria-hidden="true" />
            <div className="bl-between bl-flex-1">
              <span>{error.message}</span>
              {error.canRetry ? (
                <Button onClick={() => setReloadNonce((n) => n + 1)}>
                  Try again
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : formattedEntries.length === 0 ? (
        <p>No directory or policy changes recorded yet.</p>
      ) : (
        <>
          <ol className="bm-changes-list">
            {formattedEntries.map((entry) => (
              <li key={entry.id} className="bm-change-entry">
                <div className="bl-between bm-change-head">
                  <div className="bl-row bl-wrap">
                    <strong>{entry.actorLabel}</strong>
                    {entry.actorAddressShort ? (
                      <span className="bl-mono bl-muted">
                        {entry.actorAddressShort}
                      </span>
                    ) : null}
                  </div>
                  <time className="bl-note bm-change-time" dateTime={entry.at}>
                    {entry.atFormatted}
                  </time>
                </div>
                <ul className="bm-change-items">
                  {entry.changes.map((change, idx) => (
                    <li key={`${entry.id}-${idx}`} className="bm-change-item">
                      {change.badge ? (
                        <span
                          className="bl-badge"
                          data-tone={change.badge.tone}
                        >
                          {change.badge.label}
                        </span>
                      ) : null}
                      <span>{change.text}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>

          {loadMoreError ? (
            <div className="bm-changes-error">
              <p role="alert" className="bl-callout" data-tone="red">
                <AlertCircle aria-hidden="true" />
                {loadMoreError.message}
              </p>
            </div>
          ) : null}

          {nextBefore ? (
            <div className="bm-changes-foot">
              <Button
                disabled={loadingOlder}
                aria-busy={loadingOlder || undefined}
                onClick={() => void handleLoadOlder()}
              >
                {loadingOlder ? (
                  <span className="bl-spin" aria-hidden="true">
                    <Loader2 aria-hidden="true" />
                  </span>
                ) : null}
                {loadingOlder ? "Loading older…" : "Load older"}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
