import { useState } from "react";
import {
  ChevronRight,
  ShieldCheck,
  Check,
  LockKeyhole,
  UserPlus,
  Search,
  ArrowLeft,
  UsersRound,
  Wallet,
  ClipboardCheck,
  FileText,
} from "lucide-react";
import { Button, Dialog, Segment } from "./components.js";

export const permissions = {
  admin: [
    "Administrator",
    "Manage people, assign roles and activate the workspace.",
  ],
  contributor: [
    "Contributor",
    "Create private drafts, submit copies and confirm your own receipts.",
  ],
  reviewer: [
    "Reviewer",
    "Read submissions in review and accept or return them.",
  ],
  payments: [
    "Payment operator",
    "Read the active payment queue, schedule payments and record transfers.",
  ],
} as const;
const icons = {
  admin: ShieldCheck,
  contributor: FileText,
  reviewer: ClipboardCheck,
  payments: Wallet,
};
export type Role = keyof typeof permissions;
export const roles = Object.keys(permissions) as Role[];
export type Member = { address: string; name: string; roles: Role[] };
export type Directory = {
  name: string;
  members: Member[];
  active: boolean;
  revision: number;
};
export type Commit = (next: Directory) => Promise<void>;
const empty: Member = { name: "", address: "", roles: ["contributor"] };
const short = (wallet: string) => wallet.slice(0, 7) + "…" + wallet.slice(-5);
export const validAddress = (value: string) =>
  /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value);
function Roles({ member }: { member: Member }) {
  return (
    <div className="bm-tags">
      {member.roles.map((role) => (
        <span
          className="bl-badge"
          key={role}
          data-tone={
            {
              admin: "purple",
              contributor: "slate",
              reviewer: "blue",
              payments: "green",
            }[role]
          }
        >
          {permissions[role][0]}
        </span>
      ))}
    </div>
  );
}
function Person({ member }: { member: Member }) {
  return (
    <div className="bl-row">
      <span className="bm-avatar" aria-hidden="true">
        {member.name
          .split(/\s+/)
          .slice(0, 2)
          .map((p) => p.charAt(0))
          .join("")
          .toUpperCase()}
      </span>
      <div>
        <b>{member.name}</b>
        <small>{short(member.address)}</small>
      </div>
    </div>
  );
}
function EditMember({
  member,
  people,
  save,
  close,
  me,
}: {
  member: Member;
  people: Member[];
  save: CommitMember;
  close: () => void;
  me: string;
}) {
  const [next, set] = useState(member);
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const [remove, revoke] = useState(false);
  const existing = !!member.address;
  const self = member.address === me;
  const last =
    member.roles.includes("admin") &&
    !people.some((p) => p !== member && p.roles.includes("admin"));
  async function submit() {
    const address = next.address.trim().toLowerCase();
    if (!validAddress(address) || !next.name.trim() || !next.roles.length) {
      warn("Enter a name, a valid 0x wallet address and at least one role.");
      return;
    }
    if (!existing && people.some((m) => m.address === address)) {
      warn("This wallet already has access. Edit the existing member.");
      return;
    }
    wait(true);
    try {
      await save(remove ? null : { ...next, address, name: next.name.trim() });
      close();
    } catch (e) {
      warn(e instanceof Error ? e.message : "Unable to save changes.");
    } finally {
      wait(false);
    }
  }
  return (
    <Dialog
      title={
        remove ? "Remove access?" : existing ? "Edit access" : "Add person"
      }
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="bl-stack">
        {remove ? (
          <>
            <Person member={member} />
            <p>
              Remove access to this organization for {member.name}? Personal
              drafts remain on their own drives. Finance keeps previously
              submitted copies.
            </p>
          </>
        ) : (
          <>
            <label>
              Display name
              <input
                value={next.name}
                maxLength={70}
                onChange={(e) => set({ ...next, name: e.target.value })}
              />
            </label>
            <label>
              Renown wallet address
              <input
                readOnly={existing}
                autoComplete="off"
                placeholder="0x…"
                value={next.address}
                onChange={(e) => set({ ...next, address: e.target.value })}
              />
            </label>
            <p className="bl-note">
              Confirm the public address with the person. Never enter a private
              key or recovery phrase.
            </p>
            <div>
              {roles.map((role) => (
                <label key={role} className="bl-check bm-option">
                  <input
                    type="checkbox"
                    checked={next.roles.includes(role)}
                    disabled={role === "admin" && (last || self)}
                    onChange={(e) =>
                      set({
                        ...next,
                        roles: e.target.checked
                          ? [...next.roles, role]
                          : next.roles.filter((r) => r !== role),
                      })
                    }
                  />
                  <span>
                    {permissions[role][0]}
                    <small>{permissions[role][1]}</small>
                  </span>
                </label>
              ))}
            </div>
            {(last || self) && (
              <p className="bl-note">
                {last
                  ? "Keep at least one administrator."
                  : "Another administrator must change your administrator access."}
              </p>
            )}
          </>
        )}
        {error && (
          <div className="bl-callout" role="alert" data-tone="red">
            {error}
          </div>
        )}
        <div className="bl-between">
          {existing && !remove && !last && !self ? (
            <Button kind="danger" disabled={busy} onClick={() => revoke(true)}>
              Remove access
            </Button>
          ) : (
            <span />
          )}
          <div className="bl-actions">
            <Button
              disabled={busy}
              onClick={() => (remove ? revoke(false) : close())}
            >
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={busy}
              onClick={() => void submit()}
            >
              {busy
                ? "Saving…"
                : remove
                  ? "Confirm removal"
                  : existing
                    ? "Save changes"
                    : "Grant access"}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
type CommitMember = (member: Member | null) => Promise<void>;
export function Access({
  directory,
  commit,
  me,
  example = false,
}: {
  directory: Directory;
  commit: Commit;
  me: string;
  example?: boolean;
}) {
  const [editing, edit] = useState<Member | null>(null);
  const [query, search] = useState("");
  const [tab, select] = useState("People");
  const [notice, announce] = useState("");
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const [review, check] = useState(false);
  const { members, active } = directory;
  const missing = roles.filter(
    (r) => !members.some((m) => m.roles.includes(r)),
  );
  const conflicts = members.filter(
    (m) =>
      m.roles.includes("contributor") &&
      (["reviewer", "payments"] as Role[]).some(
        (r) => !members.some((other) => other !== m && other.roles.includes(r)),
      ),
  );
  const people = members.filter((m) =>
    [m.name, m.address, ...m.roles.map((r) => permissions[r][0])]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  async function save(changed: Member | null) {
    if (!editing) return;
    const updates = members.filter((m) => m.address !== editing.address);
    await commit({
      ...directory,
      members: changed ? [...updates, changed] : updates,
    });
    search("");
    announce(
      changed
        ? "Access saved for " + changed.name + "."
        : "Access removed for " + editing.name + ".",
    );
  }
  async function activate() {
    wait(true);
    try {
      await commit({ ...directory, active: true });
      announce("Billing is active. Contributors can now submit invoices.");
      check(false);
    } catch (e) {
      warn(e instanceof Error ? e.message : "Activation failed.");
    } finally {
      wait(false);
    }
  }
  return (
    <section className="bm-access bl-stack">
      <div className="bl-between">
        <div>
          <p className="bl-note">
            {active
              ? "Settings"
              : "Set up Billing · " + (review ? "3 of 3" : "2 of 3")}{" "}
            / {directory.name}
          </p>
          <h1>
            {active
              ? "People and access"
              : review
                ? "Review and activate"
                : "Set up your team"}
          </h1>
        </div>
        {!review && (
          <Button kind="primary" onClick={() => edit(empty)}>
            <UserPlus />
            Add person
          </Button>
        )}
      </div>
      <div className="bl-callout" data-tone="blue">
        <LockKeyhole />
        Access applies to {directory.name} only. Private drives and sign-in
        credentials stay with each user. Nobody can approve or pay their own
        invoices.
      </div>
      {!active && (
        <div className="bm-steps">
          {roles.map((r) => {
            const Icon = icons[r];
            return (
              <div key={r} className="bl-panel">
                <span className="bl-row">
                  <Icon />
                  {permissions[r][0]}
                </span>
                <b>{members.filter((m) => m.roles.includes(r)).length}</b>
              </div>
            );
          })}
        </div>
      )}
      {!review && (
        <div className="bl-between">
          <Segment
            label="Access settings"
            items={["People", "Role permissions"]}
            value={tab}
            change={select}
          />
          {tab === "People" && (
            <div className="bm-search">
              <Search />
              <input
                aria-label="Find a person"
                type="search"
                value={query}
                onChange={(e) => search(e.target.value)}
                placeholder="Find a person or role"
              />
            </div>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="bl-callout" data-tone="green">
          <Check />
          {notice}
        </p>
      )}
      {tab === "People" || review ? (
        <div className="bm-list">
          <div className="bl-between">
            <b className="bl-row">
              <UsersRound />
              Members · {review ? members.length : people.length}
            </b>
            <span className="bl-note">Assigned roles</span>
          </div>
          {(review ? members : people).map((m) =>
            review ? (
              <div key={m.address} className="bm-member">
                <Person member={m} />
                <Roles member={m} />
              </div>
            ) : (
              <button
                key={m.address}
                className="bm-member"
                onClick={() => edit(m)}
              >
                <span className="sr">Edit access: </span>
                <Person member={m} />
                <Roles member={m} />
                <ChevronRight />
              </button>
            ),
          )}
          {!people.length && !review && <p>No members match your search.</p>}
        </div>
      ) : (
        <div className="bm-list">
          {roles.map((r) => {
            const Icon = icons[r];
            return (
              <div className="bm-permission" key={r}>
                <b className="bl-row">
                  <Icon />
                  {permissions[r][0]}
                </b>
                <span>{permissions[r][1]}</span>
              </div>
            );
          })}
          <p>
            Roles can be combined. Administrator access alone gives no access to
            invoices. Each person signs in with their approved Renown wallet.
          </p>
        </div>
      )}
      {(missing.length > 0 || conflicts.length > 0) && (
        <p className="bl-callout" data-tone="amber">
          {missing.length
            ? "Assign " +
              missing.map((r) => permissions[r][0]).join(", ") +
              " to complete the workflow."
            : "Assign a different reviewer and payment operator for " +
              conflicts.map((m) => m.name).join(", ") +
              " to avoid self-approval."}
        </p>
      )}
      {!active && (
        <>
          <p className="bl-note">
            {review
              ? "After activation, share this Billing drive with the approved team. Members choose their own private storage when they sign in."
              : "Add members by public wallet address. Each contributor needs someone else to review and pay their invoices."}
          </p>
          {error && <p role="alert">{error}</p>}
          <div className="bl-actions">
            {review && (
              <Button disabled={busy} onClick={() => check(false)}>
                <ArrowLeft />
                Back
              </Button>
            )}
            <Button
              kind="primary"
              disabled={busy || !!missing.length || !!conflicts.length}
              onClick={() => (review ? void activate() : check(true))}
            >
              {review ? "Activate Billing" : "Review setup"}
              <ChevronRight />
            </Button>
          </div>
        </>
      )}
      {example && (
        <p className="bl-note">
          Local preview · Sample identities · Changes reset on reload
        </p>
      )}
      {editing && (
        <EditMember
          member={editing}
          people={members}
          me={me}
          save={save}
          close={() => edit(null)}
        />
      )}
    </section>
  );
}

export function Bootstrap({ me, commit }: { me: string; commit: Commit }) {
  const [name, org] = useState("");
  const [admin, set] = useState(me);
  const [label, alias] = useState("");
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  async function start() {
    wait(true);
    try {
      await commit({
        name: name.trim(),
        members: [
          {
            name: label.trim(),
            address: admin.trim().toLowerCase(),
            roles: ["admin"],
          },
        ],
        active: false,
        revision: 0,
      });
    } catch (e) {
      warn(e instanceof Error ? e.message : "Setup failed.");
    } finally {
      wait(false);
    }
  }
  return (
    <section className="bm-start bl-stack">
      <p className="bl-note">Set up Billing · 1 of 3</p>
      <h1>Choose an administrator</h1>
      <p>
        Only a listed Switchboard operator can start setup. The selected
        administrator signs in to add the team and activate Billing.
      </p>
      <label>
        Organization name
        <input
          value={name}
          onChange={(e) => org(e.target.value)}
          maxLength={70}
          placeholder="Forma Studio"
        />
      </label>
      <label>
        Administrator name
        <input
          value={label}
          onChange={(e) => alias(e.target.value)}
          maxLength={70}
          placeholder="Full name"
        />
      </label>
      <label>
        Administrator’s Renown wallet
        <input
          value={admin}
          onChange={(e) => set(e.target.value)}
          placeholder="0x…"
        />
      </label>
      <p className="bl-callout" data-tone="amber">
        <ShieldCheck />
        Confirm the public wallet address. Only that account can continue setup.
      </p>
      {error && <p role="alert">{error}</p>}
      <Button
        kind="primary"
        disabled={
          busy || !name.trim() || !label.trim() || !validAddress(admin.trim())
        }
        onClick={() => void start()}
      >
        Assign administrator
        <ChevronRight />
      </Button>
    </section>
  );
}
