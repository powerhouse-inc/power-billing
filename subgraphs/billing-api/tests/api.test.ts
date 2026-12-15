import { describe, expect, it } from "vitest";
import {
  ADMIN,
  ALICE,
  DRIVE,
  DRIVE_SLUG,
  OPERATOR,
  OTHER_DRIVE,
  STRANGER,
  code,
  ok,
  setup,
} from "./harness.js";

describe("billing API: caller", () => {
  it("refuses an unauthenticated caller", async () => {
    const t = setup();
    expect(code(await t.workspace(undefined))).toBe("UNAUTHENTICATED");
    expect(
      code(
        await t.command(undefined, {
          type: "getSubmission",
          submissionId: "x",
        }),
      ),
    ).toBe("UNAUTHENTICATED");
  });
});

describe("billing API: host access", () => {
  it("refuses a caller without read access to the drive", async () => {
    const t = setup();
    expect(code(await t.workspace(STRANGER))).toBe("FORBIDDEN");
    expect(code(await t.workspace(ALICE, "no-such-drive"))).toBe("FORBIDDEN");
  });

  it("refuses an id that is not a drive", async () => {
    const t = setup();
    expect(code(await t.workspace(ALICE, "note-1"))).toBe("FORBIDDEN");
  });

  it("fails closed on a host without authentication", async () => {
    const t = setup();
    t.host.policy = "OPEN";
    expect(code(await t.workspace(ALICE))).toBe("UNAVAILABLE");
  });

  it("answers an unconfigured drive, by slug, with its canonical id", async () => {
    const t = setup();
    const ws = ok(await t.workspace(ALICE, DRIVE_SLUG));
    expect(ws).toMatchObject({
      protocol: 1,
      driveId: DRIVE,
      phase: "unconfigured",
      me: { address: ALICE, name: null, roles: [], canBootstrap: false },
      organization: null,
      directory: null,
      mine: [],
      review: [],
      payments: [],
    });
    expect(ok(await t.workspace(OPERATOR)).me.canBootstrap).toBe(true);
  });
});

describe("billing API: bootstrap", () => {
  const bootstrap = {
    type: "bootstrap",
    name: "Acme",
    admin: { name: "Ada Admin", address: ADMIN },
  } as const;

  it("lets only a listed host operator choose the first administrator", async () => {
    const t = setup();
    expect(code(await t.command(ALICE, bootstrap))).toBe("FORBIDDEN");
    expect(ok(await t.workspace(ALICE)).phase).toBe("unconfigured");

    const out = ok(await t.command(OPERATOR, bootstrap));
    expect(out.workspace.phase).toBe("setup");
    // The operator is not a member: no directory, no organization data.
    expect(out.workspace.directory).toBeNull();
    expect(out.workspace.me.canBootstrap).toBe(false);

    const admin = ok(await t.workspace(ADMIN));
    expect(admin.me).toMatchObject({ name: "Ada Admin", roles: ["admin"] });
    expect(admin.directory).toEqual({
      name: "Acme",
      active: false,
      revision: 1,
      members: [{ address: ADMIN, name: "Ada Admin", roles: ["admin"] }],
    });
  });

  it("saves the first administrator once", async () => {
    const t = setup();
    ok(await t.command(OPERATOR, bootstrap));
    const again = await t.command(OPERATOR, {
      ...bootstrap,
      admin: { name: "Mallory", address: STRANGER },
    });
    expect(code(again)).toBe("ALREADY_CONFIGURED");
    expect(
      ok(await t.workspace(ADMIN)).directory?.members.map((m) => m.address),
    ).toEqual([ADMIN]);
  });

  it("scopes the organization to one canonical drive", async () => {
    const t = setup();
    ok(await t.command(OPERATOR, bootstrap, DRIVE_SLUG));
    expect(ok(await t.workspace(ADMIN, DRIVE)).phase).toBe("setup");
    expect(ok(await t.workspace(ADMIN, OTHER_DRIVE))).toMatchObject({
      phase: "unconfigured",
      directory: null,
    });
  });

  it("validates the administrator wallet", async () => {
    const t = setup();
    const bad = await t.command(OPERATOR, {
      ...bootstrap,
      admin: {
        name: "A",
        address: "0x0000000000000000000000000000000000000000",
      },
    });
    expect(bad).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "admin.address" },
    });
  });
});
