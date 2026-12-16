/**
 * Shared setup for the access tests (readers.test.ts, idle-repair.test.ts): a
 * team whose roles are held apart, the READ rows the billing key K holds on a
 * document, and a lost workspace write.
 */
import { expect } from "vitest";
import type { WorkspaceAction } from "../documents.js";
import { testBillingSigner } from "./billing-signer.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  OPERATOR,
  PAYER,
  REVIEWER,
  ok,
  setup,
  submitCommand,
  wallet,
} from "./harness.js";

/** A second reviewer, so the team has reviewers that never contribute. */
export const RITA2 = wallet(7);
/** Someone the directory does not list yet. */
export const NEW_MEMBER = wallet(9);
/** A billing key from before a rotation (its rows are legacy). */
export const OLD_KEY = "did:key:zOldBillingKey";

/** Every role held apart, except REVIEWER who also contributes. */
export const ROLES_APART = [
  { address: ADMIN, name: "Ada Admin", roles: ["admin"] },
  { address: ALICE, name: "Alice", roles: ["contributor"] },
  { address: BOB, name: "Bob", roles: ["contributor"] },
  { address: REVIEWER, name: "Rita", roles: ["reviewer", "contributor"] },
  { address: RITA2, name: "Rex", roles: ["reviewer"] },
  { address: PAYER, name: "Paul", roles: ["payments"] },
];
export type Members = typeof ROLES_APART;

/** Past the threshold after which a started step counts as interrupted. */
export const STALE = 11 * 60_000;
/** Past the sweep's recheck interval (default 1 h). */
export const RECHECK = 61 * 60_000;

export const BOOTSTRAP = {
  type: "bootstrap",
  name: "Acme",
  admin: { name: "Ada Admin", address: ADMIN },
} as const;

export const sorted = (...addresses: string[]) => [...addresses].sort();

type Options = Parameters<typeof setup>[1];

/**
 * A drive not set up yet. With `bare`, nobody holds app-drive READ but whom
 * Billing grants (ADR 0014); otherwise the host's own readers hold it.
 * `errors` collects what the API reports as unexpected.
 */
export async function drive(options: Options = {}, bare = true) {
  const errors: unknown[] = [];
  const t = setup(undefined, {
    onUnexpected: (error) => errors.push(error),
    ...options,
  });
  if (bare) t.host.initialReaders.set(DRIVE, new Set());
  const k = (await testBillingSigner()).did.toLowerCase();
  /** Addresses holding K's READ row on a document. */
  const readers = (documentId: string) =>
    (t.documents.hostView(documentId)?.grants ?? [])
      .filter((g) => g.grantedBy === k)
      .map((g) => {
        expect(g.permission).toBe("READ");
        return g.address;
      })
      .sort();
  /** An administrator's saveDirectory of `members` at the current revision. */
  const save = async (members: Members, who = ADMIN) => {
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    return t.command(who, {
      type: "saveDirectory",
      directory: { name: "Acme", members, active: true, revision },
    });
  };
  const saveTeam = async (members: Members) => {
    ok(await save(members));
  };
  /** A document someone with WRITE puts in the app drive, or takes out. */
  let note: string | undefined;
  const putInDrive = () => {
    note ??= t.documents.genericCreate({
      owner: OPERATOR,
      documentType: "bai/knowledge-note",
    });
    t.documents.setHostRow(note, { extraParents: [DRIVE] });
  };
  const moveOut = () => {
    if (note) t.documents.setHostRow(note, { extraParents: [] });
  };
  const notEmptyReports = () =>
    errors.filter(
      (e) => e instanceof Error && e.message.startsWith("APP_DRIVE_NOT_EMPTY"),
    ).length;
  /** Makes the next workspace dispatch of `type` fail before it is applied. */
  const lose = (type: string) => {
    t.documents.beforeWorkspaceDispatch = (actions) => {
      if (!actions.some((a: WorkspaceAction) => a.type === type)) {
        return Promise.resolve();
      }
      t.documents.beforeWorkspaceDispatch = undefined;
      return Promise.reject(new Error(`Injected: ${type} was lost.`));
    };
  };
  return {
    ...t,
    errors,
    k,
    readers,
    save,
    saveTeam,
    putInDrive,
    moveOut,
    notEmptyReports,
    lose,
  };
}

/**
 * An active organization with ROLES_APART. Not `bare` by default: the host's
 * readers hold app-drive READ, so only invoice READ is Billing's.
 */
export async function team(options: Options = {}, { bare = false } = {}) {
  const t = await drive(options, bare);
  ok(await t.command(OPERATOR, BOOTSTRAP));
  ok(
    await t.command(ADMIN, {
      type: "saveDirectory",
      directory: {
        name: "Acme",
        members: ROLES_APART,
        active: true,
        revision: 1,
      },
    }),
  );
  const [ref] = await t.documents.liveWorkspaces(DRIVE);
  const record = (id: string) =>
    t.documents
      .workspaceState(ref.workspaceId)!
      .submissions.find((s) => s.id === id)!;
  const submit = async (who: string, key: string, extra = {}, number = key) => {
    const out = ok(
      await t.command(who, submitCommand(key, { invoiceNo: number }, extra)),
    );
    return {
      id: out.submission!.id,
      documentId: out.submission!.documentId!,
    };
  };
  /** RITA2, who never contributes, accepts. */
  const accept = (submissionId: string) =>
    t.command(RITA2, { type: "accept", submissionId });
  /** Any other mutation: Bob submits a fresh invoice. */
  let unrelated = 0;
  const anotherCommand = () => submit(BOB, `bob-${++unrelated}`);
  return { ...t, ref, record, submit, accept, anotherCommand };
}

export type Team = Awaited<ReturnType<typeof team>>;
