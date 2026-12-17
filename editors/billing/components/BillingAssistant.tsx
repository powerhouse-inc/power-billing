import { Conversation } from "../agent/session.js";
import { Switch, Review } from "../agent/Controls.js";
import { Button } from "./Primitives.js";
import type { PendingApproval } from "@powerhousedao/reactor-browser/ai";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Maximize2,
  PanelRightOpen,
  Settings,
  Sparkles,
  SquarePen,
  X,
} from "lucide-react";
import {
  automatic,
  defaultModel,
  preferences,
  testConnection,
  models,
  type Connection,
} from "../agent/openrouter.js";
import type { AgentContext } from "../agent/tools.js";
import type { BillingEntry } from "../types.js";
import {
  formatCurrencyTotals,
  formatMoney,
  getStageMeta,
  groupTotalsByCurrency,
  isFinalRejection,
  isOutstandingStage,
  isPaymentStage,
} from "../vocabulary.js";

export function Mark() {
  return (
    <i className="ba-star" aria-hidden="true">
      <Sparkles aria-hidden />
    </i>
  );
}

export interface Exchange {
  id: string;
  question: string;
  answer: string;
  entryKeys: string[];
}

/**
 * Local read-only billing assistant engine.
 * Operates strictly over the entries already authorized and loaded for the
 * signed-in user in this workspace. Performs zero network calls or mutations.
 */
export function answerBillingQuestion(
  question: string,
  entries: readonly BillingEntry[],
  hasFinanceAccess: boolean,
): Exchange {
  const trimmed = question.trim();
  const lower = trimmed.toLowerCase();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const respond = (
    answer: string,
    rows: readonly BillingEntry[] = [],
  ): Exchange => ({
    id,
    question: trimmed,
    answer,
    entryKeys: rows.map((r) => r.key),
  });

  if (entries.length === 0) {
    return respond(
      "There are no invoices in your current workspace yet. Once drafts or authorized submissions appear, I can summarize totals by currency, find invoices, or check payment stages.",
    );
  }

  // Direct invoice number lookup (e.g., INV-008, inv 12, or exact match on any invoiceNo)
  const exactByNo = entries.filter(
    (e) =>
      e.invoiceNo &&
      e.invoiceNo !== "Untitled draft" &&
      lower.includes(e.invoiceNo.toLowerCase()),
  );
  if (exactByNo.length > 0) {
    if (exactByNo.length === 1) {
      const row = exactByNo[0];
      const stageInfo = getStageMeta(row.status, isFinalRejection(row));
      const extra =
        row.status === "REJECTED" && row.rejection?.reason
          ? ` Reason: ${row.rejection.reason}`
          : "";
      return respond(
        `${row.invoiceNo} (${formatMoney(row.amount, row.currency)}) is ${stageInfo[0].toLowerCase()}. ${stageInfo[3]}${extra}`,
        [row],
      );
    }
    const totals = formatCurrencyTotals(groupTotalsByCurrency(exactByNo));
    return respond(
      `Found ${exactByNo.length} matching invoices (${totals}).`,
      exactByNo,
    );
  }

  const invPattern = lower.match(/\binv[- ]?\d+\b/);
  if (invPattern) {
    const normalized = invPattern[0].toUpperCase().replace(/^INV[ -]?/, "INV-");
    const matched = entries.filter(
      (e) => e.invoiceNo.toUpperCase() === normalized,
    );
    if (matched.length === 0) {
      return respond(
        `I couldn’t find ${normalized} among the invoices available to you in this workspace.`,
      );
    }
    const first = matched[0];
    const firstStage = getStageMeta(first.status, isFinalRejection(first));
    return respond(
      `${first.invoiceNo} (${formatMoney(first.amount, first.currency)}) is ${firstStage[0].toLowerCase()}. ${firstStage[3]}`,
      matched,
    );
  }

  const groups: readonly [RegExp, string, (e: BillingEntry) => boolean][] = [
    [/\bdraft|private/, "in private drafts", (e) => e.status === "DRAFT"],
    [
      /\brejected for good\b|\bfinal(?:ly)? reject/,
      "rejected for good",
      (e) => isFinalRejection(e),
    ],
    [
      /\breturned\b/,
      "returned for correction",
      (e) => e.status === "REJECTED" && !isFinalRejection(e),
    ],
    [/\breject/, "returned or rejected", (e) => e.status === "REJECTED"],
    [
      /\bissue|\bfailed|\bproblem/,
      "flagged with a payment problem",
      (e) => e.status === "PAYMENTISSUE",
    ],
    [
      /\boutstanding|\bunpaid|\bowed/,
      "outstanding",
      (e) => isOutstandingStage(e.status),
    ],
    [
      /\bin review|\bto review|\bneeds? review|\bawaiting review|\breview\b/,
      "awaiting review",
      (e) => e.status === "ISSUED",
    ],
    [
      /\breceiv|\breceipts?|\bpaid\b/,
      "confirmed received",
      (e) => e.status === "PAYMENTRECEIVED",
    ],
    [
      /\bscheduled\b/,
      "scheduled for payment",
      (e) => e.status === "PAYMENTSCHEDULED",
    ],
    [
      /\bschedule|\baccepted|\bready to pay/,
      "accepted and ready to schedule",
      (e) => e.status === "ACCEPTED",
    ],
    [
      /\bconfirm|\bsent\b/,
      "sent and awaiting receipt confirmation",
      (e) => e.status === "PAYMENTSENT",
    ],
    [
      /\bpayments?\b|\bqueue\b/,
      "in the active payment queue",
      (e) => isPaymentStage(e.status),
    ],
    [/\ball\b|\btotal\b|\bsummary\b|\bhow many\b/, "in total", () => true],
  ];

  const group = groups.find(([pattern]) => pattern.test(lower));

  // Match contributor or organization name present in visible entries
  const partyNames = Array.from(
    new Set(
      entries
        .flatMap((e) =>
          hasFinanceAccess
            ? [e.contributorName, e.organizationName]
            : [e.organizationName, e.contributorName],
        )
        .filter((n) => n.trim().length >= 2),
    ),
  );
  const matchedParty = partyNames.find((name) =>
    lower.includes(name.toLowerCase()),
  );

  // Match currency code mention (e.g. "USD", "EUR", "USDC")
  const currencies = Array.from(
    new Set(entries.map((e) => e.currency.toUpperCase()).filter(Boolean)),
  );
  const matchedCurrency = currencies.find((code) =>
    new RegExp(`\\b${code.toLowerCase()}\\b`).test(lower),
  );

  if (!group && !matchedParty && !matchedCurrency) {
    return respond(
      "I can summarize a status, look up an invoice number, or list invoices by name or currency. Try one of the suggestions or enter an invoice number.",
    );
  }

  const rows = entries.filter((e) => {
    if (group && !group[2](e)) return false;
    if (
      matchedParty &&
      e.contributorName.toLowerCase() !== matchedParty.toLowerCase() &&
      e.organizationName.toLowerCase() !== matchedParty.toLowerCase()
    ) {
      return false;
    }
    if (matchedCurrency && e.currency.toUpperCase() !== matchedCurrency) {
      return false;
    }
    return true;
  });

  if (rows.length === 0) {
    return respond("No invoices match that request in your current workspace.");
  }

  const countLabel =
    rows.length === 1 ? "1 invoice" : `${rows.length} invoices`;
  const totalsLabel = formatCurrencyTotals(groupTotalsByCurrency(rows));
  const qualifiers = [
    group ? group[1] : "matching",
    matchedParty ? `for ${matchedParty}` : "",
    matchedCurrency ? `in ${matchedCurrency}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return respond(`${countLabel} · ${totalsLabel} ${qualifiers}.`, rows);
}

/** The roles that decide which suggested prompts the agent offers. */
export interface AgentRoles {
  isContributor: boolean;
  isReviewer: boolean;
  isPayments: boolean;
  isFormerMember: boolean;
}

const REVIEWER_PROMPTS = [
  "What needs review?",
  "Which invoices were returned?",
] as const;
const PAYMENTS_PROMPTS = [
  "Which invoices can I schedule?",
  "Show scheduled payments",
  "Which payments have a problem?",
] as const;
const CONTRIBUTOR_PROMPTS = [
  "How much is outstanding?",
  "Show my private drafts",
  "Which payments need confirmation?",
] as const;
const FORMER_MEMBER_PROMPTS = [
  "How much is outstanding?",
  "Which payments need confirmation?",
  "Which payments have a problem?",
] as const;
const PRIVATE_ONLY_PROMPTS = ["Show my private drafts"] as const;

/**
 * Up to three prompts, each about records this user can actually see (D13):
 * review prompts only for reviewers, payment prompts only for payment
 * operators, no drafts for a former member.
 */
export function suggestedAgentPrompts(roles: AgentRoles): string[] {
  if (roles.isFormerMember) return [...FORMER_MEMBER_PROMPTS];
  const own: readonly string[] = roles.isContributor ? CONTRIBUTOR_PROMPTS : [];
  if (!roles.isReviewer && !roles.isPayments) {
    return own.length > 0 ? [...own] : [...PRIVATE_ONLY_PROMPTS];
  }
  if (own.length === 0) {
    return [
      ...(roles.isReviewer ? REVIEWER_PROMPTS : []),
      ...(roles.isPayments ? PAYMENTS_PROMPTS : []),
    ].slice(0, 3);
  }
  return [
    ...(roles.isReviewer ? [REVIEWER_PROMPTS[0]] : []),
    ...(roles.isPayments ? [PAYMENTS_PROMPTS[0]] : []),
    ...own,
  ].slice(0, 3);
}

type Line = { role: "user" | "assistant"; content: string; keys?: string[] };
export function BillingAssistant({
  visible = true,
  openInvoice,
  entries = [],
  access,
  roles,
  scopeLabel,
  full,
  onToggleFull,
  onClose,
}: {
  visible?: boolean;
  openInvoice?: (entry: BillingEntry) => void;
  entries?: readonly BillingEntry[];
  access?: AgentContext;
  roles?: AgentRoles;
  scopeLabel: string;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
}) {
  const person = access?.account ?? "";
  const store = preferences(person);
  const [connection, setConnection] = useState<Connection | null>(() =>
    store.read(),
  );
  const [model, setModel] = useState(connection?.model ?? defaultModel);
  const [custom, setCustom] = useState(!models.includes(model));
  const [secret, setSecret] = useState("");
  const [settings, setSettings] = useState(!connection);
  const [auto, setAuto] = useState(() => automatic(person));
  const [privateOn, setPrivate] = useState(false);
  const [bank, setBank] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [chat] = useState(() => new Conversation());
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const active = useRef<AbortController | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const latestAccess = useRef(access);
  useLayoutEffect(() => {
    latestAccess.current = access;
  }, [access]);
  useLayoutEffect(
    () => () => {
      active.current?.abort();
      chat.reset();
    },
    [chat],
  );
  useLayoutEffect(() => {
    if (body.current && !settings)
      body.current.scrollTop = body.current.scrollHeight;
  }, [lines, approvals, error, visible, settings]);
  function clear() {
    active.current?.abort();
    active.current = null;
    chat.reset();
    setApprovals([]);
    setBusy(false);
    setLines([]);
    setError("");
    setMessage("");
  }
  function save(next: Connection | null) {
    clear();
    if (!store.save(next))
      setError("Storage unavailable. This change only lasts until reload.");
    setConnection(next);
    setPrivate(false);
    setBank(false);
    setSecret("");
    setSettings(!next);
  }
  async function connect() {
    const key = secret.trim() || connection?.key;
    if (!key || !model.trim() || !person || busy) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      if (secret.trim()) await testConnection(key, controller.signal);
      if (!controller.signal.aborted) save({ key, model: model.trim() });
    } catch {
      if (!controller.signal.aborted) {
        setError("Could not verify the key with OpenRouter.");
        setBusy(false);
      }
    }
  }
  async function send(question: string) {
    if (!access || !question.trim() || busy) return;
    if (!connection) {
      const reply = answerBillingQuestion(
        question,
        entries,
        Boolean(roles?.isPayments || roles?.isReviewer),
      );
      setMessage("");
      setLines([
        ...lines,
        { role: "user", content: reply.question },
        { role: "assistant", content: reply.answer, keys: reply.entryKeys },
      ]);
      return;
    }
    setSettings(false);
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const history: Line[] = [
      ...lines,
      { role: "user", content: question.trim() },
    ];
    setMessage("");
    setLines(history);
    setBusy(true);
    setError("");
    let answer = "";
    try {
      await chat.send(
        question.trim(),
        connection,
        access,
        privateOn,
        bank,
        signal,
        (event) => {
          if (signal.aborted) return;
          switch (event.type) {
            case "approval-request":
              setApprovals((previous) => [...previous, event]);
              break;
            case "approval-resolved":
              setApprovals((previous) =>
                previous.filter((item) => item.toolCallId !== event.toolCallId),
              );
              break;
            case "error":
              setError(
                "OpenRouter could not finish. Check your key, model and connection.",
              );
              break;
            case "tool-result":
              if (event.state === "done") return;
              answer +=
                event.state === "rejected"
                  ? "\nChange declined.\n"
                  : "\nTool refused or failed.\n";
              break;
            case "text-delta":
              answer += event.delta;
              break;
            default:
              return;
          }
          setLines([...history, { role: "assistant", content: answer }]);
        },
        () => latestAccess.current,
      );
    } catch {
      if (!signal.aborted)
        setError(
          "OpenRouter could not finish. Check your key, model and connection. Check Billing before retrying changes.",
        );
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  if (!visible) return null;
  return (
    <section
      className={full ? "ba-agent ba-full" : "ba-agent"}
      aria-label="Billing agent"
    >
      <div className="ba-chathead">
        <span className="bl-row">
          <Mark />
          Billing agent
        </span>
        <button
          aria-label="Chat settings"
          onClick={() => setSettings(!settings)}
        >
          <Settings />
        </button>
        <button aria-label="New conversation" onClick={clear}>
          <SquarePen />
        </button>
        <button
          aria-label={full ? "Dock agent" : "Expand agent"}
          onClick={onToggleFull}
        >
          {full ? <PanelRightOpen /> : <Maximize2 />}
        </button>
        <button aria-label="Close agent" onClick={onClose}>
          <X />
        </button>
      </div>
      <div className="ba-chat-body" ref={body}>
        <div className="ba-inner bl-stack">
          <p className="bl-note">{scopeLabel}</p>
          {(settings || !connection) && (
            <div className="bl-panel bl-stack">
              <strong>OpenRouter</strong>
              <p className="bl-note">
                Your key stays in this browser and goes only to OpenRouter. Once
                connected, messages and organization data you can read may go to
                OpenRouter and the chosen model’s provider.
              </p>
              <div className="bl-field">
                <label htmlFor="ba-secret">
                  {connection ? "Replace key" : "OpenRouter API key"}
                </label>
                <input
                  id="ba-secret"
                  type="password"
                  autoComplete="off"
                  aria-label="OpenRouter API key"
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                />
              </div>
              <div className="bl-field">
                <label htmlFor="ba-model">Model</label>
                <select
                  id="ba-model"
                  aria-label="Model"
                  value={custom ? "other" : model}
                  onChange={(event) => {
                    const choice = event.target.value;
                    setCustom(choice === "other");
                    setModel(choice === "other" ? "" : choice);
                  }}
                >
                  {models.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                  <option value="other">Other</option>
                </select>
              </div>
              {custom && (
                <div className="bl-field">
                  <label htmlFor="ba-custom">Model ID</label>
                  <input
                    id="ba-custom"
                    aria-label="Model ID"
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                  />
                </div>
              )}
              <Button
                kind="primary"
                disabled={
                  busy || !model.trim() || (!secret.trim() && !connection)
                }
                onClick={() => void connect()}
              >
                {connection ? "Save changes" : "Connect"}
              </Button>
              {connection && (
                <>
                  <Button kind="danger" onClick={() => save(null)}>
                    Remove key
                  </Button>
                  <Switch
                    label="Auto-approve"
                    checked={auto}
                    toggle={() => setAuto(automatic(person, !auto))}
                  />
                  <p className="bl-note">
                    Allow automatic changes in all your Billing chats in this
                    browser. The agent can make mistakes or follow misleading
                    invoice text.
                  </p>
                  <Switch
                    label="Private space"
                    checked={privateOn}
                    toggle={() => {
                      clear();
                      setPrivate(!privateOn);
                    }}
                  />
                  <p className="bl-note">
                    Allow private tools. Drafts and your private profile may go
                    to OpenRouter and the chosen model’s provider.
                  </p>
                  <Switch
                    label="Bank details"
                    checked={bank}
                    toggle={() => {
                      clear();
                      setBank(!bank);
                    }}
                  />
                  <p className="bl-note">
                    Include bank details in responses to the model. Changing
                    either data setting clears this conversation.
                  </p>
                  <Button onClick={() => setSettings(false)}>
                    Back to chat
                  </Button>
                </>
              )}
            </div>
          )}
          {!lines.length && roles && (
            <div className="ba-prompts">
              {suggestedAgentPrompts(roles).map((prompt) => (
                <button key={prompt} onClick={() => setMessage(prompt)}>
                  {prompt}
                </button>
              ))}
            </div>
          )}
          <div role="log">
            {lines.map((line, index) => (
              <div className="ba-turn" key={index}>
                <strong>
                  {line.role === "user" ? "You" : "Billing agent"}
                </strong>
                <p className="ba-answer">{line.content}</p>
                {line.role === "assistant" &&
                  entries
                    .filter((entry) =>
                      line.keys
                        ? line.keys.includes(entry.key)
                        : (!entry.isPrivate || privateOn) &&
                          entry.invoiceNo &&
                          line.content.includes(entry.invoiceNo),
                    )
                    .map((entry) => (
                      <button
                        key={entry.key}
                        className="ba-link"
                        onClick={() => openInvoice?.(entry)}
                      >
                        {entry.invoiceNo} ·{" "}
                        {formatMoney(entry.amount, entry.currency)}
                      </button>
                    ))}
              </div>
            ))}
          </div>
          {approvals.map((approval) => (
            <Review
              key={approval.toolCallId}
              approval={approval}
              entries={entries}
              chat={chat}
            />
          ))}
          {error && (
            <p className="bl-callout" data-tone="red" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
      <div className="ba-inner ba-composer">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(message);
          }}
        >
          <textarea
            aria-label="Message Billing agent"
            placeholder="Ask about billing…"
            rows={2}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void send(message);
              }
            }}
          />
          <div className="bl-between">
            <span className="bl-note">
              {busy ? "Working…" : (connection?.model ?? "Local · Read only")}
              {auto ? " · Auto-approve on" : ""}
              {privateOn ? " · Private on" : ""}
              {bank ? " · Bank details on" : ""}
            </span>
            <button
              type="button"
              aria-label="Send message"
              disabled={busy || !message.trim()}
              onClick={() => void send(message)}
            >
              <ArrowUp />
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
