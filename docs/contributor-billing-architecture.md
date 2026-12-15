# Contributor Billing App

## One Connect Drive App with private drafts and shared payments

**Architecture proposal · 15 December 2026**  
[Try the interactive billing example](index.html#billing) · [Read the authorization guide](powerhouse-authorization/references/authorization.md#contributor-billing-app)

Alice prepares an invoice on her laptop. She can keep it there or sync it to a personal Switchboard that she administers. On another device, she signs in with the same Renown identity, connects that private drive and continues editing. When she chooses **Submit for payment**, the organization receives a separate invoice with the fields and files she reviewed. Jeroen opens the same app to review and pay it. He never needs access to Alice’s drive.

The proposal uses the existing Powerhouse invoice model and editor. The personal storage settings, combined dashboard and publication workflow are features to build. The linked demo uses fictional records and makes no live connections.

[Architecture](#1-one-application-three-places-to-store-data) · [Knowledge Vault pattern](#2-the-knowledge-vault-pattern) · [Contributor view](#3-what-alice-sees) · [Personal Switchboard](#4-personal-switchboard-settings) · [Submit](#5-submit-for-payment) · [Finance](#6-what-jeroen-sees) · [Permissions](#7-who-can-do-what) · [Implementation](#8-implementation-map) · [Acceptance tests](#9-acceptance-tests)

## 1. One application, three places to store data

One app URL, one navigation shell and one set of editors serve both roles. Connect opens the billing Drive App on a drive route. The app combines the selected drive with explicitly chosen clients for private storage and organization requests. Everyday work stays in the same interface.

```text
┌──────────────────────────────────────────────────────────────────────────┐
│                       Contributor Billing App                            │
│                         Connect + Renown                                 │
├──────────────────────┬───────────────────────────────────────────────────┤
│ My invoices          │ Invoice editor · profile · receipts               │
│ Settings             │ Personal storage · connected drive · sync status  │
│ Finance              │ Review · payments · contributors · reports        │
└──────────┬───────────┴─────────────────────────────────────┬─────────────┘
           │ Private work                                    │ Submit a copy
           ▼                                                 ▼
┌──────────────────────────┐                    ┌──────────────────────────┐
│ Local reactor            │                    │ Organization Switchboard │
│ On Alice’s device        │                    │ Billing API              │
│ Local drafts and files   │                    │ Submitted invoices       │
│ Personal drive replica   │                    │ Reviews and payments     │
└──────────┬───────────────┘                    │ Contributor membership   │
           ↕ Optional private sync              └──────────────────────────┘
┌──────────────────────────┐
│ Personal Switchboard     │
│ Administered by Alice    │     No drive sync to the organization
│ Dedicated billing drive  │
│ Drafts, profile, files   │
└──────────┬───────────────┘
           ↕ Same personal drive
┌──────────────────────────┐
│ Alice’s second device    │
│ Same Connect application │
└──────────────────────────┘
```

| Where                          | Who controls it                           | What belongs there                                                                                              |
| ------------------------------ | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Local reactor                  | Contributor on this device                | Device-only drafts, offline changes, and local replicas of drives this device connects to                       |
| Personal Switchboard, optional | Contributor or their chosen host operator | Private billing drive, synchronized drafts, personal profile, receipts, timesheets and private submission links |
| Organization Switchboard       | Organization                              | Membership, billing instructions, published invoice copies, approved attachments, payment evidence and status   |

**Sync** keeps copies of the same private drive on Alice’s devices. **Publication** creates an independent organization record. There is no parent-child relationship between Alice’s private drive and the finance drive. Never sync the entire finance drive to every contributor.

## 2. The Knowledge Vault pattern

The design follows [Knowledge Vault’s drive editor](https://github.com/apeiron-M/bai-knowledge-note/blob/2d27ccda71c5e6f58c807e67dcb2561a0a099e49/editors/knowledge-vault/editor.tsx) and [DriveExplorer](https://github.com/apeiron-M/bai-knowledge-note/blob/2d27ccda71c5e6f58c807e67dcb2561a0a099e49/editors/knowledge-vault/components/DriveExplorer.tsx). A React shell combines custom views with the editor of the active Powerhouse document.

| Knowledge Vault          | Proposed billing equivalent |
| ------------------------ | --------------------------- |
| VaultShell               | BillingShell                |
| VaultSidebar             | BillingSidebar              |
| DriveExplorer            | BillingExplorer             |
| NoteList                 | InvoiceList                 |
| SourceList               | ReceiptList                 |
| GraphView                | PaymentOverview             |
| HealthDashboard          | FinanceDashboard            |
| AccessView               | ContributorManagement       |
| Knowledge Note Editor    | Existing Invoice Editor     |
| Knowledge Graph Subgraph | Billing Subgraph            |

The vault’s [remote-first client](https://github.com/apeiron-M/bai-knowledge-note/blob/2d27ccda71c5e6f58c807e67dcb2561a0a099e49/editors/knowledge-vault/lib/remote-first.ts) and [activation hook](https://github.com/apeiron-M/bai-knowledge-note/blob/2d27ccda71c5e6f58c807e67dcb2561a0a099e49/editors/knowledge-vault/hooks/use-remote-first.ts) direct editor traffic to the vault server while it is active. Billing needs both destinations active at once. Route each read, write and upload using the record’s origin. Give the editor the corresponding document and dispatch function. Avoid a global client swap when a user opens an invoice.

## 3. What Alice sees

```text
┌──────────────────────────────────────────────────────────────────────┐
│ Powerhouse Billing                                         Alice     │
├──────────────────┬───────────────────────────────────────────────────┤
│ Overview         │ My invoices                         + New invoice │
│                  │                                                   │
│ MY WORKSPACE     │ Outstanding $5,000   Received $15,000   Drafts 2  │
│ ▸ My invoices    │                                                   │
│   My profile     │ Invoice    Amount    Status        Location       │
│   Receipts       │ INV-005    $5,000    Draft         Personal cloud │
│   Timesheets     │ INV-004    $2,500    Draft         This device    │
│                  │ INV-003    $5,000    Submitted     Organization   │
│ ORGANIZATION     │ INV-002    $5,000    Received      Organization   │
│   Billing info   │ INV-001   $10,000    Received      Organization   │
│   Payment data   │                                                   │
│ Settings         │ Personal Switchboard · connected                  │
└──────────────────┴───────────────────────────────────────────────────┘
```

**My invoices** combines device-only drafts, private synchronized drafts and the signed-in contributor’s authorized submissions. Show a location and sync state so Alice knows what she can recover on another device. Key records by source, canonical document ID and branch. Use a private mapping to group a submitted draft with its published copy. Invoice numbers can repeat across contributors.

While offline, Alice can edit available private data. Label cached finance results with their last refresh time. A submission is pending until the organization confirms it. Keep unsent work visible after a failed connection.

## 4. Personal Switchboard settings

Make the connector optional and specific to the signed-in contributor. Start in **This device only** mode. Connecting an existing private drive sets the suggested destination for new private work. Existing local files stay where they are until Alice deliberately copies them.

```text
Settings / Personal Switchboard                         Alice
──────────────────────────────────────────────────────────────
Renown identity      Alice’s verified wallet and chain
Drive URL            https://alice.example/d/private-billing
Drive administrator  Alice
New private files    ( ) This device   (●) Personal Switchboard
Device               Laptop
Sync                 Up to date                  Last checked 14:32

[ Check connection ]  [ Copy selected drafts ]  [ Disconnect ]
──────────────────────────────────────────────────────────────
Organization         Powerhouse · connected separately
Finance receives only submissions you choose to publish.
```

### First device

1. **Prepare the host.** Alice runs or chooses a trusted Switchboard with persistent storage, the compatible invoice package and attachment support. She creates a dedicated private billing drive and gives her verified identity access. Alice can list her own wallet address in that instance’s `ADMINS`. A read or write grant alone does not establish server administration.
2. **Verify the destination.** Enter the full HTTPS drive URL, including `/d/<drive-id-or-slug>`. Confirm the trusted host before authenticated discovery. Check the returned canonical drive ID, GraphQL endpoint, available permissions and model versions. Display which account and host will be used. Offer a connection check with a disposable record to verify a write and an independent read back. A successful read alone proves only read access.
3. **Choose where new work goes.** With personal sync selected, create each new private document in the connected personal drive through the local reactor. Changes sync to Alice’s Switchboard. Mark pending, failed and confirmed writes distinctly. Use a local-only option for individual drafts. Offer an explicit copy of selected older drafts and attachments, with verification before the user removes any originals.
4. **Preserve isolation.** Keep the connection preference private and keyed to the verified account, chain and device. The finance API needs neither the private host URL nor credentials for it. Changing personal storage must leave the organization endpoint and Renown identity configuration intact.

A simple **dedicated, single-user** personal Switchboard could use the following host policy. Supply Alice’s own wallet address on that host. This assumes a compatible Renown verifier, protected infrastructure and no other users who need access.

```dotenv
AUTH_ENABLED=true
ADMINS=0x1111111111111111111111111111111111111111
DOCUMENT_PERMISSIONS_ENABLED=false
REQUIRE_AUTHENTICATED_CALLER=true
```

This selects `ADMIN_ONLY`. The sample address is a placeholder. If the host also serves other people, use appropriate document permissions, audit inherited access and review every operator with global rights. Alice’s admin status on her host grants no authority over the organization. Jeroen’s finance role grants no authority over Alice’s host.

### Second device

Alice opens the same app, signs in with the same wallet on the same chain, and authorizes the new app instance. The second device can have a different `did:key`. Both hosts must recognize its credentials. For policies tied to a creator key, provide a recovery administration grant or a deliberate key-transfer procedure.

For the first release, Alice re-enters the private drive URL or imports a QR code containing only that URL and an expected drive ID. Confirm the endpoint again. The app connects and waits for sync. **Signing in alone does not discover a personal Switchboard.** Automatic discovery would require a separately designed private settings service or user-controlled configuration.

On the second device, Alice can open synchronized INV-005 and her submitted invoices. Device-only INV-004 stays on her laptop. Before promising a file is available elsewhere, confirm its bytes reached the personal attachment store. A document reference alone is insufficient.

### Disconnect, sign out and recover

- **Disconnect** stops sync for this account and device. Warn about pending local changes and provide retry or export. Do not delete the drive, silently redirect writes or assume cached data disappeared. Offer local removal separately and preserve other devices.
- **Sign out** stops subscriptions, clears active identity state and closes access to local records and cached files. Isolate browser storage and worker state by account. On a shared computer, use separate protected profiles or encrypted private storage. A hidden sidebar is insufficient.
- **Loss of access** to the organization leaves Alice’s own drive under her control. Loss of access to her personal server cannot recall invoices that finance already received. Keep independent backups. Synchronized deletion can propagate.
- **Trust** extends to the person running a host and to software that can read local drafts. Private storage keeps drafts outside ordinary finance access. A signature does not encrypt data. If privacy must also withstand an untrusted app publisher, use a trusted, independently distributed client and design key management accordingly.

## 5. Submit for payment

```text
┌───────────────────────────────────────────────────────────────┐
│ Invoice INV-005                         Private draft         │
│ Issuer       Alice Consulting                                 │
│ Recipient    Powerhouse                                       │
│ Amount       $5,000 USD                                       │
│                                                               │
│ Share with Powerhouse finance                                 │
│ [x] Invoice.pdf      [x] Timesheet.pdf     [ ] Private notes  │
│                                                               │
│      [ Save draft ]                 [ Submit for payment ]    │
└───────────────────────────────────────────────────────────────┘
```

```text
Alice’s device ⇄ Alice’s personal Switchboard (optional)
       │
       │ Private invoice A123 · INV-005 · DRAFT
       │ Alice approves the fields and attachments to publish
       ▼
Organization billing API → Submission B456 · INV-005 · ISSUED
       │                                  │
       │ Receipt and status               ▼
       └──────────────→ My invoices       Finance review
```

1. Alice reviews the recipient organization, amount, payment destination and selected evidence. Validate the invoice under its actual model version.
2. Authenticate the request to the organization. Verify current contributor membership, organization and submit authority. Never rely on a wallet supplied in the invoice body as proof of ownership.
3. Build a new submission from an allowlist of approved fields. Exclude draft operations, unrelated files, private notes, private URLs, access lists and credentials. Use a stable submission key per revision and retry it after timeouts.
4. Create an independent protected organization document. Bind its canonical ID to the verified contributor and organization before exposing it. Transfer only the chosen attachments to the organization’s authorized store and verify them.
5. Apply the invoice model’s `ISSUE` action with the invoice number and issue date. Check the resulting state and job outcomes. Publish to the review queue only when the required files and permissions are ready. Failed attempts must stay out of review.
6. Return the submission ID, revision and status. Save the private link from A123 to B456. Mark that private revision as submitted in the app and prevent accidental repeat submission. The published document has its own history. Alice’s later edits cannot silently change what finance approved.
7. For a correctable rejection, return the reason, let Alice edit privately and submit a linked revision. Preserve prior evidence, enforce final rejection rules and keep only one revision payable. Reconcile concurrent submissions from two devices on the organization server.

**File handling is a separate decision.** The current [invoice PDF helper](https://github.com/powerhouse-inc/invoice/blob/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/editors/invoice-editor/uploadPdfChunked.ts) sends PDF chunks to an add-on for extraction. Keep the draft workflow local or direct it to a contributor-approved personal service. Explain any external processing before upload. A personal attachment reference does not give finance access to its bytes.

## 6. What Jeroen sees

Jeroen signs in at the same URL. His verified finance membership enables additional screens. A finance user who also contributes keeps a separate personal workspace.

```text
┌──────────────────────────────────────────────────────────────────────┐
│ Powerhouse Billing                                        Jeroen     │
├──────────────────┬───────────────────────────────────────────────────┤
│ Overview         │ Finance dashboard                                 │
│ MY WORKSPACE     │ To review $12,500   To pay $24,000                │
│   My invoices    │ Paid this month $87,000                           │
│   My profile     │                                                   │
│   Receipts       │ Contributor    Invoice    Amount    Status        │
│ FINANCE          │ Alice          INV-005    $5,000    Issued        │
│ ▸ Dashboard      │ Bob            INV-012    $4,000    Issued        │
│   Review         │ Carol          INV-003    $3,500    Issued        │
│   Payments       │ David          INV-008    $8,000    Accepted      │
│   Contributors   │                              [ Review invoices ]  │
│   Reports        │                                                   │
└──────────────────┴───────────────────────────────────────────────────┘
```

The rows illustrate a subset of the dashboard. Compute totals over authorized records, grouped by currency. Historical totals require separate reporting rights. Review contains `ISSUED` submissions. Payments contains `ACCEPTED`, `PAYMENTSCHEDULED`, `PAYMENTSENT` and `PAYMENTISSUE`. Distinguish payable items from transfers already in progress.

| Workflow step      | Authorized actor                                    | Invoice v2 outcome                                                                                     |
| ------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Accept or return   | Finance reviewer                                    | `ACCEPT` with `payAfter` → `ACCEPTED`, or `REJECT` with a reason → `REJECTED`                          |
| Start payment      | Authorized finance user through the payment service | After eligibility and provider checks, `SCHEDULE_PAYMENT` records the attempt and processor reference  |
| Verify transfer    | Reconciliation service                              | `REGISTER_PAYMENT_TX` records verified transfer evidence → `PAYMENTSENT`                               |
| Confirm receipt    | Contributor who owns the submission                 | `CONFIRM_PAYMENT` with the matching payment ID and amount → `PAYMENTRECEIVED`                          |
| Resolve exceptions | Authorized staff                                    | Investigate `PAYMENTISSUE` before reapproval or closure. `PAYMENTCLOSED` alone does not prove receipt. |

The Safe and Request Finance integrations require separate payment authorization. Re-read the approved revision and verified beneficiary, enforce the pay-after date, reserve one durable attempt and reconcile provider responses before retrying. An offline approval or a successful proposal alone cannot establish settlement.

## 7. Who can do what

| Action                                       | Contributor                    | Finance administrator                       |
| -------------------------------------------- | ------------------------------ | ------------------------------------------- |
| Create and edit private drafts               | Own only                       | Own only, with contributor role             |
| Connect a personal Switchboard               | Own only                       | Own only                                    |
| Read somebody else’s private drafts or files | No                             | No                                          |
| Submit an invoice                            | Own only                       | Own only, with contributor role             |
| Read submitted invoices                      | Own only                       | Authorized organization and workflow stages |
| Accept, return or schedule                   | No                             | Eligible invoices from other contributors   |
| Initiate Safe or Request Finance payment     | No                             | With payment authority, never for self      |
| Confirm receipt                              | Own only                       | Own only, with contributor role             |
| Change personal drive access                 | As authorized on personal host | No authority from finance role              |

Check these decisions in the billing API, including direct IDs, slugs, attachments, search, exports and live updates. The app’s finance administrator is an organization role. Switchboard’s `ADMINS` is a host-wide operator list. Removing organization membership must stop further organization requests without touching personal storage.

## 8. Implementation map

| Proposed component               | Responsibility                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `editors/contributor-billing/`   | Drive App shell, role-specific sidebar, combined invoice list, location indicators and finance dashboard      |
| `hooks/usePrivateWorkspace.ts`   | Bind account, device and private drive. Restore the selected location after verification.                     |
| `lib/personal-switchboard.ts`    | Verify the trusted destination, register the private drive, observe sync and disconnect safely                |
| `hooks/useMyInvoices.ts`         | Merge private drafts with caller-authorized organization rows, including status and revision links            |
| `lib/publish-invoice.ts`         | Preview fields, copy selected files and retry one submission safely                                           |
| `subgraphs/contributor-billing/` | Check callers, roles and ownership. Serve the contributor and finance inboxes and authorize payment commands. |
| `processors/billing-index/`      | Provide candidate rows for reporting. Recheck access and current state before serving.                        |

Reuse the existing [invoice editor](https://github.com/powerhouse-inc/invoice/tree/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/editors/invoice-editor), [invoice model](https://github.com/powerhouse-inc/invoice/tree/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/document-models/invoice/v2) and the [invoice add-on](https://github.com/powerhouse-inc/invoice/blob/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/subgraphs/invoice-addon/index.ts). New modules above are relative to the billing editor or package root as appropriate. A new submission model is optional. A separate invoice document with a protected submission record can carry the initial workflow.

### Connect wiring

Use a full local reactor with a sync manager, such as the invoice package’s [standalone Connect worker](https://github.com/powerhouse-inc/invoice/blob/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/hosts/connect/host.js). The [host topology guide](https://github.com/powerhouse-inc/invoice/blob/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/hosts/README.md) distinguishes a worker with synchronized drives from a remote-only client. Test in the former. Vetra’s remote-only configuration cannot demonstrate this local storage design.

For an already trusted Switchboard serving an existing drive, Connect provides the following registration call.

```ts
import { addRemoteDrive } from "@powerhousedao/reactor-browser";

const personalDriveId = await addRemoteDrive(
  "https://alice.example/d/private-billing",
  undefined,
  { awaitInitialSync: true },
);
```

- **Destination trust.** [Drive discovery](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-browser/src/actions/drive-info.ts) can send the active Renown bearer to the supplied URL. The [default token provider](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-browser/src/graphql-client/auth.ts) requests a token without an audience. Never wire free-form input directly to this call. Restrict credentialed discovery and sync to verified, explicitly trusted origins. Require a trusted advertised GraphQL endpoint and check redirects. If the stock helper cannot enforce these constraints, enforce them in the transport or restrict the supported hosts. Treat a connected server as a trusted credential recipient. Verify HTTPS, browser origin permissions and cross-origin behavior on each supported deployment.
- **Registration.** [`addRemoteDrive`](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-browser/src/actions/drive.ts) registers an existing drive. Provisioning a server, creating its drive and transferring existing local drafts are separate steps. Check for an existing registration with the same drive ID and a different endpoint. Reject a mismatch. `awaitInitialSync` waits for local drive readability. Check individual document delivery, pending writes and attachments separately.
- **Routing.** Direct private writes to the selected personal or local drive ID. Use the independent organization billing API for submissions and finance queries. Display the correct document and dispatcher via [Connect editor providers](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/apps/academy/docs-next/08-connect/05-render-an-editor-in-a-route.md). The selected drive alone cannot describe where every row originated.
- **Identity.** The setting `connect.renown.switchboardUrl` concerns credential storage and sign-in. Keep it separate from personal drive settings. Check the [Renown and reactor settings](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/apps/academy/docs-next/08-connect/10-reactor-and-sign-in-settings.md) on participating peers, including model versions, trust policies and enforcement flags. Use [sync status](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/apps/academy/docs-next/03-documents-and-drives/07-sync-drives.md) to surface pending and failed changes. Verify [attachment delivery](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/apps/academy/docs-next/09-attachments/01-how-attachments-work.md) independently.

## 9. Acceptance tests

1. Create a device-only draft on Alice’s laptop. Confirm no request sends invoice fields or private files to either server. Sign in as Bob on that laptop and verify that the draft and cached bytes are inaccessible.
2. Connect Alice’s personal drive. Create another invoice there. Verify the signed write and attachment bytes on the personal host. Confirm that the first draft remains device-only.
3. On a clean second device sign in, reconnect the same drive and open only the synchronized draft and its attachments. Exercise a wrong wallet, untrusted URL, wrong drive ID, incompatible model and read-only access. Fail safely before sending sensitive data.
4. Edit offline, reconnect and verify the revision on the second device. Disconnect during a pending edit. Preserve the unsent change and never reroute it to finance.
5. Submit from both devices using the same intended revision. Expect one payable submission and only the selected evidence. Confirm that finance cannot query private history or retrieve an unselected receipt.
6. Return, correct, resubmit, accept, schedule and confirm with simulated payment providers. Check self-approval refusal, retries and revocation. Verify that Bob cannot retrieve Alice’s submission or infer its amount through totals.
7. Remove organization membership and confirm personal storage still works. Disconnect the personal server and confirm already published invoices still work for authorized organization users.

**Source versions**

Powerhouse `e61aebf`, Invoice `dc7c19f` and Knowledge Vault `2d27ccd`. The controls above describe the intended product. Verify real host trust, device isolation, sync and file handling before deployment.
