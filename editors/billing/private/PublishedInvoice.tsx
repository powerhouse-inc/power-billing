/**
 * Read-only view of the published invoice returned by billing-api.
 *
 * Published invoices live in the organization's ledger drive and are read over
 * billing-api rather than Connect's local reactor. We render this snapshot
 * directly outside Connect's `EditorDocumentProvider` and `DocumentToolbar` so
 * `ToolbarUndoButton` never queries the local reactor for a non-existent
 * document id (`DocumentNotFoundError`). Editor guards stay armed as
 * defense-in-depth while this view is mounted.
 *
 * Why not the real @powerhousedao/invoice editor (ticket 20): its `Editor`
 * takes no props, reads the document from the local reactor
 * (`useSelectedInvoiceDocument`), always mounts `DocumentToolbar`, and keeps
 * its status, payment and export controls live in every status. It has no
 * read-only mode, so this view shows every Invoice v2 field a reviewer and a
 * payer need instead: both legal entities, the bank account and wallet to pay,
 * line unit prices, tax, subtotals and tags. It shows only what billing-api
 * returned to this caller.
 */
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { Fragment, useId } from "react";
import {
  formatTag,
  formatTaxPercent,
  hasPaymentDestination,
  partyRows,
  paymentDestination,
} from "../lib/invoiceDetails.js";
import type { DetailRow } from "../lib/invoiceDetails.js";
import { formatDisplayDate, formatMoney } from "../vocabulary.js";
import { useEditorGuards } from "./editor-guards.js";

export interface PublishedInvoiceProps {
  state: InvoiceState;
}

function Rows({ rows }: { rows: DetailRow[] }) {
  return (
    <>
      {rows.map((row) => (
        <Fragment key={row.label}>
          <dt>{row.label}</dt>
          <dd className={row.mono ? "bp-mono" : undefined}>{row.value}</dd>
        </Fragment>
      ))}
    </>
  );
}

function PartyCard({
  title,
  party,
}: {
  title: string;
  party: InvoiceState["issuer"];
}) {
  const rows = partyRows(party);
  return (
    <section className="bp-card" aria-label={title}>
      <h3 className="bp-section-title">{title}</h3>
      <p className="bp-strong">{party.name || "—"}</p>
      {rows.length > 0 ? (
        <dl className="bp-dl">
          <Rows rows={rows} />
        </dl>
      ) : null}
    </section>
  );
}

function PayTo({ party }: { party: InvoiceState["issuer"] }) {
  const dest = paymentDestination(party);
  return (
    <section className="bp-card bp-span" aria-label="Pay to">
      <h3 className="bp-section-title">Pay to</h3>
      {hasPaymentDestination(dest) ? (
        <div className="bp-pay-to">
          {dest.bank ? (
            <dl className="bp-dl" aria-label="Bank account">
              <Rows rows={dest.bank} />
            </dl>
          ) : null}
          {dest.intermediaryBank ? (
            <dl className="bp-dl" aria-label="Intermediary bank">
              <Rows
                rows={dest.intermediaryBank.map((row) => ({
                  ...row,
                  label: `Intermediary ${row.label.toLowerCase()}`,
                }))}
              />
            </dl>
          ) : null}
          {dest.wallet ? (
            <dl className="bp-dl" aria-label="Wallet">
              <Rows rows={dest.wallet} />
            </dl>
          ) : null}
        </div>
      ) : (
        <p className="bp-muted">No bank account or wallet on this invoice.</p>
      )}
    </section>
  );
}

export function PublishedInvoice({ state }: PublishedInvoiceProps) {
  useEditorGuards();
  const captionId = useId();
  const currency = state.currency;
  const tax = state.totalPriceTaxIncl - state.totalPriceTaxExcl;
  const tags = state.invoiceTags;

  return (
    <section className="bp-snapshot" aria-label="Published invoice, read-only">
      <div className="bp-private bp-notice bp-invoice">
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
          <dt>Currency</dt>
          <dd>{currency || "—"}</dd>
          <dt>Total</dt>
          <dd>{formatMoney(state.totalPriceTaxIncl, currency)}</dd>
        </dl>

        <div className="bp-parties">
          <PartyCard title="From" party={state.issuer} />
          <PartyCard title="To" party={state.payer} />
          <PayTo party={state.issuer} />
        </div>

        <div
          className="bp-lines-scroll"
          role="region"
          aria-labelledby={captionId}
          tabIndex={0}
        >
          <table className="bp-lines">
            <caption id={captionId} className="bp-muted">
              Line items
            </caption>
            <thead>
              <tr>
                <th scope="col">Description</th>
                <th scope="col">Quantity</th>
                <th scope="col">Unit price (excl. tax)</th>
                <th scope="col">Tax</th>
                <th scope="col">Total (excl. tax)</th>
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {state.lineItems.map((item) => {
                const lineCurrency = item.currency || currency;
                return (
                  <tr key={item.id}>
                    <td>
                      {item.description}
                      {item.lineItemTag.length > 0 ? (
                        <span className="bp-tags">
                          {item.lineItemTag.map((tag) => (
                            <span
                              key={`${tag.dimension}:${tag.value}`}
                              className="bp-tag"
                            >
                              {formatTag(tag)}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </td>
                    <td>{item.quantity}</td>
                    <td>{formatMoney(item.unitPriceTaxExcl, lineCurrency)}</td>
                    <td>{formatTaxPercent(item.taxPercent)}</td>
                    <td>{formatMoney(item.totalPriceTaxExcl, lineCurrency)}</td>
                    <td>{formatMoney(item.totalPriceTaxIncl, lineCurrency)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <dl className="bp-dl bp-totals" aria-label="Totals">
          <dt>Subtotal (excl. tax)</dt>
          <dd>{formatMoney(state.totalPriceTaxExcl, currency)}</dd>
          <dt>Tax</dt>
          <dd>{formatMoney(tax, currency)}</dd>
          <dt>Total</dt>
          <dd className="bp-strong">
            {formatMoney(state.totalPriceTaxIncl, currency)}
          </dd>
        </dl>

        {tags.length > 0 ? (
          <section className="bp-section" aria-label="Invoice tags">
            <h3 className="bp-section-title">Tags</h3>
            <span className="bp-tags">
              {tags.map((tag) => (
                <span key={`${tag.dimension}:${tag.value}`} className="bp-tag">
                  {formatTag(tag)}
                </span>
              ))}
            </span>
          </section>
        ) : null}
      </div>
    </section>
  );
}
