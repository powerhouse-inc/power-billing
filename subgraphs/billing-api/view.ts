/**
 * What each caller may see. Every response is built here from stored rows,
 * filtered by the caller's server-side roles; nothing else leaves the API.
 */
import {
  BILLING_PROTOCOL_VERSION,
  type HistoryEntry,
  type Member,
  type Role,
  type SubmissionAction,
  type SubmissionDetail,
  type SubmissionStatus,
  type SubmissionSummary,
  type Workspace,
} from "../../billing/protocol.js";
import type { WorkspaceState } from "./documents.js";
import type { BillingStore, StoredEvent, StoredSubmission } from "./store.js";

export const PAYMENT_QUEUE: readonly SubmissionStatus[] = [
  "ACCEPTED",
  "PAYMENTSCHEDULED",
  "PAYMENTSENT",
  "PAYMENTISSUE",
];

export type Viewer = { address: string; member: Member | null; now: Date };

export const has = (viewer: Viewer, role: Role) =>
  viewer.member?.roles.includes(role) ?? false;

/** Read rule: own (contributor), review queue (reviewer), payment queue (payments). */
export function canRead(viewer: Viewer, s: StoredSubmission): boolean {
  const own = s.contributor === viewer.address;
  if (own) return has(viewer, "contributor");
  if (has(viewer, "reviewer") && s.status === "ISSUED") return true;
  return has(viewer, "payments") && PAYMENT_QUEUE.includes(s.status);
}

export function actions(
  viewer: Viewer,
  s: StoredSubmission,
): SubmissionAction[] {
  const own = s.contributor === viewer.address;
  const out: SubmissionAction[] = [];
  if (!own && has(viewer, "reviewer") && s.status === "ISSUED")
    out.push("accept", "reject");
  if (!own && has(viewer, "payments")) {
    const payAfter = s.state.payAfter ? Date.parse(s.state.payAfter) : 0;
    if (s.status === "ACCEPTED" && payAfter <= viewer.now.getTime())
      out.push("schedulePayment");
    if (s.status === "PAYMENTSCHEDULED") out.push("recordPayment");
    if (s.status === "PAYMENTSCHEDULED" || s.status === "PAYMENTSENT")
      out.push("reportPaymentIssue");
  }
  if (own && has(viewer, "contributor") && s.status === "PAYMENTSENT")
    out.push("confirmReceipt");
  return out;
}

const nameOf = (members: readonly Member[], address: string) =>
  members.find((m) => m.address === address)?.name ?? null;

export function summary(
  viewer: Viewer,
  members: readonly Member[],
  s: StoredSubmission,
): SubmissionSummary {
  const last = s.state.rejections.at(-1);
  return {
    id: s.id,
    contributor: {
      address: s.contributor,
      name: nameOf(members, s.contributor) ?? "Former member",
    },
    invoiceNo: s.state.invoiceNo,
    issuerName: s.state.issuer.name ?? null,
    currency: s.state.currency,
    total: s.state.totalPriceTaxIncl,
    status: s.status,
    submittedAt: s.submittedAt,
    updatedAt: s.updatedAt,
    payAfter: s.state.payAfter ?? null,
    rejection: last ? { reason: last.reason, final: last.final } : null,
    replaces: s.replaces,
    replacedBy: s.replacedBy,
    can: actions(viewer, s),
  };
}

export function detail(
  viewer: Viewer,
  members: readonly Member[],
  s: StoredSubmission,
  events: readonly StoredEvent[],
): SubmissionDetail {
  const { state } = s;
  const history: HistoryEntry[] = events.map((e) => ({
    at: e.at,
    actor: e.actor,
    actorName: nameOf(members, e.actor),
    action: e.action,
    detail: e.detail,
    status: e.status,
  }));
  return {
    ...summary(viewer, members, s),
    documentId: null,
    invoice: {
      invoiceNo: state.invoiceNo,
      dateIssued: state.dateIssued ?? null,
      dateDue: state.dateDue ?? null,
      dateDelivered: state.dateDelivered ?? null,
      issuer: state.issuer,
      payer: state.payer,
      currency: state.currency,
      lineItems: state.lineItems,
      invoiceTags: state.invoiceTags,
      baseInvoice: state.baseInvoice ?? null,
      timeTrackingReport: state.timeTrackingReport ?? null,
      totalPriceTaxExcl: state.totalPriceTaxExcl,
      totalPriceTaxIncl: state.totalPriceTaxIncl,
    },
    evidence: s.evidence,
    payments: state.payments.map((p) => ({
      id: p.id,
      processorRef: p.processorRef ?? null,
      paymentDate: p.paymentDate ?? null,
      txnRef: p.txnRef || null,
      confirmed: p.confirmed,
      issue: p.issue || null,
      amount: p.amount ?? null,
    })),
    history,
  };
}

export async function workspaceView(
  getStore: () => Promise<BillingStore>,
  driveId: string,
  ws: WorkspaceState | null,
  viewer: Viewer,
  hostAdmin: boolean,
): Promise<Workspace> {
  const organization =
    ws?.organization && !ws.organization.retired ? ws.organization : null;
  const member = viewer.member;
  const members = organization ? (ws?.members ?? []) : [];
  const isMember = organization !== null && member !== null;
  const needsSubmissions =
    isMember &&
    (has(viewer, "contributor") ||
      has(viewer, "reviewer") ||
      has(viewer, "payments"));
  const store = needsSubmissions ? await getStore() : null;
  const list = async (rows: Promise<StoredSubmission[]>) =>
    (await rows)
      .filter((s) => canRead(viewer, s))
      .map((s) => summary(viewer, members, s));
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId,
    phase:
      organization === null
        ? "unconfigured"
        : organization.active
          ? "active"
          : "setup",
    me: {
      address: viewer.address,
      name: member?.name ?? null,
      roles: member?.roles ?? [],
      canBootstrap: organization === null && hostAdmin,
    },
    organization:
      organization && member
        ? { name: organization.name, active: organization.active }
        : null,
    directory:
      organization && ws && has(viewer, "admin")
        ? {
            name: organization.name,
            members: ws.members,
            active: organization.active,
            revision: ws.revision,
          }
        : null,
    mine:
      store && has(viewer, "contributor")
        ? await list(store.list(driveId, { contributor: viewer.address }))
        : [],
    review:
      store && has(viewer, "reviewer")
        ? await list(
            store.list(driveId, {
              statuses: ["ISSUED"],
              excludeContributor: viewer.address,
            }),
          )
        : [],
    payments:
      store && has(viewer, "payments")
        ? await list(
            store.list(driveId, {
              statuses: PAYMENT_QUEUE,
              excludeContributor: viewer.address,
            }),
          )
        : [],
    serverTime: viewer.now.toISOString(),
  };
}
