import { useState, useRef, useEffect } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  CornerDownLeft,
  Search,
  FileText,
  Sparkles,
  PanelRightOpen,
  Maximize2,
  X,
  SquarePen,
  ChevronRight,
} from "lucide-react";
import type { Entry } from "./screens.js";
import { money, stages, paymentStages } from "./vocabulary.js";
import { Dialog, Status } from "./components.js";

export function Mark() {
  return (
    <i className="ba-star">
      <Sparkles aria-hidden />
    </i>
  );
}

type Data = { entries: Entry[]; finance: boolean; open: (item: Entry) => void };
export function SearchDialog({
  entries,
  finance,
  open,
  close,
  actions,
}: {
  close: () => void;
  actions: { label: string; run: () => void }[];
} & Data) {
  const [query, set] = useState("");
  const [active, highlight] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = (s: string) =>
    words.every((w) => s.toLowerCase().includes(w));
  const records = entries.filter((item) =>
    matches(
      [
        item.id,
        item.owner,
        item.work,
        item.org,
        item.date,
        stages[item.status][0],
        money(item.amount),
        item.amount / 100,
      ].join(" "),
    ),
  );
  const choices: { label: string; run: () => void; item?: Entry }[] = [
    ...actions.filter((a) => matches(a.label)),
    ...records.map((item) => ({ label: item.id, run: () => open(item), item })),
  ];
  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, query]);
  function pick(index: number) {
    const result = choices.at(index);
    if (!result) return;
    close();
    result.run();
  }
  return (
    <Dialog title="Search Billing" close={close}>
      <div className="ba-find">
        <Search />
        <input
          type="search"
          ref={input}
          placeholder={
            finance
              ? "Search invoices, contributors, actions…"
              : "Search invoices, organizations, actions…"
          }
          aria-label="Search invoices"
          role="combobox"
          aria-expanded="true"
          aria-controls="ba-results"
          aria-autocomplete="list"
          aria-activedescendant={
            choices.length ? "ba-result-" + active : undefined
          }
          value={query}
          onChange={(e) => {
            set(e.target.value);
            highlight(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            }
            if (e.key === "Enter") {
              e.preventDefault();
              pick(active);
            }
            if (!choices.length || !["ArrowUp", "ArrowDown"].includes(e.key))
              return;
            e.preventDefault();
            highlight(
              (active + choices.length + (e.key === "ArrowDown" ? 1 : -1)) %
                choices.length,
            );
          }}
        />
      </div>
      <div
        ref={list}
        id="ba-results"
        role="listbox"
        aria-label="Billing results"
        className="ba-results"
      >
        {choices.map((choice, i) => {
          const item = choice.item;
          return (
            <button
              role="option"
              aria-selected={i === active}
              key={choice.label}
              tabIndex={-1}
              id={"ba-result-" + i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(i)}
            >
              {item ? <FileText /> : <ArrowUpRight />}
              <span>
                {choice.label}
                {item && (
                  <small>
                    {finance ? item.owner : item.org} · {item.work}
                  </small>
                )}
              </span>
              {item ? <Status value={item.status} /> : <ChevronRight />}
            </button>
          );
        })}
      </div>
      {!choices.length && (
        <p role="status">
          No matches. Try an invoice number or a different name.
        </p>
      )}
      <div className="bl-note bl-between">
        <span>
          {records.length} {records.length === 1 ? "invoice" : "invoices"}
        </span>
        <span className="bl-row">
          ↑ ↓ Choose <CornerDownLeft /> Open
        </span>
      </div>
    </Dialog>
  );
}

export type Exchange = { question: string; answer: string; ids: string[] };
function reply(question: string, entries: Entry[], finance: boolean): Exchange {
  const lower = question.toLowerCase();
  const respond = (answer: string, rows: Entry[] = []): Exchange => ({
    question,
    answer,
    ids: rows.map((r) => r.id),
  });
  const reference = lower.match(/\binv[- ]?\d+\b/);
  if (reference) {
    const row = entries.find(
      (e) => e.id === reference[0].toUpperCase().replace(/^INV[ -]?/, "INV-"),
    );
    if (!row)
      return respond(
        "I couldn’t find that number in the invoices available to you.",
      );
    return respond(
      row.id +
        " is " +
        stages[row.status][0].toLowerCase() +
        ". " +
        stages[row.status][3],
      [row],
    );
  }
  const groups: [RegExp, string, (e: Entry) => boolean][] = [
    [/draft|private/, "in drafts", (e) => e.status === "DRAFT"],
    [
      /outstanding|unpaid|owed/,
      "outstanding",
      (e) => paymentStages.includes(e.status) || e.status === "ISSUED",
    ],
    [
      /in review|to review|needs review|need review|awaiting review|review/,
      "in review",
      (e) => e.status === "ISSUED",
    ],
    [/receiv|receipts/, "received", (e) => e.status === "PAYMENTRECEIVED"],
    [/scheduled/, "scheduled", (e) => e.status === "PAYMENTSCHEDULED"],
    [
      /schedule|accepted|ready to pay/,
      "ready to schedule",
      (e) => e.status === "ACCEPTED",
    ],
    [
      /confirm|sent/,
      "awaiting receipt confirmation",
      (e) => e.status === "PAYMENTSENT",
    ],
    [
      /payments/,
      "in the payment queue",
      (e) => paymentStages.includes(e.status),
    ],
    [/all invoices/, "in total", () => true],
  ];
  const group = groups.find(([pattern]) => pattern.test(lower));
  const party = entries
    .map((e) => (finance ? e.owner : e.org))
    .find((name) => lower.includes(name.toLowerCase()));
  if (!group && !party)
    return respond(
      "This offline example can summarize a status, look up an invoice number or list invoices by name. Try one of the suggestions or enter an invoice number.",
    );
  const rows = entries.filter(
    (e) =>
      (!group || group[2](e)) &&
      (!party || party === (finance ? e.owner : e.org)),
  );
  if (!rows.length)
    return respond("No invoices match that request in your current workspace.");
  const count = rows.length === 1 ? "1 invoice" : rows.length + " invoices";
  return respond(
    count +
      " · " +
      money(rows.reduce((sum, e) => sum + e.amount, 0)) +
      " " +
      (group?.[1] || "in total") +
      (party ? " for " + party : "") +
      ".",
    rows,
  );
}
export function Assistant({
  entries,
  finance,
  open,
  full,
  change,
  close,
  history,
  update,
  text,
  write,
}: Data & {
  full: boolean;
  change: () => void;
  close: () => void;
  history: Exchange[];
  update: (v: Exchange[]) => void;
  text: string;
  write: (v: string) => void;
}) {
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, [full]);
  useEffect(() => {
    if (bottom.current) bottom.current.scrollTop = bottom.current.scrollHeight;
  }, [history]);
  const prompts = finance
    ? [
        "What needs review?",
        "Which invoices can I schedule?",
        "Show scheduled payments",
      ]
    : [
        "How much is outstanding?",
        "Show my private drafts",
        "Which payments need confirmation?",
      ];
  function send(message: string) {
    if (!message.trim()) return;
    update([...history, reply(message.trim(), entries, finance)]);
    write("");
    input.current?.focus();
  }
  return (
    <section
      className={"ba-agent" + (full ? " ba-full" : "")}
      aria-label="Billing agent"
    >
      <div className="ba-chathead">
        <span className="bl-row">
          <Mark />
          Billing agent
        </span>
        <button
          aria-label="New conversation"
          title="New conversation"
          onClick={() => {
            update([]);
            write("");
            input.current?.focus();
          }}
        >
          <SquarePen />
        </button>
        <button
          aria-label={full ? "Dock agent" : "Expand agent"}
          title={full ? "Dock agent" : "Expand agent"}
          onClick={change}
        >
          {full ? <PanelRightOpen /> : <Maximize2 />}
        </button>
        <button aria-label="Close agent" title="Close agent" onClick={close}>
          <X />
        </button>
      </div>
      <div className="ba-chat-body" ref={bottom}>
        <div className="ba-inner">
          <p className="bl-note">
            {finance
              ? "Forma Studio · Finance"
              : "Alice Chen · Personal workspace"}
          </p>
          {!history.length && (
            <>
              <h2>
                {finance
                  ? "What needs your attention?"
                  : "How can I help with billing?"}
              </h2>
              <p className="bl-muted">
                {finance
                  ? "Check submissions and upcoming payments."
                  : "Find an invoice or check your payments."}
              </p>
              <div className="ba-prompts">
                {prompts.map((q) => (
                  <button key={q} onClick={() => send(q)}>
                    {q}
                    <ArrowUpRight />
                  </button>
                ))}
              </div>
            </>
          )}
          <div role="log" aria-label="Conversation">
            {history.map(({ question, answer, ids }, i) => (
              <div className="ba-turn" key={i}>
                <p>{question}</p>
                <div className="bl-row">
                  <Mark />
                  Billing agent
                </div>
                <p>{answer}</p>
                {ids.map((id) => {
                  const entry = entries.find((e) => e.id === id);
                  return (
                    entry && (
                      <button
                        className="ba-link"
                        key={id}
                        onClick={() => open(entry)}
                      >
                        <FileText />
                        <span>
                          {id}
                          <small>{stages[entry.status][0]}</small>
                        </span>
                        <b className="bl-money">{money(entry.amount)}</b>
                        <ChevronRight />
                      </button>
                    )
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="ba-inner ba-composer">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <textarea
            ref={input}
            aria-label="Message Billing agent"
            placeholder="Ask about your invoices…"
            rows={2}
            value={text}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                send(text);
              }
            }}
          />
          <div className="bl-between">
            <span className="bl-note">Offline demo · Read only</span>
            <button aria-label="Send message" disabled={!text.trim()}>
              <ArrowUp />
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
