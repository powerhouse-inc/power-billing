import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  CircleAlert,
  ClipboardCheck,
  Clock3,
  CloudCheck,
  CloudOff,
  FilePenLine,
  FileText,
  ListChecks,
  Loader2,
  Menu,
  Monitor,
  PanelLeft,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Wallet,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { SyncIndicator, SyncTone } from "../lib/syncIndicator.js";
import { GuardedConnectDocument } from "../private/editor-guards.js";
import type { BillingEntry, BillingPage } from "../types.js";
import { BillingAssistant, Mark } from "./BillingAssistant.js";
import type { AgentRoles, Exchange } from "./BillingAssistant.js";
import { Dialog } from "./Primitives.js";
import { SearchDialog } from "./SearchDialog.js";
import type { SearchAction } from "./SearchDialog.js";

const PAGE_ICONS: Record<BillingPage | "Agent", LucideIcon> = {
  "My invoices": FileText,
  Drafts: FilePenLine,
  Outstanding: Clock3,
  Receipts: ReceiptText,
  Review: ClipboardCheck,
  Payments: Wallet,
  "Set up": ListChecks,
  Settings,
  Agent: Sparkles,
};

const SYNC_ICONS: Record<SyncTone, LucideIcon> = {
  ok: CloudCheck,
  device: Monitor,
  busy: RefreshCw,
  warn: CloudOff,
  error: CircleAlert,
};

export interface NavSection {
  title?: string;
  items: BillingPage[];
}

export function BillingShell({
  navSections,
  entries,
  counts,
  page,
  crumbTitle,
  documentTitle,
  sync,
  scopeLabel,
  chatScopeKey = scopeLabel,
  agentRoles,
  banner,
  locked = false,
  hasContributorAccess,
  hasFinanceAccess,
  canCreateDraft,
  creatingDraft,
  settingsAlert = false,
  onNavigate,
  onOpenEntry,
  onCreateDraft,
  onCloseDocument,
  view,
  children,
}: {
  navSections: readonly NavSection[];
  entries: readonly BillingEntry[];
  counts: Partial<Record<BillingPage, number>>;
  page: BillingPage;
  crumbTitle?: string;
  documentTitle?: string;
  /** The top-bar sync state, from the real connection and errors (D7). */
  sync: SyncIndicator;
  scopeLabel: string;
  /**
   * Changing it clears the agent conversation: the exact roles and the
   * private storage connection, not only the label (D2). Defaults to the label.
   */
  chatScopeKey?: string;
  /** The user's actual roles, for the agent's suggested prompts (D13). */
  agentRoles?: AgentRoles;
  /** Shown above every view and open document (sign-in or offline, B4). */
  banner?: ReactNode;
  locked?: boolean;
  hasContributorAccess: boolean;
  hasFinanceAccess: boolean;
  canCreateDraft: boolean;
  creatingDraft?: boolean;
  settingsAlert?: boolean;
  onNavigate: (dest: BillingPage) => void;
  onOpenEntry: (entry: BillingEntry) => void;
  onCreateDraft: () => void;
  onCloseDocument?: () => void;
  view: ReactNode;
  children?: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 760px)").matches
      : false,
  );
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1100px)").matches
      : false,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chat, setChat] = useState<"closed" | "dock" | "full">("closed");
  const [chatSession, setChatSession] = useState<{
    scope: string;
    history: Exchange[];
    text: string;
  }>({ scope: chatScopeKey, history: [], text: "" });
  const askButtonRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Derive scoped conversation and locked shell states during render
  const history = chatSession.scope === chatScopeKey ? chatSession.history : [];
  const text = chatSession.scope === chatScopeKey ? chatSession.text : "";
  const effectiveChat = locked ? "closed" : chat;
  const effectiveSearchOpen = !locked && searchOpen;

  const setHistory = (next: Exchange[]) =>
    setChatSession((prev) => ({
      scope: chatScopeKey,
      history: next,
      text: prev.scope === chatScopeKey ? prev.text : "",
    }));

  const setText = (next: string) =>
    setChatSession((prev) => ({
      scope: chatScopeKey,
      history: prev.scope === chatScopeKey ? prev.history : [],
      text: next,
    }));

  const hasOpenDocument =
    children !== null && children !== undefined && children !== false;
  const fullAgent =
    effectiveChat === "full" || (effectiveChat === "dock" && narrow);
  const activeNavKey: BillingPage | "Agent" | null = fullAgent
    ? "Agent"
    : hasOpenDocument
      ? null
      : page;
  const CurrentIcon = PAGE_ICONS[fullAgent ? "Agent" : page];
  const isCollapsedDesktop = !mobile && collapsed;

  function closeChat() {
    setChat("closed");
    requestAnimationFrame(() => askButtonRef.current?.focus());
  }

  function go(dest: BillingPage | "Agent") {
    setDrawerOpen(false);
    if (dest === "Agent") {
      if (!locked) setChat("full");
      return;
    }
    if (fullAgent) setChat("closed");
    onNavigate(dest);
    scrollRef.current?.scrollTo(0, 0);
  }

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const smallMq = window.matchMedia("(max-width: 760px)");
    const compactMq = window.matchMedia("(max-width: 1100px)");
    const measure = () => {
      setMobile(smallMq.matches);
      setNarrow(compactMq.matches);
      setDrawerOpen(false);
    };
    smallMq.addEventListener("change", measure);
    compactMq.addEventListener("change", measure);
    return () => {
      smallMq.removeEventListener("change", measure);
      compactMq.removeEventListener("change", measure);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !locked) {
        e.preventDefault();
        setSearchOpen(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        if (mobile) setDrawerOpen((v) => !v);
        else setCollapsed((v) => !v);
      } else if (e.key === "Escape" && effectiveChat !== "closed") {
        closeChat();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [effectiveChat, mobile, locked]);

  const allNavPages = navSections.flatMap((s) => s.items);
  const searchActions: SearchAction[] = [
    ...(canCreateDraft
      ? [{ id: "new-invoice", label: "New invoice", run: onCreateDraft }]
      : []),
    ...allNavPages.map((dest) => ({
      id: `nav-${dest}`,
      label: `Open ${dest}`,
      run: () => go(dest),
    })),
    ...(!locked
      ? [{ id: "nav-agent", label: "Open Agent", run: () => go("Agent") }]
      : []),
    { id: "nav-settings", label: "Open Settings", run: () => go("Settings") },
  ];

  function renderNavItem(name: BillingPage | "Agent") {
    const Icon = PAGE_ICONS[name];
    const count = name === "Agent" ? undefined : counts[name];
    const hasAlert = name === "Settings" && settingsAlert;
    const description = hasAlert
      ? "Policy request waiting for confirmation"
      : count !== undefined
        ? `${count} invoices`
        : undefined;
    return (
      <button
        type="button"
        key={name}
        className={hasAlert ? "bl-nav bl-nav-has-alert" : "bl-nav"}
        aria-label={name}
        aria-description={description}
        title={
          hasAlert ? "Settings — Policy request waiting for confirmation" : name
        }
        aria-current={name === activeNavKey ? "page" : undefined}
        onClick={() => go(name)}
      >
        <Icon aria-hidden="true" />
        <span>{name}</span>
        {hasAlert ? (
          <span className="bl-nav-alert" aria-hidden="true">
            1
          </span>
        ) : count !== undefined ? (
          <small aria-hidden="true">{count}</small>
        ) : null}
      </button>
    );
  }

  const sidebarContent = (
    <>
      {navSections.map((section, idx) => (
        <nav
          key={section.title ?? `section-${idx}`}
          aria-label={section.title ?? "Billing pages"}
        >
          {section.title ? (
            <div className="ba-nav-section">{section.title}</div>
          ) : null}
          {section.items.map((item) => renderNavItem(item))}
        </nav>
      ))}
      <div className="ba-foot">
        {!locked ? renderNavItem("Agent") : null}
        {renderNavItem("Settings")}
      </div>
    </>
  );

  const showAgent = effectiveChat !== "closed";
  const collapseLabel = isCollapsedDesktop
    ? "Expand Billing sidebar"
    : "Collapse Billing sidebar";
  const SyncIcon = SYNC_ICONS[sync.tone];
  const isMac =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

  return (
    <div
      className={
        "bl-shell" +
        (isCollapsedDesktop ? " ba-collapsed" : "") +
        (fullAgent ? " ba-agent-page" : "")
      }
    >
      {!mobile ? (
        <aside className="ba-side" aria-label="Billing sidebar">
          <div className="ba-brand">
            <strong>Billing</strong>
            <button
              type="button"
              title={collapseLabel}
              aria-label={collapseLabel}
              aria-expanded={!isCollapsedDesktop}
              onClick={() => setCollapsed((v) => !v)}
            >
              <PanelLeft aria-hidden="true" />
            </button>
          </div>
          {sidebarContent}
        </aside>
      ) : null}

      {mobile && drawerOpen ? (
        <Dialog title="Billing" close={() => setDrawerOpen(false)}>
          <div className="ba-drawer">
            <div className="ba-side">{sidebarContent}</div>
          </div>
        </Dialog>
      ) : null}

      <div className="ba-body">
        <header className="ba-bar">
          <div className="ba-crumb bl-row">
            {mobile ? (
              <button
                type="button"
                aria-label="Open menu"
                onClick={() => setDrawerOpen(true)}
              >
                <Menu aria-hidden="true" />
              </button>
            ) : !fullAgent && hasOpenDocument ? null : (
              <CurrentIcon aria-hidden="true" />
            )}
            {fullAgent ? (
              <span>Agent</span>
            ) : hasOpenDocument ? (
              <>
                <button
                  type="button"
                  className="ba-crumb-link"
                  onClick={() =>
                    onCloseDocument ? onCloseDocument() : go(page)
                  }
                >
                  {!mobile ? <CurrentIcon aria-hidden="true" /> : null}
                  <span>{crumbTitle ?? page}</span>
                </button>
                <span className="ba-crumb-sep" aria-hidden="true">
                  /
                </span>
                <span
                  className="ba-crumb-doc"
                  title={documentTitle ?? "Document"}
                >
                  {documentTitle ?? "Document"}
                </span>
              </>
            ) : (
              <span>{crumbTitle ?? page}</span>
            )}
          </div>

          {!locked ? (
            <button
              type="button"
              className="ba-search"
              aria-label="Search Billing"
              aria-haspopup="dialog"
              aria-keyshortcuts="Control+k Meta+k"
              onClick={() => setSearchOpen(true)}
            >
              <Search aria-hidden="true" />
              <span aria-hidden="true">
                {hasFinanceAccess && !hasContributorAccess
                  ? "Search invoices, contributors…"
                  : "Search invoices, organizations…"}
              </span>
              <kbd aria-hidden="true">{isMac ? "⌘" : "Ctrl"}</kbd>
              <kbd aria-hidden="true">K</kbd>
            </button>
          ) : (
            <span aria-hidden="true" />
          )}

          <div className="ba-actions">
            {canCreateDraft ? (
              <button
                type="button"
                className="ba-create"
                title="New invoice"
                aria-label="New invoice"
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
                <span>{creatingDraft ? "Creating…" : "New invoice"}</span>
              </button>
            ) : null}
            {!locked ? (
              <span
                className="ba-sync"
                data-tone={sync.tone}
                title={sync.detail}
              >
                <SyncIcon aria-hidden="true" />
                <span>{sync.label}</span>
                <span className="bl-sr-only">. {sync.detail}</span>
              </span>
            ) : null}
            {!locked ? (
              <button
                type="button"
                className="ba-ask"
                aria-label="Ask the agent"
                title="Ask the agent"
                ref={askButtonRef}
                aria-expanded={showAgent}
                onClick={() => (showAgent ? closeChat() : setChat("dock"))}
              >
                <Mark />
                <span>Ask the agent</span>
              </button>
            ) : null}
          </div>
        </header>

        <div className="ba-panes">
          <div className="ba-scroll" ref={scrollRef} hidden={fullAgent}>
            {banner ? <div className="bl-shell-banner">{banner}</div> : null}
            {hasOpenDocument ? (
              <div className="bl-drive-document">
                <GuardedConnectDocument>{children}</GuardedConnectDocument>
              </div>
            ) : (
              <section className="bl-content">{view}</section>
            )}
          </div>
          {showAgent ? (
            <BillingAssistant
              entries={entries}
              scopeLabel={scopeLabel}
              hasContributorAccess={hasContributorAccess}
              hasFinanceAccess={hasFinanceAccess}
              roles={agentRoles}
              open={(entry) => {
                if (fullAgent) setChat("closed");
                onOpenEntry(entry);
              }}
              full={fullAgent}
              onToggleFull={() => setChat(fullAgent ? "dock" : "full")}
              onClose={closeChat}
              history={history}
              onUpdateHistory={setHistory}
              text={text}
              onWriteText={setText}
            />
          ) : null}
        </div>
      </div>

      {effectiveSearchOpen ? (
        <SearchDialog
          entries={entries}
          isFinanceView={hasFinanceAccess && !hasContributorAccess}
          open={(entry) => {
            if (fullAgent) setChat("closed");
            onOpenEntry(entry);
          }}
          actions={searchActions}
          close={() => setSearchOpen(false)}
        />
      ) : null}
    </div>
  );
}
