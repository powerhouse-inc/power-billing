/**
 * The copy finance received, shown read-only in the real invoice editor.
 *
 * The snapshot is an in-memory document that no reactor stores. The region is
 * `inert`, its dispatch refuses every action, and the same network and
 * attachment guards as a draft apply. If the editor cannot render the
 * snapshot, a plain summary takes its place.
 */
import {
  utils,
  type InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import { Invoice } from "@powerhousedao/invoice/editors";
import { EditorDocumentProvider } from "@powerhousedao/reactor-browser";
import { LoaderCircle } from "lucide-react";
import { Suspense, useMemo } from "react";
import { EditorBoundary, useEditorGuards } from "./editor-guards.js";
import { readOnlyDispatch } from "./guards.js";
import { PRIVATE_CSS } from "./styles.js";

export interface PublishedInvoiceProps {
  state: InvoiceState;
}

const InvoiceEditor = Invoice.Component;

export function PublishedInvoice({ state }: PublishedInvoiceProps) {
  useEditorGuards();
  const document = useMemo(
    () => utils.createDocument({ global: state }),
    [state],
  );
  return (
    <section
      className="bp-snapshot"
      aria-label="Submitted invoice, read-only"
    >
      <style href="billing-private-workspace" precedence="default">
        {PRIVATE_CSS}
      </style>
      <EditorBoundary fallback={() => <SnapshotSummary state={state} />}>
        <Suspense fallback={<Loading />}>
          <div inert>
            <EditorDocumentProvider
              document={document}
              dispatch={readOnlyDispatch}
            >
              <InvoiceEditor document={document} dispatch={readOnlyDispatch} />
            </EditorDocumentProvider>
          </div>
        </Suspense>
      </EditorBoundary>
    </section>
  );
}

function Loading() {
  return (
    <p className="bp-notice bp-row bp-muted" role="status">
      <LoaderCircle className="bp-icon bp-spin" aria-hidden />
      Opening the invoice…
    </p>
  );
}

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** A plain read-only rendering for when the editor cannot show the snapshot. */
function SnapshotSummary({ state }: { state: InvoiceState }) {
  return (
    <div className="bp-private bp-notice">
      <dl className="bp-dl">
        <dt>Invoice</dt>
        <dd>{state.invoiceNo || "—"}</dd>
        <dt>Issued</dt>
        <dd>{state.dateIssued || "—"}</dd>
        <dt>From</dt>
        <dd>{state.issuer.name || "—"}</dd>
        <dt>To</dt>
        <dd>{state.payer.name || "—"}</dd>
        <dt>Total</dt>
        <dd>{money(state.totalPriceTaxIncl, state.currency)}</dd>
      </dl>
      <table className="bp-lines">
        <caption className="bp-muted">Line items</caption>
        <thead>
          <tr>
            <th scope="col">Description</th>
            <th scope="col">Quantity</th>
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {state.lineItems.map((item) => (
            <tr key={item.id}>
              <td>{item.description}</td>
              <td>{item.quantity}</td>
              <td>
                {money(item.totalPriceTaxIncl, item.currency || state.currency)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
