# 0020. Files in private drafts stay private until the contributor submits them

Status: accepted
Date: 2026-12-16
Amends: [0012](0012-device-trust-ids-in-browser-storage.md)

## Context

A contributor works on an invoice for days. Receipts, the base invoice PDF and the timesheet belong with the draft while they work. The organization must never receive these files until the contributor submits, and then only the files they choose to submit with that invoice.

The draft is an `@powerhousedao/invoice` document in a private drive (ADR 0005). _(Since ADR 0021 a device-only draft is in no drive; a personal draft is still in the personal drive. File handling is unchanged.)_ The invoice model already holds its files: `baseInvoice`, `timeTrackingReport` and `lineItems[].receipts`, each an `attachment://v1:<sha256>` reference (`AttachmentRef`). The invoice editor has its own attach, view, replace and remove buttons for each of them. It hashes a file, dispatches the reference, then uploads the bytes through Connect's global attachment service.

Before this decision Billing replaced that service with one that refused every upload and read while a private draft was open, because Connect's service sends bytes to a Switchboard. That is normally the organization's:

- Connect uses "the Switchboard of its first remote backend, or else the origin of the first remote drive in `connect.drives.defaultDrives`" (`ph-cli/dist/docs/09-attachments/03-upload-and-show-attachments.md:12`, Connect `dist/reactor-Dzl5Vmee.js:1540`).
- Connect routes by document only when a call names one (`RoutingAttachmentService`, Connect `dist/reactor-Dzl5Vmee.js:1635`). The invoice editor uploads with `preprocess(file)` and no document (`invoice/dist/browser/editor-COYd7gGs.js:45829`), so routing doesn't apply to its uploads.
- The reactor-browser hooks can't be pointed at a given Switchboard. `useAttachments()` and `getAttachmentClient()` wrap the one service in the PH store (`reactor-browser/dist/index.js:2255-2263`). The only way to choose where bytes go is to choose that service.
- "Connect stores no attachment bytes" (`09-attachments/01-how-attachments-work.md:74`). The reactor has no local byte store that Billing could use.

The submit dialog lists the refs already in the draft without their bytes, and leaves them unchecked. Under this decision every file attached to the invoice is published unless the contributor unticks it.

## Decision

**Where the bytes live.** While Billing has a private draft open, its attachment service is a private one for that draft. The invoice editor's own file buttons then work, and no byte goes to the organization.

- _Personal Switchboard drafts._ Bytes go to the attachments service of the contributor's personal Switchboard, at the origin they confirmed (`PersonalDriveRecord.origin`). Billing names that origin explicitly with its own service (`createOrgAttachmentService({ baseUrl })`, `editors/billing/lib/orgAttachments.ts:292`), never Connect's first remote backend. Every upload and read first runs the draft's write check (`draftWriteProblem`). The check refuses an origin that serves the organization, and a personal drive whose sync is registered elsewhere, and then closes the draft. The draft syncs to that Switchboard, so its operations authorize the reads there.
- _Device-only drafts._ Bytes stay in this browser's IndexedDB, in a database for this account (`ph-billing:private-files:v1:<account>`), keyed by the same sha256 as the reference. A file is stored only if its bytes match the declared size and hash. Nothing goes over the network.
- Any other document gets the refusing service, including Connect's own editor on a private drive and the published read-only snapshot. Reads must name the open draft, and uploads go only to the draft that is open in Billing.

**What the draft records.** Only what the invoice model already holds: the references, written with the invoice's own operations (`setBaseInvoice`, `setTimeTrackingReport`, `addLineItemReceipt`, `removeLineItemReceipt`). No new field and no new model. The file name, type and size are kept with the bytes in the private store, which is how a Switchboard keeps them too (its attachment header).

**Limits.** The limits are billing-api's evidence limits. billing-api sets no size or type limit on evidence. It takes up to 30 files, one base invoice, one timesheet and receipts on known line items, each with a label of up to 120 characters (`subgraphs/billing-api/validation.ts`). A Switchboard refuses an empty media type, so a file without one is stored as `application/octet-stream`, as the submit upload already does. Billing previews a file inline only if it is a PDF or a safe image type. Other types are offered as a download. If the browser has no room, the file is refused with a plain message.

**Removing a file.** The invoice's own remove buttons remove the reference. The bytes stay in private storage, so Undo can bring the file back, and they never leave it. A personal Switchboard has no delete call. Clearing site data removes the device copies.

**Submitting.** The submit dialog lists every file attached to the invoice, checked, with its bytes read from the private store. The contributor can untick any file, and files added in the dialog are checked too. On submit, only the checked files upload, through the existing evidence path (the scoped organization attachment client, then `submit` with their refs). billing-api builds the published invoice's files only from that evidence (`subgraphs/billing-api/invoice.ts`, `invoiceActions`). A reference whose bytes are not in the private store, for example a draft imported on another device, is shown as "File not on this device. Attach it again." It is unchecked, it can't be checked until a file is chosen, and it never blocks the other files.

**Reset and switching storage.** Drafts never move between storages (ADR 0005), so a draft's files stay where the draft is. Reset (ticket 22) deletes nothing. Device copies stay in this browser until site data is cleared, and they are read again only when a draft that refers to them is opened in Billing. Choosing the other destination affects only new drafts. Disconnecting a personal drive takes its drafts, and their files, out of Billing. The bytes stay on that Switchboard.

## Consequences

- Nothing reaches the organization before Submit. A test asserts that drafting makes no organization attachment or network call, in either storage.
- This is the second exception to ADR 0001 and ADR 0012 on the private side: file bytes, like trust ids, are kept outside documents, because a document holds only references by design. Clearing site data loses the device copies of files in device-only drafts.
- Downloading a draft as `.phd` (ADR 0005) carries the references, not the bytes. Imported elsewhere, its files show as not on this device.
- Submitting re-reads the bytes and uploads them to the organization. The refs match the draft's because they are content hashes.
- A file attached while a draft is open in Connect's own editor, rather than in Billing, is still refused.
