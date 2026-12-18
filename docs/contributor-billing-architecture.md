# Contributor Billing architecture

How the Powerhouse Billing Connect Drive App separates private drafts from organization invoicing, stores all state in document models, and enforces access per document.

[Interactive billing demo](index.html#billing) · [Authorization guide](powerhouse-authorization/references/authorization.md#contributor-billing-app) · [Architecture decisions](adr/README.md) · [Operator runbook](../BILLING-OPERATOR.md)

## Overview

One Connect Drive App (`editors/billing/`, app id `billing`) serves contributors, reviewers, payment operators, and administrators. A contributor prepares private drafts in their own local reactor or on an optional personal Switchboard they control. When they choose **Submit for payment**, the organization's Switchboard publishes a separate `powerhouse/invoice` document into a protected ledger drive holding only the allow-listed fields and selected evidence. Finance reviews and records payments on that published invoice without ever accessing the contributor's private drive.

All billing state lives in Powerhouse document models (ADR 0001). Relational tables exist only as derived processor read models that rebuild from the reactor's operation store.

## Where data lives

```text
+--------------------------------------------------------------------------+
|                       Powerhouse Billing Drive App                       |
|                            Connect + Renown                              |
+----------------------+---------------------------------------------------+
| My invoices          | Private drafts, published copies, evidence        |
| Review / Payments    | Review queue, decided invoices, payment stages    |
| Access / Settings    | Directory, policies, directory history, private   |
+----------+-----------+-------------------------------------+-------------+
           | Private work                                    | Submit copy
           v                                                 v
+--------------------------+                    +--------------------------+
| Local reactor            |                    | Organization Switchboard |
| On contributor's device  |                    | billing-api subgraph     |
| No drive: loose drafts,  |                    | BillingIndex processor   |
| profile, private-index   |                    | Ledger drive (protected) |
+----------+---------------+                    |  - billing/workspace     |
           | Optional private sync              |  - published invoices    |
           v                                    | Attachments store        |
+--------------------------+                    +--------------------------+
| Personal Switchboard     |
| Controlled by contributor|     No sync or link between private drives,
| Dedicated private drive  |     the app drive, and the ledger drive.
| Synced drafts            |
+--------------------------+
```

| Location                                | Who controls it                          | What lives there                                                                                                                                                                                                                          |
| --------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local reactor (browser)                 | Contributor on this device               | Loose documents in no drive (ADR 0021): device-only drafts, `billing/private-index` (settings, links, the ids of the drafts and profile), `billing/contributor-profile`; and local replicas of connected drives.                          |
| Personal Switchboard (optional)         | Contributor                              | Dedicated private drive syncing private drafts and the contributor profile across devices. Needs `powerhouse/invoice` (`2.0.1`) and `billing/contributor-profile`; no organization workspace. Receives no submission links.               |
| Organization Switchboard (app drive)    | Organization host operator               | The drive members open in Connect (`preferredEditor: "billing"`). Billing manages member `READ` grants. Keep the drive empty.                                                                                                             |
| Organization Switchboard (ledger drive) | Organization Switchboard (`billing-api`) | One `billing/workspace` document (directory, policies, organization billing details, submission registry) and one published `powerhouse/invoice` document per submission. Ownerless, explicitly protected, with no link to the app drive. |

## Document models and trust anchors

Billing bundles four document models (`powerhouse.manifest.json`, `document-models/`):

- **`billing/workspace` v1 (`.bws`).** One document per organization in the ledger drive holds the organization metadata, directory, policies, shared organization billing details (ADR 0022), and submission registry (ADR 0010). Because the reactor runs one document's operations one at a time, reducer checks enforce every rule that could race (role checks, duplicate invoice numbers, single correction replacement, submission caps, and in-flight decision gates).
- **`powerhouse/invoice` v1 and v2.** Re-exported from `@powerhousedao/invoice/document-models/invoice` in `document-models/invoice/index.ts` so Connect and Switchboard load the model without `@powerhousedao/invoice`'s editors, processors, or unguarded `invoice-addon` subgraph. Each submission creates a new v2 invoice document in the ledger drive whose operation history records the finance lifecycle.
- **`billing/private-index` v1 (`.bpi`).** One loose document per device, in no drive, holds private-space settings, links from private drafts to their submissions, and the ids of the device-only drafts and profile (`draftIds`, `profileIds`) (ADR 0012, ADR 0021).
- **`billing/contributor-profile` v1 (`.bcp`).** One document in the contributor's private workspace holds their private legal entity, default currency and payment routing details, used to prefill new private drafts (ADR 0016).

### Organization trust anchor

Any signed-in user can create a `billing/workspace` document through generic GraphQL, and Switchboard signs generic mutations with its host key. To prevent a forged workspace from claiming an organization's app drive, `billing-api` signs `BOOTSTRAP` and `RETIRE_WORKSPACE` with a dedicated P-256 `did:key` key pair, the **billing key**, separate from the Switchboard host key (ADR 0011).

The `BillingIndex` processor (`processors/billing-index/`, namespace `BillingIndex`) indexes validly v2-signed `BOOTSTRAP`, `RETIRE_WORKSPACE` and `REANCHOR_WORKSPACE` operations in the read-model database. It records them whether or not the reducer refused them: it never reads an operation's `error`, which a replay does not carry, so it builds the same rows live and after a rebuild. It trusts only the current billing key and any rotated keys listed in `BILLING_SIGNER_PREVIOUS_DIDS`. A rotated key counts only up to the cutoff the operator records for it (`did@<cutoff>`: the last operation-index ordinal when it stopped signing; the index never computes, raises or deletes one), so it never sets up a new organization; a host operator moves an existing organization to the current key with a `REANCHOR_WORKSPACE` that `billing-api` signs ([ADR 0019](adr/0019-rotated-billing-keys-and-re-anchoring.md)). Without a usable current billing key, or if Switchboard reports no host key (`SIGNER_MISSING (HOST_KEY_UNKNOWN)`), `BillingIndex` trusts no keys and `billing-api` answers `UNAVAILABLE` for every organization. Before accepting a candidate workspace, `billing-api` verifies the document itself: its type, organization fields, `retired: false`, explicit protection with no owner and zero grants on both the workspace and the ledger drive, and incoming relationships of every type (the ledger drive must be the workspace's only incoming relationship, as a `child` edge, and the ledger drive has none; any other edge, or a list too long for one page, is `WORKSPACE_UNSAFE`). Earliest reactor-assigned `ordinal` wins.

### Device trust anchor

On the contributor's device, a `billing/private-index` document cannot vouch for itself because a synced drive could deliver an untrusted index. Browser storage keeps the ids of the `billing/private-index` documents this device created, keyed per account under `ph-billing:private-index:v2:<account>` (indexes made before ADR 0021, each in a device drive, under `ph-billing:device-index:v1:<account>`) (ADR 0012). Billing ignores any index whose id is not anchored there, and keeps the private space closed if browser storage is unavailable.

Browser storage also keeps a device-wide list of every organization drive Billing has opened and its sync origins under `ph-billing:organization-hosts:v1`. That list spans all accounts on the device, holds only drive ids and origins, and is never cleared (not even by **Reset**). Opening Billing on an account's own private drive never records its host.

## Private drafts and personal Switchboard

On a local Billing drive, signed-in people can use **Drafts** and **Settings > Private workspace** without an organization. The same applies to nonmembers on a readable drive and to members waiting for activation. Operators and administrators still get their setup screens. Only active contributors can submit. Connect cannot open an unreadable remote drive. Its drive lookup returns 404 before Billing runs.

- **Device-only drafts (ADR 0005, ADR 0021).** Billing starts in device-only mode. No drive is created for them: drafts, profile and index are loose documents in the local reactor, so Connect shows only the organization's Billing drive. Old device drives (named "Billing · private drafts (this device)") are not migrated, detached or deleted by Billing; if encountered, Billing leaves them untouched and directs Reset in Settings (opening Billing on one still refuses). Drafts saved on this device are lost if browser storage is cleared and cannot be moved to a personal Switchboard in this release. Billing warns plainly and provides **Download .phd** per draft for backup and re-import.
- **Personal Switchboard (optional).** A contributor may connect a single-user Switchboard (`ADMIN_ONLY`) by entering `https://<host>/d/<drive>` in **Settings > Private workspace** and confirming trust in that exact origin before Billing sends a Renown bearer token. Every personal Switchboard check (on connect, load, create, draft edit, and sync check) refuses the open organization's origins, every remembered organization drive's origins, and every remembered origin in `ph-billing:organization-hosts:v1`, whichever organization is open. Billing cannot detect an organization Switchboard this device has never opened Billing from, or another DNS name or IP address of a known organization host, because Billing does not resolve DNS.
- **Detection, not prevention.** Connect allows adding a sync remote to any local drive. Billing checks sync remotes, sync status and authoritative unfiltered parent/collection state right before every write of a draft, the profile or the index (including toolbar Undo/Redo and file `send`), on `onSyncStatusChange`, and every 2 s. If a retired device drive gains a remote to the organization's host, if the personal drive syncs with any known organization host or an unidentifiable host, if a loose document reports a sync status, or if a private draft, the profile or the index gains a parent, Billing stops editing open drafts ("Billing stopped editing this draft") and closes the private space, warning not to delete the file or drive in Connect. Documents already in that drive sync out as soon as the remote is added.
- **Reset.** In **Settings > Private workspace**, **Reset** retires the account's device anchors (so Billing stops reading them while continuing to watch retired drives for organization-host sync) and clears legacy browser-storage entries. It does not clear `ph-billing:organization-hosts:v1`. The next draft starts a fresh private index (no drive). Older device drafts stay in the browser, unlisted, until site data is cleared. Reset is disabled when a private drive is actively syncing with a known organization host.
- **Editor guards.** `DraftEditor` wraps `@powerhousedao/invoice`'s editor, blocks status and payment actions, blocks add-on network calls, and installs a refusing attachment service so private drafts never upload files to the organization before submission. `BillingShell` also wraps any Connect-rendered document editor (`children`) in `GuardedConnectDocument`, which arms those same network and attachment guards before the child mounts on every drive.

## Submission, review, and payment lifecycle

### Submit for payment

1. Connect hashes and uploads selected evidence bytes to the organization Switchboard only when the contributor selects **Submit for payment** (going back to the draft uploads nothing). Connect then sends their `attachment://v1:<sha256>` refs with the invoice fields and an opaque `submissionKey` per draft revision. If the organization Switchboard refuses the submission after upload, uploaded bytes stay in its attachment storage because the attachment client has no cancel or delete operation. Unreferenced bytes are served to no one unless a document later references them. Uncommitted reservations expire after 24 hours, while committed bytes do not expire.
2. `billing-api` validates and sanitizes allow-listed fields (dropping notes, unselected files, and unknown keys), runs a dry run of the invoice actions, and claims the submission on the Billing workspace (`CLAIM_SUBMISSION`, content-addressed id from contributor address and `submissionKey`). Wallet `rpc` is omitted from the protocol's `Party` type and GraphQL schema, so the client strips it and GraphQL refuses it. `CLAIM_SUBMISSION` refuses an evidence ref only when another contributor's submission already uses it.
3. `billing-api` creates an explicitly protected, ownerless `powerhouse/invoice` document in the ledger drive, attaches its id to the claim (`ATTACH_INVOICE`), and dispatches the invoice actions ending with `ISSUE`.
4. `billing-api` grants the contributor `READ` on the `PUBLISHING` invoice and checks each evidence ref as the contributor for up to 2 s. If any file is still pending, unreadable, or not yet indexed, the claim stays `PUBLISHING` and `billing-api` answers `EVIDENCE_PENDING`. Retrying with the same `submissionKey` resumes publication, and repair abandons stale claims whose evidence stays unreadable past `attachmentReservationMs` (default 24 hours).
5. `PUBLISH_SUBMISSION` moves the claim to `PUBLISHED` (`ISSUED`), and `billing-api` syncs per-document `READ` grants to reviewers.

### Review, second review, and payments

| Stage                                 | Authorized actor                                                                | Invoice v2 operation                                                                                                                 | Result                                                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Review                                | Reviewer (not owner)                                                            | `ACCEPT` (with `payAfter`) or `REJECT` (with reason and `final`)                                                                     | `ACCEPTED`, or `REJECTED` (return for correction, or reject for good)                                                                                                              |
| Second review (ADR 0007)              | Contributor, then reviewer (not owner)                                          | New published invoice with `replaces` and required one-line `changeNote`                                                             | New version keeps the invoice number and queue position by chain start time. Returned version stays read-only. Reviewers see computed field, line-item, total, and evidence diffs. |
| Schedule payment                      | Payment operator (not owner, not approver if policy is on)                      | `SCHEDULE_PAYMENT` (after `payAfter`)                                                                                                | `PAYMENTSCHEDULED`                                                                                                                                                                 |
| Record transfer                       | Payment operator (not owner, not approver if policy is on)                      | `REGISTER_PAYMENT_TX` (server records its own time)                                                                                  | `PAYMENTSENT`                                                                                                                                                                      |
| Confirm receipt                       | Owner (including former members)                                                | `CONFIRM_PAYMENT` (exact invoice total)                                                                                              | `PAYMENTRECEIVED`                                                                                                                                                                  |
| Payment problem (ADR 0004)            | Payment operator (`PAYMENTSCHEDULED` or `PAYMENTSENT`) or owner (`PAYMENTSENT`) | `REPORT_PAYMENT_ISSUE`                                                                                                               | `PAYMENTISSUE`                                                                                                                                                                     |
| Pay again or close payment (ADR 0004) | Payment operator (not owner, not approver if policy is on)                      | `REAPPROVE_PAYMENT` or `CLOSE_PAYMENT` (`UNDERPAID`, `OVERPAID`, `CANCELLED`; from `ACCEPTED`, `PAYMENTSCHEDULED` or `PAYMENTISSUE`) | Back to `ACCEPTED`, or `PAYMENTCLOSED` (reopenable with Pay again)                                                                                                                 |

Billing moves no real money. The stock `invoice-addon` subgraph is blocked by `hosts/switchboard/plugins/deny-package-subgraphs.js`, and `hosts/switchboard/host.js` scopes `@powerhousedao/switchboard/plugins/mcp` to `verbs: ["dev"]` so production Switchboards do not mount `/mcp`.

`recordPayment`, `reportPaymentIssue`, and `confirmReceipt` require `paymentId` to name the invoice's newest, unconfirmed payment (`INVALID_STATE` otherwise).

Two-document writes (workspace gate plus invoice action) use `BEGIN_TRANSITION` (recording `invoiceActionId`) and `COMPLETE_TRANSITION`. If the invoice model refuses the action, `COMPLETE_TRANSITION` records `FAILED` with `refused: true` and leaves nothing held. If the invoice job stalls or its answer is lost and the decision completes `FAILED`, `failed` holds the record so only `failed.actor` can retry that same decision. Reconcile clears `failed` by settling a late job with `SETTLE_LATE_TRANSITION`, or by dispatching `DISMISS_FAILED_TRANSITION` once the invoice's operations show every id in `failed.invoiceActionIds` was refused. `SYNC_STATUS` refuses while `failed` is set and always refuses `ACCEPTED`, `REJECTED`, `DRAFT`, and `CANCELLED`. Directory saves, invoice submissions and authorized invoice decisions trigger bounded repair of stale claims and decisions, while a background reader sweep reconciles permission rows every 5 minutes (see [BILLING-OPERATOR.md](../BILLING-OPERATOR.md)).

## Access, policies, and directory history

### Roles and per-document grants

`billing-api` writes billing documents as the host signer. After bootstrap and each directory save, including activation, it grants app-drive `READ` to every current member ([ADR 0014](adr/0014-app-drive-read-follows-membership.md)). It manages invoice `READ` separately. It never grants `WRITE` or `ADMIN`. The billing key's DID in `grantedBy` identifies managed rows. Operators retain responsibility for their manual grants.

Keep the app drive protected and empty. Its readers can read child documents and sync its collection. The ledger has no link to it. The operator must set `DEFAULT_PROTECTION=true` or protect the drive explicitly. Billing checks drive access but does not check the protection setting itself.

Billing does check that the app drive is empty (ticket 23b). While the drive has any `child` edge, bootstrap and directory saves that add a member answer `INVALID_STATE`, and reader syncs grant nobody on the drive. They still revoke rows of non-members. A bootstrap grants its administrator only after the index confirms its workspace; during index lag the sweep does it. A directory save that finds the sweep holding the drive answers "try again" at once.

The reader sweep repairs missing grants and removes stale managed rows. To end membership, remove the directory entry. While drive access is missing, `readersOf` withholds finance access. Former members can still use the API with the canonical drive id for their own published invoices (ADR 0008).

| Actor                    | Private drafts                   | App drive         | Published invoices                                                                                                                                                                                                |
| ------------------------ | -------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contributor              | Own only                         | `READ`            | Own submissions (and own `PUBLISHING` invoice while checking evidence)                                                                                                                                            |
| Former member (ADR 0008) | None (hidden in Billing)         | None from Billing | Own published invoices: read, confirm receipt, and report a payment problem                                                                                                                                       |
| Reviewer                 | None (contributor role required) | `READ`            | Other members' `ISSUED` invoices, every version in an `ISSUED` correction chain (ADR 0007), and invoices they personally decided while they keep the `reviewer` role (ADR 0006)                                   |
| Payment operator         | None (contributor role required) | `READ`            | Other members' invoices in `ACCEPTED`, `PAYMENTSCHEDULED`, `PAYMENTSENT`, `PAYMENTISSUE`, and `PAYMENTCLOSED`, and invoices they scheduled or recorded payment for while they keep the `payments` role (ADR 0017) |
| Administrator            | None (contributor role required) | `READ`            | None from the `admin` role alone. Manages directory, policies, and directory history.                                                                                                                             |
| Host operator (`ADMINS`) | None from `ADMINS`               | Owner or admin    | Bypasses all host document permissions. Bootstraps unconfigured organizations. Keep separate from Billing members in production (ADR 0010).                                                                       |

`billing-api` revokes `READ` access before dispatching a workspace change that ends it, so a failed revocation leaves the workspace unchanged. Evidence downloads go through Connect's `useAttachments` with `SubmissionDetail.documentId`, and Switchboard serves bytes only to current `READ` holders of that invoice document.

### Policies and directory history

Three organization policies live in the Billing workspace. The first two are off by default; the third is on:

- **`separateApproverAndPayer` (ADR 0002).** Prevents the approver of an invoice from scheduling, recording, reporting a payment problem on, paying again, or closing its payment.
- **`adminRoleChangesNeedAnotherAdmin` (ADR 0003).** Prevents an administrator from changing any of their own roles. Dropping your own `admin` role is always refused.
- **`ownInvoiceNeedsAnotherReviewer` (ADR 0026).** Prevents anyone from accepting or rejecting their own invoice. When it is off, an administrator who is also a reviewer may review their own invoice. Nobody pays their own invoice either way. Workspaces stored before ADR 0026 have no value for it, which counts as on.

Every member reads the policies and the organization's shared billing details (which prefill the bill-to party on new private drafts, ADR 0022; former members and non-members receive `null`). Administrators change them and view a read-only **directory history** built by replaying the workspace's `BOOTSTRAP`, `SAVE_DIRECTORY`, `SET_POLICIES`, `REQUEST_POLICY_OFF`, `CONFIRM_POLICY_OFF`, `CANCEL_POLICY_OFF` and `SET_BILLING_DETAILS` operations (ADRs 0010, 0013 and 0022).

### Live updates

`billing-api` serves a data-free `billingChanged(driveId)` subscription over Switchboard's `/graphql/subscriptions` WebSocket endpoint (`graphql-ws`, [ADR 0023](adr/0023-live-updates-via-data-free-subscription.md)). Events carry only `{ seq, at }` (no invoice or organization data) and coalesce bursts per drive into a 300 ms window; open subscriptions are bounded to 5 per caller (`LIMIT_REACHED`). Only current members (any role, with app-drive `READ`) and former members with published submissions (ADR 0008) may subscribe, re-checked before every event so removed members stop receiving events immediately and former members only learn when their own submissions change. The hub is `subgraphs/billing-api/live.ts`; the client is `editors/billing/lib/billingSubscription.ts`. Events come from mutating Billing API commands, background sweep repairs, and in-process reactor document events for verified `billing/workspace` and ledger `powerhouse/invoice` documents. `useBillingWorkspace` reloads `billingWorkspace` on each event (never overlapping an in-flight request), reconnects with capped exponential backoff, subscribes again when the server ends the stream, stops on `FORBIDDEN` or `UNAUTHENTICATED`, closes on sign-out, account switch, or unmount, and keeps the 15 s focus/visibility and 60 s periodic refresh as fallback (which also covers writes handled by another Switchboard replica).

## Implementation map

| Path                                     | Responsibility                                                                                                                                                                                                                                                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `document-models/billing-workspace/`     | `billing/workspace` v1 document model (directory, policies, submission registry, reducer invariants).                                                                                                                                                                                                       |
| `document-models/billing-private-index/` | `billing/private-index` v1 document model (device-only settings, links, drafts and profile ids).                                                                                                                                                                                                            |
| `document-models/contributor-profile/`   | `billing/contributor-profile` v1 document model (private legal entity and payment routing used to prefill new drafts, ADR 0016).                                                                                                                                                                            |
| `document-models/invoice/`               | Re-exports `powerhouse/invoice` v1, v2, and upgrade manifest without `invoice-addon`.                                                                                                                                                                                                                       |
| `processors/billing-index/`              | `BillingIndex` relational processor (`BillingIndex` namespace) and billing key loader (`signer.ts`).                                                                                                                                                                                                        |
| `subgraphs/billing-api/`                 | `billing-api` subgraph: typed GraphQL schema (`schema.ts`, `resolvers.ts`), authorization and lifecycle (`api.ts`), Switchboard adapter (`documents.ts`), per-document grant reconciler (`readers.ts`), views (`view.ts`), correction diffs (`changes.ts`), and directory history (`directory-history.ts`). |
| `billing/protocol.ts`                    | Shared wire contract, typed GraphQL query and mutation builders, and response parsing.                                                                                                                                                                                                                      |
| `editors/billing/`                       | Connect Drive App shell (`editor.tsx`, `components/BillingShell.tsx`), role views, access and policy screens, evidence upload and preview (`components/EvidenceSection.tsx`, `lib/orgAttachments.ts`), and correction comparison.                                                                           |
| `editors/billing/private/`               | Private workspace hook (`usePrivateWorkspace.tsx`), `DraftEditor`, `PublishedInvoice`, device index registry (`registry.ts`), browser trust anchors (`device-anchor.ts`), sync-remote guards (`guards.ts`), and personal Switchboard verification (`personal-endpoint.ts`).                                 |
| `hosts/switchboard/`                     | Switchboard host definition (`host.js`) and stock add-on guard plugin (`plugins/deny-package-subgraphs.js`).                                                                                                                                                                                                |
| `scripts/billing-signer-key.mjs`         | Generates and inspects the billing key in `.env`.                                                                                                                                                                                                                                                           |
| `scripts/e2e/`                           | Real-identity end-to-end test harness (`run.mjs`, `identities.mjs`, `switchboard.mjs`, `browser.mjs`).                                                                                                                                                                                                      |

## Connect reactor topology

Standalone Connect (`hosts/connect/host.js`) runs a local worker reactor (`worker` backend) so private drafts stay on the contributor's device. Vetra (`hosts/vetra/host.js`) and `cli` (`hosts/cli/host.js`) run Connect as a remote client with no local reactor, where `usePrivateWorkspace` refuses to open the private space rather than writing drafts to a remote server.
