import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { IProcessorHostModule } from "@powerhousedao/reactor-browser";
import type {
  IRelationalDb,
  ProcessorHostInfo,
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
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BillingWorkspaceV1 } from "../../document-models/billing-workspace/index.js";
import {
  billingIndexFactoryBuilder,
  createBillingIndexFactoryBuilder,
  type LoadTrustedDids,
} from "./factory.js";
import { down } from "./migrations.js";
import {
  BillingIndex,
  type KeyRotation,
  type WorkspaceCandidate,
} from "./processor.js";
import type { DB } from "./schema.js";
import { makeSigner, signFor, signLegacy } from "./test-signers.js";

const ADMIN = "0xadba000000000000000000000000000000000001";

let K: RenownCryptoSigner; // the billing signing key
let OLD_K: RenownCryptoSigner; // a rotated-out billing key
let NEW_K: RenownCryptoSigner; // the key after K, in a second rotation
let HOST: RenownCryptoSigner; // the Switchboard key: signs every generic write
let ATTACKER: RenownCryptoSigner; // a member's own key

beforeAll(async () => {
  [K, OLD_K, NEW_K, HOST, ATTACKER] = await Promise.all([
    makeSigner("billing-api"),
    makeSigner("billing-api"),
    makeSigner("billing-api"),
    makeSigner("switchboard"),
    makeSigner("connect"),
  ]);
});

// Each test starts an in-memory PGlite database, which can take several
// seconds on a busy machine; match the billing-api project's 20 s.
vi.setConfig({ testTimeout: 20_000 });

let db: IRelationalDb | undefined;

afterEach(async () => {
  await db?.destroy();
  db = undefined;
});

const hostInfo = (): ProcessorHostInfo => ({
  key: HOST.app.key,
  address: ADMIN,
  requiresPerson: true,
});

// Builds the processor through its factory, as Switchboard does.
async function createIndex(
  options: {
    trusted?: LoadTrustedDids;
    /** The operator's rotation record (ADR 0019); none by default. */
    rotation?: KeyRotation;
    database?: IRelationalDb;
    host?: ProcessorHostInfo | null;
  } = {},
) {
  db = options.database ?? createTestRelationalDb();
  const database = db;
  const module = {
    relationalDb: database,
    processorApp: "switchboard",
    host: options.host === null ? undefined : (options.host ?? hostInfo()),
  } as unknown as IProcessorHostModule;
  const builder = createBillingIndexFactoryBuilder(
    options.trusted ?? (() => Promise.resolve([K.app.key])),
    () => Promise.resolve(options.rotation ?? {}),
  );
  const factory = await builder(module);
  const records = await factory({ id: "app-drive-header" } as PHDocumentHeader);
  const record = records[0];
  const processor = record.processor as BillingIndex;
  const lookup = (appDriveId: string) =>
    BillingIndex.findWorkspaceCandidates(database, appDriveId);
  return { processor, record, lookup };
}

/** An operation of a billing/workspace document carrying `action`. */
function delivered(
  documentId: string,
  action: Action,
  options: {
    index?: number;
    error?: string;
    branch?: string;
    ordinal?: number;
  } = {},
): OperationWithContext {
  const entry = testOperation({
    documentId,
    documentType: "billing/workspace",
    type: action.type,
    input: action.input,
    index: options.index ?? 0,
  });
  entry.operation.action = action;
  if (options.branch) entry.context.branch = options.branch;
  if (options.ordinal !== undefined) entry.context.ordinal = options.ordinal;
  if (options.error !== undefined) entry.operation.error = options.error;
  return entry;
}

function bootstrapAction(
  overrides: { appDriveId?: string; ledgerDriveId?: string; at?: string } = {},
  documentId = "ws-1",
) {
  return BillingWorkspaceV1.actions.bootstrap({
    appDriveId: overrides.appDriveId ?? "app-1",
    ledgerDriveId: overrides.ledgerDriveId ?? `ledger-of-${documentId}`,
    name: "Acme",
    admin: { address: ADMIN, name: "Ada" },
    actor: ADMIN,
    at: overrides.at ?? "2026-12-15T10:00:00.000Z",
  });
}

/** A BOOTSTRAP for `documentId`, signed by `signer` for that document. */
async function bootstrap(
  documentId: string,
  options: {
    signer?: RenownCryptoSigner;
    appDriveId?: string;
    at?: string;
    index?: number;
    error?: string;
    ordinal?: number;
  } = {},
) {
  const action = await signFor(
    bootstrapAction(options, documentId),
    documentId,
    options.signer ?? K,
  );
  return delivered(documentId, action, options);
}

async function retire(
  documentId: string,
  signer: RenownCryptoSigner = K,
  index = 1,
  ordinal?: number,
) {
  const action = await signFor(
    BillingWorkspaceV1.actions.retireWorkspace({
      reason: "duplicate bootstrap",
      actor: ADMIN,
      at: "2026-12-15T10:05:00.000Z",
    }),
    documentId,
    signer,
  );
  return delivered(documentId, action, { index, ordinal });
}

/** A REANCHOR_WORKSPACE for `documentId` (ADR 0019), signed for that document. */
async function reanchor(
  documentId: string,
  options: {
    signer?: RenownCryptoSigner;
    appDriveId?: string;
    ledgerDriveId?: string;
    index?: number;
    error?: string;
    ordinal?: number;
  } = {},
) {
  const action = await signFor(
    BillingWorkspaceV1.actions.reanchorWorkspace({
      appDriveId: options.appDriveId ?? "app-1",
      ledgerDriveId: options.ledgerDriveId ?? `ledger-of-${documentId}`,
      actor: ADMIN,
      at: "2026-12-16T10:00:00.000Z",
    }),
    documentId,
    options.signer ?? K,
  );
  return delivered(documentId, action, {
    index: options.index ?? 1,
    ordinal: options.ordinal,
    error: options.error,
  });
}

function deletion(
  type: "DELETE_DOCUMENT" | "PURGE_DOCUMENT",
  id: string,
  options: { error?: string; deniedReason?: string; names?: string } = {},
) {
  const entry = testOperation({
    documentId: id,
    documentType: "billing/workspace",
    type,
    scope: "document",
    index: 5,
    ...(options.names !== undefined && {
      input: { documentId: options.names },
    }),
  });
  if (options.error !== undefined) entry.operation.error = options.error;
  if (options.deniedReason !== undefined) {
    entry.operation.deniedReason = options.deniedReason;
  }
  return entry;
}

const candidate = (
  workspaceDocumentId: string,
  overrides: Partial<WorkspaceCandidate> = {},
): WorkspaceCandidate => ({
  workspaceDocumentId,
  ledgerDriveId: `ledger-of-${workspaceDocumentId}`,
  bootstrappedAt: "2026-12-15T10:00:00.000Z",
  ordinal: 1,
  retired: false,
  ...overrides,
});

const found = (...candidates: WorkspaceCandidate[]) => ({
  available: true,
  candidates,
});

const SIGNER_MISSING = { available: false, reason: "SIGNER_MISSING" };

/** The operator's cutoffs (ADR 0019): the last ordinal each earlier key anchors. */
const cutoffs = (...entries: [RenownCryptoSigner, number][]): KeyRotation => ({
  cutoffs: Object.fromEntries(
    entries.map(([signer, ordinal]) => [signer.app.key, ordinal]),
  ),
});

describe("BillingIndex factory", () => {
  it("receives billing/workspace operations, global and document scopes, replaying operations only", async () => {
    const { record } = await createIndex();
    expect(record.filter).toEqual({
      branch: ["main"],
      documentId: ["*"],
      documentType: ["billing/workspace"],
      scope: ["global", "document"],
    });
    expect(record.replayState).toBe("operations");
  });

  /** The records of each drive's processor, as one load of the package makes them. */
  async function loadFor(drives: string[], database: IRelationalDb) {
    const factory = await createBillingIndexFactoryBuilder(
      () => Promise.resolve([K.app.key]),
      () => Promise.resolve({}),
    )({
      relationalDb: database,
      processorApp: "switchboard",
      host: hostInfo(),
    } as unknown as IProcessorHostModule);
    return Promise.all(
      drives.map(async (id) => (await factory({ id } as PHDocumentHeader))[0]),
    );
  }

  it("lets one drive's processor replay the log, and sets the tables up once", async () => {
    db = createTestRelationalDb();
    const open = vi.spyOn(db, "createNamespace");
    const records = await loadFor(["d1", "d2", "d3"], db);
    expect(records.map((record) => record.startFrom)).toEqual([
      "beginning",
      "current",
      "current",
    ]);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("indexes the same whichever drive's processor receives an operation", async () => {
    db = createTestRelationalDb();
    const [replaying, present] = await loadFor(["d1", "d2"], db);
    const old = await bootstrap("ws-1", { ordinal: 1 });
    const fresh = await bootstrap("ws-2", { appDriveId: "app-2", ordinal: 2 });
    await present.processor.onOperations([fresh]);
    await replaying.processor.onOperations([old, fresh]);
    expect(await BillingIndex.findWorkspaceCandidates(db, "app-1")).toEqual(
      found(candidate("ws-1", { ordinal: 1 })),
    );
    expect(await BillingIndex.findWorkspaceCandidates(db, "app-2")).toEqual(
      found(candidate("ws-2", { ordinal: 2 })),
    );
  });

  it("refuses to clear where the host would not replay the history, and drops nothing", async () => {
    db = createTestRelationalDb();
    const [replaying, present] = await loadFor(["d1", "d2"], db);
    await replaying.processor.onOperations([await bootstrap("ws-1")]);
    await expect(present.processor.clear?.()).rejects.toThrow(/drive d1/);
    expect(await BillingIndex.findWorkspaceCandidates(db, "app-1")).toEqual(
      found(candidate("ws-1")),
    );
    await replaying.processor.clear?.();
    expect(await BillingIndex.findWorkspaceCandidates(db, "app-1")).toEqual(
      found(),
    );
  });

  it("tries again for the next drive when the tables could not be set up", async () => {
    db = createTestRelationalDb();
    vi.spyOn(db, "createNamespace").mockRejectedValueOnce(new Error("busy"));
    const factory = await createBillingIndexFactoryBuilder(
      () => Promise.resolve([K.app.key]),
      () => Promise.resolve({}),
    )({
      relationalDb: db,
      host: hostInfo(),
    } as unknown as IProcessorHostModule);
    await expect(factory({ id: "d1" } as PHDocumentHeader)).rejects.toThrow(
      "busy",
    );
    const [record] = await factory({ id: "d2" } as PHDocumentHeader);
    expect(record.startFrom).toBe("beginning");
  });

  it("shares one namespace across drives", () => {
    expect(BillingIndex.getNamespace("drive-a")).toBe(
      BillingIndex.getNamespace("drive-b"),
    );
  });

  it("passes the host key's did to the loader, so K can't be the host key", async () => {
    let seen: string | undefined;
    await createIndex({
      trusted: (hostDid) => {
        seen = hostDid;
        return Promise.resolve([K.app.key]);
      },
    });
    expect(seen).toBe(HOST.app.key);
  });
});

describe("BillingIndex trust rule (design 07 A12)", () => {
  it("indexes a BOOTSTRAP that K signed", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([await bootstrap("ws-1")]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-1")));
  });

  it("ignores the exact attack: a generic write the host signed, at 1970, for the victim's app drive", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([
      await bootstrap("ws-forged", {
        signer: HOST,
        at: "1970-01-01T00:00:00.000Z",
      }),
      await bootstrap("ws-1"),
    ]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-1")));
  });

  it("ignores an unsigned BOOTSTRAP", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([delivered("ws-1", bootstrapAction())]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("ignores a BOOTSTRAP signed by a member's own key", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([
      await bootstrap("ws-1", { signer: ATTACKER }),
    ]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("ignores K's did with a broken signature", async () => {
    const { processor, lookup } = await createIndex();
    const entry = await bootstrap("ws-1");
    const tuple = entry.operation.action.context!.signer!.signatures[0];
    const last = tuple[4];
    tuple[4] = last.slice(0, -1) + (last.endsWith("0") ? "1" : "0");
    await processor.onOperations([entry]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("ignores K's did with a legacy tuple, which binds no document", async () => {
    const { processor, lookup } = await createIndex();
    const action = await signLegacy(bootstrapAction(), K);
    await processor.onOperations([delivered("ws-1", action)]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("ignores a forged signer that claims K's did without K's key", async () => {
    const { processor, lookup } = await createIndex();
    const entry = await bootstrap("ws-1", { signer: ATTACKER });
    const signer = entry.operation.action.context!.signer!;
    signer.app.key = K.app.key;
    signer.signatures[0][1] = K.app.key;
    await processor.onOperations([entry]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("ignores a K-signed BOOTSTRAP copied onto another document", async () => {
    const { processor, lookup } = await createIndex();
    const real = await bootstrap("ws-1");
    const copied = delivered("ws-copy", real.operation.action);
    await processor.onOperations([copied]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("ignores a K-signed BOOTSTRAP delivered on another branch", async () => {
    const { processor, lookup } = await createIndex();
    const real = await bootstrap("ws-1");
    await processor.onOperations([
      delivered("ws-1", real.operation.action, { branch: "draft" }),
    ]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("keeps a refused BOOTSTRAP live exactly as replayed without its error: billing-api decides on the document", async () => {
    // The operation index stores no `error`, so a replay can't tell (A12).
    // The index never reads it, so live and replay agree (review 31b).
    const { processor, lookup } = await createIndex();
    await processor.onOperations([
      await bootstrap("ws-1", { error: "INVALID_INPUT: no name" }),
    ]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-1")));
    await processor.clear();
    await processor.onOperations([await bootstrap("ws-1")]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-1")));
  });

  it("skips a K-signed BOOTSTRAP with malformed input instead of failing", async () => {
    const { processor, lookup } = await createIndex();
    const action = await signFor(
      { ...bootstrapAction(), input: { appDriveId: 42, at: "not a date" } },
      "ws-1",
      K,
    );
    await expect(
      processor.onOperations([delivered("ws-1", action)]),
    ).resolves.toBeUndefined();
    expect(await lookup("app-1")).toEqual(found());
  });

  it("without K reports SIGNER_MISSING, and counts what it saw once K appears (07c SL5)", async () => {
    const { processor, lookup } = await createIndex({
      trusted: () => Promise.reject(new Error("no key")),
    });
    await processor.onOperations([
      await bootstrap("ws-1"),
      await retire("ws-1", K, 1, 2),
      await bootstrap("ws-2", { ordinal: 3 }),
    ]);
    expect(await lookup("app-1")).toEqual({
      available: false,
      reason: "SIGNER_MISSING",
    });
    // The operator sets K and restarts: no replay is needed.
    const withK = await createIndex({ database: db });
    expect(await withK.lookup("app-1")).toEqual(
      found(
        candidate("ws-1", { retired: true }),
        candidate("ws-2", { ordinal: 3 }),
      ),
    );
  });

  it("counts a did's earlier operations once it is listed as trusted (07c SL5)", async () => {
    const first = await createIndex();
    await first.processor.onOperations([
      await bootstrap("ws-old", { signer: OLD_K }),
    ]);
    expect(await first.lookup("app-1")).toEqual(found());
    const listed = await createIndex({
      database: db,
      trusted: () => Promise.resolve([K.app.key, OLD_K.app.key]),
      rotation: cutoffs([OLD_K, 1]),
    });
    expect(await listed.lookup("app-1")).toEqual(found(candidate("ws-old")));
  });

  it("reports an index that was never set up", async () => {
    db = createTestRelationalDb();
    expect(await BillingIndex.findWorkspaceCandidates(db, "app-1")).toEqual({
      available: false,
      reason: "INDEX_NOT_READY",
    });
  });

  it("keeps counting what a did from BILLING_SIGNER_PREVIOUS_DIDS anchored before the rotation", async () => {
    const before = await createIndex({
      trusted: () => Promise.resolve([OLD_K.app.key]),
    });
    await before.processor.onOperations([
      await bootstrap("ws-old", { signer: OLD_K }),
    ]);
    const rotated = await createIndex({
      database: db,
      trusted: () => Promise.resolve([K.app.key, OLD_K.app.key]),
      rotation: cutoffs([OLD_K, 1]),
    });
    expect(await rotated.lookup("app-1")).toEqual(found(candidate("ws-old")));
  });

  it("stops answering rows of a did that is no longer trusted", async () => {
    const first = await createIndex({
      trusted: () => Promise.resolve([OLD_K.app.key]),
    });
    await first.processor.onOperations([
      await bootstrap("ws-old", { signer: OLD_K }),
    ]);
    const database = db!;
    const rotated = await createIndex({ database });
    expect(await rotated.lookup("app-1")).toEqual(found());
  });

  it("refuses on a replica whose trusted set differs from the shared table until they agree (16 H8)", async () => {
    // Two replicas share one read-model store. The rotated one starts last.
    const old = await createIndex({
      trusted: () => Promise.resolve([K.app.key]),
    });
    await old.processor.onOperations([await bootstrap("ws-1")]);
    const database = db!;
    await createIndex({
      database,
      trusted: () => Promise.resolve([K.app.key, OLD_K.app.key]),
    });
    const lookupAs = (expected: string[]) =>
      BillingIndex.findWorkspaceCandidates(database, "app-1", expected);
    // The replica still on the old configuration refuses every organization.
    expect(await lookupAs([K.app.key])).toEqual({
      available: false,
      reason: "SIGNER_MISSING",
    });
    expect(await lookupAs([K.app.key, OLD_K.app.key])).toEqual(
      found(candidate("ws-1")),
    );
    // So the runbook says to restart every replica together.
    const runbook = readFileSync(
      fileURLToPath(new URL("../../BILLING-OPERATOR.md", import.meta.url)),
      "utf8",
    );
    const rotation = runbook.slice(
      runbook.indexOf("### Rotate the billing key"),
      runbook.indexOf("### Respond to a billing key leak"),
    );
    expect(rotation).toContain("Restart every replica together");
    expect(rotation).toContain("same `BILLING_SIGNER_PREVIOUS_DIDS`");
  });
});

describe("BillingIndex key rotation and re-anchor (ADR 0019)", () => {
  const trust =
    (...signers: RenownCryptoSigner[]): LoadTrustedDids =>
    () =>
      Promise.resolve(signers.map((s) => s.app.key));
  /** Restarts the index on the same database with a new trust set. */
  const restart = (signers: RenownCryptoSigner[], rotation?: KeyRotation) =>
    createIndex({ database: db, trusted: trust(...signers), rotation });
  const lookupAs = (expected: RenownCryptoSigner[], appDriveId = "app-1") =>
    BillingIndex.findWorkspaceCandidates(
      db!,
      appDriveId,
      expected.map((s) => s.app.key),
    );

  /**
   * OLD_K bootstraps ws-old at ordinal 1, then the operator rotates to K
   * and records OLD_K's cutoff: 1.
   */
  async function rotatedOrganization() {
    const before = await createIndex({ trusted: trust(OLD_K) });
    await before.processor.onOperations([
      await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
    ]);
    return restart([K, OLD_K], cutoffs([OLD_K, 1]));
  }

  it("never counts a BOOTSTRAP a previous key signs after its cutoff, for any app drive", async () => {
    const { processor, lookup } = await rotatedOrganization();
    await processor.onOperations([
      await bootstrap("ws-late", { signer: OLD_K, ordinal: 2 }),
      await bootstrap("ws-new-org", {
        signer: OLD_K,
        appDriveId: "app-2",
        ordinal: 3,
      }),
    ]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-old")));
    expect(await lookup("app-2")).toEqual(found());
    // The current key still bootstraps new organizations.
    await processor.onOperations([
      await bootstrap("ws-k", { appDriveId: "app-2", ordinal: 4 }),
    ]);
    expect(await lookup("app-2")).toEqual(
      found(candidate("ws-k", { ordinal: 4 })),
    );
  });

  it("anchors nothing with a did listed without a cutoff, and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { processor, lookup } = await createIndex({
        trusted: trust(K, OLD_K),
      });
      await processor.onOperations([
        await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
      ]);
      expect(await lookup("app-1")).toEqual(found());
      const logged = warn.mock.calls.map((call) => String(call[0]));
      expect(logged).toEqual([
        expect.stringContaining(`SIGNER_CUTOFF_MISSING: ${OLD_K.app.key}`),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("records a key that leaves without being listed, so it can never be current again by mistake", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const before = await createIndex({ trusted: trust(OLD_K) });
      await before.processor.onOperations([
        await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
      ]);
      const dropped = await restart([K]);
      // While nobody trusts it, the leaked key signs another BOOTSTRAP.
      await dropped.processor.onOperations([
        await bootstrap("ws-late", { signer: OLD_K, ordinal: 2 }),
      ]);
      // An old configuration with OLD_K current changes nothing.
      await restart([OLD_K]);
      expect(await lookupAs([OLD_K])).toEqual(SIGNER_MISSING);
      expect(await lookupAs([K])).toEqual(found());
      // Listing it with its cutoff counts only what it anchored before.
      const listed = await restart([K, OLD_K], cutoffs([OLD_K, 1]));
      expect(await listed.lookup("app-1")).toEqual(found(candidate("ws-old")));
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps the rotation cutoff through clear() and a replay", async () => {
    const { processor, lookup } = await rotatedOrganization();
    const history = [
      await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
      await bootstrap("ws-late", { signer: OLD_K, ordinal: 2 }),
    ];
    await processor.onOperations(history.slice(1));
    const before = await lookup("app-1");
    expect(before).toEqual(found(candidate("ws-old")));
    await processor.clear();
    await processor.onOperations(history);
    expect(await lookup("app-1")).toEqual(before);
  });

  it("keeps the operator's cutoff when the read model is rebuilt from nothing", async () => {
    const { processor, lookup } = await createIndex({
      trusted: trust(K, OLD_K),
      rotation: cutoffs([OLD_K, 1]),
    });
    await processor.onOperations([
      await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
      await bootstrap("ws-ignored", { signer: ATTACKER, ordinal: 2 }),
      await bootstrap("ws-late", { signer: OLD_K, ordinal: 3 }),
    ]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-old")));
  });

  it("counts a re-anchor signed by the current key: the workspace keeps its place after the previous key is dropped", async () => {
    const { processor, lookup } = await rotatedOrganization();
    await processor.onOperations([
      await bootstrap("ws-k", { ordinal: 2 }),
      await reanchor("ws-old", { ordinal: 3 }),
    ]);
    // The BOOTSTRAP's ordinal still orders it: the earliest workspace wins.
    const expected = found(
      candidate("ws-old"),
      candidate("ws-k", { ordinal: 2 }),
    );
    expect(await lookup("app-1")).toEqual(expected);
    const dropped = await restart([K]);
    expect(await dropped.lookup("app-1")).toEqual(expected);
  });

  it("ignores a re-anchor signed by anything but the current key", async () => {
    const { processor } = await rotatedOrganization();
    await processor.onOperations([
      // The rotated-out key, after the rotation.
      await reanchor("ws-old", { signer: OLD_K, ordinal: 2 }),
      await reanchor("ws-old", { signer: HOST, ordinal: 3 }),
      await reanchor("ws-old", { signer: ATTACKER, ordinal: 4 }),
    ]);
    // K's did with a forged signature.
    const forged = await reanchor("ws-old", { signer: ATTACKER, ordinal: 5 });
    const signer = forged.operation.action.context!.signer!;
    signer.app.key = K.app.key;
    signer.signatures[0][1] = K.app.key;
    // A K-signed re-anchor of another document, copied onto ws-old.
    const other = await reanchor("ws-other");
    await processor.onOperations([
      forged,
      delivered("ws-old", other.operation.action, { ordinal: 6 }),
      // (A re-anchor the reducer refused counts as if accepted: see
      // review-31b.test.ts.) While still listed, the rotated-out key
      // bootstraps and re-anchors a new workspace after its cutoff.
      await bootstrap("ws-late", { signer: OLD_K, ordinal: 8 }),
      await reanchor("ws-late", { signer: OLD_K, ordinal: 9 }),
    ]);
    expect(await lookupAs([K, OLD_K])).toEqual(found(candidate("ws-old")));
    const dropped = await restart([K]);
    expect(await dropped.lookup("app-1")).toEqual(found());
    expect(await BillingIndex.anchoredBy(db!, "ws-old", K.app.key)).toBe(false);
  });

  it("ignores a K-signed re-anchor that names another app drive or ledger, even replayed without its error", async () => {
    const { processor } = await rotatedOrganization();
    await processor.onOperations([
      await reanchor("ws-old", { appDriveId: "app-2", ordinal: 2 }),
      await reanchor("ws-old", { ledgerDriveId: "ledger-x", ordinal: 3 }),
    ]);
    const dropped = await restart([K]);
    expect(await dropped.lookup("app-1")).toEqual(found());
    expect(await dropped.lookup("app-2")).toEqual(found());
    expect(await BillingIndex.anchoredBy(db!, "ws-old", K.app.key)).toBe(false);
  });

  it("deduplicates a re-anchor delivery but audits a distinct later ordinal", async () => {
    const { processor } = await rotatedOrganization();
    const op = await reanchor("ws-old", { ordinal: 2 });
    await processor.onOperations([op, op]);
    await processor.onOperations([
      delivered("ws-old", op.operation.action, { ordinal: 9 }),
    ]);
    const rows = await BillingIndex.query("BillingIndex", db!)
      .selectFrom("billing_reanchors")
      .selectAll()
      .orderBy("ordinal")
      .execute();
    expect(rows.map((row) => Number(row.ordinal))).toEqual([2, 9]);
  });

  it("keeps a re-anchor made under a key that is later rotated out itself (OLD_K, then K, then NEW_K)", async () => {
    const { processor } = await rotatedOrganization();
    await processor.onOperations([await reanchor("ws-old", { ordinal: 2 })]);
    const second = await restart([NEW_K, K], cutoffs([K, 2]));
    await second.processor.onOperations([
      // K, now previous, re-anchors after its own rotation: ignored.
      await bootstrap("ws-late", { signer: K, ordinal: 3 }),
      await reanchor("ws-late", { signer: K, ordinal: 4 }),
    ]);
    expect(await second.lookup("app-1")).toEqual(found(candidate("ws-old")));
  });

  it("refuses on a replica that agrees on the dids but not on which one is current", async () => {
    await rotatedOrganization();
    expect(await lookupAs([OLD_K, K])).toEqual(SIGNER_MISSING);
    expect(await lookupAs([K, OLD_K])).toEqual(found(candidate("ws-old")));
  });

  it("forgets a deleted workspace's re-anchor", async () => {
    const { processor } = await rotatedOrganization();
    await processor.onOperations([await reanchor("ws-old", { ordinal: 2 })]);
    expect(await BillingIndex.anchoredBy(db!, "ws-old", K.app.key)).toBe(true);
    await processor.onOperations([deletion("DELETE_DOCUMENT", "ws-old")]);
    expect(await BillingIndex.anchoredBy(db!, "ws-old", K.app.key)).toBe(false);
  });

  it("says whether a workspace is anchored to a key, by BOOTSTRAP or re-anchor", async () => {
    const { processor } = await rotatedOrganization();
    await processor.onOperations([await bootstrap("ws-k", { ordinal: 2 })]);
    expect(await BillingIndex.anchoredBy(db!, "ws-k", K.app.key)).toBe(true);
    expect(await BillingIndex.anchoredBy(db!, "ws-old", K.app.key)).toBe(false);
    expect(await BillingIndex.anchoredBy(db!, "ws-old", OLD_K.app.key)).toBe(
      true,
    );
    expect(await BillingIndex.anchoredBy(db!, "ws-none", K.app.key)).toBe(
      false,
    );
    // The operator sees who signed a workspace's BOOTSTRAP, and when.
    expect(await BillingIndex.bootstrapsOf(db!, "ws-old")).toEqual([
      { signerDid: OLD_K.app.key, ordinal: 1 },
    ]);
    expect(await BillingIndex.bootstrapsOf(db!, "ws-none")).toEqual([]);
  });

  describe("security review 31 (ticket 31b)", () => {
    /** Captures the index's warnings for one test. */
    function captureWarnings() {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      return {
        lines: () => warn.mock.calls.map((call) => String(call[0])),
        restore: () => warn.mockRestore(),
      };
    }

    it("H1, POC-A: a boot with the old key as current trusts nothing and changes nothing, so its later forgeries never count", async () => {
      const warnings = captureWarnings();
      try {
        const { processor } = await rotatedOrganization();
        // The leaked OLD_K forges an organization long after the rotation.
        await processor.onOperations([
          await bootstrap("ws-forged", {
            signer: OLD_K,
            appDriveId: "app-2",
            ordinal: 50,
          }),
        ]);
        expect(await lookupAs([K, OLD_K], "app-2")).toEqual(found());
        // A stale replica, a restored secret or a rollback boots once with
        // OLD_K current, without any new operation.
        await restart([OLD_K, K]);
        expect(warnings.lines()).toContainEqual(
          expect.stringContaining(`SIGNER_ROTATED_OUT: ${OLD_K.app.key}`),
        );
        // It trusts nothing, and the shared store still trusts K: the stale
        // replica cannot freeze the real current key.
        expect(await lookupAs([OLD_K, K])).toEqual(SIGNER_MISSING);
        expect(await lookupAs([K, OLD_K])).toEqual(found(candidate("ws-old")));
        // Back to the intended configuration: the forgery still counts for
        // nothing.
        await restart([K, OLD_K], cutoffs([OLD_K, 1]));
        expect(await lookupAs([K, OLD_K], "app-2")).toEqual(found());
        expect(await lookupAs([K, OLD_K])).toEqual(found(candidate("ws-old")));
      } finally {
        warnings.restore();
      }
    });

    it("H1: a stale replica with only the old key never freezes the current key", async () => {
      const warnings = captureWarnings();
      try {
        const { processor } = await rotatedOrganization();
        await processor.onOperations([
          await bootstrap("ws-k", { appDriveId: "app-2", ordinal: 2 }),
        ]);
        await restart([OLD_K]);
        // The healthy replicas keep answering on the shared store.
        expect(await lookupAs([K, OLD_K], "app-2")).toEqual(
          found(candidate("ws-k", { ordinal: 2 })),
        );
        // The healthy replicas restart: K is still current, without limit.
        await restart([K, OLD_K], cutoffs([OLD_K, 1]));
        await processor.onOperations([
          await bootstrap("ws-k2", { appDriveId: "app-3", ordinal: 9 }),
        ]);
        expect(await lookupAs([K, OLD_K], "app-2")).toEqual(
          found(candidate("ws-k", { ordinal: 2 })),
        );
        expect(await lookupAs([K, OLD_K], "app-3")).toEqual(
          found(candidate("ws-k2", { ordinal: 9 })),
        );
      } finally {
        warnings.restore();
      }
    });

    it("H1: answers SIGNER_MISSING when the stored current key was rotated out, as after two replicas race", async () => {
      await rotatedOrganization();
      // Replica B (old configuration) wrote the trust set after replica A
      // recorded OLD_K as rotated out.
      const store = await db!.createNamespace<DB>(
        BillingIndex.getNamespace("x"),
      );
      await store
        .deleteFrom("billing_index_signer_cutoff")
        .where("did", "=", OLD_K.app.key)
        .execute();
      await store
        .insertInto("billing_index_signer_cutoff")
        .values({ did: K.app.key, cutoff_ordinal: 0 })
        .execute();
      expect(await lookupAs([OLD_K, K])).toEqual(SIGNER_MISSING);
      expect(await BillingIndex.findWorkspaceCandidates(db!, "app-1")).toEqual(
        SIGNER_MISSING,
      );
    });

    it("H1: reinstating a rotated-out key is explicit and keeps its cutoff as a floor, also after it is rotated out again", async () => {
      const warnings = captureWarnings();
      try {
        const { processor } = await rotatedOrganization();
        await processor.onOperations([
          await bootstrap("ws-forged", {
            signer: OLD_K,
            appDriveId: "app-2",
            ordinal: 50,
          }),
        ]);
        // Reinstating below the cutoff is refused.
        await restart([OLD_K, K], {
          ...cutoffs([K, 55]),
          reinstate: { did: OLD_K.app.key, from: 0 },
        });
        expect(await lookupAs([OLD_K, K])).toEqual(SIGNER_MISSING);
        // The operator reinstates OLD_K above every ordinal stored so far.
        const back = await restart([OLD_K, K], {
          ...cutoffs([K, 55]),
          reinstate: { did: OLD_K.app.key, from: 60 },
        });
        await back.processor.onOperations([
          await bootstrap("ws-again", {
            signer: OLD_K,
            appDriveId: "app-3",
            ordinal: 70,
          }),
        ]);
        expect(await lookupAs([OLD_K, K])).toEqual(found(candidate("ws-old")));
        expect(await lookupAs([OLD_K, K], "app-2")).toEqual(found());
        expect(await lookupAs([OLD_K, K], "app-3")).toEqual(
          found(candidate("ws-again", { ordinal: 70 })),
        );
        // A restart with the same configuration keeps it.
        await restart([OLD_K, K], {
          ...cutoffs([K, 55]),
          reinstate: { did: OLD_K.app.key, from: 60 },
        });
        expect(await lookupAs([OLD_K, K], "app-3")).toHaveProperty(
          "available",
          true,
        );
        // Rotated out again: the forgery between the first cutoff and the
        // reinstatement never counts.
        await restart([NEW_K, OLD_K], cutoffs([OLD_K, 80]));
        expect(await lookupAs([NEW_K, OLD_K], "app-2")).toEqual(found());
        expect(await lookupAs([NEW_K, OLD_K], "app-3")).toEqual(
          found(candidate("ws-again", { ordinal: 70 })),
        );
        // The old reinstating configuration, booted again, changes nothing.
        await restart([OLD_K, K], {
          ...cutoffs([K, 55]),
          reinstate: { did: OLD_K.app.key, from: 60 },
        });
        expect(await lookupAs([OLD_K, K])).toEqual(SIGNER_MISSING);
        expect(await lookupAs([NEW_K, OLD_K], "app-3")).toEqual(
          found(candidate("ws-again", { ordinal: 70 })),
        );
      } finally {
        warnings.restore();
      }
    });

    it("M1, POC-B: no lookup bypasses an intact cutoff", async () => {
      const { processor } = await rotatedOrganization();
      await processor.onOperations([
        await bootstrap("ws-forged", {
          signer: OLD_K,
          appDriveId: "app-2",
          ordinal: 50,
        }),
      ]);
      // The reviewer's PoC asked for `includeRotated`; that option is gone.
      const lookup = BillingIndex.findWorkspaceCandidates.bind(
        BillingIndex,
      ) as (
        ...args: unknown[]
      ) => ReturnType<typeof BillingIndex.findWorkspaceCandidates>;
      expect(
        await lookup(db!, "app-2", [K.app.key, OLD_K.app.key], {
          includeRotated: true,
        }),
      ).toEqual(found());
    });

    it("M2: a BOOTSTRAP made before the rotation counts even when the index processes it afterwards", async () => {
      // The index lags (or was errored): it has not processed ws-old yet.
      await createIndex({ trusted: trust(OLD_K) });
      const { processor, lookup } = await restart(
        [K, OLD_K],
        cutoffs([OLD_K, 3]),
      );
      await processor.onOperations([
        await bootstrap("ws-old", { signer: OLD_K, ordinal: 3 }),
        await bootstrap("ws-forged", {
          signer: OLD_K,
          appDriveId: "app-2",
          ordinal: 4,
        }),
      ]);
      expect(await lookup("app-1")).toEqual(
        found(candidate("ws-old", { ordinal: 3 })),
      );
      expect(await lookup("app-2")).toEqual(found());
    });

    it("L1: a crash inside clear() loses no rotation record", async () => {
      const warnings = captureWarnings();
      try {
        const { processor } = await rotatedOrganization();
        const history = [
          await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
          await bootstrap("ws-forged", {
            signer: OLD_K,
            appDriveId: "app-2",
            ordinal: 50,
          }),
        ];
        await processor.onOperations(history.slice(1));
        // The process dies after the drop, before the tables are set up again.
        processor.initAndUpgrade = () => Promise.reject(new Error("killed"));
        await expect(processor.clear()).rejects.toThrow("killed");
        // A stale configuration boots next: OLD_K is still rotated out.
        const stale = await restart([OLD_K]);
        await stale.processor.onOperations(history);
        expect(await lookupAs([OLD_K], "app-2")).toEqual(SIGNER_MISSING);
        // The intended configuration comes back with nothing lost.
        const healthy = await restart([K, OLD_K], cutoffs([OLD_K, 1]));
        await healthy.processor.onOperations(history);
        expect(await lookupAs([K, OLD_K])).toEqual(found(candidate("ws-old")));
        expect(await lookupAs([K, OLD_K], "app-2")).toEqual(found());
      } finally {
        warnings.restore();
      }
    });

    it("L2: a processor set up during clear() cannot zero the cutoffs", async () => {
      const { processor, lookup } = await rotatedOrganization();
      const history = [
        await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
      ];
      const reinit = processor.initAndUpgrade.bind(processor);
      processor.initAndUpgrade = async () => {
        // The factory builds a processor for a new drive in the middle of
        // the rebuild, on the same configuration.
        await restart([K, OLD_K], cutoffs([OLD_K, 1]));
        await reinit();
      };
      await processor.clear();
      await processor.onOperations(history);
      expect(await lookup("app-1")).toEqual(found(candidate("ws-old")));
    });

    it("L3: upgrading a deployment that already lists an earlier key counts its rows only up to the recorded cutoff", async () => {
      // Before this version, OLD_K was listed and fully trusted; the index
      // recorded its rows, a forgery among them.
      const before = await createIndex({ trusted: trust(K) });
      await before.processor.onOperations([
        await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
        await bootstrap("ws-forged", {
          signer: OLD_K,
          appDriveId: "app-2",
          ordinal: 5,
        }),
      ]);
      // The operator audits OLD_K's rows and records its cutoff: 1.
      const upgraded = await restart([K, OLD_K], cutoffs([OLD_K, 1]));
      expect(await upgraded.lookup("app-1")).toEqual(
        found(candidate("ws-old")),
      );
      expect(await upgraded.lookup("app-2")).toEqual(found());
    });

    it("POC-C: a replica that boots without the billing key changes no other replica's trust", async () => {
      const warnings = captureWarnings();
      try {
        await rotatedOrganization();
        await createIndex({
          database: db,
          trusted: () => Promise.reject(new Error("no key")),
        });
        expect(await lookupAs([K, OLD_K])).toEqual(found(candidate("ws-old")));
        await restart([K, OLD_K], cutoffs([OLD_K, 1]));
        expect(await lookupAs([K, OLD_K])).toEqual(found(candidate("ws-old")));
      } finally {
        warnings.restore();
      }
    });

    it("never raises a recorded cutoff: a stale configuration with a higher one changes nothing, a lower one lowers it", async () => {
      const { processor } = await rotatedOrganization();
      await processor.onOperations([
        await bootstrap("ws-forged", {
          signer: OLD_K,
          appDriveId: "app-2",
          ordinal: 5,
        }),
      ]);
      // An older or mistyped configuration records OLD_K at 9.
      await restart([K, OLD_K], cutoffs([OLD_K, 9]));
      expect(await lookupAs([K, OLD_K], "app-2")).toEqual(found());
      expect(await lookupAs([K, OLD_K])).toEqual(found(candidate("ws-old")));
      // The key leaked at an unknown earlier time: the operator lowers it.
      await restart([K, OLD_K], cutoffs([OLD_K, 0]));
      expect(await lookupAs([K, OLD_K])).toEqual(found());
      await restart([K, OLD_K], cutoffs([OLD_K, 1]));
      expect(await lookupAs([K, OLD_K])).toEqual(found());
    });

    it("anchors nothing with a malformed cutoff, and says so", async () => {
      const warnings = captureWarnings();
      try {
        const before = await createIndex({ trusted: trust(OLD_K) });
        await before.processor.onOperations([
          await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
        ]);
        for (const cutoff of [-1, 1.5, Number.NaN, 2 ** 53]) {
          await restart([K, OLD_K], { cutoffs: { [OLD_K.app.key]: cutoff } });
          expect(await lookupAs([K, OLD_K])).toEqual(found());
        }
        expect(warnings.lines()).toHaveLength(4);
        for (const line of warnings.lines()) {
          expect(line).toContain(`SIGNER_CUTOFF_MISSING: ${OLD_K.app.key}`);
        }
      } finally {
        warnings.restore();
      }
    });

    it("refuses a reinstatement that names another key, or whose `from` is below a row the key already signed", async () => {
      const warnings = captureWarnings();
      try {
        const { processor } = await rotatedOrganization();
        await processor.onOperations([
          await bootstrap("ws-forged", {
            signer: OLD_K,
            appDriveId: "app-2",
            ordinal: 50,
          }),
        ]);
        for (const reinstate of [
          { did: NEW_K.app.key, from: 60 },
          { did: OLD_K.app.key, from: 40 },
          { did: OLD_K.app.key, from: -1 },
        ]) {
          await restart([OLD_K, K], { ...cutoffs([K, 55]), reinstate });
          expect(await lookupAs([OLD_K, K])).toEqual(SIGNER_MISSING);
        }
        expect(
          warnings
            .lines()
            .filter((line) => line.includes("SIGNER_ROTATED_OUT")),
        ).toHaveLength(3);
        // Nothing changed: K is still current, without a cutoff.
        await processor.onOperations([
          await bootstrap("ws-k", { appDriveId: "app-3", ordinal: 60 }),
        ]);
        expect(await lookupAs([K, OLD_K], "app-3")).toEqual(
          found(candidate("ws-k", { ordinal: 60 })),
        );
        expect(await lookupAs([K, OLD_K], "app-2")).toEqual(found());
      } finally {
        warnings.restore();
      }
    });

    it("closes a reinstated key's window where it started when it is rotated out without a cutoff, and never reopens it", async () => {
      const warnings = captureWarnings();
      try {
        await rotatedOrganization();
        const back = await restart([OLD_K, K], {
          ...cutoffs([K, 55]),
          reinstate: { did: OLD_K.app.key, from: 60 },
        });
        await back.processor.onOperations([
          await bootstrap("ws-again", {
            signer: OLD_K,
            appDriveId: "app-3",
            ordinal: 70,
          }),
        ]);
        expect(await lookupAs([OLD_K, K], "app-3")).toEqual(
          found(candidate("ws-again", { ordinal: 70 })),
        );
        // Rotated out again, listed without a cutoff.
        await restart([NEW_K, OLD_K]);
        expect(await lookupAs([NEW_K, OLD_K], "app-3")).toEqual(found());
        expect(await lookupAs([NEW_K, OLD_K])).toEqual(
          found(candidate("ws-old")),
        );
        // A cutoff recorded later lowers nothing back open.
        await restart([NEW_K, OLD_K], cutoffs([OLD_K, 80]));
        expect(await lookupAs([NEW_K, OLD_K], "app-3")).toEqual(found());
        // K, rotated out at 55 and then dropped, is never current again
        // by mistake.
        await restart([K, NEW_K], cutoffs([NEW_K, 90]));
        expect(await lookupAs([K, NEW_K])).toEqual(SIGNER_MISSING);
      } finally {
        warnings.restore();
      }
    });

    it("never lets a configuration that reinstated a key reopen it, even after its cutoff was lowered", async () => {
      const warnings = captureWarnings();
      try {
        await rotatedOrganization();
        const reinstating = {
          ...cutoffs([K, 55]),
          reinstate: { did: OLD_K.app.key, from: 60 },
        };
        await restart([OLD_K, K], reinstating);
        await restart([NEW_K, OLD_K], cutoffs([OLD_K, 80]));
        // A leak is found: the operator lowers OLD_K to its first cutoff.
        await restart([NEW_K, OLD_K], cutoffs([OLD_K, 1]));
        // The old reinstating configuration boots again, on one replica.
        await restart([OLD_K, K], reinstating);
        expect(warnings.lines()).toContainEqual(
          expect.stringContaining(`SIGNER_ROTATED_OUT: ${OLD_K.app.key}`),
        );
        expect(await lookupAs([OLD_K, K])).toEqual(SIGNER_MISSING);
        // NEW_K is still current, and still trusted after a restart.
        expect(await lookupAs([NEW_K, OLD_K])).toEqual(
          found(candidate("ws-old")),
        );
        await restart([NEW_K, OLD_K], cutoffs([OLD_K, 1]));
        expect(await lookupAs([NEW_K, OLD_K])).toEqual(
          found(candidate("ws-old")),
        );
      } finally {
        warnings.restore();
      }
    });

    it("refuses while the stored current key is missing, ambiguous or not trusted", async () => {
      await rotatedOrganization();
      const store = await db!.createNamespace<DB>(
        BillingIndex.getNamespace("x"),
      );
      await store.deleteFrom("billing_index_signer_current").execute();
      expect(await lookupAs([K, OLD_K])).toEqual(SIGNER_MISSING);
      await store
        .insertInto("billing_index_signer_current")
        .values([{ did: K.app.key }, { did: OLD_K.app.key }])
        .execute();
      expect(await lookupAs([K, OLD_K])).toEqual(SIGNER_MISSING);
      await store.deleteFrom("billing_index_signer_current").execute();
      await store
        .insertInto("billing_index_signer_current")
        .values({ did: NEW_K.app.key })
        .execute();
      expect(await lookupAs([K, OLD_K])).toEqual(SIGNER_MISSING);
      expect(await BillingIndex.findWorkspaceCandidates(db!, "app-1")).toEqual(
        SIGNER_MISSING,
      );
    });

    it("M2: the runbook has the operator read the cutoff from the operation index head after stopping every replica, never from BillingIndex", () => {
      const runbook = readFileSync(
        fileURLToPath(new URL("../../BILLING-OPERATOR.md", import.meta.url)),
        "utf8",
      );
      const rotation = runbook.slice(
        runbook.indexOf("### Rotate the billing key"),
        runbook.indexOf("#### Upgrade a deployment"),
      );
      const stop = rotation.indexOf("**Stop every Switchboard replica,**");
      const read = rotation.indexOf(
        "select coalesce(max(ordinal), 0) as cutoff from operation_index_operations;",
      );
      const record = rotation.indexOf("`<old did>@<cutoff>`");
      expect(stop).toBeGreaterThan(-1);
      expect(read).toBeGreaterThan(stop);
      expect(record).toBeGreaterThan(read);
      // Not the processor's progress (`inspection { processors { lastOrdinal } }`).
      expect(rotation).not.toMatch(/lastOrdinal/);
    });

    it("trusts no earlier key when the rotation configuration cannot be read, and says so", async () => {
      const warnings = captureWarnings();
      try {
        const before = await createIndex({ trusted: trust(OLD_K) });
        await before.processor.onOperations([
          await bootstrap("ws-old", { signer: OLD_K, ordinal: 1 }),
        ]);
        const module = {
          relationalDb: db,
          processorApp: "switchboard",
          host: hostInfo(),
        } as unknown as IProcessorHostModule;
        const factory = await createBillingIndexFactoryBuilder(
          trust(K, OLD_K),
          () => Promise.reject(new Error("unreadable")),
        )(module);
        await factory({ id: "drive" } as PHDocumentHeader);
        expect(await lookupAs([K, OLD_K])).toEqual(found());
        expect(warnings.lines()[0]).toContain(
          "SIGNER_CUTOFF_MISSING: the key rotation configuration could not be read",
        );
      } finally {
        warnings.restore();
      }
    });
  });
});

describe("BillingIndex delivery", () => {
  it("is unchanged by a repeated delivery", async () => {
    const { processor, lookup } = await createIndex();
    const op = await bootstrap("ws-1");
    await processor.onOperations([op]);
    await processor.onOperations([op]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-1")));
  });

  it("keeps a retired workspace retired when its BOOTSTRAP is delivered again", async () => {
    const { processor, lookup } = await createIndex();
    const op = await bootstrap("ws-1");
    await processor.onOperations([op, await retire("ws-1")]);
    await processor.onOperations([op]);
    expect(await lookup("app-1")).toEqual(
      found(candidate("ws-1", { retired: true })),
    );
  });

  it("returns every candidate by ordinal then id, retired ones included", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([
      await bootstrap("ws-late", { ordinal: 9 }),
      await bootstrap("ws-b", { ordinal: 3 }),
      await bootstrap("ws-a", { ordinal: 3 }),
      await retire("ws-b", K, 1, 4),
      await bootstrap("ws-other", { appDriveId: "app-2", ordinal: 1 }),
    ]);
    expect(await lookup("app-1")).toEqual(
      found(
        candidate("ws-a", { ordinal: 3 }),
        candidate("ws-b", { ordinal: 3, retired: true }),
        candidate("ws-late", { ordinal: 9 }),
      ),
    );
  });

  it("orders by the server-assigned ordinal, never by the signed `at` (07c SM1)", async () => {
    // A leaked key signs a BOOTSTRAP dated 1970 before it is rotated out;
    // it is stored later.
    const { processor, lookup } = await createIndex();
    await processor.onOperations([
      await bootstrap("ws-real", { ordinal: 10 }),
      await bootstrap("ws-leaked", {
        at: "1970-01-01T00:00:00.000Z",
        ordinal: 11,
      }),
    ]);
    expect(await lookup("app-1")).toEqual(
      found(
        candidate("ws-real", { ordinal: 10 }),
        candidate("ws-leaked", {
          ordinal: 11,
          bootstrappedAt: "1970-01-01T00:00:00.000Z",
        }),
      ),
    );
  });

  it("ignores a RETIRE_WORKSPACE not signed by K", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([
      await bootstrap("ws-1"),
      await retire("ws-1", HOST),
      await retire("ws-1", ATTACKER, 2),
    ]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-1")));
  });

  it("removes the row on DELETE_DOCUMENT and PURGE_DOCUMENT", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([
      await bootstrap("ws-1"),
      await bootstrap("ws-2"),
    ]);
    await processor.onOperations([deletion("DELETE_DOCUMENT", "ws-1")]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-2")));
    await processor.onOperations([deletion("PURGE_DOCUMENT", "ws-2")]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("skips a denied deletion, and one stored on another document's stream", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([await bootstrap("ws-1")]);
    await processor.onOperations([
      deletion("DELETE_DOCUMENT", "ws-1", { deniedReason: "FORBIDDEN" }),
      // Stored in ws-2's stream, it can only delete ws-2 (review 31b).
      deletion("DELETE_DOCUMENT", "ws-2", { names: "ws-1" }),
      deletion("PURGE_DOCUMENT", "ws-2", { names: "ws-1", error: "refused" }),
    ]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-1")));
  });

  it("rebuilds the same rows after clear() and a replay", async () => {
    const { processor, lookup } = await createIndex();
    const history = [
      await bootstrap("ws-1"),
      await bootstrap("ws-2", { at: "2026-12-15T11:00:00.000Z" }),
      await retire("ws-2"),
    ];
    await processor.onOperations(history);
    const before = await lookup("app-1");
    await processor.clear();
    await processor.initAndUpgrade();
    await processor.onOperations(history);
    expect(await lookup("app-1")).toEqual(before);
  });
});

describe("BillingIndex host key and housekeeping", () => {
  it("records the host key's did for billing-api (07c SL2)", async () => {
    db = createTestRelationalDb();
    expect(await BillingIndex.hostKeyDid(db)).toBeNull();
    await createIndex({ database: db });
    expect(await BillingIndex.hostKeyDid(db)).toBe(HOST.app.key);
    // A restart under another host key replaces it.
    await createIndex({
      database: db,
      host: { ...hostInfo(), key: "did:key:zOtherHost" },
    });
    expect(await BillingIndex.hostKeyDid(db)).toBe("did:key:zOtherHost");
  });

  it("records no host did when the host reports none", async () => {
    await createIndex({ host: null });
    expect(await BillingIndex.hostKeyDid(db!)).toBeNull();
  });

  // Ticket 23, C12: a missing index is "not ready", not "no host key".
  it("tells an index that is not set up from one whose host reports no key (C12)", async () => {
    db = createTestRelationalDb();
    expect(await BillingIndex.hostKey(db)).toEqual({ ready: false });
    await createIndex({ database: db });
    expect(await BillingIndex.hostKey(db)).toEqual({
      ready: true,
      did: HOST.app.key,
    });
    await createIndex({ host: null });
    expect(await BillingIndex.hostKey(db)).toEqual({ ready: true, did: null });
  });

  // Final review 14, L5: without the host key's did the index cannot tell K
  // from a copy of the host key, so it trusts nothing rather than K blindly.
  it("trusts no key when the host reports none, and says why (14 L5)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const loader = vi.fn(() => Promise.resolve([K.app.key]));
      const { processor, lookup } = await createIndex({
        host: null,
        trusted: loader,
      });
      expect(loader).not.toHaveBeenCalled();
      await processor.onOperations([await bootstrap("ws-1")]);
      expect(await lookup("app-1")).toEqual({
        available: false,
        reason: "SIGNER_MISSING",
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("(HOST_KEY_UNKNOWN)");
      // Once the host reports its key, K counts again without a replay.
      const withHost = await createIndex({ database: db });
      expect(await withHost.lookup("app-1")).toEqual(found(candidate("ws-1")));
    } finally {
      warn.mockRestore();
    }
  });

  it("never trusts the host did, even when the loader lists it", async () => {
    const { processor, lookup } = await createIndex({
      trusted: () => Promise.resolve([K.app.key, HOST.app.key]),
    });
    await processor.onOperations([
      await bootstrap("ws-forged", { signer: HOST }),
    ]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("trusts nothing when the loader lists the host did as the current key, so no earlier key becomes current (ADR 0019)", async () => {
    const { processor, lookup } = await createIndex({
      trusted: () => Promise.resolve([HOST.app.key, OLD_K.app.key]),
    });
    await processor.onOperations([
      await bootstrap("ws-old", { signer: OLD_K }),
    ]);
    expect(await lookup("app-1")).toEqual({
      available: false,
      reason: "SIGNER_MISSING",
    });
  });

  it("answers one candidate when two trusted keys bootstrapped the same document", async () => {
    const before = await createIndex({
      trusted: () => Promise.resolve([OLD_K.app.key]),
    });
    await before.processor.onOperations([
      await bootstrap("ws-1", { signer: OLD_K, ordinal: 2 }),
    ]);
    const { processor, lookup } = await createIndex({
      database: db,
      trusted: () => Promise.resolve([K.app.key, OLD_K.app.key]),
      rotation: cutoffs([OLD_K, 2]),
    });
    await processor.onOperations([await bootstrap("ws-1", { ordinal: 5 })]);
    expect(await lookup("app-1")).toEqual(
      found(candidate("ws-1", { ordinal: 2 })),
    );
  });

  it("counts a retirement by any trusted key, and none by an untrusted one", async () => {
    const { processor, lookup } = await createIndex({
      trusted: () => Promise.resolve([K.app.key, OLD_K.app.key]),
    });
    await processor.onOperations([
      await bootstrap("ws-1"),
      await retire("ws-1", ATTACKER, 1, 2),
    ]);
    expect(await lookup("app-1")).toEqual(found(candidate("ws-1")));
    // A previous key's retirement still counts: it can only hide a
    // workspace, and billing-api reads `retired` on the document too.
    await processor.onOperations([await retire("ws-1", OLD_K, 2, 3)]);
    expect(await lookup("app-1")).toEqual(
      found(candidate("ws-1", { retired: true })),
    );
  });

  it("skips a BOOTSTRAP without a usable ordinal, id, input or date, and a RETIRE on an over-long id", async () => {
    const { processor, lookup } = await createIndex();
    const longId = "w".repeat(300);
    const signed = async (input: unknown) =>
      delivered(
        "ws-1",
        await signFor({ ...bootstrapAction(), input }, "ws-1", K),
      );
    await processor.onOperations([
      await bootstrap("ws-1", { ordinal: 0 }),
      await bootstrap(longId),
      await signed(null),
      await signed({ ...bootstrapAction().input, at: "not a date" }),
      await retire(longId),
    ]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("ignores other workspace operations, even K-signed", async () => {
    const { processor, lookup } = await createIndex();
    const other = await signFor(
      { ...bootstrapAction(), type: "SAVE_DIRECTORY" },
      "ws-1",
      K,
    );
    await processor.onOperations([delivered("ws-1", other)]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("skips a malformed signer tuple", async () => {
    const { processor, lookup } = await createIndex();
    const entry = await bootstrap("ws-1");
    (
      entry.operation.action.context!.signer as unknown as {
        signatures: unknown;
      }
    ).signatures = [[null]];
    await processor.onOperations([entry]);
    expect(await lookup("app-1")).toEqual(found());
  });

  it("passes on a database error that is not a missing relation", async () => {
    const failing = {
      queryNamespace: () => ({
        selectFrom: () => {
          throw Object.assign(new Error("connection lost"), { code: "08006" });
        },
      }),
    } as unknown as IRelationalDb;
    await expect(
      BillingIndex.findWorkspaceCandidates(failing, "app-1"),
    ).rejects.toThrow("connection lost");
    await expect(BillingIndex.hostKeyDid(failing)).rejects.toThrow(
      "connection lost",
    );
    await expect(
      BillingIndex.anchoredBy(failing, "ws-1", K.app.key),
    ).rejects.toThrow("connection lost");
    await expect(BillingIndex.bootstrapsOf(failing, "ws-1")).rejects.toThrow(
      "connection lost",
    );
  });

  it("answers not anchored, and no BOOTSTRAP, before the index is set up", async () => {
    db = createTestRelationalDb();
    expect(await BillingIndex.anchoredBy(db, "ws-1", K.app.key)).toBe(false);
    expect(await BillingIndex.bootstrapsOf(db, "ws-1")).toEqual([]);
  });

  it("clears a namespace whose tables are already gone, and passes on a database error while it drops the replayed tables", async () => {
    const { processor, lookup } = await createIndex();
    await processor.onOperations([await bootstrap("ws-1")]);
    const store = await db!.createNamespace(BillingIndex.getNamespace("x"));
    await down(store);
    await processor.clear();
    expect(await lookup("app-1")).toEqual(found());

    const failing = new BillingIndex("BillingIndex", {}, {
      schema: {
        dropTable: () => {
          throw Object.assign(new Error("connection lost"), { code: "08006" });
        },
      },
    } as unknown as IRelationalDb<DB>);
    await expect(failing.clear()).rejects.toThrow("connection lost");
  });

  it("disconnects without work, and its down migration drops every table", async () => {
    const { processor, lookup } = await createIndex();
    await expect(processor.onDisconnect()).resolves.toBeUndefined();
    const store = await db!.createNamespace(BillingIndex.getNamespace("x"));
    await down(store);
    expect(await lookup("app-1")).toEqual({
      available: false,
      reason: "INDEX_NOT_READY",
    });
  });

  it("the default factory loads K from the environment", async () => {
    const saved = process.env.BILLING_SIGNER_PRIVATE_KEY;
    const savedPath = process.env.BILLING_SIGNER_KEYPAIR;
    delete process.env.BILLING_SIGNER_PRIVATE_KEY;
    process.env.BILLING_SIGNER_KEYPAIR = `no-such-dir-${Date.now()}/k.json`;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      db = createTestRelationalDb();
      const module = {
        relationalDb: db,
        processorApp: "switchboard",
        host: hostInfo(),
      } as unknown as IProcessorHostModule;
      const factory = await billingIndexFactoryBuilder(module);
      await factory({ id: "drive" } as PHDocumentHeader);
      expect(await BillingIndex.findWorkspaceCandidates(db, "app-1")).toEqual({
        available: false,
        reason: "SIGNER_MISSING",
      });
      // Only the code is logged, never the loader's message.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("(SIGNER_MISSING)");
    } finally {
      warn.mockRestore();
      if (saved !== undefined) process.env.BILLING_SIGNER_PRIVATE_KEY = saved;
      if (savedPath === undefined) delete process.env.BILLING_SIGNER_KEYPAIR;
      else process.env.BILLING_SIGNER_KEYPAIR = savedPath;
    }
  });

  it("logs SIGNER_INVALID for a loader error without a code", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await createIndex({
        trusted: () => Promise.reject(new Error("secret material")),
      });
      expect(String(warn.mock.calls[0][0])).toContain("(SIGNER_INVALID)");
      expect(String(warn.mock.calls[0][0])).not.toContain("secret");
    } finally {
      warn.mockRestore();
    }
  });
});
