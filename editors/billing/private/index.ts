/**
 * The contributor's private workspace for the Billing drive app.
 *
 * - `usePrivateWorkspace` lists and creates private drafts (device-only, or in
 *   a personal Switchboard drive the contributor connected) and renders the
 *   Settings > Private workspace panel. Never the organization drive.
 * - `DraftEditor` edits one private draft in the real invoice editor, guarded.
 * - `PublishedInvoice` shows a submitted copy read-only.
 */
export type {
  InvoiceDocument,
  InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
export { DraftEditor } from "./DraftEditor.js";
export type { DraftEditorProps } from "./DraftEditor.js";
export { PublishedInvoice } from "./PublishedInvoice.js";
export type { PublishedInvoiceProps } from "./PublishedInvoice.js";
export { usePrivateWorkspace } from "./usePrivateWorkspace.js";
export type { PrivateWorkspace } from "./usePrivateWorkspace.js";
export type { CreatePrivateDraftOptions, DraftLocation } from "./workspace.js";
