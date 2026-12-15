import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ClipboardCheck,
  Clock3,
  CloudCheck,
  FilePenLine,
  FileText,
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
import type { BillingEntry, BillingPage } from "../types.js";
import { BillingAssistant, Mark } from "./BillingAssistant.js";
import type { Exchange } from "./BillingAssistant.js";
import { BillingIcon } from "./BillingIcon.js";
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
  Settings,
  Agent: Sparkles,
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
  sourceLabel,
  scopeLabel,
  hasContributorAccess,
  hasFinanceAccess,
  canCreateDraft,
  creatingDraft,
  refreshing,
  onNavigate,
  onOpenEntry,
  onCreateDraft,
  onRefresh,
  children,
}: {
  navSections: readonly NavSection[];
  entries: readonly BillingEntry[];
  counts: Partial<Record<BillingPage, number>>;
  page: BillingPage;
  crumbTitle?: string;
  sourceLabel: string;
  scopeLabel: string;
  hasContributorAccess: boolean;
  hasFinanceAccess: boolean;
  canCreateDraft: boolean;
  creatingDraft?: boolean;
  refreshing?: boolean;
  onNavigate: (dest: BillingPage) => void;
  onOpenEntry: (entry: BillingEntry) => void;
  onCreateDraft: () => void;
  onRefresh: () => void;
  children: ReactNode;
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
  }>({ scope: scopeLabel, history: [], text: "" });
  const askButtonRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Derive scoped conversation state without synchronous setState in an effect
  const history = chatSession.scope === scopeLabel ? chatSession.history : [];
  const text = chatSession.scope === scopeLabel ? chatSession.text : "";

  const setHistory = (next: Exchange[]) =>
    setChatSession((prev) => ({
      scope: scopeLabel,
      history: next,
      text: prev.scope === scopeLabel ? prev.text : "",
    }));

  const setText = (next: string) =>
    setChatSession((prev) => ({
      scope: scopeLabel,
      history: prev.scope === scopeLabel ? prev.history : [],
      text: next,
    }));

  const fullAgent = chat === "full" || (chat === "dock" && narrow);
  const activeNavKey: BillingPage | "Agent" = fullAgent ? "Agent" : page;
  const CurrentIcon = PAGE_ICONS[activeNavKey];
  const isCollapsedDesktop = !mobile && collapsed;

  function closeChat() {
    setChat("closed");
    requestAnimationFrame(() => askButtonRef.current?.focus());
  }

  function go(dest: BillingPage | "Agent") {
    setDrawerOpen(false);
    if (dest === "Agent") {
      setChat("full");
      return;
    }
    if (fullAgent) setChat("closed");
    onNavigate(dest);
    scrollRef.current?.scrollTo(0, 0);
  }

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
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
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        if (mobile) setDrawerOpen((v) => !v);
        else setCollapsed((v) => !v);
      } else if (e.key === "Escape" && chat !== "closed") {
        closeChat();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chat, mobile]);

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
    { id: "nav-agent", label: "Open Agent", run: () => go("Agent") },
    { id: "nav-settings", label: "Open Settings", run: () => go("Settings") },
  ];

  function renderNavItem(name: BillingPage | "Agent") {
    const Icon = PAGE_ICONS[name];
    const count = name === "Agent" ? undefined : counts[name];
    return (
      <button
        type="button"
        key={name}
        className="bl-nav"
        aria-label={name}
        aria-description={
          count !== undefined ? `${count} invoices` : undefined
        }
        title={name}
        aria-current={name === activeNavKey ? "page" : undefined}
        onClick={() => go(name)}
      >
        <Icon aria-hidden />
        <span>{name}</span>
        {count !== undefined ? <small aria-hidden="true">{count}</small> : null}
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
          {section.title && (
            <div className="ba-nav-section">{section.title}</div>
          )}
          {section.items.map((item) => renderNavItem(item))}
        </nav>
      ))}
      <div className="ba-foot">
        {renderNavItem("Agent")}
        {renderNavItem("Settings")}
      </div>
    </>
  );

  const showAgent = chat !== "closed";
  const collapseLabel = isCollapsedDesktop
    ? "Expand Billing sidebar"
    : "Collapse Billing sidebar";
  const isCloudSource =
    sourceLabel.toLowerCase().includes("switchboard") ||
    sourceLabel.toLowerCase().includes("cloud") ||
    sourceLabel.toLowerCase().includes("synced");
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
      {!mobile && (
        <aside className="ba-side" aria-label="Billing sidebar">
          <div className="ba-brand">
            <BillingIcon size={24} className="ba-brand-icon" />
            <strong>Billing</strong>
            <button
              type="button"
              title={collapseLabel}
              aria-label={collapseLabel}
              aria-expanded={!isCollapsedDesktop}
              onClick={() => setCollapsed((v) => !v)}
            >
              <PanelLeft aria-hidden />
            </button>
          </div>
          {sidebarContent}
        </aside>
      )}

      {mobile && drawerOpen && (
        <Dialog title="Billing" close={() => setDrawerOpen(false)}>
          <div className="ba-drawer">
            <div className="ba-side">{sidebarContent}</div>
          </div>
        </Dialog>
      )}

      <div className="ba-body">
        <header className="ba-bar">
          <div className="ba-crumb bl-row">
            {mobile ? (
              <button
                type="button"
                aria-label="Open menu"
                onClick={() => setDrawerOpen(true)}
              >
                <Menu aria-hidden />
              </button>
            ) : (
              <CurrentIcon aria-hidden />
            )}
            <span>{fullAgent ? "Agent" : (crumbTitle ?? page)}</span>
          </div>

          <button
            type="button"
            className="ba-search"
            aria-label="Search Billing"
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+k Meta+k"
            onClick={() => setSearchOpen(true)}
          >
            <Search aria-hidden />
            <span aria-hidden>
              {hasFinanceAccess && !hasContributorAccess
                ? "Search invoices, contributors…"
                : "Search invoices, organizations…"}
            </span>
            <kbd aria-hidden>{isMac ? "⌘" : "Ctrl"}</kbd>
            <kbd aria-hidden>K</kbd>
          </button>

          <div className="ba-actions">
            {canCreateDraft && (
              <button
                type="button"
                className="ba-create"
                title="New invoice"
                aria-label="New invoice"
                disabled={creatingDraft}
                onClick={onCreateDraft}
              >
                <Plus aria-hidden />
                <span>{creatingDraft ? "Creating…" : "New invoice"}</span>
              </button>
            )}
            <span className="ba-sync" title={sourceLabel}>
              {isCloudSource ? (
                <CloudCheck aria-hidden />
              ) : (
                <Monitor aria-hidden />
              )}
              <span>{sourceLabel}</span>
            </span>
            <button
              type="button"
              title="Refresh workspace"
              aria-label="Refresh workspace"
              disabled={refreshing}
              onClick={onRefresh}
            >
              <span className={refreshing ? "bl-spin" : undefined} aria-hidden="true">
                <RefreshCw aria-hidden="true" />
              </span>
            </button>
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
          </div>
        </header>

        <div className="ba-panes">
          <div className="ba-scroll" ref={scrollRef} hidden={fullAgent}>
            {children}
          </div>
          {showAgent && (
            <BillingAssistant
              entries={entries}
              scopeLabel={scopeLabel}
              hasContributorAccess={hasContributorAccess}
              hasFinanceAccess={hasFinanceAccess}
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
          )}
        </div>
      </div>

      {searchOpen && (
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
      )}
    </div>
  );
}
