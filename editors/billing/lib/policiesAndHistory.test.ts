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
  it("exposes the exact ADR 0002, 0003, 0026 and 0027 policy labels with one-line explanations", () => {
    expect(POLICY_LIST.map((p) => p.label)).toEqual([
      "Payment must be made by someone other than the approver",
      "Only another admin can change your roles",
      "Only another reviewer can review your invoice",
      "Only another payment operator can pay your invoice",
    ]);
    for (const policy of POLICY_LIST) {
      expect(policy.description.length).toBeGreaterThan(20);
      expect(policy.description).not.toContain("\n");
    }
  });

  it.each([
    ["no workspace", null, false],
    ["an undefined can list", { can: undefined }, false],
    ["an empty can list", { can: [] }, false],
    [
      "a can list that has it",
      { can: ["saveDirectory", "setPolicies", "directoryHistory"] },
      true,
    ],
  ] as const)(
    "hasWorkspaceAbility(setPolicies) with %s is %s: abilities come only from workspace.can",
    (_name, workspace, allowed) => {
      expect(hasWorkspaceAbility(workspace as never, "setPolicies")).toBe(
        allowed,
      );
    },
  );

  it("does not infer an ability the can list lacks", () => {
    expect(
      hasWorkspaceAbility(
        { can: ["saveDirectory", "setPolicies"] },
        "directoryHistory",
      ),
    ).toBe(false);
  });

  it.each([
    ["an unknown can list", undefined, true],
    [
      "a can list without changeOwnRoles",
      ["saveDirectory", "setPolicies"],
      false,
    ],
    [
      "a can list with changeOwnRoles",
      ["saveDirectory", "setPolicies", "changeOwnRoles"],
      true,
    ],
  ] as const)("canAdminChangeOwnRoles with %s is %s", (_name, can, allowed) => {
    expect(canAdminChangeOwnRoles(can as never)).toBe(allowed);
  });

  it("toggles one policy while preserving the other policy's value", () => {
    const bothOff = {
      separateApproverAndPayer: false,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    };
    const sepOn = togglePolicyValue(bothOff, "separateApproverAndPayer", true);
    expect(sepOn).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    });
    const bothOn = togglePolicyValue(
      sepOn,
      "adminRoleChangesNeedAnotherAdmin",
      true,
    );
    expect(bothOn).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: true,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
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
    expect(formatted.actorLabel).toBe("Whoever runs your workspace");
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

  it.each([
    [
      "FORBIDDEN",
      "FORBIDDEN",
      "Only an administrator can see the change history.",
      { isTooLong: false, canRetry: false },
    ],
    [
      "a too-long UNAVAILABLE",
      "UNAVAILABLE",
      "The change history is too long to show here. Ask whoever looks after your workspace for it.",
      { isTooLong: true, canRetry: false },
    ],
    [
      "a transient UNAVAILABLE",
      "UNAVAILABLE",
      "The change history cannot be shown right now. Try again later, or ask whoever looks after your workspace.",
      { isTooLong: false, canRetry: true },
    ],
  ] as const)(
    "classifies a directoryHistory error: %s",
    (_name, code, message, flags) => {
      expect(classifyDirectoryHistoryError({ code, message })).toEqual({
        message,
        ...flags,
      });
    },
  );

  it.each([
    [
      "the invoice number of an open draft",
      "INV-008",
      true,
      null,
      false,
      "INV-008",
    ],
    [
      "Untitled draft for an open draft with no number",
      "",
      true,
      null,
      false,
      "Untitled draft",
    ],
    [
      "the last known title once the private space closes",
      undefined,
      false,
      "INV-008",
      true,
      "INV-008",
    ],
    [
      "Draft unavailable when closed with no known title",
      undefined,
      false,
      null,
      true,
      "Draft unavailable",
    ],
  ])(
    "draft header title is %s",
    (_name, invoiceNo, hasDraftDoc, lastKnownTitle, privateClosed, title) => {
      expect(
        resolveDraftHeaderTitle({
          invoiceNo,
          hasDraftDoc,
          lastKnownTitle,
          privateClosed,
        }),
      ).toBe(title);
    },
  );

  const SEPARATE = "Payment must be made by someone other than the approver";
  const ADMIN_ROLES = "Only another admin can change your roles";
  const historyChange = (
    actor: string,
    change: DirectoryHistoryEntry["changes"][number],
  ) =>
    formatDirectoryHistoryEntry({
      id: "op-1",
      at: "2026-12-16T03:00:00.000Z",
      actor,
      actorName: "Actor",
      changes: [change],
    }).changes[0];

  it.each([
    [
      "asked",
      ALICE,
      { kind: "policyOffRequested", policies: ["separateApproverAndPayer"] },
      `Asked to turn off "${SEPARATE}"`,
      { label: "Policy off requested", tone: "amber" },
    ],
    [
      "confirmed, naming both policies",
      BOB,
      {
        kind: "policyOffConfirmed",
        policies: [
          "separateApproverAndPayer",
          "adminRoleChangesNeedAnotherAdmin",
        ],
        requestedBy: ALICE,
        requestedByName: "Alice Admin",
      },
      `Confirmed Alice Admin's request to turn off "${SEPARATE}" and "${ADMIN_ROLES}"`,
      { label: "Policy off confirmed", tone: "amber" },
    ],
    [
      "withdrawn (the actor is the requester, case-insensitive)",
      ALICE.toUpperCase(),
      {
        kind: "policyOffCancelled",
        policies: ["adminRoleChangesNeedAnotherAdmin"],
        requestedBy: ALICE,
        requestedByName: "Alice Admin",
      },
      `Withdrew request to turn off "${ADMIN_ROLES}"`,
      { label: "Request withdrawn", tone: "slate" },
    ],
    [
      "declined (the actor is another administrator)",
      BOB,
      {
        kind: "policyOffCancelled",
        policies: ["separateApproverAndPayer"],
        requestedBy: ALICE,
        requestedByName: "Alice Admin",
      },
      `Declined Alice Admin's request to turn off "${SEPARATE}"`,
      { label: "Request declined", tone: "slate" },
    ],
  ] as [
    string,
    string,
    DirectoryHistoryEntry["changes"][number],
    string,
    { label: string; tone: string },
  ][])(
    "formats an ADR 0013 history entry that is %s, naming the policies",
    (_name, actor, change, text, badge) => {
      expect(historyChange(actor, change)).toEqual({ text, badge });
    },
  );

  it("derives policy turn-off payloads, pending-admin badge state, and refusal copy", () => {
    expect(buildSinglePolicyTurnOff("separateApproverAndPayer")).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: false,
      ownInvoiceNeedsAnotherPayer: false,
    });
    expect(buildSinglePolicyTurnOff("ownInvoiceNeedsAnotherReviewer")).toEqual({
      separateApproverAndPayer: false,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: false,
    });
    expect(
      policyNamesFromTurnOff({
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
        ownInvoiceNeedsAnotherReviewer: false,
        ownInvoiceNeedsAnotherPayer: false,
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
        ownInvoiceNeedsAnotherReviewer: false,
        ownInvoiceNeedsAnotherPayer: false,
      },
      requestedBy: ALICE,
      requestedByName: "Alice Admin",
      requestedAt: "2026-12-16T03:00:00.000Z",
    };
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
      "waiting for another admin: confirmPolicyOff in can",
    ).toBe(true);
    expect(
      hasPendingPolicyRequestForAdmin({
        policyRequest: openRequest,
        can: ["saveDirectory", "setPolicies", "cancelPolicyOff"],
      }),
      "the requester has no confirmPolicyOff",
    ).toBe(false);
    expect(
      hasPendingPolicyRequestForAdmin({ policyRequest: openRequest, can: [] }),
      "a non-admin has an empty can",
    ).toBe(false);
    expect(
      hasPendingPolicyRequestForAdmin({
        policyRequest: null,
        can: ["saveDirectory", "setPolicies", "confirmPolicyOff"],
      }),
      "no open request",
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

  it("formats a billingDetailsUpdated history entry with plain field labels", () => {
    expect(
      historyChange(ALICE, {
        kind: "billingDetailsUpdated",
        fields: ["legalName", "taxId", "address.country", "email"],
      }),
    ).toEqual({
      text: "Updated organization billing details (legal name, tax ID, country, billing email)",
      badge: { label: "Billing details", tone: "slate" },
    });
  });
});
