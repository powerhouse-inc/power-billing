import { useMemo } from "react";
import {
  ArrowRight,
  FileDiff,
  History,
  Minus,
  Paperclip,
  Plus,
  Undo2,
} from "lucide-react";
import type { SubmissionDetail } from "../../../billing/protocol.js";
import { buildCorrectionComparison } from "../lib/correctionComparison.js";
import { Button } from "./Primitives.js";

/**
 * Second-review comparison card for a correction (ADR 0007).
 * - Renders the full diff card only when the caller may read the previous version
 *   (`detail.changes` or `detail.previous` is present).
 * - When neither is readable but `detail.changeNote` is present, renders only a
 *   compact Change note callout without the diff heading (M1).
 * - Preserves ARIA table roles when stacked on narrow viewports (L6).
 */
export function CorrectionComparison({
  detail,
  onOpenPrevious,
}: {
  detail: SubmissionDetail;
  onOpenPrevious?: (submissionId: string) => void;
}) {
  const hasComparisonSource = Boolean(detail.changes || detail.previous);

  const comparison = useMemo(
    () =>
      detail.changes
        ? buildCorrectionComparison(detail.changes, detail.invoice.lineItems)
        : null,
    [detail.changes, detail.invoice.lineItems],
  );

  // M1: When the caller cannot read the previous version, do not render an empty diff card.
  if (!hasComparisonSource) {
    if (!detail.changeNote) return null;
    return (
      <div className="bl-callout" data-tone="blue">
        <div>
          <strong>Change note:</strong> {detail.changeNote}
        </div>
      </div>
    );
  }

  const previousId = detail.previous?.submissionId ?? null;

  return (
    <section
      className="bl-panel bl-stack bl-diff-card"
      aria-label="Correction comparison"
    >
      <div className="bl-between bl-diff-head">
        <div className="bl-row bl-wrap">
          <FileDiff aria-hidden="true" />
          <h3>Changes since previous version</h3>
        </div>
        {previousId && onOpenPrevious ? (
          <Button onClick={() => onOpenPrevious(previousId)}>
            <History aria-hidden="true" />
            Open previous version
          </Button>
        ) : null}
      </div>

      {detail.returned?.reason || detail.changeNote ? (
        <div className="bl-diff-context">
          {detail.returned?.reason ? (
            <div className="bl-diff-context-item" data-tone="amber">
              <div className="bl-diff-context-label">
                <Undo2 aria-hidden="true" />
                <span>Previous return reason</span>
              </div>
              <p>{detail.returned.reason}</p>
            </div>
          ) : null}
          {detail.changeNote ? (
            <div className="bl-diff-context-item" data-tone="blue">
              <div className="bl-diff-context-label">
                <span>Change note</span>
              </div>
              <p>{detail.changeNote}</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {comparison ? (
        <>
          <div className="bl-diff-total" aria-label="Total before and after">
            <div className="bl-diff-total-col">
              <span className="bl-note">Previous total</span>
              <span className="bl-money bl-diff-before">
                {comparison.total.beforeFormatted}
              </span>
            </div>
            <ArrowRight className="bl-diff-arrow" aria-hidden="true" />
            <div className="bl-diff-total-col">
              <span className="bl-note">New total</span>
              <span className="bl-money bl-diff-after">
                {comparison.total.afterFormatted}
              </span>
            </div>
            <div className="bl-diff-total-delta">
              {comparison.total.direction === "same" ? (
                <span className="bl-badge" data-tone="slate">
                  Unchanged
                </span>
              ) : comparison.total.direction === "currency-changed" ? (
                <span className="bl-badge" data-tone="amber">
                  Currency changed
                </span>
              ) : (
                <span
                  className="bl-badge"
                  data-tone={
                    comparison.total.direction === "down" ? "green" : "amber"
                  }
                >
                  {comparison.total.deltaFormatted}
                </span>
              )}
            </div>
          </div>

          {!comparison.hasAnyChange ? (
            <p className="bl-note">
              No content differences from the previous version.
            </p>
          ) : null}

          {comparison.fieldRows.length > 0 ? (
            <div className="bl-diff-section">
              <h4>Changed fields</h4>
              <table className="bl-diff-table" role="table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader">Field</th>
                    <th role="columnheader">Before</th>
                    <th role="columnheader">After</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {comparison.fieldRows.map((row) => (
                    <tr key={row.field} role="row">
                      <td role="cell" data-label="Field">
                        {row.label}
                      </td>
                      <td
                        role="cell"
                        data-label="Before"
                        className="bl-diff-val-before"
                      >
                        {row.before}
                      </td>
                      <td
                        role="cell"
                        data-label="After"
                        className="bl-diff-val-after"
                      >
                        {row.after}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {comparison.lineItemRows.length > 0 ? (
            <div className="bl-diff-section">
              <h4>Line items</h4>
              <ul className="bl-diff-list">
                {comparison.lineItemRows.map((row) => (
                  <li
                    key={`${row.kind}:${row.id}`}
                    className="bl-diff-item"
                    data-change={row.kind}
                  >
                    <div className="bl-between">
                      <div className="bl-row bl-wrap">
                        <span
                          className="bl-badge"
                          data-tone={
                            row.kind === "added"
                              ? "green"
                              : row.kind === "removed"
                                ? "red"
                                : "amber"
                          }
                        >
                          {row.kind === "added" ? (
                            <Plus aria-hidden="true" />
                          ) : row.kind === "removed" ? (
                            <Minus aria-hidden="true" />
                          ) : null}
                          {row.kind === "added"
                            ? "Added"
                            : row.kind === "removed"
                              ? "Removed"
                              : "Changed"}
                        </span>
                        <span className="bl-diff-item-title">
                          {row.description}
                        </span>
                        <span className="bl-note">{row.meta}</span>
                      </div>
                      {row.amountFormatted ? (
                        <span className="bl-money">{row.amountFormatted}</span>
                      ) : null}
                    </div>

                    {row.fieldRows.length > 0 ? (
                      <table
                        className="bl-diff-table bl-diff-table-nested"
                        role="table"
                      >
                        <thead role="rowgroup">
                          <tr role="row">
                            <th role="columnheader">Field</th>
                            <th role="columnheader">Before</th>
                            <th role="columnheader">After</th>
                          </tr>
                        </thead>
                        <tbody role="rowgroup">
                          {row.fieldRows.map((f) => (
                            <tr key={f.field} role="row">
                              <td role="cell" data-label="Field">
                                {f.label}
                              </td>
                              <td
                                role="cell"
                                data-label="Before"
                                className="bl-diff-val-before"
                              >
                                {f.before}
                              </td>
                              <td
                                role="cell"
                                data-label="After"
                                className="bl-diff-val-after"
                              >
                                {f.after}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {comparison.evidenceRows.length > 0 ? (
            <div className="bl-diff-section">
              <h4>Evidence</h4>
              <ul className="bl-diff-list">
                {comparison.evidenceRows.map((ev) => (
                  <li
                    key={`${ev.kind}:${ev.evidenceKind}:${ev.lineItemId ?? ""}:${ev.ref}`}
                    className="bl-diff-item"
                    data-change={ev.kind}
                  >
                    <div className="bl-row bl-wrap">
                      <span
                        className="bl-badge"
                        data-tone={ev.kind === "added" ? "green" : "red"}
                      >
                        {ev.kind === "added" ? (
                          <Plus aria-hidden="true" />
                        ) : (
                          <Minus aria-hidden="true" />
                        )}
                        {ev.kind === "added" ? "Added" : "Removed"}
                      </span>
                      <Paperclip aria-hidden="true" />
                      <span className="bl-diff-item-title">{ev.label}</span>
                      <span className="bl-note">{ev.kindLabel}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
