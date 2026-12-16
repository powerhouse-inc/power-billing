import { useState } from "react";
import type { ReactNode } from "react";
import { Building2, Clock3, RefreshCw, ShieldCheck } from "lucide-react";
import type {
  Directory,
  DirectoryHistoryPage,
  OrganizationBillingDetails,
  Policies,
  PolicyTurnOff,
  Workspace,
} from "../../../billing/protocol.js";
import {
  formatPolicyNames,
  formatRoleList,
  hasPendingPolicyRequestForAdmin,
  hasWorkspaceAbility,
  policyNamesFromTurnOff,
} from "../lib/policiesAndHistory.js";
import { shortAddress } from "../vocabulary.js";
import { AccessView } from "./AccessView.js";
import type { AccessTab } from "./AccessView.js";
import { OrganizationBillingDetailsPanel } from "./OrganizationBillingDetailsPanel.js";
import { ReadOnlyPoliciesPanel } from "./PoliciesPanel.js";
import { Button, Segment } from "./Primitives.js";

export type SettingsTab =
  | "Private workspace"
  | "People and access"
  | "Organization";

export function SettingsView({
  workspace,
  address,
  displayName,
  endpointUrl,
  refreshing,
  privateSettings,
  onCommitDirectory,
  onSetPolicies,
  onSetBillingDetails,
  onRequestPolicyOff,
  onConfirmPolicyOff,
  onCancelPolicyOff,
  onLoadDirectoryHistory,
  onRefresh,
  routeTab,
  routeAccessTab,
  onSettingsTabChange,
}: {
  workspace: Workspace | null;
  address: string;
  displayName: string;
  endpointUrl: string | null;
  refreshing?: boolean;
  privateSettings: ReactNode;
  onCommitDirectory: (next: Directory) => Promise<void>;
  onSetPolicies?: (revision: number, next: Policies) => Promise<void>;
  onSetBillingDetails?: (
    revision: number,
    next: OrganizationBillingDetails,
  ) => Promise<void>;
  onRequestPolicyOff?: (turnOff: PolicyTurnOff) => Promise<void>;
  onConfirmPolicyOff?: (requestId: string) => Promise<void>;
  onCancelPolicyOff?: (requestId: string) => Promise<void>;
  onLoadDirectoryHistory?: (opts?: {
    before?: string | null;
    limit?: number;
  }) => Promise<DirectoryHistoryPage>;
  onRefresh: () => void | Promise<void>;
  /** URL-backed Settings section. Omit to keep the tab inside this view. */
  routeTab?: SettingsTab | null;
  /** URL-backed People and access tab. */
  routeAccessTab?: AccessTab;
  onSettingsTabChange?: (next: {
    tab: SettingsTab;
    accessTab: AccessTab;
  }) => void;
}) {
  const hasDirectory = Boolean(workspace?.directory);
  const isFormerMember = Boolean(workspace?.me.former);
  const isMember = Boolean(
    workspace && workspace.organization && workspace.me.roles.length > 0,
  );
  const isAdminWithoutContributor = Boolean(
    workspace?.me.roles.includes("admin") &&
    !workspace.me.roles.includes("contributor"),
  );
  const canEditBillingDetails =
    hasDirectory &&
    hasWorkspaceAbility(workspace, "setBillingDetails") &&
    Boolean(onSetBillingDetails);
  const policyRequest = workspace?.policyRequest ?? null;
  const policyRequestWaitingForMe = hasPendingPolicyRequestForAdmin(workspace);
  const canManagePolicies =
    hasDirectory &&
    (hasWorkspaceAbility(workspace, "setPolicies") ||
      hasWorkspaceAbility(workspace, "requestPolicyOff") ||
      hasWorkspaceAbility(workspace, "confirmPolicyOff") ||
      hasWorkspaceAbility(workspace, "cancelPolicyOff"));
  const tabs: SettingsTab[] = hasDirectory
    ? ["People and access", "Private workspace", "Organization"]
    : isFormerMember
      ? ["Private workspace", "Organization"]
      : workspace?.phase === "active" && workspace.me.roles.length > 0
        ? ["Private workspace", "Organization"]
        : ["Private workspace"];

  // Finance users without the contributor role have no drafts of their own, so
  // they open on Organization, not Private workspace (D19).
  const defaultTab: SettingsTab = hasDirectory
    ? "People and access"
    : isFormerMember
      ? "Organization"
      : workspace?.phase === "active" &&
          workspace.me.roles.length > 0 &&
          !workspace.me.roles.includes("contributor")
        ? "Organization"
        : "Private workspace";
  const [localTab, setLocalTab] = useState<SettingsTab | null>(null);
  const [localAccessTab, setLocalAccessTab] = useState<AccessTab>("People");
  const controlledTab = routeTab !== undefined;
  const controlledAccessTab = routeAccessTab !== undefined;
  const selectedTab = routeTab !== undefined ? routeTab : localTab;
  const selectedAccessTab = routeAccessTab ?? localAccessTab;
  const effectiveTab: SettingsTab =
    selectedTab && tabs.includes(selectedTab)
      ? selectedTab
      : tabs.includes(defaultTab)
        ? defaultTab
        : tabs[0];

  function changeTab(next: SettingsTab, nextAccessTab?: AccessTab) {
    const accessTab: AccessTab =
      next === "People and access" ? (nextAccessTab ?? "People") : "People";
    if (!controlledTab) setLocalTab(next);
    if (!controlledAccessTab) setLocalAccessTab(accessTab);
    onSettingsTabChange?.({ tab: next, accessTab });
  }

  function changeAccessTab(next: AccessTab) {
    if (!controlledTab) setLocalTab("People and access");
    if (!controlledAccessTab) setLocalAccessTab(next);
    onSettingsTabChange?.({ tab: "People and access", accessTab: next });
  }

  function openPoliciesTab() {
    changeTab("People and access", "Policies");
  }

  const tabControl =
    tabs.length > 1 ? (
      <Segment
        label="Settings sections"
        items={tabs}
        value={effectiveTab}
        badges={
          policyRequestWaitingForMe ? { "People and access": 1 } : undefined
        }
        change={(next) => changeTab(next)}
      />
    ) : null;

  // D1: When People and access is open, AccessView owns the single page <h1>
  if (effectiveTab === "People and access" && workspace?.directory) {
    return (
      <div className="bl-stack bl-settings">
        <AccessView
          directory={workspace.directory}
          me={workspace.me.address}
          policies={workspace.policies ?? null}
          policyRequest={policyRequest}
          can={workspace.can}
          tab={selectedAccessTab}
          onTabChange={changeAccessTab}
          headerAccessory={tabControl}
          onCommit={onCommitDirectory}
          onSetPolicies={onSetPolicies}
          onRequestPolicyOff={onRequestPolicyOff}
          onConfirmPolicyOff={onConfirmPolicyOff}
          onCancelPolicyOff={onCancelPolicyOff}
          onLoadDirectoryHistory={onLoadDirectoryHistory}
          onReloadWorkspace={async () => {
            await onRefresh();
          }}
        />
      </div>
    );
  }

  return (
    <div className="bl-stack bl-settings">
      <div className="bl-between">
        <h1 tabIndex={-1}>Settings</h1>
        {tabControl}
      </div>

      {policyRequest && policyRequestWaitingForMe ? (
        <div
          className="bl-callout bm-policy-notice bl-settings-narrow"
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
            {canManagePolicies ? (
              <Button kind="primary" onClick={openPoliciesTab}>
                Review request
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {effectiveTab === "Private workspace" ? (
        <div className="bl-stack bl-settings-narrow">
          <section className="bl-panel bl-stack" aria-label="Private workspace">
            <h2>Private workspace</h2>
            <p className="bl-note">
              Choose where new drafts are saved. Existing drafts stay where they
              were created. Download any draft as a .phd file to keep a backup.
            </p>
            {isAdminWithoutContributor ? (
              <p className="bl-callout" data-tone="slate" role="note">
                Add yourself as a Contributor to create your own invoices.
              </p>
            ) : null}
            <div>{privateSettings}</div>
          </section>
        </div>
      ) : null}

      {effectiveTab === "Organization" ? (
        <div className="bl-stack bl-settings-narrow">
          <section
            className="bl-panel bl-stack"
            aria-label="Organization workspace"
          >
            <div className="bl-between">
              <div className="bl-row">
                <Building2 aria-hidden="true" />
                <h2>{workspace?.organization?.name || "Organization"}</h2>
              </div>
              <Button disabled={refreshing} onClick={() => void onRefresh()}>
                <span
                  className={refreshing ? "bl-spin" : undefined}
                  aria-hidden="true"
                >
                  <RefreshCw aria-hidden="true" />
                </span>
                {refreshing ? "Refreshing…" : "Refresh"}
              </Button>
            </div>
            <dl className="bl-properties">
              <div>
                <dt>Status</dt>
                <dd>
                  {workspace
                    ? workspace.phase === "active"
                      ? "Active"
                      : workspace.phase === "setup"
                        ? "Setup in progress"
                        : "Not configured"
                    : "Unavailable"}
                </dd>
              </div>
              <div>
                <dt>Signed-in Renown account</dt>
                <dd>
                  {workspace?.me.name || displayName} ({shortAddress(address)})
                </dd>
              </div>
              <div>
                <dt>Assigned roles</dt>
                <dd>
                  {workspace && workspace.me.roles.length > 0
                    ? formatRoleList(workspace.me.roles)
                    : workspace?.me.former
                      ? "Former member"
                      : "None"}
                </dd>
              </div>
              <div>
                <dt>Organization Billing API</dt>
                <dd className="bl-mono">
                  {endpointUrl || "No Switchboard connected"}
                </dd>
              </div>
            </dl>
            <div className="bl-callout" data-tone="slate">
              <ShieldCheck aria-hidden="true" />
              Credentials are sent only to the Switchboard serving this opened
              drive. Roles are enforced on the server for every request.
            </div>
          </section>

          {isMember ? (
            <OrganizationBillingDetailsPanel
              billingDetails={workspace?.billingDetails ?? null}
              revision={workspace?.directory?.revision ?? null}
              canEdit={canEditBillingDetails}
              onSave={onSetBillingDetails}
            />
          ) : null}

          {workspace?.policies ? (
            <ReadOnlyPoliciesPanel
              policies={workspace.policies}
              policyRequest={policyRequest}
              onManagePolicies={canManagePolicies ? openPoliciesTab : undefined}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
