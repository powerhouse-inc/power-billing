/**
 * Read-only view of the published invoice returned by billing-api.
 *
 * Published invoices live in the organization's ledger drive and are read over
 * billing-api rather than Connect's local reactor. We render this snapshot
 * directly outside Connect's `EditorDocumentProvider` and `DocumentToolbar` so
 * `ToolbarUndoButton` never queries the local reactor for a non-existent
 * document id (`DocumentNotFoundError`). Editor guards stay armed as
 * defense-in-depth while this view is mounted.
 */
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { formatDisplayDate, formatMoney } from "../vocabulary.js";
import { useEditorGuards } from "./editor-guards.js";

export interface PublishedInvoiceProps {
  state: InvoiceState;
}

export function PublishedInvoice({ state }: PublishedInvoiceProps) {
  useEditorGuards();

  return (
    <section className="bp-snapshot" aria-label="Published invoice, read-only">
      <div className="bp-private bp-notice">
        <dl className="bp-dl">
          <dt>Invoice</dt>
          <dd>{state.invoiceNo || "—"}</dd>
          <dt>Issued</dt>
          <dd>{formatDisplayDate(state.dateIssued)}</dd>
          {state.dateDue ? (
            <>
              <dt>Due</dt>
              <dd>{formatDisplayDate(state.dateDue)}</dd>
            </>
          ) : null}
          {state.dateDelivered ? (
            <>
              <dt>Delivered</dt>
              <dd>{formatDisplayDate(state.dateDelivered)}</dd>
            </>
          ) : null}
          <dt>From</dt>
          <dd>{state.issuer.name || "—"}</dd>
          <dt>To</dt>
          <dd>{state.payer.name || "—"}</dd>
          <dt>Total</dt>
          <dd>{formatMoney(state.totalPriceTaxIncl, state.currency)}</dd>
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
                  {formatMoney(
                    item.totalPriceTaxIncl,
                    item.currency || state.currency,
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
