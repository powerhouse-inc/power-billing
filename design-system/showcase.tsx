import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef } from "react";
import {
  Sun,
  Moon,
  Monitor,
  UserRound,
  ShieldCheck,
  ListChecks,
  Landmark,
  RotateCcw,
  Copy,
  Check,
  LockKeyhole,
  FileText,
  CloudCheck,
  CheckCircle2,
  CircleAlert,
  Send,
  Search,
  Settings2,
  Wallet,
  Plus,
  ChevronRight,
  Clock3,
  ReceiptText,
  ArrowRight,
} from "lucide-react";
import { Screens, originals } from "./screens.js";
import { Button, Status, Segment, Dialog } from "./components.js";
import { stages } from "./vocabulary.js";
import type { Stage } from "./vocabulary.js";

const pages = ["Screens", "Foundations", "Components", "Guidance"];
const modes = [
  ["System", Monitor],
  ["Light", Sun],
  ["Dark", Moon],
] as const;
const palettes = [
  [
    "Interface",
    "canvas surface rail soft text muted line field primary on-primary link selected ring hover",
  ],
  [
    "Invoice states",
    "slate slate-bg blue blue-bg purple-ink purple-bg green green-bg amber amber-bg red red-bg",
  ],
  [
    "Powerhouse accents",
    "progress success warning destructive purple cyan violet",
  ],
  ["Summary artwork", "tint tint-end wave"],
];
function Palette({ theme }: { theme: string }) {
  const ref = useRef<HTMLElement>(null);
  const [colors, set] = useState<Record<string, string>>({});
  const [copied, mark] = useState("");
  useEffect(() => {
    const style = getComputedStyle(ref.current!);
    set(
      Object.fromEntries(
        palettes.flatMap(([, keys]) =>
          keys.split(" ").map((key) => [
            key,
            style
              .getPropertyValue("--bl-" + key)
              .trim()
              .toUpperCase(),
          ]),
        ),
      ),
    );
  }, []);
  async function copy(key: string) {
    try {
      await navigator.clipboard.writeText(colors[key]);
      mark(key);
      setTimeout(() => mark(""), 1600);
    } catch {
      window.prompt("Copy color", colors[key]);
    }
  }
  return (
    <section
      ref={ref}
      data-theme={theme}
      className="bl-panel ds-palette bl-stack"
    >
      <h2>{theme === "light" ? "Light" : "Dark"}</h2>
      {palettes.map(([title, keys]) => (
        <div key={title}>
          <h3>{title}</h3>
          <div className="ds-swatches">
            {keys.split(" ").map((key) => (
              <button
                key={key}
                title={"Copy " + colors[key]}
                onClick={() => void copy(key)}
              >
                <i style={{ background: "var(--bl-" + key + ")" }} />
                <span>
                  --bl-{key}
                  <code>{colors[key]}</code>
                </span>
                {copied === key ? <Check /> : <Copy />}
              </button>
            ))}
          </div>
        </div>
      ))}
      <span className="sr" role="status">
        {copied && "Copied " + colors[copied]}
      </span>
    </section>
  );
}
function Foundations() {
  return (
    <div className="ds-doc bl-stack">
      <h1>Foundations</h1>
      <p>
        Billing pairs Connect’s neutral surfaces with Powerhouse status colors.
        Select a swatch to copy its hex value.
      </p>
      <div className="ds-two">
        <Palette theme="light" />
        <Palette theme="dark" />
      </div>
      <div className="bl-panel bl-stack">
        <h2>Inter Variable</h2>
        {[
          "display",
          "heading",
          "title",
          "lead",
          "body",
          "small",
          "caption",
        ].map((token, i) => (
          <div key={token} className="bl-between ds-sample">
            <span
              style={{
                fontSize: "var(--bl-" + token + ")",
                fontWeight: i < 3 ? 640 : 450,
              }}
            >
              {
                [
                  "$8,450.00",
                  "My invoices",
                  "Payment details",
                  "Submit for payment",
                  "December design sprint",
                  "Only you can see this draft.",
                  "15 Dec 2026",
                ][i]
              }
            </span>
            <code>
              {token} · {[32, 28, 20, 16, 14, 13, 12][i]} px
            </code>
          </div>
        ))}
        <p>
          Use tabular figures for amounts and right-align comparable values.
          Show the currency once per column or beside every amount in a mixed
          list.
        </p>
      </div>
      <div className="ds-two">
        <div className="bl-panel bl-stack">
          <h2>Spacing</h2>
          {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((i) => (
            <div key={i} className="bl-row">
              <code>--bl-{i}</code>
              <i className="ds-size" style={{ width: 4 * i }} />
              {4 * i} px
            </div>
          ))}
        </div>
        <div className="bl-panel bl-stack">
          <h2>Shape and depth</h2>
          <p>
            Use low contrast dividers for related rows. Reserve shadows for the
            preview frame and dialogs.
          </p>
          {["radius-sm", "radius", "radius-lg"].map((r, i) => (
            <div
              key={r}
              className="ds-shape"
              style={{ borderRadius: "var(--bl-" + r + ")" }}
            >
              {["Inline detail", "Control", "Panel"][i]} · {[6, 10, 16][i]} px
            </div>
          ))}
          <h2>Motion</h2>
          <p>
            Controls respond in 140 ms. Dialogs enter in 200 ms. Reduced motion
            removes both effects.
          </p>
        </div>
      </div>
      <div className="bl-panel bl-stack">
        <h2>Billing mark</h2>
        <div className="bl-row">
          <img src="app-icon.svg" width="56" alt="Billing receipt mark" />{" "}
          <b>Billing</b>
        </div>
        <p>
          The 512 × 512 receipt tile has the same 68-unit corners and charcoal
          background as Power BD. Its blue arrow marks an outgoing invoice. Keep
          the tile square and leave the internal padding intact.
        </p>
        <a download href="app-icon.svg">
          Download SVG
        </a>
        <a href="app-icon.png" download>
          Download 512 px PNG
        </a>
        <a href="app-icon-128.png" download>
          Download 128 px PNG
        </a>
      </div>
    </div>
  );
}
function Kit({ theme }: { theme: string }) {
  const [dialog, open] = useState(false);
  const [choice, select] = useState("All");
  const [value, set] = useState("3250.00");
  const invalid = !/^\d{1,7}(\.\d{1,2})?$/.test(value) || Number(value) <= 0;
  return (
    <section className="bl-panel bl-stack ds-kit" data-theme={theme}>
      <h2>{theme === "light" ? "Light" : "Dark"}</h2>
      <h3>Actions and confirmation</h3>
      <div className="bl-between">
        <Button kind="primary" onClick={() => open(true)} disabled={invalid}>
          <Send />
          Review submission
        </Button>
        <Button onClick={() => set("3250.00")}>Reset amount</Button>
        <Button disabled>Submitting…</Button>
      </div>
      <label>
        Amount (USD)
        <input
          value={value}
          inputMode="decimal"
          aria-invalid={invalid}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {invalid && (
        <span className="bl-callout" role="alert" data-tone="red">
          <CircleAlert />
          Use a positive amount with up to two decimals.
        </span>
      )}
      <h3>Filter and status</h3>
      <Segment
        items={["All", "Active", "Finished"]}
        label={theme + " status filter"}
        value={choice}
        change={select}
      />
      {Object.entries(stages).map(([key, [label, , , hint]]) =>
        choice === "All" ||
        (choice === "Finished") ===
          ["CANCELLED", "PAYMENTCLOSED", "PAYMENTRECEIVED"].includes(key) ? (
          <div className="ds-meaning" key={label}>
            <Status value={key as Stage} />
            <div>
              <code>{key}</code>
              <p>{hint}</p>
            </div>
          </div>
        ) : null,
      )}
      <h3>Privacy and feedback</h3>
      <div data-tone="slate" className="bl-callout">
        <LockKeyhole />
        Private draft on this device.
      </div>
      <div data-tone="green" className="bl-callout">
        <CloudCheck />
        Saved to your personal Switchboard.
      </div>
      <div data-tone="amber" className="bl-callout">
        <Clock3 />
        Offline. Changes are waiting to sync.
      </div>
      <div data-tone="red" className="bl-callout">
        <CircleAlert />
        Upload failed. Your draft is safe. Retry before submitting.
      </div>
      <h3>Lucide icons · 18 px</h3>
      <div className="ds-icons">
        {[
          Search,
          Settings2,
          FileText,
          Wallet,
          ReceiptText,
          LockKeyhole,
          CloudCheck,
          Clock3,
          CheckCircle2,
          Plus,
          ChevronRight,
        ].map((Icon, i) => (
          <Icon key={i} aria-hidden />
        ))}
      </div>
      {dialog && (
        <Dialog title="Review submission" close={() => open(false)}>
          <div className="bl-stack">
            <h2 className="bl-money">{Number(value).toFixed(2)} USD</h2>
            <p>
              Forma Studio will receive a copy of the invoice. The original
              stays private.
            </p>
            <Button kind="primary" onClick={() => open(false)}>
              Close example
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
function Guidance() {
  return (
    <div className="ds-doc bl-stack">
      <h1>Interaction guidance</h1>
      <p>
        One Billing workspace serves contributors and finance. Keep the next
        step visible and explain who can see the result.
      </p>
      <div className="ds-two">
        {[
          [
            "01",
            "Keep drafts private",
            "Label the location beside the draft. Offer This device and Personal Switchboard in Settings. Explain how to reconnect on another device.",
          ],
          [
            "02",
            "Show what will be shared",
            "Review the recipient, amount and files together. Send a separate copy. Leave draft history and unselected files in the personal workspace.",
          ],
          [
            "03",
            "Separate review from payment",
            "Ask for a reason on return. Acceptance permits scheduling. A second approver handles personal submissions from finance staff.",
          ],
          [
            "04",
            "Distinguish sent from received",
            "A verified transfer can move to Sent. Only the contributor confirms receipt. Keep disputed transfers in a separate investigation state.",
          ],
          [
            "05",
            "Design for interruption",
            "Keep pending drafts visible through connection failures. Explain what was saved, where it lives and how to retry safely.",
          ],
          [
            "06",
            "Make amounts comparable",
            "Group totals by currency. Use a short date in words and right-aligned figures. On phones keep the amount and status beside the invoice number.",
          ],
        ].map(([n, title, copy]) => (
          <article className="bl-panel bl-stack" key={n}>
            <code>{n}</code>
            <h2>{title}</h2>
            <p>{copy}</p>
          </article>
        ))}
      </div>
      <div className="bl-panel bl-stack">
        <h2>Try the handoff</h2>
        <p>
          Open INV-008 as Alice. Review and submit it to Forma Studio. Switch to
          Finance, accept the invoice and open Payments to schedule it. Simulate
          a verified transfer, then return to Alice to confirm receipt.
        </p>
        <a href="#screens" className="bl-row">
          Open screens <ArrowRight />
        </a>
      </div>
      <div className="bl-panel bl-stack">
        <h2>Implementation notes</h2>
        <p>
          All examples run locally with fictional data. The role switch
          simulates two users. Real permissions, authentication, synchronization
          and payments require the underlying services.
        </p>
        <a href="README.md">Design system guide</a>
        <a href="COGNITIVE-AUDIT.md">Six Minds design audit</a>
        <a href="../docs/contributor-billing-architecture.md">
          Billing architecture
        </a>
        <a href="../docs/index.html#billing">Authorization walkthrough</a>
      </div>
    </div>
  );
}
const currentPage = () =>
  pages.find((page) => page.toLowerCase() === location.hash.slice(1)) ||
  "Screens";
const system = matchMedia("(prefers-color-scheme: dark)");
function App() {
  const [page, setPage] = useState(currentPage);
  const [mode, setMode] = useState(
    () =>
      modes.find(
        ([m]) =>
          m.toLowerCase() === new URLSearchParams(location.search).get("mode"),
      )?.[0] || "System",
  );
  const [dark, setDark] = useState(system.matches);
  const [expanded, expand] = useState(
    () => new URLSearchParams(location.search).get("view") === "app",
  );
  const [role, switchRole] = useState(() =>
    new URLSearchParams(location.search).get("role") === "admin"
      ? "Admin"
      : new URLSearchParams(location.search).get("role") === "setup"
        ? "Setup"
        : "Contributor",
  );
  const [items, update] = useState(originals);
  const [personal, storage] = useState(true);
  const [reset, clear] = useState(0);
  useEffect(() => {
    const change = () => {
      setPage(currentPage());
      window.scrollTo(0, 0);
    };
    const sync = () => setDark(system.matches);
    window.addEventListener("hashchange", change);
    system.addEventListener("change", sync);
    return () => {
      window.removeEventListener("hashchange", change);
      system.removeEventListener("change", sync);
    };
  }, []);
  return (
    <div
      className={
        "billing ds-page" + (expanded && page === "Screens" ? " ds-wide" : "")
      }
      data-theme={
        mode === "System" ? (dark ? "dark" : "light") : mode.toLowerCase()
      }
    >
      <a
        className="ds-skip"
        href="#content"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="ds-header">
        <div className="ds-wrap">
          <div className="ds-brand">
            <img src="app-icon.svg" alt="" width="34" height="34" />
            Billing<span>Design system</span>
          </div>
          <nav aria-label="Design system">
            {pages.map((name) => (
              <a
                aria-current={page === name ? "page" : undefined}
                href={"#" + name.toLowerCase()}
                key={name}
              >
                {name}
              </a>
            ))}
          </nav>
          <div className="bl-segment" aria-label="Theme" role="group">
            {modes.map(([name, Icon]) => (
              <button
                key={name}
                title={name + " theme"}
                aria-label={name + " theme"}
                aria-pressed={mode === name}
                onClick={() => setMode(name)}
              >
                <Icon />
              </button>
            ))}
          </div>
        </div>
      </header>
      <main id="content" tabIndex={-1} className="ds-wrap">
        {page === "Screens" ? (
          <>
            <div className="ds-preview bl-between">
              <div
                className="bl-segment"
                role="group"
                aria-label="Preview role"
              >
                {(
                  [
                    ["Contributor", UserRound],
                    ["Finance", Landmark],
                    ["Admin", ShieldCheck],
                    ["Setup", ListChecks],
                  ] as const
                ).map(([name, Icon]) => (
                  <button
                    key={name}
                    aria-pressed={role === name}
                    onClick={() => switchRole(name)}
                  >
                    <Icon />
                    {name}
                  </button>
                ))}
              </div>
              <div className="bl-row">
                <Button
                  kind="quiet"
                  title="Reset preview"
                  aria-label="Reset preview"
                  onClick={() => {
                    update(originals);
                    switchRole("Contributor");
                    storage(true);
                    clear((r) => r + 1);
                  }}
                >
                  <RotateCcw />
                  <span>Reset</span>
                </Button>
              </div>
            </div>
            <Screens
              preview={{
                expanded,
                expand,
                mode,
                theme: (v) =>
                  setMode(modes.find(([name]) => name === v)?.[0] || "System"),
              }}
              items={items}
              update={update}
              key={role + reset}
              finance={role !== "Contributor"}
              admin={role === "Admin" || role === "Setup"}
              setup={role === "Setup"}
              personal={personal}
              storage={storage}
            />
            <div className="ds-caption bl-between">
              <p>Interactive preview · Fictional data · No live payments</p>
              <a href="#guidance">Try the submission workflow</a>
            </div>
          </>
        ) : page === "Foundations" ? (
          <Foundations />
        ) : page === "Components" ? (
          <div className="ds-doc bl-stack">
            <h1>Components</h1>
            <p>
              Try the amount field, confirmation dialog and invoice filters in
              either theme.
            </p>
            <div className="ds-two">
              <Kit theme="light" />
              <Kit theme="dark" />
            </div>
          </div>
        ) : (
          <Guidance />
        )}
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
