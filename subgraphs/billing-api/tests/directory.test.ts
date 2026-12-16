import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  OPERATOR,
  PAYER,
  STRANGER,
  TEAM,
  activeTeam,
  code,
  ok,
  setup,
} from "./harness.js";

const member = (address: string, name: string, ...roles: string[]) => ({
  address,
  name,
  roles,
});

async function inSetup() {
  const t = setup();
  ok(
    await t.command(OPERATOR, {
      type: "bootstrap",
      name: "Acme",
      admin: { name: "Ada Admin", address: ADMIN },
    }),
  );
  const save = (
    who: string,
    members: unknown[],
    revision: number,
    active = false,
    name = "Acme",
  ) =>
    t.command(who, {
      type: "saveDirectory",
      directory: { name, members, active, revision },
    });
  return { ...t, save };
}

describe("billing API: directory", () => {
  it("lets an administrator add people with several roles", async () => {
    const t = await inSetup();
    const out = ok(
      await t.save(
        ADMIN,
        [
          member(ADMIN, "Ada Admin", "admin"),
          member(
            ALICE.toUpperCase().replace("0X", "0x"),
            "Alice",
            "contributor",
            "reviewer",
          ),
        ],
        1,
      ),
    );
    expect(out.workspace.directory?.revision).toBe(2);
    const alice = ok(await t.workspace(ALICE));
    expect(alice.me).toMatchObject({
      name: "Alice",
      roles: ["contributor", "reviewer"],
    });
    expect(alice.directory).toBeNull();
    expect(alice.organization).toEqual({ name: "Acme", active: false });
  });

  it("refuses everyone but an administrator", async () => {
    const t = await inSetup();
    ok(
      await t.save(
        ADMIN,
        [
          member(ADMIN, "Ada Admin", "admin"),
          member(ALICE, "Alice", "contributor"),
        ],
        1,
      ),
    );
    const [ref] = await t.documents.liveWorkspaces(DRIVE);
    const logged = t.documents.operationLog(ref.workspaceId).length;
    for (const who of [ALICE, OPERATOR, STRANGER]) {
      const r = await t.save(who, [member(who, "Me", "admin")], 2);
      expect(code(r), who).toBe("FORBIDDEN");
    }
    // Refused before anything is written, not only by the reducer.
    expect(t.documents.operationLog(ref.workspaceId)).toHaveLength(logged);
    expect(ok(await t.workspace(ADMIN)).directory?.members).toHaveLength(2);
  });

  it("rejects a stale revision", async () => {
    const t = await inSetup();
    ok(
      await t.save(
        ADMIN,
        [
          member(ADMIN, "Ada Admin", "admin"),
          member(ALICE, "Alice", "contributor"),
        ],
        1,
      ),
    );
    const stale = await t.save(
      ADMIN,
      [member(ADMIN, "Ada Admin", "admin"), member(BOB, "Bob", "contributor")],
      1,
    );
    expect(code(stale)).toBe("STALE_REVISION");
    expect(
      ok(await t.workspace(ADMIN)).directory?.members.map((m) => m.name),
    ).toEqual(["Ada Admin", "Alice"]);
  });

  it("keeps at least one administrator and never lets one demote themselves", async () => {
    const t = await inSetup();
    expect(
      code(await t.save(ADMIN, [member(ADMIN, "Ada Admin", "contributor")], 1)),
    ).toBe("LAST_ADMIN");
    ok(
      await t.save(
        ADMIN,
        [member(ADMIN, "Ada Admin", "admin"), member(BOB, "Bob", "admin")],
        1,
      ),
    );
    expect(
      code(
        await t.save(
          ADMIN,
          [
            member(ADMIN, "Ada Admin", "contributor"),
            member(BOB, "Bob", "admin"),
          ],
          2,
        ),
      ),
    ).toBe("SELF_ADMIN_CHANGE");
    expect(code(await t.save(ADMIN, [member(BOB, "Bob", "admin")], 2))).toBe(
      "SELF_ADMIN_CHANGE",
    );
    // Another administrator may change Ada.
    ok(
      await t.save(
        BOB,
        [
          member(ADMIN, "Ada Admin", "contributor"),
          member(BOB, "Bob", "admin"),
        ],
        2,
      ),
    );
    expect(ok(await t.workspace(ADMIN)).directory).toBeNull();
  });

  it("activates only a complete team without self-review gaps", async () => {
    const t = await inSetup();
    const missingPayments = [
      member(ADMIN, "Ada Admin", "admin"),
      member(ALICE, "Alice", "contributor"),
      member(BOB, "Bob", "reviewer"),
    ];
    expect(code(await t.save(ADMIN, missingPayments, 1, true))).toBe(
      "SETUP_INCOMPLETE",
    );
    const soleReviewerContributes = [
      member(ADMIN, "Ada Admin", "admin", "payments"),
      member(ALICE, "Alice", "contributor", "reviewer"),
    ];
    expect(code(await t.save(ADMIN, soleReviewerContributes, 1, true))).toBe(
      "SETUP_INCOMPLETE",
    );
    expect(ok(await t.workspace(ADMIN)).phase).toBe("setup");
    ok(await t.save(ADMIN, [...TEAM], 1, true));
    expect(ok(await t.workspace(ALICE)).phase).toBe("active");
  });

  it("does not deactivate an active workspace", async () => {
    const t = await activeTeam();
    const r = await t.command(ADMIN, {
      type: "saveDirectory",
      directory: { name: "Acme", members: TEAM, active: false, revision: 2 },
    });
    expect(code(r)).toBe("INVALID_INPUT");
  });

  it("removing a member ends their access at once", async () => {
    const t = await activeTeam();
    const without = TEAM.filter((m) => m.address !== PAYER);
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          members: without,
          active: true,
          revision: 2,
        },
      }),
    );
    const paul = ok(await t.workspace(PAYER));
    expect(paul).toMatchObject({
      me: { roles: [], name: null },
      organization: null,
      directory: null,
      payments: [],
    });
  });
});
