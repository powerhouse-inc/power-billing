import { ChatPanel } from "@powerhousedao/reactor-browser/ai";
import { useMemo, useState } from "react";
import {
  Sparkles,
  PanelRightOpen,
  Maximize2,
  Lock,
  Info,
  Shield,
  X,
  Ellipsis,
  Building2,
  Circle,
  ChevronLeft,
} from "lucide-react";
import { OwnKeyCard } from "../agent/Controls.js";
import { useKeptChat } from "../agent/useKeptChat.js";
import { Button } from "./Primitives.js";
import {
  automatic,
  defaultModel,
  preferences,
  keyHint,
  type Connection,
  privateSpace,
  bankDetails,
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

function OwnKeyChecks({ where }: { where: string }) {
  return (
    <ul className="ba-checks">
      <li className="ba-checks__item">
        <Circle />
        On for you on this server
        <span className="ba-checks__detail">Not here</span>
      </li>
      <li className="ba-checks__item is-bad">
        <Lock />
        Your own key<span className="ba-checks__detail">{where}</span>
      </li>
    </ul>
  );
}

function Welcome({
  name,
  auto,
  privateOn,
}: {
  name?: string | null;
  auto: boolean;
  privateOn: boolean;
}) {
  return (
    <div className="ba-chat__welcome">
      <p className="ba-chat__welcome-title">
        {name ? `Hi ${name}. ` : ""}Ask about your invoices and payments.
      </p>
      <p className="ba-chat__welcome-text">
        It reads what you can see in Billing
        {privateOn ? " and your private space" : ""}.{" "}
        {auto
          ? "Auto-approve is on, so it changes records and takes the steps you ask for without asking you first."
          : "Anything that changes a record asks you first."}
      </p>
      <ul className="ba-chat__promises">
        <li className="ba-reassure">
          <Lock />
          Confidential items stay out of the chat.
        </li>
      </ul>
    </div>
  );
}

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
  const [setup, setSetup] = useState(false);
  const [auto, setAuto] = useState(() => automatic(person));
  // The person's own switches, remembered in this browser like Auto-approve.
  const [privateOn, setPrivate] = useState(() => privateSpace(person));
  const [bank, setBank] = useState(() => bankDetails(person));
  const [warning, setWarning] = useState(false);
  const [generation, setGeneration] = useState(0);
  const chat = useKeptChat(access, connection, privateOn, bank);
  // Invoice links belong to the display copy only, never to the model's history.
  const messages = useMemo(
    () =>
      chat.messages.map((message) => {
        if (message.role !== "assistant") return message;
        const parts = message.parts.map((part) => {
          if (part.type !== "text") return part;
          const links = entries
            .filter(
              (entry) =>
                (!entry.isPrivate || privateOn) &&
                entry.invoiceNo &&
                part.text.includes(entry.invoiceNo),
            )
            .map(
              (entry) =>
                "[" +
                entry.invoiceNo.replace(/[^\p{L}\p{N} .-]/gu, " ") +
                "](#billing-invoice-" +
                encodeURIComponent(entry.key) +
                ")",
            );
          // Markdown images could request third-party URLs. Only add local invoice links.
          return {
            ...part,
            text:
              part.text.replace(/!\[/g, "[") +
              (links.length ? "\n\n" + links.join(" · ") : ""),
          };
        });
        return { ...message, parts };
      }),
    [chat.messages, entries, privateOn],
  );
  function clear() {
    chat.clear();
    setGeneration((previous) => previous + 1);
  }
  function save(next: Connection | null) {
    clear();
    setWarning(!store.save(next));
    setConnection(next);
    // Removing the key ends the set-up: both disclosure switches go off.
    // A new key or model keeps what the person chose.
    if (!next) {
      setPrivate(privateSpace(person, false));
      setBank(bankDetails(person, false));
    }
    setSetup(false);
  }
  const card = visible && (
    <OwnKeyCard
      saved={
        connection
          ? { model: connection.model, hint: keyHint(connection.key) }
          : undefined
      }
      save={(key) => save({ key, model: connection?.model ?? defaultModel })}
      removeKey={() => save(null)}
      setModelId={(model) => {
        if (connection) save({ ...connection, model });
      }}
      auto={auto}
      toggleAuto={() => setAuto(automatic(person, !auto))}
      privateOn={privateOn}
      togglePrivate={() => {
        clear();
        setPrivate(privateSpace(person, !privateOn));
      }}
      bank={bank}
      toggleBank={() => {
        clear();
        setBank(bankDetails(person, !bank));
      }}
    />
  );
  const reads = (
    <>
      <span>
        <Building2 />
        {access?.billing.workspace?.organization
          ? "Reads " + access.billing.workspace.organization.name
          : access
            ? "No organization connected"
            : scopeLabel}
      </span>
      <span>
        <Lock />
        {privateOn ? "Private space on" : "Private space off"}
      </span>
      {bank && <span>Bank details on</span>}
    </>
  );
  const showSetup = full || setup || !connection;
  const toggleLabel =
    setup && !full ? "Back to the conversation" : "Open set-up";
  // Keep the stack's composer mounted across the two views and while closed.
  return (
    <aside
      hidden={!visible}
      className={full ? "ba-agent ba-full ba-chat-view" : "ba-agent ba-chat"}
      aria-label="Billing agent"
      onKeyDown={(event) => {
        if (event.key === "Escape" && setup) {
          event.stopPropagation();
          setSetup(false);
        }
      }}
    >
      <section className="ba-chat-view__main" aria-label="The conversation">
        <div
          className={
            full ? "ba-chat__head ba-chat-view__head" : "ba-chat__head"
          }
        >
          <span className="ba-chat__title">
            <Mark />
            Ask the agent
          </span>
          {full && connection && (
            <span className="ba-chat-view__ready">
              Ready{" "}
              <span className="ba-chat-view__model">{connection.model}</span>
            </span>
          )}
          <div className="ba-chat__head-end">
            {connection && (full || !setup) && (
              <Button
                kind="quiet"
                disabled={!chat.messages.length}
                onClick={clear}
              >
                Clear
              </Button>
            )}
            <Button
              kind="quiet"
              aria-label={full ? "Open beside" : "Open full view"}
              title={full ? "Open beside" : "Open full view"}
              onClick={() => {
                setSetup(false);
                onToggleFull();
              }}
            >
              {full ? (
                <>
                  <PanelRightOpen />
                  <span className="ba-chat-view__switch-label">
                    Open beside
                  </span>
                </>
              ) : (
                <Maximize2 />
              )}
            </Button>
            {(full || connection) && (
              <Button
                kind="quiet"
                className={full ? "ba-chat-view__more" : ""}
                aria-pressed={setup}
                aria-label={toggleLabel}
                title={toggleLabel}
                onClick={() => setSetup(!setup)}
              >
                <Ellipsis />
              </Button>
            )}
            <Button
              kind="quiet"
              aria-label="Close agent"
              title="Close (Esc)"
              onClick={() => {
                setSetup(false);
                onClose();
              }}
            >
              <X />
            </Button>
          </div>
        </div>
        {!full && <div className="ba-chat__reads">{reads}</div>}
        <div className="ba-chat__body">
          {warning && (
            <p role="alert" className="bl-callout">
              Storage unavailable. This change only lasts until reload.
            </p>
          )}
          {full && !connection && (
            <div className="ba-chat__state ba-chat-view__empty">
              <Lock />
              <strong>Use your own key in this browser</strong>
              <p>
                This server doesn't run the agent for you. With your own key
                from OpenRouter, it runs here in this browser, for you only.
              </p>
              <OwnKeyChecks where="Add it in Set-up" />
              <Button
                className="ba-chat-view__add-key"
                kind="primary"
                onClick={() => setSetup(true)}
              >
                Add your key
              </Button>
            </div>
          )}
          {!full && showSetup && (
            <div className="ba-chat__state">
              {!connection && <OwnKeyChecks where="Add it below" />}
              {card}
              {connection && (
                <div className="ba-key__actions">
                  <Button kind="quiet" onClick={() => setSetup(false)}>
                    <ChevronLeft />
                    Back to the conversation
                  </Button>
                </div>
              )}
            </div>
          )}
          {connection && (
            <div
              key={generation}
              className="ba-chat__held"
              hidden={!full && setup}
              onClick={(event) => {
                const target = event.target as HTMLElement;
                const link = target.tagName === "A" ? target : null;
                const href = link?.getAttribute("href");
                if (!href?.startsWith("#billing-invoice-")) return;
                event.preventDefault();
                const entry = entries.find(
                  (item) =>
                    "#billing-invoice-" + encodeURIComponent(item.key) === href,
                );
                if (entry && (!entry.isPrivate || privateOn))
                  openInvoice?.(entry);
              }}
            >
              <ChatPanel
                chat={{ ...chat, messages }}
                suggestions={roles ? suggestedAgentPrompts(roles) : []}
                emptyState={
                  <Welcome
                    name={access?.billing.workspace?.me.name}
                    auto={auto}
                    privateOn={privateOn}
                  />
                }
              />
              <div className="ba-chat__foot">
                <p className="ba-reassure">
                  {auto ? (
                    <>
                      <Info />
                      Auto-approve is on: changes run without asking. Turn it
                      off in Set-up.
                    </>
                  ) : (
                    <>
                      <Shield />
                      Anything that changes a record asks you first, the steps
                      that are yours included.
                    </>
                  )}
                </p>
              </div>
            </div>
          )}
        </div>
      </section>
      {full && (
        <aside
          className={"ba-chat-view__side" + (setup ? " is-open" : "")}
          aria-label="Set-up"
        >
          <div className="ba-chat-view__side-head">
            <strong>Set-up</strong>
            <Button
              kind="quiet"
              className="ba-chat-view__side-close"
              aria-label="Close set-up"
              onClick={() => setSetup(false)}
            >
              <X />
            </Button>
          </div>
          <div className="ba-chat-setup">
            {card}
            <section
              className="ba-chat-setup__card"
              aria-label="What the agent reads"
            >
              <strong>What the agent reads</strong>
              <div className="ba-chat-setup__reads">{reads}</div>
            </section>
          </div>
        </aside>
      )}
    </aside>
  );
}
