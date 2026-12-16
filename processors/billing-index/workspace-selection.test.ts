import {
  createTestRelationalDb,
  testOperation,
} from "@powerhousedao/shared/processors/testing";
import { afterEach, beforeEach, beforeAll, expect, it, vi } from "vitest";
import { BillingWorkspaceV1 as model } from "../../document-models/billing-workspace/index.js";
import { BillingIndex, type KeyRotation } from "./processor.js";
import type { DB } from "./schema.js";
import { makeSigner, signFor } from "./test-signers.js";

import {
  indexedAppDrives,
  selectWorkspace,
  type CandidateEvidence,
} from "../../subgraphs/billing-api/documents.js";
import {
  ADMIN,
  DRIVE,
  OPERATOR,
  setup,
  code,
  ok,
} from "../../subgraphs/billing-api/tests/harness.js";
import { testBillingSigner } from "../../subgraphs/billing-api/tests/billing-signer.js";

vi.setConfig({ testTimeout: 30000 });
type Signer = Awaited<ReturnType<typeof makeSigner>>;
let old: Signer, current: Signer, other: Signer;
beforeAll(async () => {
  [old, current, other] = await Promise.all(
    ["billing-api", "billing-api", "member"].map(makeSigner),
  );
});
let db: ReturnType<typeof createTestRelationalDb>;
beforeEach(() => {
  db = createTestRelationalDb();
});
afterEach(async () => {
  await db.destroy();
});
const drive = "drive";
const actor = "0xadba000000000000000000000000000000000001";
const at = "2026-01-01T00:00:00.000Z";
async function start(
  signers = [current, old],
  rotation: KeyRotation = { cutoffs: { [old.app.key]: 15 } },
) {
  const index = new BillingIndex(
    "BillingIndex",
    {},
    await db.createNamespace<DB>("BillingIndex"),
    drive,
    signers.map((s) => s.app.key),
    undefined,
    rotation,
  );
  await index.initAndUpgrade();
  return index;
}
async function bootstrap(
  id: string,
  ordinal: number,
  signer: Signer | null,
  name = "Acme",
  appDriveId = drive,
) {
  const action = model.actions.bootstrap({
    appDriveId,
    ledgerDriveId: "ledger-" + id,
    name,
    admin: { address: actor, name: "Ada" },
    actor,
    at,
  });
  const entry = testOperation({
    documentId: id,
    documentType: "billing/workspace",
    type: action.type,
    input: action.input,
  });
  entry.operation.action = signer ? await signFor(action, id, signer) : action;
  entry.context.ordinal = ordinal;
  return entry;
}
const candidates = () => BillingIndex.findWorkspaceCandidates(db, drive);

it("a refused setup cannot lend its ordinal to a later setup by the same previous key", async () => {
  const index = await start();
  const first = await bootstrap("W1", 2, old, "");
  const real = await bootstrap("W2", 10, current);
  const later = await bootstrap("W1", 12, old);
  const empty = model.reducer(
    model.utils.createDocument(),
    first.operation.action,
  );
  expect(empty.state.global.organization).toBeNull();
  first.operation.error = empty.operations.global.at(-1)!.error;
  expect(first.operation.error).toBeTruthy();
  const filled = model.reducer(empty, later.operation.action);
  expect(filled.state.global.organization?.appDriveId).toBe(drive);
  later.operation.index = filled.operations.global.at(-1)!.index;
  await index.onOperations([first, real, later]);
  expect(await candidates()).toMatchObject({
    available: true,
    candidates: [
      { workspaceDocumentId: "W2", ordinal: 10 },
      { workspaceDocumentId: "W1", ordinal: 12 },
    ],
  });
});

const command = {
  type: "bootstrap",
  name: "Acme",
  admin: { name: "Ada", address: ADMIN },
} as const;
async function anchor(
  id: string,
  ordinal: number,
  signer: Signer,
  appDriveId = drive,
) {
  const entry = await bootstrap(id, ordinal, signer, "Acme", appDriveId);
  entry.operation.action = await signFor(
    model.actions.reanchorWorkspace({
      appDriveId,
      ledgerDriveId: "ledger-" + id,
      actor,
      at,
    }),
    id,
    signer,
  );
  return entry;
}
it.each(["unsigned", "other key", "bad signature", "same key after cutoff"])(
  "refusal followed by %s cannot borrow a signature",
  async (kind) => {
    const index = await start();
    const first = await bootstrap("W1", 2, old, "");
    const later = await bootstrap(
      "W1",
      16,
      kind === "unsigned" ? null : kind === "other key" ? other : old,
    );
    if (kind === "bad signature")
      later.operation.action.input = {
        ...(later.operation.action.input as object),
        name: "modified",
      };
    await index.onOperations([first, later, first]);
    expect(await candidates()).toEqual({ available: true, candidates: [] });
    expect(await BillingIndex.anchoredBy(db, "W1", old.app.key)).toBe(false);
  },
);
it("a refused re-anchor cannot borrow a later setup, including after dropping the previous key", async () => {
  const index = await start();
  await index.onOperations([
    await bootstrap("W1", 2, old, ""),
    await anchor("W1", 3, current),
    await bootstrap("W1", 16, other),
  ]);
  await start([current]);
  expect(await candidates()).toEqual({ available: true, candidates: [] });
});
it("reversed delivery and redelivery preserve every distinct attempt", async () => {
  const index = await start();
  const entries = [
    await bootstrap("W1", 2, old, ""),
    await bootstrap("W1", 12, old),
    await anchor("W1", 14, current),
    await anchor("W1", 11, current),
  ];
  const snapshot = async () => [
    await BillingIndex.bootstrapsOf(db, "W1"),
    await BillingIndex.query("", db)
      .selectFrom("billing_reanchors")
      .select("ordinal")
      .orderBy("ordinal")
      .execute(),
    await candidates(),
  ];
  await index.onOperations(entries);
  const before = await snapshot();
  await index.clear();
  await index.onOperations([...entries, ...entries].reverse());
  expect(await snapshot()).toEqual(before);
  expect(await BillingIndex.bootstrapsOf(db, "W1")).toHaveLength(2);
});
it("a deletion still wins over a late delivery", async () => {
  const index = await start();
  const op = await bootstrap("W1", 2, current);
  const deletion = testOperation({
    documentId: "W1",
    documentType: "billing/workspace",
    type: "DELETE_DOCUMENT",
    scope: "document",
    input: { documentId: "W1" },
  });
  deletion.context.ordinal = 15;
  await index.onOperations([op, deletion, op]);
  expect(await candidates()).toEqual({ available: true, candidates: [] });
});
it("sweep ignores both anchor types above cutoff", async () => {
  const index = await start();
  await index.onOperations([
    await bootstrap("W1", 16, old),
    await anchor("W2", 17, old, "second"),
  ]);
  expect(await indexedAppDrives(db)).toEqual([]);
});
it("a reinstatement requires a rotation record", async () => {
  const index = await start([old], {
    reinstate: { did: old.app.key, from: 10 },
  });
  await index.onOperations([await bootstrap("W1", 8, old)]);
  expect(await candidates()).toEqual({
    available: false,
    reason: "SIGNER_MISSING",
  });
});
it("an unbound legacy organization with the step 4 history cannot be adopted even by re-anchor", async () => {
  const t = setup(db);
  const { signer } = await testBillingSigner();
  const early = await t.documents.createLedger(DRIVE, "Early", {});
  const real = await t.documents.createLedger(DRIVE, "Real", {});
  for (const [ref, name] of [
    [early, ""],
    [real, "Real"],
    [early, "Early"],
  ] as const) {
    const action = model.actions.bootstrap({
      appDriveId: DRIVE,
      ledgerDriveId: ref.ledgerDriveId,
      name,
      admin: { address: ADMIN, name: "Ada" },
      actor: OPERATOR,
      at,
    });
    await t.documents.dispatchWorkspace(
      ref.workspaceId,
      [await signFor(action, ref.workspaceId, signer)],
      {},
    );
  }
  expect(
    code(
      await t.command(OPERATOR, {
        type: "reanchorWorkspace",
        workspaceId: early.workspaceId,
        name: "Early",
      }),
    ),
  ).toBe("UNAVAILABLE");
  expect(code(await t.workspace(ADMIN))).toBe("UNAVAILABLE");
  // Operator recovers W2 from independent records. Neither a second
  // insertion nor a restarted process can switch it to the earlier id.
  expect(await t.documents.bindWorkspace(DRIVE, real.workspaceId)).toBe(
    real.workspaceId,
  );
  expect(await t.documents.bindWorkspace(DRIVE, early.workspaceId)).toBe(
    real.workspaceId,
  );
  expect(ok(await setup(db).workspace(ADMIN)).directory?.name).toBe("Real");
});
it("a second replica cannot serve a different setup during lag", async () => {
  const t = setup(db);
  t.documents.indexLag = true;
  ok(await t.command(OPERATOR, command));
  const second = setup(db);
  expect(
    code(await second.command(OPERATOR, { ...command, name: "Other" })),
  ).toBe("UNAVAILABLE");
  await t.documents.flushIndex();
  expect(ok(await second.workspace(ADMIN)).directory?.name).toBe("Acme");
});
it("a missing winner during a partial rebuild cannot promote a rival", async () => {
  const t = setup(db);
  ok(await t.command(OPERATOR, command));
  const { signer } = await testBillingSigner();
  const ref = await t.documents.createLedger(DRIVE, "Other", {});
  const action = model.actions.bootstrap({
    appDriveId: DRIVE,
    ledgerDriveId: ref.ledgerDriveId,
    name: "Other",
    admin: { address: ADMIN, name: "Ada" },
    actor: OPERATOR,
    at,
  });
  const signed = await signFor(action, ref.workspaceId, signer);
  await t.documents.dispatchWorkspace(ref.workspaceId, [signed], {});
  const index = await start([signer], {});
  await index.clear();
  const entry = await bootstrap(ref.workspaceId, 10, signer);
  entry.operation.action = signed;
  await index.onOperations([entry]);
  expect(code(await setup(db).workspace(ADMIN))).toBe("UNAVAILABLE");
});
const ownerless = { ownerAddress: null, protected: true };
const valid = {
  readable: true,
  documentType: "billing/workspace",
  organization: {
    appDriveId: drive,
    ledgerDriveId: "ledger-W1",
    retired: false,
    bootstrappedAt: at,
  },
  workspaceParents: ["ledger-W1"],
  ledgerParents: [],
  workspaceGrants: 0,
  ledgerGrants: 0,
  workspaceProtection: ownerless,
  ledgerProtection: ownerless,
} satisfies CandidateEvidence;
it.each([
  ["parent", { workspaceParents: ["ledger-W1", "other"] }],
  ["ledger parent", { ledgerParents: ["other"] }],
  ["protection", { workspaceProtection: { ...ownerless, protected: false } }],
  ["owner", { ledgerProtection: { ...ownerless, ownerAddress: actor } }],
  ["grant", { ledgerGrants: 1 }],
  ["wrong type", { documentType: "other" }],
  ["not configured", { organization: null }],
  [
    "drive mismatch",
    { organization: { ...valid.organization, appDriveId: "other" } },
  ],
  [
    "ledger mismatch",
    { organization: { ...valid.organization, ledgerDriveId: "other" } },
  ],
  ["retirement", { organization: { ...valid.organization, retired: true } }],
  ["unreadable", { readable: false }],
  ["unsafe", { readable: false, unsafe: "unexpected relationship" }],
] as const)(
  "a bound workspace failing %s never gives way to another",
  async (_, patch) => {
    const t = setup(db);
    ok(await t.command(OPERATOR, command));
    const lookup = await BillingIndex.findWorkspaceCandidates(db, DRIVE);
    if (!lookup.available) throw new Error(lookup.reason);
    const [first] = lookup.candidates;
    const rival = {
      ...first,
      workspaceDocumentId: "rival",
      ordinal: 100,
      ledgerDriveId: "ledger-W1",
    };
    const good = {
      ...valid,
      organization: { ...valid.organization, appDriveId: DRIVE },
    };
    const org = { ...good.organization, ledgerDriveId: first.ledgerDriveId };
    const evidence = {
      ...good,
      workspaceParents: [first.ledgerDriveId],
      organization: org,
    };
    const issue =
      "organization" in patch && patch.organization
        ? {
            organization: {
              ...org,
              ...(patch.organization.retired
                ? { retired: true }
                : patch.organization.appDriveId === "other"
                  ? { appDriveId: "other" }
                  : { ledgerDriveId: "other" }),
            },
          }
        : patch;
    const choose = async () =>
      selectWorkspace(DRIVE, { ...lookup, candidates: [first, rival] }, (row) =>
        Promise.resolve(row === first ? { ...evidence, ...issue } : good),
      );
    expect((await choose()).kind).toBe("unavailable");
    expect(
      (
        await selectWorkspace(DRIVE, { ...lookup, candidates: [rival] }, () =>
          Promise.resolve(good),
        )
      ).kind,
    ).toBe("unavailable");
  },
);

it("repairing an earlier candidate's parent cannot replace the organization, even after re-anchor, drop and reversed replay", async () => {
  const t = setup(db);
  const oldSigner = await testBillingSigner();
  const early = await t.documents.createLedger(DRIVE, "Early", {});
  const action = model.actions.bootstrap({
    appDriveId: DRIVE,
    ledgerDriveId: early.ledgerDriveId,
    name: "Early",
    admin: { address: ADMIN, name: "Ada" },
    actor: OPERATOR,
    at,
  });
  await t.documents.dispatchWorkspace(
    early.workspaceId,
    [await signFor(action, early.workspaceId, oldSigner.signer)],
    {},
  );
  t.documents.setHostRow(early.workspaceId, {
    extraParents: ["another-drive"],
  });
  ok(await t.command(OPERATOR, command));
  const [real] = await t.documents.liveWorkspaces(DRIVE);
  expect(real.workspaceId).not.toBe(early.workspaceId);
  t.documents.setHostRow(early.workspaceId, { extraParents: [] });
  expect(await t.documents.liveWorkspaces(DRIVE)).toEqual([real]);

  const rotation = { cutoffs: { [oldSigner.did]: 2 } };
  await t.documents.setTrustedDids([current.app.key, oldSigner.did], rotation);
  const loadSigner = () =>
    Promise.resolve({ did: current.app.key, signer: current });
  const rotated = setup(db, {
    loadSigner,
    managedGranters: () => Promise.resolve([oldSigner.did]),
  });
  ok(
    await rotated.command(OPERATOR, {
      type: "reanchorWorkspace",
      workspaceId: real.workspaceId,
      name: "Acme",
    }),
  );
  // Even a rival with a current-key re-anchor and a lower ordinal loses.
  const rivalAnchor = await signFor(
    model.actions.reanchorWorkspace({
      appDriveId: DRIVE,
      ledgerDriveId: early.ledgerDriveId,
      actor: OPERATOR,
      at,
    }),
    early.workspaceId,
    current,
  );
  await t.documents.dispatchWorkspace(early.workspaceId, [rivalAnchor], {});
  await t.documents.setTrustedDids([current.app.key]);
  const after = setup(db, { loadSigner });
  expect(ok(await after.workspace(ADMIN)).directory?.name).toBe("Acme");
  const index = await start([current], {});
  await index.clear();
  for (const [id, position, ordinal] of [
    [early.workspaceId, 1, 4],
    [real.workspaceId, 1, 3],
    [early.workspaceId, 0, 1],
    [real.workspaceId, 0, 2],
  ] as const) {
    const stored = t.documents.operationLog(id)[position].action;
    const entry = testOperation({
      documentId: id,
      documentType: "billing/workspace",
      type: stored.type,
      input: stored.input,
      index: position,
    });
    entry.operation.action = stored;
    entry.context.ordinal = ordinal;
    await index.onOperations([entry, entry]);
    if (ordinal !== 2)
      expect(code(await after.workspace(ADMIN))).toBe("UNAVAILABLE");
  }
  expect(ok(await after.workspace(ADMIN)).directory?.name).toBe("Acme");
});

it("denials, later unsigned attempts and other signers cannot hide a configured workspace", async () => {
  const index = await start();
  const denied = await bootstrap("real", 1, other);
  denied.operation.deniedReason = "FORBIDDEN";
  const original = await bootstrap("real", 2, current);
  const unsigned = await bootstrap("real", 3, null);
  const stranger = await bootstrap("real", 4, other);
  const broken = await bootstrap("real", 5, current);
  broken.operation.action.input = {
    ...(broken.operation.action.input as object),
    name: "different",
  };
  await index.onOperations([
    denied,
    broken,
    stranger,
    unsigned,
    original,
    original,
  ]);
  expect(await candidates()).toMatchObject({
    candidates: [{ workspaceDocumentId: "real", ordinal: 2 }],
  });
  expect(await BillingIndex.bootstrapsOf(db, "real")).toEqual([
    { signerDid: current.app.key, ordinal: 2 },
    { signerDid: "", ordinal: 3 },
    { signerDid: other.app.key, ordinal: 4 },
    { signerDid: "", ordinal: 5 },
  ]);
});

it("upgrades the legacy signer constraint without treating unreplayed rows as first setup", async () => {
  const index = await start();
  await index.onOperations([await bootstrap("real", 2, old, "")]);
  const store = await db.createNamespace<DB>("BillingIndex");
  const attempt = await store
    .selectFrom("billing_candidates")
    .selectAll()
    .executeTakeFirstOrThrow();
  if (Object.hasOwn(attempt, "configures")) {
    await store.schema
      .alterTable("billing_candidates")
      .dropColumn("configures")
      .execute();
    await store.schema.dropIndex("billing_candidates_operation").execute();
    await store.schema
      .alterTable("billing_candidates")
      .addPrimaryKeyConstraint("billing_candidates_pk", [
        "workspace_document_id",
        "signer_did",
      ])
      .execute();
  }
  await index.initAndUpgrade();
  expect(await candidates()).toEqual({
    available: false,
    reason: "INDEX_NOT_READY",
  });
  await index.clear();
  await index.onOperations([
    await bootstrap("real", 2, old, ""),
    await bootstrap("real", 10, old),
  ]);
  expect(await candidates()).toMatchObject({
    candidates: [{ workspaceDocumentId: "real", ordinal: 10 }],
  });
});
