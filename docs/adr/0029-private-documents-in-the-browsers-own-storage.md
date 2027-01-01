# 0029. Private documents are kept in the browser's own storage

Status: accepted
Date: 2027-01-01
Amends: [0021](0021-the-private-space-has-no-drive.md)

## Context

Since ADR 0021 the private index, the profile and the device-only drafts were loose documents in Connect's local reactor. Connect keeps that database in memory, once per tab, and each tab writes its own state of the whole database back to the browser. Two tabs don't see each other's changes, so the one that writes last wins.

Everything that also lives on a Switchboard comes back with the next sync. A private draft lives nowhere else. With Billing 0.0.28 a draft made in one tab was gone after that tab was closed and an older tab received a colleague's change; of two drafts made in two tabs, one remained. This needs no mistake by the person, only a second tab.

## Decision

The device-only documents live in a database of Billing's own in this browser (IndexedDB, `ph-billing:private-documents:v1`), one row per document with its whole history. Connect's local reactor keeps the personal drive only.

- **Every change reads, changes and writes its row in one transaction** (`kept-documents.ts`). The browser runs these one after another for all tabs, so two tabs that change one draft both keep their change. A tab tells the others what changed (`BroadcastChannel`), and an open draft shows it.
- **They stay Powerhouse documents.** The document model's own reducer applies each action, and undo and redo write what Powerhouse would write for that document. So the history of changes, the `.phd` file and submitting work as before. An action the model refuses is left out of the history and reported, where the reactor stored it with its error.
- **One port for both places** (`private-port.ts`). The registry, the workspace and the checks of ADR 0021 don't know where a document is kept. No drive can hold a document that is only in this storage and no sync can carry it, so for those the questions about parents and sync are answered without Connect.
- **The invoice form finds the draft without Connect.** The form brings Connect's document bar, whose hidden buttons look the open document up in Connect's store. Inside the form that store answers with the draft kept here (`KeptDraftStore.tsx`).
- **A change that can't be saved says so** above the draft, for example when the disk is full. The last saved state stays.
- **The browser is asked not to clear this storage** when the disk is full. It may refuse.

## Documents from older versions

- A document that the private index names and that is missing here is taken over from Connect with its full history the first time it is read. Connect's copy is not changed and not deleted, so going back to an older version still finds what was there.
- An older version may still be open in another tab. What it adds to its copy afterwards is added here at the next visit, once. What is written here is never written back to Connect.
- A copy that was linked to a drive, or that reports a sync, is not taken over. It stays in Connect and the private space stays closed until the link is gone, as in ADR 0021.
- Deleting a draft deletes the older copy first, then the draft. Its id stays behind as deleted, so that no older copy brings it back.

## Consequences

- Connect's "Clear Storage" no longer deletes the private drafts. Clearing the browser's data for the site does.
- A change to a device-only draft carries no signature: Connect signs in its reactor. Nobody else ever reads these signatures; submitting signs as before.
- The private space still refuses to open when Connect has no local reactor. Only the personal drive needs one now, so this can be lifted later.
- The old copies take room in Connect's database. A later version may delete them once no older version is in use.

## Tests

`kept-documents.test.ts` (two tabs at once, undo and redo, no room left), `kept-draft.test.tsx` (an open draft follows another tab), `real-reactor.test.ts` (taking over from a real reactor, adding later changes once, a linked copy stays where it is).
