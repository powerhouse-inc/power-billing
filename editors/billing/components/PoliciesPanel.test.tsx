import { readFileSync } from "node:fs";
import { act } from "react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  Directory,
  DirectoryHistoryPage,
  Policies,
  PolicyRequest,
  WorkspaceAbility,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import { AccessView } from "./AccessView.js";
import { BillingShell } from "./BillingShell.js";
import { DirectoryChangesPanel } from "./DirectoryChangesPanel.js";
import { AdminPoliciesPanel, ReadOnlyPoliciesPanel } from "./PoliciesPanel.js";
import { SettingsView } from "./SettingsView.js";
import {
  ALICE,
  BOB,
  CLAIRE,
  ORG_ENDPOINT,
  findButton,
  findByRole,
  makeWorkspace as makeBaseWorkspace,
  mount,
} from "./test-fixtures.js";
import type { MountedTree } from "./testDom.js";
import type { Workspace } from "../../../billing/protocol.js";

const SEPARATION = "Payment must be made by someone other than the approver";
const ok = () => Promise.resolve();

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
    ownInvoiceNeedsAnotherReviewer: true,
    ownInvoiceNeedsAnotherPayer: true,
    ...overrides,
  };
}

function makePolicyRequest(overrides?: Partial<PolicyRequest>): PolicyRequest {
  return {
    id: "req-1",
    turnOff: {
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: false,
      ownInvoiceNeedsAnotherPayer: false,
    },
    requestedBy: ALICE,
    requestedByName: "Alice Admin",
    requestedAt: "2026-12-16T09:30:00.000Z",
    ...overrides,
  };
}

/** Bob, an administrator who can confirm or decline Alice's open request. */
function makeWorkspace(overrides?: Partial<Workspace>): Workspace {
  return makeBaseWorkspace({
    me: {
      address: BOB,
      name: "Bob Admin",
      roles: ["admin"],
      canBootstrap: false,
    },
    directory: makeDirectory(),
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
  });
}

/** The administrator's panel: Alice, no open request, every callback present. */
function adminPanel(
  props?: Partial<ComponentProps<typeof AdminPoliciesPanel>>,
) {
  return (
    <AdminPoliciesPanel
      policies={makePolicies()}
      policyRequest={null}
      revision={7}
      me={ALICE}
      can={["saveDirectory", "setPolicies", "directoryHistory"]}
      onSetPolicies={vi.fn(ok)}
      onRequestPolicyOff={vi.fn(ok)}
      onConfirmPolicyOff={vi.fn(ok)}
      onCancelPolicyOff={vi.fn(ok)}
      onReloadWorkspace={vi.fn(ok)}
      {...props}
    />
  );
}

function settingsView(
  workspace: Workspace,
  address: string,
  props?: Partial<ComponentProps<typeof SettingsView>>,
) {
  return (
    <SettingsView
      workspace={workspace}
      address={address}
      displayName="Admin"
      endpointUrl={ORG_ENDPOINT}
      privateSettings={<div />}
      onCommitDirectory={vi.fn(ok)}
      onSetPolicies={vi.fn(ok)}
      onRequestPolicyOff={vi.fn(ok)}
      onConfirmPolicyOff={vi.fn(ok)}
      onCancelPolicyOff={vi.fn(ok)}
      onRefresh={vi.fn()}
      {...props}
    />
  );
}

const switches = (tree: MountedTree) =>
  tree.container.findAll((el) => el.getAttribute("role") === "switch");
const dialog = (tree: MountedTree) =>
  tree.container.findOne((el) => el.tagName === "DIALOG");

describe("PoliciesPanel and Settings two-administrator turn-off (ADR 0013)", () => {
  it("turning an off policy on sends setPolicies at once without a confirm dialog and reloads workspace", async () => {
    const onSetPolicies = vi.fn(ok);
    const onRequestPolicyOff = vi.fn(ok);
    const onReloadWorkspace = vi.fn(ok);
    const mounted = mount(
      adminPanel({
        policies: makePolicies({ separateApproverAndPayer: false }),
        revision: 5,
        onSetPolicies,
        onRequestPolicyOff,
        onReloadWorkspace,
      }),
    );

    expect(switches(mounted)).toHaveLength(4);
    await act(async () => {
      switches(mounted)[1]?.click();
      await Promise.resolve();
    });

    expect(onSetPolicies).toHaveBeenCalledWith(5, {
      separateApproverAndPayer: false,
      adminRoleChangesNeedAnotherAdmin: true,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    });
    expect(onRequestPolicyOff).not.toHaveBeenCalled();
    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
    expect(dialog(mounted)).toBeNull();
  });

  it("turning an on policy off opens a confirm dialog and sends requestPolicyOff (never setPolicies)", async () => {
    const onSetPolicies = vi.fn(ok);
    const onRequestPolicyOff = vi.fn(ok);
    const onReloadWorkspace = vi.fn(ok);
    const mounted = mount(
      adminPanel({
        can: [
          "saveDirectory",
          "setPolicies",
          "directoryHistory",
          "requestPolicyOff",
        ],
        onSetPolicies,
        onRequestPolicyOff,
        onReloadWorkspace,
      }),
    );

    expect(switches(mounted)[0]?.getAttribute("aria-checked")).toBe("true");
    expect(switches(mounted)[0]?.disabled).toBe(false);

    // The click only opens the dialog; nothing is sent yet.
    act(() => switches(mounted)[0]?.click());
    expect(onSetPolicies).not.toHaveBeenCalled();
    expect(onRequestPolicyOff).not.toHaveBeenCalled();
    expect(dialog(mounted)?.textContent).toContain(
      "Ask another administrator to turn this off",
    );
    expect(dialog(mounted)?.textContent).toContain(
      "stays on until another administrator confirms",
    );
    expect(document.activeElement).toBe(findButton(mounted, "Cancel"));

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
      ownInvoiceNeedsAnotherReviewer: false,
      ownInvoiceNeedsAnotherPayer: false,
    });
    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
    expect(dialog(mounted)).toBeNull();
  });

  it("requester view shows waiting message, time asked, disabled on switch, and Withdraw button calling cancelPolicyOff", async () => {
    const onCancelPolicyOff = vi.fn(ok);
    const onConfirmPolicyOff = vi.fn(ok);
    const onReloadWorkspace = vi.fn(ok);
    const mounted = mount(
      adminPanel({
        policyRequest: makePolicyRequest(),
        can: [
          "saveDirectory",
          "setPolicies",
          "directoryHistory",
          "cancelPolicyOff",
        ],
        onConfirmPolicyOff,
        onCancelPolicyOff,
        onReloadWorkspace,
      }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Waiting for another administrator to confirm");
    expect(text).toContain(`"${SEPARATION}"`);
    const timeEl = mounted.container.findOne((el) => el.tagName === "TIME");
    expect(timeEl?.getAttribute("datetime")).toBe("2026-12-16T09:30:00.000Z");

    // The switch keeps showing On and is locked while the request is open;
    // the other policy (Off) can still be turned on at once.
    expect(switches(mounted)[0]?.getAttribute("aria-checked")).toBe("true");
    expect(switches(mounted)[0]?.disabled).toBe(true);
    expect(switches(mounted)[1]?.getAttribute("aria-checked")).toBe("false");
    expect(switches(mounted)[1]?.disabled).toBe(false);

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

  it("tells the requester to withdraw their own open request instead of confirm or cancel it", () => {
    const bothOn = makePolicies({ adminRoleChangesNeedAnotherAdmin: true });
    const mounted = mount(
      adminPanel({
        policies: bothOn,
        policyRequest: makePolicyRequest(),
        can: ["saveDirectory", "setPolicies", "cancelPolicyOff"],
      }),
    );

    const text = mounted.container.textContent;
    expect(text).toContain(
      `Your request to turn off "${SEPARATION}" is still waiting. Withdraw it first to change this policy.`,
    );
    expect(text).not.toContain("Another policy-off request is waiting.");

    // Other administrators keep the confirm or cancel line.
    mounted.rerender(
      adminPanel({
        policies: bothOn,
        policyRequest: makePolicyRequest(),
        me: BOB,
        can: ["confirmPolicyOff", "cancelPolicyOff"],
      }),
    );
    expect(mounted.container.textContent).toContain(
      "Another policy-off request is waiting. Confirm or cancel it first.",
    );
    expect(mounted.container.textContent).not.toContain("Withdraw it first");
  });

  it("drops the asked-to-turn-off green banner once the waiting card shows the open request", async () => {
    const panel = (policyRequest: PolicyRequest | null) =>
      adminPanel({
        policies: makePolicies({ adminRoleChangesNeedAnotherAdmin: true }),
        policyRequest,
        can: [
          "saveDirectory",
          "setPolicies",
          "requestPolicyOff",
          "cancelPolicyOff",
        ],
      });
    const mounted = mount(panel(null));
    act(() => switches(mounted)[0]?.click());
    await act(async () => {
      findButton(mounted, "Ask another administrator")?.click();
      await Promise.resolve();
    });
    expect(mounted.container.textContent).toContain(
      `Asked another administrator to turn off "${SEPARATION}".`,
    );

    // After the reload shows the open request, the waiting card carries the
    // same information and the green banner is dropped.
    mounted.rerender(panel(makePolicyRequest()));
    const text = mounted.container.textContent;
    expect(text).toContain("Waiting for another administrator to confirm");
    expect(text).not.toContain("Asked another administrator to turn off");
  });

  it("closes confirmation when a refresh replaces the request", () => {
    const panel = (id: string) =>
      adminPanel({
        policyRequest: makePolicyRequest({ id }),
        me: BOB,
        can: ["confirmPolicyOff"],
      });
    const mounted = mount(panel("first"));
    act(() => findButton(mounted, "Confirm")?.click());
    expect(findButton(mounted, "Confirm turn off")).not.toBeNull();
    mounted.rerender(panel("replacement"));
    expect(findButton(mounted, "Confirm turn off")).toBeNull();
    expect(findButton(mounted, "Confirm")).not.toBeNull();
  });

  it("other-admin view shows requester name and policies, Confirm opens a confirm step naming what turns off, and Decline calls cancelPolicyOff", async () => {
    const onConfirmPolicyOff = vi.fn(ok);
    const onCancelPolicyOff = vi.fn(ok);
    const onReloadWorkspace = vi.fn(ok);
    const mounted = mount(
      adminPanel({
        policyRequest: makePolicyRequest(),
        me: BOB,
        can: [
          "saveDirectory",
          "setPolicies",
          "directoryHistory",
          "confirmPolicyOff",
          "cancelPolicyOff",
        ],
        onConfirmPolicyOff,
        onCancelPolicyOff,
        onReloadWorkspace,
      }),
    );

    expect(mounted.container.textContent).toContain(
      `Alice Admin asked to turn off "${SEPARATION}"`,
    );
    expect(findButton(mounted, "Decline")).not.toBeNull();

    act(() => findButton(mounted, "Confirm")?.click());
    expect(onConfirmPolicyOff).not.toHaveBeenCalled();
    expect(dialog(mounted)?.textContent).toContain("Turn off policy?");
    expect(dialog(mounted)?.textContent).toContain(SEPARATION);
    expect(dialog(mounted)?.textContent).toContain("Alice Admin");

    await act(async () => {
      findButton(mounted, "Confirm turn off")?.click();
      await Promise.resolve();
    });
    expect(onConfirmPolicyOff).toHaveBeenCalledWith("req-1");
    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);

    await act(async () => {
      findButton(mounted, "Decline")?.click();
      await Promise.resolve();
    });
    expect(onCancelPolicyOff).toHaveBeenCalledWith("req-1");
    expect(onReloadWorkspace).toHaveBeenCalledTimes(2);
  });

  it("non-admin view shows open policy-off request read-only without switches or action buttons", () => {
    const mounted = mount(
      <ReadOnlyPoliciesPanel
        policies={makePolicies()}
        policyRequest={makePolicyRequest()}
      />,
    );

    const text = mounted.container.textContent;
    expect(text).toContain("Read-only");
    expect(text).toContain(`Alice Admin asked to turn off "${SEPARATION}"`);
    expect(text).toContain(
      "Nothing changes until another administrator confirms",
    );
    expect(text).toContain("Turn-off requested");
    expect(switches(mounted)).toHaveLength(0);
    for (const label of ["Confirm", "Decline", "Withdraw"]) {
      expect(findButton(mounted, label)).toBeNull();
    }
  });

  it("gives read-only policy names the admin heading style, secondary description style, and a flexible text column", () => {
    const mounted = mount(
      <ReadOnlyPoliciesPanel policies={makePolicies()} policyRequest={null} />,
    );
    const labels = mounted.container.findAll((el) =>
      el.className.includes("bm-policy-label"),
    );
    expect(labels.map((el) => el.textContent)).toEqual([
      SEPARATION,
      "Only another admin can change your roles",
      "Only another reviewer can review your invoice",
      "Only another payment operator can pay your invoice",
    ]);
    expect(
      mounted.container.findOne(
        (el) =>
          el.className.includes("bl-note") &&
          el.textContent.includes("accepted an invoice can't take any step"),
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

  // Another admin by address (BOB), so only the server's `can` decides.
  it.each([
    { can: [], confirm: false, decline: false },
    { can: ["confirmPolicyOff"], confirm: true, decline: false },
    { can: ["cancelPolicyOff"], confirm: false, decline: true },
  ] as const)(
    "drives every button from the server can keys, not client role checks (can: $can)",
    ({ can, confirm, decline }) => {
      const mounted = mount(
        adminPanel({
          policyRequest: makePolicyRequest(),
          me: BOB,
          can: [...can],
        }),
      );
      expect(findButton(mounted, "Confirm") !== null).toBe(confirm);
      expect(findButton(mounted, "Decline") !== null).toBe(decline);
      expect(findButton(mounted, "Withdraw")).toBeNull();
      if (can.length === 0) {
        expect(switches(mounted).every((sw) => sw.disabled)).toBe(true);
      }
    },
  );

  it("shows SECOND_ADMIN_REQUIRED plainly next to the switch (both proactively from `can` and on server refusal) and reloads workspace", async () => {
    // Proactively when server `can` omits requestPolicyOff (sole administrator).
    const sole = mount(adminPanel());
    expect(sole.container.textContent).toContain(
      "Add another administrator first.",
    );
    expect(switches(sole)[0].disabled).toBe(true);
    sole.unmount();

    // Reactively when the server refuses requestPolicyOff.
    const onReloadWorkspace = vi.fn(ok);
    const onRequestPolicyOff = vi.fn(() =>
      Promise.reject(
        new BillingCommandError({
          code: "SECOND_ADMIN_REQUIRED",
          message:
            "Turning a policy off needs another administrator to confirm. Add another administrator first.",
        }),
      ),
    );
    const mounted = mount(
      adminPanel({
        can: [
          "saveDirectory",
          "setPolicies",
          "directoryHistory",
          "requestPolicyOff",
        ],
        onRequestPolicyOff,
        onReloadWorkspace,
      }),
    );
    act(() => switches(mounted)[0]?.click());
    await act(async () => {
      findButton(mounted, "Ask another administrator")?.click();
      await Promise.resolve();
    });

    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
    expect(findByRole(mounted, "alert")?.textContent).toContain(
      "Add another administrator first.",
    );
    const hint = mounted.container.findOne((el) =>
      el.className.includes("bm-policy-hint"),
    );
    expect(hint?.textContent).toContain("Add another administrator first.");
  });

  it.each([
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
  ] as const)(
    "shows a $code refusal in alert style and reloads workspace",
    async ({ code, message }) => {
      const onReloadWorkspace = vi.fn(ok);
      const mounted = mount(
        adminPanel({
          policyRequest: makePolicyRequest(),
          me: BOB,
          can: ["setPolicies", "confirmPolicyOff", "cancelPolicyOff"],
          onCancelPolicyOff: vi.fn(() =>
            Promise.reject(new BillingCommandError({ code, message })),
          ),
          onReloadWorkspace,
        }),
      );
      await act(async () => {
        findButton(mounted, "Decline")?.click();
        await Promise.resolve();
      });

      expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
      expect(findByRole(mounted, "alert")?.textContent).toContain(message);
    },
  );

  it("shows a Settings notice and badge for administrators waiting to confirm, and hides it for the requester", () => {
    // Bob can confirm: badge on the Policies tab, notice in Settings, and a jump to Policies.
    const bob = mount(settingsView(makeWorkspace(), BOB));
    expect(bob.container.textContent).toContain(
      `Alice Admin asked to turn off "${SEPARATION}"`,
    );
    const reviewInPolicies = findButton(bob, "Review in Policies");
    expect(reviewInPolicies).not.toBeNull();
    const badge = () =>
      bob.container.findOne((el) => el.className.includes("bl-segment-badge"));
    expect(badge()?.textContent).toBe("1");

    act(() => reviewInPolicies?.click());
    expect(findButton(bob, "Confirm")).not.toBeNull();
    expect(findButton(bob, "Decline")).not.toBeNull();

    // On the Organization tab the Settings-level notice still offers Review request.
    act(() => findButton(bob, "Organization")?.click());
    expect(findButton(bob, "Review request")).not.toBeNull();
    bob.unmount();

    // Alice requested it (her `can` omits confirmPolicyOff): no notice, no badge.
    const alice = mount(
      settingsView(
        makeWorkspace({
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
        }),
        ALICE,
      ),
    );
    expect(findButton(alice, "Review in Policies")).toBeNull();
    expect(
      alice.container.findOne((el) =>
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

    const mounted = mount(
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
    const onConfirmPolicyOff = vi.fn(ok);
    const mounted = mount(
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
        onCommit={vi.fn(ok)}
        onSetPolicies={vi.fn(ok)}
        onConfirmPolicyOff={onConfirmPolicyOff}
        onCancelPolicyOff={vi.fn(ok)}
      />,
    );

    act(() => findButton(mounted, "Confirm")?.click());
    await act(async () => {
      findButton(mounted, "Confirm turn off")?.click();
      await Promise.resolve();
    });
    expect(onConfirmPolicyOff).toHaveBeenCalledWith("req-1");
  });
});
