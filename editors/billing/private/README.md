# Private workspace: integration contract

Import everything from `editors/billing/private/index.js`:

```ts
import {
  usePrivateWorkspace,
  DraftEditor,
  PublishedInvoice,
} from "./private/index.js";
import type {
  InvoiceDocument,
  InvoiceState,
  PrivateWorkspace,
  DraftEditorProps,
  PublishedInvoiceProps,
  DraftLocation,
} from "./private/index.js";

const ws = usePrivateWorkspace({ address, driveId }); // driveId = the ORGANISATION drive the app is open on
// ws: { drafts, locations, loading, error, create, sourceLabel, settings, links, recordSubmission, profile, saveProfile, deleteDraft }
//   links: ReadonlyMap<draftId, DraftSubmissionLink>  <- this app drive's submissions, from the private index
//   recordSubmission(link): Promise<void>             <- after a submit; rejects with a user-facing message
//   locations: Record<draftId, "device" | "personal">   <- ADDITIVE, use for the Location column
//   create(): Promise<string> -> new draft id, prefilled from the private profile; rejects with a user-facing message when unsafe
//   profile: ContributorProfileState | null             <- the private profile (ADR 0016)
//   saveProfile(values): Promise<void>                  <- saves the profile document in the private workspace
//   deleteDraft(draftId): Promise<void>                 <- deletes a private draft (ticket 41, ADR 0024); rejects with a user-facing message
<DraftEditor id={draftId} onBack={...} onSubmit={async (state) => {...}} />
<PublishedInvoice state={submittedState} />
// ws.settings: render under Settings > Private workspace. It has no heading (you own it).
```

Behaviour the shell can rely on

- `address` must equal Renown's signed-in user. On mismatch, sign-out, or an account switch, `error` is set, `drafts` is `[]` immediately (derived in render), and `create` rejects. A view loaded for another identity is never returned.
- Drafts are never written to `driveId`. If `driveId` is an old device drive or any account's confirmed personal drive on this device, the hook refuses without exposing owner details and never records it as an organization drive. Connecting a personal drive on any origin serving the organization's app drive is refused before any token is sent.
- Connect without a local reactor (remote-only or router-mode multi-reactor `fullReactorClient`) or without browser storage fails closed with its specific refusal before classifying drives.
- No drive is created, detached, adopted or deleted for the private space (ADR 0021). On this device the private index, the device-only drafts and the profile are loose documents in Connect's local reactor: no parent, no drive, no sync collection, so Connect's home and sidebar show only the organization's Billing drive. One `billing/private-index` document per device holds private-space settings, submission links (also for drafts in a personal drive) and the ids of the device-only drafts and profile (`draftIds`, `profileIds`). Each created loose draft and profile is also independently bound to its creating account in browser storage (`ph-billing:private-docs:v1:<account>`); cross-account ownership conflicts are refused before listing, prefill or mutation. New drafts are created empty, checked for isolation, and only then prefilled from the private profile through the guarded write path. Nothing about submissions reaches the personal Switchboard, and that host needs no Billing model installed.
- Trust anchor (ADR 0012): Billing reads only private indexes this device created, anchored by id in browser storage (`ph-billing:private-index:v2:<account>`; older `ph-billing:device-index:v1:<account>` anchors are recognized only to refuse opening them). Confirmed personal drive ids are tracked device-wide (`ph-billing:personal-drives:v1`, kept across Reset) with provenance-based repair for prior misclassification. An index that arrived by sync is never read. Without browser storage, the private space stays closed.
- Isolation (ADR 0021, `isolation.ts`): right before every write of a draft, the profile or the index (including toolbar Undo/Redo and file `send`), Billing runs both complete-paged visible parent checks and an authoritative unfiltered local check (`document-indexer` + `operationIndex` in browser mode, or existence-only SQL via `inspector.queryReactorDb` in worker mode; failing closed when completeness cannot be established), plus sync-status checks for loose documents and a live remote re-check. A parent or sync status closes the space with recovery `connect` and explicitly warns **not** to delete the file or drive in Connect (stop sync, back up, and unlink only the relationship). The space also closes when the reactor reports a parent added (`child_added`) or a sync status for a loose document.
- Old device drives are not migrated: Billing has no fold-in, adoption, detachment or drive-deletion code path. If a legacy device drive anchor exists, Billing leaves the drive untouched and directs the user to Reset in Settings to start a fresh loose space; opening Billing directly on a legacy or personal drive refuses.
- Device-only drafts (ADR 0005): `DraftEditor` and `PrivateWorkspaceSettings` warn plainly that drafts live only on this device and offer **Download .phd** per draft. Moving drafts to a personal Switchboard is not implemented in this release.
- Live sync detection (not prevention): every draft edit, undo/redo, and file upload (`reserve` and `send`) checks sync remotes and isolation right before writing, and the space re-checks on `onSyncStatusChange` and every 2 s. Unmounting on sign-out or switching accounts revokes the owning publication in layout cleanup (without disturbing a newer account's publication), invalidates pending checks, and cancels in-flight file sends. If an old retired drive gains a remote to the organization's host, if the personal drive syncs with the organization's host or an unidentifiable host, or if a private draft, the profile or the index gains a parent or sync status, open drafts close ("Billing stopped editing this draft") and the space refuses. What was already in the drive syncs out as soon as the remote is added.
- Recovery and Reset: refusals carry a `recovery` (`none`, `reset`, `settings`, or `connect`), and Settings shows only allowed actions. **Reset** retires this device's index anchors (never read again, though retired drives stay watched for organization-host sync) and drops legacy browser-storage entries, while keeping device-wide confirmed personal drive ids. The next draft starts a new private index (no drive), while older drafts stay on this device, unlisted, until site data is cleared. Reset is disabled under `connect` recovery so the sync warning stays on until the sync/link is resolved.
- `DraftEditor` opens only ids that `usePrivateWorkspace` listed for the current account. Anything else shows "This draft is not in your private workspace". Keep the hook mounted while a `DraftEditor` is open (`editor.tsx` already does).
- `DraftEditor` renders its own bar: Back, title, location badge, guarded version-aware Undo/Redo (passed `document` and click overrides running inside the serialized edit queue through the verified local client), the history of changes, Download .phd, and "Submit for payment" calling `onSubmit(state)`. Submit is disabled unless status is `DRAFT`. If `onSubmit` rejects, its message is shown in the bar.
- Inside the editor, status and payment actions are refused and the invoice-addon calls (PDF extraction, Request Finance, Safe) are blocked. The editor's own file buttons keep files in the draft's private store (ADR 0020): this browser's IndexedDB for a device-only draft, the personal Switchboard (its confirmed origin, named explicitly) for a synced one, with both `reserve` and `send` guarded and cancelled on access close. Billing API and attachment requests set `referrerPolicy: "no-referrer"`, and draft URLs use opaque session-local route handles instead of raw draft ids. Nothing uploads to the organization before Submit. Any other document (Connect's own editor, `PublishedInvoice`) is still refused.
- `PublishedInvoice` is inert and read-only, falling back to a plain summary if the editor cannot render it.
- Neither root carries `bl-invoice-embed` any more: the shell wrappers already add it.

Requests (non-blocking)

1. UI agent (done): `.billing .bl-invoice-embed` now uses `overflow: clip` in `design-system/billing.css`, and `style.css` imports `./design-system/private.css`.
2. UI agent (optional): when `!canSubmitToOrg`, the Submit button still calls `onSubmit`. Either refuse in `openConfirmForState`, or add a `canSubmit` prop.
3. PM / package owner (withdrawn in F3): `@powerhousedao/reactor-attachments` is not needed while private attachments are refused.

## 2026-12-17 — Ticket 43: history of changes in the draft editor (additive)

- The draft bar has the platform's `ToolbarHistoryButton` after Undo and Redo, with Billing's own click. It shows the
  platform's `RevisionHistory` (`DraftHistory.tsx`) in place of the form, as Connect's document view does; its back
  arrow or the button again brings the form back. Every scope the draft has is offered, newest operation first.
- The operations come from `PrivateStoragePort.readInvoiceOperations(id, scope)`: every page of one scope from the
  verified on-device reactor (same page limit and moving-cursor guard as `readInvoiceFileHashes`), never
  `window.ph.reactorClient` or a server. The editor reaches it through `DraftAccess.readHistory`, which reads only while
  the draft is still in the session's published index. The view reads again when the scope's revision changes, so it
  follows edits, undo and redo.
- While the view is open, the network guard refuses its signer lookups (`holdDraftHistory`: `api.ensdata.net`, and Renown's `/api/profile` from Connect 6.3.15).
  Inside `.bp-draft-history`, Connect's theme variables take Billing's tokens (`private.css`).

## 2026-12-17 — Ticket 41: delete a private draft (additive, ADR 0024)

- New on `usePrivateWorkspace`: `deleteDraft(draftId)`. The shell calls it from the delete control on private draft
  rows in My invoices and Drafts, after a confirmation dialog (`components/DeleteDraftDialog.tsx`).
- `deletePrivateDraft` (`workspace.ts`) runs the usual write check, then removes, in this order: the draft's files on
  this device that no other listed draft uses (state or history), the document (`PrivateStoragePort.deleteInvoice`:
  `write.deleteDocument` for a loose draft, `write.drives.removeNode` in the personal drive), its id and links in every
  device index (`forgetDraft`, new in `billing/private-index` v1), and last its ownership binding
  (`DeviceAnchors.unbindDocument`). Each step is safe to repeat; a failure before the listing step leaves the draft
  listed. A personal draft is refused while its drive is not syncing.
- Files of a personal draft stay on the personal Switchboard (no delete call). Nothing reaches the organization: a
  submission made from the draft stays.

## 2026-12-16 — Ticket 34b: remove fold-in and harden private-space isolation (contract unchanged, ADR 0021)

- Old device drives are no longer migrated: all fold-in, adoption, detachment and drive-deletion paths are removed. Opening Billing on a legacy device drive or any account's confirmed personal drive still refuses.
- Isolation checks use an authoritative unfiltered local check (raw `document-indexer` + `operationIndex` in browser mode, or existence-only SQL via `inspector.queryReactorDb` in worker mode), complete cursor paging, and sync-status checks on load and before every write.
- Drafts are created empty, verified for isolation, and then prefilled through the guarded write path; loose drafts and profiles are independently bound per account in browser storage; confirmed personal drives are remembered device-wide with provenance-based repair.
- Toolbar Undo/Redo receive `document` and guarded click overrides sharing the edit queue; sign-out unmount revokes the owning publication in layout cleanup; file transfers revalidate on `send` and abort on access close; recovery copy warns not to delete files/drives in Connect; draft routes use opaque local handles and API/attachment fetches set `referrerPolicy: "no-referrer"`.

## 2026-12-16 — Ticket 34: one Billing drive (contract unchanged, ADR 0021)

- Contract unchanged: `usePrivateWorkspace`, `DraftEditor`, `PublishedInvoice`. `PrivateDraft.driveId` and
  `PrivateProfile.driveId` are now `null` for a device document; `DraftEditor`'s `checkWrite` may answer
  asynchronously (it reads parents).
- The device-only drafts drive is gone: no drive is created for any role. Drafts, profile and index are loose
  documents named by the index. Old device drives are folded in on load (see above).
- `assertPrivateIndexTarget` and `createLocalDrive` are removed; isolation checks live in `isolation.ts`.
- Reset: the next draft starts a new private index; older device drafts stay in the browser, unlisted.

## 2026-12-15 — Fix pass F3 changes (no contract change)

- Contract unchanged: `usePrivateWorkspace`, `DraftEditor`, `PublishedInvoice`, types.
- Router-mode Connect (multi-reactor `fullReactorClient`) now yields the refused view with the no-local-reactor reason, and drafts are written only through the verified in-process client.
- Connecting a personal drive on the organisation's Switchboard (any origin serving the org drive's sync channel) is refused before any token is sent.
- Request 3 (declare `@powerhousedao/reactor-attachments`) withdrawn: not needed while private attachments are refused.

## 2026-12-15 — Conformance pass 10a (no contract change)

- Contract unchanged: `usePrivateWorkspace`, `DraftEditor`, `PublishedInvoice`, types.
- `DraftEditor` and `PrivateWorkspaceSettings` now state plainly when drafts live only on this device (ADR 0005) and offer a `Download .phd` action for each draft using `useDownloadDocument`.
- Private workspace styles moved from `private/styles.ts` (inline `<style>`) into `design-system/private.css`; root `style.css` should import `./design-system/private.css`.

## 2026-12-15 — Ticket 10: private index document (additive contract change)

- New fields on `usePrivateWorkspace`: `links` and `recordSubmission`. The shell no longer calls `loadDraftLinks` /
  `saveDraftLink` (removed from `lib/draftLinks.ts`).
- Links and this device's private-space settings live in a `billing/private-index` document (one per private drive):
  the device index in the device-only drive, a personal index (links only) in the connected personal drive. Nothing in
  it reaches the app drive or the organization's host: every write goes through the verified local client and
  `assertPrivateIndexTarget` (guards.ts) first.
- Old browser-storage entries move into the device index on first open, once; a failed write keeps them and closes the
  private space with a retry message. `legacy-storage.ts` is the only code that still reads them.
- Settings > Reset now forgets the personal drive in the device index (damaged settings can no longer occur).

## 2026-12-16 — Ticket 10 fix pass (contract unchanged)

- Contract unchanged: `usePrivateWorkspace` (`links`, `recordSubmission` as before), `DraftEditor`, `PublishedInvoice`.
- One index per device, not per private drive: the device index in the device-only drafts drive holds the settings
  and every link, also for drafts in the personal drive. Nothing about submissions reaches the personal Switchboard,
  and that host needs no Billing model installed. The model lost its `kind` field.
- Trust: Billing reads only the indexes this device created. Their ids are kept in browser storage
  (`device-anchor.ts`, key `ph-billing:device-index:v1:<account>`), written right after creation; an index that
  arrived by sync is never read, whatever its fields say. Without browser storage the private space stays closed.
- The personal drive is checked against the organization's hosts each time it is used, not only on connect; a
  device-only drive that starts syncing (with the organization's host or anywhere) closes the space and says which.
- Disconnect removes only the personal drive's sync channel with its verified endpoint, never another drive's.
  Settings > Reset forgets the personal drive when the device index can be read, and otherwise forgets the index
  itself: the next draft starts a new device-only drafts drive (nothing is deleted).

## 2026-12-16 — Ticket 10 fix pass 2 (contract unchanged)

- Contract unchanged: `usePrivateWorkspace`, `DraftEditor`, `PublishedInvoice`. `DraftPageShell` needs no change.
- An open draft stops writing the moment its drive syncs somewhere it must not: every edit is checked against the sync
  remotes as they are right before it (`guardDraftDispatch` + `draftWriteProblem`), and the space re-checks on each
  `onSyncStatusChange` and every 2 s. The editor then closes with the reason ("Billing stopped editing this draft").
  This is detection, not prevention: what was already in the drive goes out as soon as the remote is added.
- Refusals carry a `recovery`: `none` (environment: no local reactor or browser storage), `reset`, `settings`
  (Disconnect or Reset) or `connect` (a private drive syncs with the organization's host, or a host Billing cannot
  identify: only removing that sync in Connect helps, and Reset is refused so the warning stays on). Settings shows
  only the actions the recovery allows.
- Reset retires this device's indexes instead of forgetting them: they are never read again, but a retired drive that
  starts syncing with the organization's host closes the space again. Reset also drops old browser-storage entries.
  Clearing site data or Reset hides older device-only drafts and their links from Billing; they stay in Connect.
- Migration: the index is anchored right after it is initialized; old settings or links the model refuses are dropped
  instead of failing every load.
- A private draft or the device index that also sits in another drive (a relationship from that drive) closes the
  space: a drive syncs every document it lists.
- Host comparisons ignore a trailing dot (`comparableOrigin`); an IP address or another DNS name of the same host still
  compares as different (Billing does not consult DNS).

## 2026-12-16 — Private fix pass (contract unchanged)

- Contract unchanged: `usePrivateWorkspace`, `DraftEditor`, `PublishedInvoice`, types.
- Every organization drive Billing opens (never one of the account's private drives) is remembered on this device with
  its hosts (`device-anchor.ts`, key `ph-billing:organization-hosts:v1`, ids and origins only, for all accounts, never
  forgotten). Every personal-drive check refuses all of them, whichever organization is open (`organizationOriginsOf`
  takes `known`). A host this device never opened Billing from, or another name or IP of a known one, still passes;
  Settings says so.
- `BillingShell` wraps Connect's `children` in `GuardedConnectDocument`: a document opened in Connect's own editor (for
  example a draft in a private drive) mounts only once the network and attachment guards are armed, on every drive.

## 2026-12-16 — Ticket 27: files in private drafts (additive, ADR 0020)

- Contract unchanged for the shell: `usePrivateWorkspace`, `DraftEditor`, `PublishedInvoice`.
- `DraftEditor` hands the draft's private store to the attachment guard while it is open (`openDraftAttachments`), and
  lists the draft's files under the editor ("Files in this draft", with Download and "File not on this device").
- `readOpenDraftFile(draftId, ref)` (`attachments.ts`) reads a file of the draft open in Billing; the submit dialog uses it
  to list every attached file checked by default. Exactly the checked files upload through the existing evidence path.
- Device files live in IndexedDB `ph-billing:private-files:v1:<account>`, keyed by sha256 (`draft-files.ts`). Reset
  deletes nothing; clearing site data removes them.
