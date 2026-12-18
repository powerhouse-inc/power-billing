/**
 * Transitions: the gate for every decision on a published invoice (D7). The
 * API runs BEGIN_TRANSITION, then the invoice document's own action, then
 * COMPLETE_TRANSITION with the outcome. BEGIN runs in the same queue as
 * SAVE_DIRECTORY, so a member removed before it is refused, and `pending`
 * plus `expectStatus` let only one of two racing decisions through. A FAILED
 * COMPLETE keeps the decision in `failed`; when its invoice job applied after
 * all, SETTLE_LATE_TRANSITION records it as that decision (07e review H1).
 * While `failed` is set nobody else may begin a decision on the record, so a
 * job that lands late is always that decision's (14 M1). A retry sends the
 * same invoice action id, so at most one of its jobs applies (14 V2);
 * DISMISS clears it once repair has shown that none can apply (14 V1).
 */
import type { SourceOf } from "document-model";
import { ph } from "document-model";
import {
  billingWorkspaceModel,
  type HistoryAction,
  type SubmissionRecord,
  SubmissionStatus,
  TransitionAction,
  TransitionOutcome,
} from "../definition.js";
import {
  fail,
  Forbidden,
  InvalidInput,
  InvalidState,
  NotFound,
  PayAfterNotReached,
  SelfAction,
} from "../errors.js";
import {
  assertLive,
  DETAIL_MAX,
  findRecord,
  hasRole,
  mayReviewOwn,
  REASON_MAX,
  sameAddress,
  type Role,
} from "./rules.js";

type Action = SourceOf<typeof TransitionAction>;
type Status = SourceOf<typeof SubmissionStatus>;

type Rule = {
  /**
   * A role held by an actor who is not the owner (with one exception: an
   * administrator reviewing their own invoice, ADR 0026), or "owner".
   */
  by: Exclude<Role, "admin" | "contributor"> | "owner";
  from: readonly Status[];
  /** The invoice status the invoice model's action reaches. */
  to: Status;
  event: SourceOf<typeof HistoryAction>;
};

/** Who may take each decision from which status (invoice v2 permitted transitions). */
export const TRANSITION_RULES: Readonly<Record<Action, Rule>> = {
  ACCEPT: {
    by: "reviewer",
    from: ["ISSUED"],
    to: "ACCEPTED",
    event: "ACCEPTED",
  },
  REJECT: {
    by: "reviewer",
    from: ["ISSUED"],
    to: "REJECTED",
    event: "REJECTED",
  },
  SCHEDULE: {
    by: "payments",
    from: ["ACCEPTED"],
    to: "PAYMENTSCHEDULED",
    event: "PAYMENT_SCHEDULED",
  },
  RECORD: {
    by: "payments",
    from: ["PAYMENTSCHEDULED"],
    to: "PAYMENTSENT",
    event: "PAYMENT_RECORDED",
  },
  ISSUE: {
    by: "payments",
    from: ["PAYMENTSCHEDULED", "PAYMENTSENT"],
    to: "PAYMENTISSUE",
    event: "PAYMENT_ISSUE",
  },
  PAY_AGAIN: {
    by: "payments",
    from: ["PAYMENTISSUE", "PAYMENTCLOSED"],
    to: "ACCEPTED",
    event: "PAYMENT_REAPPROVED",
  },
  CLOSE: {
    by: "payments",
    from: ["ACCEPTED", "PAYMENTSCHEDULED", "PAYMENTISSUE"],
    to: "PAYMENTCLOSED",
    event: "PAYMENT_CLOSED",
  },
  CONFIRM: {
    by: "owner",
    from: ["PAYMENTSENT"],
    to: "PAYMENTRECEIVED",
    event: "RECEIPT_CONFIRMED",
  },
  REPORT_ISSUE: {
    by: "owner",
    from: ["PAYMENTSENT"],
    to: "PAYMENTISSUE",
    event: "PAYMENT_ISSUE",
  },
};

export const BeginTransitionInput = ph.input({
  fields: {
    id: ph.OID({ required: true }),
    /** Chosen by the API; COMPLETE_TRANSITION must name it. */
    transitionId: ph.OID({ required: true }),
    action: ph.ref(TransitionAction, { required: true }),
    /** The status the actor saw; refused when it moved. */
    expectStatus: ph.ref(SubmissionStatus, { required: true }),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
    /** The id of the invoice action this decision sends (14 M1). */
    invoiceActionId: ph.OID(),
  },
});

const CompleteRejectionInput = ph.input("CompleteRejectionInput", {
  fields: {
    reason: ph.String({ required: true }),
    final: ph.Boolean({ required: true }),
  },
});

export const CompleteTransitionInput = ph.input({
  fields: {
    id: ph.OID({ required: true }),
    transitionId: ph.OID({ required: true }),
    /** Whether the invoice document applied its action. */
    outcome: ph.ref(TransitionOutcome, { required: true }),
    /** Required for an APPLIED ACCEPT. */
    payAfter: ph.DateTime(),
    /** Required for an APPLIED REJECT. */
    rejection: ph.ref(CompleteRejectionInput),
    /** History detail: pay-after, reason, processor or tx ref, closure reason. */
    detail: ph.String(),
    /**
     * For FAILED: the invoice job ran and the invoice model refused the
     * action, so it can never apply and nothing is kept in `failed`.
     */
    refused: ph.Boolean(),
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const SettleLateTransitionInput = ph.input({
  fields: {
    id: ph.OID({ required: true }),
    /** The transition that completed FAILED (`failed.transitionId`). */
    transitionId: ph.OID({ required: true }),
    /** Required for a late ACCEPT: the invoice's pay-after date. */
    payAfter: ph.DateTime(),
    /** Required for a late REJECT: the invoice's last rejection. */
    rejection: ph.ref(CompleteRejectionInput),
    detail: ph.String(),
    /** Who repairs it; the event keeps the decision's own actor. */
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const DismissFailedTransitionInput = ph.input({
  fields: {
    id: ph.OID({ required: true }),
    /** The transition that completed FAILED (`failed.transitionId`). */
    transitionId: ph.OID({ required: true }),
    /** Who repairs it. */
    actor: ph.EthereumAddress({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

type Decided = NonNullable<SourceOf<typeof SubmissionRecord>["pending"]>;
/** The fields of a record (the reducer's draft) that a decision writes. */
type SubmissionDraft = {
  status: Status;
  payAfter?: string | null;
  rejection?: { reason: string; final: boolean; by: string; at: string } | null;
  finalRejected: boolean;
  pending?: Decided | null;
  failed?: Decided | null;
  updatedAt: string;
  events: {
    at: string;
    actor: string;
    action: SourceOf<typeof HistoryAction>;
    detail?: string | null;
    status: Status;
  }[];
};
type ErrorType = Parameters<typeof fail>[0];

/**
 * What an APPLIED decision records, for COMPLETE_TRANSITION and for
 * SETTLE_LATE_TRANSITION alike: the pay-after date of an ACCEPT, the
 * rejection of a REJECT, the new status and the event with the decision's
 * own actor, which the separation policy and "decided" read.
 */
function recordApplied(
  found: SubmissionDraft,
  decided: Decided,
  input: {
    payAfter?: string | null;
    rejection?: { reason: string; final: boolean } | null;
    detail?: string | null;
    at: string;
  },
  InvalidInput: ErrorType,
): void {
  if (input.detail != null && input.detail.length > DETAIL_MAX) {
    fail(
      InvalidInput,
      `Keep the detail to ${DETAIL_MAX} characters.`,
      "detail",
    );
  }
  const rule = TRANSITION_RULES[decided.action];
  if (decided.action === "ACCEPT") {
    if (input.payAfter == null) {
      fail(InvalidInput, "An acceptance needs a pay-after date.", "payAfter");
    }
    found.payAfter = input.payAfter;
  }
  if (decided.action === "REJECT") {
    const rejection = input.rejection;
    if (rejection == null) {
      return fail(InvalidInput, "A rejection needs a reason.", "rejection");
    }
    const reason = rejection.reason.trim();
    if (reason === "") {
      fail(InvalidInput, "A rejection needs a reason.", "rejection.reason");
    }
    if (reason.length > REASON_MAX) {
      fail(
        InvalidInput,
        `Keep the rejection reason to ${REASON_MAX} characters.`,
        "rejection.reason",
      );
    }
    found.rejection = {
      reason,
      final: rejection.final,
      by: decided.actor,
      at: input.at,
    };
    found.finalRejected = rejection.final;
  }
  found.status = rule.to;
  found.pending = null;
  found.failed = null;
  found.updatedAt = input.at;
  found.events.push({
    at: input.at,
    actor: decided.actor,
    action: rule.event,
    detail: input.detail ?? null,
    status: rule.to,
  });
}

export const billingWorkspaceTransitions = billingWorkspaceModel.module(
  "transitions",
  {
    description: "Begin and complete decisions on published invoices.",
    operations: ({ global }) => ({
      beginTransition: global({
        description:
          "Check role, self-action, policy and status, and mark the decision pending.",
        input: BeginTransitionInput,
        errors: [
          InvalidState,
          NotFound,
          Forbidden,
          SelfAction,
          PayAfterNotReached,
        ],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          const found = findRecord(state.submissions, input.id);
          if (!found) {
            return fail(
              errors.NotFound,
              "No submission with this id is available to you.",
            );
          }
          const rule = TRANSITION_RULES[input.action];
          const actor = input.actor.toLowerCase();
          const own = sameAddress(found.contributor, actor);
          if (rule.by === "owner") {
            // The owner keeps the owner's actions on their own invoice whatever their current roles or membership (ADR 0008); submitting needs the contributor role.
            if (!own) {
              fail(errors.Forbidden, "Your role does not allow this.");
            }
          } else {
            if (!hasRole(state.members, actor, rule.by)) {
              fail(errors.Forbidden, "Your role does not allow this.");
            }
            if (own && !mayReviewOwn(state, actor, rule.by)) {
              fail(
                errors.SelfAction,
                "Nobody can approve or pay their own invoice.",
              );
            }
          }
          if (
            found.phase !== "PUBLISHED" ||
            found.replacedBy !== null ||
            found.pending !== null ||
            found.status !== input.expectStatus ||
            !rule.from.includes(found.status)
          ) {
            fail(
              errors.InvalidState,
              `This submission is ${found.status.toLowerCase()} and cannot change that way.`,
            );
          }
          // 14 M1: a failed decision's job may still apply. Only its actor
          // may retry it, so whichever job lands is the same decision by the
          // same person; anyone else waits until it is settled or dismissed.
          const late = found.failed;
          if (
            late != null &&
            (late.action !== input.action || !sameAddress(late.actor, actor))
          ) {
            fail(
              errors.InvalidState,
              "An earlier decision on this submission has not been settled yet.",
            );
          }
          // 14 V2: a retry sends the failed decision's own invoice action id
          // again, so the reactor's duplicate-action check applies at most
          // one of its jobs, and settling it leaves none that can still land.
          const sent = late?.invoiceActionIds ?? [];
          if (
            sent.length > 0 &&
            (input.invoiceActionId == null ||
              !sent.includes(input.invoiceActionId))
          ) {
            fail(
              errors.InvalidState,
              "A retry must send the earlier decision's invoice action again.",
            );
          }
          if (
            rule.by === "payments" &&
            state.policies.separateApproverAndPayer &&
            found.events.some(
              (event) =>
                event.action === "ACCEPTED" && sameAddress(event.actor, actor),
            )
          ) {
            fail(
              errors.SelfAction,
              "Payment must be made by someone other than the approver.",
            );
          }
          if (
            input.action === "SCHEDULE" &&
            found.payAfter != null &&
            Date.parse(input.at) < Date.parse(found.payAfter)
          ) {
            fail(
              errors.PayAfterNotReached,
              "This invoice cannot be paid before its pay-after date.",
            );
          }
          // `invoiceActionIds` is left out, not null, when BEGIN names no
          // invoice action (nullable state field).
          type Pending = NonNullable<
            (typeof state.submissions)[number]["pending"]
          >;
          const next = {
            transitionId: input.transitionId,
            action: input.action,
            actor,
            at: input.at,
          } as Pending;
          if (input.invoiceActionId != null) {
            next.invoiceActionIds = [input.invoiceActionId];
          }
          found.pending = next;
        },
      }),

      completeTransition: global({
        description:
          "Record the invoice action's outcome: APPLIED moves the mirror and adds an event; both clear the pending decision.",
        input: CompleteTransitionInput,
        errors: [InvalidState, NotFound, InvalidInput],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          const found = findRecord(state.submissions, input.id);
          if (!found) {
            return fail(errors.NotFound, "No submission with this id.");
          }
          const pending = found.pending;
          if (pending?.transitionId !== input.transitionId) {
            return fail(
              errors.InvalidState,
              "No decision with this transition id is in flight.",
            );
          }
          if (input.outcome === "FAILED") {
            if (input.detail != null && input.detail.length > DETAIL_MAX) {
              fail(
                errors.InvalidInput,
                `Keep the detail to ${DETAIL_MAX} characters.`,
                "detail",
              );
            }
            found.pending = null;
            // A refused job can never apply: nothing more to keep.
            if (input.refused === true) return;
            if (found.failed != null) {
              // A retry by the same actor (BEGIN allows no other): its job
              // joins the failed decision's.
              found.failed.invoiceActionIds = [
                ...new Set([
                  ...(found.failed.invoiceActionIds ?? []),
                  ...(pending.invoiceActionIds ?? []),
                ]),
              ];
              found.failed.retriedAt = pending.at;
              return;
            }
            // Kept, so a job that applies after all is settled as this decision.
            found.failed = { ...pending };
            return;
          }
          recordApplied(found, pending, input, errors.InvalidInput);
        },
      }),

      settleLateTransition: global({
        description:
          "Repair: record a decision that completed FAILED but whose invoice job applied afterwards, exactly as an APPLIED COMPLETE would, with the decision's own actor.",
        input: SettleLateTransitionInput,
        errors: [InvalidState, NotFound, InvalidInput],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          const found = findRecord(state.submissions, input.id);
          if (!found) {
            return fail(errors.NotFound, "No submission with this id.");
          }
          const failed = found.failed;
          if (failed?.transitionId !== input.transitionId) {
            return fail(
              errors.InvalidState,
              "No failed decision with this transition id can be settled.",
            );
          }
          if (
            found.phase !== "PUBLISHED" ||
            found.pending !== null ||
            !TRANSITION_RULES[failed.action].from.includes(found.status)
          ) {
            fail(
              errors.InvalidState,
              `This submission is ${found.status.toLowerCase()} and the late decision no longer applies to it.`,
            );
          }
          recordApplied(found, failed, input, errors.InvalidInput);
        },
      }),

      dismissFailedTransition: global({
        description:
          "Repair: forget a failed decision once no job sent for it can apply: the invoice's operations show each refused, or the reactor shows each failed or lost.",
        input: DismissFailedTransitionInput,
        errors: [InvalidState, NotFound],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          const found = findRecord(state.submissions, input.id);
          if (!found) {
            return fail(errors.NotFound, "No submission with this id.");
          }
          if (
            found.failed?.transitionId !== input.transitionId ||
            found.pending !== null
          ) {
            fail(
              errors.InvalidState,
              "No failed decision with this transition id can be dismissed.",
            );
          }
          found.failed = null;
          found.updatedAt = input.at;
        },
      }),
    }),
  },
);
