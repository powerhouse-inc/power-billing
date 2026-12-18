import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  BOB,
  CAROL,
  DAVE,
  TEAM,
  actions,
  activeTeam,
  apply,
  at,
  bootstrapped,
  expectApplied,
  expectRefused,
  saveDirectory,
  utils,
  type MemberInput,
  type WorkspaceDocument,
} from "./fixtures.js";

const ADMIN2 = `0x${"b".repeat(40)}`;

const setPolicies = (
  document: WorkspaceDocument,
  values: {
    separateApproverAndPayer?: boolean;
    adminRoleChangesNeedAnotherAdmin?: boolean;
    expectedRevision?: number;
  },
  actor = ADMIN,
  minutes = 2,
) =>
  actions.setPolicies({
    expectedRevision: values.expectedRevision ?? document.state.global.revision,
    separateApproverAndPayer: values.separateApproverAndPayer ?? false,
    adminRoleChangesNeedAnotherAdmin:
      values.adminRoleChangesNeedAnotherAdmin ?? false,
    actor,
    at: at(minutes),
  });

function withMembers(members: MemberInput[], active = false) {
  const document = bootstrapped();
  return apply(document, saveDirectory(document, { members, active }));
}

describe("Billing Workspace directory: SAVE_DIRECTORY", () => {
  it("saves names, roles and activation, and bumps the revision", () => {
    const document = activeTeam();
    const state = document.state.global;
    expect(state.revision).toBe(2);
    expect(state.organization?.active).toBe(true);
    expect(state.members).toStrictEqual(TEAM);
  });

  it("renames the organization", () => {
    const document = bootstrapped();
    const next = apply(document, saveDirectory(document, { name: "Acme Ltd" }));
    expectApplied(next);
    expect(next.state.global.organization?.name).toBe("Acme Ltd");
  });

  it("refuses before bootstrap", () => {
    const document = utils.createDocument();
    expectRefused(
      apply(document, saveDirectory(document, { expectedRevision: 0 })),
      "INVALID_STATE",
    );
  });

  it("refuses an actor who is not an administrator", () => {
    const document = activeTeam();
    const next = apply(document, saveDirectory(document, { actor: BOB }));
    expectRefused(next, "FORBIDDEN");
    expect(next.state.global.revision).toBe(2);
  });

  it("refuses a stale revision: the second of two saves from the same read", () => {
    const document = bootstrapped();
    const first = saveDirectory(document, {
      members: [...document.state.global.members, TEAM[1]],
    });
    const second = saveDirectory(document, {
      members: [...document.state.global.members, TEAM[2]],
    });
    const next = apply(document, first, second);
    expectRefused(next, "STALE_REVISION");
    expect(next.state.global.members.map((m) => m.address)).toStrictEqual([
      ADMIN,
      ALICE,
    ]);
  });

  it("refuses removing the last administrator", () => {
    const document = withMembers([
      { address: ADMIN, name: "Ada", roles: ["admin"] },
      { address: ADMIN2, name: "Bea", roles: ["admin"] },
    ]);
    const next = apply(
      document,
      saveDirectory(document, {
        actor: ADMIN2,
        members: [{ address: ADMIN, name: "Ada", roles: ["contributor"] }],
      }),
    );
    expectRefused(next, "LAST_ADMIN");
  });

  it("allows another administrator to remove an administrator", () => {
    const document = withMembers([
      { address: ADMIN, name: "Ada", roles: ["admin"] },
      { address: ADMIN2, name: "Bea", roles: ["admin"] },
    ]);
    const next = apply(
      document,
      saveDirectory(document, {
        actor: ADMIN2,
        members: [{ address: ADMIN2, name: "Bea", roles: ["admin"] }],
      }),
    );
    expectApplied(next);
  });

  it("refuses the actor dropping their own administrator role", () => {
    const document = withMembers([
      { address: ADMIN, name: "Ada", roles: ["admin"] },
      { address: ADMIN2, name: "Bea", roles: ["admin"] },
    ]);
    const demoted = apply(
      document,
      saveDirectory(document, {
        members: [
          { address: ADMIN, name: "Ada", roles: ["reviewer"] },
          { address: ADMIN2, name: "Bea", roles: ["admin"] },
        ],
      }),
    );
    expectRefused(demoted, "SELF_ADMIN_CHANGE");
    const removed = apply(
      document,
      saveDirectory(document, {
        members: [{ address: ADMIN2, name: "Bea", roles: ["admin"] }],
      }),
    );
    expectRefused(removed, "SELF_ADMIN_CHANGE");
  });

  it("refuses deactivating an active workspace", () => {
    const document = activeTeam();
    expectRefused(
      apply(document, saveDirectory(document, { active: false })),
      "INVALID_INPUT",
      "directory.active",
    );
  });

  it("refuses activation while a role is unassigned", () => {
    const document = bootstrapped();
    const next = apply(
      document,
      saveDirectory(document, { members: TEAM.slice(0, 3), active: true }),
    );
    expectRefused(next, "SETUP_INCOMPLETE");
    expect(lastMessage(next)).toContain("payments");
    expect(next.state.global.organization?.active).toBe(false);
  });

  it("refuses activation when a contributor has no different reviewer and payer", () => {
    const document = bootstrapped();
    const next = apply(
      document,
      saveDirectory(document, {
        members: [
          { address: ADMIN, name: "Ada", roles: ["admin"] },
          {
            address: ALICE,
            name: "Alice",
            roles: ["contributor", "reviewer", "payments"],
          },
        ],
        active: true,
      }),
    );
    expectRefused(next, "SETUP_INCOMPLETE");
    expect(lastMessage(next)).toContain("Alice");
  });

  it("checks activation completeness only when activating", () => {
    const document = activeTeam();
    // Already active: a later save that leaves a gap is not an activation.
    const next = apply(
      document,
      saveDirectory(document, { members: TEAM.slice(0, 3) }),
    );
    expectApplied(next);
  });

  it("refuses a member listed twice, in any letter case", () => {
    const document = bootstrapped();
    const next = apply(
      document,
      saveDirectory(document, {
        members: [
          TEAM[0],
          {
            address: `0x${"c".repeat(40)}`,
            name: "Cleo",
            roles: ["contributor"],
          },
          {
            address: `0x${"C".repeat(40)}`,
            name: "Cleo again",
            roles: ["reviewer"],
          },
        ],
      }),
    );
    expectRefused(next, "INVALID_INPUT", "directory.members.2.address");
  });

  it("stores member addresses in lower case and roles in protocol order without duplicates", () => {
    const document = bootstrapped();
    const next = apply(
      document,
      saveDirectory(document, {
        members: [
          TEAM[0],
          {
            address: `0x${"C".repeat(40)}`,
            name: "  Cleo  ",
            roles: ["payments", "contributor"],
          },
        ],
      }),
    );
    expectApplied(next);
    expect(next.state.global.members[1]).toStrictEqual({
      address: `0x${"c".repeat(40)}`,
      name: "Cleo",
      roles: ["contributor", "payments"],
    });
  });

  it("refuses an invalid member: no roles, a repeated role, a blank name, the zero address", () => {
    const document = bootstrapped();
    const cases: [MemberInput, string][] = [
      [{ address: ALICE, name: "Alice", roles: [] }, "roles"],
      [
        { address: ALICE, name: "Alice", roles: ["reviewer", "reviewer"] },
        "roles",
      ],
      [{ address: ALICE, name: " ", roles: ["reviewer"] }, "name"],
      [{ address: ALICE, name: "x".repeat(71), roles: ["reviewer"] }, "name"],
      [
        { address: `0x${"0".repeat(40)}`, name: "Zero", roles: ["reviewer"] },
        "address",
      ],
    ];
    for (const [member, field] of cases) {
      const next = apply(
        document,
        saveDirectory(document, { members: [TEAM[0], member] }),
      );
      expectRefused(next, "INVALID_INPUT", `directory.members.1.${field}`);
    }
  });

  it("refuses more than 500 members", () => {
    const document = bootstrapped();
    const members = [
      TEAM[0],
      ...Array.from({ length: 500 }, (_, index) => ({
        address: `0x${(index + 1).toString(16).padStart(40, "0")}`,
        name: `Member ${index}`,
        roles: ["contributor" as const],
      })),
    ];
    expectRefused(
      apply(document, saveDirectory(document, { members })),
      "INVALID_INPUT",
      "directory.members",
    );
  });

  it("refuses a blank organization name", () => {
    const document = bootstrapped();
    expectRefused(
      apply(document, saveDirectory(document, { name: " " })),
      "INVALID_INPUT",
      "directory.name",
    );
  });
});

describe("Billing Workspace directory: SET_POLICIES", () => {
  it("lets an administrator set both policies, recorded with actor and time, and bumps the revision", () => {
    const team = activeTeam();
    const document = apply(
      team,
      setPolicies(team, {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
      }),
    );
    expectApplied(document);
    expect(document.state.global.policies).toStrictEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: true,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
      updatedAt: at(2),
      updatedBy: ADMIN,
    });
    expect(document.state.global.revision).toBe(3);
  });

  it("refuses a stale revision: the second of two policy writes from the same read", () => {
    const team = activeTeam();
    const first = setPolicies(team, { separateApproverAndPayer: true });
    const second = setPolicies(team, {
      adminRoleChangesNeedAnotherAdmin: true,
    });
    const document = apply(team, first, second);
    expectRefused(document, "STALE_REVISION");
    expect(document.state.global.policies).toMatchObject({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
    });
    expect(document.state.global.revision).toBe(3);
  });

  it("refuses a member who is not an administrator", () => {
    const team = activeTeam();
    const document = apply(
      team,
      setPolicies(team, { separateApproverAndPayer: true }, DAVE),
    );
    expectRefused(document, "FORBIDDEN");
    expect(document.state.global.policies.separateApproverAndPayer).toBe(false);
  });

  it("refuses before bootstrap", () => {
    const document = utils.createDocument();
    expectRefused(apply(document, setPolicies(document, {})), "INVALID_STATE");
  });

  it("refuses turning a policy off: that needs another administrator (ADR 0013)", () => {
    const team = activeTeam();
    const first = apply(
      team,
      setPolicies(team, { adminRoleChangesNeedAnotherAdmin: true }),
    );
    const document = apply(
      first,
      setPolicies(
        first,
        {
          adminRoleChangesNeedAnotherAdmin: false,
          separateApproverAndPayer: true,
        },
        ADMIN,
        3,
      ),
    );
    expectRefused(document, "SECOND_ADMIN_REQUIRED");
    expect(lastMessage(document)).toBe(
      "SECOND_ADMIN_REQUIRED: Turning a policy off needs another administrator to confirm.",
    );
    expect(document.state.global.policies).toStrictEqual(
      first.state.global.policies,
    );
    expect(document.state.global.revision).toBe(3);
  });

  it("turns a policy on at once while the other stays on", () => {
    const team = activeTeam();
    const first = apply(
      team,
      setPolicies(team, { adminRoleChangesNeedAnotherAdmin: true }),
    );
    const document = apply(
      first,
      setPolicies(
        first,
        {
          adminRoleChangesNeedAnotherAdmin: true,
          separateApproverAndPayer: true,
        },
        ADMIN,
        3,
      ),
    );
    expectApplied(document);
    expect(document.state.global.policies).toMatchObject({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: true,
      updatedAt: at(3),
    });
    expect(document.state.global.revision).toBe(4);
  });
});

describe("Billing Workspace directory: turning a policy off (ADR 0013)", () => {
  /** ADMIN and ADMIN2 administer the active team; both policies are on. */
  function bothOn(): WorkspaceDocument {
    let document = activeTeam();
    document = apply(
      document,
      saveDirectory(document, {
        members: [
          ...document.state.global.members,
          { address: ADMIN2, name: "Bea", roles: ["admin"] },
        ],
      }),
    );
    document = apply(
      document,
      setPolicies(document, {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
      }),
    );
    expectApplied(document);
    return document;
  }

  const request = (
    turnOff: {
      separateApproverAndPayer?: boolean;
      adminRoleChangesNeedAnotherAdmin?: boolean;
    },
    actor = ADMIN,
    id = "req-1",
    minutes = 5,
  ) =>
    actions.requestPolicyOff({
      id,
      separateApproverAndPayer: turnOff.separateApproverAndPayer ?? false,
      adminRoleChangesNeedAnotherAdmin:
        turnOff.adminRoleChangesNeedAnotherAdmin ?? false,
      actor,
      at: at(minutes),
    });

  const confirm = (actor = ADMIN2, id = "req-1", minutes = 6) =>
    actions.confirmPolicyOff({ id, actor, at: at(minutes) });

  const cancel = (actor = ADMIN, id = "req-1", minutes = 6) =>
    actions.cancelPolicyOff({ id, actor, at: at(minutes) });

  it("records a request without changing the policies or the revision", () => {
    const before = bothOn();
    const document = apply(
      before,
      request(
        { adminRoleChangesNeedAnotherAdmin: true },
        ADMIN.toUpperCase().replace("0X", "0x"),
      ),
    );
    expectApplied(document);
    expect(document.state.global.policyRequest).toStrictEqual({
      id: "req-1",
      turnOff: {
        separateApproverAndPayer: false,
        adminRoleChangesNeedAnotherAdmin: true,
        ownInvoiceNeedsAnotherReviewer: false,
        ownInvoiceNeedsAnotherPayer: false,
      },
      requestedBy: ADMIN,
      requestedAt: at(5),
    });
    expect(document.state.global.policies).toStrictEqual(
      before.state.global.policies,
    );
    expect(document.state.global.revision).toBe(before.state.global.revision);
  });

  it("another administrator confirms: only the named policy turns off, recorded with actor and time, and the revision moves", () => {
    const before = bothOn();
    const document = apply(
      before,
      request({ adminRoleChangesNeedAnotherAdmin: true }),
      confirm(),
    );
    expectApplied(document);
    expect(document.state.global.policies).toStrictEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
      updatedAt: at(6),
      updatedBy: ADMIN2,
    });
    expect(document.state.global.policyRequest).toBeNull();
    expect(document.state.global.revision).toBe(
      before.state.global.revision + 1,
    );
  });

  it("turns both off when the request names both", () => {
    const document = apply(
      bothOn(),
      request({
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
      }),
      confirm(),
    );
    expectApplied(document);
    expect(document.state.global.policies).toMatchObject({
      separateApproverAndPayer: false,
      adminRoleChangesNeedAnotherAdmin: false,
    });
  });

  it("leaves the other policy as it is at confirmation", () => {
    let document = apply(
      activeTeam(),
      saveDirectory(activeTeam(), {
        members: [...TEAM, { address: ADMIN2, name: "Bea", roles: ["admin"] }],
      }),
    );
    document = apply(
      document,
      setPolicies(document, { adminRoleChangesNeedAnotherAdmin: true }),
    );
    document = apply(
      document,
      request({ adminRoleChangesNeedAnotherAdmin: true }),
    );
    // The other policy turns on while the request waits.
    document = apply(
      document,
      setPolicies(
        document,
        {
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: true,
        },
        ADMIN2,
        5,
      ),
    );
    expectApplied(document);
    document = apply(document, confirm());
    expectApplied(document);
    expect(document.state.global.policies).toMatchObject({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
    });
  });

  it("refuses the requester's own confirmation", () => {
    const requested = apply(
      bothOn(),
      request({ separateApproverAndPayer: true }),
    );
    const document = apply(requested, confirm(ADMIN));
    expectRefused(document, "SECOND_ADMIN_REQUIRED");
    expect(lastMessage(document)).toBe(
      "SECOND_ADMIN_REQUIRED: You asked to turn this off, so another administrator has to confirm it.",
    );
    expect(document.state.global.policies.separateApproverAndPayer).toBe(true);
    expect(document.state.global.policyRequest?.id).toBe("req-1");
  });

  it("refuses a request where nobody else could confirm it: one administrator", () => {
    let document = activeTeam();
    document = apply(
      document,
      setPolicies(document, { separateApproverAndPayer: true }),
    );
    document = apply(document, request({ separateApproverAndPayer: true }));
    expectRefused(document, "SECOND_ADMIN_REQUIRED");
    expect(lastMessage(document)).toBe(
      "SECOND_ADMIN_REQUIRED: Turning a policy off needs another administrator to confirm. Add another administrator first.",
    );
    expect(document.state.global.policyRequest).toBeNull();
  });

  it("refuses a second request while one is open, from anyone", () => {
    const requested = apply(
      bothOn(),
      request({ separateApproverAndPayer: true }),
    );
    for (const actor of [ADMIN, ADMIN2]) {
      const document = apply(
        requested,
        request({ adminRoleChangesNeedAnotherAdmin: true }, actor, "req-2"),
      );
      expectRefused(document, "INVALID_STATE");
      expect(document.state.global.policyRequest?.id).toBe("req-1");
    }
  });

  it("refuses a request naming no policy, or a policy that is already off", () => {
    let document = apply(bothOn(), request({}));
    expectRefused(document, "INVALID_INPUT", "turnOff");
    document = activeTeam();
    document = apply(
      document,
      saveDirectory(document, {
        members: [...TEAM, { address: ADMIN2, name: "Bea", roles: ["admin"] }],
      }),
    );
    document = apply(
      document,
      setPolicies(document, { separateApproverAndPayer: true }),
    );
    document = apply(
      document,
      request({
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
      }),
    );
    expectRefused(
      document,
      "INVALID_INPUT",
      "turnOff.adminRoleChangesNeedAnotherAdmin",
    );
    expect(document.state.global.policyRequest).toBeNull();
  });

  it("refuses members who are not administrators, for every step", () => {
    const on = bothOn();
    expectRefused(
      apply(on, request({ separateApproverAndPayer: true }, DAVE)),
      "FORBIDDEN",
    );
    const requested = apply(on, request({ separateApproverAndPayer: true }));
    const confirmed = apply(requested, confirm(DAVE));
    expectRefused(confirmed, "FORBIDDEN");
    expect(confirmed.state.global.policies.separateApproverAndPayer).toBe(true);
    const cancelled = apply(requested, cancel(ALICE));
    expectRefused(cancelled, "FORBIDDEN");
    expect(cancelled.state.global.policyRequest?.id).toBe("req-1");
  });

  it("refuses an unknown or stale request id", () => {
    const on = bothOn();
    expectRefused(apply(on, confirm()), "NOT_FOUND");
    expectRefused(apply(on, cancel()), "NOT_FOUND");
    const requested = apply(on, request({ separateApproverAndPayer: true }));
    expectRefused(apply(requested, confirm(ADMIN2, "req-0")), "NOT_FOUND");
    expectRefused(apply(requested, cancel(ADMIN, "req-0")), "NOT_FOUND");
    // A cancelled request cannot be confirmed afterwards.
    const stale = apply(requested, cancel(ADMIN2), confirm(ADMIN2));
    expectRefused(stale, "NOT_FOUND");
    expect(lastMessage(stale)).toBe(
      "NOT_FOUND: This request to turn a policy off is no longer open. Reload to see the current one.",
    );
    expect(stale.state.global.policies.separateApproverAndPayer).toBe(true);
  });

  it("the requester withdraws, or another administrator declines; nothing changes", () => {
    const on = bothOn();
    const requested = apply(on, request({ separateApproverAndPayer: true }));
    for (const actor of [ADMIN, ADMIN2]) {
      const document = apply(requested, cancel(actor));
      expectApplied(document);
      expect(document.state.global.policyRequest).toBeNull();
      expect(document.state.global.policies).toStrictEqual(
        on.state.global.policies,
      );
      expect(document.state.global.revision).toBe(on.state.global.revision);
      // A new request may follow.
      expectApplied(
        apply(
          document,
          request({ separateApproverAndPayer: true }, ADMIN2, "req-2"),
        ),
      );
    }
  });

  it("refuses every step before bootstrap", () => {
    const empty = utils.createDocument();
    expectRefused(
      apply(empty, request({ separateApproverAndPayer: true })),
      "INVALID_STATE",
    );
    expectRefused(apply(empty, confirm()), "INVALID_STATE");
    expectRefused(apply(empty, cancel()), "INVALID_STATE");
  });

  it("reads a document stored before the request existed (no policyRequest)", () => {
    const on = bothOn();
    const legacy: WorkspaceDocument = {
      ...on,
      state: {
        ...on.state,
        global: { ...on.state.global, policyRequest: undefined },
      },
    };
    expectRefused(apply(legacy, confirm()), "NOT_FOUND");
    expectApplied(apply(legacy, request({ separateApproverAndPayer: true })));
  });
});

describe("Billing Workspace directory: adminRoleChangesNeedAnotherAdmin (D10)", () => {
  const giveAdminReviewer = (document: WorkspaceDocument, actor = ADMIN) =>
    saveDirectory(document, {
      actor,
      members: document.state.global.members.map((m) =>
        m.address === ADMIN
          ? { ...m, roles: ["admin" as const, "reviewer" as const] }
          : m,
      ),
    });

  it("off: an administrator may change their own roles", () => {
    const document = activeTeam();
    const next = apply(document, giveAdminReviewer(document));
    expectApplied(next);
    expect(next.state.global.members[0].roles).toStrictEqual([
      "admin",
      "reviewer",
    ]);
  });

  it("on: an administrator's change to their own roles is refused", () => {
    const team = activeTeam();
    const document = apply(
      team,
      setPolicies(team, { adminRoleChangesNeedAnotherAdmin: true }),
    );
    const next = apply(document, giveAdminReviewer(document));
    expectRefused(next, "SELF_ADMIN_CHANGE");
  });

  it("on: another administrator may change them, and the actor may still edit others and their own name", () => {
    const team = activeTeam();
    let document = apply(
      team,
      setPolicies(team, { adminRoleChangesNeedAnotherAdmin: true }),
    );
    document = apply(
      document,
      saveDirectory(document, {
        members: [
          ...document.state.global.members.map((m) =>
            m.address === ADMIN ? { ...m, name: "Ada L." } : m,
          ),
          { address: ADMIN2, name: "Bea", roles: ["admin"] },
        ],
      }),
    );
    expectApplied(document);
    document = apply(document, giveAdminReviewer(document, ADMIN2));
    expectApplied(document);
    expect(document.state.global.members[0]).toStrictEqual({
      address: ADMIN,
      name: "Ada L.",
      roles: ["admin", "reviewer"],
    });
  });

  it("removing a payer before their decision is a directory change like any other", () => {
    const document = activeTeam();
    const next = apply(
      document,
      saveDirectory(document, {
        members: document.state.global.members.filter(
          (m) => m.address !== CAROL,
        ),
      }),
    );
    expectApplied(next);
    expect(next.state.global.members.some((m) => m.address === CAROL)).toBe(
      false,
    );
  });
});

describe("Billing Workspace directory: SET_BILLING_DETAILS", () => {
  const DETAILS = {
    legalName: "Acme Foundation AG",
    taxId: "CHE-123.456.789",
    corpRegId: "CH-020.3.123.456-7",
    address: {
      streetAddress: "Bahnhofstrasse 10",
      extendedAddress: "Floor 3",
      city: "Zurich",
      stateProvince: "ZH",
      postalCode: "8001",
      country: "CH",
    },
    email: "billing@acme.example",
    tel: "+41 44 555 0100",
  };

  const setBillingDetails = (
    document: WorkspaceDocument,
    overrides: Partial<{
      expectedRevision: number;
      legalName: string;
      taxId: string | null;
      corpRegId: string | null;
      address: typeof DETAILS.address | null;
      email: string | null;
      tel: string | null;
      actor: string;
      minutes: number;
    }> = {},
  ) =>
    actions.setBillingDetails({
      expectedRevision:
        overrides.expectedRevision ?? document.state.global.revision,
      legalName: overrides.legalName ?? DETAILS.legalName,
      taxId: "taxId" in overrides ? overrides.taxId : DETAILS.taxId,
      corpRegId:
        "corpRegId" in overrides ? overrides.corpRegId : DETAILS.corpRegId,
      address: "address" in overrides ? overrides.address : DETAILS.address,
      email: "email" in overrides ? overrides.email : DETAILS.email,
      tel: "tel" in overrides ? overrides.tel : DETAILS.tel,
      actor: overrides.actor ?? ADMIN,
      at: at(overrides.minutes ?? 3),
    });

  it("starts null and lets an administrator save normalized billing details", () => {
    const document = activeTeam();
    expect(document.state.global.billingDetails).toBeNull();
    const next = apply(
      document,
      setBillingDetails(document, {
        legalName: "  Acme Foundation AG  ",
        email: " billing@acme.example ",
        tel: " ",
      }),
    );
    expectApplied(next);
    expect(next.state.global.revision).toBe(document.state.global.revision + 1);
    expect(next.state.global.billingDetails).toStrictEqual({
      ...DETAILS,
      tel: null,
      updatedAt: at(3),
      updatedBy: ADMIN,
    });
  });

  it("refuses before bootstrap", () => {
    const document = utils.createDocument();
    expectRefused(
      apply(document, setBillingDetails(document, { expectedRevision: 0 })),
      "INVALID_STATE",
    );
  });

  it.each([
    ["contributor", ALICE],
    ["reviewer", BOB],
    ["payments", CAROL],
    ["stranger", DAVE],
  ])("refuses a non-administrator (%s)", (_role, actor) => {
    const document = activeTeam();
    const next = apply(document, setBillingDetails(document, { actor }));
    expectRefused(next, "FORBIDDEN");
    expect(next.state.global.billingDetails).toBeNull();
    expect(next.state.global.revision).toBe(document.state.global.revision);
  });

  it("refuses a stale revision", () => {
    const document = activeTeam();
    const first = setBillingDetails(document, { legalName: "First AG" });
    const second = setBillingDetails(document, { legalName: "Second AG" });
    const next = apply(document, first, second);
    expectRefused(next, "STALE_REVISION");
    expect(next.state.global.billingDetails?.legalName).toBe("First AG");
  });

  it("refuses invalid fields and rejects unknown two-letter country codes", () => {
    const document = activeTeam();
    expectRefused(
      apply(document, setBillingDetails(document, { legalName: "   " })),
      "INVALID_INPUT",
      "billingDetails.legalName",
    );
    expectRefused(
      apply(
        document,
        setBillingDetails(document, {
          address: { ...DETAILS.address, country: "ZZ" },
        }),
      ),
      "INVALID_INPUT",
      "billingDetails.address.country",
    );
    expectRefused(
      apply(
        document,
        setBillingDetails(document, {
          address: { ...DETAILS.address, country: "Switzerland" },
        }),
      ),
      "INVALID_INPUT",
      "billingDetails.address.country",
    );
    expectRefused(
      apply(document, setBillingDetails(document, { email: "a".repeat(255) })),
      "INVALID_INPUT",
      "billingDetails.email",
    );
    expectRefused(
      apply(document, setBillingDetails(document, { email: "billing" })),
      "INVALID_INPUT",
      "billingDetails.email",
    );
  });
});

function lastMessage(document: WorkspaceDocument) {
  return document.operations.global.at(-1)?.error ?? "";
}
