import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  CornerDownLeft,
  FileText,
  LockKeyhole,
  Search,
} from "lucide-react";
import type { BillingEntry } from "../types.js";
import {
  formatDisplayDate,
  formatMoney,
  getStageMeta,
  isFinalRejection,
} from "../vocabulary.js";
import { Dialog, Status } from "./Primitives.js";

export interface SearchAction {
  id: string;
  label: string;
  run: () => void;
}

export function SearchDialog({
  entries,
  isFinanceView,
  open,
  close,
  actions,
}: {
  entries: readonly BillingEntry[];
  isFinanceView: boolean;
  open: (item: BillingEntry) => void;
  close: () => void;
  actions: readonly SearchAction[];
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = (haystack: string) =>
    words.length === 0 ||
    words.every((w) => haystack.toLowerCase().includes(w));

  const records = entries.filter((item) =>
    matches(
      [
        item.invoiceNo,
        item.contributorName,
        item.description,
        item.organizationName,
        item.locationLabel,
        formatDisplayDate(item.dateIso),
        getStageMeta(item.status, isFinalRejection(item))[0],
        formatMoney(item.amount, item.currency),
        String(item.amount),
        item.currency,
      ].join(" "),
    ),
  );

  const choices: {
    key: string;
    label: string;
    run: () => void;
    item?: BillingEntry;
  }[] = [
    ...actions
      .filter((a) => matches(a.label))
      .map((a) => ({ key: `action:${a.id}`, label: a.label, run: a.run })),
    ...records.map((item) => ({
      key: item.key,
      label: item.invoiceNo,
      run: () => open(item),
      item,
    })),
  ];

  const safeActive = choices.length ? Math.min(active, choices.length - 1) : 0;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const child = listRef.current?.children[safeActive];
    if (child instanceof HTMLElement) {
      child.scrollIntoView({ block: "nearest" });
    }
  }, [safeActive, query]);

  function pick(index: number) {
    const result = choices.at(index);
    if (!result) return;
    close();
    result.run();
  }

  return (
    <Dialog title="Search Billing" close={close}>
      <div className="ba-find">
        <Search aria-hidden />
        <input
          type="search"
          ref={inputRef}
          placeholder={
            isFinanceView
              ? "Search invoices, contributors, actions…"
              : "Search invoices, organizations, actions…"
          }
          aria-label="Search invoices and actions"
          role="combobox"
          aria-expanded="true"
          aria-controls="ba-results"
          aria-autocomplete="list"
          aria-activedescendant={
            choices.length ? `ba-result-${safeActive}` : undefined
          }
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            } else if (e.key === "Enter") {
              e.preventDefault();
              pick(safeActive);
            } else if (
              choices.length > 0 &&
              (e.key === "ArrowUp" || e.key === "ArrowDown")
            ) {
              e.preventDefault();
              setActive(
                (safeActive +
                  choices.length +
                  (e.key === "ArrowDown" ? 1 : -1)) %
                  choices.length,
              );
            }
          }}
        />
      </div>
      <div
        ref={listRef}
        id="ba-results"
        role="listbox"
        aria-label="Billing results"
        className="ba-results"
      >
        {choices.map((choice, i) => {
          const item = choice.item;
          return (
            <button
              type="button"
              role="option"
              aria-selected={i === safeActive}
              key={choice.key}
              tabIndex={-1}
              id={`ba-result-${i}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(i)}
            >
              {item ? (
                item.isPrivate ? (
                  <LockKeyhole aria-hidden />
                ) : (
                  <FileText aria-hidden />
                )
              ) : (
                <ArrowUpRight aria-hidden />
              )}
              <span>
                {choice.label}
                {item && (
                  <small>
                    {item.scope !== "contributor"
                      ? item.contributorName
                      : item.organizationName}
                    {item.description ? ` · ${item.description}` : ""}
                    {` · ${formatMoney(item.amount, item.currency)}`}
                  </small>
                )}
              </span>
              {item ? (
                <Status
                  value={item.status}
                  finalRejection={isFinalRejection(item)}
                />
              ) : (
                <ChevronRight aria-hidden />
              )}
            </button>
          );
        })}
      </div>
      {!choices.length && (
        <p role="status" className="bl-muted">
          No matches. Try an invoice number, status, amount, or name.
        </p>
      )}
      <div className="bl-note bl-between">
        <span>
          {records.length} {records.length === 1 ? "invoice" : "invoices"}
        </span>
        <span className="bl-row">
          ↑ ↓ Choose <CornerDownLeft aria-hidden /> Open
        </span>
      </div>
    </Dialog>
  );
}
