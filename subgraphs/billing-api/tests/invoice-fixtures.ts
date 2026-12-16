/**
 * Builders for the invoice-flow tests: a submitted invoice, a sent payment,
 * a changed team, the separation policy, and reads of the workspace
 * document's records and operation log as the fake host holds them.
 */
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import type { BillingApiOptions } from "../api.js";
import {
  ADMIN,
  ALICE,
  DRIVE,
  PAYER,
  REVIEWER,
  TEAM,
  activeTeam,
  ok,
  submitCommand,
  wallet,
} from "./harness.js";

export type Team = Awaited<ReturnType<typeof activeTeam>>;
export type Member = {
  address: string;
  name: string;
  roles: readonly string[];
};

/** A payment operator who reviews nothing. */
export const FIONA = wallet(7);
/** A second reviewer who contributes nothing. */
export const RITA = wallet(8);
export const FIONA_MEMBER: Member = {
  address: FIONA,
  name: "Fiona Finance",
  roles: ["payments"],
};
export const RITA_MEMBER: Member = {
  address: RITA,
  name: "Rita Reviewer",
  roles: ["reviewer"],
};

export const DAY = 24 * 60 * 60 * 1000;
/** A little more than the default time before a lost invoice job counts as lost. */
export const STALE = 10 * 60_000 + 1;

/** An active team with one invoice submitted by `who`. */
export async function submitted(
  who = ALICE,
  key = "draft-a:1",
  overrides: Record<string, unknown> = {},
  options: Omit<BillingApiOptions, "now"> = {},
) {
  const t = await activeTeam(undefined, DRIVE, options);
  const out = ok(await t.command(who, submitCommand(key, overrides)));
  return {
    ...t,
    id: out.submission!.id,
    documentId: out.submission!.documentId!,
  };
}

/** REVIEWER accepts, PAYER schedules and records: returns the payment id. */
export async function paymentSent(t: Team, id: string) {
  ok(await t.command(REVIEWER, { type: "accept", submissionId: id }));
  const paymentId = ok(
    await t.command(PAYER, {
      type: "schedulePayment",
      submissionId: id,
      processorRef: "wire-1",
    }),
  ).submission!.payments[0].id;
  ok(
    await t.command(PAYER, {
      type: "recordPayment",
      submissionId: id,
      paymentId,
      txRef: "tx-1",
    }),
  );
  return paymentId;
}

/** The administrator saves `members` as the directory. */
export async function saveTeam(t: Team, members: readonly Member[]) {
  const revision = ok(await t.workspace(ADMIN)).directory!.revision;
  ok(
    await t.command(ADMIN, {
      type: "saveDirectory",
      directory: { name: "Acme", members, active: true, revision },
    }),
  );
}

/** TEAM with `address` holding `roles` instead, plus `extra` members. */
export const teamWith = (
  address: string,
  roles: readonly string[],
  ...extra: Member[]
): Member[] => [
  ...TEAM.map((m) => (m.address === address ? { ...m, roles } : m)),
  ...extra,
];

/** TEAM without `address`, plus `extra` members. */
export const teamWithout = (address: string, ...extra: Member[]): Member[] => [
  ...TEAM.filter((m) => m.address !== address),
  ...extra,
];

export async function workspaceOf(t: Team) {
  const [ref] = await t.documents.liveWorkspaces(DRIVE);
  return ref;
}

export async function workspaceLog(t: Team) {
  return t.documents.operationLog((await workspaceOf(t)).workspaceId);
}

export const actionTypes = (log: { action: { type: string } }[]) =>
  log.map((entry) => entry.action.type);

export async function recordOf(t: Team, id: string) {
  return t.documents
    .workspaceState((await workspaceOf(t)).workspaceId)!
    .submissions.find((s) => s.id === id)!;
}

export async function records(t: Team) {
  return t.documents.workspaceState((await workspaceOf(t)).workspaceId)!
    .submissions;
}

export const lastOf = async (t: Team, type: string) =>
  (await workspaceLog(t)).filter((entry) => entry.action.type === type).at(-1);

/** Turns on "separate approver and payer" on the workspace document. */
export async function separateApproverAndPayer(t: Team) {
  const ref = await workspaceOf(t);
  const revision = ok(await t.workspace(ADMIN)).directory!.revision;
  const [policy] = await t.documents.dispatchWorkspace(
    ref.workspaceId,
    [
      BillingWorkspace.actions.setPolicies({
        expectedRevision: revision,
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: false,
        actor: ADMIN,
        at: new Date().toISOString(),
      }),
    ],
    {},
  );
  if (policy.kind !== "applied") throw new Error(`setPolicies: ${policy.kind}`);
}
