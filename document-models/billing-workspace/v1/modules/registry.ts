/**
 * Registry: the submission records behind every published invoice. A submit
 * is two-phase (D7): CLAIM reserves the id, the number, the replacement and the
 * cap; ATTACH links the invoice document; PUBLISH puts it into review, or
 * ABANDON releases the reservations. SYNC_STATUS repairs the status mirror,
 * except for a late decision, which SETTLE_LATE_TRANSITION records.
 */
import { ph } from "document-model";
import {
  billingWorkspaceModel,
  EvidenceKind,
  SubmissionStatus,
} from "../definition.js";
import {
  fail,
  DuplicateInvoice,
  Forbidden,
  IdempotencyConflict,
  InvalidInput,
  InvalidState,
  LimitReached,
  NotActive,
  NotFound,
} from "../errors.js";
import {
  assertLive,
  CHANGE_NOTE_MAX,
  EVIDENCE_LABEL_MAX,
  findRecord,
  hasRole,
  memberOf,
  REASON_MAX,
  sameAddress,
  SUBMISSION_KEY_MAX,
  SUMMARY_FIELD_MAX,
} from "./rules.js";

const actorAndTime = {
  actor: ph.EthereumAddress({ required: true }),
  at: ph.DateTime({ required: true }),
};

export const ClaimSubmissionInput = ph.input({
  fields: {
    /** "sub_" + sha256(contributor + ":" + submissionKey), computed by the API. */
    id: ph.OID({ required: true }),
    submissionKey: ph.String({ required: true }),
    /** Hash of the sanitized invoice, evidence and `replaces`. */
    contentHash: ph.String({ required: true }),
    summary: ph.ref(
      ph.input("ClaimSummaryInput", {
        fields: {
          invoiceNo: ph.String({ required: true }),
          issuerName: ph.String(),
          currency: ph.String({ required: true }),
          total: ph.Float({ required: true }),
        },
      }),
      { required: true },
    ),
    evidence: ph.list(
      ph.ref(
        ph.input("ClaimEvidenceInput", {
          fields: {
            ref: ph.String({ required: true }),
            kind: ph.ref(EvidenceKind, { required: true }),
            lineItemId: ph.OID(),
            label: ph.String({ required: true }),
          },
        }),
        { required: true },
      ),
      { required: true },
    ),
    replaces: ph.OID(),
    /** Required with `replaces` (A4): one line on what the correction changed. */
    changeNote: ph.String(),
    /** How many submissions one contributor may have waiting for review. */
    maxIssued: ph.Int({ required: true }),
    ...actorAndTime,
  },
});

export const AttachInvoiceInput = ph.input({
  fields: {
    id: ph.OID({ required: true }),
    documentId: ph.PHID({ required: true }),
    ...actorAndTime,
  },
});

export const PublishSubmissionInput = ph.input({
  fields: { id: ph.OID({ required: true }), ...actorAndTime },
});

export const AbandonSubmissionInput = ph.input({
  fields: {
    id: ph.OID({ required: true }),
    reason: ph.String({ required: true }),
    ...actorAndTime,
  },
});

export const SyncStatusInput = ph.input({
  fields: {
    id: ph.OID({ required: true }),
    status: ph.ref(SubmissionStatus, { required: true }),
    ...actorAndTime,
  },
});

export const billingWorkspaceRegistry = billingWorkspaceModel.module(
  "registry",
  {
    description: "Claim, publish and abandon submission records.",
    operations: ({ global }) => ({
      claimSubmission: global({
        description:
          "Reserve a submission: idempotent per id, with the invoice number, replacement, cap and evidence rules.",
        input: ClaimSubmissionInput,
        errors: [
          InvalidState,
          Forbidden,
          NotActive,
          IdempotencyConflict,
          NotFound,
          InvalidInput,
          DuplicateInvoice,
          LimitReached,
        ],
        reduce(state, input, { errors }) {
          const organization = assertLive(
            state.organization,
            errors.InvalidState,
          );
          const actor = input.actor.toLowerCase();
          const member = memberOf(state.members, actor);
          if (!member) {
            fail(
              errors.Forbidden,
              "You are not a member of this organization.",
            );
          }
          if (!hasRole(state.members, actor, "contributor")) {
            fail(errors.Forbidden, "Only contributors can submit invoices.");
          }
          if (!organization.active) {
            fail(errors.NotActive, "Billing is not active yet.");
          }
          if (input.submissionKey.length > SUBMISSION_KEY_MAX) {
            fail(
              errors.InvalidInput,
              `Keep the submission key to ${SUBMISSION_KEY_MAX} characters.`,
              "submissionKey",
            );
          }
          for (const [field, value] of [
            ["invoiceNo", input.summary.invoiceNo],
            ["issuerName", input.summary.issuerName],
            ["currency", input.summary.currency],
          ] as const) {
            if (value != null && value.length > SUMMARY_FIELD_MAX) {
              fail(
                errors.InvalidInput,
                `Keep the summary field to ${SUMMARY_FIELD_MAX} characters.`,
                `summary.${field}`,
              );
            }
          }
          for (const [index, item] of input.evidence.entries()) {
            if (item.label.length > EVIDENCE_LABEL_MAX) {
              fail(
                errors.InvalidInput,
                `Keep the evidence label to ${EVIDENCE_LABEL_MAX} characters.`,
                `evidence.${index}.label`,
              );
            }
          }

          const existing = findRecord(state.submissions, input.id);
          if (existing) {
            const sameClaim =
              sameAddress(existing.contributor, actor) &&
              existing.submissionKey === input.submissionKey;
            if (
              !sameClaim ||
              (existing.phase !== "ABANDONED" &&
                existing.contentHash !== input.contentHash)
            ) {
              fail(
                errors.IdempotencyConflict,
                "This draft revision was already submitted with different content.",
              );
            }
            // The same claim again (a retry or a racing device): no change.
            // An abandoned claim is taken over below.
            if (existing.phase !== "ABANDONED") return;
          }
          if (
            state.submissions.some(
              (s) =>
                s.id !== input.id &&
                s.phase !== "ABANDONED" &&
                sameAddress(s.contributor, actor) &&
                s.submissionKey === input.submissionKey,
            )
          ) {
            fail(
              errors.IdempotencyConflict,
              "This draft revision was already submitted under another record.",
            );
          }

          const invoiceNoKey = input.summary.invoiceNo.toLowerCase();
          const replaces = input.replaces ?? null;
          const changeNote = input.changeNote?.trim() ?? "";
          const replaced =
            replaces === null ? null : findRecord(state.submissions, replaces);
          if (replaces !== null) {
            if (!replaced || !sameAddress(replaced.contributor, actor)) {
              return fail(
                errors.NotFound,
                "No submission with this id is available to you.",
              );
            }
            if (
              replaced.phase !== "PUBLISHED" ||
              replaced.status !== "REJECTED" ||
              replaced.finalRejected ||
              replaced.replacedBy !== null
            ) {
              fail(
                errors.InvalidState,
                "Only a returned, not finally rejected, submission can be replaced once.",
              );
            }
            if (changeNote === "" || /[\r\n]/.test(changeNote)) {
              fail(
                errors.InvalidInput,
                "Describe what the correction changed in one line.",
                "changeNote",
              );
            }
            if (changeNote.length > CHANGE_NOTE_MAX) {
              fail(
                errors.InvalidInput,
                `Keep the change note to ${CHANGE_NOTE_MAX} characters.`,
                "changeNote",
              );
            }
            if (invoiceNoKey !== replaced.invoiceNoKey) {
              fail(
                errors.InvalidInput,
                "A correction keeps the invoice number.",
                "summary.invoiceNo",
              );
            }
          } else if (changeNote !== "") {
            fail(
              errors.InvalidInput,
              "Only a correction carries a change note.",
              "changeNote",
            );
          }

          const mine = state.submissions.filter(
            (s) =>
              s.id !== input.id &&
              s.phase !== "ABANDONED" &&
              sameAddress(s.contributor, actor),
          );
          const sameNumber = mine.filter(
            (s) => s.invoiceNoKey === invoiceNoKey,
          );
          const rejected = sameNumber.filter((s) => s.status === "REJECTED");
          if (rejected.some((s) => s.finalRejected)) {
            fail(
              errors.DuplicateInvoice,
              "This invoice number was finally rejected and cannot be submitted again.",
            );
          }
          if (
            rejected.length > 0 &&
            !rejected.some((s) => s.id === replaces && s.replacedBy === null)
          ) {
            fail(
              errors.DuplicateInvoice,
              "This invoice number was returned. Submit the corrected invoice as a replacement of the returned one.",
            );
          }
          if (sameNumber.some((s) => s.status !== "REJECTED")) {
            fail(
              errors.DuplicateInvoice,
              "You already have a live submission with this invoice number.",
            );
          }

          const waiting = mine.filter(
            (s) =>
              s.phase === "PUBLISHING" ||
              (s.phase === "PUBLISHED" && s.status === "ISSUED"),
          ).length;
          if (waiting >= input.maxIssued) {
            fail(
              errors.LimitReached,
              `You already have ${input.maxIssued} submissions waiting for review.`,
            );
          }

          for (const [index, item] of input.evidence.entries()) {
            const usedByOther = state.submissions.some(
              (s) =>
                !sameAddress(s.contributor, actor) &&
                s.evidence.some((e) => e.ref === item.ref),
            );
            if (usedByOther) {
              fail(
                errors.InvalidInput,
                "This attachment cannot be used. Upload the file again.",
                `evidence.${index}.ref`,
              );
            }
          }

          const next = {
            id: input.id,
            documentId: null,
            contributor: actor,
            contributorName: member.name,
            submissionKey: input.submissionKey,
            contentHash: input.contentHash,
            invoiceNoKey,
            phase: "PUBLISHING" as const,
            status: "DRAFT" as const,
            summary: {
              invoiceNo: input.summary.invoiceNo,
              issuerName: input.summary.issuerName ?? null,
              currency: input.summary.currency,
              total: input.summary.total,
            },
            evidence: input.evidence.map((item) => ({
              ref: item.ref,
              kind: item.kind,
              lineItemId: item.lineItemId ?? null,
              label: item.label,
            })),
            payAfter: null,
            rejection: null,
            finalRejected: false,
            replaces,
            replacedBy: null,
            changeNote: replaced ? changeNote : null,
            round: replaced ? replaced.round + 1 : 1,
            chainStartedAt: replaced ? replaced.chainStartedAt : input.at,
            pending: null,
            failed: null,
            events: [],
            abandonReason: null,
            submittedAt: input.at,
            updatedAt: input.at,
          };
          if (replaced) replaced.replacedBy = input.id;
          if (existing) {
            Object.assign(existing, next);
          } else {
            state.submissions.push(next);
          }
        },
      }),

      attachInvoice: global({
        description:
          "Link the created invoice document to a publishing record. Idempotent.",
        input: AttachInvoiceInput,
        errors: [InvalidState, NotFound],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          const found = findRecord(state.submissions, input.id);
          if (!found) {
            return fail(errors.NotFound, "No submission with this id.");
          }
          if (found.documentId === input.documentId) return;
          if (found.phase !== "PUBLISHING" || found.documentId !== null) {
            fail(
              errors.InvalidState,
              "This submission already has another invoice document or is no longer being published.",
            );
          }
          found.documentId = input.documentId;
          found.updatedAt = input.at;
        },
      }),

      publishSubmission: global({
        description:
          "Put a publishing record with its invoice document into review. Idempotent.",
        input: PublishSubmissionInput,
        errors: [InvalidState, NotFound],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          const found = findRecord(state.submissions, input.id);
          if (!found) {
            return fail(errors.NotFound, "No submission with this id.");
          }
          if (found.phase === "PUBLISHED") return;
          if (found.phase !== "PUBLISHING" || found.documentId === null) {
            fail(
              errors.InvalidState,
              "Only a submission being published, with its invoice document, can be published.",
            );
          }
          found.phase = "PUBLISHED";
          found.status = "ISSUED";
          found.updatedAt = input.at;
          found.events.push({
            at: input.at,
            actor: found.contributor,
            action: "SUBMITTED",
            detail: null,
            status: "ISSUED",
          });
        },
      }),

      abandonSubmission: global({
        description:
          "Give up a publishing record: releases its number and its replacement. Idempotent.",
        input: AbandonSubmissionInput,
        errors: [InvalidState, NotFound, InvalidInput],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          const found = findRecord(state.submissions, input.id);
          if (!found) {
            return fail(errors.NotFound, "No submission with this id.");
          }
          if (input.reason.length > REASON_MAX) {
            fail(
              errors.InvalidInput,
              `Keep the reason to ${REASON_MAX} characters.`,
              "reason",
            );
          }
          if (found.phase === "ABANDONED") return;
          if (found.phase !== "PUBLISHING") {
            fail(
              errors.InvalidState,
              "A published submission cannot be abandoned.",
            );
          }
          found.phase = "ABANDONED";
          found.abandonReason = input.reason;
          found.updatedAt = input.at;
          // Release the replacement this claim reserved.
          for (const other of state.submissions) {
            if (other.replacedBy === found.id) other.replacedBy = null;
          }
        },
      }),

      syncStatus: global({
        description:
          "Repair: set the status mirror to the invoice document's status.",
        input: SyncStatusInput,
        errors: [InvalidState, NotFound, InvalidInput],
        reduce(state, input, { errors }) {
          assertLive(state.organization, errors.InvalidState);
          const found = findRecord(state.submissions, input.id);
          if (!found) {
            return fail(errors.NotFound, "No submission with this id.");
          }
          if (found.phase !== "PUBLISHED" || found.pending !== null) {
            fail(
              errors.InvalidState,
              "Only a published submission without a decision in flight can be synced.",
            );
          }
          if (input.status === "DRAFT" || input.status === "CANCELLED") {
            fail(
              errors.InvalidInput,
              "A published submission cannot be synced to this status.",
              "status",
            );
          }
          // 14 M1: while a failed decision's job may still apply, any drift
          // may be that job, which only SETTLE_LATE_TRANSITION records.
          if (found.failed != null) {
            fail(
              errors.InvalidState,
              "A failed decision on this submission is settled or dismissed first, not by a status sync.",
            );
          }
          if (found.status === input.status) return;
          // Decisions: only COMPLETE or SETTLE_LATE_TRANSITION record them,
          // with the decision's own actor, pay-after and rejection.
          if (input.status === "ACCEPTED" || input.status === "REJECTED") {
            fail(
              errors.InvalidInput,
              "An acceptance or rejection is recorded by its decision, not by a status sync.",
              "status",
            );
          }
          found.status = input.status;
          found.updatedAt = input.at;
        },
      }),
    }),
  },
);
