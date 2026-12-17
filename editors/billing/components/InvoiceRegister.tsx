import { useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  ChevronRight,
  CircleCheck,
  FileText,
  Inbox,
  Loader2,
  LockKeyhole,
  Plus,
  Trash2,
} from "lucide-react";
import { formatClosureReason } from "../lib/correctionComparison.js";
import { paidMonthlyTotals } from "../lib/paidTotals.js";
import { isDraftEntry } from "../lib/roleViewModel.js";
import type {
  BillingEntry,
  BillingPage,
  DraftBillingEntry,
  SubmissionBillingEntry,
} from "../types.js";
import {
  formatCurrencyTotals,
  formatDisplayDate,
  formatMoney,
  getStageMeta,
  isFinalRejection,
} from "../vocabulary.js";
import type { Stage } from "../vocabulary.js";
import { DeleteDraftDialog } from "./DeleteDraftDialog.js";
import { Button, Segment, Status } from "./Primitives.js";
import { SummaryCards } from "./SummaryCards.js";

type SortKey =
  | "Queue order"
  | "Newest"
  | "Oldest"
  | "Highest amount"
  | "Lowest amount";

export type ReviewTab = "Waiting for review" | "Decided by you";
export type PaymentsTab = "Payment queue" | "Closed" | "Paid";

const REVIEW_TABS: readonly ReviewTab[] = [
  "Waiting for review",
  "Decided by you",
];
const PAYMENTS_TABS: readonly PaymentsTab[] = [
  "Payment queue",
  "Closed",
  "Paid",
];

const FINANCE_SORT_OPTIONS: readonly SortKey[] = [
  "Queue order",
  "Newest",
  "Oldest",
  "Highest amount",
  "Lowest amount",
];

const DEFAULT_SORT_OPTIONS: readonly SortKey[] = [
  "Newest",
  "Oldest",
  "Highest amount",
  "Lowest amount",
];

type StatusFilterKey = "All" | Stage | "REJECTED_FINAL";

function statusFilterKeyOf(
  entry: BillingEntry,
): Exclude<StatusFilterKey, "All"> {
  return isFinalRejection(entry) ? "REJECTED_FINAL" : entry.status;
}

function statusFilterLabel(key: Exclude<StatusFilterKey, "All">): string {
  if (key === "REJECTED_FINAL") {
    return getStageMeta("REJECTED", true)[0];
  }
  return getStageMeta(key, false)[0];
}

function pageSubtitle(
  page: BillingPage,
  reviewTab: ReviewTab,
  paymentsTab: PaymentsTab,
  isFormerMember: boolean,
): string {
  if (isFormerMember && page === "My invoices") {
    return "Your submitted invoices";
  }
  switch (page) {
    case "My invoices":
      return "All invoices";
    case "Review":
      return reviewTab === "Decided by you"
        ? "Decided by you"
        : "Waiting for review";
    case "Payments":
      return paymentsTab === "Closed"
        ? "Closed payments"
        : paymentsTab === "Paid"
          ? "Paid by you"
          : "Payment queue";
    case "Drafts":
      return "To submit";
    case "Receipts":
      return "Confirmed payments";
    case "Outstanding":
      return "Awaiting payment";
    case "Set up":
      return "Set up Billing";
    case "Settings":
      return "Settings";
  }
}

function getEntrySortDateIso(
  entry: BillingEntry,
  isReviewQueue: boolean,
  isPaidList = false,
): string {
  // The Paid list is dated by when the payment was sent (ADR 0017).
  if (isPaidList && entry.kind === "submission" && entry.submission.paidAt) {
    return entry.submission.paidAt;
  }
  if (
    isReviewQueue &&
    entry.kind === "submission" &&
    entry.submission.chainStartedAt
  ) {
    return entry.submission.chainStartedAt;
  }
  return entry.dateIso;
}

export function InvoiceRegister({
  page,
  headerNote,
  summaryEntries,
  pageEntries,
  decidedEntries = [],
  closedPaymentEntries = [],
  paidEntries = [],
  reviewTab: controlledReviewTab,
  onReviewTabChange,
  paymentsTab: controlledPaymentsTab,
  onPaymentsTabChange,
  isFinancePage,
  isFormerMember = false,
  showSummary,
  notice,
  canCreateDraft,
  creatingDraft = false,
  loading,
  onOpen,
  onOpenSubmission,
  onCreateDraft,
  onDeleteDraft,
  financeQueues,
  restoreFocusKey = null,
}: {
  page: BillingPage;
  headerNote: string;
  summaryEntries: readonly BillingEntry[];
  pageEntries: readonly BillingEntry[];
  decidedEntries?: readonly SubmissionBillingEntry[];
  closedPaymentEntries?: readonly SubmissionBillingEntry[];
  /** Invoices this payment operator paid (ADR 0017). */
  paidEntries?: readonly SubmissionBillingEntry[];
  reviewTab?: ReviewTab;
  onReviewTabChange?: (tab: ReviewTab) => void;
  paymentsTab?: PaymentsTab;
  onPaymentsTabChange?: (tab: PaymentsTab) => void;
  isFinancePage: boolean;
  isFormerMember?: boolean;
  showSummary: boolean;
  notice: string;
  canCreateDraft: boolean;
  creatingDraft?: boolean;
  loading?: boolean;
  onOpen: (entry: BillingEntry) => void;
  /** Open a submission's detail by id (Drafts "View submission"). */
  onOpenSubmission?: (submissionId: string) => void;
  onCreateDraft: () => void;
  /**
   * Deletes a private draft after the contributor confirms (ticket 41);
   * rejects with a message to show. Without it, rows have no delete control.
   */
  onDeleteDraft?: (entry: DraftBillingEntry) => Promise<void>;
  /** The finance queues this user holds a role for (summary tiles, D13). */
  financeQueues?: { review: boolean; payments: boolean };
  /**
   * The opener to focus when the register appears again after an invoice
   * closes (A10): an entry key, or `view:<submissionId>` for View submission.
   */
  restoreFocusKey?: string | null;
}) {
  const openers = useRef(new Map<string, HTMLElement>());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const initialFocusKey = useRef(restoreFocusKey);
  const opener = (key: string) => (el: HTMLElement | null) => {
    if (el) openers.current.set(key, el);
    else openers.current.delete(key);
  };

  // Escape or Back from an invoice returns focus to the row that opened it,
  // or to the page heading when that row is gone (design README: "Escape
  // returns to the opener when it remains available").
  useEffect(() => {
    const key = initialFocusKey.current;
    if (!key) return;
    (openers.current.get(key) ?? headingRef.current)?.focus();
  }, []);

  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>("All");
  const [deleting, setDeleting] = useState<DraftBillingEntry | null>(null);
  const deleteButton = (draft: DraftBillingEntry) =>
    onDeleteDraft ? (
      <Button
        kind="quiet"
        className="bl-row-delete"
        aria-label={`Delete draft ${draft.invoiceNo}`}
        title="Delete draft"
        onClick={(event) => {
          event.stopPropagation();
          setDeleting(draft);
        }}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    ) : null;
  const [sortChoice, setSortChoice] = useState<SortKey | null>(null);
  const [localReviewTab, setLocalReviewTab] =
    useState<ReviewTab>("Waiting for review");
  const [localPaymentsTab, setLocalPaymentsTab] =
    useState<PaymentsTab>("Payment queue");

  const reviewTab = controlledReviewTab ?? localReviewTab;
  const setReviewTab = onReviewTabChange ?? setLocalReviewTab;
  const paymentsTab = controlledPaymentsTab ?? localPaymentsTab;
  const setPaymentsTab = onPaymentsTabChange ?? setLocalPaymentsTab;

  // Drafts: the list and its count are the drafts still "to submit"; drafts
  // already submitted sit in their own "Submitted" group below.
  const submittedDrafts: readonly DraftBillingEntry[] =
    page === "Drafts"
      ? pageEntries.filter(
          (e): e is DraftBillingEntry => e.kind === "draft" && !e.needsWork,
        )
      : [];

  const activeEntries: readonly BillingEntry[] =
    page === "Review" && reviewTab === "Decided by you"
      ? decidedEntries
      : page === "Payments" && paymentsTab === "Closed"
        ? closedPaymentEntries
        : page === "Payments" && paymentsTab === "Paid"
          ? paidEntries
          : page === "Drafts"
            ? pageEntries.filter(isDraftEntry)
            : pageEntries;

  const isReviewQueue = page === "Review" && reviewTab === "Waiting for review";
  const isDecidedList = page === "Review" && reviewTab === "Decided by you";
  const isPaymentQueue = page === "Payments" && paymentsTab === "Payment queue";
  const isClosedList = page === "Payments" && paymentsTab === "Closed";
  const isPaidList = page === "Payments" && paymentsTab === "Paid";
  const isActiveQueue = isReviewQueue || isPaymentQueue;

  const sortOptions = isActiveQueue
    ? FINANCE_SORT_OPTIONS
    : DEFAULT_SORT_OPTIONS;
  const defaultSort: SortKey = isActiveQueue ? "Queue order" : "Newest";
  const sort: SortKey =
    sortChoice && sortOptions.includes(sortChoice) ? sortChoice : defaultSort;

  const statusOptions = Array.from(
    new Set(activeEntries.map((entry) => statusFilterKeyOf(entry))),
  );
  const effectiveFilter: StatusFilterKey =
    statusFilter === "All" || statusOptions.includes(statusFilter)
      ? statusFilter
      : "All";

  const filtered =
    effectiveFilter === "All"
      ? activeEntries
      : activeEntries.filter(
          (entry) => statusFilterKeyOf(entry) === effectiveFilter,
        );

  const visible =
    sort === "Queue order"
      ? [...filtered]
      : filtered.toSorted((a, b) => {
          if (sort === "Highest amount") return b.amount - a.amount;
          if (sort === "Lowest amount") return a.amount - b.amount;
          const da =
            Date.parse(getEntrySortDateIso(a, isReviewQueue, isPaidList)) || 0;
          const db =
            Date.parse(getEntrySortDateIso(b, isReviewQueue, isPaidList)) || 0;
          return sort === "Newest" ? db - da : da - db;
        });

  const formerNoOrgName =
    isFormerMember && activeEntries.every((e) => !e.organizationName);

  return (
    <>
      <div className="bl-between bl-title">
        <h1 tabIndex={-1} ref={headingRef}>
          {page}
        </h1>
        <span className="bl-note">{headerNote}</span>
      </div>

      {isFormerMember ? (
        <div className="bl-callout bl-mb-4" data-tone="slate">
          <LockKeyhole aria-hidden="true" />
          You are a former member of this organization. You can view your
          submitted invoices, confirm receipt, and report a payment problem. You
          cannot submit new invoices.
        </div>
      ) : null}

      {showSummary ? (
        <SummaryCards
          entries={summaryEntries}
          mode={isFinancePage ? "finance" : "contributor"}
          financeQueues={financeQueues}
        />
      ) : null}

      {page === "Review" ? (
        <div className="bl-register-tabs">
          <Segment
            label="Review lists"
            items={REVIEW_TABS}
            value={reviewTab}
            change={(next) => {
              setReviewTab(next);
              setStatusFilter("All");
            }}
          />
          <span className="bl-note">
            {reviewTab === "Decided by you"
              ? `${decidedEntries.length} decided · Read-only while you hold the reviewer role`
              : `${pageEntries.length} waiting · Oldest first`}
          </span>
        </div>
      ) : null}

      {page === "Payments" ? (
        <div className="bl-register-tabs">
          <Segment
            label="Payments lists"
            items={PAYMENTS_TABS}
            value={paymentsTab}
            change={(next) => {
              setPaymentsTab(next);
              setStatusFilter("All");
            }}
          />
          <span className="bl-note">
            {paymentsTab === "Closed"
              ? `${closedPaymentEntries.length} closed · Use Pay again to return a closed payment to Accepted`
              : paymentsTab === "Paid"
                ? `${paidEntries.length} paid by you · Read-only while you hold the payments role`
                : `${pageEntries.length} in queue · Oldest first`}
          </span>
        </div>
      ) : null}

      {isPaidList ? <PaidTotals entries={paidEntries} /> : null}

      <div className="bl-toolbar">
        <h3
          className={
            page === "Drafts" && submittedDrafts.length > 0
              ? "bl-group-heading"
              : undefined
          }
        >
          {pageSubtitle(page, reviewTab, paymentsTab, isFormerMember)}{" "}
          <span className="bl-note">{visible.length}</span>
        </h3>
        <div className="bl-row">
          {statusOptions.length > 1 ? (
            <select
              className="ba-status"
              aria-label="Filter by status"
              value={effectiveFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as StatusFilterKey);
              }}
            >
              <option value="All">All statuses</option>
              {statusOptions.map((s) => (
                <option key={s} value={s}>
                  {statusFilterLabel(s)}
                </option>
              ))}
            </select>
          ) : null}
          <div className="bl-sort">
            <ArrowUpDown aria-hidden="true" />
            <select
              aria-label="Sort invoices"
              value={sort}
              onChange={(e) => setSortChoice(e.target.value as SortKey)}
            >
              {sortOptions.map((option) => (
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

      {visible.length === 0 && submittedDrafts.length > 0 ? (
        <p className="bl-note">
          Nothing left to submit. Your submitted drafts are listed below.
        </p>
      ) : visible.length > 0 ? (
        <table className="bl-table">
          <thead>
            <tr>
              <th>Invoice</th>
              <th>
                {isFinancePage
                  ? "Contributor"
                  : formerNoOrgName
                    ? "Issuer"
                    : "Organization"}
              </th>
              <th>Date</th>
              <th>Status</th>
              <th>Amount</th>
              <th aria-label={onDeleteDraft ? "Actions" : "Open"} />
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => {
              const submission =
                item.kind === "submission" ? item.submission : null;
              const round = submission?.round ?? 1;
              const isCorrection = round > 1;
              const returned = submission?.returned ?? null;
              const changeNote = submission?.changeNote ?? null;
              const closureReasonLabel = formatClosureReason(
                submission?.closureReason,
              );
              const showReviewMeta = isReviewQueue && isCorrection;
              // A private draft whose invoice was returned is shown as
              // Returned until its correction is submitted (ADR 0007 §2).
              const draftReturned =
                item.kind === "draft" &&
                item.needsWork &&
                item.linkedSubmission?.status === "REJECTED";

              return (
                <tr key={item.key}>
                  <td>
                    <button
                      type="button"
                      className="bl-row"
                      ref={opener(item.key)}
                      onClick={() => onOpen(item)}
                      aria-label={
                        item.isPrivate
                          ? `Open ${item.invoiceNo} (private draft${draftReturned ? ", returned" : ""})`
                          : showReviewMeta
                            ? `Open ${item.invoiceNo} (Correction, round ${round}${returned?.byYou ? ", returned by you" : ""})`
                            : `Open ${item.invoiceNo}`
                      }
                    >
                      <FileText aria-hidden="true" />
                      <span>{item.invoiceNo}</span>
                      {item.isPrivate ? (
                        <LockKeyhole aria-hidden="true" />
                      ) : null}
                    </button>
                    {showReviewMeta ? (
                      <div className="bl-queue-badges">
                        <span className="bl-badge" data-tone="blue">
                          Correction · round {round}
                        </span>
                        {returned?.byYou ? (
                          <span className="bl-badge" data-tone="amber">
                            Returned by you
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <span>
                      {isFinancePage
                        ? item.contributorName
                        : formerNoOrgName
                          ? submission?.issuerName || "—"
                          : item.organizationName}
                    </span>
                    {item.isPrivate ? (
                      <span className="bl-cell-sub">{item.locationLabel}</span>
                    ) : null}
                    {showReviewMeta && (returned?.reason || changeNote) ? (
                      <div className="bl-queue-meta">
                        {returned?.reason ? (
                          <span className="bl-cell-sub">
                            <strong>Returned:</strong> {returned.reason}
                          </span>
                        ) : null}
                        {changeNote ? (
                          <span className="bl-cell-sub">
                            <strong>Change note:</strong> {changeNote}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {formatDisplayDate(
                      getEntrySortDateIso(item, isReviewQueue, isPaidList),
                    )}
                  </td>
                  <td>
                    <Status
                      value={draftReturned ? "REJECTED" : item.status}
                      finalRejection={isFinalRejection(item)}
                    />
                    {closureReasonLabel ? (
                      <span className="bl-cell-sub">{closureReasonLabel}</span>
                    ) : null}
                  </td>
                  <td className="bl-money">
                    {formatMoney(item.amount, item.currency)}
                  </td>
                  <td>
                    {item.kind === "draft" ? deleteButton(item) : null}
                    <ChevronRight aria-hidden="true" />
                  </td>
                </tr>
              );
            })}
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
                : isDecidedList
                  ? "No decided invoices yet"
                  : isClosedList
                    ? "No closed payments"
                    : isPaidList
                      ? "No paid invoices yet"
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
                {isFormerMember
                  ? "Your submitted invoices in this organization will appear here."
                  : isDecidedList
                    ? "Invoices you accept, return for correction, or reject for good will appear here while you hold the reviewer role."
                    : isClosedList
                      ? "Payments closed as underpaid, overpaid, or cancelled appear here. A payment operator can return them to Accepted with Pay again."
                      : isPaidList
                        ? "Invoices you schedule or record a payment for will appear here while you hold the payments role."
                        : page === "Review"
                          ? "New submissions will appear here."
                          : page === "Drafts"
                            ? "Create a private draft invoice to get started. Drafts stay private until you submit a copy."
                            : "Invoices will appear here as payments progress."}
              </p>
              {canCreateDraft &&
              !isFinancePage &&
              !isFormerMember &&
              (page === "My invoices" || page === "Drafts") ? (
                <Button
                  kind="primary"
                  disabled={creatingDraft}
                  aria-busy={creatingDraft || undefined}
                  onClick={onCreateDraft}
                >
                  {creatingDraft ? (
                    <span className="bl-spin" aria-hidden="true">
                      <Loader2 aria-hidden="true" />
                    </span>
                  ) : (
                    <Plus aria-hidden="true" />
                  )}
                  {creatingDraft ? "Creating…" : "New invoice"}
                </Button>
              ) : null}
            </>
          )}
        </div>
      )}

      {submittedDrafts.length > 0 ? (
        <section className="bl-submitted" aria-labelledby="bl-submitted-title">
          <div className="bl-toolbar">
            <h3 id="bl-submitted-title" className="bl-group-heading">
              Submitted{" "}
              <span className="bl-note">{submittedDrafts.length}</span>
            </h3>
            <span className="bl-note">
              Private copies kept with their history. The published invoice is
              counted under its stage.
            </span>
          </div>
          <ul className="bl-submitted-list">
            {submittedDrafts.map((draft) => {
              const linked = draft.linkedSubmission;
              return (
                <li key={draft.key}>
                  <span className="bl-row">
                    <FileText aria-hidden="true" />
                    <span>{draft.invoiceNo}</span>
                    <LockKeyhole aria-hidden="true" />
                  </span>
                  {linked ? (
                    <Status
                      value={linked.status}
                      finalRejection={isFinalRejection(linked)}
                    />
                  ) : null}
                  <Button
                    kind="quiet"
                    ref={opener(draft.key)}
                    onClick={() => onOpen(draft)}
                    aria-label={`Open draft ${draft.invoiceNo}`}
                  >
                    Open draft
                  </Button>
                  {draft.linkedSubmissionId && onOpenSubmission ? (
                    <Button
                      ref={opener(`view:${draft.linkedSubmissionId}`)}
                      onClick={() =>
                        onOpenSubmission(draft.linkedSubmissionId!)
                      }
                      aria-label={`View submission for ${draft.invoiceNo}`}
                    >
                      View submission
                    </Button>
                  ) : null}
                  {deleteButton(draft)}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {deleting && onDeleteDraft ? (
        <DeleteDraftDialog
          entry={deleting}
          onConfirm={() => onDeleteDraft(deleting)}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </>
  );
}

/**
 * What this payment operator paid, per month and currency (ADR 0017): this
 * month first, then earlier months. Only sent payments count.
 */
function PaidTotals({
  entries,
}: {
  entries: readonly SubmissionBillingEntry[];
}) {
  const months = paidMonthlyTotals(entries, new Date());
  return (
    <section aria-labelledby="bl-paid-totals-title">
      <div className="bl-toolbar">
        <h3 id="bl-paid-totals-title">Monthly totals</h3>
        <span className="bl-note">
          Sent payments only. Payments with a problem or closed are left out.
        </span>
      </div>
      <dl className="bl-properties">
        {months.map((month) => {
          const count = month.totals.reduce((n, t) => n + t.count, 0);
          return (
            <div key={month.key}>
              <dt>{month.label}</dt>
              <dd>
                {count === 0 ? (
                  "Nothing paid yet"
                ) : (
                  <>
                    <span className="bl-money">
                      {formatCurrencyTotals(month.totals)}
                    </span>
                    <span className="bl-cell-sub">
                      {count} {count === 1 ? "invoice" : "invoices"}
                    </span>
                  </>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
