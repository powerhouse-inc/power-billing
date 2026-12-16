import {
  createTestRelationalDb,
  testOperation,
} from "@powerhousedao/shared/processors/testing";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BillingWorkspaceV1 as model } from "../../document-models/billing-workspace/index.js";
import { testBillingSigner } from "../../subgraphs/billing-api/tests/billing-signer.js";
import {
  ADMIN,
  DRIVE,
  OPERATOR,
  code,
  ok,
  setup,
} from "../../subgraphs/billing-api/tests/harness.js";
import { BillingIndex, type KeyRotation } from "./processor.js";
import type { DB } from "./schema.js";
import { makeSigner, signFor } from "./test-signers.js";

type Signer = Awaited<ReturnType<typeof makeSigner>>;

let oldK: Signer;
let currentK: Signer;
let attacker: Signer;

beforeAll(async () => {
  [oldK, currentK, attacker] = await Promise.all([
    makeSigner("billing-api"),
    makeSigner("billing-api"),
    makeSigner("member"),
  ]);
});

let db: ReturnType<typeof createTestRelationalDb>;

beforeEach(() => {
  db = createTestRelationalDb();
});

afterEach(async () => {
  await db.destroy();
});

const ACTOR = "0xadba000000000000000000000000000000000001";
const AT = "2026-01-01T00:00:00.000Z";

async function bootIndex(
  signers: Signer[],
  rotation: KeyRotation = {},
  hostDid = "did:key:z6MkHostKey0000000000000000000000000000000000",
) {
  const store = await db.createNamespace<DB>("BillingIndex");
  const index = new BillingIndex(
    "BillingIndex",
    {},
    store,
    DRIVE,
    signers.map((s) => s.app.key),
    hostDid,
    rotation,
  );
  await index.initAndUpgrade();
  return { index, store };
}

async function makeBootstrapOp(opts: {
  docId: string;
  ordinal: number;
  signer: Signer | null;
  appDriveId?: string;
  ledgerDriveId?: string;
  name?: string;
  scope?: "global" | "document";
}) {
  const action = model.actions.bootstrap({
    appDriveId: opts.appDriveId ?? DRIVE,
    ledgerDriveId: opts.ledgerDriveId ?? `ledger-${opts.docId}`,
    name: opts.name ?? "Acme",
    admin: { address: ADMIN, name: "Ada" },
    actor: ACTOR,
    at: AT,
  });
  const scopedAction =
    opts.scope && opts.scope !== "global"
      ? { ...action, scope: opts.scope }
      : action;
  const entry = testOperation({
    documentId: opts.docId,
    documentType: "billing/workspace",
    type: scopedAction.type,
    scope: opts.scope ?? "global",
    input: scopedAction.input,
  });
  entry.operation.action = opts.signer
    ? await signFor(scopedAction, opts.docId, opts.signer)
    : scopedAction;
  entry.context.ordinal = opts.ordinal;
  return entry;
}

describe("workspace selection: upgrade and scope", () => {
  it("an upgraded index answers INDEX_NOT_READY for a re-anchored organization whose previous key was dropped, until the replay", async () => {
    const oldSigner = await testBillingSigner();
    // Simulate a pre-31e deployment: W1 bootstrapped by oldSigner at ordinal 2,
    // re-anchored by currentK at ordinal 5, and oldSigner then dropped.
    const t = setup(db);
    const legacy = await t.documents.createLedger(DRIVE, "Original Org", {});
    const bootAction = await signFor(
      model.actions.bootstrap({
        appDriveId: DRIVE,
        ledgerDriveId: legacy.ledgerDriveId,
        name: "Original Org",
        admin: { address: ADMIN, name: "Ada" },
        actor: OPERATOR,
        at: AT,
      }),
      legacy.workspaceId,
      oldSigner.signer,
    );
    await t.documents.dispatchWorkspace(legacy.workspaceId, [bootAction], {});

    // Rotate to currentK, re-anchor W1, and drop oldSigner.
    await t.documents.setTrustedDids([currentK.app.key, oldSigner.did], {
      cutoffs: { [oldSigner.did]: t.documents.headOrdinal() },
    });
    const reanchorAction = await signFor(
      model.actions.reanchorWorkspace({
        appDriveId: DRIVE,
        ledgerDriveId: legacy.ledgerDriveId,
        actor: OPERATOR,
        at: AT,
      }),
      legacy.workspaceId,
      currentK,
    );
    await t.documents.dispatchWorkspace(
      legacy.workspaceId,
      [reanchorAction],
      {},
    );
    await t.documents.setTrustedDids([currentK.app.key]);

    // Now simulate the pre-31e schema state right before upgrading to 31e:
    // no billing_workspace_bindings rows, and billing_candidates had no `configures`
    // column (so ALTER TABLE ADD COLUMN leaves `configures = NULL`).
    const store = await db.createNamespace<DB>("BillingIndex");
    await store.deleteFrom("billing_workspace_bindings").execute();
    await store
      .updateTable("billing_candidates")
      .set({ configures: null })
      .execute();

    const lookup = await BillingIndex.findWorkspaceCandidates(db, DRIVE, [
      currentK.app.key,
    ]);
    expect(lookup).toEqual({ available: false, reason: "INDEX_NOT_READY" });
  });

  it("a BOOTSTRAP stored on the document scope configures and anchors nothing", async () => {
    const { index } = await bootIndex([currentK, oldK], {
      cutoffs: { [oldK.app.key]: 5 },
    });
    // Ordinal 2: OLD_K signs a BOOTSTRAP on scope "document" (in reactor,
    // DocumentSnapshot only indexes header + document scope, never global).
    const docScoped = await makeBootstrapOp({
      docId: "W1",
      ordinal: 2,
      signer: oldK,
      scope: "document",
    });
    // Ordinal 16 (after cutoff): unsigned global BOOTSTRAP actually configures W1.
    const unsignedGlobal = await makeBootstrapOp({
      docId: "W1",
      ordinal: 16,
      signer: null,
      scope: "global",
    });

    await index.onOperations([docScoped, unsignedGlobal]);

    const lookup = await BillingIndex.findWorkspaceCandidates(db, DRIVE, [
      currentK.app.key,
      oldK.app.key,
    ]);
    const atTwo = lookup.available
      ? lookup.candidates.filter((c) => c.ordinal === 2)
      : [];
    expect(atTwo).toEqual([]);
    expect(await BillingIndex.anchoredBy(db, "W1", oldK.app.key)).toBe(false);
  });
});

describe("workspace selection: required behaviours", () => {
  it("fresh deployment first setup just works without any manual bindings", async () => {
    const t = setup(db);
    expect(ok(await t.workspace(OPERATOR)).phase).toBe("unconfigured");
    const res = ok(
      await t.command(OPERATOR, {
        type: "bootstrap",
        name: "Fresh Org",
        admin: { address: ADMIN, name: "Ada" },
      }),
    );
    expect(res.workspace.phase).toBe("setup");
    expect(ok(await t.workspace(ADMIN)).directory?.name).toBe("Fresh Org");
  });

  it("attacker without billing key cannot create, move, or remove a binding or make a bound org unavailable", async () => {
    const t = setup(db);
    ok(
      await t.command(OPERATOR, {
        type: "bootstrap",
        name: "Real Org",
        admin: { address: ADMIN, name: "Ada" },
      }),
    );
    const [real] = await t.documents.liveWorkspaces(DRIVE);

    // 1. Attacker creates their own workspace claiming DRIVE (unsigned & self-signed).
    const evil1 = t.documents.genericCreate({ owner: ACTOR });
    await t.documents.genericMutate(evil1, [
      model.actions.bootstrap({
        appDriveId: DRIVE,
        ledgerDriveId: "evil-ledger-1",
        name: "Evil 1",
        admin: { address: ACTOR, name: "Eve" },
        actor: ACTOR,
        at: AT,
      }),
    ]);
    const evil2 = t.documents.genericCreate({ owner: ACTOR });
    await t.documents.genericMutate(evil2, [
      await signFor(
        model.actions.bootstrap({
          appDriveId: DRIVE,
          ledgerDriveId: "evil-ledger-2",
          name: "Evil 2",
          admin: { address: ACTOR, name: "Eve" },
          actor: ACTOR,
          at: AT,
        }),
        evil2,
        attacker,
      ),
    ]);

    // 2. Attacker delivers a DELETE_DOCUMENT on their own doc naming real.workspaceId,
    //    and a denied DELETE_DOCUMENT / BOOTSTRAP on real.workspaceId.
    const { index } = await bootIndex([(await testBillingSigner()).signer]);
    const spoofedDelete = testOperation({
      documentId: evil1,
      documentType: "billing/workspace",
      type: "DELETE_DOCUMENT",
      scope: "document",
      input: { documentId: real.workspaceId },
    });
    spoofedDelete.context.ordinal = 500;
    const deniedDelete = testOperation({
      documentId: real.workspaceId,
      documentType: "billing/workspace",
      type: "DELETE_DOCUMENT",
      scope: "document",
      input: { documentId: real.workspaceId },
    });
    deniedDelete.context.ordinal = 501;
    deniedDelete.operation.deniedReason = "FORBIDDEN";
    const deniedBootstrap = await makeBootstrapOp({
      docId: real.workspaceId,
      ordinal: 1,
      signer: attacker,
    });
    deniedBootstrap.operation.deniedReason = "FORBIDDEN";
    await index.onOperations([spoofedDelete, deniedDelete, deniedBootstrap]);

    expect(ok(await t.workspace(ADMIN)).directory?.name).toBe("Real Org");
    expect(await t.documents.liveWorkspaces(DRIVE)).toEqual([real]);
  });

  it("BILLING-OPERATOR.md recovery SQL executes against hzhdbquwts and refuses conflicting bindings", async () => {
    const { index } = await bootIndex([currentK, oldK], {
      cutoffs: { [oldK.app.key]: 10 },
    });
    await index.onOperations([
      await makeBootstrapOp({ docId: "W1", ordinal: 2, signer: oldK }),
    ]);

    const raw = db as unknown as Kysely<unknown>;
    const bindings = await sql`
      select app_drive_id, workspace_document_id
      from hzhdbquwts.billing_workspace_bindings order by app_drive_id
    `.execute(raw);
    expect(bindings.rows).toEqual([]);

    const cands = await sql`
      select workspace_document_id, ordinal, app_drive_id, ledger_drive_id,
             signer_did, configures
      from hzhdbquwts.billing_candidates
      order by workspace_document_id, ordinal
    `.execute(raw);
    expect(cands.rows).toHaveLength(1);

    const inserted = await sql`
      insert into hzhdbquwts.billing_workspace_bindings (app_drive_id, workspace_document_id)
      values (${DRIVE}, ${"W1"}) returning app_drive_id, workspace_document_id
    `.execute(raw);
    expect(inserted.rows).toEqual([
      { app_drive_id: DRIVE, workspace_document_id: "W1" },
    ]);

    // Conflict on app_drive_id must fail (stop condition, never overwrite).
    await expect(
      sql`
        insert into hzhdbquwts.billing_workspace_bindings (app_drive_id, workspace_document_id)
        values (${DRIVE}, ${"W2"}) returning app_drive_id, workspace_document_id
      `.execute(raw),
    ).rejects.toThrow();

    // Conflict on workspace_document_id must also fail.
    await expect(
      sql`
        insert into hzhdbquwts.billing_workspace_bindings (app_drive_id, workspace_document_id)
        values (${"other-drive"}, ${"W1"}) returning app_drive_id, workspace_document_id
      `.execute(raw),
    ).rejects.toThrow();
  });

  it("bindings and rotation records survive clear(), and reinstatement excludes gap rows", async () => {
    const { index } = await bootIndex([currentK, oldK], {
      cutoffs: { [oldK.app.key]: 5 },
    });
    await BillingIndex.bindWorkspace(db, DRIVE, "W-orig");
    await index.onOperations([
      await makeBootstrapOp({ docId: "W-orig", ordinal: 2, signer: oldK }),
      await makeBootstrapOp({
        docId: "W-gap",
        ordinal: 7,
        signer: oldK,
        appDriveId: "drive-gap",
      }),
    ]);

    // Reinstate oldK at from=10, rotating currentK out at cutoff=10.
    const { index: reinstated } = await bootIndex([oldK, currentK], {
      cutoffs: { [currentK.app.key]: 10 },
      reinstate: { did: oldK.app.key, from: 10 },
    });
    await reinstated.onOperations([
      await makeBootstrapOp({
        docId: "W-new",
        ordinal: 11,
        signer: oldK,
        appDriveId: "drive-new",
      }),
    ]);

    // Clear and replay in reverse with duplicates.
    await reinstated.clear();
    const ops = [
      await makeBootstrapOp({ docId: "W-orig", ordinal: 2, signer: oldK }),
      await makeBootstrapOp({
        docId: "W-gap",
        ordinal: 7,
        signer: oldK,
        appDriveId: "drive-gap",
      }),
      await makeBootstrapOp({
        docId: "W-new",
        ordinal: 11,
        signer: oldK,
        appDriveId: "drive-new",
      }),
    ];
    await reinstated.onOperations([...ops, ...ops].reverse());

    expect(
      await BillingIndex.findWorkspaceCandidates(db, DRIVE, [
        oldK.app.key,
        currentK.app.key,
      ]),
    ).toMatchObject({
      available: true,
      boundWorkspaceId: "W-orig",
      candidates: [{ workspaceDocumentId: "W-orig", ordinal: 2 }],
    });
    expect(
      await BillingIndex.findWorkspaceCandidates(db, "drive-gap", [
        oldK.app.key,
        currentK.app.key,
      ]),
    ).toEqual({ available: true, candidates: [] });
    expect(
      await BillingIndex.findWorkspaceCandidates(db, "drive-new", [
        oldK.app.key,
        currentK.app.key,
      ]),
    ).toMatchObject({
      available: true,
      candidates: [{ workspaceDocumentId: "W-new", ordinal: 11 }],
    });
  });

  it("racing setups where later ordinal wins binding still retire the earlier ordinal loser", async () => {
    const t1 = setup(db);
    const t2 = setup(db, {}, t1.documents);
    t1.documents.indexLag = true;

    // Force t2 to finish createLedger+dispatch AFTER t1 (so t2 has higher ordinal),
    // but bind BEFORE t1? Simulate directly via bindWorkspace ordering:
    // Both race via onCreateLedger barrier; whoever binds first wins, loser retires itself.
    let arrived = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    t1.documents.onCreateLedger = async () => {
      if (++arrived === 2) release();
      await barrier;
    };
    const [r1, r2] = await Promise.all([
      t1.command(OPERATOR, {
        type: "bootstrap",
        name: "Org One",
        admin: { address: ADMIN, name: "Ada" },
      }),
      t2.command(OPERATOR, {
        type: "bootstrap",
        name: "Org Two",
        admin: { address: ADMIN, name: "Ada" },
      }),
    ]);
    expect([code(r1), code(r2)].sort()).toEqual(["ALREADY_CONFIGURED", "OK"]);
    await t1.documents.flushIndex();
    const live = await t1.documents.liveWorkspaces(DRIVE);
    expect(live).toHaveLength(1);
    const all = t1.documents.documentsOfType("billing/workspace");
    expect(all).toHaveLength(2);
    const loser = all.find((d) => d.id !== live[0].workspaceId)!;
    expect(t1.documents.workspaceState(loser.id)?.organization?.retired).toBe(
      true,
    );
  });
});
