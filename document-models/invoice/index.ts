/**
 * Re-exports the `powerhouse/invoice` document model (v1, v2, and its upgrade
 * manifest) from `@powerhousedao/invoice` so Connect (main thread and worker)
 * and Switchboard register the model through Billing's own package without
 * loading `@powerhousedao/invoice`'s editors, processors, or `invoice-addon`
 * subgraph.
 */
export {
  Invoice,
  InvoiceV1,
  InvoiceV2,
  invoiceUpgradeManifest,
} from "@powerhousedao/invoice/document-models/invoice";
