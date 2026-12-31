/**
 * The two policy switches (ADR 0002, 0003), turning one off with a second
 * administrator (ADR 0013), and the administrators' directory history, at the
 * resolver seam.
 */
import { describe, expect, it } from "vitest";
import type {
  DirectoryHistoryEntry,
  DirectoryHistoryPage,
  Policies,
  PoliciesInput,
} from "../../../billing/protocol.js";
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import {
  directoryHistory,
  HISTORY_OPERATIONS_MAX,
} from "../directory-history.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  OPERATOR,
  PAYER,
  REVIEWER,
  TEAM,
  activeTeam,
  advance,
  code,
  nowIso,
  ok,
  setup,
  submitCommand,
} from "./harness.js";

type Team = Awaited<ReturnType<typeof activeTeam>>;

const OFF: PoliciesInput = {
  separateApproverAndPayer: false,
  adminRoleChangesNeedAnotherAdmin: false,
};

/** What a new workspace reads: ADR 0026's policy starts on. */
const DEFAULTS: Policies = {
  ...OFF,
  ownInvoiceNeedsAnotherReviewer: true,
  ownInvoiceNeedsAnotherPayer: true,
};

async function revisionOf(t: Team) {
  return ok(await t.workspace(ADMIN)).directory!.revision;
}

async function setPolicies(
  t: Team,
  policies: Partial<Policies>,
  who = ADMIN,
  revision?: number,
) {
  return t.command(who, {
    type: "setPolicies",
    revision: revision ?? (await revisionOf(t)),
    policies: { ...OFF, ...policies },
  });
}

async function saveTeam(
  t: Team,
  members: readonly {
    address: string;
    name: string;
    roles: readonly string[];
  }[],
  who = ADMIN,
  name = "Acme",
) {
  return t.command(who, {
    type: "saveDirectory",
    directory: { name, members, active: true, revision: await revisionOf(t) },
  });
}

const withRoles = (address: string, roles: string[]) =>
  TEAM.map((m) => (m.address === address ? { ...m, roles } : m));

async function workspaceId(t: Team) {
  const [ref] = await t.documents.liveWorkspaces(DRIVE);
  return ref.workspaceId;
}

/** BOB becomes a second administrator. */
async function addBobAsAdmin(t: Team) {
  const members = ok(await t.workspace(ADMIN)).directory!.members.map((m) =>
    m.address === BOB ? { ...m, roles: ["admin", "contributor"] } : m,
  );
  ok(await saveTeam(t, members));
}

/** ADR 0013: `who` asks to turn `policies` off; answers the request id. */
async function requestOff(t: Team, policies: Partial<Policies>, who = ADMIN) {
  return ok(
    await t.command(who, {
      type: "requestPolicyOff",
      turnOff: { ...OFF, ...policies },
    }),
  ).workspace.policyRequest!.id;
}

const confirmOff = (t: Team, requestId: string, who = BOB) =>
  t.command(who, { type: "confirmPolicyOff", requestId });

const cancelOff = (t: Team, requestId: string, who = ADMIN) =>
  t.command(who, { type: "cancelPolicyOff", requestId });

const history = async (
  t: Team,
  who = ADMIN,
  page: { before?: string | null; limit?: number } = {},
) => t.command(who, { type: "directoryHistory", ...page });

/** Counts the operation reads; `during` runs before each read is answered. */
function countReads(t: Team, during?: () => Promise<void>) {
  const read = t.documents.readDirectoryOperations.bind(t.documents);
  const counter = { reads: 0 };
  t.documents.readDirectoryOperations = async (...args) => {
    counter.reads++;
    await during?.();
    return read(...args);
  };
  return counter;
}

describe("every policy and history command needs an organization", () => {
  it.each([
    { type: "setPolicies", revision: 0, policies: OFF },
    { type: "directoryHistory" },
    {
      type: "requestPolicyOff",
      turnOff: { ...OFF, separateApproverAndPayer: true },
    },
  ])("$type answers INVALID_STATE before setup", async (command) => {
    expect(code(await setup().command(OPERATOR, command))).toBe(
      "INVALID_STATE",
    );
  });
});

describe("policies are read-only for members", () => {
  it("both start off, and every member reads them", async () => {
    const t = await activeTeam();
    for (const who of [ADMIN, ALICE, REVIEWER, PAYER]) {
      expect(ok(await t.workspace(who)).policies).toEqual(DEFAULTS);
    }
  });

  it("are null for anyone who is not a member, and before setup", async () => {
    const t = setup();
    expect(ok(await t.workspace(OPERATOR)).policies).toBeNull();
    const team = await activeTeam();
    expect(ok(await team.workspace(OPERATOR)).policies).toBeNull();
  });

  it("predicts who may change them: administrators only", async () => {
    const t = await activeTeam();
    expect(ok(await t.workspace(ADMIN)).can).toEqual([
      "saveDirectory",
      "setPolicies",
      "setBillingDetails",
      "directoryHistory",
      "changeOwnRoles",
    ]);
    for (const who of [ALICE, REVIEWER, PAYER, OPERATOR]) {
      expect(ok(await t.workspace(who)).can).toEqual([]);
    }
    expect(ok(await setup().workspace(OPERATOR)).can).toEqual([]);
  });
});

describe("setPolicies", () => {
  it("lets an administrator switch them, recorded with actor and server time", async () => {
    const t = await activeTeam();
    const before = await revisionOf(t);
    advance(60_000);
    const out = ok(await setPolicies(t, { separateApproverAndPayer: true }));
    expect(out.workspace.policies).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    });
    expect(out.workspace.directory?.revision).toBe(before + 1);
    expect(ok(await t.workspace(ALICE)).policies).toEqual(
      out.workspace.policies,
    );
    const state = t.documents.workspaceState(await workspaceId(t))!;
    expect(state.policies).toMatchObject({
      updatedBy: ADMIN,
      updatedAt: nowIso(),
    });
  });

  it("refuses everyone but an administrator, and leaves no operation", async () => {
    const t = await activeTeam();
    const id = await workspaceId(t);
    const logged = t.documents.operationLog(id).length;
    for (const who of [ALICE, REVIEWER, PAYER, OPERATOR]) {
      const result = await setPolicies(
        t,
        { separateApproverAndPayer: true },
        who,
      );
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "FORBIDDEN",
          message: "Only an administrator can change these settings.",
        },
      });
    }
    expect(t.documents.operationLog(id)).toHaveLength(logged);
    expect(ok(await t.workspace(ADMIN)).policies).toEqual(DEFAULTS);
  });

  it("refuses a stale revision with STALE_REVISION", async () => {
    const t = await activeTeam();
    const stale = await revisionOf(t);
    ok(await saveTeam(t, withRoles(BOB, ["contributor", "reviewer"])));
    const result = await setPolicies(
      t,
      { separateApproverAndPayer: true },
      ADMIN,
      stale,
    );
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "STALE_REVISION",
        message:
          "Settings or access changed since you loaded them. Reload and try again.",
      },
    });
    expect(ok(await t.workspace(ADMIN)).policies).toEqual(DEFAULTS);
  });

  it("validates its input", async () => {
    const t = await activeTeam();
    const revision = await revisionOf(t);
    expect(
      await t.command(ADMIN, {
        type: "setPolicies",
        revision,
        policies: { separateApproverAndPayer: true },
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        field: "policies.adminRoleChangesNeedAnotherAdmin",
      },
    });
    expect(
      await t.command(ADMIN, {
        type: "setPolicies",
        revision: "1",
        policies: OFF,
      }),
    ).toMatchObject({ ok: false, error: { field: "revision" } });
  });
});

describe("separateApproverAndPayer (ADR 0002)", () => {
  /** ALICE's invoice, accepted by PAYER (who also reviews). */
  async function acceptedByPayer(policy: boolean) {
    const t = await activeTeam();
    if (policy) ok(await setPolicies(t, { separateApproverAndPayer: true }));
    const id = ok(await t.command(ALICE, submitCommand("draft-a:1")))
      .submission!.id;
    ok(await t.command(PAYER, { type: "accept", submissionId: id }));
    return { ...t, id };
  }

  it("off: the approver may also pay", async () => {
    const t = await acceptedByPayer(false);
    expect(ok(await t.workspace(PAYER)).payments[0]).toMatchObject({
      id: t.id,
      can: ["schedulePayment"],
      problemActions: ["closePayment"],
    });
    ok(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire",
      }),
    );
  });

  it("on: the approver is refused in plain words, and may pay again once it is off", async () => {
    const t = await acceptedByPayer(true);
    expect(ok(await t.workspace(PAYER)).payments[0]).toMatchObject({
      can: [],
      problemActions: [],
    });
    const id = await workspaceId(t);
    const logged = t.documents.operationLog(id).length;
    expect(
      await t.command(PAYER, {
        type: "schedulePayment",
        submissionId: t.id,
        processorRef: "wire",
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "SELF_ACTION",
        message:
          "Payment must be made by someone other than the approver. You accepted this invoice, so another payment operator has to do this.",
      },
    });
    // Refused before anything is written.
    expect(t.documents.operationLog(id)).toHaveLength(logged);

    // ADR 0013: off takes a request and another administrator's confirmation.
    await addBobAsAdmin(t);
    ok(
      await confirmOff(
        t,
        await requestOff(t, { separateApproverAndPayer: true }),
      ),
    );
    expect(ok(await t.workspace(PAYER)).payments[0].can).toEqual([
      "schedulePayment",
    ]);
  });

  /**
   * ALICE's invoice, accepted by PAYER, with the policy on and BOB a second
   * payment operator who did not approve it.
   */
  async function withSecondPayer() {
    const t = await activeTeam();
    ok(await saveTeam(t, withRoles(BOB, ["contributor", "payments"])));
    ok(await setPolicies(t, { separateApproverAndPayer: true }));
    const id = ok(await t.command(ALICE, submitCommand("draft-a:1")))
      .submission!.id;
    ok(await t.command(PAYER, { type: "accept", submissionId: id }));
    return { ...t, id };
  }

  async function scheduledBy(t: Team, id: string, who: string) {
    return ok(
      await t.command(who, {
        type: "schedulePayment",
        submissionId: id,
        processorRef: "wire",
      }),
    ).submission!.payments.at(-1)!.id;
  }

  /** Each payment action, from a status it is allowed in, prepared by BOB. */
  const PAYMENT_ACTIONS: {
    name: string;
    command: (t: Team, id: string) => Promise<Record<string, unknown>>;
  }[] = [
    {
      name: "schedulePayment",
      command: (_t, id) =>
        Promise.resolve({
          type: "schedulePayment",
          submissionId: id,
          processorRef: "wire-2",
        }),
    },
    {
      name: "recordPayment",
      command: async (t, id) => ({
        type: "recordPayment",
        submissionId: id,
        paymentId: await scheduledBy(t, id, BOB),
        txRef: "tx-1",
      }),
    },
    {
      name: "reportPaymentIssue (finance)",
      command: async (t, id) => ({
        type: "reportPaymentIssue",
        submissionId: id,
        paymentId: await scheduledBy(t, id, BOB),
        issue: "Bounced",
      }),
    },
    {
      name: "payAgain",
      command: async (t, id) => {
        const paymentId = await scheduledBy(t, id, BOB);
        ok(
          await t.command(BOB, {
            type: "reportPaymentIssue",
            submissionId: id,
            paymentId,
            issue: "Bounced",
          }),
        );
        return { type: "payAgain", submissionId: id };
      },
    },
    {
      name: "closePayment",
      command: (_t, id) =>
        Promise.resolve({
          type: "closePayment",
          submissionId: id,
          reason: "CANCELLED",
        }),
    },
  ];

  it.each(PAYMENT_ACTIONS)(
    "on: $name is refused for the approver, writes nothing, and another payment operator may do it",
    async ({ command }) => {
      const t = await withSecondPayer();
      const cmd = await command(t, t.id);
      const id = await workspaceId(t);
      const logged = t.documents.operationLog(id).length;
      expect(await t.command(PAYER, cmd)).toEqual({
        ok: false,
        error: {
          code: "SELF_ACTION",
          message:
            "Payment must be made by someone other than the approver. You accepted this invoice, so another payment operator has to do this.",
        },
      });
      expect(t.documents.operationLog(id)).toHaveLength(logged);
      ok(await t.command(BOB, cmd));
    },
  );

  it("on: the approver comes from the record, not from the caller's roles now", async () => {
    const t = await withSecondPayer();
    // PAYER no longer reviews, so could not accept today; still the approver.
    ok(
      await saveTeam(
        t,
        withRoles(BOB, ["contributor", "payments"]).map((m) =>
          m.address === PAYER ? { ...m, roles: ["payments"] } : m,
        ),
      ),
    );
    expect(ok(await t.workspace(PAYER)).payments[0]).toMatchObject({
      id: t.id,
      can: [],
      problemActions: [],
    });
    expect(
      code(
        await t.command(PAYER, {
          type: "schedulePayment",
          submissionId: t.id,
          processorRef: "wire",
        }),
      ),
    ).toBe("SELF_ACTION");
    // Paying again is not approving: BOB, who reopened it, may still pay,
    // and PAYER is still the approver.
    const paymentId = await scheduledBy(t, t.id, BOB);
    ok(
      await t.command(BOB, {
        type: "reportPaymentIssue",
        submissionId: t.id,
        paymentId,
        issue: "Bounced",
      }),
    );
    ok(await t.command(BOB, { type: "payAgain", submissionId: t.id }));
    expect(
      code(
        await t.command(PAYER, {
          type: "schedulePayment",
          submissionId: t.id,
          processorRef: "wire",
        }),
      ),
    ).toBe("SELF_ACTION");
    await scheduledBy(t, t.id, BOB);
  });
});

describe("adminRoleChangesNeedAnotherAdmin (ADR 0003)", () => {
  async function twoAdmins() {
    const t = await activeTeam();
    await addBobAsAdmin(t);
    return t;
  }

  it("off: an administrator may change their own roles", async () => {
    const t = await twoAdmins();
    ok(await saveTeam(t, withRoles(ADMIN, ["admin", "reviewer"])));
    expect(ok(await t.workspace(ADMIN)).me.roles).toEqual([
      "admin",
      "reviewer",
    ]);
  });

  it("on: refused in plain words; another administrator may do it", async () => {
    const t = await twoAdmins();
    ok(await setPolicies(t, { adminRoleChangesNeedAnotherAdmin: true }));
    const ada = ok(await t.workspace(ADMIN));
    expect(ada.can).toEqual([
      "saveDirectory",
      "setPolicies",
      "setBillingDetails",
      "directoryHistory",
      "requestPolicyOff",
    ]);
    const mine = withRoles(ADMIN, ["admin", "reviewer"]).map((m) =>
      m.address === BOB ? { ...m, roles: ["admin", "contributor"] } : m,
    );
    expect(await saveTeam(t, mine)).toEqual({
      ok: false,
      error: {
        code: "SELF_ADMIN_CHANGE",
        message:
          "Only another administrator can change your roles. Ask another administrator to do it.",
      },
    });
    ok(await saveTeam(t, mine, BOB));
    expect(ok(await t.workspace(ADMIN)).me.roles).toEqual([
      "admin",
      "reviewer",
    ]);
    // Other members' roles stay the caller's to change.
    ok(
      await saveTeam(
        t,
        mine.map((m) =>
          m.address === ALICE
            ? { ...m, roles: ["contributor", "reviewer"] }
            : m,
        ),
      ),
    );
  });
});

describe("directory history", () => {
  /**
   * Bootstrap and activation (activeTeam), a refused save and policy change
   * written straight to the document, a save with a rename, a role change, a
   * removal and an organization rename, two policy switches with a save
   * that changes nothing between them.
   */
  async function changedTeam() {
    const t = await activeTeam();
    const setUpAt = nowIso();
    const id = await workspaceId(t);
    advance(1_000);
    const refused = await t.documents.dispatchWorkspace(
      id,
      [
        BillingWorkspace.actions.saveDirectory({
          expectedRevision: 1,
          name: "Stale",
          members: [{ address: ADMIN, name: "Ada", roles: ["admin"] }],
          active: true,
          actor: ADMIN,
          at: nowIso(),
        }),
        BillingWorkspace.actions.setPolicies({
          expectedRevision: await revisionOf(t),
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: true,
          actor: ALICE,
          at: nowIso(),
        }),
      ],
      {},
    );
    expect(refused.map((o) => o.kind)).toEqual([
      "reducer-error",
      "reducer-error",
    ]);
    advance(1_000);
    const renamedAt = nowIso();
    ok(
      await saveTeam(
        t,
        TEAM.filter((m) => m.address !== REVIEWER).map((m) =>
          m.address === BOB
            ? { ...m, name: "Robert" }
            : m.address === ALICE
              ? { ...m, roles: ["reviewer", "contributor"] }
              : m.address === PAYER
                ? { ...m, name: "Paula", roles: ["payments"] }
                : m,
        ),
        ADMIN,
        "Acme Ltd",
      ),
    );
    advance(1_000);
    const separatedAt = nowIso();
    ok(await setPolicies(t, { separateApproverAndPayer: true }));
    advance(1_000);
    // Saves the directory as it is: not a change.
    const same = ok(await t.workspace(ADMIN)).directory!;
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: same,
      }),
    );
    advance(1_000);
    const bothAt = nowIso();
    ok(
      await setPolicies(t, {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
      }),
    );
    return { ...t, setUpAt, renamedAt, separatedAt, bothAt };
  }

  it("lists who changed what and when, newest first, from applied operations only, never with the host operator's wallet", async () => {
    // Privacy regression: L6.
    const t = await changedTeam();
    const page = ok(await history(t)).directoryHistory!;
    expect(page.nextBefore).toBeNull();
    expect(JSON.stringify(page)).not.toContain(OPERATOR);
    const entries = page.entries.map(({ id: _id, ...entry }) => entry);
    expect(entries).toEqual([
      {
        at: t.bothAt,
        actor: ADMIN,
        actorName: "Ada Admin",
        changes: [
          {
            kind: "policyChanged",
            policy: "adminRoleChangesNeedAnotherAdmin",
            enabled: true,
          },
        ],
      },
      {
        at: t.separatedAt,
        actor: ADMIN,
        actorName: "Ada Admin",
        changes: [
          {
            kind: "policyChanged",
            policy: "separateApproverAndPayer",
            enabled: true,
          },
        ],
      },
      {
        at: t.renamedAt,
        actor: ADMIN,
        actorName: "Ada Admin",
        changes: [
          { kind: "organizationRenamed", before: "Acme", after: "Acme Ltd" },
          {
            kind: "rolesChanged",
            address: ALICE,
            name: "Alice",
            added: ["reviewer"],
            removed: [],
          },
          {
            kind: "memberRenamed",
            address: BOB,
            before: "Bob",
            after: "Robert",
          },
          {
            kind: "memberRenamed",
            address: PAYER,
            before: "Paul Payer",
            after: "Paula",
          },
          {
            kind: "rolesChanged",
            address: PAYER,
            name: "Paula",
            added: [],
            removed: ["reviewer"],
          },
          {
            kind: "memberRemoved",
            member: {
              address: REVIEWER,
              name: "Rita Reviewer",
              roles: ["contributor", "reviewer"],
            },
          },
        ],
      },
      {
        at: t.setUpAt,
        actor: ADMIN,
        actorName: "Ada Admin",
        changes: [
          { kind: "activated" },
          {
            kind: "memberAdded",
            member: { address: ALICE, name: "Alice", roles: ["contributor"] },
          },
          {
            kind: "memberAdded",
            member: { address: BOB, name: "Bob", roles: ["contributor"] },
          },
          {
            kind: "memberAdded",
            member: {
              address: REVIEWER,
              name: "Rita Reviewer",
              roles: ["contributor", "reviewer"],
            },
          },
          {
            kind: "memberAdded",
            member: {
              address: PAYER,
              name: "Paul Payer",
              roles: ["reviewer", "payments"],
            },
          },
        ],
      },
      {
        at: t.setUpAt,
        // The host operator is not a member: no wallet, just the role.
        actor: null,
        actorName: "Host operator",
        changes: [
          { kind: "organizationCreated", name: "Acme" },
          {
            kind: "memberAdded",
            member: { address: ADMIN, name: "Ada Admin", roles: ["admin"] },
          },
        ],
      },
    ]);
  });

  it("pages back with `before` and `limit`", async () => {
    const t = await changedTeam();
    const all = ok(await history(t)).directoryHistory!.entries;
    const seen: DirectoryHistoryEntry[] = [];
    let before: string | null = null;
    for (let pages = 0; pages < 5; pages++) {
      const page: DirectoryHistoryPage = ok(
        await history(t, ADMIN, { before, limit: 2 }),
      ).directoryHistory!;
      expect(page.entries.length).toBeLessThanOrEqual(2);
      seen.push(...page.entries);
      before = page.nextBefore;
      if (before === null) break;
    }
    expect(seen).toEqual(all);
    expect(all).toHaveLength(5);
  });

  it("is for administrators only", async () => {
    const t = await changedTeam();
    for (const who of [ALICE, BOB, PAYER, OPERATOR]) {
      expect(await history(t, who)).toEqual({
        ok: false,
        error: {
          code: "FORBIDDEN",
          message: "Only an administrator can see the change history.",
        },
      });
    }
    // Nor does any member's workspace carry it.
    expect(JSON.stringify(ok(await t.workspace(ALICE)))).not.toContain(
      "Rita Reviewer",
    );
  });

  it("validates paging input, and refuses a `before` that names no entry", async () => {
    const t = await changedTeam();
    for (const [page, field] of [
      [{ limit: 0 }, "limit"],
      [{ limit: 201 }, "limit"],
      [{ before: 5 }, "before"],
      [{ before: "no-such-entry" }, "before"],
    ] as const) {
      expect(
        await t.command(ADMIN, { type: "directoryHistory", ...page }),
      ).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", field } });
    }
  });

  it("fails closed when the operations do not add up to the stored directory", async () => {
    const t = await activeTeam();
    t.documents.tamperState(await workspaceId(t), (state) => {
      state.members[0].name = "Mallory";
    });
    expect(code(await history(t))).toBe("UNAVAILABLE");
  });

  it("counts a reshuffled operation once, where its later copy stands", async () => {
    const t = await changedTeam();
    const id = await workspaceId(t);
    const state = t.documents.workspaceState(id)!;
    const { operations } = await t.documents.readDirectoryOperations(
      id,
      {},
      HISTORY_OPERATIONS_MAX,
    );
    const last = operations.at(-1)!;
    const moved = { ...last, index: last.index + 100 };
    const once = directoryHistory(operations, state)!;
    const twice = directoryHistory([...operations, moved], state)!;
    // Entry ids are operation ids, so a reshuffle keeps them.
    expect(twice.map((e) => e.id)).toEqual(once.map((e) => e.id));
    // Without the reshuffle rule the second copy would not replay.
    expect(
      directoryHistory([...operations, { ...moved, id: "other" }], state),
    ).toBeNull();
  });

  it("does not depend on the key order of the stored state (jsonb on the host)", async () => {
    const t = await changedTeam();
    const id = await workspaceId(t);
    const state = t.documents.workspaceState(id)!;
    const { operations } = await t.documents.readDirectoryOperations(
      id,
      {},
      HISTORY_OPERATIONS_MAX,
    );
    const reordered = {
      ...state,
      members: state.members.map(({ roles, name, address }) => ({
        roles,
        name,
        address,
      })),
      policies: {
        updatedBy: state.policies.updatedBy,
        updatedAt: state.policies.updatedAt,
        ownInvoiceNeedsAnotherReviewer:
          state.policies.ownInvoiceNeedsAnotherReviewer,
        ownInvoiceNeedsAnotherPayer: state.policies.ownInvoiceNeedsAnotherPayer,
        adminRoleChangesNeedAnotherAdmin:
          state.policies.adminRoleChangesNeedAnotherAdmin,
        separateApproverAndPayer: state.policies.separateApproverAndPayer,
      },
    };
    expect(directoryHistory(operations, reordered)).toEqual(
      directoryHistory(operations, state),
    );
    expect(directoryHistory(operations, reordered)).not.toBeNull();
  });

  it("records a policy switched off and on, and the change made in between, each with its actor", async () => {
    const t = await activeTeam();
    await addBobAsAdmin(t);
    ok(await setPolicies(t, { adminRoleChangesNeedAnotherAdmin: true }));
    advance(1_000);
    const askedAt = nowIso();
    const requestId = await requestOff(t, {
      adminRoleChangesNeedAnotherAdmin: true,
    });
    advance(1_000);
    const offAt = nowIso();
    ok(await confirmOff(t, requestId));
    advance(1_000);
    const ownAt = nowIso();
    ok(
      await saveTeam(
        t,
        withRoles(ADMIN, ["admin", "reviewer"]).map((m) =>
          m.address === BOB ? { ...m, roles: ["admin", "contributor"] } : m,
        ),
      ),
    );
    advance(1_000);
    const onAt = nowIso();
    ok(await setPolicies(t, { adminRoleChangesNeedAnotherAdmin: true }));
    const [on, own, off, asked] = ok(await history(t)).directoryHistory!
      .entries;
    expect([on, own, off, asked].map(({ id: _id, ...entry }) => entry)).toEqual(
      [
        {
          at: onAt,
          actor: ADMIN,
          actorName: "Ada Admin",
          changes: [
            {
              kind: "policyChanged",
              policy: "adminRoleChangesNeedAnotherAdmin",
              enabled: true,
            },
          ],
        },
        {
          at: ownAt,
          actor: ADMIN,
          actorName: "Ada Admin",
          changes: [
            {
              kind: "rolesChanged",
              address: ADMIN,
              name: "Ada Admin",
              added: ["reviewer"],
              removed: [],
            },
          ],
        },
        {
          at: offAt,
          actor: BOB,
          actorName: "Bob",
          changes: [
            {
              kind: "policyOffConfirmed",
              policies: ["adminRoleChangesNeedAnotherAdmin"],
              requestedBy: ADMIN,
              requestedByName: "Ada Admin",
            },
            {
              kind: "policyChanged",
              policy: "adminRoleChangesNeedAnotherAdmin",
              enabled: false,
            },
          ],
        },
        {
          at: askedAt,
          actor: ADMIN,
          actorName: "Ada Admin",
          changes: [
            {
              kind: "policyOffRequested",
              policies: ["adminRoleChangesNeedAnotherAdmin"],
            },
          ],
        },
      ],
    );
  });

  it("reads and replays the operations once per directory revision", async () => {
    const t = await changedTeam();
    const counter = countReads(t);
    const all = ok(await history(t)).directoryHistory!;
    ok(await history(t, ADMIN, { limit: 2 }));
    ok(await history(t, ADMIN, { before: all.entries[1].id, limit: 2 }));
    expect(counter.reads).toBe(1);
    // Any other workspace operation moves the revision: one re-read, then
    // cached again (the cache is keyed on the operation revision).
    ok(await t.command(ALICE, submitCommand("draft-a:1")));
    const unchanged = ok(await history(t)).directoryHistory!;
    expect(unchanged).toEqual(all);
    expect(counter.reads).toBe(2);
    ok(await history(t));
    expect(counter.reads).toBe(2);
    // A directory change is read on the next call.
    advance(1_000);
    const current = ok(await t.workspace(ADMIN)).directory!;
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: { ...current, name: "Acme Group" },
      }),
    );
    const after = ok(await history(t)).directoryHistory!;
    expect(counter.reads).toBe(3);
    expect(after.entries[0].changes).toEqual([
      { kind: "organizationRenamed", before: "Acme Ltd", after: "Acme Group" },
    ]);
    expect(after.entries.slice(1)).toEqual(all.entries);
  });

  it("retries once when a change lands while it reads, without an alarm", async () => {
    const unexpected: unknown[] = [];
    const t = await activeTeam(undefined, DRIVE, {
      onUnexpected: (error) => unexpected.push(error),
    });
    let landed = false;
    const counter = countReads(t, async () => {
      if (landed) return;
      landed = true;
      ok(await setPolicies(t, { separateApproverAndPayer: true }));
    });
    const page = ok(await history(t)).directoryHistory!;
    expect(counter.reads).toBe(2);
    expect(page.entries[0].changes).toEqual([
      {
        kind: "policyChanged",
        policy: "separateApproverAndPayer",
        enabled: true,
      },
    ]);
    expect(unexpected).toEqual([]);
  });

  it("answers UNAVAILABLE when changes keep landing while it reads", async () => {
    const t = await activeTeam();
    let on = false;
    const counter = countReads(t, async () => {
      on = !on;
      ok(await setPolicies(t, { separateApproverAndPayer: on }));
    });
    expect(code(await history(t))).toBe("UNAVAILABLE");
    expect(counter.reads).toBe(2);
  });

  it("says so when the history is too long to show", async () => {
    const unexpected: unknown[] = [];
    const t = await activeTeam(undefined, DRIVE, {
      onUnexpected: (error) => unexpected.push(error),
    });
    t.documents.readDirectoryOperations = () =>
      Promise.resolve({ operations: [], complete: false });
    expect(await history(t)).toEqual({
      ok: false,
      error: {
        code: "UNAVAILABLE",
        message:
          "The change history is too long to show here. Ask whoever looks after your workspace for it.",
      },
    });
    expect(unexpected).toHaveLength(1);
  });
});

describe("ADR 0013: turning a policy off needs a second administrator", () => {
  /** ADMIN and BOB administer; both policies are on. */
  async function twoAdminsBothOn() {
    const t = await activeTeam();
    await addBobAsAdmin(t);
    ok(
      await setPolicies(t, {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
      }),
    );
    return t;
  }

  const ALL_ON: Policies = {
    separateApproverAndPayer: true,
    adminRoleChangesNeedAnotherAdmin: true,
    ownInvoiceNeedsAnotherReviewer: true,
    ownInvoiceNeedsAnotherPayer: true,
  };

  /** The two policies of ADR 0002 and 0003, named in one request. */
  const BOTH = {
    separateApproverAndPayer: true,
    adminRoleChangesNeedAnotherAdmin: true,
  };

  it("setPolicies refuses turning a policy off in plain words and writes nothing; turning on is immediate", async () => {
    const t = await activeTeam();
    ok(await setPolicies(t, { adminRoleChangesNeedAnotherAdmin: true }));
    const id = await workspaceId(t);
    const logged = t.documents.operationLog(id).length;
    expect(await setPolicies(t, { separateApproverAndPayer: true })).toEqual({
      ok: false,
      error: {
        code: "SECOND_ADMIN_REQUIRED",
        message: "Turning a policy off needs another administrator to confirm.",
      },
    });
    expect(t.documents.operationLog(id)).toHaveLength(logged);
    const out = ok(
      await setPolicies(t, {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: true,
      }),
    );
    expect(out.workspace.policies).toEqual(ALL_ON);
  });

  it("an organization with one administrator cannot turn a policy off", async () => {
    const t = await activeTeam();
    ok(await setPolicies(t, { separateApproverAndPayer: true }));
    expect(ok(await t.workspace(ADMIN)).can).not.toContain("requestPolicyOff");
    const id = await workspaceId(t);
    const logged = t.documents.operationLog(id).length;
    expect(
      await t.command(ADMIN, {
        type: "requestPolicyOff",
        turnOff: { ...OFF, separateApproverAndPayer: true },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "SECOND_ADMIN_REQUIRED",
        message:
          "Turning a policy off needs another administrator to confirm. Add another administrator first.",
      },
    });
    expect(t.documents.operationLog(id)).toHaveLength(logged);
    expect(ok(await t.workspace(ADMIN)).policyRequest).toBeNull();
  });

  it("asks, shows the request to every member, and another administrator confirms", async () => {
    const t = await twoAdminsBothOn();
    const before = await revisionOf(t);
    expect(ok(await t.workspace(ADMIN)).can).toEqual([
      "saveDirectory",
      "setPolicies",
      "setBillingDetails",
      "directoryHistory",
      "requestPolicyOff",
    ]);
    advance(60_000);
    const askedAt = nowIso();
    const requestId = await requestOff(t, {
      adminRoleChangesNeedAnotherAdmin: true,
    });
    const request = {
      id: requestId,
      turnOff: {
        ...OFF,
        adminRoleChangesNeedAnotherAdmin: true,
        ownInvoiceNeedsAnotherReviewer: false,
        ownInvoiceNeedsAnotherPayer: false,
      },
      requestedBy: ADMIN,
      requestedByName: "Ada Admin",
      requestedAt: askedAt,
    };
    const ada = ok(await t.workspace(ADMIN));
    expect(ada.policies).toEqual(ALL_ON);
    expect(ada.policyRequest).toEqual(request);
    expect(ada.directory!.revision).toBe(before);
    expect(ada.can).toEqual([
      "saveDirectory",
      "setPolicies",
      "setBillingDetails",
      "directoryHistory",
      "cancelPolicyOff",
    ]);
    const bob = ok(await t.workspace(BOB));
    expect(bob.policyRequest).toEqual(request);
    // The own-roles policy is on: no changeOwnRoles.
    expect(bob.can).toEqual([
      "saveDirectory",
      "setPolicies",
      "setBillingDetails",
      "directoryHistory",
      "confirmPolicyOff",
      "cancelPolicyOff",
    ]);
    for (const who of [ALICE, REVIEWER, PAYER]) {
      const member = ok(await t.workspace(who));
      expect(member.policyRequest).toEqual(request);
      expect(member.can).toEqual([]);
    }
    expect(ok(await t.workspace(OPERATOR)).policyRequest).toBeNull();

    advance(60_000);
    const out = ok(await confirmOff(t, requestId));
    expect(out.workspace.policies).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    });
    expect(out.workspace.policyRequest).toBeNull();
    expect(out.workspace.directory!.revision).toBe(before + 1);
    const state = t.documents.workspaceState(await workspaceId(t))!;
    expect(state.policies).toMatchObject({
      updatedBy: BOB,
      updatedAt: nowIso(),
    });
  });

  it("refuses the requester's own confirmation in plain words, and writes nothing", async () => {
    const t = await twoAdminsBothOn();
    const requestId = await requestOff(t, { separateApproverAndPayer: true });
    const id = await workspaceId(t);
    const logged = t.documents.operationLog(id).length;
    expect(await confirmOff(t, requestId, ADMIN)).toEqual({
      ok: false,
      error: {
        code: "SECOND_ADMIN_REQUIRED",
        message:
          "You asked to turn this off, so another administrator has to confirm it.",
      },
    });
    expect(t.documents.operationLog(id)).toHaveLength(logged);
    expect(ok(await t.workspace(ADMIN)).policies).toEqual(ALL_ON);
  });

  it("refuses a second request while one is open", async () => {
    const t = await twoAdminsBothOn();
    const requestId = await requestOff(t, { separateApproverAndPayer: true });
    for (const who of [ADMIN, BOB]) {
      expect(
        await t.command(who, {
          type: "requestPolicyOff",
          turnOff: { ...OFF, adminRoleChangesNeedAnotherAdmin: true },
        }),
      ).toMatchObject({
        ok: false,
        error: {
          code: "INVALID_STATE",
          message:
            "A request to turn a policy off is already waiting. Confirm or cancel it first.",
        },
      });
    }
    expect(ok(await t.workspace(ADMIN)).policyRequest?.id).toBe(requestId);
  });

  it("refuses an unknown request id, and a request that is no longer open", async () => {
    const t = await twoAdminsBothOn();
    const gone = {
      ok: false,
      error: {
        code: "NOT_FOUND",
        message:
          "This request to turn a policy off is no longer open. Reload to see the current one.",
      },
    };
    expect(await confirmOff(t, "no-such-request")).toEqual(gone);
    expect(await cancelOff(t, "no-such-request")).toEqual(gone);
    const first = await requestOff(t, { separateApproverAndPayer: true });
    // Bob declines; the old id confirms nothing.
    ok(await cancelOff(t, first, BOB));
    expect(await confirmOff(t, first)).toEqual(gone);
    const second = await requestOff(t, { separateApproverAndPayer: true }, BOB);
    expect(second).not.toBe(first);
    expect(await confirmOff(t, first, ADMIN)).toEqual(gone);
    expect(ok(await t.workspace(ADMIN)).policies).toEqual(ALL_ON);
  });

  it("the requester withdraws, or another administrator declines; nothing turns off", async () => {
    const t = await twoAdminsBothOn();
    const before = await revisionOf(t);
    for (const who of [ADMIN, BOB]) {
      const requestId = await requestOff(t, { separateApproverAndPayer: true });
      const out = ok(await cancelOff(t, requestId, who));
      expect(out.workspace.policyRequest).toBeNull();
      expect(out.workspace.policies).toEqual(ALL_ON);
      expect(out.workspace.directory!.revision).toBe(before);
    }
  });

  it("refuses every step to anyone but an administrator, and writes nothing", async () => {
    const t = await twoAdminsBothOn();
    const requestId = await requestOff(t, { separateApproverAndPayer: true });
    const id = await workspaceId(t);
    const logged = t.documents.operationLog(id).length;
    for (const who of [ALICE, REVIEWER, PAYER, OPERATOR]) {
      for (const command of [
        {
          type: "requestPolicyOff",
          turnOff: { ...OFF, adminRoleChangesNeedAnotherAdmin: true },
        },
        { type: "confirmPolicyOff", requestId },
        { type: "cancelPolicyOff", requestId },
      ]) {
        expect(await t.command(who, command)).toMatchObject({
          ok: false,
          error: {
            code: "FORBIDDEN",
            message: "Only an administrator can change these settings.",
          },
        });
      }
    }
    expect(t.documents.operationLog(id)).toHaveLength(logged);
  });

  it("a confirmation leaves the other policy as it is then", async () => {
    const t = await activeTeam();
    await addBobAsAdmin(t);
    ok(await setPolicies(t, { adminRoleChangesNeedAnotherAdmin: true }));
    const requestId = await requestOff(t, {
      adminRoleChangesNeedAnotherAdmin: true,
    });
    // While it waits, Bob turns the other policy on: immediate.
    ok(
      await setPolicies(
        t,
        {
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: true,
        },
        BOB,
      ),
    );
    const out = ok(await confirmOff(t, requestId));
    expect(out.workspace.policies).toEqual({
      separateApproverAndPayer: true,
      adminRoleChangesNeedAnotherAdmin: false,
      ownInvoiceNeedsAnotherReviewer: true,
      ownInvoiceNeedsAnotherPayer: true,
    });
  });

  it("refuses naming no policy, or one that is already off", async () => {
    const t = await activeTeam();
    await addBobAsAdmin(t);
    ok(await setPolicies(t, { separateApproverAndPayer: true }));
    expect(
      await t.command(ADMIN, { type: "requestPolicyOff", turnOff: OFF }),
    ).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "turnOff" },
    });
    expect(
      await t.command(ADMIN, {
        type: "requestPolicyOff",
        turnOff: { ...OFF, adminRoleChangesNeedAnotherAdmin: true },
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        field: "turnOff.adminRoleChangesNeedAnotherAdmin",
      },
    });
  });

  it("validates its input", async () => {
    const t = await activeTeam();
    expect(
      await t.command(ADMIN, {
        type: "requestPolicyOff",
        turnOff: { separateApproverAndPayer: true },
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        field: "turnOff.adminRoleChangesNeedAnotherAdmin",
      },
    });
    for (const type of ["confirmPolicyOff", "cancelPolicyOff"]) {
      expect(
        await t.command(ADMIN, { type, requestId: "bad id!" }),
      ).toMatchObject({
        ok: false,
        error: { code: "INVALID_INPUT", field: "requestId" },
      });
    }
  });

  it("names a requester who left the directory as a former member", async () => {
    const t = await twoAdminsBothOn();
    await requestOff(t, { separateApproverAndPayer: true }, BOB);
    const members = ok(await t.workspace(ADMIN)).directory!.members.filter(
      (m) => m.address !== BOB,
    );
    ok(await saveTeam(t, members));
    expect(ok(await t.workspace(ADMIN)).policyRequest).toMatchObject({
      requestedBy: BOB,
      requestedByName: "Former member",
    });
    expect(ok(await t.workspace(ADMIN)).can).toEqual([
      "saveDirectory",
      "setPolicies",
      "setBillingDetails",
      "directoryHistory",
      "confirmPolicyOff",
      "cancelPolicyOff",
    ]);
  });

  it("shows a request and cancellation between history reads on different replicas", async () => {
    const t = await twoAdminsBothOn();
    ok(await history(t));
    const other = setup(t.db);
    const id = await requestOff(other, BOTH);
    ok(await cancelOff(other, id, BOB));
    expect(
      ok(await history(t))
        .directoryHistory!.entries.slice(0, 2)
        .map((e) => e.changes[0].kind),
    ).toEqual(["policyOffCancelled", "policyOffRequested"]);
  });

  it("keeps the history cache for two administrators with a policy on, until any operation", async () => {
    const t = await twoAdminsBothOn();
    const counter = countReads(t);
    ok(await history(t));
    ok(await history(t));
    expect(counter.reads).toBe(1);
    // Request then cancel leaves the same snapshot; the revision still moves.
    const id = await requestOff(t, BOTH);
    ok(await cancelOff(t, id, BOB));
    expect(
      ok(await history(t))
        .directoryHistory!.entries.slice(0, 2)
        .map((e) => e.changes[0].kind),
    ).toEqual(["policyOffCancelled", "policyOffRequested"]);
    expect(counter.reads).toBe(2);
    ok(await history(t));
    expect(counter.reads).toBe(2);
  });

  it("records who asked, who declined, withdrew or confirmed, and when", async () => {
    const t = await twoAdminsBothOn();
    advance(1_000);
    const askedAt = nowIso();
    const first = await requestOff(t, { separateApproverAndPayer: true });
    advance(1_000);
    const declinedAt = nowIso();
    ok(await cancelOff(t, first, BOB));
    advance(1_000);
    const secondAt = nowIso();
    const second = await requestOff(t, BOTH, BOB);
    advance(1_000);
    const withdrawnAt = nowIso();
    ok(await cancelOff(t, second, BOB));
    advance(1_000);
    const thirdAt = nowIso();
    const third = await requestOff(t, BOTH, BOB);
    advance(1_000);
    const confirmedAt = nowIso();
    ok(await confirmOff(t, third, ADMIN));
    const entries = ok(await history(t)).directoryHistory!.entries.map(
      ({ id: _id, ...entry }) => entry,
    );
    const both = [
      "separateApproverAndPayer",
      "adminRoleChangesNeedAnotherAdmin",
    ];
    expect(entries.slice(0, 6)).toEqual([
      {
        at: confirmedAt,
        actor: ADMIN,
        actorName: "Ada Admin",
        changes: [
          {
            kind: "policyOffConfirmed",
            policies: both,
            requestedBy: BOB,
            requestedByName: "Bob",
          },
          { kind: "policyChanged", policy: both[0], enabled: false },
          { kind: "policyChanged", policy: both[1], enabled: false },
        ],
      },
      {
        at: thirdAt,
        actor: BOB,
        actorName: "Bob",
        changes: [{ kind: "policyOffRequested", policies: both }],
      },
      {
        at: withdrawnAt,
        actor: BOB,
        actorName: "Bob",
        changes: [
          {
            kind: "policyOffCancelled",
            policies: both,
            requestedBy: BOB,
            requestedByName: "Bob",
          },
        ],
      },
      {
        at: secondAt,
        actor: BOB,
        actorName: "Bob",
        changes: [{ kind: "policyOffRequested", policies: both }],
      },
      {
        at: declinedAt,
        actor: BOB,
        actorName: "Bob",
        changes: [
          {
            kind: "policyOffCancelled",
            policies: ["separateApproverAndPayer"],
            requestedBy: ADMIN,
            requestedByName: "Ada Admin",
          },
        ],
      },
      {
        at: askedAt,
        actor: ADMIN,
        actorName: "Ada Admin",
        changes: [
          {
            kind: "policyOffRequested",
            policies: ["separateApproverAndPayer"],
          },
        ],
      },
    ]);
  });
});
