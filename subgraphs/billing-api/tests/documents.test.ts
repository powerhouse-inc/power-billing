/**
 * Ticket 07c tests: document-backed workspace setup, host protection,
 * fail-closed checks, bootstrap races and processor lag, and every attack
 * path of design 07 A12 (workspace trust anchor). The fake signs and
 * verifies for real and feeds the real BillingIndex processor.
 */
import { describe, expect, it } from "vitest";
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import {
  makeSigner,
  signFor,
} from "../../../processors/billing-index/test-signers.js";
import { testBillingSigner } from "./billing-signer.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  OPERATOR,
  OTHER_DRIVE,
  PAYER,
  REVIEWER,
  STRANGER,
  TEAM,
  activeTeam,
  advance,
  code,
  nowIso,
  ok,
  setup,
  submitCommand,
} from "./harness.js";

const BOOTSTRAP = {
  type: "bootstrap",
  name: "Acme",
  admin: { name: "Ada Admin", address: ADMIN },
} as const;

const K = () => testBillingSigner();

/** The BOOTSTRAP a member would forge for the victim's app drive. */
const forgedBootstrap = (overrides: { at?: string; ledger?: string } = {}) =>
  BillingWorkspace.actions.bootstrap({
    appDriveId: DRIVE,
    ledgerDriveId: overrides.ledger ?? "ledger-forged",
    name: "Mallory Org",
    admin: { address: STRANGER, name: "Mallory" },
    actor: STRANGER,
    at: overrides.at ?? "1970-01-01T00:00:00.000Z",
  });

/** The drive is unconfigured for everyone, and the operator may bootstrap. */
async function expectUnconfigured(t: ReturnType<typeof setup>) {
  expect(ok(await t.workspace(ADMIN))).toMatchObject({
    phase: "unconfigured",
    organization: null,
    directory: null,
  });
  expect(ok(await t.workspace(OPERATOR)).me.canBootstrap).toBe(true);
}

/** Bootstraps the real organization and checks the forgery changed nothing. */
async function expectRealWorkspaceWins(t: ReturnType<typeof setup>) {
  ok(await t.command(OPERATOR, BOOTSTRAP));
  expect(ok(await t.workspace(ADMIN)).directory).toEqual({
    name: "Acme",
    active: false,
    revision: 1,
    members: [{ address: ADMIN, name: "Ada Admin", roles: ["admin"] }],
  });
  // Also after a restart, when only the index can answer.
  expect(ok(await setup(t.db).workspace(ADMIN)).directory?.name).toBe("Acme");
}

describe("billing API: fail-closed policy, signer and index checks", () => {
  it("refuses OPEN, ADMIN_ONLY and missing DocumentPermissionService", async () => {
    const t = setup();

    t.host.policy = "OPEN";
    expect(code(await t.workspace(ALICE))).toBe("UNAVAILABLE");
    expect(code(await t.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");

    t.host.policy = "ADMIN_ONLY";
    expect(code(await t.workspace(ALICE))).toBe("UNAVAILABLE");
    expect(code(await t.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");

    t.host.policy = "DOCUMENT_PERMISSIONS";
    t.host.hasPermissionService = false;
    expect(code(await t.workspace(ALICE))).toBe("UNAVAILABLE");
    expect(code(await t.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");
  });

  it("allows OPEN only when the development override is enabled", async () => {
    const t = setup(undefined, { allowOpenPolicy: true });
    t.host.policy = "OPEN";
    t.host.hasPermissionService = false;

    expect(ok(await t.workspace(OPERATOR)).phase).toBe("unconfigured");
    expect(ok(await t.command(OPERATOR, BOOTSTRAP)).workspace.phase).toBe(
      "setup",
    );

    // The override is for OPEN only; ADMIN_ONLY still fails closed.
    t.host.policy = "ADMIN_ONLY";
    expect(code(await t.workspace(ADMIN))).toBe("UNAVAILABLE");
  });

  it("answers UNAVAILABLE when the index has no billing key (SIGNER_MISSING) or is not ready", async () => {
    const t = setup();
    await t.documents.setTrustedDids(null);
    expect(await t.documents.candidates(DRIVE)).toEqual({
      available: false,
      reason: "SIGNER_MISSING",
    });
    expect(code(await t.workspace(ALICE))).toBe("UNAVAILABLE");
    expect(code(await t.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");

    await t.documents.setTrustedDids([(await K()).did]);
    t.documents.indexReady = false;
    expect(code(await t.workspace(ALICE))).toBe("UNAVAILABLE");
    expect(code(await t.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");
  });

  it("refuses to serve persisted index entries after a restart without K", async () => {
    const t = await activeTeam();
    const restarted = setup(t.db, { loadSigner: undefined });
    expect(code(await restarted.workspace(ADMIN))).toBe("UNAVAILABLE");
  });

  it("says a tampered workspace or missing ledger will not pass, and alerts the operator (16 H1/H2)", async () => {
    const t = await activeTeam();
    const unexpected: unknown[] = [];
    const restarted = setup(
      t.db,
      { onUnexpected: (error) => unexpected.push(error) },
      t.documents,
    );
    t.documents.inspectWorkspace = () =>
      Promise.resolve({
        readable: false,
        unsafe: "the ledger drive no longer exists",
      });
    for (const answer of [
      await restarted.workspace(ADMIN),
      await restarted.command(OPERATOR, BOOTSTRAP),
    ]) {
      expect(answer).toMatchObject({
        ok: false,
        error: { code: "UNAVAILABLE" },
      });
      const message = JSON.stringify(answer);
      expect(message).not.toContain("catching up");
      expect(message).toContain("the ledger drive no longer exists");
      expect(message).toContain("will not fix itself");
    }
    expect(String(unexpected[0])).toContain("WORKSPACE_UNSAFE");
  });

  it("refuses to bootstrap without K, or when K fails to load, and creates nothing", async () => {
    const without = setup(undefined, { loadSigner: undefined });
    const missing = await without.command(OPERATOR, BOOTSTRAP);
    expect(code(missing)).toBe("UNAVAILABLE");

    const broken = setup(undefined, {
      loadSigner: () =>
        Promise.reject(new Error("Invalid keyPair format: SECRET-KEY")),
    });
    const failed = await broken.command(OPERATOR, BOOTSTRAP);
    expect(code(failed)).toBe("UNAVAILABLE");
    expect(JSON.stringify(failed)).not.toContain("SECRET");
    expect(broken.documents.documentsOfType()).toEqual([]);
    expect(without.documents.documentsOfType()).toEqual([]);
  });
});

describe("billing API: bootstrap signs with K (design 07 A12)", () => {
  it("dispatches a BOOTSTRAP signed by K, not by the host key", async () => {
    const t = setup();
    ok(await t.command(OPERATOR, BOOTSTRAP));
    const [live] = await t.documents.liveWorkspaces(DRIVE);
    const log = t.documents.operationLog(live.workspaceId);
    expect(log.map((op) => [op.action.type, op.signerDid])).toEqual([
      ["BOOTSTRAP", (await K()).did],
    ]);
    expect(log[0].signerDid).not.toBe(await t.documents.hostDid());
  });

  it("keeps every other workspace operation host-signed", async () => {
    const t = await activeTeam();
    const [live] = await t.documents.liveWorkspaces(DRIVE);
    const save = t.documents
      .operationLog(live.workspaceId)
      .find((op) => op.action.type === "SAVE_DIRECTORY");
    expect(save?.signerDid).toBe(await t.documents.hostDid());
  });

  it("validates bootstrap input before anything is created (L2)", async () => {
    const t = setup();
    const refused = await t.command(OPERATOR, {
      type: "bootstrap",
      name: "Acme",
      admin: {
        name: "Nobody",
        address: "0x0000000000000000000000000000000000000000",
      },
    });
    expect(refused).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "admin.address" },
    });
    expect(t.documents.documentsOfType()).toEqual([]);
  });
});

describe("billing API: forged workspaces are ignored (design 07 A12 attack paths)", () => {
  it("1. a member's own workspace with a host-signed BOOTSTRAP (generic mutateDocument), at 1970", async () => {
    const t = setup();
    const forged = t.documents.genericCreate({ owner: STRANGER });
    const [outcome] = await t.documents.genericMutate(forged, [
      forgedBootstrap(),
    ]);
    expect(outcome.kind).toBe("applied");
    // Stored host-signed: the host signs every generic write.
    expect(t.documents.operationLog(forged)[0].signerDid).toBe(
      await t.documents.hostDid(),
    );
    await expectUnconfigured(t);
    await expectRealWorkspaceWins(t);
  });

  it("2. the same forgery made ownerless and protected is still ignored: K is the anchor", async () => {
    const t = setup();
    const ledger = t.documents.genericCreate({
      owner: STRANGER,
      documentType: "powerhouse/document-drive",
    });
    const forged = t.documents.genericCreate({
      owner: STRANGER,
      parentId: ledger,
    });
    await t.documents.genericMutate(forged, [forgedBootstrap({ ledger })]);
    for (const id of [ledger, forged]) {
      t.documents.setHostRow(id, { owner: null, protected: true });
    }
    await expectUnconfigured(t);
    await expectRealWorkspaceWins(t);
  });

  it("3. a BOOTSTRAP pre-signed with the member's own key", async () => {
    const t = setup();
    const member = await makeSigner("connect");
    const forged = t.documents.genericCreate({ owner: STRANGER });
    const [outcome] = await t.documents.genericMutate(forged, [
      await signFor(forgedBootstrap(), forged, member),
    ]);
    expect(outcome.kind).toBe("applied");
    await expectUnconfigured(t);
    await expectRealWorkspaceWins(t);
  });

  it("4. a real K-signed BOOTSTRAP copied onto a member's document is refused on admission", async () => {
    const t = setup();
    ok(await t.command(OPERATOR, BOOTSTRAP, OTHER_DRIVE));
    const [other] = await t.documents.liveWorkspaces(OTHER_DRIVE);
    const real = t.documents.operationLog(other.workspaceId)[0].action;

    const forged = t.documents.genericCreate({ owner: STRANGER });
    // Sync push and generic mutate both verify the v2 signature, which binds
    // the document id.
    expect(await t.documents.pushSync(forged, real)).toMatchObject({
      kind: "denied",
    });
    expect((await t.documents.genericMutate(forged, [real]))[0].kind).toBe(
      "denied",
    );
    expect(await t.documents.candidates(OTHER_DRIVE)).toMatchObject({
      candidates: [{ workspaceDocumentId: other.workspaceId }],
    });
  });

  it("5. a K candidate whose document names another app drive (misrouted)", async () => {
    const t = setup();
    const k = (await K()).signer;
    const spare = await t.documents.createLedger(DRIVE, "Acme", {});
    const bootstrapFor = (appDriveId: string, admin: string) =>
      signFor(
        BillingWorkspace.actions.bootstrap({
          appDriveId,
          ledgerDriveId: spare.ledgerDriveId,
          name: "Acme",
          admin: { address: admin, name: "Ada Admin" },
          actor: OPERATOR,
          at: "1970-01-01T00:00:00.000Z",
        }),
        spare.workspaceId,
        k,
      );
    // The first K-signed BOOTSTRAP names DRIVE but the reducer refuses it; a
    // replay carries no error, so the index keeps its row for DRIVE. A later
    // one configures the document for OTHER_DRIVE.
    const outcomes = await t.documents.dispatchWorkspace(
      spare.workspaceId,
      [
        await bootstrapFor(DRIVE, "0x0000000000000000000000000000000000000000"),
        await bootstrapFor(OTHER_DRIVE, ADMIN),
      ],
      {},
    );
    expect(outcomes.map((o) => o.kind)).toEqual(["reducer-error", "applied"]);
    expect(await t.documents.candidates(DRIVE)).toMatchObject({
      candidates: [{ workspaceDocumentId: spare.workspaceId }],
    });
    expect(
      t.documents.workspaceState(spare.workspaceId)?.organization?.appDriveId,
    ).toBe(OTHER_DRIVE);
    await expectUnconfigured(t);
    await expectRealWorkspaceWins(t);
  });

  it("6. a K candidate whose document names another ledger than its row", async () => {
    const t = setup();
    const k = (await K()).signer;
    const spare = await t.documents.createLedger(DRIVE, "Acme", {});
    const bootstrapWith = (ledgerDriveId: string, admin: string) =>
      signFor(
        BillingWorkspace.actions.bootstrap({
          appDriveId: DRIVE,
          ledgerDriveId,
          name: "Acme",
          admin: { address: admin, name: "Ada Admin" },
          actor: OPERATOR,
          at: "1970-01-01T00:00:00.000Z",
        }),
        spare.workspaceId,
        k,
      );
    // The row keeps the refused first BOOTSTRAP's ledger (the real parent);
    // the document says another ledger.
    const outcomes = await t.documents.dispatchWorkspace(
      spare.workspaceId,
      [
        await bootstrapWith(
          spare.ledgerDriveId,
          "0x0000000000000000000000000000000000000000",
        ),
        await bootstrapWith("ledger-elsewhere", ADMIN),
      ],
      {},
    );
    expect(outcomes.map((o) => o.kind)).toEqual(["reducer-error", "applied"]);
    expect(await t.documents.candidates(DRIVE)).toMatchObject({
      candidates: [
        {
          workspaceDocumentId: spare.workspaceId,
          ledgerDriveId: spare.ledgerDriveId,
        },
      ],
    });
    await expectUnconfigured(t);
    await expectRealWorkspaceWins(t);
  });

  it("7. a K-signed BOOTSTRAP the reducer refused, replayed without its error", async () => {
    const t = setup();
    const refused = await t.documents.createLedger(DRIVE, "Acme", {});
    const action = await signFor(
      BillingWorkspace.actions.bootstrap({
        appDriveId: DRIVE,
        ledgerDriveId: refused.ledgerDriveId,
        name: "Acme",
        admin: {
          address: "0x0000000000000000000000000000000000000000",
          name: "Nobody",
        },
        actor: OPERATOR,
        at: "1970-01-01T00:00:00.000Z",
      }),
      refused.workspaceId,
      (await K()).signer,
    );
    const [outcome] = await t.documents.dispatchWorkspace(
      refused.workspaceId,
      [action],
      {},
    );
    expect(outcome.kind).toBe("reducer-error");
    // Indexed (the replay can't tell), but the document has no organization.
    expect(await t.documents.candidates(DRIVE)).toMatchObject({
      candidates: [{ workspaceDocumentId: refused.workspaceId }],
    });
    await expectUnconfigured(t);
    // Replaying it again changes nothing.
    await t.documents.dispatchWorkspace(refused.workspaceId, [action], {});
    await expectUnconfigured(t);
    await expectRealWorkspaceWins(t);
  });

  it("8. a K candidate retired in its document but not yet in the index: the next one wins, and none left is UNAVAILABLE", async () => {
    const t = setup();
    const k = (await K()).signer;
    // Two K workspaces for DRIVE, bootstrapped in order.
    const refs: Array<{ workspaceId: string; ledgerDriveId: string }> = [];
    for (const at of ["2026-12-01T09:00:00.000Z", "2026-12-01T09:30:00.000Z"]) {
      const ref = await t.documents.createLedger(DRIVE, "Acme", {});
      await t.documents.dispatchWorkspace(
        ref.workspaceId,
        [
          await signFor(
            BillingWorkspace.actions.bootstrap({
              appDriveId: DRIVE,
              ledgerDriveId: ref.ledgerDriveId,
              name: "Acme",
              admin: { address: ADMIN, name: "Ada Admin" },
              actor: OPERATOR,
              at,
            }),
            ref.workspaceId,
            k,
          ),
        ],
        {},
      );
      refs.push(ref);
    }
    expect(await t.documents.liveWorkspaces(DRIVE)).toEqual([refs[0]]);

    const retire = async (ref: (typeof refs)[number]) =>
      t.documents.dispatchWorkspace(
        ref.workspaceId,
        [
          await signFor(
            BillingWorkspace.actions.retireWorkspace({
              reason: "duplicate",
              actor: OPERATOR,
              at: nowIso(),
            }),
            ref.workspaceId,
            k,
          ),
        ],
        {},
      );
    t.documents.indexLag = true;
    await retire(refs[0]);
    expect(await t.documents.liveWorkspaces(DRIVE)).toEqual([refs[1]]);

    await retire(refs[1]);
    const fresh = setup(t.db);
    expect(code(await fresh.workspace(ADMIN))).toBe("UNAVAILABLE");
    expect(code(await fresh.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");

    // Once the index catches up, the drive is unconfigured again.
    await t.documents.flushIndex();
    await expectUnconfigured(fresh);
  });

  it("9. a K candidate that has an owner, is unprotected, or whose ledger has a parent", async () => {
    const tampers: Array<{
      name: string;
      run: (
        t: ReturnType<typeof setup>,
        ref: { workspaceId: string; ledgerDriveId: string },
      ) => void;
    }> = [
      {
        name: "owned workspace",
        run: (t, ref) =>
          t.documents.setHostRow(ref.workspaceId, { owner: STRANGER }),
      },
      {
        name: "unprotected workspace",
        run: (t, ref) =>
          t.documents.setHostRow(ref.workspaceId, { protected: false }),
      },
      {
        name: "owned ledger",
        run: (t, ref) =>
          t.documents.setHostRow(ref.ledgerDriveId, { owner: STRANGER }),
      },
      {
        name: "ledger under a member's drive (grant inheritance, H1)",
        run: (t, ref) => {
          const memberDrive = t.documents.genericCreate({
            owner: STRANGER,
            documentType: "powerhouse/document-drive",
          });
          t.documents.setHostRow(ref.ledgerDriveId, {
            extraParents: [memberDrive],
          });
        },
      },
      {
        name: "workspace with a second parent",
        run: (t, ref) => {
          const memberDrive = t.documents.genericCreate({
            owner: STRANGER,
            documentType: "powerhouse/document-drive",
          });
          t.documents.setHostRow(ref.workspaceId, {
            extraParents: [memberDrive],
          });
        },
      },
    ];
    for (const tamper of tampers) {
      const t = setup();
      ok(await t.command(OPERATOR, BOOTSTRAP));
      const [live] = await t.documents.liveWorkspaces(DRIVE);
      tamper.run(t, live);
      expect(await t.documents.liveWorkspaces(DRIVE), tamper.name).toEqual([]);
      // Neither the index nor the write-through entry serves it any more.
      expect(ok(await t.workspace(ADMIN)).phase, tamper.name).toBe(
        "unconfigured",
      );
      expect(ok(await setup(t.db).workspace(ADMIN)).phase, tamper.name).toBe(
        "unconfigured",
      );
    }
  });

  it("10. a K candidate that is not a billing/workspace document", async () => {
    const t = setup();
    const drive = t.documents.genericCreate({
      owner: STRANGER,
      documentType: "powerhouse/document-drive",
    });
    await t.documents.injectCandidate({
      workspaceId: drive,
      appDriveId: DRIVE,
      ledgerDriveId: "ledger-x",
      bootstrappedAt: "1970-01-01T00:00:00.000Z",
    });
    await expectUnconfigured(t);
    await expectRealWorkspaceWins(t);
  });

  it("11. RETIRE_WORKSPACE not signed by K doesn't retire the real workspace in the index", async () => {
    const t = setup();
    ok(await t.command(OPERATOR, BOOTSTRAP));
    const [live] = await t.documents.liveWorkspaces(DRIVE);
    // Only ADMINS could write it; even then the index ignores a host-signed RETIRE.
    await t.documents.genericMutate(live.workspaceId, [
      BillingWorkspace.actions.retireWorkspace({
        reason: "hostile",
        actor: STRANGER,
        at: nowIso(),
      }),
    ]);
    expect(await t.documents.candidates(DRIVE)).toMatchObject({
      candidates: [{ workspaceDocumentId: live.workspaceId, retired: false }],
    });
    // The document says retired, the index doesn't: fail closed, no second bootstrap.
    expect(code(await setup(t.db).command(OPERATOR, BOOTSTRAP))).toBe(
      "UNAVAILABLE",
    );
  });
});

describe("billing API: ledger and workspace host protection", () => {
  it("protects the ledger drive and workspace explicitly with no owner and no grants", async () => {
    const t = await activeTeam();

    const live = await t.documents.liveWorkspaces(DRIVE);
    expect(live).toHaveLength(1);
    const { ledgerDriveId, workspaceId } = live[0];

    expect(t.documents.hostView(ledgerDriveId)).toEqual({
      id: ledgerDriveId,
      documentType: "powerhouse/document-drive",
      parentId: null,
      protected: true,
      owner: null,
      grants: [],
    });
    expect(t.documents.hostView(workspaceId)).toEqual({
      id: workspaceId,
      documentType: "billing/workspace",
      parentId: ledgerDriveId,
      protected: true,
      owner: null,
      grants: [],
    });

    // Neither the app drive's members nor the billing administrator hold host READ.
    for (const who of [ADMIN, ALICE, BOB, REVIEWER, PAYER, STRANGER]) {
      expect(t.documents.canHostRead(ledgerDriveId, who)).toBe(false);
      expect(t.documents.canHostRead(workspaceId, who)).toBe(false);
    }
  });
});

describe("billing API: bootstrap races and processor lag", () => {
  it("serializes concurrent in-process bootstrap calls and creates one workspace", async () => {
    const t = setup();
    const [first, second] = await Promise.all([
      t.command(OPERATOR, BOOTSTRAP),
      t.command(OPERATOR, {
        type: "bootstrap",
        name: "Acme Two",
        admin: { name: "Bob", address: BOB },
      }),
    ]);

    expect([code(first), code(second)].sort()).toEqual([
      "ALREADY_CONFIGURED",
      "OK",
    ]);
    expect(await t.documents.liveWorkspaces(DRIVE)).toHaveLength(1);
    expect(t.documents.documentsOfType("billing/workspace")).toHaveLength(1);
    expect(ok(await t.workspace(ADMIN)).directory?.name).toBe("Acme");
  });

  it("bounds the wait for another bootstrap on the same drive (L4)", async () => {
    const t = setup(undefined, { bootstrapLockTimeoutMs: 20 });
    let releaseFirst!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    t.documents.onCreateLedger = () => held;
    const first = t.command(OPERATOR, BOOTSTRAP);
    expect(code(await t.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");
    // The timed-out waiter must not let a third request overtake the holder.
    t.documents.onCreateLedger = undefined;
    expect(code(await t.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");
    releaseFirst();
    expect(code(await first)).toBe("OK");
  });

  it("retires the losing workspace with K on a cross-replica race the index already sees", async () => {
    const t1 = setup();
    // A second service instance sharing the same document store simulates a
    // second process that does not share t1's in-process lock.
    const t2 = setup(t1.db, {}, t1.documents);

    let arrived = 0;
    let releaseSecond!: () => void;
    const secondBarrier = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    t1.documents.onCreateLedger = async () => {
      arrived += 1;
      if (arrived === 2) {
        await secondBarrier;
        advance(1000);
      }
    };

    const p1 = t1.command(OPERATOR, BOOTSTRAP);
    const p2 = t2.command(OPERATOR, {
      type: "bootstrap",
      name: "Duplicate",
      admin: { name: "Bob", address: BOB },
    });

    const first = await p1;
    releaseSecond();
    const second = await p2;

    expect(code(first)).toBe("OK");
    expect(code(second)).toBe("ALREADY_CONFIGURED");

    const live = await t1.documents.liveWorkspaces(DRIVE);
    expect(live).toHaveLength(1);
    const all = t1.documents.documentsOfType("billing/workspace");
    expect(all).toHaveLength(2);
    const loser = all.find((d) => d.id !== live[0].workspaceId)!;
    expect(t1.documents.workspaceState(loser.id)?.organization?.retired).toBe(
      true,
    );
    const retire = t1.documents
      .operationLog(loser.id)
      .find((op) => op.action.type === "RETIRE_WORKSPACE");
    expect(retire?.signerDid).toBe((await K()).did);
    expect(retire?.outcome.kind).toBe("applied");

    expect(ok(await t1.workspace(ADMIN)).directory?.name).toBe("Acme");
    expect(ok(await t2.workspace(ADMIN)).directory?.name).toBe("Acme");
  });

  it("retires the loser with K once a lagging index answers another replica's earlier workspace (M3, SM2)", async () => {
    const t1 = setup();
    const t2 = setup(t1.db, {}, t1.documents);
    t1.documents.indexLag = true;

    ok(await t1.command(OPERATOR, BOOTSTRAP));
    advance(1000);
    ok(
      await t2.command(OPERATOR, {
        type: "bootstrap",
        name: "Duplicate",
        admin: { name: "Bob", address: BOB },
      }),
    );
    expect(t1.documents.documentsOfType("billing/workspace")).toHaveLength(2);

    await t1.documents.flushIndex();
    // A query sees t1's earlier workspace and ignores t2's: it never writes.
    expect(ok(await t2.workspace(ADMIN)).directory?.name).toBe("Acme");
    expect(t1.documents.refusedQueryWrites).toBe(0);
    expect(await t1.documents.candidates(DRIVE)).toMatchObject({
      candidates: [{ retired: false }, { retired: false }],
    });
    // t2's next mutation retires its own with K.
    expect(code(await t2.command(OPERATOR, BOOTSTRAP))).toBe(
      "ALREADY_CONFIGURED",
    );
    await t1.documents.flushIndex();

    const live = await t1.documents.liveWorkspaces(DRIVE);
    expect(live).toHaveLength(1);
    const loser = t1.documents
      .documentsOfType("billing/workspace")
      .find((d) => d.id !== live[0].workspaceId)!;
    expect(t1.documents.workspaceState(loser.id)?.organization?.retired).toBe(
      true,
    );
    const retire = t1.documents
      .operationLog(loser.id)
      .find((op) => op.action.type === "RETIRE_WORKSPACE");
    expect(retire?.signerDid).toBe((await K()).did);
    expect(await t1.documents.candidates(DRIVE)).toMatchObject({
      candidates: [{ retired: false }, { retired: true }],
    });
    expect(ok(await t1.workspace(ADMIN)).directory?.name).toBe("Acme");
  });

  it("covers processor lag after bootstrap with its write-through entry", async () => {
    const t = setup();
    t.documents.indexLag = true;

    ok(await t.command(OPERATOR, BOOTSTRAP));
    expect(await t.documents.liveWorkspaces(DRIVE)).toEqual([]);
    expect(ok(await t.workspace(ADMIN)).phase).toBe("setup");

    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: { name: "Acme", members: TEAM, active: true, revision: 1 },
      }),
    );
    expect(ok(await t.workspace(ALICE)).phase).toBe("active");

    // Once the index catches up, a restarted service finds the workspace.
    await t.documents.flushIndex();
    const restarted = setup(t.db);
    expect(ok(await restarted.workspace(ALICE)).phase).toBe("active");
    expect(ok(await restarted.workspace(ADMIN)).directory?.revision).toBe(2);
  });

  it("checks protection during bootstrap index lag", async () => {
    const t = setup();
    t.documents.indexLag = true;
    ok(await t.command(OPERATOR, BOOTSTRAP));
    const [created] = t.documents.documentsOfType("billing/workspace");
    t.documents.setHostRow(created.id, { protected: false });
    expect(code(await t.workspace(ADMIN))).toBe("UNAVAILABLE");
  });

  it("keeps the write-through entry when the post-check lookup fails (M2)", async () => {
    const t = setup();
    t.documents.indexLag = true;
    const errors: unknown[] = [];
    const s = setup(t.db, { onUnexpected: (e) => errors.push(e) }, t.documents);
    let calls = 0;
    const find = t.documents.findWorkspace.bind(t.documents);
    t.documents.findWorkspace = (id) =>
      ++calls === 2 ? Promise.reject(new Error("index down")) : find(id);

    ok(await s.command(OPERATOR, BOOTSTRAP));
    expect(errors).toHaveLength(1);
    // A retry finds the cached workspace instead of creating a second one.
    expect(code(await s.command(OPERATOR, BOOTSTRAP))).toBe(
      "ALREADY_CONFIGURED",
    );
    expect(t.documents.documentsOfType("billing/workspace")).toHaveLength(1);
  });

  it("serves nothing from a workspace whose document names another drive (M4)", async () => {
    const t = setup();
    const errors: unknown[] = [];
    const s = setup(t.db, { onUnexpected: (e) => errors.push(e) }, t.documents);
    t.documents.indexLag = true;
    ok(await s.command(OPERATOR, BOOTSTRAP));
    const [created] = t.documents.documentsOfType("billing/workspace");
    t.documents.tamperState(created.id, (state) => {
      state.organization!.appDriveId = OTHER_DRIVE;
    });
    expect(ok(await s.workspace(ADMIN)).phase).toBe("unconfigured");
    expect(errors).toHaveLength(1);
  });
});

describe("billing API: directory serialization and protocol fields", () => {
  it("maps concurrent saveDirectory races from the reducer to STALE_REVISION", async () => {
    const t = setup();
    ok(await t.command(OPERATOR, BOOTSTRAP));

    const [a, b] = await Promise.all([
      t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme A",
          members: [
            { address: ADMIN, name: "Ada Admin", roles: ["admin"] },
            { address: ALICE, name: "Alice", roles: ["contributor"] },
          ],
          active: false,
          revision: 1,
        },
      }),
      t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme B",
          members: [
            { address: ADMIN, name: "Ada Admin", roles: ["admin"] },
            { address: BOB, name: "Bob", roles: ["contributor"] },
          ],
          active: false,
          revision: 1,
        },
      }),
    ]);

    expect([code(a), code(b)].sort()).toEqual(["OK", "STALE_REVISION"]);
    expect(ok(await t.workspace(ADMIN)).directory?.revision).toBe(2);
  });

  it("maps reducer errors with fields and fails closed on denied outcomes without leaking internals", async () => {
    const t = setup();
    ok(await t.command(OPERATOR, BOOTSTRAP));

    const originalDispatch = t.documents.dispatchWorkspace.bind(t.documents);
    t.documents.dispatchWorkspace = () =>
      Promise.resolve([
        {
          kind: "reducer-error",
          message: "INVALID_INPUT [directory.name]: Name the organization.",
          code: "INVALID_INPUT",
        },
      ]);
    const fieldErr = await t.command(ADMIN, {
      type: "saveDirectory",
      directory: {
        name: "Acme",
        members: [{ address: ADMIN, name: "Ada Admin", roles: ["admin"] }],
        active: false,
        revision: 1,
      },
    });
    expect(fieldErr).toEqual({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        field: "directory.name",
        message: "Name the organization.",
      },
    });

    t.documents.dispatchWorkspace = () =>
      Promise.resolve([{ kind: "denied", reason: "internal-host-secret" }]);
    const denied = await t.command(ADMIN, {
      type: "saveDirectory",
      directory: {
        name: "Acme",
        members: [{ address: ADMIN, name: "Ada Admin", roles: ["admin"] }],
        active: false,
        revision: 1,
      },
    });
    expect(code(denied)).toBe("UNAVAILABLE");
    expect(JSON.stringify(denied)).not.toContain("internal-host-secret");

    t.documents.dispatchWorkspace = originalDispatch;
  });

  it("returns the published invoice's documentId on SubmissionDetail (07d)", async () => {
    const t = await activeTeam();
    const out = ok(await t.command(ALICE, submitCommand()));
    const documentId = out.submission?.documentId;
    expect(documentId).toEqual(expect.any(String));
    expect(t.documents.hostView(documentId!)?.documentType).toBe(
      "powerhouse/invoice",
    );
    const fetched = ok(
      await t.command(ALICE, {
        type: "getSubmission",
        submissionId: out.submission!.id,
      }),
    );
    expect(fetched.submission?.documentId).toBe(documentId);
  });
});

describe("billing API: security review fixes (07c SM1, SM2, SL1, SL2, SL6)", () => {
  it("SM1, ADR 0019: a leaked old key's BOOTSTRAP dated 1970, signed after the rotation, is no candidate at all", async () => {
    const t = setup();
    const oldK = await makeSigner("billing-api");
    // ADR 0019: the old key's recorded cutoff; it anchored nothing here.
    await t.documents.setTrustedDids([(await K()).did, oldK.app.key], {
      cutoffs: { [oldK.app.key]: 0 },
    });
    ok(await t.command(OPERATOR, BOOTSTRAP));
    // The attacker gets a document that passes every check (ownerless,
    // protected, only parent its ledger) and signs with the old key.
    const forged = await t.documents.createLedger(DRIVE, "Mallory", {});
    const action = await signFor(
      forgedBootstrap({ ledger: forged.ledgerDriveId }),
      forged.workspaceId,
      oldK,
    );
    const [outcome] = await t.documents.dispatchWorkspace(
      forged.workspaceId,
      [action],
      {},
    );
    expect(outcome.kind).toBe("applied");
    const lookup = await t.documents.candidates(DRIVE);
    expect(lookup).toMatchObject({ available: true });
    expect(
      lookup.available && lookup.candidates.map((c) => c.workspaceDocumentId),
    ).not.toContain(forged.workspaceId);
    expect(ok(await setup(t.db).workspace(ADMIN)).directory?.name).toBe("Acme");
    const inspect = t.documents.inspectWorkspace.bind(t.documents);
    t.documents.inspectWorkspace = (ref) =>
      ref.workspaceId === forged.workspaceId
        ? inspect(ref)
        : Promise.reject(new Error("Cannot inspect the first workspace"));
    expect(code(await t.workspace(ADMIN))).toBe("UNAVAILABLE");
    expect(code(await t.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");
  });

  it("SM2: a query never writes, even when it sees a duplicate this process created", async () => {
    const t1 = setup();
    const t2 = setup(t1.db, {}, t1.documents);
    t1.documents.indexLag = true;
    ok(await t1.command(OPERATOR, BOOTSTRAP));
    advance(1000);
    ok(await t2.command(OPERATOR, BOOTSTRAP));
    await t1.documents.flushIndex();
    for (let i = 0; i < 3; i += 1) {
      expect(ok(await t2.workspace(ADMIN)).directory?.name).toBe("Acme");
    }
    expect(t1.documents.refusedQueryWrites).toBe(0);
    expect(await t1.documents.liveWorkspaces(DRIVE)).toHaveLength(1);
  });

  it("SM2: the fake refuses writes for a query request, as Switchboard does", async () => {
    const t = setup();
    const request = {};
    t.documents.markQuery(request);
    await expect(
      t.documents.createLedger(DRIVE, "Acme", request),
    ).rejects.toThrow(/WriteClientUnavailable/);
    expect(t.documents.refusedQueryWrites).toBe(1);
  });

  it("SL1: a candidate with any grant on its workspace or ledger is refused", async () => {
    for (const target of ["workspace", "ledger"] as const) {
      const t = setup();
      ok(await t.command(OPERATOR, BOOTSTRAP));
      const [live] = await t.documents.liveWorkspaces(DRIVE);
      t.documents.setHostRow(
        target === "workspace" ? live.workspaceId : live.ledgerDriveId,
        {
          grants: [{ address: STRANGER, permission: "READ", grantedBy: ADMIN }],
        },
      );
      expect(await t.documents.liveWorkspaces(DRIVE), target).toEqual([]);
      expect(ok(await setup(t.db).workspace(ADMIN)).phase, target).toBe(
        "unconfigured",
      );
    }
  });

  it("SL2: refuses to sign with K when the host key is unknown or equal to K", async () => {
    const unknown = setup(undefined, {
      hostKey: () => Promise.resolve({ ready: true, did: null }),
    });
    expect(code(await unknown.command(OPERATOR, BOOTSTRAP))).toBe(
      "UNAVAILABLE",
    );
    expect(unknown.documents.documentsOfType()).toEqual([]);

    const kDid = (await K()).did;
    const same = setup(undefined, {
      hostKey: () => Promise.resolve({ ready: true, did: kDid }),
    });
    expect(code(await same.command(OPERATOR, BOOTSTRAP))).toBe("UNAVAILABLE");
    expect(same.documents.documentsOfType()).toEqual([]);

    const other = setup(undefined, {
      hostKey: () => Promise.resolve({ ready: true, did: "did:key:zHost" }),
    });
    expect(code(await other.command(OPERATOR, BOOTSTRAP))).toBe("OK");
  });

  it("23 C12: an index not set up yet, or rebuilding, is not ready; never a missing signing key", async () => {
    const t = setup(undefined, {
      hostKey: () => Promise.resolve({ ready: false }),
    });
    const out = await t.command(OPERATOR, BOOTSTRAP);
    expect(code(out)).toBe("UNAVAILABLE");
    expect(!out.ok && out.error.message).toMatch(/not ready/);
    expect(!out.ok && out.error.message).not.toMatch(/signing key/);
    expect(t.documents.documentsOfType()).toEqual([]);
    const view = await t.workspace(ADMIN);
    expect(code(view)).toBe("UNAVAILABLE");
    expect(!view.ok && view.error.message).toMatch(/not ready/);
  });

  it("23 C12: the write-through entry still serves while the index rebuilds", async () => {
    let ready = true;
    const t = setup(undefined, {
      indexLagWindowMs: 60_000,
      hostKey: () =>
        Promise.resolve(
          ready ? { ready: true, did: "did:key:zHost" } : { ready: false },
        ),
    });
    t.documents.indexLag = true;
    ok(await t.command(OPERATOR, BOOTSTRAP));
    ready = false;
    expect(ok(await t.workspace(ADMIN)).phase).toBe("setup");
  });

  it("SL6: the write-through entry serves only during the lag window", async () => {
    const t = setup(undefined, { indexLagWindowMs: 60_000 });
    t.documents.indexLag = true;
    ok(await t.command(OPERATOR, BOOTSTRAP));
    expect(ok(await t.workspace(ADMIN)).phase).toBe("setup");
    advance(61_000);
    // The index still doesn't list it: the index decides now.
    expect(ok(await t.workspace(ADMIN)).phase).toBe("unconfigured");
    await t.documents.flushIndex();
    expect(ok(await t.workspace(ADMIN)).phase).toBe("setup");
  });

  it("SL6: an entry the index listed is not served when the index is not ready", async () => {
    const t = setup();
    ok(await t.command(OPERATOR, BOOTSTRAP));
    expect(ok(await t.workspace(ADMIN)).phase).toBe("setup");
    t.documents.indexReady = false;
    expect(code(await t.workspace(ADMIN))).toBe("UNAVAILABLE");
  });
});
