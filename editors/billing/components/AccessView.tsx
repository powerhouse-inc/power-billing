import { useId, useState } from "react";
import type { ReactNode } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  ClipboardCheck,
  Clock3,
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
import type {
  Directory,
  DirectoryHistoryPage,
  Member,
  Policies,
  PolicyRequest,
  PolicyTurnOff,
  Role,
  WorkspaceAbility,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import {
  canAdminChangeOwnRoles,
  formatPolicyNames,
  policyNamesFromTurnOff,
} from "../lib/policiesAndHistory.js";
import { shortAddress } from "../vocabulary.js";
import type { Tone } from "../vocabulary.js";
import { DirectoryChangesPanel } from "./DirectoryChangesPanel.js";
import { AdminPoliciesPanel } from "./PoliciesPanel.js";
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
        <span className="bl-badge" key={role} data-tone={ROLE_META[role].tone}>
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

type MemberFieldErrors = {
  name?: string;
  address?: string;
  roles?: string;
};

function EditMemberDialog({
  member,
  people,
  me,
  canChangeOwnRoles,
  onSave,
  onClose,
}: {
  member: Member;
  people: readonly Member[];
  me: string;
  canChangeOwnRoles: boolean;
  onSave: (changed: Member | null) => Promise<void>;
  onClose: () => void;
}) {
  const [next, setNext] = useState<Member>(member);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<MemberFieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const nameErrId = useId();
  const addrErrId = useId();
  const rolesErrId = useId();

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
      setFieldErrors({});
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
    const nextFieldErrors: MemberFieldErrors = {};

    if (!trimmedName) {
      nextFieldErrors.name = "Enter a display name.";
    }
    if (!isValidAddress(normalizedAddress)) {
      nextFieldErrors.address =
        "Enter a valid 0x Renown wallet address (not the zero address).";
    } else if (
      !existing &&
      people.some((m) => m.address.toLowerCase() === normalizedAddress)
    ) {
      nextFieldErrors.address =
        "This wallet already has access. Edit the existing member instead.";
    }
    if (next.roles.length === 0) {
      nextFieldErrors.roles = "Assign at least one role.";
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setError("");
      return;
    }

    setBusy(true);
    setError("");
    setFieldErrors({});
    try {
      await onSave({
        name: trimmedName,
        address: normalizedAddress,
        roles: next.roles,
      });
      onClose();
    } catch (err) {
      if (err instanceof BillingCommandError && err.field) {
        if (err.field.endsWith(".name")) {
          setFieldErrors({ name: err.message });
        } else if (err.field.endsWith(".address")) {
          setFieldErrors({ address: err.message });
        } else if (err.field.endsWith(".roles")) {
          setFieldErrors({ roles: err.message });
        } else {
          setError(`${err.message} (${err.field})`);
        }
      } else {
        setError(
          err instanceof Error ? err.message : "Unable to save access changes.",
        );
      }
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
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? nameErrId : undefined}
                onChange={(e) => {
                  setNext({ ...next, name: e.target.value });
                  if (fieldErrors.name)
                    setFieldErrors((prev) => ({ ...prev, name: undefined }));
                }}
              />
              {fieldErrors.name ? (
                <span id={nameErrId} role="alert" className="bl-field-error">
                  {fieldErrors.name}
                </span>
              ) : null}
            </label>
            <label>
              Renown wallet address
              <input
                readOnly={existing}
                autoComplete="off"
                placeholder="0x…"
                value={next.address}
                aria-invalid={Boolean(fieldErrors.address)}
                aria-describedby={fieldErrors.address ? addrErrId : undefined}
                onChange={(e) => {
                  setNext({ ...next, address: e.target.value });
                  if (fieldErrors.address)
                    setFieldErrors((prev) => ({ ...prev, address: undefined }));
                }}
              />
              {fieldErrors.address ? (
                <span id={addrErrId} role="alert" className="bl-field-error">
                  {fieldErrors.address}
                </span>
              ) : null}
            </label>
            <p className="bl-note">
              Confirm the public address with the person. Never enter a private
              key or recovery phrase.
            </p>
            <div aria-describedby={fieldErrors.roles ? rolesErrId : undefined}>
              {ROLES.map((role) => {
                const ownRolesLocked = isSelf && !canChangeOwnRoles;
                const lockedRole =
                  ownRolesLocked ||
                  (role === "admin" && (isLastAdmin || isSelf));
                return (
                  <label key={role} className="bl-check bm-option">
                    <input
                      type="checkbox"
                      checked={next.roles.includes(role)}
                      disabled={lockedRole}
                      onChange={(e) => {
                        setNext((prev) => ({
                          ...prev,
                          roles: e.target.checked
                            ? prev.roles.includes(role)
                              ? prev.roles
                              : [...prev.roles, role]
                            : prev.roles.filter((r) => r !== role),
                        }));
                        if (fieldErrors.roles)
                          setFieldErrors((prev) => ({
                            ...prev,
                            roles: undefined,
                          }));
                      }}
                    />
                    <span>
                      {ROLE_META[role].label}
                      <small>{ROLE_META[role].description}</small>
                    </span>
                  </label>
                );
              })}
              {fieldErrors.roles ? (
                <span id={rolesErrId} role="alert" className="bl-field-error">
                  {fieldErrors.roles}
                </span>
              ) : null}
            </div>
            {isSelf && !canChangeOwnRoles ? (
              <p className="bl-note">
                Only another administrator can change your roles. Ask another
                administrator to do it.
              </p>
            ) : isLastAdmin || isSelf ? (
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
            <Button
              kind="primary"
              disabled={busy}
              onClick={() => void submit()}
            >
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

export type AccessTab = "People" | "Policies" | "Changes" | "Role permissions";

/**
 * Organization team access & setup steps 2–3 (for administrators).
 * Matches `design-system/access.tsx` and commits via `saveDirectory`.
 */
export function AccessView({
  directory,
  me,
  policies = null,
  policyRequest = null,
  can,
  initialTab = "People",
  tab: controlledTab,
  onTabChange,
  headerAccessory,
  onCommit,
  onSetPolicies,
  onRequestPolicyOff,
  onConfirmPolicyOff,
  onCancelPolicyOff,
  onLoadDirectoryHistory,
  onReloadWorkspace,
  setupNotice = "",
  onActivated,
}: {
  directory: Directory;
  me: string;
  policies?: Policies | null;
  policyRequest?: PolicyRequest | null;
  can?: readonly WorkspaceAbility[];
  initialTab?: AccessTab;
  /** URL-backed tab. Omit to manage the tab inside AccessView. */
  tab?: AccessTab;
  onTabChange?: (tab: AccessTab) => void;
  headerAccessory?: ReactNode;
  onCommit: (next: Directory) => Promise<void>;
  onSetPolicies?: (revision: number, next: Policies) => Promise<void>;
  onRequestPolicyOff?: (turnOff: PolicyTurnOff) => Promise<void>;
  onConfirmPolicyOff?: (requestId: string) => Promise<void>;
  onCancelPolicyOff?: (requestId: string) => Promise<void>;
  onLoadDirectoryHistory?: (opts?: {
    before?: string | null;
    limit?: number;
  }) => Promise<DirectoryHistoryPage>;
  onReloadWorkspace?: () => Promise<void>;
  /** A setup step's result from the screen before this one (D12). */
  setupNotice?: string;
  /**
   * Called once Billing is active. The view is replaced by the screen the
   * administrator lands on, so that screen shows the message (D12).
   */
  onActivated?: (message: string) => void;
}) {
  const [editing, setEditing] = useState<{
    member: Member;
    revision: number;
  } | null>(null);
  const [query, setQuery] = useState("");
  const [localTab, setLocalTab] = useState<AccessTab>(initialTab);
  const selectedTab = controlledTab ?? localTab;
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewStep, setReviewStep] = useState(false);

  const canSaveDirectory =
    can === undefined ? true : can.includes("saveDirectory");
  const canOpenPoliciesTab = Boolean(
    policies &&
    onSetPolicies &&
    (can?.includes("setPolicies") ||
      can?.includes("requestPolicyOff") ||
      can?.includes("confirmPolicyOff") ||
      can?.includes("cancelPolicyOff")),
  );
  const canViewHistory = Boolean(
    can?.includes("directoryHistory") && onLoadDirectoryHistory,
  );
  const canChangeOwnRoles = canAdminChangeOwnRoles(can);
  const policyRequestWaitingForMe = Boolean(
    policyRequest && can?.includes("confirmPolicyOff"),
  );

  const availableTabs: AccessTab[] = [
    "People",
    ...(canOpenPoliciesTab ? (["Policies"] as const) : []),
    ...(canViewHistory ? (["Changes"] as const) : []),
    "Role permissions",
  ];
  const effectiveTab: AccessTab = availableTabs.includes(selectedTab)
    ? selectedTab
    : "People";

  function changeTab(next: AccessTab) {
    if (controlledTab === undefined) setLocalTab(next);
    onTabChange?.(next);
  }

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
    if (!canSaveDirectory || editing.revision !== directory.revision) {
      throw new Error(
        "Access changed while you were editing. Cancel and reopen the form to review the latest roles.",
      );
    }
    const remaining = members.filter(
      (m) => m.address.toLowerCase() !== editing.member.address.toLowerCase(),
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
        : `Access removed for ${editing.member.name}.`,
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
      const message =
        "Billing is active. Contributors can now submit invoices.";
      setReviewStep(false);
      if (onActivated) onActivated(message);
      else setNotice(message);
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
        <div className="bl-row" style={{ flexWrap: "wrap" }}>
          {headerAccessory}
          {!reviewStep && canSaveDirectory ? (
            <Button
              kind="primary"
              onClick={() =>
                setEditing({
                  member: EMPTY_MEMBER,
                  revision: directory.revision,
                })
              }
            >
              <UserPlus aria-hidden="true" />
              Add person
            </Button>
          ) : null}
        </div>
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
            items={availableTabs}
            value={effectiveTab}
            change={changeTab}
            badges={policyRequestWaitingForMe ? { Policies: 1 } : undefined}
          />
          {effectiveTab === "People" ? (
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

      {!reviewStep &&
      effectiveTab !== "Policies" &&
      policyRequest &&
      policyRequestWaitingForMe ? (
        <div
          className="bl-callout bm-policy-notice"
          data-tone="amber"
          role="region"
          aria-label="Policy request waiting for confirmation"
        >
          <Clock3 aria-hidden="true" />
          <div className="bl-between bl-flex-1">
            <span>
              <strong>{policyRequest.requestedByName}</strong> asked to turn off{" "}
              {formatPolicyNames(policyNamesFromTurnOff(policyRequest.turnOff))}
              . Review in Policies to confirm or decline.
            </span>
            {canOpenPoliciesTab ? (
              <Button kind="primary" onClick={() => changeTab("Policies")}>
                Review in Policies
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {effectiveTab !== "Policies" ? (
        <div role="status" aria-live="polite">
          {notice || setupNotice ? (
            <p className="bl-callout" data-tone="green">
              <Check aria-hidden="true" />
              {notice || setupNotice}
            </p>
          ) : null}
        </div>
      ) : null}

      {effectiveTab === "People" || reviewStep ? (
        <div className="bm-list">
          <div className="bl-between">
            <b className="bl-row">
              <UsersRound aria-hidden="true" />
              Members · {displayedMembers.length}
            </b>
            <span className="bl-note">Assigned roles</span>
          </div>
          {displayedMembers.map((member) =>
            // Step 3 review rows and read-only lists are not controls. An
            // editable row's name is its text: person, wallet and roles
            // (WCAG 2.5.3, design-system/access.tsx).
            reviewStep || !canSaveDirectory ? (
              <div key={member.address} className="bm-member">
                <PersonRow member={member} />
                <RoleBadges roles={member.roles} />
              </div>
            ) : (
              <button
                type="button"
                key={member.address}
                className="bm-member"
                onClick={() =>
                  setEditing({ member, revision: directory.revision })
                }
              >
                <span className="bl-sr-only">Edit access: </span>
                <PersonRow member={member} />
                <RoleBadges roles={member.roles} />
                <ChevronRight aria-hidden="true" />
              </button>
            ),
          )}
          {displayedMembers.length === 0 && !reviewStep ? (
            <p>No members match your search.</p>
          ) : null}
        </div>
      ) : effectiveTab === "Policies" &&
        canOpenPoliciesTab &&
        policies &&
        onSetPolicies ? (
        <AdminPoliciesPanel
          policies={policies}
          policyRequest={policyRequest}
          revision={directory.revision}
          me={me}
          can={can}
          onSetPolicies={onSetPolicies}
          onRequestPolicyOff={onRequestPolicyOff}
          onConfirmPolicyOff={onConfirmPolicyOff}
          onCancelPolicyOff={onCancelPolicyOff}
          onReloadWorkspace={onReloadWorkspace}
        />
      ) : effectiveTab === "Changes" &&
        canViewHistory &&
        onLoadDirectoryHistory ? (
        <DirectoryChangesPanel
          revision={directory.revision}
          policyRequestId={policyRequest?.id ?? null}
          onLoadPage={onLoadDirectoryHistory}
        />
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
          member={editing.member}
          people={members}
          me={me}
          canChangeOwnRoles={canChangeOwnRoles}
          onSave={handleSaveMember}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

type BootstrapFieldErrors = {
  orgName?: string;
  adminName?: string;
  adminAddress?: string;
};

/**
 * Bootstrap step 1 of 3: only shown when `phase === "unconfigured" && me.canBootstrap`.
 * Matches `design-system/access.tsx` and commits via `bootstrap`.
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
  const [fieldErrors, setFieldErrors] = useState<BootstrapFieldErrors>({});

  const orgErrId = useId();
  const adminNameErrId = useId();
  const adminAddrErrId = useId();

  const trimmedOrg = orgName.trim();
  const trimmedAdmin = adminName.trim();
  const normalizedAddress = adminAddress.trim().toLowerCase();
  const canSubmit =
    !busy &&
    trimmedOrg.length > 0 &&
    trimmedAdmin.length > 0 &&
    isValidAddress(normalizedAddress);

  async function handleStart() {
    const nextFieldErrors: BootstrapFieldErrors = {};
    if (!trimmedOrg) nextFieldErrors.orgName = "Enter an organization name.";
    if (!trimmedAdmin)
      nextFieldErrors.adminName = "Enter an administrator name.";
    if (!isValidAddress(normalizedAddress)) {
      nextFieldErrors.adminAddress =
        "Enter a valid 0x Renown wallet address (not the zero address).";
    }
    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setError("");
      return;
    }

    setBusy(true);
    setError("");
    setFieldErrors({});
    try {
      await onBootstrap({
        name: trimmedOrg,
        admin: {
          name: trimmedAdmin,
          address: normalizedAddress,
        },
      });
    } catch (err) {
      if (err instanceof BillingCommandError && err.field) {
        if (err.field === "name") {
          setFieldErrors({ orgName: err.message });
        } else if (err.field === "admin.name") {
          setFieldErrors({ adminName: err.message });
        } else if (err.field === "admin.address") {
          setFieldErrors({ adminAddress: err.message });
        } else {
          setError(`${err.message} (${err.field})`);
        }
      } else {
        setError(err instanceof Error ? err.message : "Setup failed.");
      }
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
      <p className="bl-note">
        Use an empty drive. Every member can read what the drive holds.
      </p>
      <label>
        Organization name
        <input
          value={orgName}
          onChange={(e) => {
            setOrgName(e.target.value);
            if (fieldErrors.orgName)
              setFieldErrors((prev) => ({ ...prev, orgName: undefined }));
          }}
          maxLength={70}
          placeholder="e.g. Powerhouse"
          aria-invalid={Boolean(fieldErrors.orgName)}
          aria-describedby={fieldErrors.orgName ? orgErrId : undefined}
        />
        {fieldErrors.orgName ? (
          <span id={orgErrId} role="alert" className="bl-field-error">
            {fieldErrors.orgName}
          </span>
        ) : null}
      </label>
      <label>
        Administrator name
        <input
          value={adminName}
          onChange={(e) => {
            setAdminName(e.target.value);
            if (fieldErrors.adminName)
              setFieldErrors((prev) => ({ ...prev, adminName: undefined }));
          }}
          maxLength={70}
          placeholder="Full name"
          aria-invalid={Boolean(fieldErrors.adminName)}
          aria-describedby={fieldErrors.adminName ? adminNameErrId : undefined}
        />
        {fieldErrors.adminName ? (
          <span id={adminNameErrId} role="alert" className="bl-field-error">
            {fieldErrors.adminName}
          </span>
        ) : null}
      </label>
      <label>
        Administrator’s Renown wallet
        <input
          value={adminAddress}
          onChange={(e) => {
            setAdminAddress(e.target.value);
            if (fieldErrors.adminAddress)
              setFieldErrors((prev) => ({ ...prev, adminAddress: undefined }));
          }}
          autoComplete="off"
          placeholder="0x…"
          aria-invalid={Boolean(fieldErrors.adminAddress)}
          aria-describedby={
            fieldErrors.adminAddress ? adminAddrErrId : undefined
          }
        />
        {fieldErrors.adminAddress ? (
          <span id={adminAddrErrId} role="alert" className="bl-field-error">
            {fieldErrors.adminAddress}
          </span>
        ) : null}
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
