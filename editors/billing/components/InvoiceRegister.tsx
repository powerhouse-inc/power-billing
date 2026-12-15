import { useState } from "react";
import {
  ArrowUpDown,
  ChevronRight,
  CircleCheck,
  FileText,
  Inbox,
  LockKeyhole,
  Plus,
} from "lucide-react";
import type { BillingEntry, BillingPage } from "../types.js";
import {
  formatDisplayDate,
  formatMoney,
  stages,
} from "../vocabulary.js";
import type { Stage } from "../vocabulary.js";
import { Button, Status } from "./Primitives.js";
import { SummaryCards } from "./SummaryCards.js";

type SortKey = "Newest" | "Oldest" | "Highest amount" | "Lowest amount";

const SORT_OPTIONS: readonly SortKey[] = [
  "Newest",
  "Oldest",
  "Highest amount",
  "Lowest amount",
];

function pageSubtitle(page: BillingPage): string {
  switch (page) {
    case "My invoices":
      return "All invoices";
    case "Review":
      return "Awaiting review";
    case "Payments":
      return "Payment queue";
    case "Drafts":
      return "Private drafts & returns";
    case "Receipts":
      return "Confirmed payments";
    case "Outstanding":
      return "Awaiting payment";
    case "Settings":
      return "Settings";
  }
}

export function InvoiceRegister({
  page,
  headerNote,
  summaryEntries,
  pageEntries,
  isFinancePage,
  showSummary,
  notice,
  canCreateDraft,
  loading,
  onOpen,
  onCreateDraft,
}: {
  page: BillingPage;
  headerNote: string;
  summaryEntries: readonly BillingEntry[];
  pageEntries: readonly BillingEntry[];
  isFinancePage: boolean;
  showSummary: boolean;
  notice: string;
  canCreateDraft: boolean;
  loading?: boolean;
  onOpen: (entry: BillingEntry) => void;
  onCreateDraft: () => void;
}) {
  const [statusFilter, setStatusFilter] = useState<"All" | Stage>("All");
  const [sort, setSort] = useState<SortKey>("Newest");

  const statusOptions = Array.from(
    new Set(pageEntries.map((entry) => entry.status)),
  );
  const effectiveFilter =
    statusFilter === "All" || statusOptions.includes(statusFilter)
      ? statusFilter
      : "All";

  const filtered =
    effectiveFilter === "All"
      ? pageEntries
      : pageEntries.filter((entry) => entry.status === effectiveFilter);

  const visible = filtered.toSorted((a, b) => {
    if (sort === "Highest amount") return b.amount - a.amount;
    if (sort === "Lowest amount") return a.amount - b.amount;
    const da = Date.parse(a.dateIso) || 0;
    const db = Date.parse(b.dateIso) || 0;
    return sort === "Newest" ? db - da : da - db;
  });

  return (
    <>
      <div className="bl-between bl-title">
        <h1 tabIndex={-1}>{page}</h1>
        <span className="bl-note">{headerNote}</span>
      </div>

      {showSummary ? (
        <SummaryCards
          entries={summaryEntries}
          mode={isFinancePage ? "finance" : "contributor"}
        />
      ) : null}

      <div className="bl-toolbar">
        <h3>
          {pageSubtitle(page)}{" "}
          <span className="bl-note">{visible.length}</span>
        </h3>
        <div className="bl-row">
          {statusOptions.length > 1 ? (
            <select
              className="ba-status"
              aria-label="Filter by status"
              value={effectiveFilter}
              onChange={(e) => {
                const val = e.target.value;
                setStatusFilter(
                  val === "All" ? "All" : (val as Stage),
                );
              }}
            >
              <option value="All">All statuses</option>
              {statusOptions.map((s) => (
                <option key={s} value={s}>
                  {stages[s][0]}
                </option>
              ))}
            </select>
          ) : null}
          <div className="bl-sort">
            <ArrowUpDown aria-hidden="true" />
            <select
              aria-label="Sort invoices"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div role="status" aria-live="polite">
        {notice ? (
          <div className="bl-callout" data-tone="green">
            <CircleCheck aria-hidden="true" />
            {notice}
          </div>
        ) : null}
      </div>

      {visible.length > 0 ? (
        <table className="bl-table">
          <thead>
            <tr>
              <th>Invoice</th>
              <th>{isFinancePage ? "Contributor" : "Organization"}</th>
              <th>Date</th>
              <th>Status</th>
              <th>Amount</th>
              <th aria-label="Open" />
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr key={item.key}>
                <td>
                  <button
                    type="button"
                    className="bl-row"
                    onClick={() => onOpen(item)}
                    aria-label={`Open ${item.invoiceNo}`}
                  >
                    <FileText aria-hidden="true" />
                    <span>{item.invoiceNo}</span>
                    {item.isPrivate ? (
                      <LockKeyhole
                        aria-label="Private draft"
                      />
                    ) : null}
                  </button>
                </td>
                <td>
                  <span>
                    {isFinancePage
                      ? item.contributorName
                      : item.organizationName}
                  </span>
                  <span className="bl-cell-sub">
                    {item.isPrivate
                      ? item.locationLabel
                      : item.description}
                  </span>
                </td>
                <td>{formatDisplayDate(item.dateIso)}</td>
                <td>
                  <Status value={item.status} />
                </td>
                <td className="bl-money">
                  {formatMoney(item.amount, item.currency)}
                </td>
                <td>
                  <ChevronRight aria-hidden="true" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="bl-empty">
          <Inbox aria-hidden="true" />
          <h3>
            {loading
              ? "Loading invoices…"
              : effectiveFilter !== "All"
                ? "No matching invoices"
                : "Nothing here yet"}
          </h3>
          {loading ? (
            <p className="bl-note">
              Checking your workspace and authorized submissions.
            </p>
          ) : effectiveFilter !== "All" ? (
            <Button onClick={() => setStatusFilter("All")}>
              Clear filters
            </Button>
          ) : (
            <>
              <p className="bl-note">
                {page === "Review"
                  ? "New contributor submissions awaiting review will appear here."
                  : page === "Payments"
                    ? "Accepted invoices ready for payment tracking will appear here."
                    : page === "Receipts"
                      ? "Invoices appear here after you confirm receipt of payment."
                      : page === "Outstanding"
                        ? "Submitted invoices awaiting review or payment will appear here."
                        : "Create a private draft invoice to get started. Drafts stay private until you submit a copy."}
              </p>
              {canCreateDraft && !isFinancePage && (page === "My invoices" || page === "Drafts") ? (
                <Button kind="primary" onClick={onCreateDraft}>
                  <Plus aria-hidden="true" />
                  New invoice
                </Button>
              ) : null}
            </>
          )}
        </div>
      )}
    </>
  );
}
