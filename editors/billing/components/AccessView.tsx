import { useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  ClipboardCheck,
  FileText,
  LockKeyhole,
  Search,
  ShieldCheck,
  UserPlus,
  UsersRound,
  Wallet,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ROLES, isValidAddress } from "../../../billing/protocol.js";
import type { Directory, Member, Role } from "../../../billing/protocol.js";
import { shortAddress } from "../vocabulary.js";
import type { Tone } from "../vocabulary.js";
import { Button, Dialog, Segment } from "./Primitives.js";

const ROLE_META: Record<
  Role,
  { label: string; description: string; tone: Tone; Icon: LucideIcon }
> = {
  admin: {
    label: "Administrator",
    description: "Manage people, assign roles and activate the workspace.",
    tone: "purple",
    Icon: ShieldCheck,
  },
  contributor: {
    label: "Contributor",
    description:
      "Create private drafts, submit copies and confirm your own receipts.",
    tone: "slate",
    Icon: FileText,
  },
  reviewer: {
    label: "Reviewer",
    description: "Read submissions in review and accept or return them.",
    tone: "blue",
    Icon: ClipboardCheck,
  },
  payments: {
    label: "Payment operator",
    description:
      "Read the active payment queue, schedule payments and record transfers.",
    tone: "green",
    Icon: Wallet,
  },
};

const EMPTY_MEMBER: Member = {
  name: "",
  address: "",
  roles: ["contributor"],
};

function RoleBadges({ roles }: { roles: readonly Role[] }) {
  return (
    <div className="bm-tags">
      {roles.map((role) => (
        <span
          className="bl-badge"
          key={role}
          data-tone={ROLE_META[role].tone}
        >
          {ROLE_META[role].label}
        </span>
      ))}
    </div>
  );
}

function PersonRow({ member }: { member: Member }) {
  const initials =
    member.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0))
      .join("")
      .toUpperCase() || "?";

  return (
    <div className="bl-row">
      <span className="bm-avatar" aria-hidden="true">
        {initials}
      </span>
      <div>
        <b>{member.name}</b>
        <small>{shortAddress(member.address)}</small>
      </div>
    </div>
  );
}

function EditMemberDialog({
  member,
  people,
  me,
  onSave,
  onClose,
}: {
  member: Member;
  people: readonly Member[];
  me: string;
  onSave: (changed: Member | null) => Promise<void>;
  onClose: () => void;
}) {
  const [next, setNext] = useState<Member>(member);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const existing = Boolean(member.address);
  const isSelf = member.address.toLowerCase() === me.toLowerCase();
  const isLastAdmin =
    member.roles.includes("admin") &&
    !people.some(
      (p) =>
        p.address.toLowerCase() !== member.address.toLowerCase() &&
        p.roles.includes("admin"),
    );

  async function submit() {
    if (confirmRemove) {
      setBusy(true);
      setError("");
      try {
        await onSave(null);
        onClose();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Unable to remove access.",
        );
      } finally {
        setBusy(false);
      }
      return;
    }

    const normalizedAddress = next.address.trim().toLowerCase();
    const trimmedName = next.name.trim();
    if (!trimmedName) {
      setError("Enter a display name.");
      return;
    }
    if (!isValidAddress(normalizedAddress)) {
      setError("Enter a valid 0x Renown wallet address (not the zero address).");
      return;
    }
    if (next.roles.length === 0) {
      setError("Assign at least one role.");
      return;
    }
    if (
      !existing &&
      people.some((m) => m.address.toLowerCase() === normalizedAddress)
    ) {
      setError(
        "This wallet already has access. Edit the existing member instead.",
      );
      return;
    }

    setBusy(true);
    setError("");
    try {
      await onSave({
        name: trimmedName,
        address: normalizedAddress,
        roles: next.roles,
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to save access changes.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={
        confirmRemove
          ? "Remove access?"
          : existing
            ? "Edit access"
            : "Add person"
      }
      close={() => {
        if (!busy) onClose();
      }}
    >
      <div className="bl-stack">
        {confirmRemove ? (
          <>
            <PersonRow member={member} />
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
                autoComplete="name"
                placeholder="Full name"
                onChange={(e) => setNext({ ...next, name: e.target.value })}
              />
            </label>
            <label>
              Renown wallet address
              <input
                readOnly={existing}
                autoComplete="off"
                placeholder="0x…"
                value={next.address}
                onChange={(e) => setNext({ ...next, address: e.target.value })}
              />
            </label>
            <p className="bl-note">
              Confirm the public address with the person. Never enter a private
              key or recovery phrase.
            </p>
            <div>
              {ROLES.map((role) => {
                const lockedAdmin = role === "admin" && (isLastAdmin || isSelf);
                return (
                  <label key={role} className="bl-check bm-option">
                    <input
                      type="checkbox"
                      checked={next.roles.includes(role)}
                      disabled={lockedAdmin}
                      onChange={(e) =>
                        setNext((prev) => ({
                          ...prev,
                          roles: e.target.checked
                            ? prev.roles.includes(role)
                              ? prev.roles
                              : [...prev.roles, role]
                            : prev.roles.filter((r) => r !== role),
                        }))
                      }
                    />
                    <span>
                      {ROLE_META[role].label}
                      <small>{ROLE_META[role].description}</small>
                    </span>
                  </label>
                );
              })}
            </div>
            {isLastAdmin || isSelf ? (
              <p className="bl-note">
                {isLastAdmin
                  ? "Keep at least one administrator."
                  : "Another administrator must change your administrator access."}
              </p>
            ) : null}
          </>
        )}

        {error ? (
          <div className="bl-callout" role="alert" data-tone="red">
            {error}
          </div>
        ) : null}

        <div className="bl-between">
          {existing && !confirmRemove && !isLastAdmin && !isSelf ? (
            <Button
              kind="danger"
              disabled={busy}
              onClick={() => setConfirmRemove(true)}
            >
              Remove access
            </Button>
          ) : (
            <span />
          )}
          <div className="bl-actions">
            <Button
              disabled={busy}
              onClick={() =>
                confirmRemove ? setConfirmRemove(false) : onClose()
              }
            >
              Cancel
            </Button>
            <Button kind="primary" disabled={busy} onClick={() => void submit()}>
              {busy
                ? "Saving…"
                : confirmRemove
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

/**
 * Organization team access & setup steps 2–3 (for administrators).
 * Matches `docs/design-system/access.tsx` and commits via `saveDirectory`.
 */
export function AccessView({
  directory,
  me,
  onCommit,
}: {
  directory: Directory;
  me: string;
  onCommit: (next: Directory) => Promise<void>;
}) {
  const [editing, setEditing] = useState<Member | null>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"People" | "Role permissions">("People");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewStep, setReviewStep] = useState(false);

  const { members, active } = directory;
  const missingRoles = ROLES.filter(
    (r) => !members.some((m) => m.roles.includes(r)),
  );
  const conflictMembers = members.filter(
    (m) =>
      m.roles.includes("contributor") &&
      (["reviewer", "payments"] as const).some(
        (r) =>
          !members.some(
            (other) =>
              other.address.toLowerCase() !== m.address.toLowerCase() &&
              other.roles.includes(r),
          ),
      ),
  );

  const trimmedQuery = query.trim().toLowerCase();
  const filteredPeople = trimmedQuery
    ? members.filter((m) =>
        [m.name, m.address, ...m.roles.map((r) => ROLE_META[r].label)]
          .join(" ")
          .toLowerCase()
          .includes(trimmedQuery),
      )
    : members;

  async function handleSaveMember(changed: Member | null) {
    if (!editing) return;
    const remaining = members.filter(
      (m) => m.address.toLowerCase() !== editing.address.toLowerCase(),
    );
    const nextMembers = changed ? [...remaining, changed] : remaining;
    await onCommit({
      ...directory,
      members: nextMembers,
    });
    setQuery("");
    setError("");
    setNotice(
      changed
        ? `Access saved for ${changed.name}.`
        : `Access removed for ${editing.name}.`,
    );
  }

  async function handleActivate() {
    setBusy(true);
    setError("");
    try {
      await onCommit({
        ...directory,
        active: true,
      });
      setNotice("Billing is active. Contributors can now submit invoices.");
      setReviewStep(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to activate Billing.",
      );
    } finally {
      setBusy(false);
    }
  }

  const displayedMembers = reviewStep ? members : filteredPeople;

  return (
    <section className="bm-access bl-stack" aria-label="People and access">
      <div className="bl-between">
        <div>
          <p className="bl-note">
            {active
              ? "Settings"
              : `Set up Billing · ${reviewStep ? "3 of 3" : "2 of 3"}`}{" "}
            / {directory.name}
          </p>
          <h1 tabIndex={-1}>
            {active
              ? "People and access"
              : reviewStep
                ? "Review and activate"
                : "Set up your team"}
          </h1>
        </div>
        {!reviewStep ? (
          <Button kind="primary" onClick={() => setEditing(EMPTY_MEMBER)}>
            <UserPlus aria-hidden="true" />
            Add person
          </Button>
        ) : null}
      </div>

      <div className="bl-callout" data-tone="blue">
        <LockKeyhole aria-hidden="true" />
        Access applies to {directory.name} only. Private drives and sign-in
        credentials stay with each user. Nobody can approve or pay their own
        invoices.
      </div>

      {!active ? (
        <div className="bm-steps">
          {ROLES.map((role) => {
            const { label, Icon } = ROLE_META[role];
            const count = members.filter((m) => m.roles.includes(role)).length;
            return (
              <div key={role} className="bl-panel">
                <span className="bl-row">
                  <Icon aria-hidden="true" />
                  {label}
                </span>
                <b>{count}</b>
              </div>
            );
          })}
        </div>
      ) : null}

      {!reviewStep ? (
        <div className="bl-between">
          <Segment
            label="Access settings"
            items={["People", "Role permissions"] as const}
            value={tab}
            change={setTab}
          />
          {tab === "People" ? (
            <div className="bm-search">
              <Search aria-hidden="true" />
              <input
                aria-label="Find a person"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a person or role"
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="bl-callout" data-tone="green">
          <Check aria-hidden="true" />
          {notice}
        </p>
      ) : null}

      {tab === "People" || reviewStep ? (
        <div className="bm-list">
          <div className="bl-between">
            <b className="bl-row">
              <UsersRound aria-hidden="true" />
              Members · {displayedMembers.length}
            </b>
            <span className="bl-note">Assigned roles</span>
          </div>
          {displayedMembers.map((member) => (
            <button
              type="button"
              key={member.address}
              disabled={reviewStep}
              className="bm-member"
              aria-label={`Edit ${member.name}`}
              onClick={() => setEditing(member)}
            >
              <PersonRow member={member} />
              <RoleBadges roles={member.roles} />
              {!reviewStep ? <ChevronRight aria-hidden="true" /> : null}
            </button>
          ))}
          {displayedMembers.length === 0 && !reviewStep ? (
            <p>No members match your search.</p>
          ) : null}
        </div>
      ) : (
        <div className="bm-list">
          {ROLES.map((role) => {
            const { label, description, Icon } = ROLE_META[role];
            return (
              <div className="bm-permission" key={role}>
                <b className="bl-row">
                  <Icon aria-hidden="true" />
                  {label}
                </b>
                <span>{description}</span>
              </div>
            );
          })}
          <p>
            Roles can be combined. Administrator access alone gives no access to
            invoices. Each person signs in with their approved Renown wallet.
          </p>
        </div>
      )}

      {missingRoles.length > 0 || conflictMembers.length > 0 ? (
        <p className="bl-callout" data-tone="amber">
          {missingRoles.length > 0
            ? `Assign ${missingRoles.map((r) => ROLE_META[r].label).join(", ")} to complete the workflow.`
            : `Assign a different reviewer and payment operator for ${conflictMembers.map((m) => m.name).join(", ")} to avoid self-approval.`}
        </p>
      ) : null}

      {!active ? (
        <>
          <p className="bl-note">
            {reviewStep
              ? "After activation, share this Billing drive with the approved team. Members choose their own private storage when they sign in."
              : "Add members by public wallet address. Each contributor needs someone else to review and pay their invoices."}
          </p>
          {error ? (
            <p role="alert" className="bl-callout" data-tone="red">
              {error}
            </p>
          ) : null}
          <div className="bl-actions">
            {reviewStep ? (
              <Button disabled={busy} onClick={() => setReviewStep(false)}>
                <ArrowLeft aria-hidden="true" />
                Back
              </Button>
            ) : null}
            <Button
              kind="primary"
              disabled={
                busy || missingRoles.length > 0 || conflictMembers.length > 0
              }
              onClick={() =>
                reviewStep ? void handleActivate() : setReviewStep(true)
              }
            >
              {busy
                ? "Activating…"
                : reviewStep
                  ? "Activate Billing"
                  : "Review setup"}
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </>
      ) : null}

      {editing ? (
        <EditMemberDialog
          member={editing}
          people={members}
          me={me}
          onSave={handleSaveMember}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

/**
 * Bootstrap step 1 of 3: only shown when `phase === "unconfigured" && me.canBootstrap`.
 * Matches `docs/design-system/access.tsx` and commits via `bootstrap`.
 */
export function BootstrapView({
  me,
  defaultAdminName,
  onBootstrap,
}: {
  me: string;
  defaultAdminName?: string;
  onBootstrap: (input: {
    name: string;
    admin: { name: string; address: string };
  }) => Promise<void>;
}) {
  const [orgName, setOrgName] = useState("");
  const [adminName, setAdminName] = useState(defaultAdminName ?? "");
  const [adminAddress, setAdminAddress] = useState(me);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const trimmedOrg = orgName.trim();
  const trimmedAdmin = adminName.trim();
  const normalizedAddress = adminAddress.trim().toLowerCase();
  const canSubmit =
    !busy &&
    trimmedOrg.length > 0 &&
    trimmedAdmin.length > 0 &&
    isValidAddress(normalizedAddress);

  async function handleStart() {
    if (!canSubmit) return;
    setBusy(true);
    setError("");
    try {
      await onBootstrap({
        name: trimmedOrg,
        admin: {
          name: trimmedAdmin,
          address: normalizedAddress,
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Setup failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bm-start bl-stack" aria-label="Set up Billing">
      <p className="bl-note">Set up Billing · 1 of 3</p>
      <h1 tabIndex={-1}>Choose an administrator</h1>
      <p>
        Only a listed Switchboard operator can start setup. The selected
        administrator signs in to add the team and activate Billing.
      </p>
      <label>
        Organization name
        <input
          value={orgName}
          onChange={(e) => setOrgName(e.target.value)}
          maxLength={70}
          placeholder="e.g. Powerhouse"
        />
      </label>
      <label>
        Administrator name
        <input
          value={adminName}
          onChange={(e) => setAdminName(e.target.value)}
          maxLength={70}
          placeholder="Full name"
        />
      </label>
      <label>
        Administrator’s Renown wallet
        <input
          value={adminAddress}
          onChange={(e) => setAdminAddress(e.target.value)}
          autoComplete="off"
          placeholder="0x…"
        />
      </label>
      <p className="bl-callout" data-tone="amber">
        <ShieldCheck aria-hidden="true" />
        Confirm the public wallet address. Only that account can continue setup.
      </p>
      {error ? (
        <p role="alert" className="bl-callout" data-tone="red">
          {error}
        </p>
      ) : null}
      <Button
        kind="primary"
        disabled={!canSubmit}
        onClick={() => void handleStart()}
      >
        {busy ? "Assigning…" : "Assign administrator"}
        <ChevronRight aria-hidden="true" />
      </Button>
    </section>
  );
}
