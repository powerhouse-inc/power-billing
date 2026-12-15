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
// ws: { drafts, locations, loading, error, create, sourceLabel, settings }
//   locations: Record<draftId, "device" | "personal">   <- ADDITIVE, use for the Location column
//   create(): Promise<string> -> new draft id; rejects with a user-facing message when unsafe
<DraftEditor id={draftId} onBack={...} onSubmit={async (state) => {...}} />
<PublishedInvoice state={submittedState} />
// ws.settings: render under Settings > Private workspace. It has no heading (you own it).
```

Behaviour the shell can rely on

- `address` must equal Renown's signed-in user. Mismatch, signed out, or an account switch: `error` set, `drafts` []
  immediately (derived in render), `create` rejects. A view loaded for another identity is never returned.
- Drafts are never written to `driveId`. If `driveId` is one of this account's private drives the hook refuses.
- Connect without a local reactor (remote-only): refused, because a "local" drive would land on a server.
- `DraftEditor` opens only ids that `usePrivateWorkspace` listed for the current account; anything else shows
  "not in your private workspace". Keep the hook mounted while a DraftEditor is open (editor.tsx already does).
- `DraftEditor` renders its own bar: Back, title, location badge, Undo/Redo, "Submit for payment" -> `onSubmit(state)`.
  It is disabled unless status is DRAFT. If `onSubmit` rejects, its message is shown in the bar.
- Inside the editor, status and payment actions are refused, the invoice-addon calls (PDF extraction, Request Finance,
  Safe) are blocked, and attachment upload/view is refused with a message (no upload to the org).
- `PublishedInvoice` is inert and read-only, falling back to a plain summary if the editor cannot render it.
- Neither root carries `bl-invoice-embed` any more: your wrappers already add it (a nested one gave double borders).

Requests (non-blocking)

1. UI agent: `.billing .bl-invoice-embed { overflow: hidden }` stops my sticky draft bar from sticking. `overflow: clip`
   keeps the rounded corners and lets sticky work.
2. UI agent (optional): when `!canSubmitToOrg`, my Submit button still calls `onSubmit`. Either refuse in
   `openConfirmForState` (you already show the callout), or ask me for a `canSubmit` prop.
3. PM / package owner: private-draft attachments need `@powerhousedao/reactor-attachments` declared as a dependency
   (it is only transitive today). Then I can route attachments to the personal Switchboard's store instead of refusing.

## 2026-12-15 — Fix pass F3 changes (no contract change)

- Contract unchanged: `usePrivateWorkspace`, `DraftEditor`, `PublishedInvoice`, types.
- Router-mode Connect (multi-reactor `fullReactorClient`) now yields the refused view with the no-local-reactor reason, and drafts are written only through the verified in-process client.
- Connecting a personal drive on the organisation's Switchboard (any origin serving the org drive's sync channel) is refused before any token is sent.
- Request 3 (declare `@powerhousedao/reactor-attachments`) withdrawn: not needed while private attachments are refused.

## 2026-12-15 — Conformance pass 10a (no contract change)

- Contract unchanged: `usePrivateWorkspace`, `DraftEditor`, `PublishedInvoice`, types.
- `DraftEditor` and `PrivateWorkspaceSettings` now state plainly when drafts live only on this device (ADR 0005) and offer a `Download .phd` action for each draft using `useDownloadDocument`.
- Private workspace styles moved from `private/styles.ts` (inline `<style>`) into `design-system/private.css`; root `style.css` should import `./design-system/private.css`.
