/**
 * Runs the installed Invoice model's own reducer on the server, so a
 * submission's totals, status and transitions follow the model rather than
 * anything a client claims. Nothing here touches the reactor or a drive.
 */
import {
  Invoice,
  type InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import type { Evidence } from "../../billing/protocol.js";
import { fail } from "./errors.js";
import type { SanitizedInvoice } from "./validation.js";

type InvoiceDocument = ReturnType<typeof Invoice.utils.createDocument>;
type InvoiceAction = Parameters<typeof Invoice.reducer>[1];

function apply(
  document: InvoiceDocument,
  action: InvoiceAction,
): InvoiceDocument {
  let next: InvoiceDocument;
  try {
    next = Invoice.reducer(document, action);
  } catch (error) {
    return fail("INVALID_STATE", reason(error));
  }
  const error = next.operations.global.at(-1)?.error;
  if (error) fail("INVALID_STATE", reason(error));
  return next;
}

function reason(error: unknown): string {
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";
  // Model messages are short and generic ("Invalid transition from X to Y").
  return message && message.length <= 200
    ? `The invoice model refused the change: ${message}`
    : "The invoice model refused the change.";
}

function fromState(state: InvoiceState): InvoiceDocument {
  return Invoice.utils.createDocument(
    Invoice.utils.createState({ global: structuredClone(state) }),
  );
}

/**
 * Builds the organization copy: allow-listed fields, line items priced by the
 * model, only the selected attachments, then ISSUE.
 */
export function buildIssuedInvoice(
  invoice: SanitizedInvoice,
  evidence: readonly Evidence[],
  today: string,
): InvoiceState {
  let document = Invoice.utils.createDocument(
    Invoice.utils.createState({
      global: {
        ...Invoice.utils.createState().global,
        currency: invoice.currency,
        dateDue: invoice.dateDue,
        dateDelivered: invoice.dateDelivered,
        issuer: invoice.issuer,
        payer: invoice.payer,
      },
    }),
  );
  for (const item of invoice.lineItems) {
    document = apply(
      document,
      Invoice.actions.addLineItem({
        id: item.id,
        description: item.description,
        quantity: item.quantity,
        currency: invoice.currency,
        taxPercent: item.taxPercent,
        ...(item.unitPriceTaxExcl !== null
          ? { unitPriceTaxExcl: item.unitPriceTaxExcl }
          : { unitPriceTaxIncl: item.unitPriceTaxIncl ?? 0 }),
      }),
    );
    for (const tag of item.tags) {
      document = apply(
        document,
        Invoice.actions.setLineItemTag({
          lineItemId: item.id,
          dimension: tag.dimension,
          value: tag.value,
          label: tag.label,
        }),
      );
    }
  }
  for (const tag of invoice.invoiceTags) {
    document = apply(
      document,
      Invoice.actions.setInvoiceTag({
        dimension: tag.dimension,
        value: tag.value,
        label: tag.label,
      }),
    );
  }
  for (const item of evidence) {
    const ref = item.ref as `attachment://v${number}:${string}`;
    if (item.kind === "baseInvoice") {
      document = apply(
        document,
        Invoice.actions.setBaseInvoice({ baseInvoice: ref }),
      );
    } else if (item.kind === "timeTrackingReport") {
      document = apply(
        document,
        Invoice.actions.setTimeTrackingReport({ timeTrackingReport: ref }),
      );
    } else {
      document = apply(
        document,
        Invoice.actions.addLineItemReceipt({
          lineItemId: item.lineItemId!,
          receipt: ref,
        }),
      );
    }
  }
  document = apply(
    document,
    Invoice.actions.issue({
      invoiceNo: invoice.invoiceNo,
      dateIssued: invoice.dateIssued ?? today,
    }),
  );
  const state = document.state.global;
  if (state.status !== "ISSUED")
    fail("INVALID_STATE", "The invoice could not be issued.");
  return structuredClone(state);
}

export type Transition =
  | { type: "accept"; payAfter: string }
  | { type: "reject"; id: string; reason: string; final: boolean }
  | {
      type: "schedulePayment";
      id: string;
      processorRef: string;
      paymentDate: string | null;
    }
  | { type: "registerPaymentTx"; id: string; txRef: string; timestamp: string }
  | { type: "reportPaymentIssue"; id: string; issue: string }
  | { type: "confirmPayment"; id: string; amount: number };

/** Applies one workflow transition with the model's reducer. */
export function transition(
  state: InvoiceState,
  change: Transition,
): InvoiceState {
  const document = fromState(state);
  let action: InvoiceAction;
  switch (change.type) {
    case "accept":
      action = Invoice.actions.accept({ payAfter: change.payAfter });
      break;
    case "reject":
      action = Invoice.actions.reject({
        id: change.id,
        reason: change.reason,
        final: change.final,
      });
      break;
    case "schedulePayment":
      action = Invoice.actions.schedulePayment({
        id: change.id,
        processorRef: change.processorRef,
        paymentDate: change.paymentDate,
      });
      break;
    case "registerPaymentTx":
      action = Invoice.actions.registerPaymentTx({
        id: change.id,
        txRef: change.txRef,
        timestamp: change.timestamp,
      });
      break;
    case "reportPaymentIssue":
      action = Invoice.actions.reportPaymentIssue({
        id: change.id,
        issue: change.issue,
      });
      break;
    case "confirmPayment":
      action = Invoice.actions.confirmPayment({
        id: change.id,
        amount: change.amount,
      });
      break;
  }
  return structuredClone(apply(document, action).state.global);
}
