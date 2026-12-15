import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  PanelLeft,
  FileText,
  FilePenLine,
  Clock3,
  ReceiptText,
  ClipboardCheck,
  Wallet,
  Settings,
  Sparkles,
  Globe,
  SquarePlus,
  Search,
  Maximize2,
  Minimize2,
  Plus,
  CloudCheck,
  Monitor,
  Menu,
  ChevronRight,
  PanelsTopLeft,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button, Dialog, Segment } from "./components.js";
import { Assistant, Mark, SearchDialog } from "./assistant.js";
import type { Exchange } from "./assistant.js";
import type { Entry } from "./screens.js";

// Only the design browser owns this rail. Connect supplies it when deployed.
const apps = [
  ["PH Atelier", ""],
  ["Vault workflows", "assets/workflows.svg"],
  ["Power BD", "assets/power-bd.svg"],
  ["PH Knowledge", "assets/vault.png"],
  ["Billing", "app-icon.svg"],
];
function Tile({ index }: { index: number }) {
  const [, src] = apps[index];
  return src ? (
    <img alt="" src={src} width="32" height="32" />
  ) : (
    <span className="ba-atelier" aria-hidden>
      <PanelsTopLeft />
    </span>
  );
}
export type Preview = {
  expanded: boolean;
  expand: (state: boolean) => void;
  mode: string;
  theme: (value: string) => void;
};
type RailProps = Pick<Preview, "mode" | "theme"> & {
  finance: boolean;
  home: () => void;
};
function Rail({ finance, home, theme, mode }: RailProps) {
  const [panel, set] = useState("");
  const close = () => set("");
  const profile = finance ? "Jeroen Maas" : "Alice Chen";
  function launch(name: string) {
    if (name === "Billing") {
      close();
      home();
    } else set(name);
  }
  return (
    <nav className="ba-rail" aria-label="Connect">
      {apps.map(([name], index) => (
        <button
          key={name}
          title={name}
          aria-label={name}
          aria-current={name === "Billing" ? "page" : undefined}
          onClick={() => launch(name)}
        >
          <Tile index={index} />
        </button>
      ))}
      <button
        title="Create New Drive"
        aria-label="Create New Drive"
        onClick={() => set("Create New Drive")}
      >
        <SquarePlus />
      </button>
      <div />
      <button
        title="Connect home"
        aria-label="Connect home"
        onClick={() => set("Connect home")}
      >
        <Globe />
      </button>
      <button
        title={profile}
        aria-label={profile + " · Renown profile"}
        onClick={() => set("Renown profile")}
      >
        <span className="ba-avatar" data-initials={finance ? "JM" : "AC"} />
      </button>
      <button
        title="Connect settings"
        aria-label="Connect settings"
        onClick={() => set("Connect settings")}
      >
        <Settings />
      </button>
      {panel && (
        <Dialog title={panel} close={close}>
          <div className="bl-stack">
            {panel === "Connect home" ? (
              apps.map(([name], index) => (
                <button
                  key={name}
                  className="ba-launch"
                  onClick={() => launch(name)}
                >
                  <Tile index={index} />
                  {name}
                  <ChevronRight />
                </button>
              ))
            ) : panel === "Renown profile" ? (
              <>
                <h3>{profile}</h3>
                <p>
                  {finance ? "Finance admin · Forma Studio" : "Contributor"} ·
                  Preview identity
                </p>
              </>
            ) : panel === "Connect settings" ? (
              <>
                <h3>Appearance</h3>
                <Segment
                  label="Connect appearance"
                  value={mode}
                  items={["System", "Light", "Dark"]}
                  change={theme}
                />
              </>
            ) : (
              <>
                <p>
                  {panel === "Create New Drive"
                    ? "New drives are created in Connect."
                    : panel + " is another app in Connect."}{" "}
                  This offline preview includes Billing only.
                </p>
                <Button onClick={close}>Back to Billing</Button>
              </>
            )}
          </div>
        </Dialog>
      )}
    </nav>
  );
}
const icons: Record<string, LucideIcon> = {
  "My invoices": FileText,
  Drafts: FilePenLine,
  Outstanding: Clock3,
  Receipts: ReceiptText,
  Review: ClipboardCheck,
  Payments: Wallet,
  Settings,
  Agent: Sparkles,
};
const small = matchMedia("(max-width: 760px)");
const compact = matchMedia("(max-width: 1100px)");
type Props = Preview & {
  finance: boolean;
  locked?: boolean;
  personal: boolean;
  entries: Entry[];
  counts: Partial<Record<string, number>>;
  page: string;
  navigate: (dest: string) => void;
  open: (entry: Entry) => void;
  create: () => void;
  children: ReactNode;
};
export function BillingShell({
  entries,
  finance,
  locked,
  personal,
  page,
  navigate,
  open,
  create,
  children,
  expanded,
  expand,
  ...preview
}: Props) {
  const [collapsed, collapse] = useState(false);
  const [mobile, phone] = useState(small.matches);
  const [narrow, resize] = useState(compact.matches);
  const [drawer, menu] = useState(false);
  const [search, find] = useState(false);
  const [chat, talk] = useState<"closed" | "dock" | "full">("closed");
  const [history, update] = useState<Exchange[]>([]);
  const [text, write] = useState("");
  const askButton = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const full = chat === "full" || (chat === "dock" && narrow);
  const here = full ? "Agent" : page;
  const Current = icons[here];
  const active = locked
    ? []
    : finance
      ? ["Review", "Payments"]
      : ["My invoices", "Drafts", "Outstanding", "Receipts"];
  const choices = locked ? ["Settings"] : [...active, "Agent", "Settings"];
  const rail = !mobile && collapsed;
  function closeChat() {
    talk("closed");
    requestAnimationFrame(() => askButton.current?.focus());
  }
  function go(dest: string) {
    menu(false);
    if (dest === "Agent") {
      talk("full");
      return;
    }
    if (full) talk("closed");
    navigate(dest);
    scroll.current?.scrollTo(0, 0);
  }
  useEffect(() => {
    const measure = () => {
      phone(small.matches);
      resize(compact.matches);
      menu(false);
    };
    small.addEventListener("change", measure);
    compact.addEventListener("change", measure);
    return () => {
      small.removeEventListener("change", measure);
      compact.removeEventListener("change", measure);
    };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !locked) {
        e.preventDefault();
        find(true);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        if (mobile) menu(true);
        else collapse((v) => !v);
      }
      if (e.key === "Escape") {
        if (chat !== "closed") closeChat();
        else if (expanded) expand(false);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [chat, mobile, expanded, expand, locked]);
  function navItem(name: string) {
    const Icon = icons[name];
    const count = preview.counts[name];
    return (
      <button
        key={name}
        className="bl-nav"
        aria-label={name}
        aria-description={count !== undefined ? count + " invoices" : undefined}
        title={name}
        aria-current={name === here ? "page" : undefined}
        onClick={() => go(name)}
      >
        <Icon />
        <span>{name}</span>
        {count !== undefined && <small aria-hidden data-count={count} />}
      </button>
    );
  }
  const places = (
    <>
      <nav aria-label="Billing pages">{active.map(navItem)}</nav>
      <div className="ba-foot">
        {!locked && navItem("Agent")}
        {navItem("Settings")}
      </div>
    </>
  );
  const switcher = (
    <Rail
      finance={finance}
      mode={preview.mode}
      theme={preview.theme}
      home={() => go(active[0] ?? "Settings")}
    />
  );
  const actions = choices.map((name) => ({
    label: "Open " + name,
    run: () => go(name),
  }));
  if (!finance) actions.unshift({ label: "New invoice", run: create });
  const showAgent = chat !== "closed";
  const title = expanded ? "Exit full view" : "Full view";
  const collapseLabel = rail
    ? "Expand Billing sidebar"
    : "Collapse Billing sidebar";
  const sync = personal || finance ? "Up to date" : "Device only";
  return (
    <div
      className={
        "ds-app" +
        (rail ? " ba-collapsed" : "") +
        (full ? " ba-agent-page" : "")
      }
    >
      {!mobile && switcher}
      {!mobile && (
        <aside className="ba-side" aria-label="Billing sidebar">
          <div className="ba-brand">
            <img src="app-icon.svg" alt="" width="24" height="24" />
            <strong>Billing</strong>
            <button
              title={collapseLabel}
              aria-label={collapseLabel}
              aria-expanded={!rail}
              onClick={() => collapse(!collapsed)}
            >
              <PanelLeft />
            </button>
          </div>
          {places}
        </aside>
      )}
      {mobile && drawer && (
        <Dialog title="Billing" close={() => menu(false)}>
          <div className="ba-drawer">
            {switcher}
            <div className="ba-side">{places}</div>
          </div>
        </Dialog>
      )}
      <div className="ba-body">
        <header className="ba-bar">
          <div className="ba-crumb bl-row">
            {mobile ? (
              <button aria-label="Open menu" onClick={() => menu(true)}>
                <Menu />
              </button>
            ) : (
              <Current />
            )}
            <span>{here}</span>
          </div>
          {!locked && (
            <button
              className="ba-search"
              aria-label="Search Billing"
              aria-haspopup="dialog"
              aria-keyshortcuts="Control+k Meta+k"
              onClick={() => find(true)}
            >
              <Search />
              <span
                aria-hidden
                data-hint={
                  finance
                    ? "Search invoices, contributors…"
                    : "Search invoices, organizations…"
                }
              />
              <kbd
                aria-hidden
                data-hint={
                  /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"
                }
              />
              <kbd aria-hidden data-hint="K" />
            </button>
          )}
          <div className="ba-actions">
            {!finance && (
              <button
                className="ba-create"
                title="New invoice"
                aria-label="New invoice"
                onClick={create}
              >
                <Plus />
                <span>New invoice</span>
              </button>
            )}
            {!locked && (
              <span className="ba-sync">
                {personal || finance ? <CloudCheck /> : <Monitor />}
                {sync}
              </span>
            )}
            {!locked && (
              <button
                className="ba-ask"
                aria-label="Ask the agent"
                title="Ask the agent"
                ref={askButton}
                aria-expanded={showAgent}
                onClick={() => (showAgent ? closeChat() : talk("dock"))}
              >
                <Mark />
                <span>Ask the agent</span>
              </button>
            )}
            <button
              title={title}
              aria-label={title}
              onClick={() => expand(!expanded)}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </button>
          </div>
        </header>
        <div className="ba-panes">
          <div className="ba-scroll" ref={scroll} hidden={full}>
            {children}
          </div>
          {showAgent && (
            <Assistant
              entries={entries}
              open={open}
              finance={finance}
              full={full}
              change={() => talk(full ? "dock" : "full")}
              close={closeChat}
              history={history}
              update={update}
              text={text}
              write={write}
            />
          )}
        </div>
      </div>
      {search && (
        <SearchDialog
          entries={entries}
          finance={finance}
          open={open}
          actions={actions}
          close={() => find(false)}
        />
      )}
    </div>
  );
}
