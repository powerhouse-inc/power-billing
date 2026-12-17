# 0024. A contributor can delete a private draft; the organization's records stay

Status: accepted
Date: 2026-12-17
Amends: [0020](0020-files-in-private-drafts.md), [0021](0021-the-private-space-has-no-drive.md)

## Context

Contributors asked to delete a draft they no longer want from **My invoices** and **Drafts**. Until now nothing in Billing deleted a draft. A private draft has up to four parts:

1. its id, and any links to submissions, in the private index (`billing/private-index`, ADR 0021);
2. the invoice document: a loose document in Connect's local reactor ("This device"), or a file in the personal Switchboard drive;
3. its files: bytes in this browser's IndexedDB, keyed by sha256 and shared by every draft of the account, or on the personal Switchboard (ADR 0020);
4. for a device draft, its ownership binding in browser storage (`ph-billing:private-docs:v1:<account>`).

## Decision

**Who and what.** Every private draft row (status Draft) in My invoices and in Drafts, including a draft already submitted ("Submitted" group), has a delete control. A confirmation dialog says what goes and that it cannot be undone. Submitted invoices, the organization's documents and the app drive are never deleted or written: the delete runs only through the private storage port on the verified local reactor (`resolveLocalReactor`), never `window.ph.reactorClient` or the organization's host.

**A draft linked to a submission** (a submitted draft, or the correction of a returned invoice) may be deleted. Only the private draft goes. The submission stays with the organization. The draft's links in the private index go too, so the submission no longer points at a draft on this device; correcting a returned invoice then starts a new draft, as it already does when the linked draft is not on this device (ADR 0007 §2).

**The model.** `billing/private-index` v1 gains `forgetDraft { draftId, at }`: it removes the id from `draftIds` and every link with that `draftId`. It is idempotent and declares `NotInitialized` and `InvalidInput` through `errorsOf`. It stays in version 1: the Powerhouse docs ("Add a version") ask for a new version only when a change breaks existing documents (removing or renaming a field or an operation, changing an input or what an operation does). Adding an operation breaks none of them, so existing indexes load and replay unchanged. The index is never synced, so no peer runs an older reducer set.

**Order.** Each step is safe to repeat, and the listing goes last, so a failure half-way never leaves a stored draft or file that Billing no longer lists:

1. Checks: the private space is ready, the draft is the account's (named by the device index, or in the connected personal drive), and the usual write check runs (`draftWriteProblem`: ownership, sync remotes, authoritative parents and sync status). A personal draft is refused while the personal drive is not syncing, because the delete would not reach the Switchboard.
2. Files on this device: each sha256 the draft refers to, in its state or anywhere in its history, unless another listed device draft refers to it now or in its history (Undo can bring a removed file back).
3. The document: `write.deleteDocument` for a loose draft, `write.drives.removeNode` for a personal one (the Powerhouse docs: `removeNode` deletes the file's document and its node). The port runs `assertAuthoritativeBeforeWrite` right before it, and writes nothing when the document is already gone.
4. `forgetDraft` on every device index of the account that names the draft or links it (two tabs may once have made two indexes).
5. The ownership binding. It goes after the listing: a listed id that no account owns would close the whole space.

If step 2 or 3 fails, the draft is still listed and shown, and deleting it again finishes. If step 4 fails, the document and its files are gone; the loader skips a listed id whose document the reactor no longer serves, so the row disappears. What is left is the id in the index and its binding: ids only, no content. Nothing retries them on its own; a later delete of the same id (for example from a tab that still lists it) removes them.

**Files on a personal Switchboard stay.** It has no delete call (ADR 0020). The dialog says so.

**A draft open elsewhere.** If it is open in this page, the page goes back to the list. In another tab or window, the reactor reports the delete; that tab's private space reloads and its editor shows "This draft is not in your private workspace", and any write to the deleted document fails. The device-only draft network guard (`holdDeviceDraft`) is unchanged: the delete makes no GraphQL request.

## Consequences

- Deleting adds a `DELETE_DOCUMENT` operation; the reactor keeps the history and the id stays taken (Powerhouse docs, "Delete a document"). On a personal Switchboard the delete syncs as an operation.
- The bytes of a deleted personal draft's files stay on that Switchboard.
- A file whose bytes another draft shares stays on the device.
- `.phd` downloads made earlier still hold the draft; the dialog suggests one before deleting.
- The e2e harness drives Switchboard over HTTP and has no Connect local reactor, so it cannot reach a private draft. The delete is tested on a real in-process reactor (`real-reactor.test.ts`) and with the test port.
