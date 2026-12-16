import { describe, expect, it } from "vitest";
import type { DirectoryHistoryEntry } from "../../../billing/protocol.js";
import { BillingCommandError } from "./billingClient.js";
import {
  POLICY_LIST,
  buildSinglePolicyTurnOff,
  canAdminChangeOwnRoles,
  classifyDirectoryHistoryError,
  formatDirectoryHistoryEntry,
  formatPolicyCommandError,
  formatPolicyNames,
  formatPolicyToggleNotice,
  hasPendingPolicyRequestForAdmin,
  hasWorkspaceAbility,
  policyNamesFromTurnOff,
  resolveDraftHeaderTitle,
  togglePolicyValue,
} from "./policiesAndHistory.js";

const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";

describe("policiesAndHistory helpers", () => {
  it("exposes the exact ADR 0002 and ADR 0003 policy labels with one-line explanations", () => {
    expect(POLICY_LIST.map((p) => p.label)).toEqual([
      "Payment must be made by someone other than the approver",
      "Only another admin can change your roles",
    ]);
    for (const policy of POLICY_LIST) {
      expect(policy.description.length).toBeGreaterThan(20);
      expect(policy.description).not.toContain("\n");
    }
  });

  it("checks workspace abilities strictly from workspace.can without inferring permissions", () => {
    expect(hasWorkspaceAbility(null, "setPolicies")).toBe(false);
    expect(hasWorkspaceAbility({ can: undefined }, "setPolicies")).toBe(false);
    expect(hasWorkspaceAbility({ can: [] }, "setPolicies")).toBe(false);
    expect(
      hasWorkspaceAbility(
        { can: ["saveDirectory", "setPolicies", "directoryHistory"] },
        "setPolicies",
      ),
    ).toBe(true);
    expect(
      hasWorkspaceAbility(
        { can: ["saveDirectory", "setPolicies"] },
        "directoryHistory",
      ),
    ).toBe(false);

    expect(canAdminChangeOwnRoles(undefined)).toBe(true);
    expect(canAdminChangeOwnRoles(["saveDirectory", "setPolicies"])).toBe(
      false,
    );
    expect(
      canAdminChangeOwnRoles([
        "saveDirectory",
        "setPolicies",
        "changeOwnRoles",
      ]),
    ).toBe(true);
  });

  it("toggles one policy while preserving the other policy's value", () => {
    const bothOff = {
      separateApproverAndPayer: false,
      adminRoleChangesNeedAnotherAdmin: false,
    };
    const sepOn = togglePolicyValue(bothOff, "separateApproverAndPayer", true);
    expect(sepOn).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
    });
    const bothOn = togglePolicyValue(
      sepOn,
      "adminRoleChangesNeedAnotherAdmin",
      true,
    );
    expect(bothOn).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: true,
    });
    expect(formatPolicyToggleNotice("separateApproverAndPayer", true)).toBe(
      'Turned on "Payment must be made by someone other than the approver".',
    );
    expect(
      formatPolicyToggleNotice("adminRoleChangesNeedAnotherAdmin", false),
    ).toBe('Turned off "Only another admin can change your roles".');
  });

  it("formats Host operator entries with null actor without showing any wallet address", () => {
    const entry: DirectoryHistoryEntry = {
      id: "op-bootstrap-1",
      at: "2026-12-16T01:00:00.000Z",
      actor: null,
      actorName: "Host operator",
      changes: [
        { kind: "organizationCreated", name: "Powerhouse" },
        {
          kind: "memberAdded",
          member: { address: ALICE, name: "Alice", roles: ["admin"] },
        },
      ],
    };

    const formatted = formatDirectoryHistoryEntry(entry);
    expect(formatted.isHostOperator).toBe(true);
    expect(formatted.actorLabel).toBe("Host operator");
    expect(formatted.actorAddressShort).toBeNull();
    expect(formatted.changes[0]?.text).toBe("Created organization Powerhouse");
    expect(formatted.changes[1]?.text).toContain("Added Alice");
    expect(formatted.changes[1]?.text).toContain("Administrator");
  });

  it("formats all directory change kinds and flags own-role changes clearly", () => {
    const entry: DirectoryHistoryEntry = {
      id: "op-save-2",
      at: "2026-12-16T02:15:00.000Z",
      actor: ALICE,
      actorName: "Alice Admin",
      changes: [
        { kind: "organizationRenamed", before: "Old Co", after: "New Co" },
        { kind: "activated" },
        {
          kind: "memberRenamed",
          address: BOB,
          before: "Robert",
          after: "Bob",
        },
        {
          kind: "rolesChanged",
          address: ALICE,
          name: "Alice Admin",
          added: ["reviewer"],
          removed: ["payments"],
        },
        {
          kind: "memberRemoved",
          member: { address: BOB, name: "Bob", roles: ["contributor"] },
        },
        {
          kind: "policyChanged",
          policy: "separateApproverAndPayer",
          enabled: true,
        },
        {
          kind: "policyChanged",
          policy: "adminRoleChangesNeedAnotherAdmin",
          enabled: false,
        },
      ],
    };

    const formatted = formatDirectoryHistoryEntry(entry);
    expect(formatted.isHostOperator).toBe(false);
    expect(formatted.actorLabel).toBe("Alice Admin");
    expect(formatted.actorAddressShort).toBe("0x11111…11111");
    expect(formatted.changes.map((c) => c.text)).toEqual([
      "Renamed organization from Old Co to New Co",
      "Activated Billing for the organization",
      "Renamed Robert to Bob (0x22222…22222)",
      "Updated roles for Alice Admin: added Reviewer; removed Payment operator",
      "Removed Bob (0x22222…22222)",
      'Turned on "Payment must be made by someone other than the approver"',
      'Turned off "Only another admin can change your roles"',
    ]);
    // Self role change gets the "Own roles" badge
    expect(formatted.changes[3]?.badge).toEqual({
      label: "Own roles",
      tone: "amber",
    });
    expect(formatted.changes[5]?.badge).toEqual({
      label: "Policy on",
      tone: "green",
    });
    expect(formatted.changes[6]?.badge).toEqual({
      label: "Policy off",
      tone: "amber",
    });
  });

  it("classifies FORBIDDEN, too-long UNAVAILABLE, and transient UNAVAILABLE directoryHistory errors", () => {
    expect(
      classifyDirectoryHistoryError({
        code: "FORBIDDEN",
        message: "Only an administrator can see the change history.",
      }),
    ).toEqual({
      message: "Only an administrator can see the change history.",
      isTooLong: false,
      canRetry: false,
    });

    expect(
      classifyDirectoryHistoryError({
        code: "UNAVAILABLE",
        message:
          "The change history is too long to show here. Ask the operator for it.",
      }),
    ).toEqual({
      message:
        "The change history is too long to show here. Ask the operator for it.",
      isTooLong: true,
      canRetry: false,
    });

    expect(
      classifyDirectoryHistoryError({
        code: "UNAVAILABLE",
        message:
          "The change history cannot be shown right now. Try again later, or ask the operator.",
      }),
    ).toEqual({
      message:
        "The change history cannot be shown right now. Try again later, or ask the operator.",
      isTooLong: false,
      canRetry: true,
    });
  });

  it("resolves draft header title to last known title or Draft unavailable when private space closes", () => {
    expect(
      resolveDraftHeaderTitle({
        invoiceNo: "INV-008",
        hasDraftDoc: true,
        lastKnownTitle: null,
        privateClosed: false,
      }),
    ).toBe("INV-008");

    expect(
      resolveDraftHeaderTitle({
        invoiceNo: "",
        hasDraftDoc: true,
        lastKnownTitle: null,
        privateClosed: false,
      }),
    ).toBe("Untitled draft");

    expect(
      resolveDraftHeaderTitle({
        invoiceNo: undefined,
        hasDraftDoc: false,
        lastKnownTitle: "INV-008",
        privateClosed: true,
      }),
    ).toBe("INV-008");

    expect(
      resolveDraftHeaderTitle({
        invoiceNo: undefined,
        hasDraftDoc: false,
        lastKnownTitle: null,
        privateClosed: true,
      }),
    ).toBe("Draft unavailable");
  });

  it("formats ADR 0013 history entries for asked, confirmed, withdrawn, and declined naming the policies", () => {
    const asked = formatDirectoryHistoryEntry({
      id: "op-req-1",
      at: "2026-12-16T03:00:00.000Z",
      actor: ALICE,
      actorName: "Alice Admin",
      changes: [
        {
          kind: "policyOffRequested",
          policies: ["separateApproverAndPayer"],
        },
      ],
    });
    expect(asked.changes[0]).toEqual({
      text: 'Asked to turn off "Payment must be made by someone other than the approver"',
      badge: { label: "Policy off requested", tone: "amber" },
    });

    const confirmed = formatDirectoryHistoryEntry({
      id: "op-conf-2",
      at: "2026-12-16T03:10:00.000Z",
      actor: BOB,
      actorName: "Bob Admin",
      changes: [
        {
          kind: "policyOffConfirmed",
          policies: [
            "separateApproverAndPayer",
            "adminRoleChangesNeedAnotherAdmin",
          ],
          requestedBy: ALICE,
          requestedByName: "Alice Admin",
        },
      ],
    });
    expect(confirmed.changes[0]).toEqual({
      text: 'Confirmed Alice Admin\'s request to turn off "Payment must be made by someone other than the approver" and "Only another admin can change your roles"',
      badge: { label: "Policy off confirmed", tone: "amber" },
    });

    // Withdrawn: actor matches requestedBy (case-insensitive)
    const withdrawn = formatDirectoryHistoryEntry({
      id: "op-with-3",
      at: "2026-12-16T03:15:00.000Z",
      actor: ALICE.toUpperCase(),
      actorName: "Alice Admin",
      changes: [
        {
          kind: "policyOffCancelled",
          policies: ["adminRoleChangesNeedAnotherAdmin"],
          requestedBy: ALICE,
          requestedByName: "Alice Admin",
        },
      ],
    });
    expect(withdrawn.changes[0]).toEqual({
      text: 'Withdrew request to turn off "Only another admin can change your roles"',
      badge: { label: "Request withdrawn", tone: "slate" },
    });

    // Declined: actor is a different administrator
    const declined = formatDirectoryHistoryEntry({
      id: "op-dec-4",
      at: "2026-12-16T03:20:00.000Z",
      actor: BOB,
      actorName: "Bob Admin",
      changes: [
        {
          kind: "policyOffCancelled",
          policies: ["separateApproverAndPayer"],
          requestedBy: ALICE,
          requestedByName: "Alice Admin",
        },
      ],
    });
    expect(declined.changes[0]).toEqual({
      text: 'Declined Alice Admin\'s request to turn off "Payment must be made by someone other than the approver"',
      badge: { label: "Request declined", tone: "slate" },
    });
  });

  it("derives policy turn-off payloads, pending-admin badge state, and refusal copy", () => {
    expect(buildSinglePolicyTurnOff("separateApproverAndPayer")).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
    });
    expect(
      policyNamesFromTurnOff({
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
      }),
    ).toEqual(["separateApproverAndPayer", "adminRoleChangesNeedAnotherAdmin"]);
    expect(formatPolicyNames(["adminRoleChangesNeedAnotherAdmin"])).toBe(
      '"Only another admin can change your roles"',
    );

    const openRequest = {
      id: "req-1",
      turnOff: {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: false,
      },
      requestedBy: ALICE,
      requestedByName: "Alice Admin",
      requestedAt: "2026-12-16T03:00:00.000Z",
    };
    // Waiting for another admin (confirmPolicyOff in can)
    expect(
      hasPendingPolicyRequestForAdmin({
        policyRequest: openRequest,
        can: [
          "saveDirectory",
          "setPolicies",
          "confirmPolicyOff",
          "cancelPolicyOff",
        ],
      }),
    ).toBe(true);
    // Requester (no confirmPolicyOff in can)
    expect(
      hasPendingPolicyRequestForAdmin({
        policyRequest: openRequest,
        can: ["saveDirectory", "setPolicies", "cancelPolicyOff"],
      }),
    ).toBe(false);
    // Non-admin (empty can)
    expect(
      hasPendingPolicyRequestForAdmin({
        policyRequest: openRequest,
        can: [],
      }),
    ).toBe(false);
    // No open request
    expect(
      hasPendingPolicyRequestForAdmin({
        policyRequest: null,
        can: ["saveDirectory", "setPolicies", "confirmPolicyOff"],
      }),
    ).toBe(false);

    expect(
      formatPolicyCommandError(
        new BillingCommandError({
          code: "NOT_FOUND",
          message:
            "This request to turn a policy off is no longer open. Reload to see the current one.",
        }),
      ),
    ).toContain("no longer open");
    expect(
      formatPolicyCommandError(
        new BillingCommandError({
          code: "SECOND_ADMIN_REQUIRED",
          message:
            "Turning a policy off needs another administrator to confirm. Add another administrator first.",
        }),
      ),
    ).toContain("Add another administrator first.");
  });
});
