# 0021. The private space on this device has no drive of its own

Status: accepted
Date: 2026-12-16
Amends: [0005](0005-device-only-drafts.md), [0012](0012-device-trust-ids-in-browser-storage.md), [0016](0016-my-profile-in-the-private-workspace.md), [0020](0020-files-in-private-drafts.md)

## Context

Billing kept each contributor's private index, profile and device-only drafts in a local drive, "Billing · private drafts (this device)". That drive opened in the Billing app, so Connect showed two Billing tiles, and opening the second one only said "Open your organization's billing drive". People asked for one Billing drive, with the private space inside the app.

The private documents must not move into the organization's Billing drive: that drive syncs with the organization's Switchboard and its members can read it (ADR 0014).

## Decision

The private space on this device is a set of loose documents in Connect's local reactor: the `billing/private-index`, the `billing/contributor-profile` and the device-only drafts. Each is created with `write.create(document)` and no parent, so it belongs to no drive and has no incoming relationship. Billing never creates a drive for it.

- **What lists them.** The trusted private index names its drafts and profiles (`draftIds`, `profileIds`, added to `billing/private-index` v1). Billing reads exactly those ids with `read.find({ type, ids })`. It never lists a private document by type alone, because that would also return organization documents, and it never opens a document the index does not name. A new draft's id is written to the index before the draft is stored, so a draft cannot exist on the device without the index naming it.
- **Trust.** Unchanged from ADR 0012: browser storage keeps only the ids of the indexes this device created. New indexes are kept under `ph-billing:private-index:v2:<account>`; the old key `ph-billing:device-index:v1:<account>` is still read, so a browser tab still running the old code cannot overwrite the new ids.
- **The personal Switchboard** keeps its drive: sync works per drive. Nothing about it changes.

## Why loose documents are at least as private as the device drive

The reactor syncs per drive: a remote syncs one drive's collection, and a document joins a collection only when a drive adds a relationship to it (`DriveCollectionId.forDrive`, `ADD_RELATIONSHIP` from a drive). A loose document is in no collection, so no remote can carry it. The device drive was protected only by having no remote; a loose document does not depend on that. `real-reactor.test.ts` shows that a loose document has no parent, that a remote on another drive never reports it, and that Connect lists no drive for it.

## Threat model

- **Someone adds a private document to a drive** (Connect, a script, or an operation that arrives by sync naming its id). It then joins that drive's collection. Right before every write to a draft, the profile or the index, Billing reads the document's incoming relationships and refuses when there is any (any drive but the confirmed personal drive, for a personal draft). The space also reloads on the reactor's `parent_added` event and closes when a private document reports a sync status. Billing then writes nothing more to it and says which drive holds it; removing it from that drive in Connect ends the refusal. As before, this is detection: what the document already held can sync from that drive.
- **A remote on a folded drive.** A deleted drive keeps the history of its former members in its collection. Billing keeps watching the ids of the drives it folded: a sync remote on one closes the space, as a remote on the device drive did.
- **A planted index** is never read: trust comes from browser storage only.

## What replaces "the drive" in earlier decisions

- ADR 0005: "a device-only drive gaining a sync remote" becomes "a private document gaining a parent". Reset starts a new private index; drafts the old one named stay on the device, unlisted, until site data is cleared.
- ADR 0012: the anchors no longer name a drive. The fold-in below still reads the drive ids of old anchors.
- ADR 0016: the profile is a loose document named by the index, or a document in the personal drive.
- ADR 0020: a device-only draft's files stay in IndexedDB as before. Their write check is the parent check above.

## Folding in an old device drive

On open, Billing folds each device drive this device created into the loose space, then removes the empty drive, so the second tile goes away. It folds a drive only when all of these hold; otherwise it leaves the drive alone and keeps the earlier refusal:

1. the drive id is in this device's own anchors (active or retired), its anchored index is in it and belongs to the account, and it is not the drive Billing is open on or any organization drive this device remembers;
2. it has no sync remote and no parent, and holds only file nodes of drafts, profiles and its own index, with no folders.

Then, under the browser lock for the account: record the drafts and profiles in the index and read the index back; check the remotes again; remove the drive's `"child"` relationships (a deleted drive keeps its edges and its collection otherwise); `write.deleteDocument(driveId)` with the default `PropagationMode.None`, never `Cascade` and never `removeNode`; read every document again and check it has no parent. Each step can run again, so two tabs or a closed browser halfway through finish on the next open. Billing never deletes any other document. It never deletes a drive that syncs: deleting a remote drive in Connect can delete it on the Switchboard.

## Consequences

- Connect shows the organization's Billing drive and its own default drive, and no Billing drive for the private space. A connected personal Switchboard still shows as its own drive.
- Clearing site data still loses device-only drafts. Download .phd is still the backup.
- Opening Billing on an old device drive that could not be folded still refuses.
