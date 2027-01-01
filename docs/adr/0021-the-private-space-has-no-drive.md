# 0021. The private space on this device has no drive of its own

Status: accepted
Date: 2026-12-16
Amended by: [0029](0029-private-documents-in-the-browsers-own-storage.md) (where the documents are kept)
Amends: [0005](0005-device-only-drafts.md), [0012](0012-device-trust-ids-in-browser-storage.md), [0016](0016-my-profile-in-the-private-workspace.md), [0020](0020-files-in-private-drafts.md)

## Context

Billing kept each contributor's private index, profile and device-only drafts in a local drive, "Billing · private drafts (this device)". That drive opened in the Billing app, so Connect showed two Billing tiles, and opening the second one only said "Open your organization's billing drive". People asked for one Billing drive, with the private space inside the app.

The private documents must not move into the organization's Billing drive: that drive syncs with the organization's Switchboard and its members can read it (ADR 0014).

## Decision

The private space on this device is a set of loose documents in Connect's local reactor: the `billing/private-index`, the `billing/contributor-profile` and the device-only drafts. Each is created with `write.create(document)` and no parent, so it belongs to no drive and has no incoming relationship. Billing never creates, detaches, adopts or deletes a drive.

- **What lists them and who owns them.** The trusted private index names its drafts and profiles (`draftIds`, `profileIds`, added to `billing/private-index` v1), and Billing independently binds each created loose draft and profile to its creating account in browser storage (`ph-billing:private-docs:v1:<account>`). Billing reads only ids both named by the index and bound to the signed-in account, rejecting cross-account ownership conflicts before listing, prefill or mutation. A new draft is created empty, verified for isolation, and only then prefilled from the private profile through the guarded write path.
- **Trust.** Unchanged from ADR 0012: browser storage keeps only the ids of the indexes this device created. New indexes are kept under `ph-billing:private-index:v2:<account>`; older `ph-billing:device-index:v1:<account>` anchors are still recognized so opening Billing on an old device drive refuses cleanly. Confirmed personal drive ids are remembered device-wide under `ph-billing:personal-drives:v1` (ids only, no owner details, kept through Reset) so another account opening that drive refuses instead of misclassifying it as an organization drive.
- **Old device drives are not migrated.** Billing is deployed on new instances that never had device-only drives, so Billing has no fold-in, adoption, detachment or drive-deletion path. If a legacy device drive anchor is encountered, Billing leaves the drive and its documents untouched and directs the user to Reset in Settings to start a fresh loose space (while still refusing if Billing is opened directly on a legacy device drive or any account's confirmed personal drive).
- **The personal Switchboard** keeps its drive: sync works per drive. Nothing about it changes.

## Why loose documents are at least as private as the device drive

The reactor syncs per drive: a remote syncs one drive's collection, and a document joins a collection only when a drive adds a relationship to it (`DriveCollectionId.forDrive`, `ADD_RELATIONSHIP` from a drive). A loose document is in no collection, so no remote can carry it. The device drive was protected only by having no remote; a loose document does not depend on that. `real-reactor.test.ts` shows that a loose document has no parent, that a remote on another drive never reports it, and that Connect lists no drive for it.

## Threat model

- **Someone adds a private document to a drive** (Connect, a script, or an operation that arrives by sync naming its id — including from a drive whose read policy hides it from the read client). Right before every write to a draft, the profile or the index (including toolbar Undo/Redo and file upload `send`), Billing runs both a complete-paged visible parent check and an authoritative unfiltered local check (raw `document-indexer` / `operationIndex` in browser mode, or existence-only SQL via `inspector.queryReactorDb` in worker mode; failing closed if completeness cannot be established), plus a sync-status check for loose documents and a live remote re-check. The space also reloads on the reactor's `child_added` event and closes when a loose document reports a sync status. On refusal, Billing explicitly warns **not** to delete the file or drive in Connect (which would delete the document), and instead directs the user to stop sync, make a backup and ask an operator to remove only the relationship link.
- **Remaining concurrency window.** Powerhouse 6.3 executes jobs for different documents (a drive adding a relationship vs. a private document mutation) concurrently and provides no reactor-side atomic precondition on `document_collections` or `DocumentRelationship`. Billing closes the window as far as the platform allows by running the authoritative check immediately before submitting every `write.create` and `write.execute`, and by creating drafts empty before prefill, but a sub-millisecond TOCTOU window between the check and job commit remains. As before, this is detection rather than prevention for already-stored history.
- **A planted index** is never read: trust comes from browser storage only. Another local reactor caller appending a foreign draft or profile id to an anchored index is rejected by the independent per-account ownership binding in browser storage; a malicious package with full browser `localStorage` access remains outside the browser-storage boundary.
- **URL and session boundaries.** Private draft navigation uses an opaque session-local handle instead of the raw document id, Billing API and attachment requests set `referrerPolicy: "no-referrer"`, and sign-out unmount revokes the owning draft publication synchronously and aborts in-flight file transfers.

## What replaces "the drive" in earlier decisions

- ADR 0005: "a device-only drive gaining a sync remote" becomes "a private document gaining a parent or sync status". Reset starts a new private index; drafts the old one named stay on the device, unlisted, until site data is cleared.
- ADR 0012: the anchors no longer name a drive. Old v1 anchors and confirmed personal drive ids are still recognized so opening Billing on those drives refuses cleanly.
- ADR 0016: the profile is a loose document named by the index and bound to the account, or a document in the personal drive.
- ADR 0020: a device-only draft's files stay in IndexedDB as before. Both `reserve` and `send` re-run the draft's write check and cancel when access closes.

## Consequences

- Connect shows the organization's Billing drive and its own default drive, and no Billing drive for the private space. A connected personal Switchboard still shows as its own drive.
- No code path in Billing deletes, detaches or adopts any drive.
- Clearing site data still loses device-only drafts. Download .phd is still the backup.
- Opening Billing on a legacy device drive or any account's personal drive still refuses.
