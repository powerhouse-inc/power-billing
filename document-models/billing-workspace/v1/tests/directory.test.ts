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

  it("lets an administrator turn the own-roles policy off again", () => {
    const team = activeTeam();
    const first = apply(
      team,
      setPolicies(team, { adminRoleChangesNeedAnotherAdmin: true }),
    );
    const document = apply(
      first,
      setPolicies(first, { adminRoleChangesNeedAnotherAdmin: false }, ADMIN, 3),
    );
    expectApplied(document);
    expect(
      document.state.global.policies.adminRoleChangesNeedAnotherAdmin,
    ).toBe(false);
    expect(document.state.global.revision).toBe(4);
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

function lastMessage(document: WorkspaceDocument) {
  return document.operations.global.at(-1)?.error ?? "";
}
