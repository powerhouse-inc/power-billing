/**
 * ADR 0019: a rotated or leaked billing key. A previous key never sets up a
 * new organization, and the listed host operator re-anchors an existing one
 * to the current key so the previous key can be dropped. The fake signs and
 * verifies for real and feeds the real BillingIndex processor.
 */
import { describe, expect, it } from "vitest";
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import { BillingIndex } from "../../../processors/billing-index/index.js";
import {
  makeSigner,
  signFor,
} from "../../../processors/billing-index/test-signers.js";
import type { BillingSigner } from "../../../processors/billing-index/signer.js";
import { testBillingSigner } from "./billing-signer.js";
import {
  ADMIN,
  DRIVE,
  OPERATOR,
  OTHER_DRIVE,
  STRANGER,
  code,
  ok,
  setup,
} from "./harness.js";

const BOOTSTRAP = {
  type: "bootstrap",
  name: "Acme",
  admin: { name: "Ada Admin", address: ADMIN },
} as const;

const REANCHOR = { type: "reanchorWorkspace", name: "Acme" } as const;

let next: Promise<BillingSigner> | undefined;
/** The billing key after the rotation; the harness's own K is the old one. */
const newK = () =>
  (next ??= makeSigner("billing-api").then((signer) => ({
    signer,
    did: signer.app.key,
  })));

/** Acme bootstrapped with the old key, then the key rotated (old listed). */
async function rotated() {
  const before = setup();
  ok(await before.command(OPERATOR, BOOTSTRAP));
  const old = await testBillingSigner();
  const current = await newK();
  // The operator records the old key's cutoff: the last ordinal stored
  // before the rotation (ADR 0019).
  await before.documents.setTrustedDids([current.did, old.did], {
    cutoffs: { [old.did]: before.documents.headOrdinal() },
  });
  const t = setup(
    before.db,
    {
      loadSigner: newK,
      managedGranters: () => Promise.resolve([old.did]),
    },
    before.documents,
  );
  const workspaceId = (await t.documents.liveWorkspaces(DRIVE))[0].workspaceId;
  return { t, old, current, workspaceId };
}

/** Drops the old key: only the new one is trusted. */
async function dropOldKey(t: Awaited<ReturnType<typeof rotated>>["t"]) {
  await t.documents.setTrustedDids([(await newK()).did]);
  return setup(t.db, { loadSigner: newK }, t.documents);
}

const reanchors = (
  t: Awaited<ReturnType<typeof rotated>>["t"],
  workspaceId: string,
) =>
  t.documents
    .operationLog(workspaceId)
    .filter((entry) => entry.action.type === "REANCHOR_WORKSPACE");

describe("ADR 0019: a previous billing key never sets up a new organization", () => {
  it("keeps an existing organization working on the previous key", async () => {
    const { t } = await rotated();
    expect(ok(await t.workspace(ADMIN)).directory?.name).toBe("Acme");
  });

  it("ignores an organization a previous key sets up after the rotation, even one that passes every document check", async () => {
    const { t, old } = await rotated();
    // A holder of the leaked key gets a document that passes every check
    // (ownerless, protected, only parent its ledger) for another drive.
    const forged = await t.documents.createLedger(OTHER_DRIVE, "Mallory", {});
    const action = await signFor(
      BillingWorkspace.actions.bootstrap({
        appDriveId: OTHER_DRIVE,
        ledgerDriveId: forged.ledgerDriveId,
        name: "Mallory Org",
        admin: { address: STRANGER, name: "Mallory" },
        actor: STRANGER,
        at: "2026-12-16T10:00:00.000Z",
      }),
      forged.workspaceId,
      old.signer,
    );
    const [outcome] = await t.documents.dispatchWorkspace(
      forged.workspaceId,
      [action],
      {},
    );
    expect(outcome.kind).toBe("applied");
    expect(ok(await t.workspace(OPERATOR, OTHER_DRIVE)).phase).toBe(
      "unconfigured",
    );
    // The operator can still set the drive up with the current key.
    expect(
      ok(await t.command(OPERATOR, BOOTSTRAP, OTHER_DRIVE)).workspace.phase,
    ).toBe("setup");
  });

  it("hides an organization that was never re-anchored once the previous key is dropped", async () => {
    const { t } = await rotated();
    const dropped = await dropOldKey(t);
    expect(ok(await dropped.workspace(ADMIN)).phase).toBe("unconfigured");
  });
});

describe("ADR 0019: the operator re-anchors an organization to the current key", () => {
  it("signs one REANCHOR_WORKSPACE with the current key, and the organization survives dropping the previous key", async () => {
    const { t, current, workspaceId } = await rotated();
    const result = ok(await t.command(OPERATOR, { ...REANCHOR, workspaceId }));
    expect(result.workspace.phase).toBe("setup");
    const written = reanchors(t, workspaceId);
    expect(written).toHaveLength(1);
    expect(written[0].signerDid).toBe(current.did);
    expect(written[0].outcome.kind).toBe("applied");
    expect(written[0].action.input).toMatchObject({
      appDriveId: DRIVE,
      actor: OPERATOR,
    });
    expect(await BillingIndex.anchoredBy(t.db, workspaceId, current.did)).toBe(
      true,
    );

    const dropped = await dropOldKey(t);
    expect(ok(await dropped.workspace(ADMIN)).directory?.name).toBe("Acme");
  });

  it("changes nothing when the workspace is already anchored to the current key", async () => {
    const { t, workspaceId } = await rotated();
    ok(await t.command(OPERATOR, { ...REANCHOR, workspaceId }));
    ok(await t.command(OPERATOR, { ...REANCHOR, workspaceId }));
    expect(reanchors(t, workspaceId)).toHaveLength(1);
    // A workspace the current key bootstrapped needs none.
    const fresh = setup();
    ok(await fresh.command(OPERATOR, BOOTSTRAP));
    const [ws] = await fresh.documents.liveWorkspaces(DRIVE);
    ok(
      await fresh.command(OPERATOR, {
        ...REANCHOR,
        workspaceId: ws.workspaceId,
      }),
    );
    expect(
      fresh.documents
        .operationLog(ws.workspaceId)
        .filter((entry) => entry.action.type === "REANCHOR_WORKSPACE"),
    ).toHaveLength(0);
  });

  it("is for listed host operators only", async () => {
    const { t, workspaceId } = await rotated();
    const confirmed = { ...REANCHOR, workspaceId };
    for (const who of [ADMIN, STRANGER]) {
      expect(code(await t.command(who, confirmed))).toBe("FORBIDDEN");
    }
    expect(code(await t.command(undefined, confirmed))).toBe("UNAUTHENTICATED");
    expect(reanchors(t, workspaceId)).toHaveLength(0);
  });

  it("asks for the organization's name and writes nothing on a mismatch", async () => {
    const { t, workspaceId } = await rotated();
    const result = await t.command(OPERATOR, {
      ...REANCHOR,
      name: "Acme Inc",
      workspaceId,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "name" },
    });
    expect(reanchors(t, workspaceId)).toHaveLength(0);
  });

  it("refuses a drive with no organization, and answers UNAVAILABLE without the billing key", async () => {
    const t = setup();
    expect(code(await t.command(OPERATOR, REANCHOR))).toBe("INVALID_STATE");
    ok(await t.command(OPERATOR, BOOTSTRAP));
    const noKey = setup(t.db, { loadSigner: undefined }, t.documents);
    expect(code(await noKey.command(OPERATOR, REANCHOR))).toBe("UNAVAILABLE");
  });

  it("never re-anchors an organization a previous key set up after its cutoff, whatever its name (security review 31, M1)", async () => {
    const { t, old } = await rotated();
    // The leaked key plants an organization for a drive that has none yet,
    // with a document that passes every check.
    const forged = await t.documents.createLedger(OTHER_DRIVE, "Mallory", {});
    const action = await signFor(
      BillingWorkspace.actions.bootstrap({
        appDriveId: OTHER_DRIVE,
        ledgerDriveId: forged.ledgerDriveId,
        name: "Mallory Org",
        admin: { address: STRANGER, name: "Mallory" },
        actor: STRANGER,
        at: "2026-12-16T10:00:00.000Z",
      }),
      forged.workspaceId,
      old.signer,
    );
    await t.documents.dispatchWorkspace(forged.workspaceId, [action], {});
    // The operator is asked to re-anchor that drive, and types the name
    // the attacker chose.
    const result = await t.command(
      OPERATOR,
      { ...REANCHOR, name: "Mallory Org" },
      OTHER_DRIVE,
    );
    expect(code(result)).toBe("INVALID_STATE");
    // Naming the forgery's id changes nothing: the id is only a confirmation.
    const named = await t.command(
      OPERATOR,
      { ...REANCHOR, name: "Mallory Org", workspaceId: forged.workspaceId },
      OTHER_DRIVE,
    );
    expect(code(named)).toBe("INVALID_STATE");
    expect(reanchors(t, forged.workspaceId)).toHaveLength(0);
    expect(ok(await t.workspace(OPERATOR, OTHER_DRIVE)).phase).toBe(
      "unconfigured",
    );
  });

  it("makes the operator confirm the trusted workspace's id, after showing who signed its BOOTSTRAP and at which ordinal (security review 31, M1)", async () => {
    const { t, old, workspaceId } = await rotated();
    const [bootstrap] = await t.documents.bootstrapsOf(workspaceId);
    expect(bootstrap.signerDid).toBe(old.did);
    for (const input of [REANCHOR, { ...REANCHOR, workspaceId: "ws-other" }]) {
      const result = await t.command(OPERATOR, input);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "INVALID_INPUT", field: "workspaceId" },
      });
      const message = result.ok ? "" : result.error.message;
      expect(message).toContain(workspaceId);
      expect(message).toContain(`${old.did} at ordinal ${bootstrap.ordinal}`);
    }
    // A malformed id is refused before any lookup.
    expect(
      await t.command(OPERATOR, { ...REANCHOR, workspaceId: "ws one" }),
    ).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", field: "workspaceId" },
    });
    expect(reanchors(t, workspaceId)).toHaveLength(0);
    ok(await t.command(OPERATOR, { ...REANCHOR, workspaceId }));
    expect(reanchors(t, workspaceId)).toHaveLength(1);
  });
});
