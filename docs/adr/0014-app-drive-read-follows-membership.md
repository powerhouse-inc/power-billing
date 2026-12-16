# 0014. App-drive READ follows membership

Status: accepted
Date: 2026-12-16

## Context

Connect checks drive access before it loads Billing. A contributor in the directory could still get a 404. Design 07 (D2 and D4) and the operator guide left the drive grant to the host operator.

## Decision

The Billing workspace directory is the source of membership (ADR 0001). This replaces design 07's manual app-drive grant step. After bootstrap and each directory save, including activation, `billing-api` grants app-drive `READ` to each current member. Members listed during setup get `READ` before activation so the first administrator can complete setup and invited members can prepare private drafts; `billing-api` refuses submissions until activation. Billing never grants `WRITE` or `ADMIN`, and never grants access on the ledger drive or workspace document.

The permission row records the billing key's DID in `grantedBy`. Billing manages only its own rows, including those from previous trusted billing keys. It leaves operator grants in place. It revokes a departing member's managed row before dispatching the directory change. A failed revocation returns `UNAVAILABLE` and leaves the directory unchanged. The reader sweep repairs missing or stale grants from the trusted workspace.

## Consequences

- The app drive must stay empty because `READ` on it is now automatic. Readers can see drive metadata, read child documents, and sync the drive collection. Keep the ledger drive separate and unlinked. Invoice access still depends on each invoice's grants.
- Remove members in Billing. Deleting a grant alone is temporary. Operators must remove any manual access they gave. Powerhouse 6.3 has no conditional permission write. Avoid concurrent manual edits to the same row.
- A former member keeps access to their own published invoices through the API with the canonical drive id (ADR 0008). They need no app-drive grant for this.
- Connect still blocks an unreadable remote drive before Billing runs. A signed-in person can open a local Billing drive for private drafts and private settings. A readable drive alone gives no Billing role.
