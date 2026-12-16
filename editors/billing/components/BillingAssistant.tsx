import { useEffect, useMemo, useRef } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  ChevronRight,
  FileText,
  LockKeyhole,
  Maximize2,
  PanelRightOpen,
  Sparkles,
  SquarePen,
  X,
} from "lucide-react";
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

export function BillingAssistant({
  entries,
  scopeLabel,
  hasContributorAccess,
  hasFinanceAccess,
  roles = {
    isContributor: hasContributorAccess,
    isReviewer: hasFinanceAccess,
    isPayments: hasFinanceAccess,
    isFormerMember: false,
  },
  open,
  full,
  onToggleFull,
  onClose,
  history,
  onUpdateHistory,
  text,
  onWriteText,
}: {
  entries: readonly BillingEntry[];
  scopeLabel: string;
  hasContributorAccess: boolean;
  hasFinanceAccess: boolean;
  /** The user's actual roles; defaults from the two access flags. */
  roles?: AgentRoles;
  open: (item: BillingEntry) => void;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
  history: readonly Exchange[];
  onUpdateHistory: (next: Exchange[]) => void;
  text: string;
  onWriteText: (value: string) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, [full]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [history]);

  const entryByKey = useMemo(() => {
    const map = new Map<string, BillingEntry>();
    for (const entry of entries) {
      map.set(entry.key, entry);
    }
    return map;
  }, [entries]);

  const prompts = suggestedAgentPrompts(roles);

  function send(message: string) {
    const clean = message.trim();
    if (!clean) return;
    const reply = answerBillingQuestion(clean, entries, hasFinanceAccess);
    onUpdateHistory([...history, reply]);
    onWriteText("");
    inputRef.current?.focus();
  }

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
          type="button"
          aria-label="New conversation"
          title="New conversation"
          onClick={() => {
            onUpdateHistory([]);
            onWriteText("");
            inputRef.current?.focus();
          }}
        >
          <SquarePen />
        </button>
        <button
          type="button"
          aria-label={full ? "Dock agent" : "Expand agent"}
          title={full ? "Dock agent" : "Expand agent"}
          onClick={onToggleFull}
        >
          {full ? <PanelRightOpen /> : <Maximize2 />}
        </button>
        <button
          type="button"
          aria-label="Close agent"
          title="Close agent"
          onClick={onClose}
        >
          <X />
        </button>
      </div>
      <div className="ba-chat-body" ref={bodyRef}>
        <div className="ba-inner">
          <p className="bl-note">{scopeLabel}</p>
          {history.length === 0 && (
            <>
              <h2>
                {hasFinanceAccess && !hasContributorAccess
                  ? "What needs your attention?"
                  : "How can I help with billing?"}
              </h2>
              <p className="bl-muted">
                {hasFinanceAccess && !hasContributorAccess
                  ? "Check authorized submissions and upcoming payments."
                  : "Find an invoice, check totals by currency, or review payment status."}
              </p>
              <div className="ba-prompts">
                {prompts.map((q) => (
                  <button type="button" key={q} onClick={() => send(q)}>
                    {q}
                    <ArrowUpRight aria-hidden />
                  </button>
                ))}
              </div>
            </>
          )}
          <div role="log" aria-label="Conversation">
            {history.map(({ id, question, answer, entryKeys }) => (
              <div className="ba-turn" key={id}>
                <p>{question}</p>
                <div className="bl-row">
                  <Mark />
                  Billing agent
                </div>
                <p>{answer}</p>
                {entryKeys.map((entryKey) => {
                  const entry = entryByKey.get(entryKey);
                  if (!entry) return null;
                  return (
                    <button
                      type="button"
                      className="ba-link"
                      key={entryKey}
                      onClick={() => open(entry)}
                    >
                      {entry.isPrivate ? (
                        <LockKeyhole aria-hidden="true" />
                      ) : (
                        <FileText aria-hidden="true" />
                      )}
                      <span>
                        {entry.invoiceNo}
                        <small>
                          {
                            getStageMeta(
                              entry.status,
                              isFinalRejection(entry),
                            )[0]
                          }{" "}
                          ·{" "}
                          {entry.scope !== "contributor"
                            ? entry.contributorName
                            : entry.organizationName}
                        </small>
                      </span>
                      <b className="bl-money">
                        {formatMoney(entry.amount, entry.currency)}
                      </b>
                      <ChevronRight aria-hidden="true" />
                    </button>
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
            ref={inputRef}
            aria-label="Message Billing agent"
            placeholder="Ask about your invoices…"
            rows={2}
            value={text}
            onChange={(e) => onWriteText(e.target.value)}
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
            <span className="bl-note">Local assistant · Read only</span>
            <button
              type="submit"
              aria-label="Send message"
              disabled={!text.trim()}
            >
              <ArrowUp aria-hidden />
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
