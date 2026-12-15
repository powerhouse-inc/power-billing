/**
 * What a correction changed against the version it replaces (ADR 0007),
 * computed from the two published invoice documents and the evidence each
 * submission shared. Pure: no reactor, no caller.
 */
import type {
  Evidence,
  FieldChange,
  SubmissionChanges,
} from "../../billing/protocol.js";
import type { InvoiceState } from "./invoice.js";

type Leaf = FieldChange["before"];
type LineItem = InvoiceState["lineItems"][number];

/** Fields compared on the invoice itself; payments, status and history are not content. */
const INVOICE_FIELDS = [
  "invoiceNo",
  "dateIssued",
  "dateDue",
  "dateDelivered",
  "currency",
  "issuer",
  "payer",
  "invoiceTags",
] as const;

const isLeaf = (value: unknown): value is Leaf =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean";

/** Dotted paths to leaves; lists become one JSON leaf, so order changes show. */
function flatten(value: unknown, path: string, out: Map<string, Leaf>) {
  if (value === undefined) {
    out.set(path, null);
  } else if (isLeaf(value)) {
    out.set(path, value);
  } else if (Array.isArray(value)) {
    out.set(path, JSON.stringify(value));
  } else {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, path ? `${path}.${key}` : key, out);
    }
  }
}

function diff(before: unknown, after: unknown, path = ""): FieldChange[] {
  const left = new Map<string, Leaf>();
  const right = new Map<string, Leaf>();
  flatten(before, path, left);
  flatten(after, path, right);
  const fields = [...new Set([...left.keys(), ...right.keys()])];
  return fields
    .map((field) => ({
      field,
      before: left.get(field) ?? null,
      after: right.get(field) ?? null,
    }))
    .filter((change) => change.before !== change.after);
}

const evidenceKey = (e: Evidence) => `${e.kind}|${e.lineItemId ?? ""}|${e.ref}`;

export function invoiceChanges(
  before: { invoice: InvoiceState; evidence: readonly Evidence[] },
  after: { invoice: InvoiceState; evidence: readonly Evidence[] },
): SubmissionChanges {
  const fields = INVOICE_FIELDS.flatMap((field) =>
    diff(before.invoice[field], after.invoice[field], field),
  );

  const oldItems = new Map<string, LineItem>(
    before.invoice.lineItems.map((item) => [item.id, item]),
  );
  const newItems = new Map<string, LineItem>(
    after.invoice.lineItems.map((item) => [item.id, item]),
  );
  const changed: SubmissionChanges["lineItems"]["changed"] = [];
  for (const [id, item] of newItems) {
    const old = oldItems.get(id);
    if (!old) continue;
    const { id: _oldId, ...oldRest } = old;
    const { id: _newId, ...newRest } = item;
    const itemFields = diff(oldRest, newRest);
    if (itemFields.length > 0) {
      changed.push({ id, description: item.description, fields: itemFields });
    }
  }

  const oldEvidence = new Set(before.evidence.map(evidenceKey));
  const newEvidence = new Set(after.evidence.map(evidenceKey));
  return {
    fields,
    lineItems: {
      added: after.invoice.lineItems.filter((item) => !oldItems.has(item.id)),
      removed: before.invoice.lineItems.filter(
        (item) => !newItems.has(item.id),
      ),
      changed,
    },
    total: {
      before: before.invoice.totalPriceTaxIncl,
      after: after.invoice.totalPriceTaxIncl,
      currency: after.invoice.currency,
    },
    evidence: {
      added: after.evidence.filter((e) => !oldEvidence.has(evidenceKey(e))),
      removed: before.evidence.filter((e) => !newEvidence.has(evidenceKey(e))),
    },
  };
}
