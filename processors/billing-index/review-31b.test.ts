/**
 * Security review 31b (ticket 31c). Each proof of concept, turned round:
 * the attack now fails. Then the replay-equivalence table: every way the
 * workspace reducer refuses an operation the index reads, driven live with
 * the reducer's own `error` and again after clear() and a replay without it.
 * The runbook's read-model SQL runs here against the same schema Switchboard
 * uses.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { IProcessorHostModule } from "@powerhousedao/reactor-browser";
import {
  hashNamespace,
  type IRelationalDb,
  type ProcessorHostInfo,
} from "@powerhousedao/shared/processors";
import {
  createTestRelationalDb,
  testOperation,
} from "@powerhousedao/shared/processors/testing";
import type { RenownCryptoSigner } from "@renown/sdk/node";
import type {
  Action,
  OperationWithContext,
  PHDocumentHeader,
} from "document-model";
import { type Kysely, sql } from "kysely";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BillingWorkspaceV1 } from "../../document-models/billing-workspace/index.js";
import {
  reducer,
  utils as workspaceUtils,
  type WorkspaceDocument,
} from "../../document-models/billing-workspace/v1/tests/fixtures.js";
import {
  type CandidateEvidence,
  indexedAppDrives,
  organizationOf,
  selectWorkspace,
} from "../../subgraphs/billing-api/documents.js";
import { createBillingIndexFactoryBuilder } from "./factory.js";
import { BillingIndex, type KeyRotation } from "./processor.js";
import { makeSigner, signFor } from "./test-signers.js";

const ADMIN = "0xadba000000000000000000000000000000000001";
let K: RenownCryptoSigner; // the current billing key
let OLD_K: RenownCryptoSigner; // the rotated-out, leaked key
let HOST: RenownCryptoSigner;
let ATTACKER: RenownCryptoSigner; // any did:key the attacker owns
let OTHER: RenownCryptoSigner; // another key: a wrong key file, or a second attacker key

beforeAll(async () => {
  [K, OLD_K, HOST, ATTACKER, OTHER] = await Promise.all([
    makeSigner("billing-api"),
    makeSigner("billing-api"),
    makeSigner("switchboard"),
    makeSigner("connect"),
    makeSigner("billing-api"),
  ]);
});
vi.setConfig({ testTimeout: 30_000 });

let db: IRelationalDb | undefined;
afterEach(async () => {
  await db?.destroy();
  db = undefined;
});

/** Boots the index through its factory on the shared test database. */
async function boot(
  signers: RenownCryptoSigner[],
  rotation: KeyRotation = {},
): Promise<BillingIndex> {
  db ??= createTestRelationalDb();
  const host: ProcessorHostInfo = {
    key: HOST.app.key,
    address: ADMIN,
    requiresPerson: true,
  };
  const module = {
    relationalDb: db,
    processorApp: "switchboard",
    host,
  } as unknown as IProcessorHostModule;
  const factory = await createBillingIndexFactoryBuilder(
    () => Promise.resolve(signers.map((s) => s.app.key)),
    () => Promise.resolve(rotation),
  )(module);
  const [record] = await factory({
    id: "app-drive-header",
  } as PHDocumentHeader);
  return record.processor as BillingIndex;
}

const dids = (signers: RenownCryptoSigner[]) => signers.map((s) => s.app.key);
const ids = async (expected: RenownCryptoSigner[], appDriveId: string) => {
  const result = await BillingIndex.findWorkspaceCandidates(
    db!,
    appDriveId,
    dids(expected),
  );
  return result.available
    ? result.candidates.map((c) => c.workspaceDocumentId)
    : result.reason;
};
const cutoffs = (...entries: [RenownCryptoSigner, number][]): KeyRotation => ({
  cutoffs: Object.fromEntries(entries.map(([s, n]) => [s.app.key, n])),
});

function delivered(
  documentId: string,
  action: Action,
  ordinal: number,
  index: number,
  error?: string,
): OperationWithContext {
  const entry = testOperation({
    documentId,
    documentType: "billing/workspace",
    type: action.type,
    input: action.input,
    index,
  });
  entry.operation.action = action;
  entry.context.ordinal = ordinal;
  if (error !== undefined) entry.operation.error = error;
  return entry;
}

/** The same operations as a replay delivers them: no `error`. */
const withoutError = (entries: OperationWithContext[]) =>
  entries.map(({ operation: { error: _error, ...operation }, context }) => ({
    operation,
    context,
  }));

const bootstrapAction = (
  appDriveId: string,
  ledgerDriveId: string,
  at = "2026-01-01T00:00:00.000Z",
  name = "Acme",
) =>
  BillingWorkspaceV1.actions.bootstrap({
    appDriveId,
    ledgerDriveId,
    name,
    admin: { address: ADMIN, name: "Mallory" },
    actor: ADMIN,
    at,
  });
const reanchorAction = (appDriveId: string, ledgerDriveId: string) =>
  BillingWorkspaceV1.actions.reanchorWorkspace({
    appDriveId,
    ledgerDriveId,
    actor: ADMIN,
    at: "2026-12-01T00:00:00.000Z",
  });
const retireAction = (reason = "duplicate bootstrap") =>
  BillingWorkspaceV1.actions.retireWorkspace({
    reason,
    actor: ADMIN,
    at: "2026-12-01T00:00:00.000Z",
  });

/** One stored operation of a history, in ordinal order. */
type Step = {
  doc: string;
  ordinal: number;
  /** A workspace action, signed by `signer` if one is given. */
  action?: Action;
  signer?: RenownCryptoSigner;
  /** A DELETE_DOCUMENT stored in `doc`'s stream instead. */
  deletion?: { error?: string; deniedReason?: string; names?: string };
  /** The operation under test: the reducer refused it (or it was denied). */
  refused?: boolean;
};

/**
 * Runs each workspace action through the real reducer, in order, and checks
 * that it refused exactly the steps marked `refused`. Returns the documents
 * and the operations as the live path delivers them, with the reducer's own
 * `error`.
 */
async function history(steps: Step[]) {
  const documents = new Map<string, WorkspaceDocument>();
  const live: OperationWithContext[] = [];
  for (const step of steps) {
    if (step.deletion) {
      const entry = testOperation({
        documentId: step.doc,
        documentType: "billing/workspace",
        type: "DELETE_DOCUMENT",
        scope: "document",
        index: 0,
        input: { documentId: step.deletion.names ?? step.doc },
      });
      entry.context.ordinal = step.ordinal;
      if (step.deletion.error !== undefined) {
        entry.operation.error = step.deletion.error;
      }
      if (step.deletion.deniedReason !== undefined) {
        entry.operation.deniedReason = step.deletion.deniedReason;
      }
      live.push(entry);
      continue;
    }
    const action = step.signer
      ? await signFor(step.action!, step.doc, step.signer)
      : step.action!;
    const next = reducer(
      documents.get(step.doc) ?? workspaceUtils.createDocument(),
      action,
    );
    documents.set(step.doc, next);
    // Model the durable setup receipt for the real organization only.
    if (
      step.action?.type === "BOOTSTRAP" &&
      !step.refused &&
      (step.doc === "ws-real" || (step.doc === "ws-x" && step.signer === K))
    ) {
      await BillingIndex.bindWorkspace(db!, "app-1", step.doc);
    }
    const stored = next.operations.global.at(-1)!;
    expect(
      stored.error !== undefined,
      `${step.action!.type} on ${step.doc} at ${step.ordinal}: ${stored.error}`,
    ).toBe(step.refused === true);
    live.push(
      delivered(step.doc, action, step.ordinal, stored.index, stored.error),
    );
  }
  return { documents, live };
}

const TRUST = () => [K, OLD_K];
const OWNERLESS = { protected: true, ownerAddress: null };

/**
 * What billing-api decides for an app drive: its own candidate rule over the
 * index's candidates, with each document's real state. Every document is
 * taken as protected, ownerless and parented by its ledger, as a forgery
 * that passes the host checks would be.
 */
async function verdict(
  appDriveId: string,
  documents: Map<string, WorkspaceDocument>,
): Promise<string> {
  const lookup = await BillingIndex.findWorkspaceCandidates(
    db!,
    appDriveId,
    dids(TRUST()),
  );
  const result = await selectWorkspace(appDriveId, lookup, (candidate) => {
    const document = documents.get(candidate.workspaceDocumentId);
    const evidence: CandidateEvidence = document
      ? {
          readable: true,
          documentType: document.header.documentType,
          organization: organizationOf(document),
          workspaceProtection: OWNERLESS,
          ledgerProtection: OWNERLESS,
          workspaceGrants: 0,
          ledgerGrants: 0,
          workspaceParents: [candidate.ledgerDriveId],
          ledgerParents: [],
        }
      : { readable: false };
    return Promise.resolve(evidence);
  });
  if (result.kind === "found") return `found:${result.workspace.workspaceId}`;
  return result.kind === "none" ? "none" : `unavailable:${result.reason}`;
}

/** Every row the audit queries read, every lookup, the sweep and the verdicts. */
async function snapshot(documents: Map<string, WorkspaceDocument>) {
  const query = BillingIndex.query(BillingIndex.getNamespace(""), db!);
  const byOrdinal = <T extends { ordinal: unknown }>(rows: T[]) =>
    rows.map((row) => ({ ...row, ordinal: Number(row.ordinal) }));
  const drives = ["app-1", "app-2"];
  return {
    candidates: byOrdinal(
      await query
        .selectFrom("billing_candidates")
        .selectAll()
        .orderBy("ordinal")
        .orderBy("signer_did")
        .execute(),
    ),
    reanchors: byOrdinal(
      await query
        .selectFrom("billing_reanchors")
        .selectAll()
        .orderBy("ordinal")
        .orderBy("signer_did")
        .execute(),
    ),
    retirements: await query
      .selectFrom("billing_retirements")
      .selectAll()
      .orderBy("workspace_document_id")
      .orderBy("signer_did")
      .execute(),
    lookups: await Promise.all(
      drives.map((drive) =>
        BillingIndex.findWorkspaceCandidates(db!, drive, dids(TRUST())),
      ),
    ),
    sweep: await indexedAppDrives(db!),
    verdicts: Object.fromEntries(
      await Promise.all(
        drives.map(async (drive) => [drive, await verdict(drive, documents)]),
      ),
    ) as Record<string, string>,
  };
}

// ---------------------------------------------------------------------------
// The runbook's read-model SQL, run as an operator would.

const RUNBOOK = readFileSync(
  fileURLToPath(new URL("../../BILLING-OPERATOR.md", import.meta.url)),
  "utf8",
);

function section(heading: string): string {
  const start = RUNBOOK.indexOf(heading);
  expect(start, heading).toBeGreaterThan(-1);
  const next = RUNBOOK.slice(start + heading.length).search(/\n#{2,4} /);
  return next === -1
    ? RUNBOOK.slice(start)
    : RUNBOOK.slice(start, start + heading.length + next);
}

/** The ```sql blocks of a runbook section, each split into statements. */
const sqlOf = (text: string): string[][] =>
  [...text.matchAll(/```sql\n([\s\S]*?)```/g)].map((match) =>
    match[1]
      .split(/;\s*\n/)
      .map((statement) => statement.trim().replace(/;$/, ""))
      .filter((statement) => statement.length > 0),
  );

/** Runs one runbook statement with its placeholders filled in. */
async function runbookSql(
  statement: string,
  values: Record<string, string | number>,
): Promise<Record<string, unknown>[]> {
  let text = statement;
  for (const [placeholder, value] of Object.entries(values)) {
    text = text.replaceAll(placeholder, String(value));
  }
  expect(text).not.toMatch(/<[a-z ]+>/);
  const result = await sql.raw(text).execute(db as unknown as Kysely<unknown>);
  return result.rows as Record<string, unknown>[];
}

const auditRows = (rows: Record<string, unknown>[]) =>
  rows.map((row) => ({
    kind: row.kind,
    workspace: row.workspace_document_id,
    ordinal: Number(row.ordinal),
    bootstrapSigner: row.bootstrap_signer ?? null,
  }));

describe("security review 31b: the proofs of concept now fail", () => {
  it("the runbook names the schema Switchboard gives the BillingIndex namespace", () => {
    expect(hashNamespace(BillingIndex.getNamespace(""))).toBe("hzhdbquwts");
    expect(RUNBOOK).toContain("in the schema `hzhdbquwts`");
    expect(RUNBOOK).not.toContain('"BillingIndex".');
  });

  it("H-A: the reducer stores a re-anchor sent before BOOTSTRAP as refused and accepts the BOOTSTRAP; that re-anchor vouches for nothing, live or after a replay", async () => {
    const index = await boot(TRUST(), cutoffs([OLD_K, 5]));
    const { documents, live } = await history([
      {
        doc: "ws-f",
        action: reanchorAction("app-1", "ledger-f"),
        signer: OLD_K,
        ordinal: 2,
        refused: true,
      },
      {
        doc: "ws-f",
        action: bootstrapAction("app-1", "ledger-f", "2025-01-01T00:00:00Z"),
        signer: ATTACKER,
        ordinal: 6,
      },
      {
        doc: "ws-real",
        action: bootstrapAction("app-1", "ledger-r", "2026-12-16T00:00:00Z"),
        signer: K,
        ordinal: 10,
      },
    ]);
    expect(documents.get("ws-f")?.state.global.organization).toMatchObject({
      appDriveId: "app-1",
      ledgerDriveId: "ledger-f",
    });
    await index.onOperations(live);
    expect(await ids(TRUST(), "app-1")).toEqual(["ws-real"]);
    expect(await verdict("app-1", documents)).toBe("found:ws-real");
    await index.clear();
    await index.onOperations(withoutError(live));
    expect(await ids(TRUST(), "app-1")).toEqual(["ws-real"]);
    expect(await verdict("app-1", documents)).toBe("found:ws-real");
  });

  it("H-A: a refused pre-cutoff re-anchor by a leaked key, replayed after clear(), never launders a post-cutoff BOOTSTRAP, and the leak audit lists it on both paths", async () => {
    const before = await boot([OLD_K]);
    const rean = await signFor(
      reanchorAction("app-1", "ledger-f"),
      "ws-f",
      OLD_K,
    );
    await before.onOperations([
      delivered(
        "ws-f",
        rean,
        2,
        0,
        "Billing is not set up for this drive yet.",
      ),
    ]);
    const after = await boot([K, OLD_K], cutoffs([OLD_K, 5]));
    const boot1 = await signFor(
      bootstrapAction("app-1", "ledger-f", "2025-01-01T00:00:00.000Z"),
      "ws-f",
      ATTACKER,
    );
    const real = await signFor(
      bootstrapAction("app-1", "ledger-r", "2026-12-16T00:00:00.000Z"),
      "ws-real",
      K,
    );
    await after.onOperations([
      delivered("ws-f", boot1, 6, 1),
      delivered("ws-real", real, 10, 0),
    ]);
    const [leakAudit] = sqlOf(section("### Respond to a billing key leak"));
    expect(leakAudit).toHaveLength(1);
    const audit = async () =>
      auditRows(
        await runbookSql(leakAudit[0], { "<leaked did>": OLD_K.app.key }),
      );
    // Live: only the real organization counts, and the audit sees the
    // re-anchor, which vouches for nothing (no earlier BOOTSTRAP).
    expect(await ids([K, OLD_K], "app-1")).toEqual(["ws-real"]);
    const expectedAudit = [
      {
        kind: "re-anchor",
        workspace: "ws-f",
        ordinal: 2,
        bootstrapSigner: null,
      },
    ];
    expect(await audit()).toEqual(expectedAudit);
    // Routine rebuild: the same operations, same ordinals, without `error`.
    await after.clear();
    await after.onOperations([
      delivered("ws-f", rean, 2, 0),
      delivered("ws-f", boot1, 6, 1),
      delivered("ws-real", real, 10, 0),
    ]);
    expect(await ids([K, OLD_K], "app-1")).toEqual(["ws-real"]);
    expect(await audit()).toEqual(expectedAudit);
    expect(await BillingIndex.anchoredBy(db!, "ws-f", OLD_K.app.key)).toBe(
      false,
    );
  });

  it("H-A, the same class: a leaked key's refused pre-cutoff operations count live exactly as after a rebuild, the leak audit lists them, and lowering the cutoff removes them", async () => {
    // The refused input remains auditable but gives the re-anchor no setup to vouch for.
    const index = await boot(TRUST(), cutoffs([OLD_K, 5]));
    const { documents, live } = await history([
      {
        doc: "ws-f",
        action: bootstrapAction("app-1", "ledger-f", undefined, " "),
        signer: ATTACKER,
        ordinal: 1,
        refused: true,
      },
      {
        doc: "ws-f",
        action: reanchorAction("app-1", "ledger-f"),
        signer: OLD_K,
        ordinal: 2,
        refused: true,
      },
      {
        doc: "ws-f",
        action: bootstrapAction("app-1", "ledger-f"),
        signer: ATTACKER,
        ordinal: 6,
      },
      {
        doc: "ws-real",
        action: bootstrapAction("app-1", "ledger-r"),
        signer: K,
        ordinal: 10,
      },
    ]);
    const [leakAudit] = sqlOf(section("### Respond to a billing key leak"));
    const audit = async () =>
      auditRows(
        await runbookSql(leakAudit[0], { "<leaked did>": OLD_K.app.key }),
      );
    const expectedAudit = [
      {
        kind: "re-anchor",
        workspace: "ws-f",
        ordinal: 2,
        bootstrapSigner: ATTACKER.app.key,
      },
    ];
    await index.onOperations(live);
    const liveView = await snapshot(documents);
    expect(liveView.verdicts["app-1"]).toBe("found:ws-real");
    expect(await ids(TRUST(), "app-1")).toEqual(["ws-real"]);
    expect(await audit()).toEqual(expectedAudit);
    await index.clear();
    await index.onOperations(withoutError(live));
    expect(await snapshot(documents)).toEqual(liveView);
    expect(await audit()).toEqual(expectedAudit);
    // Leak response step 5: lower the cutoff below the first unmatched row.
    await boot(TRUST(), cutoffs([OLD_K, 1]));
    expect(await verdict("app-1", documents)).toBe("found:ws-real");
  });

  it("H-A, backdating: a leaked key's accepted re-anchor of a workspace the attacker set up with their own key before the real organization ranks at the re-anchor, after the real organization", async () => {
    // Not in the review: the ordinal rule alone still let a re-anchor give
    // a workspace its BOOTSTRAP's place, whoever signed that BOOTSTRAP.
    const index = await boot(TRUST(), cutoffs([OLD_K, 5]));
    const { documents, live } = await history([
      {
        doc: "ws-f",
        action: bootstrapAction("app-1", "ledger-f"),
        signer: ATTACKER,
        ordinal: 1,
      },
      {
        doc: "ws-real",
        action: bootstrapAction("app-1", "ledger-r"),
        signer: OLD_K,
        ordinal: 2,
      },
      {
        doc: "ws-f",
        action: reanchorAction("app-1", "ledger-f"),
        signer: OLD_K,
        ordinal: 3,
      },
    ]);
    await index.onOperations(live);
    expect(await ids(TRUST(), "app-1")).toEqual(["ws-real", "ws-f"]);
    expect(await verdict("app-1", documents)).toBe("found:ws-real");
    // The real organization, re-anchored by K and with OLD_K dropped,
    // keeps its own BOOTSTRAP's place.
    await index.onOperations([
      delivered(
        "ws-real",
        await signFor(reanchorAction("app-1", "ledger-r"), "ws-real", K),
        9,
        1,
      ),
    ]);
    await boot([K]);
    const lookup = await BillingIndex.findWorkspaceCandidates(db!, "app-1", [
      K.app.key,
    ]);
    expect(
      lookup.available &&
        lookup.candidates.map((c) => [c.workspaceDocumentId, c.ordinal]),
    ).toEqual([["ws-real", 2]]);
  });

  it("M-B: after the runbook's re-anchor then drop, the sweep still lists every re-anchored organization, and only a trusted key's row adds a drive", async () => {
    const before = await boot([OLD_K]);
    await before.onOperations([
      delivered(
        "ws-old",
        await signFor(
          bootstrapAction("app-1", "ledger-o", "2026-01-01T00:00:00.000Z"),
          "ws-old",
          OLD_K,
        ),
        1,
        0,
      ),
    ]);
    const rotated = await boot([K, OLD_K], cutoffs([OLD_K, 1]));
    await rotated.onOperations([
      delivered(
        "ws-old",
        await signFor(reanchorAction("app-1", "ledger-o"), "ws-old", K),
        2,
        1,
      ),
      // An attacker's own key re-anchors and bootstraps another drive.
      delivered(
        "ws-a",
        await signFor(bootstrapAction("app-9", "ledger-a"), "ws-a", ATTACKER),
        3,
        0,
      ),
      delivered(
        "ws-a",
        await signFor(reanchorAction("app-9", "ledger-a"), "ws-a", ATTACKER),
        4,
        1,
      ),
    ]);
    expect(await indexedAppDrives(db!)).toEqual(["app-1"]);
    // The runbook's check before the drop lists the re-anchor.
    const [check] = sqlOf(section("#### Re-anchor an organization"));
    expect(
      (await runbookSql(check[0], { "<new did>": K.app.key })).map(
        (row) => row.workspace_document_id,
      ),
    ).toEqual(["ws-old"]);
    // Runbook step 8: drop the old key.
    await boot([K]);
    expect(await ids([K], "app-1")).toEqual(["ws-old"]);
    expect(await indexedAppDrives(db!)).toEqual(["app-1"]);
  });

  it("M-C: configuration alone never raises a cutoff, and the runbook's audit before a raise by hand lists every forgery the raise would adopt, on every drive", async () => {
    const before = await boot([OLD_K]);
    await before.onOperations([
      delivered(
        "ws-old",
        await signFor(bootstrapAction("app-1", "ledger-o"), "ws-old", OLD_K),
        1,
        0,
      ),
    ]);
    const rotated = await boot([K, OLD_K], cutoffs([OLD_K, 1]));
    await rotated.onOperations([
      delivered(
        "ws-f2",
        await signFor(bootstrapAction("app-2", "l2"), "ws-f2", OLD_K),
        20,
        0,
      ),
      delivered(
        "ws-f3",
        await signFor(bootstrapAction("app-3", "l3"), "ws-f3", OLD_K),
        30,
        0,
      ),
    ]);
    // A configuration with OLD_K@30 changes nothing.
    await boot([K, OLD_K], cutoffs([OLD_K, 30]));
    expect(await ids([K, OLD_K], "app-2")).toEqual([]);
    expect(await ids([K, OLD_K], "app-3")).toEqual([]);
    // The raise procedure's audit, between the old and the new cutoff, lists
    // the silent forgery on app-2 too, so the operator does not raise.
    const correction = sqlOf(section("#### Correct a cutoff that is too low"));
    const between = correction.find((block) =>
      block[0].includes("<old cutoff>"),
    );
    const rows = await runbookSql(between![0], {
      "<old did>": OLD_K.app.key,
      "<old cutoff>": 1,
      "<new cutoff>": 30,
    });
    expect(rows.map((row) => row.workspace_document_id)).toEqual([
      "ws-f2",
      "ws-f3",
    ]);
  });

  it("M-C: the runbook never raises a cutoff on a single store or on Billing's dates, and says a raise is global", () => {
    const rotation = section("### Rotate the billing key");
    expect(rotation).toContain("**Never raise the cutoff for it.**");
    expect(rotation).toContain("A raise is global");
    expect(rotation).not.toContain(
      "Only if you are sure the old key signed it before the rotation",
    );
    expect(rotation).toContain("select now() as stopped_at;");
    const correction = section("#### Correct a cutoff that is too low");
    expect(correction).toContain("With one reactor store, never raise");
    expect(correction).toContain('"writeTimestampUtcMs"');
    expect(correction).toContain("never Billing's `bootstrappedAt`");
    expect(correction).toContain("A raise is global");
    const audit = correction.indexOf("ordinal > <old cutoff>");
    const raise = correction.indexOf("set cutoff_ordinal = <new cutoff>");
    expect(audit).toBeGreaterThan(-1);
    expect(raise).toBeGreaterThan(audit);
    const adr = readFileSync(
      fileURLToPath(
        new URL(
          "../../docs/adr/0019-rotated-billing-keys-and-re-anchoring.md",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    expect(adr).toContain("**A raise is global.**");
    expect(adr).not.toContain(
      "change the row in `billing_index_signer_cutoff` by hand",
    );
  });

  it("L-E, L-F: the leak response audits re-anchors too, and lowers the cutoff before it re-anchors", () => {
    const leak = section("### Respond to a billing key leak");
    expect(leak).toContain("from hzhdbquwts.billing_reanchors r");
    const lower = leak.indexOf("lower its cutoff");
    const reanchor = leak.indexOf("[Re-anchor every organization]");
    expect(lower).toBeGreaterThan(-1);
    expect(reanchor).toBeGreaterThan(lower);
  });

  it("L-D: one replica booting with an unexpected key still freezes the real key, and the runbook's recovery brings its organizations back while the wrong key anchors nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = await boot([K]);
      await first.onOperations([
        delivered(
          "ws-k",
          await signFor(bootstrapAction("app-1", "l1"), "ws-k", K),
          3,
          0,
        ),
      ]);
      expect(await ids([K], "app-1")).toEqual(["ws-k"]);
      const wrong = await boot([OTHER]); // one misconfigured replica
      await wrong.onOperations([
        delivered(
          "ws-x",
          await signFor(bootstrapAction("app-1", "lx"), "ws-x", OTHER),
          2,
          0,
        ),
      ]);
      await boot([K]);
      expect(await ids([K], "app-1")).toBe("SIGNER_MISSING");
      // The runbook's recovery, head = 3.
      const recovery = sqlOf(
        section("#### Recover after a replica started with the wrong key"),
      );
      const [records, update] = recovery.filter(
        (block) => !block[0].includes("operation_index_operations"),
      );
      const cutoffRows = await runbookSql(records[0], {});
      expect(cutoffRows).toContainEqual({
        did: K.app.key,
        cutoff_ordinal: null,
      });
      expect(await runbookSql(records[1], {})).toEqual([]);
      await runbookSql(update[0], { "<real did>": K.app.key, "<head>": 3 });
      const back = await boot([K], { reinstate: { did: K.app.key, from: 3 } });
      expect(await ids([K], "app-1")).toEqual(["ws-k"]);
      await back.onOperations([
        delivered(
          "ws-k2",
          await signFor(bootstrapAction("app-2", "l2"), "ws-k2", K),
          4,
          0,
        ),
      ]);
      expect(await ids([K], "app-2")).toEqual(["ws-k2"]);
      expect(
        section("#### Recover after a replica started with the wrong key"),
      ).toContain("BILLING_SIGNER_REINSTATE=<real did>@<head>");
    } finally {
      warn.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// Replay equivalence. OLD_K is listed with cutoff 5; K is current.

type Shape = {
  name: string;
  steps: () => Step[];
  /** billing-api's decision per app drive, the same live and after a replay. */
  verdicts: Record<string, string>;
  /** The decision if the refused operation had never been stored. */
  without: Record<string, string>;
};

const none = { "app-1": "none", "app-2": "none" };
const SHAPES: Shape[] = [
  ...["another signer", "the same signer", "no signer"].map((kind): Shape => ({
    name: "refused BOOTSTRAP followed by accepted setup with " + kind,
    steps: () => [
      {
        doc: "ws-f",
        action: bootstrapAction("app-1", "l-f", undefined, ""),
        signer: OLD_K,
        ordinal: 2,
        refused: true,
      },
      {
        doc: "ws-real",
        action: bootstrapAction("app-1", "l-r"),
        signer: K,
        ordinal: 3,
      },
      {
        doc: "ws-f",
        action: bootstrapAction("app-1", "l-f"),
        signer:
          kind === "another signer"
            ? ATTACKER
            : kind === "the same signer"
              ? OLD_K
              : undefined,
        ordinal: 4,
      },
    ],
    verdicts: { "app-1": "found:ws-real", "app-2": "none" },
    without: { "app-1": "found:ws-real", "app-2": "none" },
  })),

  {
    name: "BOOTSTRAP refused for an empty name, signed by K",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x", undefined, ""),
        signer: K,
        ordinal: 3,
        refused: true,
      },
    ],
    verdicts: none,
    without: none,
  },
  {
    name: "BOOTSTRAP refused for an input the declaration does not allow, signed by K",
    steps: () => {
      const action = bootstrapAction("app-1", "l-x");
      return [
        {
          doc: "ws-x",
          action: {
            ...action,
            input: {
              ...action.input,
              admin: { address: "not-an-address", name: "Ada" },
            },
          },
          signer: K,
          ordinal: 3,
          refused: true,
        },
      ];
    },
    verdicts: none,
    without: none,
  },
  {
    name: "BOOTSTRAP refused as already set up, naming another ledger, signed by K",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: ATTACKER,
        ordinal: 2,
      },
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-y"),
        signer: K,
        ordinal: 3,
        refused: true,
      },
    ],
    verdicts: none,
    without: none,
  },
  {
    // An earlier unsigned setup precludes the refused signature.
    name: "BOOTSTRAP refused as already set up, same drive and ledger, signed by the earlier key before its cutoff",
    steps: () => [
      { doc: "ws-x", action: bootstrapAction("app-1", "l-x"), ordinal: 2 },
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: OLD_K,
        ordinal: 3,
        refused: true,
      },
    ],
    verdicts: none,
    without: none,
  },
  {
    name: "BOOTSTRAP refused as already set up, same drive and ledger, signed by the earlier key after its cutoff",
    steps: () => [
      { doc: "ws-x", action: bootstrapAction("app-1", "l-x"), ordinal: 2 },
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: OLD_K,
        ordinal: 7,
        refused: true,
      },
    ],
    verdicts: none,
    without: none,
  },
  {
    // Hides only a document the signer could write before its BOOTSTRAP.
    name: "RETIRE_WORKSPACE refused before set up, signed by K",
    steps: () => [
      {
        doc: "ws-x",
        action: retireAction(),
        signer: K,
        ordinal: 2,
        refused: true,
      },
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: K,
        ordinal: 3,
      },
    ],
    verdicts: { "app-1": "unavailable:WORKSPACE_UNSAFE", "app-2": "none" },
    without: { "app-1": "found:ws-x", "app-2": "none" },
  },
  {
    name: "RETIRE_WORKSPACE refused as already retired, signed by K",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: K,
        ordinal: 2,
      },
      { doc: "ws-x", action: retireAction(), ordinal: 3 },
      {
        doc: "ws-x",
        action: retireAction(),
        signer: K,
        ordinal: 4,
        refused: true,
      },
    ],
    verdicts: { "app-1": "unavailable:WORKSPACE_UNSAFE", "app-2": "none" },
    without: { "app-1": "unavailable:INDEX_CATCHING_UP", "app-2": "none" },
  },
  {
    // Hides the workspace, as an accepted RETIRE by K at 3 would.
    name: "RETIRE_WORKSPACE refused for a reason over 1000 characters, signed by K",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: K,
        ordinal: 2,
      },
      {
        doc: "ws-x",
        action: retireAction("x".repeat(1001)),
        signer: K,
        ordinal: 3,
        refused: true,
      },
    ],
    verdicts: { "app-1": "unavailable:WORKSPACE_UNSAFE", "app-2": "none" },
    without: { "app-1": "found:ws-x", "app-2": "none" },
  },
  {
    name: "REANCHOR_WORKSPACE refused before set up (H-A), signed by the earlier key before its cutoff",
    steps: () => [
      {
        doc: "ws-f",
        action: reanchorAction("app-1", "l-f"),
        signer: OLD_K,
        ordinal: 2,
        refused: true,
      },
      {
        doc: "ws-f",
        action: bootstrapAction("app-1", "l-f", "2025-01-01T00:00:00Z"),
        signer: ATTACKER,
        ordinal: 6,
      },
      {
        doc: "ws-real",
        action: bootstrapAction("app-1", "l-r"),
        signer: K,
        ordinal: 10,
      },
    ],
    verdicts: { "app-1": "found:ws-real", "app-2": "none" },
    without: { "app-1": "found:ws-real", "app-2": "none" },
  },
  {
    // billing-api never accepts a retired workspace. As with a re-anchor
    // accepted before the retirement, an empty drive reads as catching up.
    name: "REANCHOR_WORKSPACE refused on a retired workspace, signed by the earlier key before its cutoff",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: ATTACKER,
        ordinal: 2,
      },
      { doc: "ws-x", action: retireAction(), ordinal: 3 },
      {
        doc: "ws-x",
        action: reanchorAction("app-1", "l-x"),
        signer: OLD_K,
        ordinal: 4,
        refused: true,
      },
    ],
    verdicts: { "app-1": "unavailable:INDEX_CATCHING_UP", "app-2": "none" },
    without: none,
  },
  {
    name: "REANCHOR_WORKSPACE refused for another ledger, signed by K",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: ATTACKER,
        ordinal: 2,
      },
      {
        doc: "ws-x",
        action: reanchorAction("app-1", "l-y"),
        signer: K,
        ordinal: 3,
        refused: true,
      },
    ],
    verdicts: none,
    without: none,
  },
  {
    name: "REANCHOR_WORKSPACE refused for another app drive, after a refused BOOTSTRAP naming that drive, signed by K",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: ATTACKER,
        ordinal: 2,
      },
      {
        doc: "ws-x",
        action: bootstrapAction("app-2", "l-y"),
        signer: OTHER,
        ordinal: 3,
        refused: true,
      },
      {
        doc: "ws-x",
        action: reanchorAction("app-2", "l-y"),
        signer: K,
        ordinal: 4,
        refused: true,
      },
    ],
    verdicts: none,
    without: none,
  },
  {
    // Only a writer the workspace's protection allows stores a deletion in
    // its stream; it forgets the workspace on every path.
    name: "DELETE_DOCUMENT stored with an error",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: K,
        ordinal: 2,
      },
      {
        doc: "ws-x",
        deletion: { error: "refused" },
        ordinal: 3,
        refused: true,
      },
    ],
    verdicts: { "app-1": "unavailable:INDEX_CATCHING_UP", "app-2": "none" },
    without: { "app-1": "found:ws-x", "app-2": "none" },
  },
  {
    name: "DELETE_DOCUMENT denied by authorization",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: K,
        ordinal: 2,
      },
      {
        doc: "ws-x",
        deletion: { deniedReason: "FORBIDDEN" },
        ordinal: 3,
        refused: true,
      },
    ],
    verdicts: { "app-1": "found:ws-x", "app-2": "none" },
    without: { "app-1": "found:ws-x", "app-2": "none" },
  },
  {
    name: "DELETE_DOCUMENT in another document's stream naming this one, with an error",
    steps: () => [
      {
        doc: "ws-x",
        action: bootstrapAction("app-1", "l-x"),
        signer: K,
        ordinal: 2,
      },
      {
        doc: "ws-y",
        deletion: { names: "ws-x", error: "refused" },
        ordinal: 3,
        refused: true,
      },
    ],
    verdicts: { "app-1": "found:ws-x", "app-2": "none" },
    without: { "app-1": "found:ws-x", "app-2": "none" },
  },
];

describe("replay equivalence: every refused shape, live with `error` and after clear() and a replay without it", () => {
  it.each(SHAPES)("$name", async ({ steps, verdicts, without }) => {
    const index = await boot(TRUST(), cutoffs([OLD_K, 5]));
    const plan = steps();
    const { documents, live } = await history(plan);
    await index.onOperations(live);
    const liveView = await snapshot(documents);
    await index.clear();
    await index.onOperations(withoutError(live));
    // Lookups, audit rows, the sweep's drives and billing-api's decision.
    expect(await snapshot(documents)).toEqual(liveView);
    expect(liveView.verdicts).toEqual(verdicts);
    // For the record: the decision had the refused operation never been
    // stored (ADR 0019 explains each difference).
    await index.clear();
    await index.onOperations(
      withoutError(live.filter((_, position) => !plan[position].refused)),
    );
    expect((await snapshot(documents)).verdicts).toEqual(without);
  });
});
