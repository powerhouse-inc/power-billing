import { describe, expect, it } from "vitest";
import {
  ADMIN,
  APP_DRIVE,
  LEDGER_DRIVE,
  OPERATOR,
  actions,
  apply,
  at,
  bootstrap,
  bootstrapped,
  expectApplied,
  expectRefused,
  saveDirectory,
  utils,
} from "./fixtures.js";

describe("Billing Workspace setup: bootstrap", () => {
  it("bootstraps the organization with its first administrator, inactive, revision 1", () => {
    const document = bootstrapped();
    expectApplied(document);
    const state = document.state.global;
    expect(state.organization).toStrictEqual({
      name: "Acme",
      appDriveId: APP_DRIVE,
      ledgerDriveId: LEDGER_DRIVE,
      active: false,
      bootstrappedAt: at(0),
      bootstrappedBy: OPERATOR,
      retired: false,
      retiredAt: null,
      retiredReason: null,
    });
    expect(state.revision).toBe(1);
    expect(state.members).toStrictEqual([
      { address: ADMIN, name: "Ada", roles: ["admin"] },
    ]);
    expect(state.policies.separateApproverAndPayer).toBe(false);
    expect(state.policies.adminRoleChangesNeedAnotherAdmin).toBe(false);
  });

  it("stores the administrator's address in lower case", () => {
    const document = apply(
      utils.createDocument(),
      actions.bootstrap({
        appDriveId: APP_DRIVE,
        ledgerDriveId: LEDGER_DRIVE,
        name: "Acme",
        admin: {
          address: ADMIN.toUpperCase().replace("0X", "0x"),
          name: "Ada",
        },
        actor: OPERATOR,
        at: at(0),
      }),
    );
    expectApplied(document);
    expect(document.state.global.members[0].address).toBe(ADMIN);
  });

  it("refuses a second bootstrap", () => {
    const document = apply(bootstrapped(), bootstrap({ at: at(5) }));
    expectRefused(document, "ALREADY_CONFIGURED");
    expect(document.state.global.organization?.bootstrappedAt).toBe(at(0));
  });

  it("refuses the zero address as administrator", () => {
    const document = apply(
      utils.createDocument(),
      actions.bootstrap({
        appDriveId: APP_DRIVE,
        ledgerDriveId: LEDGER_DRIVE,
        name: "Acme",
        admin: { address: `0x${"0".repeat(40)}`, name: "Ada" },
        actor: OPERATOR,
        at: at(0),
      }),
    );
    expectRefused(document, "INVALID_INPUT", "admin.address");
    expect(document.state.global.organization).toBeNull();
  });

  it("refuses an empty organization or administrator name", () => {
    const blankOrg = apply(
      utils.createDocument(),
      actions.bootstrap({
        appDriveId: APP_DRIVE,
        ledgerDriveId: LEDGER_DRIVE,
        name: "  ",
        admin: { address: ADMIN, name: "Ada" },
        actor: OPERATOR,
        at: at(0),
      }),
    );
    expectRefused(blankOrg, "INVALID_INPUT", "name");
    const blankAdmin = apply(
      utils.createDocument(),
      actions.bootstrap({
        appDriveId: APP_DRIVE,
        ledgerDriveId: LEDGER_DRIVE,
        name: "Acme",
        admin: { address: ADMIN, name: "" },
        actor: OPERATOR,
        at: at(0),
      }),
    );
    expectRefused(blankAdmin, "INVALID_INPUT", "admin.name");
  });

  it("refuses an input the declaration does not allow", () => {
    expect(() =>
      actions.bootstrap({
        appDriveId: APP_DRIVE,
        ledgerDriveId: LEDGER_DRIVE,
        name: "Acme",
        admin: { address: "not-an-address", name: "Ada" },
        actor: OPERATOR,
        at: at(0),
      }),
    ).toThrow();
  });
});

describe("Billing Workspace setup: retire", () => {
  const retire = (minutes = 2) =>
    actions.retireWorkspace({
      reason: "Lost the bootstrap race to workspace X",
      actor: OPERATOR,
      at: at(minutes),
    });

  it("retires a bootstrapped workspace with the reason and time", () => {
    const document = apply(bootstrapped(), retire());
    expectApplied(document);
    expect(document.state.global.organization).toMatchObject({
      retired: true,
      retiredAt: at(2),
      retiredReason: "Lost the bootstrap race to workspace X",
    });
  });

  it("refuses to retire a workspace that was never bootstrapped", () => {
    const document = apply(utils.createDocument(), retire());
    expectRefused(document, "INVALID_STATE");
  });

  it("refuses a retire reason over 1000 characters", () => {
    const document = apply(
      bootstrapped(),
      actions.retireWorkspace({
        reason: "x".repeat(1001),
        actor: OPERATOR,
        at: at(2),
      }),
    );
    expectRefused(document, "INVALID_INPUT", "reason");
    expect(document.state.global.organization?.retired).toBe(false);
  });

  it("refuses every later operation on a retired workspace", () => {
    const retired = apply(bootstrapped(), retire());
    expectRefused(apply(retired, retire(3)), "INVALID_STATE");
    expectRefused(
      apply(retired, saveDirectory(retired, { name: "Renamed" })),
      "INVALID_STATE",
    );
    expectRefused(
      apply(
        retired,
        actions.setPolicies({
          expectedRevision: retired.state.global.revision,
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: false,
          actor: ADMIN,
          at: at(3),
        }),
      ),
      "INVALID_STATE",
    );
    expectRefused(apply(retired, bootstrap()), "ALREADY_CONFIGURED");
  });
});

describe("Billing Workspace setup: reanchorWorkspace (ADR 0019)", () => {
  const reanchor = (
    overrides: { appDriveId?: string; ledgerDriveId?: string } = {},
    minutes = 2,
  ) =>
    actions.reanchorWorkspace({
      appDriveId: overrides.appDriveId ?? APP_DRIVE,
      ledgerDriveId: overrides.ledgerDriveId ?? LEDGER_DRIVE,
      actor: OPERATOR,
      at: at(minutes),
    });

  it("applies to a live workspace naming its own app drive and ledger, and changes no state", () => {
    const before = bootstrapped();
    const document = apply(before, reanchor());
    expectApplied(document);
    expect(document.state.global).toStrictEqual(before.state.global);
  });

  it("applies again: a repeat changes nothing", () => {
    const once = apply(bootstrapped(), reanchor());
    const twice = apply(once, reanchor({}, 3));
    expectApplied(twice);
    expect(twice.state.global).toStrictEqual(once.state.global);
  });

  it("refuses a workspace that was never bootstrapped", () => {
    expectRefused(apply(utils.createDocument(), reanchor()), "INVALID_STATE");
  });

  it("refuses a retired workspace", () => {
    const retired = apply(
      bootstrapped(),
      actions.retireWorkspace({
        reason: "duplicate",
        actor: OPERATOR,
        at: at(1),
      }),
    );
    expectRefused(apply(retired, reanchor()), "INVALID_STATE");
  });

  it("refuses another app drive or ledger, so the signed input always names this workspace's own", () => {
    expectRefused(
      apply(bootstrapped(), reanchor({ appDriveId: "other-app-drive" })),
      "INVALID_INPUT",
      "appDriveId",
    );
    expectRefused(
      apply(bootstrapped(), reanchor({ ledgerDriveId: "other-ledger" })),
      "INVALID_INPUT",
      "ledgerDriveId",
    );
  });
});
