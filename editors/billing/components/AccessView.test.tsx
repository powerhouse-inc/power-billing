import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BILLING_PROTOCOL_VERSION } from "../../../billing/protocol.js";
import type {
  Directory,
  DirectoryHistoryPage,
  Policies,
  Workspace,
  WorkspaceAbility,
} from "../../../billing/protocol.js";
import { BillingCommandError } from "../lib/billingClient.js";
import { AccessView, BootstrapView } from "./AccessView.js";
import { SettingsView } from "./SettingsView.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";

function makeDirectory(overrides?: Partial<Directory>): Directory {
  return {
    name: "Powerhouse",
    active: true,
    revision: 7,
    members: [
      { address: ALICE, name: "Alice Admin", roles: ["admin", "contributor"] },
      { address: BOB, name: "Bob Finance", roles: ["reviewer", "payments"] },
    ],
    ...overrides,
  };
}

function makePolicies(overrides?: Partial<Policies>): Policies {
  return {
    separateApproverAndPayer: false,
    adminRoleChangesNeedAnotherAdmin: false,
    ownInvoiceNeedsAnotherReviewer: true,
    ownInvoiceNeedsAnotherPayer: true,
    ...overrides,
  };
}

function findButton(tree: MountedTree, text: string) {
  return tree.container.findOne(
    (el) => el.tagName === "BUTTON" && el.textContent.includes(text),
  );
}

function isMemberButton(
  el: { tagName: string; className: string; textContent: string },
  name: string,
) {
  return (
    el.tagName === "BUTTON" &&
    el.className === "bm-member" &&
    el.textContent.includes(name)
  );
}

describe("AccessView member rows (C15, D5) and setup notices (D12)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("names each editable member row by its text (person, wallet, roles) and makes Step 3 review rows plain rows", () => {
    mounted = mountReact(
      <AccessView
        directory={makeDirectory({ active: false })}
        me={ALICE}
        onCommit={vi.fn(() => Promise.resolve())}
      />,
    );
    const rows = mounted.container.findAll(
      (el) => el.className === "bm-member",
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.tagName).toBe("BUTTON");
      // No aria-label override: the accessible name comes from the content.
      expect(row.getAttribute("aria-label")).toBeNull();
    }
    const bob = rows.find((row) => row.textContent.includes("Bob Finance"))!;
    expect(bob.textContent).toContain("Edit access:");
    expect(bob.textContent).toContain("0x2222");
    expect(bob.textContent).toContain("Reviewer");
    expect(bob.textContent).toContain("Payment operator");
    expect(
      bob.findOne((el) => el.className === "bl-sr-only")?.textContent,
    ).toBe("Edit access: ");

    act(() => findButton(mounted!, "Review setup")?.click());
    expect(mounted.container.textContent).toContain("Review and activate");
    const reviewRows = mounted.container.findAll(
      (el) => el.className === "bm-member",
    );
    expect(reviewRows).toHaveLength(2);
    for (const row of reviewRows) {
      expect(row.tagName).toBe("DIV");
      expect(row.textContent).not.toContain("Edit access");
    }
  });

  it("renders rows without a control when the directory cannot be saved", () => {
    mounted = mountReact(
      <AccessView
        directory={makeDirectory()}
        me={ALICE}
        can={["directoryHistory"]}
        onCommit={vi.fn(() => Promise.resolve())}
      />,
    );
    const rows = mounted.container.findAll(
      (el) => el.className === "bm-member",
    );
    expect(rows.map((row) => row.tagName)).toEqual(["DIV", "DIV"]);
  });

  it("shows the notice from setup step 1, and hands the activation message to the screen the administrator lands on", async () => {
    const onActivated = vi.fn();
    mounted = mountReact(
      <AccessView
        directory={makeDirectory({ active: false })}
        me={ALICE}
        setupNotice="Administrator assigned for Powerhouse. Now add your team."
        onCommit={vi.fn(() => Promise.resolve())}
        onActivated={onActivated}
      />,
    );
    expect(mounted.container.textContent).toContain(
      "Administrator assigned for Powerhouse. Now add your team.",
    );
    act(() => findButton(mounted!, "Review setup")?.click());
    await act(async () => {
      findButton(mounted!, "Activate Billing")?.click();
      await Promise.resolve();
    });
    expect(onActivated).toHaveBeenCalledWith(
      "Billing is active. Contributors can now submit invoices.",
    );
  });
});

describe("AccessView and SettingsView (07i policies & directory history)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("shows Policies switches when workspace.can includes setPolicies, saves with revision, preserves focus, and announces results", async () => {
    const onSetPolicies = vi.fn(() => Promise.resolve());
    const can: WorkspaceAbility[] = [
      "saveDirectory",
      "setPolicies",
      "directoryHistory",
      "changeOwnRoles",
    ];

    mounted = mountReact(
      <AccessView
        directory={makeDirectory({ revision: 9 })}
        me={ALICE}
        policies={makePolicies()}
        can={can}
        onCommit={vi.fn(() => Promise.resolve())}
        onSetPolicies={onSetPolicies}
        onLoadDirectoryHistory={vi.fn(() =>
          Promise.resolve({ entries: [], nextBefore: null }),
        )}
      />,
    );

    const policiesTab = findButton(mounted, "Policies");
    expect(policiesTab).not.toBeNull();
    act(() => {
      policiesTab?.click();
    });

    const text = mounted.container.textContent;
    expect(text).toContain(
      "Payment must be made by someone other than the approver",
    );
    expect(text).toContain("Only another admin can change your roles");
    expect(text).toContain("Only another reviewer can review your invoice");
    expect(text).toContain(
      "Only another payment operator can pay your invoice",
    );

    const switches = mounted.container.findAll(
      (el) => el.getAttribute("role") === "switch",
    );
    expect(switches).toHaveLength(4);
    expect(switches[0]?.getAttribute("aria-checked")).toBe("false");
    expect(switches[1]?.getAttribute("aria-checked")).toBe("false");
    expect(switches[2]?.getAttribute("aria-checked")).toBe("true");
    expect(switches[3]?.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      switches[0]?.click();
      await Promise.resolve();
    });

    expect(onSetPolicies).toHaveBeenCalledWith(9, {
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    });

    const status = mounted.container.findOne(
      (el) => el.getAttribute("role") === "status",
    );
    expect(status?.textContent).toContain(
      'Turned on "Payment must be made by someone other than the approver".',
    );
    // Focus stays on the toggled switch after save
    expect(document.activeElement).toBe(switches[0]);
  });

  it("reloads workspace and explains the conflict on STALE_REVISION when saving policies", async () => {
    const onReloadWorkspace = vi.fn(() => Promise.resolve());
    const onSetPolicies = vi.fn(() =>
      Promise.reject(
        new BillingCommandError({
          code: "STALE_REVISION",
          message:
            "Settings or access changed since you loaded them. Reload and try again.",
        }),
      ),
    );

    mounted = mountReact(
      <AccessView
        directory={makeDirectory({ revision: 3 })}
        me={ALICE}
        policies={makePolicies()}
        can={["saveDirectory", "setPolicies"]}
        initialTab="Policies"
        onCommit={vi.fn(() => Promise.resolve())}
        onSetPolicies={onSetPolicies}
        onReloadWorkspace={onReloadWorkspace}
      />,
    );

    const firstSwitch = mounted.container.findOne(
      (el) => el.getAttribute("role") === "switch",
    );
    await act(async () => {
      firstSwitch?.click();
      await Promise.resolve();
    });

    expect(onReloadWorkspace).toHaveBeenCalledTimes(1);
    const alert = mounted.container.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alert?.textContent).toContain("reloaded");
  });

  it("hides Policies and Changes tabs when workspace.can omits setPolicies and directoryHistory", () => {
    mounted = mountReact(
      <AccessView
        directory={makeDirectory()}
        me={ALICE}
        policies={makePolicies()}
        can={["saveDirectory"]}
        onCommit={vi.fn(() => Promise.resolve())}
        onSetPolicies={vi.fn(() => Promise.resolve())}
        onLoadDirectoryHistory={vi.fn(() =>
          Promise.resolve({ entries: [], nextBefore: null }),
        )}
      />,
    );

    expect(findButton(mounted, "Policies")).toBeNull();
    expect(findButton(mounted, "Changes")).toBeNull();
  });

  it("cannot save stale roles after a background directory refresh", async () => {
    const onCommit = vi.fn(() => Promise.resolve());
    const render = (directory: Directory) => (
      <AccessView directory={directory} me={ALICE} onCommit={onCommit} />
    );
    mounted = mountReact(render(makeDirectory()));
    act(() =>
      mounted!.container
        .findOne((el) => isMemberButton(el, "Bob Finance"))
        ?.click(),
    );
    mounted.rerender(
      render(
        makeDirectory({
          revision: 8,
          members: makeDirectory().members.slice(0, 1),
        }),
      ),
    );
    await act(async () => {
      findButton(mounted!, "Save changes")?.click();
      await Promise.resolve();
    });
    expect(onCommit).not.toHaveBeenCalled();
    expect(mounted.container.textContent).toContain(
      "Access changed while you were editing",
    );
  });

  it("locks all own role checkboxes when workspace.can lacks changeOwnRoles, while allowing display name edits and other members' roles", () => {
    mounted = mountReact(
      <AccessView
        directory={makeDirectory()}
        me={ALICE}
        policies={makePolicies({ adminRoleChangesNeedAnotherAdmin: true })}
        can={["saveDirectory", "setPolicies", "directoryHistory"]}
        onCommit={vi.fn(() => Promise.resolve())}
      />,
    );

    // Open own member dialog (Alice)
    const editAlice = mounted.container.findOne((el) =>
      isMemberButton(el, "Alice Admin"),
    );
    act(() => {
      editAlice?.click();
    });

    const ownCheckboxes = mounted.container.findAll(
      (el) => el.tagName === "INPUT" && el.type === "checkbox",
    );
    expect(ownCheckboxes).toHaveLength(4);
    expect(ownCheckboxes.every((cb) => cb.disabled)).toBe(true);
    expect(mounted.container.textContent).toContain(
      "Only another administrator can change your roles. Ask another administrator to do it.",
    );

    // Close and open Bob's dialog — his roles remain editable
    act(() => {
      findButton(mounted!, "Cancel")?.click();
    });
    const editBob = mounted.container.findOne((el) =>
      isMemberButton(el, "Bob Finance"),
    );
    act(() => {
      editBob?.click();
    });
    const bobCheckboxes = mounted.container.findAll(
      (el) => el.tagName === "INPUT" && el.type === "checkbox",
    );
    expect(bobCheckboxes).toHaveLength(4);
    expect(bobCheckboxes.every((cb) => !cb.disabled)).toBe(true);
  });

  it("loads directoryHistory in the Changes tab, shows Host operator for null actor, and supports Load older paging", async () => {
    const page1: DirectoryHistoryPage = {
      entries: [
        {
          id: "op-2",
          at: "2026-12-16T02:00:00.000Z",
          actor: ALICE,
          actorName: "Alice Admin",
          changes: [
            {
              kind: "policyChanged",
              policy: "separateApproverAndPayer",
              enabled: true,
            },
            {
              kind: "rolesChanged",
              address: ALICE,
              name: "Alice Admin",
              added: ["reviewer"],
              removed: [],
            },
          ],
        },
      ],
      nextBefore: "op-2",
    };
    const page2: DirectoryHistoryPage = {
      entries: [
        {
          id: "op-1",
          at: "2026-12-15T10:00:00.000Z",
          actor: null,
          actorName: "Host operator",
          changes: [{ kind: "organizationCreated", name: "Powerhouse" }],
        },
      ],
      nextBefore: null,
    };

    const onLoadDirectoryHistory = vi
      .fn()
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce(page2);

    mounted = mountReact(
      <AccessView
        directory={makeDirectory()}
        me={ALICE}
        policies={makePolicies()}
        can={["saveDirectory", "directoryHistory"]}
        onCommit={vi.fn(() => Promise.resolve())}
        onLoadDirectoryHistory={onLoadDirectoryHistory}
      />,
    );

    const changesTab = findButton(mounted, "Changes");
    expect(changesTab).not.toBeNull();
    await act(async () => {
      changesTab?.click();
      await Promise.resolve();
    });

    expect(onLoadDirectoryHistory).toHaveBeenCalledWith({ limit: 50 });
    expect(mounted.container.textContent).toContain("Alice Admin");
    expect(mounted.container.textContent).toContain("Own roles");
    expect(mounted.container.textContent).toContain(
      'Turned on "Payment must be made by someone other than the approver"',
    );

    const loadOlder = findButton(mounted, "Load older");
    expect(loadOlder).not.toBeNull();
    await act(async () => {
      loadOlder?.click();
      await Promise.resolve();
    });

    expect(onLoadDirectoryHistory).toHaveBeenLastCalledWith({
      before: "op-2",
      limit: 50,
    });
    expect(mounted.container.textContent).toContain(
      "Whoever runs your workspace",
    );
    expect(mounted.container.textContent).toContain(
      "Created organization Powerhouse",
    );
    expect(findButton(mounted, "Load older")).toBeNull();
  });

  it("shows the 'too long' UNAVAILABLE message in Changes without a Retry button", async () => {
    const onLoadDirectoryHistory = vi.fn(() =>
      Promise.reject(
        new BillingCommandError({
          code: "UNAVAILABLE",
          message:
            "The change history is too long to show here. Ask whoever looks after your workspace for it.",
        }),
      ),
    );

    mounted = mountReact(
      <AccessView
        directory={makeDirectory()}
        me={ALICE}
        policies={makePolicies()}
        can={["saveDirectory", "directoryHistory"]}
        initialTab="Changes"
        onCommit={vi.fn(() => Promise.resolve())}
        onLoadDirectoryHistory={onLoadDirectoryHistory}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const alert = mounted.container.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alert?.textContent).toContain(
      "The change history is too long to show here. Ask whoever looks after your workspace for it.",
    );
    expect(findButton(mounted, "Try again")).toBeNull();
  });

  it("shows organization policies read-only to non-admin members in SettingsView", () => {
    const memberWorkspace: Workspace = {
      protocol: BILLING_PROTOCOL_VERSION,
      driveId: "drive-org-1",
      phase: "active",
      me: {
        address: BOB,
        name: "Bob Finance",
        roles: ["reviewer"],
        canBootstrap: false,
      },
      organization: { name: "Powerhouse", active: true },
      directory: null,
      mine: [],
      review: [],
      payments: [],
      serverTime: "2026-12-16T01:00:00.000Z",
      policies: {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: false,
        ownInvoiceNeedsAnotherReviewer: true,
        ownInvoiceNeedsAnotherPayer: true,
      },
      can: [],
    };

    mounted = mountReact(
      <SettingsView
        workspace={memberWorkspace}
        address={BOB}
        displayName="Bob Finance"
        endpointUrl="https://org.example/graphql/billing-api"
        privateSettings={<div />}
        onCommitDirectory={vi.fn(() => Promise.resolve())}
        onRefresh={vi.fn()}
      />,
    );

    const orgTab = findButton(mounted, "Organization");
    act(() => {
      orgTab?.click();
    });

    const text = mounted.container.textContent;
    expect(text).toContain("Policies");
    expect(text).toContain("Read-only");
    expect(text).toContain(
      "Payment must be made by someone other than the approver",
    );
    expect(text).toContain("Only another admin can change your roles");
    // No editable switches for members
    expect(
      mounted.container.findAll((el) => el.getAttribute("role") === "switch"),
    ).toHaveLength(0);
    expect(findButton(mounted, "Manage policies")).toBeNull();
  });
});

describe("BootstrapView: the app drive must be empty (23b M1)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("asks for an empty drive, and shows the server's refusal of a drive that holds documents", async () => {
    const refusal =
      "This drive holds documents, and every Billing member could read them. Move the documents out of this drive, then start setup again.";
    const onBootstrap = vi.fn(() =>
      Promise.reject(
        new BillingCommandError({ code: "INVALID_STATE", message: refusal }),
      ),
    );
    mounted = mountReact(
      <BootstrapView
        me={ALICE}
        defaultAdminName="Alice Admin"
        onBootstrap={onBootstrap}
      />,
    );
    expect(mounted.container.textContent).toContain(
      "Use an empty drive. Every member can read what the drive holds.",
    );
    const orgInput = mounted.container.findOne(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("placeholder") === "e.g. Powerhouse",
    );
    // A browser reads a missing type as "text"; the test DOM does not.
    Object.assign(orgInput!, { type: "text" });
    await act(async () => {
      orgInput?.setInputValue("Powerhouse");
      await Promise.resolve();
    });
    await act(async () => {
      findButton(mounted!, "Assign administrator")?.click();
      await Promise.resolve();
    });
    expect(onBootstrap).toHaveBeenCalledTimes(1);
    const alert = mounted.container.findOne(
      (el) => el.getAttribute("role") === "alert",
    );
    expect(alert?.textContent).toBe(refusal);
  });
});
