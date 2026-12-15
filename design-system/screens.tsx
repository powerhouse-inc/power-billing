import { PreviewAccess, sample } from "./preview-access.js";
import type { Directory } from "./access.js";
import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowUpDown,
  ArrowLeft,
  ChevronRight,
  Cloud,
  CloudCheck,
  FileText,
  LockKeyhole,
  Monitor,
  ClipboardCheck,
  CircleCheck,
  FilePenLine,
  Send,
  Inbox,
  Clock3,
} from "lucide-react";
import { BillingShell } from "./shell.js";
import type { Preview } from "./shell.js";
import { Button, Status, Dialog } from "./components.js";
import { money, stages, paymentStages } from "./vocabulary.js";
import type { Stage } from "./vocabulary.js";

export type Entry = {
  id: string;
  owner: string;
  org: string;
  work: string;
  amount: number;
  date: string;
  status: Stage;
  personal?: boolean;
  proof?: boolean;
  reason?: string;
};
const me = "Alice Chen";
const date = "15 Dec 2026";
const org = "Forma Studio";
export const originals: Entry[] = [
  {
    id: "INV-008",
    owner: me,
    org,
    work: "December design sprint",
    amount: 325000,
    date,
    status: "DRAFT",
    personal: true,
  },
  {
    id: "INV-007",
    owner: me,
    org: "Orbit Labs",
    work: "Design system audit",
    amount: 480000,
    date: "12 Dec 2026",
    status: "ISSUED",
    proof: true,
  },
  {
    id: "INV-006",
    owner: me,
    org,
    work: "Product strategy",
    amount: 240000,
    date: "08 Dec 2026",
    status: "PAYMENTSCHEDULED",
  },
  {
    id: "INV-005",
    owner: me,
    org: "Northline",
    work: "User research",
    amount: 125000,
    date: "02 Dec 2026",
    status: "PAYMENTSENT",
  },
  {
    id: "INV-004",
    owner: me,
    org: "Orbit Labs",
    work: "Research synthesis",
    amount: 640000,
    date: "26 Nov 2026",
    status: "PAYMENTRECEIVED",
  },
  {
    id: "INV-003",
    owner: me,
    org,
    work: "Website discovery",
    amount: 185000,
    date: "18 Nov 2026",
    status: "DRAFT",
  },
  {
    id: "INV-002",
    owner: me,
    org: "Northline",
    work: "Facilitation",
    amount: 320000,
    date: "08 Nov 2026",
    status: "PAYMENTRECEIVED",
  },
  {
    id: "INV-001",
    owner: me,
    org,
    work: "Interface design",
    amount: 500000,
    date: "01 Nov 2026",
    status: "PAYMENTRECEIVED",
  },
  {
    id: "INV-031",
    owner: "Ben Hayes",
    org,
    work: "Backend integration",
    amount: 390000,
    date: "14 Dec 2026",
    status: "ISSUED",
  },
  {
    id: "INV-014",
    owner: "Noor Kim",
    org,
    work: "Motion design",
    amount: 175000,
    date: "13 Dec 2026",
    status: "ISSUED",
    proof: true,
  },
  {
    id: "INV-026",
    owner: "Iris Lane",
    org,
    work: "Translation",
    amount: 110000,
    date: "09 Dec 2026",
    status: "ACCEPTED",
  },
  {
    id: "INV-027",
    owner: "Ravi Jain",
    org,
    work: "Quality assurance",
    amount: 260000,
    date: "07 Dec 2026",
    status: "PAYMENTSENT",
  },
];
const total = (list: Entry[]) => money(list.reduce((t, e) => t + e.amount, 0));
const review = (e: Entry) => e.status === "ISSUED";
const payable = (e: Entry) => paymentStages.includes(e.status);
const pending = (e: Entry) => payable(e) || review(e);
const draft = (e: Entry) => e.status === "DRAFT" || e.status === "REJECTED";
const received = (e: Entry) => e.status === "PAYMENTRECEIVED";
const location = (e: Entry) =>
  e.personal ? "Personal Switchboard" : "This device";
const pattern = (
  <svg
    className="ds-lines"
    viewBox="0 0 640 160"
    preserveAspectRatio="none"
    aria-hidden
  >
    {Array.from({ length: 42 }, (_, i) => (
      <path
        key={i}
        d={`M0 ${155 + i * 2} C 170 ${190 - i * 2}, 260 ${25 + i * 5}, 390 ${106 + i * 2} S 554 ${140 - i * 5}, 650 ${18 + i * 3}`}
      />
    ))}
  </svg>
);
export function Summary({
  entries,
  finance,
}: {
  entries: Entry[];
  finance: boolean;
}) {
  const stats = finance
    ? [
        {
          name: "In review",
          list: entries.filter(review),
          Icon: ClipboardCheck,
          tone: "blue",
        },
        {
          name: "To schedule",
          list: entries.filter((e) => e.status === "ACCEPTED"),
          Icon: Clock3,
          tone: "purple",
        },
        {
          name: "In transit",
          list: entries.filter((e) =>
            ["PAYMENTSCHEDULED", "PAYMENTSENT"].includes(e.status),
          ),
          Icon: Send,
          tone: "green",
        },
      ]
    : [
        {
          name: "Outstanding",
          list: entries.filter(pending),
          Icon: ArrowUpRight,
          tone: "blue",
        },
        {
          name: "Received",
          list: entries.filter(received),
          Icon: ArrowDownLeft,
          tone: "green",
        },
        {
          name: "Drafts",
          list: entries.filter((e) => e.status === "DRAFT"),
          Icon: FilePenLine,
          tone: "purple",
        },
      ];
  return (
    <section className="ds-summary" aria-label="All invoices in USD">
      {pattern}
      {stats.map(({ name, list, Icon, tone }) => (
        <div key={name}>
          <div className="bl-row">
            <span data-tone={tone}>
              <Icon />
            </span>
            {name}
          </div>
          <div className="bl-money">{total(list)}</div>
          <span className="bl-note">
            {list.length} {list.length === 1 ? "invoice" : "invoices"}
          </span>
        </div>
      ))}
    </section>
  );
}
type Change = (item: Entry, message: string) => void;
function Detail({
  entry,
  finance,
  close,
  save,
  fresh,
}: {
  entry: Entry;
  finance: boolean;
  close: () => void;
  save: Change;
  fresh: boolean;
}) {
  const [item, set] = useState(entry);
  const [confirm, setConfirm] = useState(false);
  const [returning, setReturning] = useState(false);
  const [amount, price] = useState(
    fresh ? "" : (entry.amount / 100).toFixed(2),
  );
  const [error, warn] = useState("");
  const editable = !finance && draft(item);
  const target = item.status;
  const transition = (status: Stage, message: string) =>
    save({ ...item, status }, message);
  function validate() {
    if (
      !item.work.trim() ||
      !/^\d{1,7}(\.\d{1,2})?$/.test(amount) ||
      Number(amount) <= 0
    ) {
      warn(
        "Enter a description and a positive USD amount with up to two decimals.",
      );
      return false;
    }
    warn("");
    return true;
  }
  const info = (
    <>
      <div className="bl-between">
        <h1 className="bl-money">{money(item.amount)}</h1>
        <Status value={target} />
      </div>
      <dl className="bl-properties">
        <div>
          <dt>Contributor</dt>
          <dd>{item.owner}</dd>
        </div>
        <div>
          <dt>Organization</dt>
          <dd>{item.org}</dd>
        </div>
        <div>
          <dt>Work</dt>
          <dd>{item.work}</dd>
        </div>
        <div>
          <dt>Invoice date</dt>
          <dd>{item.date}</dd>
        </div>
        {!editable && (
          <div>
            <dt>Shared files</dt>
            <dd>{item.proof ? "Invoice.pdf, Timesheet.pdf" : "Invoice.pdf"}</dd>
          </div>
        )}
      </dl>
    </>
  );
  return (
    <Dialog
      title={confirm ? "Review submission" : fresh ? "New invoice" : item.id}
      close={close}
    >
      <div className="bl-stack">
        {editable && !confirm ? (
          <>
            <div className="bl-between">
              <Status value={item.status} />
              <span className="bl-row bl-note">
                <LockKeyhole />
                {location(item)}
              </span>
            </div>
            {item.reason && (
              <div className="bl-callout" data-tone="amber">
                Finance requested a correction. {item.reason}
              </div>
            )}
            <label>
              Organization
              <select
                disabled={target === "REJECTED"}
                value={item.org}
                onChange={(e) => set({ ...item, org: e.target.value })}
              >
                {[org, "Orbit Labs", "Northline"].map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            </label>
            <label>
              Work description
              <input
                value={item.work}
                placeholder="e.g. December design sprint"
                onChange={(e) => set({ ...item, work: e.target.value })}
              />
            </label>
            <label>
              Amount (USD)
              <input
                inputMode="decimal"
                value={amount}
                placeholder="0.00"
                onChange={(e) => {
                  price(e.target.value);
                  set({
                    ...item,
                    amount: Math.round(Number(e.target.value) * 100),
                  });
                }}
              />
            </label>
            {error && (
              <p role="alert" className="bl-callout" data-tone="red">
                {error}
              </p>
            )}
            <div className="bl-callout" data-tone="slate">
              <LockKeyhole />
              Your draft stays private. Review what finance will receive before
              submitting.
            </div>
            <div className="bl-actions">
              <Button
                onClick={() =>
                  validate() &&
                  save(item, "Saved privately · " + location(item))
                }
              >
                {target === "REJECTED" ? "Save correction" : "Save draft"}
              </Button>
              <Button
                kind="primary"
                onClick={() => validate() && setConfirm(true)}
              >
                Review submission
                <ChevronRight />
              </Button>
            </div>
          </>
        ) : (
          <>
            {info}
            {confirm ? (
              <>
                <div>
                  <h3>Files for {item.org}</h3>
                  <label className="bl-check">
                    <input type="checkbox" checked disabled />
                    Invoice.pdf · required
                  </label>
                  <label className="bl-check">
                    <input
                      type="checkbox"
                      checked={!!item.proof}
                      onChange={(e) =>
                        set({ ...item, proof: e.target.checked })
                      }
                    />
                    Timesheet.pdf · optional
                  </label>
                </div>
                <div className="bl-callout" data-tone="blue">
                  <Send />
                  Finance receives a copy with the selected files. Your personal
                  drive, notes and draft history stay private.
                </div>
                <div className="bl-actions">
                  <Button onClick={() => setConfirm(false)}>
                    <ArrowLeft />
                    Edit
                  </Button>
                  <Button
                    kind="primary"
                    onClick={() =>
                      save(
                        { ...item, status: "ISSUED", reason: undefined },
                        "Copy submitted to " + item.org + " for review.",
                      )
                    }
                  >
                    Submit for payment
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="bl-callout" data-tone="slate">
                  {stages[target][3]}
                </p>
                {finance &&
                  review(item) &&
                  (!returning ? (
                    <>
                      <p>
                        Accept for payment from 16 Dec 2026. Acceptance does not
                        transfer funds.
                      </p>
                      <div className="bl-actions">
                        <Button onClick={() => setReturning(true)}>
                          Return for changes
                        </Button>
                        <Button
                          kind="primary"
                          onClick={() =>
                            transition(
                              "ACCEPTED",
                              "Accepted. Find this invoice under Payments.",
                            )
                          }
                        >
                          Accept invoice
                        </Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <label>
                        What needs to change?
                        <textarea
                          value={item.reason || ""}
                          onChange={(e) =>
                            set({ ...item, reason: e.target.value })
                          }
                        />
                      </label>
                      <div className="bl-actions">
                        <Button onClick={() => setReturning(false)}>
                          Back
                        </Button>
                        <Button
                          kind="primary"
                          disabled={!item.reason?.trim()}
                          onClick={() =>
                            transition(
                              "REJECTED",
                              "Returned to " + item.owner + " for correction.",
                            )
                          }
                        >
                          Return invoice
                        </Button>
                      </div>
                    </>
                  ))}
                {finance && target === "ACCEPTED" && (
                  <>
                    <p>
                      Schedule {money(item.amount)} for {item.owner} on 16 Dec
                      2026. This preview uses a simulated transfer.
                    </p>
                    <Button
                      kind="primary"
                      onClick={() =>
                        transition(
                          "PAYMENTSCHEDULED",
                          "Scheduled for 16 Dec 2026. No funds moved.",
                        )
                      }
                    >
                      Schedule payment
                    </Button>
                  </>
                )}
                {finance && target === "PAYMENTSCHEDULED" && (
                  <Button
                    onClick={() =>
                      transition(
                        "PAYMENTSENT",
                        "Transfer simulated. Awaiting confirmation from " +
                          item.owner +
                          ".",
                      )
                    }
                  >
                    Simulate verified transfer
                  </Button>
                )}
                {!finance && target === "PAYMENTSENT" && (
                  <Button
                    kind="primary"
                    onClick={() =>
                      transition(
                        "PAYMENTRECEIVED",
                        "Receipt confirmed. Find this invoice under Receipts.",
                      )
                    }
                  >
                    Confirm receipt of {money(item.amount)}
                  </Button>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
function Storage({
  personal,
  change,
}: {
  personal: boolean;
  change: (v: boolean) => void;
}) {
  return (
    <div className="bl-stack ds-settings">
      <h1>Settings</h1>
      <section className="bl-panel bl-stack">
        <h2>Private workspace</h2>
        <p>
          Choose where new drafts are saved. Existing documents stay in their
          original location.
        </p>
        <div className="bl-row">
          <Monitor />
          This device
        </div>
        <p className="bl-note">
          Local drafts are available on this device only.
        </p>
        <div className="bl-row">
          <Cloud />
          Personal Switchboard
        </div>
        <p className="bl-note">
          Sign in on a second device and reconnect the same trusted drive to
          access synced drafts.
        </p>
        <label>
          Example drive URL
          <input readOnly value="https://alice.example/d/billing" />
        </label>
        <div className="bl-callout" data-tone="blue">
          <LockKeyhole />
          Only submission copies go to finance. Your organization stays
          connected separately.
        </div>
        <div className="bl-between">
          <span className="bl-row">
            {personal ? <CloudCheck /> : <Monitor />}
            {personal ? "Private sync on" : "Device only"}
          </span>
          <Button onClick={() => change(!personal)}>
            {personal ? "Disconnect device" : "Connect example drive"}
          </Button>
        </div>
      </section>
    </div>
  );
}
export function Screens({
  items,
  update,
  finance,
  personal,
  storage,
  preview,
  admin,
  setup,
}: {
  preview: Preview;
  admin: boolean;
  setup: boolean;
  items: Entry[];
  update: (v: Entry[]) => void;
  finance: boolean;
  personal: boolean;
  storage: (v: boolean) => void;
}) {
  const [page, go] = useState(
    admin ? "Settings" : finance ? "Review" : "My invoices",
  );
  const [filter, select] = useState("All");
  const [sort, order] = useState("Newest");
  const [open, view] = useState<Entry | null>(null);
  const [notice, announce] = useState("");
  // Directory state lives here so an administrator's changes survive
  // navigating away from Settings and back within the same role.
  const [directory, setDirectory] = useState<Directory | null>(
    setup ? null : sample,
  );
  const commit = (next: Directory) => {
    setDirectory(next);
    return Promise.resolve();
  };
  // Before first-run activation the setup operator manages access only:
  // no finance navigation and no invoice data in this preview.
  const setupFlow = admin && !(directory?.active ?? false);
  const entries = setupFlow
    ? []
    : items.filter((e) =>
        finance
          ? e.org === org && pending(e)
          : e.owner === me && (e.status !== "DRAFT" || !e.personal || personal),
      );
  const fresh = open !== null && !items.includes(open);
  const counts: Record<string, number> = finance
    ? {
        Review: entries.filter(review).length,
        Payments: entries.filter(payable).length,
      }
    : {
        Drafts: entries.filter(draft).length,
        Outstanding: entries.filter(pending).length,
        Receipts: entries.filter(received).length,
      };
  const pageItems = entries.filter((e) =>
    page === "Review"
      ? review(e)
      : page === "Payments"
        ? payable(e)
        : page === "Receipts"
          ? received(e)
          : page === "Drafts"
            ? draft(e)
            : page === "Outstanding"
              ? pending(e)
              : true,
  );
  const visible = pageItems.filter(
    (e) => filter === "All" || e.status === filter,
  );
  const options = Array.from(new Set(pageItems.map((e) => e.status)));
  if (sort === "Highest amount") visible.sort((a, b) => b.amount - a.amount);
  if (sort === "Lowest amount") visible.sort((a, b) => a.amount - b.amount);
  if (sort === "Newest" || sort === "Oldest")
    visible.sort(
      (a, b) =>
        (Date.parse(b.date) - Date.parse(a.date)) *
        (sort === "Newest" ? 1 : -1),
    );
  function navigate(dest: string) {
    go(dest);
    select("All");

    order("Newest");
    announce("");
  }
  const save: Change = (item, msg) => {
    // The preview collapses draft and submission into a single list row.
    // Keep the private location out of the finance view.

    update(
      fresh ? [item, ...items] : items.map((e) => (e === open ? item : e)),
    );
    view(null);
    announce(
      item.id +
        " · " +
        msg +
        (item.status === "ISSUED" && item.org !== org
          ? " The finance preview only shows Forma Studio."
          : ""),
    );
    select("All");
  };
  const create = () =>
    view({
      owner: me,
      org,
      id:
        "INV-" +
        String(
          Math.max(
            ...items
              .filter((i) => i.owner === me)
              .map((i) => Number(i.id.slice(4))),
          ) + 1,
        ).padStart(3, "0"),
      amount: 0,
      work: "",
      date,
      status: "DRAFT",
      personal,
    });
  return (
    <>
      <BillingShell
        key={personal ? "connected" : "local"}
        {...preview}
        finance={finance}
        locked={setupFlow}
        entries={entries}
        personal={personal}
        page={page}
        navigate={navigate}
        open={view}
        create={create}
        counts={counts}
      >
        <section className="ds-content">
          {page === "Settings" && admin ? (
            <PreviewAccess directory={directory} commit={commit} />
          ) : page === "Settings" ? (
            finance ? (
              <div className="bl-stack ds-settings">
                <h1>Settings</h1>
                <div className="bl-panel bl-stack">
                  <h2>Finance workspace</h2>
                  <p>{org} · Jeroen Maas</p>
                  <p>
                    Finance can review submitted copies and schedule accepted
                    invoices for this organization. Contributors manage their
                    private storage separately.
                  </p>
                </div>
              </div>
            ) : (
              <Storage personal={personal} change={storage} />
            )
          ) : (
            <>
              <div className="bl-between ds-title">
                <h1 tabIndex={-1}>{page}</h1>
                <span className="bl-note">{finance ? org : me} · USD</span>
              </div>
              {(page === "My invoices" || finance) && (
                <Summary entries={entries} finance={finance} />
              )}
              <div className="ds-toolbar">
                <h3>
                  {page === "My invoices"
                    ? "All invoices"
                    : page === "Review"
                      ? "Awaiting review"
                      : page === "Payments"
                        ? "Payment queue"
                        : page === "Drafts"
                          ? "Private drafts"
                          : page === "Receipts"
                            ? "Confirmed payments"
                            : "Awaiting payment"}{" "}
                  <span className="bl-note">{visible.length}</span>
                </h3>
                <div className="bl-row">
                  {options.length > 1 && (
                    <select
                      className="ba-status"
                      aria-label="Filter by status"
                      value={filter}
                      onChange={(e) => select(e.target.value)}
                    >
                      <option value="All">All statuses</option>
                      {options.map((s) => (
                        <option key={s} value={s}>
                          {stages[s][0]}
                        </option>
                      ))}
                    </select>
                  )}
                  <div className="ds-sort">
                    <ArrowUpDown />
                    <select
                      aria-label="Sort invoices"
                      value={sort}
                      onChange={(e) => order(e.target.value)}
                    >
                      {[
                        "Newest",
                        "Oldest",
                        "Highest amount",
                        "Lowest amount",
                      ].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
              <div role="status">
                {notice && (
                  <div className="bl-callout" data-tone="green">
                    <CircleCheck />
                    {notice}
                  </div>
                )}
              </div>
              {visible.length ? (
                <table className="ds-table">
                  <thead>
                    <tr>
                      {[
                        "Invoice",
                        finance ? "Contributor" : "Organization",
                        "Date",
                        "Status",
                        "Amount (USD)",
                        "",
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <button
                            className="bl-row"
                            onClick={() => view(item)}
                            aria-label={"Open " + item.id}
                          >
                            <FileText />
                            {item.id}
                            {!finance && draft(item) && <LockKeyhole />}
                          </button>
                        </td>
                        <td>{finance ? item.owner : item.org}</td>
                        <td>{item.date}</td>
                        <td>
                          <Status value={item.status} />
                        </td>
                        <td className="bl-money">{money(item.amount)}</td>
                        <td>
                          <ChevronRight />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="ds-empty">
                  <Inbox />
                  <h3>
                    {filter !== "All"
                      ? "No matching invoices"
                      : "Nothing here yet"}
                  </h3>
                  {filter !== "All" ? (
                    <Button
                      onClick={() => {
                        select("All");
                      }}
                    >
                      Clear filters
                    </Button>
                  ) : (
                    <p className="bl-note">
                      {page === "Review"
                        ? "New submissions will appear here."
                        : "Invoices will appear here as payments progress."}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </BillingShell>
      {open && (
        <Detail
          entry={
            open.status === "REJECTED" && !personal
              ? { ...open, personal: false }
              : open
          }
          close={() => view(null)}
          finance={finance}
          save={save}
          fresh={fresh}
        />
      )}
    </>
  );
}
