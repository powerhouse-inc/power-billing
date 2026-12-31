/**
 * The `powerhouse/invoice` actions billing-api dispatches, and their dry run.
 * A submission's invoice is built with the installed model's own actions
 * (design 07 D1): the dry run applies exactly the list the API later
 * dispatches to the real document, so an unissuable invoice creates nothing
 * and the published document holds what the dry run showed.
 */
import { createHash } from "node:crypto";
import {
  Invoice,
  type InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import type { ClosureReason, Evidence } from "../../billing/protocol.js";
import { fail } from "./errors.js";
import type { SanitizedInvoice } from "./validation.js";

type InvoiceDocument = ReturnType<typeof Invoice.utils.createDocument>;
export type InvoiceAction = Parameters<typeof Invoice.reducer>[1];
export type { InvoiceState };

type Party = SanitizedInvoice["issuer"];
type Bank = NonNullable<NonNullable<Party["paymentRouting"]>["bank"]>;

/** The parts of a model's reason that say nothing to a person. */
const MODEL_WORDS = /transition|\binput\b|\bID\b|[a-z][A-Z]|[A-Z]{5}/;

/** The model's refusal, with its reason where that is written for people. */
export function refusal(error: unknown): string {
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";
  // Model messages are short and generic ("Invalid transition from X to Y").
  if (message && message.length <= 200 && !MODEL_WORDS.test(message))
    return `The invoice does not allow this: ${message.replace(/\.$/, "")}.`;
  console.error("The invoice model refused a change:", message);
  return "This invoice cannot be changed that way. Reload to see where it stands.";
}

function apply(
  document: InvoiceDocument,
  action: InvoiceAction,
): InvoiceDocument {
  let next: InvoiceDocument;
  try {
    next = Invoice.reducer(document, action);
  } catch (error) {
    return fail("INVALID_STATE", refusal(error));
  }
  const error = next.operations.global.at(-1)?.error;
  if (error) fail("INVALID_STATE", refusal(error));
  return next;
}

function fromState(state: InvoiceState): InvoiceDocument {
  return Invoice.utils.createDocument(
    Invoice.utils.createState({ global: structuredClone(state) }),
  );
}

/** Only the fields that are set, so the reducer keeps its defaults for the rest. */
function present<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, field]) => field !== null && field !== undefined,
    ),
  ) as Partial<T>;
}

function bankInput(bank: Bank) {
  const intermediary = bank.intermediaryBank;
  return present({
    name: bank.name,
    streetAddress: bank.address.streetAddress,
    extendedAddress: bank.address.extendedAddress,
    city: bank.address.city,
    postalCode: bank.address.postalCode,
    country: bank.address.country,
    stateProvince: bank.address.stateProvince,
    ABA: bank.ABA,
    BIC: bank.BIC,
    SWIFT: bank.SWIFT,
    accountNum: bank.accountNum,
    accountType: bank.accountType,
    beneficiary: bank.beneficiary,
    memo: bank.memo,
    nameIntermediary: intermediary?.name,
    streetAddressIntermediary: intermediary?.address.streetAddress,
    extendedAddressIntermediary: intermediary?.address.extendedAddress,
    cityIntermediary: intermediary?.address.city,
    postalCodeIntermediary: intermediary?.address.postalCode,
    countryIntermediary: intermediary?.address.country,
    stateProvinceIntermediary: intermediary?.address.stateProvince,
    ABAIntermediary: intermediary?.ABA,
    BICIntermediary: intermediary?.BIC,
    SWIFTIntermediary: intermediary?.SWIFT,
    accountNumIntermediary: intermediary?.accountNum,
    accountTypeIntermediary: intermediary?.accountType,
    beneficiaryIntermediary: intermediary?.beneficiary,
    memoIntermediary: intermediary?.memo,
  });
}

function partyInput(party: Party) {
  return present({
    // The model keeps one id per party (issuer: corporate registration,
    // payer: tax id); the first one given is published.
    id: party.id?.taxId ?? party.id?.corpRegId,
    name: party.name,
    streetAddress: party.address?.streetAddress,
    extendedAddress: party.address?.extendedAddress,
    city: party.address?.city,
    postalCode: party.address?.postalCode,
    country: party.country ?? party.address?.country,
    stateProvince: party.address?.stateProvince,
    tel: party.contactInfo?.tel,
    email: party.contactInfo?.email,
  });
}

function partyActions(party: Party, role: "issuer" | "payer") {
  const out: InvoiceAction[] = [];
  const edit = partyInput(party);
  if (Object.keys(edit).length > 0) {
    out.push(
      role === "issuer"
        ? Invoice.actions.editIssuer(edit)
        : Invoice.actions.editPayer(edit),
    );
  }
  const bank = party.paymentRouting?.bank;
  if (bank) {
    const input = bankInput(bank);
    out.push(
      role === "issuer"
        ? Invoice.actions.editIssuerBank(input)
        : Invoice.actions.editPayerBank(input),
    );
  }
  const wallet = party.paymentRouting?.wallet;
  if (wallet) {
    // `rpc` is never published (validation drops it).
    const input = present({
      chainName: wallet.chainName,
      chainId: wallet.chainId,
      address: wallet.address,
    });
    out.push(
      role === "issuer"
        ? Invoice.actions.editIssuerWallet(input)
        : Invoice.actions.editPayerWallet(input),
    );
  }
  return out;
}

/**
 * The organization copy as invoice actions: allow-listed fields, line items
 * priced by the model, only the selected attachments, then ISSUE last.
 */
export function invoiceActions(
  invoice: SanitizedInvoice,
  evidence: readonly Evidence[],
  today: string,
): InvoiceAction[] {
  const actions: InvoiceAction[] = [
    Invoice.actions.editInvoice(
      present({
        currency: invoice.currency,
        dateDue: invoice.dateDue,
        dateDelivered: invoice.dateDelivered,
      }),
    ),
    ...partyActions(invoice.issuer, "issuer"),
    ...partyActions(invoice.payer, "payer"),
  ];
  for (const item of invoice.lineItems) {
    actions.push(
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
      actions.push(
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
    actions.push(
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
      actions.push(Invoice.actions.setBaseInvoice({ baseInvoice: ref }));
    } else if (item.kind === "timeTrackingReport") {
      actions.push(
        Invoice.actions.setTimeTrackingReport({ timeTrackingReport: ref }),
      );
    } else {
      actions.push(
        Invoice.actions.addLineItemReceipt({
          lineItemId: item.lineItemId!,
          receipt: ref,
        }),
      );
    }
  }
  actions.push(
    Invoice.actions.issue({
      invoiceNo: invoice.invoiceNo,
      dateIssued: invoice.dateIssued ?? today,
    }),
  );
  return actions;
}

/** Runs the actions on an empty invoice; fails INVALID_STATE unless it ends ISSUED. */
export function dryRunIssue(actions: readonly InvoiceAction[]): InvoiceState {
  let document = Invoice.utils.createDocument();
  for (const action of actions) document = apply(document, action);
  const state = document.state.global;
  if (state.status !== "ISSUED") {
    fail("INVALID_STATE", "The invoice could not be issued.");
  }
  return structuredClone(state);
}

/** True when nothing was applied to a newly created invoice yet. */
export function untouched(state: InvoiceState): boolean {
  return (
    state.status === "DRAFT" &&
    state.invoiceNo === "" &&
    state.currency === "" &&
    state.lineItems.length === 0
  );
}

/** JSON with sorted keys and no undefined members, so equal states compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * True when a document holds exactly what the dry run issued: the whole
 * state, so a refused receipt, tag, party or bank edit is not missed (07d
 * review M1). Used only when the job's own outcomes were lost.
 */
export function issuedAsExpected(
  actual: InvoiceState,
  expected: InvoiceState,
): boolean {
  return (
    actual.status === "ISSUED" && canonical(actual) === canonical(expected)
  );
}

/** A decision on a published invoice, with ids and times chosen by the server. */
export type Decision =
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
  | { type: "confirmPayment"; id: string; amount: number }
  | { type: "reapprovePayment" }
  | { type: "closePayment"; reason: ClosureReason };

/**
 * The invoice action id a decision sends, from its transition id (14 V2).
 * Every job of one decision carries the same id, so the reactor applies at
 * most one: a repeated id is DUPLICATE_ACTION, refused in its default
 * `enforce` mode (reactor dist/drive-container-types-D-SvM6nM.js:2203-2208,
 * :2317-2319, :2619), and a retried job whose operation is already stored is
 * taken as committed, not run again (:2134, :2261-2280). UUID-shaped
 * (version 8, RFC 9562 §5.8) from SHA-256, like the ids the model mints.
 */
export function invoiceActionIdOf(transitionId: string): string {
  const hex = createHash("sha256")
    .update(`billing/invoice-action/${transitionId}`)
    .digest("hex");
  const variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

export function decisionAction(change: Decision): InvoiceAction {
  switch (change.type) {
    case "accept":
      return Invoice.actions.accept({ payAfter: change.payAfter });
    case "reject":
      return Invoice.actions.reject({
        id: change.id,
        reason: change.reason,
        final: change.final,
      });
    case "schedulePayment":
      return Invoice.actions.schedulePayment({
        id: change.id,
        processorRef: change.processorRef,
        paymentDate: change.paymentDate,
      });
    case "registerPaymentTx":
      return Invoice.actions.registerPaymentTx({
        id: change.id,
        txRef: change.txRef,
        timestamp: change.timestamp,
      });
    case "reportPaymentIssue":
      return Invoice.actions.reportPaymentIssue({
        id: change.id,
        issue: change.issue,
      });
    case "confirmPayment":
      return Invoice.actions.confirmPayment({
        id: change.id,
        amount: change.amount,
      });
    case "reapprovePayment":
      return Invoice.actions.reapprovePayment({});
    case "closePayment":
      return Invoice.actions.closePayment({ closureReason: change.reason });
  }
}

/** Applies one decision to a copy of the current invoice; fails INVALID_STATE when the model refuses. */
export function dryRunDecision(
  state: InvoiceState,
  action: InvoiceAction,
): InvoiceState {
  return structuredClone(apply(fromState(state), action).state.global);
}
