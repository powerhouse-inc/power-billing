import { readFileSync } from "node:fs";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BILLING_PROTOCOL_VERSION } from "../../../billing/protocol.js";
import type {
  Directory,
  DirectoryHistoryPage,
  Policies,
  PolicyRequest,
  Workspace,
  WorkspaceAbility,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import { AccessView } from "./AccessView.js";
import { BillingShell } from "./BillingShell.js";
import { DirectoryChangesPanel } from "./DirectoryChangesPanel.js";
import { AdminPoliciesPanel, ReadOnlyPoliciesPanel } from "./PoliciesPanel.js";
import { SettingsView } from "./SettingsView.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";
const CLAIRE = "0x3333333333333333333333333333333333333333";

function makeDirectory(overrides?: Partial<Directory>): Directory {
  return {
    name: "Powerhouse",
    active: true,
    revision: 7,
    members: [
      { address: ALICE, name: "Alice Admin", roles: ["admin", "contributor"] },
      { address: BOB, name: "Bob Admin", roles: ["admin"] },
      { address: CLAIRE, name: "Claire Reviewer", roles: ["reviewer"] },
    ],
    ...overrides,
  };
}

function makePolicies(overrides?: Partial<Policies>): Policies {
  return {
    separateApproverAndPayer: true,
    adminRoleChangesNeedAnotherAdmin: false,
    ...overrides,
  };
}

function makePolicyRequest(overrides?: Partial<PolicyRequest>): PolicyRequest {
  return {
    id: "req-1",
    turnOff: {
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
    },
    requestedBy: ALICE,
    requestedByName: "Alice Admin",
    requestedAt: "2026-12-16T09:30:00.000Z",
    ...overrides,
  };
}

function makeWorkspace(overrides?: Partial<Workspace>): Workspace {
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId: "drive-org-1",
    phase: "active",
    me: {
      address: BOB,
      name: "Bob Admin",
      roles: ["admin"],
      canBootstrap: false,
    },
    organization: { name: "Powerhouse", active: true },
    directory: makeDirectory(),
    mine: [],
    review: [],
    payments: [],
    serverTime: "2026-12-16T10:00:00.000Z",
    policies: makePolicies(),
    policyRequest: makePolicyRequest(),
    can: [
      "saveDirectory",
      "setPolicies",
      "directoryHistory",
      "changeOwnRoles",
      "confirmPolicyOff",
      "cancelPolicyOff",
    ],
    ...overrides,
  };
}

function findButton(tree: MountedTree, text: string) {
  return tree.container.findOne(
    (el) => el.tagName === "BUTTON" && el.textContent.includes(text),
  );
}

describe("PoliciesPanel and Settings two-administrator turn-off (ADR 0013)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("turning an off policy on sends setPolicies at once without a confirm dialog and reloads workspace", async () => {
    const onSetPolicies = vi.fn(() => Promise.resolve());
    const onRequestPolicyOff = vi.fn(() => Promise.resolve());
    const onReloadWorkspace = vi.fn(() => Promise.resolve());

    mounted = mountReact(
      <AdminPoliciesPanel
        policies={makePolicies({
          separateApproverAndPayer: false,
          adminRoleChangesNeedAnotherAdmin: false,
        })}
        policyRequest={null}
        revision={5}
        me={ALICE}
        can={["saveDirectory", "setPolicies", "directoryHistory"]}
        onSetPolicies={onSetPolicies}
        onRequestPolicyOff={onRequestPolicyOff}
        onReloadWorkspace={onReloadWorkspace}
      />,
    );

    const switches = mounted.container.findAll(
      (el) => el.getAttribute("role") === "switch",
    );
    expect(switches).toHaveLength(2);

    await act(async () => {
      switches[1]?.click();
      await Promise.resolve();
    });

    expect(onSetPolicies).toHaveBeenCalledWith(5, {
      separateApproverAndPayer: false,
      adminRoleChangesNeedAnotherAdmin: true,
    });
    expect(onRequestPolicyOff).not.toHaveBeenCalled();
    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
    expect(
      mounted.container.findOne((el) => el.tagName === "DIALOG"),
    ).toBeNull();
  });

  it("turning an on policy off opens a confirm dialog and sends requestPolicyOff (never setPolicies)", async () => {
    const onSetPolicies = vi.fn(() => Promise.resolve());
    const onRequestPolicyOff = vi.fn(() => Promise.resolve());
    const onReloadWorkspace = vi.fn(() => Promise.resolve());

    mounted = mountReact(
      <AdminPoliciesPanel
        policies={makePolicies({
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: false,
        })}
        policyRequest={null}
        revision={7}
        me={ALICE}
        can={[
          "saveDirectory",
          "setPolicies",
          "directoryHistory",
          "requestPolicyOff",
        ]}
        onSetPolicies={onSetPolicies}
        onRequestPolicyOff={onRequestPolicyOff}
        onReloadWorkspace={onReloadWorkspace}
      />,
    );

    const switches = mounted.container.findAll(
      (el) => el.getAttribute("role") === "switch",
    );
    expect(switches[0]?.getAttribute("aria-checked")).toBe("true");
    expect(switches[0]?.disabled).toBe(false);

    // Clicking the on switch opens the confirm dialog and does NOT call setPolicies or requestPolicyOff yet
    act(() => {
      switches[0]?.click();
    });
    expect(onSetPolicies).not.toHaveBeenCalled();
    expect(onRequestPolicyOff).not.toHaveBeenCalled();

    const dialog = mounted.container.findOne((el) => el.tagName === "DIALOG");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain(
      "Ask another administrator to turn this off",
    );
    expect(dialog?.textContent).toContain("safeguard");
    // Focus moved inside the dialog (to Cancel button)
    const cancelBtn = findButton(mounted, "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    // Confirming sends requestPolicyOff for that policy only
    const confirmBtn = findButton(mounted, "Ask another administrator");
    expect(confirmBtn).not.toBeNull();
    await act(async () => {
      confirmBtn?.click();
      await Promise.resolve();
    });

    expect(onSetPolicies).not.toHaveBeenCalled();
    expect(onRequestPolicyOff).toHaveBeenCalledWith({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
    });
    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
    expect(
      mounted.container.findOne((el) => el.tagName === "DIALOG"),
    ).toBeNull();
  });

  it("requester view shows waiting message, time asked, disabled on switch, and Withdraw button calling cancelPolicyOff", async () => {
    const onCancelPolicyOff = vi.fn(() => Promise.resolve());
    const onConfirmPolicyOff = vi.fn(() => Promise.resolve());
    const onReloadWorkspace = vi.fn(() => Promise.resolve());

    mounted = mountReact(
      <AdminPoliciesPanel
        policies={makePolicies({ separateApproverAndPayer: true })}
        policyRequest={makePolicyRequest()}
        revision={7}
        me={ALICE}
        can={[
          "saveDirectory",
          "setPolicies",
          "directoryHistory",
          "cancelPolicyOff",
        ]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onConfirmPolicyOff={onConfirmPolicyOff}
        onCancelPolicyOff={onCancelPolicyOff}
        onReloadWorkspace={onReloadWorkspace}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Waiting for another administrator to confirm");
    expect(text).toContain(
      '"Payment must be made by someone other than the approver"',
    );
    const timeEl = mounted.container.findOne((el) => el.tagName === "TIME");
    expect(timeEl?.getAttribute("datetime")).toBe("2026-12-16T09:30:00.000Z");

    // Switch still reflects current state (On) and is not toggleable while request is open
    const switches = mounted.container.findAll(
      (el) => el.getAttribute("role") === "switch",
    );
    expect(switches[0]?.getAttribute("aria-checked")).toBe("true");
    expect(switches[0]?.disabled).toBe(true);
    // Second policy (Off) can still be turned on at once
    expect(switches[1]?.getAttribute("aria-checked")).toBe("false");
    expect(switches[1]?.disabled).toBe(false);

    // No Confirm button for requester; Withdraw calls cancelPolicyOff
    expect(findButton(mounted, "Confirm")).toBeNull();
    const withdrawBtn = findButton(mounted, "Withdraw");
    expect(withdrawBtn).not.toBeNull();

    await act(async () => {
      withdrawBtn?.click();
      await Promise.resolve();
    });

    expect(onCancelPolicyOff).toHaveBeenCalledWith("req-1");
    expect(onConfirmPolicyOff).not.toHaveBeenCalled();
    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
  });

  it("tells the requester to withdraw their own open request instead of confirm or cancel it (15b)", () => {
    const bothOn = makePolicies({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: true,
    });
    mounted = mountReact(
      <AdminPoliciesPanel
        policies={bothOn}
        policyRequest={makePolicyRequest()}
        revision={7}
        me={ALICE}
        can={["saveDirectory", "setPolicies", "cancelPolicyOff"]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain(
      'Your request to turn off "Payment must be made by someone other than the approver" is waiting for another administrator. Withdraw it first to change this policy.',
    );
    expect(text).not.toContain("Another policy-off request is waiting.");

    // Other administrators keep the confirm or cancel line.
    mounted.rerender(
      <AdminPoliciesPanel
        policies={bothOn}
        policyRequest={makePolicyRequest()}
        revision={7}
        me={BOB}
        can={["confirmPolicyOff", "cancelPolicyOff"]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onConfirmPolicyOff={vi.fn(() => Promise.resolve())}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(mounted.container.textContent).toContain(
      "Another policy-off request is waiting. Confirm or cancel it first.",
    );
    expect(mounted.container.textContent).not.toContain("Withdraw it first");
  });

  it("drops the asked-to-turn-off green banner once the waiting card shows the open request (15b)", async () => {
    const onRequestPolicyOff = vi.fn(() => Promise.resolve());
    const onReloadWorkspace = vi.fn(() => Promise.resolve());
    const pair = (policyRequest: PolicyRequest | null) => (
      <AdminPoliciesPanel
        policies={makePolicies({
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: true,
        })}
        policyRequest={policyRequest}
        revision={7}
        me={ALICE}
        can={[
          "saveDirectory",
          "setPolicies",
          "requestPolicyOff",
          "cancelPolicyOff",
        ]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onRequestPolicyOff={onRequestPolicyOff}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
        onReloadWorkspace={onReloadWorkspace}
      />
    );
    mounted = mountReact(pair(null));
    act(() => {
      mounted?.container
        .findAll((el) => el.getAttribute("role") === "switch")[0]
        ?.click();
    });
    await act(async () => {
      findButton(mounted!, "Ask another administrator")?.click();
      await Promise.resolve();
    });
    expect(mounted.container.textContent).toContain(
      'Asked another administrator to turn off "Payment must be made by someone other than the approver".',
    );

    // After the reload shows the open request, the waiting card carries the
    // same information and the green banner is dropped.
    mounted.rerender(pair(makePolicyRequest()));
    const text = mounted.container.textContent;
    expect(text).toContain("Waiting for another administrator to confirm");
    expect(text).not.toContain("Asked another administrator to turn off");
  });

  it("closes confirmation when a refresh replaces the request", () => {
    const panel = (id: string) => (
      <AdminPoliciesPanel
        policies={makePolicies()}
        policyRequest={makePolicyRequest({ id })}
        revision={7}
        me={BOB}
        can={["confirmPolicyOff"]}
        onSetPolicies={vi.fn()}
        onConfirmPolicyOff={vi.fn()}
      />
    );
    mounted = mountReact(panel("first"));
    act(() => {
      findButton(mounted!, "Confirm")?.click();
    });
    expect(findButton(mounted, "Confirm turn off")).not.toBeNull();
    mounted.rerender(panel("replacement"));
    expect(findButton(mounted, "Confirm turn off")).toBeNull();
    expect(findButton(mounted, "Confirm")).not.toBeNull();
  });

  it("other-admin view shows requester name and policies, Confirm opens a confirm step naming what turns off, and Decline calls cancelPolicyOff", async () => {
    const onConfirmPolicyOff = vi.fn(() => Promise.resolve());
    const onCancelPolicyOff = vi.fn(() => Promise.resolve());
    const onReloadWorkspace = vi.fn(() => Promise.resolve());

    mounted = mountReact(
      <AdminPoliciesPanel
        policies={makePolicies({ separateApproverAndPayer: true })}
        policyRequest={makePolicyRequest()}
        revision={7}
        me={BOB}
        can={[
          "saveDirectory",
          "setPolicies",
          "directoryHistory",
          "confirmPolicyOff",
          "cancelPolicyOff",
        ]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onConfirmPolicyOff={onConfirmPolicyOff}
        onCancelPolicyOff={onCancelPolicyOff}
        onReloadWorkspace={onReloadWorkspace}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain(
      'Alice Admin asked to turn off "Payment must be made by someone other than the approver"',
    );

    const confirmBtn = findButton(mounted, "Confirm");
    const declineBtn = findButton(mounted, "Decline");
    expect(confirmBtn).not.toBeNull();
    expect(declineBtn).not.toBeNull();

    // Clicking Confirm opens a confirm dialog naming what turns off
    act(() => {
      confirmBtn?.click();
    });
    expect(onConfirmPolicyOff).not.toHaveBeenCalled();

    const dialog = mounted.container.findOne((el) => el.tagName === "DIALOG");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Turn off policy?");
    expect(dialog?.textContent).toContain(
      "Payment must be made by someone other than the approver",
    );
    expect(dialog?.textContent).toContain("Alice Admin");

    const confirmTurnOffBtn = findButton(mounted, "Confirm turn off");
    await act(async () => {
      confirmTurnOffBtn?.click();
      await Promise.resolve();
    });

    expect(onConfirmPolicyOff).toHaveBeenCalledWith("req-1");
    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);

    // Decline calls cancelPolicyOff directly
    await act(async () => {
      findButton(mounted!, "Decline")?.click();
      await Promise.resolve();
    });
    expect(onCancelPolicyOff).toHaveBeenCalledWith("req-1");
    expect(onReloadWorkspace).toHaveBeenCalledTimes(2);
  });

  it("non-admin view shows open policy-off request read-only without switches or action buttons", () => {
    mounted = mountReact(
      <ReadOnlyPoliciesPanel
        policies={makePolicies({ separateApproverAndPayer: true })}
        policyRequest={makePolicyRequest()}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Read-only");
    expect(text).toContain(
      'Alice Admin asked to turn off "Payment must be made by someone other than the approver"',
    );
    expect(text).toContain("Waiting for another administrator to confirm");
    expect(text).toContain("Turn-off requested");
    expect(
      mounted.container.findAll((el) => el.getAttribute("role") === "switch"),
    ).toHaveLength(0);
    expect(findButton(mounted, "Confirm")).toBeNull();
    expect(findButton(mounted, "Decline")).toBeNull();
    expect(findButton(mounted, "Withdraw")).toBeNull();
  });

  it("gives read-only policy names the admin heading style, secondary description style, and a flexible text column (15b)", () => {
    mounted = mountReact(
      <ReadOnlyPoliciesPanel
        policies={makePolicies({
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: false,
        })}
        policyRequest={null}
      />,
    );
    const labels = mounted.container.findAll((el) =>
      el.className.includes("bm-policy-label"),
    );
    expect(labels.map((el) => el.textContent)).toEqual([
      "Payment must be made by someone other than the approver",
      "Only another admin can change your roles",
    ]);
    expect(
      mounted.container.findOne(
        (el) =>
          el.className.includes("bl-note") &&
          el.textContent.includes("accepted an invoice cannot schedule"),
      ),
    ).not.toBeNull();

    const billingCss = readFileSync("design-system/billing.css", "utf8");
    expect(billingCss).not.toMatch(
      /\.billing \.bm-policy-readonly dt\s*\{[^}]*max-width:\s*58ch/,
    );
    expect(billingCss).toMatch(
      /\.billing \.bm-policy-readonly > div\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) auto/,
    );
  });

  it("drives every button strictly from server `can` keys rather than client role checks", () => {
    // Other admin by address (BOB !== ALICE), but server `can` omits confirmPolicyOff and cancelPolicyOff
    mounted = mountReact(
      <AdminPoliciesPanel
        policies={makePolicies({ separateApproverAndPayer: true })}
        policyRequest={makePolicyRequest()}
        revision={7}
        me={BOB}
        can={[]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onRequestPolicyOff={vi.fn(() => Promise.resolve())}
        onConfirmPolicyOff={vi.fn(() => Promise.resolve())}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
      />,
    );

    expect(findButton(mounted, "Confirm")).toBeNull();
    expect(findButton(mounted, "Decline")).toBeNull();
    expect(findButton(mounted, "Withdraw")).toBeNull();
    const switches = mounted.container.findAll(
      (el) => el.getAttribute("role") === "switch",
    );
    expect(switches.every((sw) => sw.disabled)).toBe(true);

    // Rerender with only confirmPolicyOff (no cancelPolicyOff)
    mounted.rerender(
      <AdminPoliciesPanel
        policies={makePolicies({ separateApproverAndPayer: true })}
        policyRequest={makePolicyRequest()}
        revision={7}
        me={BOB}
        can={["confirmPolicyOff"]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onConfirmPolicyOff={vi.fn(() => Promise.resolve())}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(findButton(mounted, "Confirm")).not.toBeNull();
    expect(findButton(mounted, "Decline")).toBeNull();

    // Rerender with only cancelPolicyOff (no confirmPolicyOff)
    mounted.rerender(
      <AdminPoliciesPanel
        policies={makePolicies({ separateApproverAndPayer: true })}
        policyRequest={makePolicyRequest()}
        revision={7}
        me={BOB}
        can={["cancelPolicyOff"]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onConfirmPolicyOff={vi.fn(() => Promise.resolve())}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(findButton(mounted, "Confirm")).toBeNull();
    expect(findButton(mounted, "Decline")).not.toBeNull();
  });

  it("shows SECOND_ADMIN_REQUIRED plainly next to the switch (both proactively from `can` and on server refusal) and reloads workspace", async () => {
    // 1. Proactively when server `can` omits requestPolicyOff (sole administrator)
    mounted = mountReact(
      <AdminPoliciesPanel
        policies={makePolicies({ separateApproverAndPayer: true })}
        policyRequest={null}
        revision={7}
        me={ALICE}
        can={["saveDirectory", "setPolicies", "directoryHistory"]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onRequestPolicyOff={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(mounted.container.textContent).toContain(
      "Add another administrator first.",
    );
    const soleSwitch = mounted.container.findAll(
      (el) => el.getAttribute("role") === "switch",
    )[0];
    expect(soleSwitch.disabled).toBe(true);
    mounted.unmount();

    // 2. Reactively when server refuses requestPolicyOff with SECOND_ADMIN_REQUIRED
    const onReloadWorkspace = vi.fn(() => Promise.resolve());
    const onRequestPolicyOff = vi.fn(() =>
      Promise.reject(
        new BillingCommandError({
          code: "SECOND_ADMIN_REQUIRED",
          message:
            "Turning a policy off needs another administrator to confirm. Add another administrator first.",
        }),
      ),
    );

    mounted = mountReact(
      <AdminPoliciesPanel
        policies={makePolicies({ separateApproverAndPayer: true })}
        policyRequest={null}
        revision={7}
        me={ALICE}
        can={[
          "saveDirectory",
          "setPolicies",
          "directoryHistory",
          "requestPolicyOff",
        ]}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onRequestPolicyOff={onRequestPolicyOff}
        onReloadWorkspace={onReloadWorkspace}
      />,
    );

    act(() => {
      mounted?.container
        .findAll((el) => el.getAttribute("role") === "switch")[0]
        ?.click();
    });
    await act(async () => {
      findButton(mounted!, "Ask another administrator")?.click();
      await Promise.resolve();
    });

    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
    const alert = mounted.container.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alert?.textContent).toContain("Add another administrator first.");
    const hint = mounted.container.findOne((el) =>
      el.className.includes("bm-policy-hint"),
    );
    expect(hint?.textContent).toContain("Add another administrator first.");
  });

  it("shows INVALID_STATE, NOT_FOUND, and FORBIDDEN refusals in alert style and reloads workspace after each", async () => {
    const cases: Array<{
      code: "INVALID_STATE" | "NOT_FOUND" | "FORBIDDEN";
      message: string;
    }> = [
      {
        code: "INVALID_STATE",
        message:
          "A request to turn a policy off is already waiting. Confirm or cancel it first.",
      },
      {
        code: "NOT_FOUND",
        message:
          "This request to turn a policy off is no longer open. Reload to see the current one.",
      },
      {
        code: "FORBIDDEN",
        message: "Only an administrator can change these settings.",
      },
    ];

    for (const testCase of cases) {
      const onReloadWorkspace = vi.fn(() => Promise.resolve());
      const onCancelPolicyOff = vi.fn(() =>
        Promise.reject(
          new BillingCommandError({
            code: testCase.code,
            message: testCase.message,
          }),
        ),
      );

      mounted = mountReact(
        <AdminPoliciesPanel
          policies={makePolicies({ separateApproverAndPayer: true })}
          policyRequest={makePolicyRequest()}
          revision={7}
          me={BOB}
          can={["setPolicies", "confirmPolicyOff", "cancelPolicyOff"]}
          onSetPolicies={vi.fn(() => Promise.resolve())}
          onCancelPolicyOff={onCancelPolicyOff}
          onReloadWorkspace={onReloadWorkspace}
        />,
      );

      await act(async () => {
        findButton(mounted!, "Decline")?.click();
        await Promise.resolve();
      });

      expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
      const alert = mounted.container.findOne(
        (el) => el.getAttribute("role") === "alert",
      );
      expect(alert?.textContent).toContain(testCase.message);
      mounted.unmount();
      mounted = null;
    }
  });

  it("shows a Settings notice and badge for administrators waiting to confirm, and hides it for the requester", () => {
    // 1. Other admin (Bob) sees badge on Policies tab and notice in AccessView, and can jump straight to Policies
    const bobWorkspace = makeWorkspace();
    mounted = mountReact(
      <SettingsView
        workspace={bobWorkspace}
        address={BOB}
        displayName="Bob Admin"
        endpointUrl="https://org.example/graphql/billing-api"
        privateSettings={<div />}
        onCommitDirectory={vi.fn(() => Promise.resolve())}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onRequestPolicyOff={vi.fn(() => Promise.resolve())}
        onConfirmPolicyOff={vi.fn(() => Promise.resolve())}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
        onRefresh={vi.fn()}
      />,
    );

    expect(mounted.container.textContent).toContain(
      'Alice Admin asked to turn off "Payment must be made by someone other than the approver"',
    );
    const reviewInPoliciesBtn = findButton(mounted, "Review in Policies");
    expect(reviewInPoliciesBtn).not.toBeNull();
    const policiesBadge = mounted.container.findOne((el) =>
      el.className.includes("bl-segment-badge"),
    );
    expect(policiesBadge?.textContent).toBe("1");

    // Clicking Review in Policies opens Policies tab with Confirm / Decline controls
    act(() => {
      reviewInPoliciesBtn?.click();
    });
    expect(findButton(mounted, "Confirm")).not.toBeNull();
    expect(findButton(mounted, "Decline")).not.toBeNull();

    // Switching to Organization tab still shows the Settings-level notice with Review request
    act(() => {
      findButton(mounted!, "Organization")?.click();
    });
    expect(findButton(mounted, "Review request")).not.toBeNull();
    mounted.unmount();

    // 2. Requester (Alice: can omits confirmPolicyOff) does NOT see the pending-for-you notice or badge
    const aliceWorkspace = makeWorkspace({
      me: {
        address: ALICE,
        name: "Alice Admin",
        roles: ["admin", "contributor"],
        canBootstrap: false,
      },
      can: [
        "saveDirectory",
        "setPolicies",
        "directoryHistory",
        "changeOwnRoles",
        "cancelPolicyOff",
      ] as WorkspaceAbility[],
    });
    mounted = mountReact(
      <SettingsView
        workspace={aliceWorkspace}
        address={ALICE}
        displayName="Alice Admin"
        endpointUrl="https://org.example/graphql/billing-api"
        privateSettings={<div />}
        onCommitDirectory={vi.fn(() => Promise.resolve())}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
        onRefresh={vi.fn()}
      />,
    );
    expect(findButton(mounted, "Review in Policies")).toBeNull();
    expect(
      mounted.container.findOne((el) =>
        el.className.includes("bl-segment-badge"),
      ),
    ).toBeNull();
  });

  it("renders a Settings alert badge in BillingShell when settingsAlert is true", () => {
    const html = renderToStaticMarkup(
      <BillingShell
        navSections={[{ title: "Finance", items: ["Review"] }]}
        entries={[]}
        counts={{ Review: 0 }}
        page="Review"
        crumbTitle="Review"
        sync={{
          label: "Device only",
          detail: "Saved on this device",
          tone: "device",
        }}
        scopeLabel="Bob · Finance"
        hasContributorAccess={false}
        hasFinanceAccess={true}
        canCreateDraft={false}
        settingsAlert={true}
        onNavigate={vi.fn()}
        onOpenEntry={vi.fn()}
        onCreateDraft={vi.fn()}
        view={<div>Review view</div>}
      />,
    );

    expect(html).toContain("bl-nav-alert");
    expect(html).toContain(
      'aria-description="Policy request waiting for confirmation"',
    );
  });

  it("renders plain history copy in DirectoryChangesPanel for asked, confirmed, withdrawn, and declined", async () => {
    const page: DirectoryHistoryPage = {
      entries: [
        {
          id: "op-4",
          at: "2026-12-16T04:00:00.000Z",
          actor: BOB,
          actorName: "Bob Admin",
          changes: [
            {
              kind: "policyOffConfirmed",
              policies: ["separateApproverAndPayer"],
              requestedBy: ALICE,
              requestedByName: "Alice Admin",
            },
            {
              kind: "policyChanged",
              policy: "separateApproverAndPayer",
              enabled: false,
            },
          ],
        },
        {
          id: "op-3",
          at: "2026-12-16T03:30:00.000Z",
          actor: BOB,
          actorName: "Bob Admin",
          changes: [
            {
              kind: "policyOffCancelled",
              policies: ["adminRoleChangesNeedAnotherAdmin"],
              requestedBy: ALICE,
              requestedByName: "Alice Admin",
            },
          ],
        },
        {
          id: "op-2",
          at: "2026-12-16T03:15:00.000Z",
          actor: ALICE,
          actorName: "Alice Admin",
          changes: [
            {
              kind: "policyOffCancelled",
              policies: ["separateApproverAndPayer"],
              requestedBy: ALICE,
              requestedByName: "Alice Admin",
            },
          ],
        },
        {
          id: "op-1",
          at: "2026-12-16T03:00:00.000Z",
          actor: ALICE,
          actorName: "Alice Admin",
          changes: [
            {
              kind: "policyOffRequested",
              policies: ["separateApproverAndPayer"],
            },
          ],
        },
      ],
      nextBefore: null,
    };

    mounted = mountReact(
      <DirectoryChangesPanel
        revision={7}
        policyRequestId={null}
        onLoadPage={vi.fn(() => Promise.resolve(page))}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const text = mounted.container.textContent;
    expect(text).toContain("Policy off requested");
    expect(text).toContain(
      'Asked to turn off "Payment must be made by someone other than the approver"',
    );
    expect(text).toContain("Request withdrawn");
    expect(text).toContain(
      'Withdrew request to turn off "Payment must be made by someone other than the approver"',
    );
    expect(text).toContain("Request declined");
    expect(text).toContain(
      'Declined Alice Admin\'s request to turn off "Only another admin can change your roles"',
    );
    expect(text).toContain("Policy off confirmed");
    expect(text).toContain(
      'Confirmed Alice Admin\'s request to turn off "Payment must be made by someone other than the approver"',
    );
  });

  it("wires AccessView Policies tab with policyRequest and passes request/confirm/cancel callbacks", async () => {
    const onConfirmPolicyOff = vi.fn(() => Promise.resolve());
    mounted = mountReact(
      <AccessView
        directory={makeDirectory()}
        me={BOB}
        policies={makePolicies()}
        policyRequest={makePolicyRequest()}
        can={[
          "saveDirectory",
          "setPolicies",
          "confirmPolicyOff",
          "cancelPolicyOff",
        ]}
        initialTab="Policies"
        onCommit={vi.fn(() => Promise.resolve())}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onConfirmPolicyOff={onConfirmPolicyOff}
        onCancelPolicyOff={vi.fn(() => Promise.resolve())}
      />,
    );

    act(() => {
      findButton(mounted!, "Confirm")?.click();
    });
    await act(async () => {
      findButton(mounted!, "Confirm turn off")?.click();
      await Promise.resolve();
    });
    expect(onConfirmPolicyOff).toHaveBeenCalledWith("req-1");
  });
});
