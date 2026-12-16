/**
 * Shared people, times and documents for the Billing Workspace tests. Every
 * document is built through the model's own action creators and reducer.
 */
import type { ActionOf, DocumentOf } from "document-model";
import { expect } from "vitest";
import { BillingWorkspaceV1 } from "../../index.js";
import { parseWorkspaceError, type WorkspaceErrorCode } from "../errors.js";

export const { actions, reducer, utils } = BillingWorkspaceV1;

export type WorkspaceDocument = DocumentOf<typeof BillingWorkspaceV1>;
type WorkspaceAction = ActionOf<typeof BillingWorkspaceV1>;

export const OPERATOR = `0x${"0".repeat(39)}9`;
export const ADMIN = `0x${"a".repeat(40)}`;
export const ALICE = `0x${"1".repeat(40)}`; // contributor
export const BOB = `0x${"2".repeat(40)}`; // reviewer
export const CAROL = `0x${"3".repeat(40)}`; // payments
export const DAVE = `0x${"4".repeat(40)}`; // reviewer and payments
export const ERIN = `0x${"5".repeat(40)}`; // contributor and reviewer

/** Minutes after a fixed start, as ISO 8601. */
export const at = (minutes = 0) =>
  new Date(Date.UTC(2026, 11, 15, 10, minutes)).toISOString();

export const APP_DRIVE = "app-drive-1";
export const LEDGER_DRIVE = "ledger-drive-1";

export function apply(
  document: WorkspaceDocument,
  ...steps: WorkspaceAction[]
): WorkspaceDocument {
  return steps.reduce((doc, action) => reducer(doc, action), document);
}

export const lastOperation = (document: WorkspaceDocument) =>
  document.operations.global.at(-1);

/** Asserts the last operation applied without an error. */
export function expectApplied(document: WorkspaceDocument) {
  expect(lastOperation(document)?.error).toBeUndefined();
}

/** Asserts the last operation was refused with this code (and field). */
export function expectRefused(
  document: WorkspaceDocument,
  code: WorkspaceErrorCode,
  field?: string,
) {
  const error = lastOperation(document)?.error;
  expect(error, "the operation should have been refused").toBeTypeOf("string");
  const parsed = parseWorkspaceError(error!);
  expect(parsed?.code).toBe(code);
  expect(lastOperation(document)?.errorCode).toBe(code);
  if (field !== undefined) expect(parsed?.field).toBe(field);
}

export const bootstrap = (overrides: { at?: string } = {}) =>
  actions.bootstrap({
    appDriveId: APP_DRIVE,
    ledgerDriveId: LEDGER_DRIVE,
    name: "Acme",
    admin: { address: ADMIN, name: "Ada" },
    actor: OPERATOR,
    at: overrides.at ?? at(0),
  });

export function bootstrapped(): WorkspaceDocument {
  return apply(utils.createDocument(), bootstrap());
}

/** A fresh document on base-reducer 3, as reactor-created documents are. */
export function baseReducer3Document(): WorkspaceDocument {
  const document = utils.createDocument();
  return {
    ...document,
    header: {
      ...document.header,
      protocolVersions: {
        ...document.header.protocolVersions,
        "base-reducer": 3,
      },
    },
  };
}

export type MemberInput = {
  address: string;
  name: string;
  roles: ("admin" | "contributor" | "reviewer" | "payments")[];
};

export const TEAM: MemberInput[] = [
  { address: ADMIN, name: "Ada", roles: ["admin"] },
  { address: ALICE, name: "Alice", roles: ["contributor"] },
  { address: BOB, name: "Bob", roles: ["reviewer"] },
  { address: CAROL, name: "Carol", roles: ["payments"] },
  { address: DAVE, name: "Dave", roles: ["reviewer", "payments"] },
  { address: ERIN, name: "Erin", roles: ["contributor", "reviewer"] },
];

export function saveDirectory(
  document: WorkspaceDocument,
  change: {
    members?: MemberInput[];
    active?: boolean;
    name?: string;
    actor?: string;
    expectedRevision?: number;
    at?: string;
  } = {},
) {
  return actions.saveDirectory({
    expectedRevision: change.expectedRevision ?? document.state.global.revision,
    name: change.name ?? document.state.global.organization?.name ?? "Acme",
    members: change.members ?? document.state.global.members,
    active:
      change.active ?? document.state.global.organization?.active ?? false,
    actor: change.actor ?? ADMIN,
    at: change.at ?? at(1),
  });
}

/** Bootstrapped, the whole TEAM added and the workspace active. */
export function activeTeam(): WorkspaceDocument {
  const document = bootstrapped();
  const next = apply(
    document,
    saveDirectory(document, { members: TEAM, active: true }),
  );
  expectApplied(next);
  return next;
}

export type ClaimOverrides = {
  id?: string;
  submissionKey?: string;
  contentHash?: string;
  invoiceNo?: string;
  issuerName?: string | null;
  currency?: string;
  total?: number;
  evidence?: {
    ref: string;
    kind: "baseInvoice" | "timeTrackingReport" | "receipt";
    lineItemId?: string | null;
    label: string;
  }[];
  replaces?: string | null;
  changeNote?: string | null;
  maxIssued?: number;
  actor?: string;
  at?: string;
};

export const claim = (overrides: ClaimOverrides = {}) =>
  actions.claimSubmission({
    id: overrides.id ?? "sub_1",
    submissionKey: overrides.submissionKey ?? "key-1",
    contentHash: overrides.contentHash ?? "hash-1",
    summary: {
      invoiceNo: overrides.invoiceNo ?? "INV-1",
      issuerName:
        overrides.issuerName === undefined ? "Alice Ltd" : overrides.issuerName,
      currency: overrides.currency ?? "USD",
      total: overrides.total ?? 100,
    },
    evidence: overrides.evidence ?? [],
    replaces: overrides.replaces ?? null,
    changeNote: overrides.changeNote ?? null,
    maxIssued: overrides.maxIssued ?? 50,
    actor: overrides.actor ?? ALICE,
    at: overrides.at ?? at(10),
  });

export const attachInvoice = (id = "sub_1", documentId = `doc-${id}`) =>
  actions.attachInvoice({ id, documentId, actor: ALICE, at: at(11) });

export const publish = (id = "sub_1", minutes = 12) =>
  actions.publishSubmission({ id, actor: ALICE, at: at(minutes) });

/** Claim, attach and publish one submission: phase PUBLISHED, status ISSUED. */
export function submitted(
  document: WorkspaceDocument,
  overrides: ClaimOverrides = {},
): WorkspaceDocument {
  const id = overrides.id ?? "sub_1";
  const next = apply(
    document,
    claim(overrides),
    attachInvoice(id),
    publish(id),
  );
  expectApplied(next);
  return next;
}

export const record = (document: WorkspaceDocument, id = "sub_1") =>
  document.state.global.submissions.find((s) => s.id === id);

type TransitionAction =
  | "ACCEPT"
  | "REJECT"
  | "SCHEDULE"
  | "RECORD"
  | "ISSUE"
  | "PAY_AGAIN"
  | "CLOSE"
  | "CONFIRM"
  | "REPORT_ISSUE";

type SubmissionStatus =
  | "DRAFT"
  | "ISSUED"
  | "CANCELLED"
  | "ACCEPTED"
  | "REJECTED"
  | "PAYMENTSCHEDULED"
  | "PAYMENTSENT"
  | "PAYMENTISSUE"
  | "PAYMENTRECEIVED"
  | "PAYMENTCLOSED";

export const begin = (
  action: TransitionAction,
  actor: string,
  expectStatus: SubmissionStatus,
  options: {
    id?: string;
    transitionId?: string;
    at?: string;
    invoiceActionId?: string;
  } = {},
) =>
  actions.beginTransition({
    id: options.id ?? "sub_1",
    transitionId: options.transitionId ?? `t-${action}-${actor.slice(2, 6)}`,
    action,
    expectStatus,
    actor,
    at: options.at ?? at(20),
    ...(options.invoiceActionId
      ? { invoiceActionId: options.invoiceActionId }
      : {}),
  });

export const complete = (
  transitionId: string,
  options: {
    id?: string;
    outcome?: "APPLIED" | "FAILED";
    payAfter?: string | null;
    rejection?: { reason: string; final: boolean } | null;
    detail?: string | null;
    refused?: boolean;
    actor?: string;
    at?: string;
  } = {},
) =>
  actions.completeTransition({
    id: options.id ?? "sub_1",
    transitionId,
    outcome: options.outcome ?? "APPLIED",
    payAfter: options.payAfter ?? null,
    rejection: options.rejection ?? null,
    detail: options.detail ?? null,
    ...(options.refused !== undefined ? { refused: options.refused } : {}),
    actor: options.actor ?? OPERATOR,
    at: options.at ?? at(21),
  });

/** BEGIN then COMPLETE(APPLIED) of one decision; asserts both applied. */
export function decide(
  document: WorkspaceDocument,
  action: TransitionAction,
  actor: string,
  expectStatus: SubmissionStatus,
  options: {
    id?: string;
    payAfter?: string | null;
    rejection?: { reason: string; final: boolean } | null;
    detail?: string | null;
    minutes?: number;
  } = {},
): WorkspaceDocument {
  const transitionId = `t-${action}-${document.operations.global.length}`;
  const minutes = options.minutes ?? 20;
  let next = apply(
    document,
    begin(action, actor, expectStatus, {
      id: options.id,
      transitionId,
      at: at(minutes),
    }),
  );
  expectApplied(next);
  next = apply(
    next,
    complete(transitionId, {
      id: options.id,
      payAfter:
        action === "ACCEPT" ? (options.payAfter ?? at(minutes)) : undefined,
      rejection: options.rejection,
      detail: options.detail,
      at: at(minutes + 1),
    }),
  );
  expectApplied(next);
  return next;
}
