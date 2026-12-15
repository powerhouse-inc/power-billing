# Powerhouse authorization

## Getting started and deep dive

**Can Lea approve this expense?** Start with a particular report, operation and caller. A signed-in employee may be able to open the report and still be refused approval. Even an operator who administers the server may lack permission to change the report on another replica.

**Snapshot · 15 December 2026.** [Powerhouse `e61aebf`](https://github.com/powerhouse-inc/powerhouse/tree/e61aebf3ee3d436f08bb2bff1ad41fc8566247de) has reactor `6.3.0-dev.24`. The [recipes at `7616529`](https://github.com/powerhouse-inc/recipes/tree/7616529e8b70467b5de18a7ad4d82f2bfc02547d#authorization) use a `6.2.3-dev.79` catalog. Check the installed versions before copying APIs. The examples below use American spelling where it matches Powerhouse identifiers.

**Deployment status matters.** Switchboard still uses host permission tables. The [handoff](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/docs/HANDOFF.md) marks table migration and retirement as open stages 9 and 10 and warns against enabling enforcement before migration. The four reactor flags default off. Use the flags-on exercises in an isolated reactor. Keep existing production checks in place. A proposed migration or startup guard in the [specification](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/docs/specs/auth-scope.md) is not evidence that your release performs it.

[Contributor billing example](#contributor-billing-app) · [Choose the decision](#choose-the-decision) · [Get started](#get-started) · [Switchboard](#switchboard-and-the-caller) · [Signing](#who-signed-the-action) · [Policy](#reactor-policy) · [Outputs](#guard-every-output) · [Editors](#editor-preflight) · [Sync](#when-replicas-disagree) · [Checks](#verification-and-troubleshooting) · [Recipes](#recipe-map)

## Choose the decision

| Product question                             | Where to implement it                                                   | Evidence to inspect                                                  |
| -------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Who is calling this API?                     | Renown credential and Switchboard token verification                    | `request.user` with address, chain, network and app key              |
| May this caller use this server or document? | Host admission settings, host authorization service and subgraph checks | Effective policy, protection, parents, permission and operation rows |
| Which identity authored the stored change?   | Client signer, signature policy and host trust policy                   | Verified action context, target and signer binding                   |
| Which parts of this document may they see?   | Caller-scoped reactor client reads plus host checks                     | Actual scopes returned, including history, and any derived outputs   |
| May this action apply on each replica?       | Ordered grants in `state.auth` with reactor enforcement                 | Branch, scope, operation, input, policy, group history and flags     |
| Is the expense already approved?             | Model reducer                                                           | Deterministic state transition or named reducer error                |
| Should the screen offer this button?         | Editor prediction and error handling                                    | Current subject, candidates, status, result after submission         |

A **reactor** stores actions as operations and rebuilds documents by replaying them. A **scope** is a separately tracked part of a document. A **grant** is an ordered rule about a principal, capability and optional condition. A **principal** is the person or set of people the rule can match. A **subject** is the identity being evaluated now.

Think of a hosted write as a sequence of questions. Did the caller get in? Did the resolver authorize this target? Did a trusted key sign this specific action? Did the reactor admit it? Did the reducer apply it? A code path only benefits from checks it runs. A local replica does not call your GraphQL resolver during replay.

## Get started

### 1. Agree on an example

Use a protected expense report. All four reactor flags are on **in this exercise**. Everyone named below signs as themselves. Only Eva belongs to the reviewers roster. No host operation restrictions, inherited grants, listed operators or extra grants apply. The administrator has the host's document `ADMIN` permission and policy administration only. The report includes an outstanding expense.

| Actor                     | Switchboard row | Read report contents | Submit 49,999 cents | Submit 50,000 cents | Approve | Edit grants |
| ------------------------- | --------------- | -------------------- | ------------------- | ------------------- | ------- | ----------- |
| Lea, clerk                | WRITE           | Yes                  | Yes                 | No                  | No      | No          |
| Eva, reviewer             | WRITE           | Yes                  | No                  | No                  | Yes     | No          |
| Sam, auditor              | READ            | Yes                  | No                  | No                  | No      | No          |
| Ari, policy administrator | ADMIN           | No                   | No                  | No                  | No      | Yes         |
| Unlisted outsider         | None            | No                   | No                  | No                  | No      | No          |

These are **effective outcomes for the example**, assuming a caller-aware read and correctly signed action. Ari can change the policy and could grant wider access. Administration alone is therefore a sensitive power. In the example the clerk reads all expenses in `global`. If the requirement is “only their own expenses”, separate documents or a separately authorized projection may be needed. Filtering rows in the browser exposes the whole report to that browser.

### 2. Run the existing examples

From a clean checkout of [recipes](https://github.com/powerhouse-inc/recipes#authorization), use its supported Node and pnpm versions. Run from the workspace root. The demos create local example data.

```sh
pnpm install --frozen-lockfile
pnpm --filter @powerhousedao/example-document-acl start
pnpm --filter @powerhousedao/example-auth-preflight test
pnpm --filter @powerhousedao/example-auth-preflight start
pnpm --filter @powerhousedao/example-scoped-reads test
pnpm --filter @powerhousedao/example-revocation-race start
```

Watch Bob lose and regain access when a deny moves. In preflight, compare a small expense with a large one and then revoke a previously allowed action. In the race, compare `PENDING` with `APPROVED` after both replicas sync. The first demo uses a journal. The other recipes supply different pieces of the expense example. The combined policy below is a teaching example.

### 3. Start with a host that enforces the intended boundary

Here **isolated** means a separate test server with disposable data. These settings do not provision one personal workspace per user. A listed operator bypasses the host permission checks on this server. Signing an invoice does not encrypt it. For a private workspace, the following environment fragment selects document permissions, a protected fallback and mandatory sign-in. Replace the sample administrator with an address you control, verify the Renown connection and check the effective configuration before exposing the service. Start with a disposable report and a second non-admin account.

```dotenv
AUTH_ENABLED=true
ADMINS=0x1111111111111111111111111111111111111111
DOCUMENT_PERMISSIONS_ENABLED=true
DEFAULT_PROTECTION=true
REQUIRE_AUTHENTICATED_CALLER=true
```

As an authorized manager, use the auth subgraph in your host's GraphQL explorer. Supply the report's ID or slug and the auditor's verified address as variables. Execute these operations separately. The second runs as the person whose host access you want to check.

```graphql
mutation ShareReport($report: String!, $auditor: String!) {
  grantDocumentPermission(
    documentIdOrSlug: $report
    userAddress: $auditor
    permission: READ
  ) {
    documentId
    userAddress
    permission
  }
}

query MayApprove($report: String!) {
  canExecuteOperation(
    documentIdOrSlug: $report
    operationType: "APPROVE_EXPENSE"
  )
}
```

Expect `false` for the read-only auditor on this protected report. Check the actual read and a refused mutation too. `documentProtection`, `documentAccess` and `operationPermissions` inspect relevant host rows as a manager. `setDocumentProtection`, `revokeDocumentPermission` and `transferDocumentOwnership` alter host state. None initializes a replicated policy. See the [auth schema](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-api/src/graphql/auth/schema.graphql).

### 4. Build the equivalent product rules on an isolated reactor

Use the [signed test setup](https://github.com/powerhouse-inc/recipes/blob/7616529e8b70467b5de18a7ad4d82f2bfc02547d/auth-preflight/src/signers.ts) and [group example](https://github.com/powerhouse-inc/recipes/tree/7616529e8b70467b5de18a7ad4d82f2bfc02547d/group-principals). Register the expense model, the document model module and the reactor-group model. Configure the builder **before** building its signed clients.

```ts
// Fragment inside the fixture that constructs the ReactorBuilder.
builder.withExecutorConfig({
  featureFlags: {
    documentDecisions: true,
    authEnforcement: true,
    authGroups: true,
    authConditions: true,
  },
});
```

Create and protect the reviewers roster first. Allow only the roster owner to change membership. Add Eva and use the roster's document ID below. Build the following grant list from trusted configuration. The explicit read for Lea matters because reading has no expense input.

```ts
import {
  initializeAuth,
  type Grant,
} from "@powerhousedao/shared/document-model";

export function reportGrants(
  admin: string,
  clerk: string,
  auditor: string,
  rosterId: string,
): Grant[] {
  return [
    {
      id: "policy-admin",
      description: "Maintain this policy",
      effect: "allow",
      principal: { address: admin },
      capability: { can: "execute", scope: "auth" },
    },
    {
      id: "clerk-read",
      description: "Read the expense report",
      effect: "allow",
      principal: { address: clerk },
      capability: { can: "read", scope: "global" },
    },
    {
      id: "clerk-submit",
      description: "Submit below 500 dollars",
      effect: "allow",
      principal: { address: clerk },
      capability: {
        can: "execute",
        scope: "global",
        operation: ["SUBMIT_EXPENSE"],
      },
      where: { lt: [{ attr: "action.input.amountCents" }, { lit: 50_000 }] },
    },
    {
      id: "review",
      description: "Reviewers approve expenses",
      effect: "allow",
      principal: { group: rosterId },
      capability: {
        can: "execute",
        scope: "global",
        operation: ["APPROVE_EXPENSE"],
      },
    },
    {
      id: "audit",
      description: "Inspect expenses",
      effect: "allow",
      principal: { address: auditor },
      capability: { can: "read", scope: "global" },
    },
  ];
}
```

In the fixture, use a fresh, controlled report with a verified creator binding. The fragment uses a signed client's `write` half and the addresses in the table. Inspect the result before presenting the new document to anyone. Create the first domain action after initialization. Keep `auth` and `global` in separate executions.

```ts
const grants = reportGrants(ari, lea, sam, reviewersId);
const init = initializeAuth({ version: 1, grants });
const handle = await creatorClient.write.execute(reportId, "main", [init]);
const { job } = await handle.readable;
if (!job.result?.allApplied) throw new Error("Report policy was not installed");

const candidates = [49_999, 50_000].map((amountCents) => ({
  scope: "global",
  type: "SUBMIT_EXPENSE",
  input: { id: "expense-1", memo: "Travel", amountCents },
}));
// Local fixture only. Use the same clerk identity as the signed submission.
const prediction = await session.module.client.evaluateActions(
  reportId,
  "main",
  candidates,
  { address: lea, key: clerkSigner.app?.key },
);
// Expect allow, then deny. Each candidate is hypothetical.
```

Here `session` is the result of `buildSignedReactor`, `clerkSigner` is Lea’s signer and `creatorClient` is the creator’s entry in `session.clients`. The recipe’s additional signing clients built with `withReactor(...)` lack the full decision model. Use `session.module.client` for preflight and group-aware reads, supplying the verified subject. A missing model can raise `AuthEnforcementDisabledError` even when the underlying reactor enforces policy. Never expose an arbitrary subject parameter in the public API.

Now submit one valid action with the model's action creator from the same signed client. Fetch as each actor and check the matrix. Use distinct expense IDs for independent real submissions so duplicate-ID validation cannot mask an authorization result. The monetary rule assumes integer cents. Enforce input validity, currency, positive amounts and transition rules in the model as appropriate. If self-approval is forbidden, define it explicitly and test overlapping roles. The example alone does not impose that invariant.

## Contributor billing app

**Product promise.** Mina and Jon each create and track their own invoices. Priya works in finance. She reviews submissions from both people and pays accepted invoices. Mina cannot see Jon's entries, even if she knows an invoice number. Priya cannot read a private draft. This is a proposed application built around the [invoice package at `dc7c19f`](https://github.com/powerhouse-inc/invoice/tree/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac), version 2.0.0 on Powerhouse 6.3.0-dev.20. The repository supplies the model, editor and integrations. The inboxes, ownership binding and role checks below are additions.

### One app with a personal Switchboard

[Contributor Billing App architecture and interface sketches](../../contributor-billing-architecture.md) · [Try two devices in the offline walkthrough](../../index.html#billing)

One Connect Drive App combines the invoice editor and role-specific React views. A full local reactor holds the contributor’s work. **Settings → Personal Switchboard** optionally connects an existing private drive on a server the contributor administers. The organization’s billing API stays separate. Changing private storage does not change the finance or sign-in endpoints.

| Choice               | What happens when Mina saves                                                    | What another device can retrieve                                                          |
| -------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| This device only     | A private local draft                                                           | No draft unless Mina transfers it                                                         |
| Personal Switchboard | A local replica syncs the private drive to Mina’s trusted host                  | Synced records after the same Renown identity signs in and connects that drive            |
| Submit for payment   | The organization receives an independent invoice snapshot and selected evidence | The contributor’s published submission and current payment status through the billing API |

A new device may have another app key. Verify its credential on each host and recover the drive URL separately. A wallet login alone does not discover personal servers. Default new drafts to the selected destination, leave old local drafts in place and verify attachment bytes independently. Keep local stores and subscriptions separate by account. Do not send private PDFs for organization-side extraction before explicit publication.

The [Connect drive helper](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-browser/src/actions/drive.ts) registers an existing drive with the full client’s sync manager. [Discovery](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-browser/src/actions/drive-info.ts) can send the active bearer. Trust the destination before any authenticated request. Check the actual endpoint, drive ID, write access and independent read back. Connecting a personal drive never requires granting the organization access to it.

### Separate ownership, review and payment

Give each invoice its own private `powerhouse/invoice` document and each publication a separate protected organization copy. An array of every contributor's invoices in the same readable `global` scope would expose everyone's entries. Use a protected contributor workspace or a private server-managed parent. Never give contributors a common ancestor with inherited read or write access to one another's invoices. Check the drive tree for exposed filenames too.

At submission, use a server-controlled record keyed by canonical document ID to bind the published copy to the contributor’s verified identity and organization. Here “owner” means that contributor. Keep it separate from Switchboard's document owner, who can manage access. The billing service can hold administrative control. The invoice's editable issuer, payment wallet, invoice number and contact fields are **business data**. They cannot establish who owns access. The party authorized to receive money can differ from the user who created the invoice.

Priya is an **application finance administrator**, scoped to her organization. Do not put finance staff in Switchboard's global `ADMINS` list just to let them pay invoices. Keep control over access policy separate from payment approval. If finance users can also contribute, prevent them from approving or paying their own invoices and route those to another authorized person.

| Screen            | Authorized rows                                                                                    | Actions offered                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| My invoices       | Only my documents, including drafts, returned invoices and history                                 | Create, edit permitted content, submit, correct, confirm receipt     |
| Finance review    | All contributors in my organization, `ISSUED`                                                      | Accept with a pay-after date, or return with a reason                |
| Payment queue     | All contributors in my organization, `ACCEPTED`, `PAYMENTSCHEDULED`, `PAYMENTSENT`, `PAYMENTISSUE` | Start eligible payments, track pending transfers, investigate issues |
| Completed history | Contributor sees their own. Finance history is a separate permission if required.                  | No new payout from a completed entry                                 |

This design interprets “in payment” as active work. `ISSUED` is the handoff to finance. `PAYMENTSENT` means sent and awaiting confirmation. `PAYMENTRECEIVED` and `PAYMENTCLOSED` leave the active queue. A closed invoice is not proof of receipt. `REJECTED` returns to the contributor. The finance view loses access to the working copy until it is resubmitted. Decide separately whether finance needs a retained audit snapshot of an earlier submission.

### Walk one invoice through the model

Mina creates **INV-104 · $1,200**. Jon already has **INV-205 · $850** accepted. Priya sees Jon's invoice in the payment queue. When Mina submits, Priya sees INV-104 in review. After acceptance the payment queue contains both, totaling $2,050 for this single-currency example. Jon's list never contains INV-104. After transfer and confirmation, INV-104 remains in Mina's history.

| Step            | Actor and operation                                                                                               | State effect and evidence                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Draft           | Mina uses `EDIT_INVOICE`, `ADD_LINE_ITEM` and allowed issuer or attachment operations                             | `DRAFT`. v2 derives prices and totals. Validate beneficiary details independently.                              |
| Submit          | Mina uses `ISSUE` with `invoiceNo` and `dateIssued`                                                               | `DRAFT` or `REJECTED` → `ISSUED`. For USDS, DAI or USDC the model checks issuer wallet and chain.               |
| Return          | Priya uses `REJECT` with ID, reason and final flag                                                                | `ISSUED` → `REJECTED`. For a final rejection, explicitly enforce the product's resubmission rule on every path. |
| Approve         | Priya uses `ACCEPT` with `payAfter`                                                                               | `ISSUED` → `ACCEPTED`. A payment must also satisfy the agreed date and current authorization.                   |
| Initiate        | Priya authorizes the payment service. It records `SCHEDULE_PAYMENT` with a stable payment ID and `processorRef`.  | `ACCEPTED` → `PAYMENTSCHEDULED`. A provider request or Safe proposal alone does not prove a transfer.           |
| Record transfer | A trusted reconciliation service uses `REGISTER_PAYMENT_TX` with the existing payment ID, `timestamp` and `txRef` | `PAYMENTSCHEDULED` → `PAYMENTSENT` after verified transfer evidence                                             |
| Confirm receipt | Mina confirms her received amount with `CONFIRM_PAYMENT` and the matching ID                                      | `PAYMENTSENT` → `PAYMENTRECEIVED`. Reconcile amount and currency against the verified payment.                  |
| Investigate     | Authorized staff use `REPORT_PAYMENT_ISSUE`, `REAPPROVE_PAYMENT` or `CLOSE_PAYMENT` as allowed by the model       | An issue can lead back to `ACCEPTED` or to `PAYMENTCLOSED`. Check prior transfers before any retry.             |

**State rules and identity rules are separate.** In [v2 transitions](https://github.com/powerhouse-inc/invoice/blob/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/document-models/invoice/v2/modules/transitions.ts), more than one operation can reach some statuses. For example, `REINSTATE` checks final rejection while `ISSUE` has its own checks. [General operations](https://github.com/powerhouse-inc/invoice/blob/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/document-models/invoice/v2/modules/general.ts) include `EDIT_STATUS`, `ADD_PAYMENT` and `EDIT_PAYMENT_DATA`. Exclude these from everyday contributor and finance permissions. Grant only the named transitions needed for each job. Content being locked after issue does not restrict every payment or status operation.

### Implement the two inboxes

For a table-backed host, a concrete approach is a **curated billing API** over a private store. Require signed-in users and trusted organization membership. Keep raw document administration with the service. Only expose routes that enforce the business rules. If ordinary clients can reach generic mutations, sync, MCP or other hosts, enforce equivalent rules there or keep those interfaces private. A custom resolver cannot constrain a different path by itself.

1. Create drafts in the selected private drive. For the proposed `submitInvoice` mutation, verify the caller’s contributor role and permitted organization parent. Create a protected organization copy from reviewed fields and files. Persist its owner binding before making the document visible. Missing or inconsistent ownership must withhold it. Grant only the required host access and verify the resulting owner and parent rows.
2. For `myInvoices` derive the contributor key from verified context. Merge these authorized submissions with private drafts inside Connect. The organization index contains no private drafts. For `financeInbox` derive the organization and finance role from trusted membership. Filter **before** computing totals, cursors, counts and exports. The following is proposed query logic over an app-owned index. These are illustrative columns, not existing Powerhouse tables.

```sql
-- My invoices. Parameters come from the server's verified context.
SELECT document_id, invoice_no, status, currency, total
FROM billing_index
WHERE organization_id = :organization AND contributor_id = :caller
ORDER BY document_id;

-- Finance only, after verifying the role in the same organization.
SELECT document_id, invoice_no, status, currency, total
FROM billing_index
WHERE organization_id = :organization
  AND status IN ('ACCEPTED','PAYMENTSCHEDULED','PAYMENTSENT','PAYMENTISSUE')
ORDER BY document_id;
```

3. Treat index rows as candidates. Apply effective host access and the business predicate on current documents, plus caller-scope visibility where enabled. Withhold stale hits before producing any response or aggregate. Use `status = 'ISSUED'` for the separate review tab. If finance reads through direct host grants, add and withdraw those as visibility changes and check current status on every route during any delay. Never leave a permanent broad finance grant that exposes drafts through another API.
4. For a single ID or slug, resolve the canonical ID, apply the same ownership or finance-and-status check to current state, and check the exact requested operation and read scope. For service-mediated writes authenticate the requesting human separately and preserve an audit trail. On a private service path, the caller cannot have unrestricted generic write access under the service identity.
5. Apply the same rules to invoice PDFs, timesheets, receipts, download links, generated reports, notifications and processor queries. Use `ph.AttachmentRef()` fields and the authorized service. A private draft can still leak if filenames, cached results or payment notifications are shared. Never replicate other contributors' invoices into a browser and filter locally.

### A replicated policy example

This **flags-on isolated fixture** explores status rules on one document. Keep separate private and published documents in the billing architecture. Install the finance rules on the organization copy only. Put a direct contributor grant on each invoice. Use the same verified address for its read and contributor actions. Limit finance to the relevant statuses. A broad finance execute allow would also confer read during drafts. This fragment covers review and scheduling only. Add a reachable policy administrator and the remaining operation-specific rules before initialization.

```ts
import type { Grant } from "@powerhousedao/shared/document-model";

export function invoiceReviewRules(
  owner: string,
  financeGroupId: string,
): Grant[] {
  return [
    {
      id: "my-invoice",
      description: "Read this invoice through its lifecycle",
      effect: "allow",
      principal: { address: owner },
      capability: { can: "read", scope: "global" },
    },
    {
      id: "submit",
      description: "Issue a draft or correction",
      effect: "allow",
      principal: { address: owner },
      capability: { can: "execute", scope: "global", operation: ["ISSUE"] },
      where: {
        in: [
          { attr: "doc.global.status" },
          [{ lit: "DRAFT" }, { lit: "REJECTED" }],
        ],
      },
    },
    {
      id: "finance-read",
      description: "Read submitted and active invoices",
      effect: "allow",
      principal: { group: financeGroupId },
      capability: { can: "read", scope: "global" },
      where: {
        in: [
          { attr: "doc.global.status" },
          [
            { lit: "ISSUED" },
            { lit: "ACCEPTED" },
            { lit: "PAYMENTSCHEDULED" },
            { lit: "PAYMENTSENT" },
            { lit: "PAYMENTISSUE" },
          ],
        ],
      },
    },
    {
      id: "review",
      description: "Decide submitted invoices",
      effect: "allow",
      principal: { group: financeGroupId },
      capability: {
        can: "execute",
        scope: "global",
        operation: ["ACCEPT", "REJECT"],
      },
      where: { eq: [{ attr: "doc.global.status" }, { lit: "ISSUED" }] },
    },
    {
      id: "schedule",
      description: "Record an authorized payment request",
      effect: "allow",
      principal: { group: financeGroupId },
      capability: {
        can: "execute",
        scope: "global",
        operation: ["SCHEDULE_PAYMENT"],
      },
      where: { eq: [{ attr: "doc.global.status" }, { lit: "ACCEPTED" }] },
    },
  ];
}
```

The schedule grant assumes finance signs that operation. If only a service can attest to the provider result, bind the grant to the service signer instead and require a verified finance instruction at its API. Separate contributor editing, confirmation, reconciliation and recovery grants need their own operation lists and conditions. Protect finance membership. A group or grant list can reveal staff identities. The sample assumes disjoint roles. Enforce self-payment and final-rejection rules separately.

**History privacy.** A current-scope read rule cannot erase copies, redact earlier revisions within a served stream or promise a private draft history once the same invoice is shared. If earlier drafts, internal notes or bank changes must remain private, keep the draft in a separate private document and publish only a validated submission snapshot into the finance workspace. Bind each revision and payout to that submission.

### Payment boundary and package map

The [invoice add-on](https://github.com/powerhouse-inc/invoice/blob/dc7c19fe5cf05ce306182e80b323a41e6dbd3fac/subgraphs/invoice-addon/index.ts) declares `Invoice_processGnosisPayment` and `Invoice_createRequestFinancePayment`. The shown resolvers pass payment arguments to helpers. An invoice number or a payment JSON object alone cannot establish entitlement to pay a canonical invoice. The proposed billing API should accept the canonical invoice reference and expected revision, re-check organization, current finance membership, separation of duties and payable state, and derive the amount, currency and verified destination server-side.

Before contacting a provider, reserve a unique payment attempt durably against the approved invoice revision. Reuse its idempotency key on retry where supported. On a timeout reconcile against the provider reference before considering another transfer. Record actor, invoice, approved revision, provider reference and result. Keep credentials and full bank data out of logs. External calls stay outside reducers and replay. Use a fake provider for tests.

| In the invoice checkout                                                                                | What to use or extend                                                                                                                                |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `document-models/invoice/v2/definition.ts`, `v2/modules/` and `v2/pricing.ts`                          | Code-first state, permitted transitions, input checks and totals. Existing v1 documents keep their own reducers until upgrade.                       |
| `editors/invoice-editor/utils/invoicePermissions.ts` and `hooks/useStatusWorkflow.ts` under the editor | Combine status-based editing with caller permissions and a fresh submit result. Show separate My invoices, Review and Payments views.                |
| `subgraphs/invoice-addon/index.ts` and `customResolvers.ts`                                            | Bind the payment and PDF-processing requests to a verified caller and document. Check before any external call.                                      |
| `processors/switchboard.ts` and `hosts/switchboard/host.js`                                            | The processor list is empty in this snapshot. Add a protected index if needed. Review mounted APIs, drive exposure, credentials and effective flags. |

**Acceptance tests.** Fixtures should cover two contributors, finance in two organizations, an unlisted wallet and an anonymous caller. Verify Mina cannot read Jon by slug, ID, receipt, search, feed or count. Priya sees both submitted invoices and zero drafts. A returned invoice disappears from review. Contributor attempts to accept, schedule or edit status make no change. A finance user removed after preflight cannot pay. A repeated click or provider timeout results in one reconciled attempt. Assert provider call count **zero** for every refusal. Also test reconnecting a personal drive from a second device, separate account caches, pending uploads during disconnect and two-device submit retries. The existing `bun run test document-models/invoice/v2/tests/reducers` suite verifies model behavior. Add API, isolation and payment-service tests for these product promises.

## Switchboard and the caller

Renown links a user's wallet to an app instance identified by a `did:key`. Connect can use the credential to supply a bearer. With identity resolution on, Switchboard verifies the token, extracts the user and normally checks the credential binding. A resolved caller exposes `address`, `chainId`, `networkId` and `appKey`. Derive these from verified context. An address argument can name a grantee, never establish the caller.

| Host settings                            | Authorization policy   | Result of host document checks                                                      |
| ---------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| Defaults                                 | `OPEN`                 | Everyone passes, including anonymous callers who reach the resolver                 |
| `AUTH_ENABLED=true`                      | `ADMIN_ONLY`           | Only addresses listed in `ADMINS` pass                                              |
| Also `DOCUMENT_PERMISSIONS_ENABLED=true` | `DOCUMENT_PERMISSIONS` | Listed admins pass. Others follow protection, ownership, grants and operation rules |

Document permissions require authentication enabled. `RESOLVE_CALLER_IDENTITY` defaults to `AUTH_ENABLED` and can resolve users on an otherwise open host. `REQUIRE_AUTHENTICATED_CALLER=true` requires identity resolution and rejects anonymous requests on covered routes. Exact exempt paths and CORS preflight are exceptions. Inspect separately mounted endpoints too. `ACCESS=licensed`, where configured with Vetra, adds a host admission check. It does not assign document rights.

A missing bearer can result in an anonymous context. With verification active an unusable token normally gives HTTP 401. A valid user can still receive a GraphQL `FORBIDDEN`. Resolve identity before checking a listed admin. `isSupremeAdmin` means policy-wide bypass and returns true for everyone under `OPEN`. Use `subgraph.isListedAdmin(request)` to require actual membership in `ADMINS`.

### How the host tables decide

1. **Ordinary read or write.** Under document permissions, a protected document or any protected ancestor activates the restriction. `DEFAULT_PROTECTION` fills missing protection rows and defaults to false. An explicit false on the child cannot cancel a protected ancestor. Without protection anywhere, ordinary host reads **and writes** pass even for anonymous callers admitted to the resolver.
2. **Protected content.** The document's own owner passes. Otherwise find a sufficient grant on the document or any ancestor along incoming `child` edges. `ADMIN` satisfies `WRITE` and `READ`, and `WRITE` satisfies `READ`. A weaker child row does not cancel a stronger ancestor grant. Holding a parent ownership field alone is different from having a grant there.
3. **Management.** The current owner, a direct document `ADMIN` or a listed operator can manage the document. An inherited `ADMIN` can satisfy ordinary reads and writes but does not confer child administration.
4. **Specific operations.** `canMutate` checks whether the document has rows for that type. If it does, only a document administrator or a named operation grantee passes. A host operation row can authorize that operation even without ordinary `WRITE`. With no rows the check falls back to ordinary write. Removing the final row can **expand access**. `PURGE_DOCUMENT` requires administration regardless of those rows.
5. **Creation.** Under document permissions an authenticated user can pass the root creation check. A new child must also respect parent access. Linking an existing child can extend permissions to it. Check the target as well as the source.

Example — a drive grants Lea `WRITE` and a report beneath it grants Lea `READ`. Lea still passes ordinary write. Restrict `APPROVE_EXPENSE` to Eva with `grantOperationPermission` and Lea fails that host operation check. Revoke Eva's last operation row and Lea passes again. A replicated approval grant, if enforced, still decides separately. Use `canExecuteOperation` to inspect the host rule and submit through the actual mutation to verify the whole path.

### A resolver pattern

Inside a code-first resolver, keep the host check and caller-scoped fetch together. This example returns a count only if the caller may see `global`. Import `ForbiddenError` from `@powerhousedao/reactor-api`. Use the actual model's type guard before reading its fields.

```ts
const checked = await subgraph.assertCanRead(args.report, request);
const subject = request.user
  ? { address: request.user.address, key: request.user.appKey }
  : {};
const report = await request.clients.read.get(checked.fetchIdentifier, {
  branch: "main",
  subject,
});
if (!report.state?.global || !ExpenseReport.utils.isDocumentOfType(report)) {
  throw new ForbiddenError("to read expenses");
}
return report.state.global.expenses.length;
```

**Aggregate-only auditors.** This resolver counts rows for someone who may already read the underlying expenses. If the requirement is a total without individual expenses, expose a separately authorized summary with a defined audience and permitted dimensions. Do not grant the auditor raw report access. Test drill-down, small groups, exports and caches for unintended disclosure.

An authorization handle pins the checked document when a slug is resolved. Use `fetchIdentifier` even for a write. For a policy-wide caller the check can skip resolution and `canonicalId()` throws. If a separate table needs a canonical ID in all cases, use `subgraph.resolveCanonicalDocumentId(identifier, request)`. Never re-resolve the original slug for a second, unchecked target.

For an approval mutation, check `await subgraph.assertCanExecuteOperation(args.report, "APPROVE_EXPENSE", request)`. Validate that the action actually dispatched matches that target and type. For ordinary writes use `assertCanWrite`. For creation without a parent use `assertCanCreate(request)`. For mixed batches check **every** operation and affected document, including targets in action inputs. Use `request.clients.write` in a mutation. A query normally has only the read client. Before writing on someone's behalf, establish whose signature will be stored.

[Resolver guide](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/apps/academy/docs-next/06-subgraphs/04-authorization.md) · [Host decisions](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-api/src/services/authorization.service.ts) · [Bearer verification](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-api/src/services/auth.service.ts)

## Who signed the action

The bearer authenticates the request. The stored action carries its own signature. A resolver that constructs a new action on a server client may sign as the server. Passing a read `subject` does not switch the signer. Check `action.context.signer.user.address` and `action.context.signer.app.key` on an actual committed operation. A UI preflight for Lea cannot prove that a later server-signed write is judged as Lea.

- **Integrity.** The v2 signature binds the document, branch, scope, operation type, action ID, timestamp, input and signer identity. A copied signature for another target is invalid. The default signature policy for new documents here is `v2-required`. Check existing documents' `protocolVersions.signature`. Legacy signatures bind less. A document's action signature requirement and a populated creator public key in its header are separate facts.
- **Trust.** A valid key signature by itself does not establish the wallet claim. With enforcement on, the reactor accepts its own key for its own matching user. Other signers need an accepting `SignatureTrustPolicy`. Use the host's Renown-backed verification. The recipes' in-memory key map is a test fixture. Avoid disabling credential verification in a deployed app. Verify worker and sync-receiver settings too.
- **Authority.** Only after establishing the signer should an address-based role or grant confer power. A deliberate service action needs its own narrow authority and a separate caller check. Never fill in signer context from a user-controlled request body.
- **Revocation.** Revoking a Renown credential, removing a host row, removing a reactor grant and removing a roster member change different things. If a subgraph records a revoked credential, call `subgraph.credentials.invalidateCredential(address, chainId, appDid)` after persistence. This clears matching local cache entries and prompts connection checks on that process. Account for other hosts' caches.

[Signature policy](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/shared/document-model/signature-policy.ts) · [Signer trust](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor/src/signer/trust-policy.ts) · [Switchboard wiring](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/apps/switchboard/src/renown.ts)

## Reactor policy

### What is active

| Builder or Connect flag | Switchboard environment      | Adds                                                                   |
| ----------------------- | ---------------------------- | ---------------------------------------------------------------------- |
| `documentDecisions`     | `REACTOR_DOCUMENT_DECISIONS` | Decision model over the document stream, including positional deletion |
| `authEnforcement`       | `REACTOR_AUTH_ENFORCEMENT`   | Auth projection for admission, replay, re-evaluation and preflight     |
| `authGroups`            | `REACTOR_AUTH_GROUPS`        | Referenced group membership in decisions                               |
| `authConditions`        | `REACTOR_AUTH_CONDITIONS`    | Condition context for `where` and `match`                              |

Each requires every earlier row. Use boolean values in `connect.reactor.featureFlags` or builder configuration and literal `true` in Switchboard's environment. Invalid combinations fail startup. The four flags default off. They are separate from `AUTH_ENABLED`. Match peers, workers, browser reactors, trust sources and model versions. Under enforcement Connect needs reachable Renown settings. Switchboard's pooled workers require remote Renown verification when enforcement is on.

Policy actions and storage exist even below full enforcement. The executor retains an interim check against the loaded auth state on fresh writes, and the client still filters reads through a basic gate. The full cross-stream decision, preflight and replay guarantees are unavailable. A missing group map or condition context makes the dependent rule inapplicable. **A skipped deny can leave a broader allow in force.** Do not depend on partial enforcement to protect a fleet.

### Bootstrap and change control

The policy is `state.auth = { version, grants, creator? }`. The auth stream belongs to a document and branch. No grant inheritance from a drive is implied. An absent policy, legacy empty object or version 0 is open at this layer. Protect initialization before allowing other writers. On an unsigned header the first initializer can establish policy. On a header with creator key material, the initializer must match the header key. Check the header, control initial access and verify the resulting `state.auth.creator` when using that binding.

| Action creator                           | Change                                          | Review before applying                                             |
| ---------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------ |
| `initializeAuth({ version: 1, grants })` | Initialize an uninitialized policy              | Verify creator and administrator recovery                          |
| `setGrant({ grant })`                    | Replace the same ID in place or append a new ID | Replacing keeps precedence, appending may override earlier matches |
| `moveGrant({ id, index })`               | Reorder at a zero-based index, clamped to range | Recalculate all overlapping decisions                              |
| `removeGrant({ id })`                    | Delete an existing grant                        | Check the newly exposed earlier match                              |

Unknown move/remove IDs fail. Auth changes use the platform reducer. Undo and redo are disallowed on `auth`. Use an explicit compensating edit. A bound creator key always passes the policy's `execute` check on `auth`, even when the policy language version is unsupported. It has no automatic domain access. A different app key for the same wallet is a different creator key.

With no creator the reducer requires reachable `SET_GRANT` authority on `auth`. Use an unconditional named address. The v1 retention check considers direct address or anyone grants without conditions and their precedence. Never rely solely on a group, condition or shadowed grant. The structural check cannot tell whether the last administrator still controls the key. Test a real recovery action.

### How v1 evaluates a request

An execute request names the scope and operation. A read asks for a scope. The decision model first accounts for deletion on writes. The policy evaluator handles uninitialized state and creator administration, then denies unsupported future versions. For an initialized v1 policy, start at deny and visit grants in order. **The last applicable grant wins.** A non-match leaves the answer unchanged. No match means deny. Specificity has no special weight.

- **Who** — `{ anyone: true }` includes anonymous subjects at the policy layer. `{ address }` matches case-insensitively. `{ group: rosterId }` matches member addresses. `{ match: condition }` evaluates a relationship.
- **What** — `can` is `read` or `execute`. Omitting `scope` or using `"*"` covers every scope, including `auth`. Omitting `operation` from execute covers every operation there. An operation list contains exact type strings. Always include a stable unique `id`, a string `description`, `effect`, `principal` and `capability`.
- **When** — `where` adds another required test. An example relationship is `{ match: { eq: [{ attr: "subject.address" }, { attr: "doc.global.owner" }] } }`. Normalize stored addresses for plain string equality. The evaluator exposes subject fields, the current scope's state and action input. Reads have no action input. Cross-scope state paths cannot provide a related document lookup.
- **Expressions** — v1 supports `eq ne in notIn lt lte gt gte exists and or not` with `attr` paths and primitive `lit` values. Ordered comparisons require compatible numbers or strings. A missing path is unresolved, as is a non-scalar result. Test missing values explicitly, especially under `not`. Avoid current time, network calls and external databases in replayable decisions.
- **Bounds** — v1 caps grants at 100, operations per capability at 100, and condition trees at 100 nodes including operands with maximum depth 10. Validate against the installed schemas before submission.

Example — append a deny to suspend Eva's approvals while keeping her report access.

```ts
const hold: Grant = {
  id: "hold-eva",
  description: "Suspend approval pending review",
  effect: "deny",
  principal: { address: eva },
  capability: {
    can: "execute",
    scope: "global",
    operation: ["APPROVE_EXPENSE"],
  },
};
// Import the three action creators from @powerhousedao/shared/document-model.
setGrant({ grant: hold }); // new ID after review → deny
moveGrant({ id: hold.id, index: 0 }); // roster allow now wins
removeGrant({ id: hold.id }); // roster allow remains
```

These calls build actions. Submit each separately as the authorized administrator and inspect its outcome. An execute deny affects the operation only. To offboard Eva fully, remove roster membership and review direct grants, host permissions and credentials too.

### Who can change the roster

The `powerhouse/reactor-group` document keeps member addresses in `global` on `main`. Its own policy must guard `ADD_MEMBER` and `REMOVE_MEMBER`. A group's policy cannot itself name a group principal. Register the model on every evaluating peer and replicate its history. A missing roster cannot match a member. An earlier removal can change a decision on another document without changing that report's auth revision.

Treat the roster as visible to the audience that needs to evaluate it. A reader of the report can receive the referenced roster even without belonging to it. Avoid putting confidential memberships in referenced groups. Policy descriptions and address lists are also visible to document holders.

[Flags](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor/src/core/feature-flags.ts) · [Connect settings](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/apps/academy/docs-next/08-connect/10-reactor-and-sign-in-settings.md) · [Auth reducer](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/shared/document-model/auth.ts) · [v1 evaluator](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/shared/document-model/auth-v1.ts)

## Guard every output

A trusted `IReactor`, processor or event stream may see material a human may never receive. Use the caller-scoped reactor client for exposed reads. A client defaults to its own signer. On the server, supply the caller explicitly where the API accepts a subject. Read a scope only after checking that it exists. An omitted scope is different from an empty collection.

| Surface                         | Required design review                                                                                                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Document and history            | `auth` and `document` remain visible to a holder. Gate `global`, `local` and any other domain scopes. Inspect `state`, `initialState` and operations. A caller could receive metadata even with no domain content.                                                       |
| Lists and navigation            | Apply host filtering with `filterReadableDocumentIds` or `readableByHost` as appropriate. Check reactor visibility for the caller too. Avoid disclosing withheld IDs, names, child entries, page counts or existence via search.                                         |
| Processor reports and analytics | Use `indexAccess` for a drive or `readableFilter(request)` across drives with `applyReadableFilter`. These project host visibility. Where replicated policy applies, verify the specific source scope for the caller before including rows in totals, exports or caches. |
| Write responses                 | `write.document()` reads under its client identity. If the server wrote as itself, re-read for the caller after `readable` with the appropriate consistency token. Return only permitted fields.                                                                         |
| Attachments                     | Use the authorized attachment service. It checks document access using the configured host or scope decision, plus the reference and a readable referencing scope. Verify route sign-in policy too. Knowing a hash conveys no authority.                                 |
| Subscriptions                   | Connection admission and event visibility are separate. A connected user may receive no event for a protected document and still receive the next permitted event. Check WS and SSE, including credential changes.                                                       |
| Replication                     | A serving gate withholds unreadable operations. Where configured, the host default can also withhold uninitialized scopes. A gated channel can bind to an address. Check each poll and receiver independently. Incoming history follows write verification and replay.   |

**The read side of execute.** An applicable execute **allow** can also match a read of that entire scope, even with one operation in its list. An execute **deny** does not carry over. A later matching read deny can override the read. A read grant never permits execution. A condition on `action.input.amountCents` has no amount on a read, so Lea uses `clerk-read`. Eva reads via `review`. Avoid granting `execute` on `*` just to let someone edit grants.

**Connection outcomes.** With identity resolution on and no mandatory sign-in, a tokenless WebSocket may be acknowledged. Required sign-in can close it with `4403 authentication-required`. A rejected bearer can produce `4403 bearer-rejected`. The reason distinguishes them. The platform browser client waits for changed credentials following an auth refusal. A silent subscription is inconclusive. Test a known readable event too.

[Read gate](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor/src/decision/read-gate.ts) · [Host SQL visibility](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-api/src/services/readable-documents.ts) · [Attachment access](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-api/src/services/attachment-access.service.ts) · [Sync serving](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor-api/src/services/sync-serving-gate.ts)

## Editor preflight

```tsx
import { useCanExecute } from "@powerhousedao/reactor-browser";

// Inside the editor, after parsing the form's integer-cent value.
const check = useCanExecute(
  reportId,
  [
    {
      scope: "global",
      type: "SUBMIT_EXPENSE",
      input: { id, memo, amountCents },
    },
  ],
  "main",
);
const denied = check.status === "ready" && check.anyDenied;
const pending = check.status === "loading";
```

Use stable plain candidates. A generated action carries a new ID and timestamp. Distinguish `idle`, `loading`, `ready`, `unsupported` and `error`. On `unsupported` preserve normal behavior without a prediction. Never treat a missing prediction as approval. Handle submission errors even on `ready`. The hook refreshes for changed candidates, identity and document revision. Call `refetch()` after an external roster update. `useUserPermissions` reads Connect's app allow list and answers a different question.

Outside React, a supported client or write half exposes `evaluateActions`. The GraphQL query takes the authenticated subject from context. Each candidate gets a verdict at current heads. It does not simulate a sequence of state transitions. `allAllowed`, `anyAllowed`, `allDenied` and `anyDenied` are all false on an empty list. A disabled model yields `AuthEnforcementDisabledError` or GraphQL `AUTH_EVALUATION_UNSUPPORTED`. A prediction does not validate the signature, host permission tables or reducer business rules. For creation check the host and parent explicitly.

[Editor guide](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/apps/academy/docs-next/04-editors/08-check-permissions.md) · [Preflight implementation](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor/src/client/write-client.ts)

## When replicas disagree

A stream is identified by document ID, branch and scope. On a head write, the reactor assembles current state from the streams the decision needs. This is the **dynamic consistency boundary**. For Eva's approval the decision can depend on the report's deletion state, policy, reviewers roster and current expense state. The append condition records the positions read. Storage checks them along with the target revision. If another transaction has moved a relevant head, the stale decision cannot authorize that append. The write must be decided again. A preflight holds no such reservation.

Now disconnect two replicas. Eva approves a pending expense on one while Ari removes `review` on the other. Each succeeds locally. Once both hold the same history, each independently judges the approval **where it sorts**.

| Merged time                         | Effective outcome                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| Approval 10:00:01, removal 10:00:02 | Approved. The grant still applied at approval time. Future approvals lose it.  |
| Removal 10:00:01, approval 10:00:02 | Pending. Replay can retract the local approval and record a denied operation.  |
| Same millisecond, different streams | An auth operation sorts ahead of a domain operation, so the removal wins here. |

A roster edit is a domain operation on the group. It has no special auth tie priority. Within one stream a tie keeps index order. Remaining cross-stream ties use action ID then operation ID according to the document's ordering rules. Effective history accounts for superseded operations. Use the platform's history utilities and `isDenied` instead of taking the last database row as final.

The auth stream requires strictly increasing timestamps under enforcement. A tied or backdated policy arrival can fail with `AuthTimestampNotMonotonicError`. Serialize policy writers and use platform creators. Their clock is per process. A burst can stamp grants slightly ahead of wall-clock domain actions. Check recorded timestamps before resubmitting a dependent action. Do not repair conflicting histories by editing stored timestamps.

A read uses current state. Revocation can stop future delivery. It cannot retrieve a previous download. For payments or irreversible external actions, plan reconciliation and idempotency before reacting to a local approval.

[Decision model](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor/src/decision/registered-model.ts) · [Merged order](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/packages/reactor/src/decision/merged-order.ts) · [Auth clock ADR](https://github.com/powerhouse-inc/powerhouse/blob/e61aebf3ee3d436f08bb2bff1ad41fc8566247de/docs/adr/0007-action-ids-and-auth-clock.md)

## Verification and troubleshooting

| What you see                                      | Where to look                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401 or socket refusal                             | Identity resolution, token validity, credential status, sign-in requirement, app key and network                                                                                                                                                  |
| GraphQL `FORBIDDEN`                               | Effective policy, authenticated address, canonical target, protected ancestors, exact operation row and manager status                                                                                                                            |
| Signed write rejected before policy               | Document signature protocol, exact target and branch, trusted key binding on this process or receiving peer                                                                                                                                       |
| Fresh write fails with `AuthorizationDeniedError` | Admission failed before the reducer. In the normal local denial case no domain operation is appended. Inspect the signed subject, flags, grant order and input.                                                                                   |
| Successful job, unchanged state                   | Await `handle.readable`. Inspect `job.result?.allApplied` and `job.result?.actions`. A `reducer-error` can be recorded as `operation.error`, including an invalid administration change. A failed stage can instead reject with `JobFailedError`. |
| Previously applied approval disappears            | Look for a `denied` outcome or `deniedReason` on effective replay history. Compare timestamps, group history, trust and flags on both peers.                                                                                                      |
| Content missing or unexpectedly visible           | Check actual read subject, final matching read or execute allow, input-only conditions, host filters and unguarded derived data.                                                                                                                  |
| A throttle appears to work only sometimes         | The rate-limiter demo counts signer activity in memory. Restart clears counts. Unsigned activity is skipped. Apply the gate before forwarding writes. It cannot decide report permissions.                                                        |

### Before changing an existing app

1. Record effective permissions for named fixtures on ID and slug, root and child, direct and inherited rights, signed and anonymous callers. Include a direct API call that bypasses the UI.
2. Inventory existing owners, permission rows, operation restrictions, groups, initialized policies, signature requirements and operator exceptions. Compare before and after decisions including privacy of grant addresses and rosters. A host permission table cannot simply be copied into an ordered grant list.
3. For a live table-backed deployment, retain the host checks. Treat missing owners, inherited rights, grant limits, host-only operators, private lists and uninitialized documents as explicit migration decisions. Check the release's migration status. Do not assume a proposed migration tool or rollback exists.
4. On isolated fixtures test threshold equality, malformed input, read after execute, a reordered deny, last-admin protection, group removal, stale preflight, denied reads in exports and both sync orders. Verify the actual operation and returned data, including after reload. A safe rollback plan accounts for already-replicated policy and already-delivered data.

**Example automated checks** from a built Powerhouse checkout with dependencies installed for both packages. Use fixtures and local stores.

```sh
pnpm --dir packages/reactor exec vitest run test/decision/auth-projection.test.ts test/decision/reads.integration.test.ts test/client/evaluate-actions.integration.test.ts
pnpm --dir packages/reactor-api exec vitest run test/authorization.service.test.ts test/gateway/ws-auth-close-code.test.ts test/document-changes-read-gate.integration.test.ts
```

## Recipe map

| Start here                                                                                                   | Experiment                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [document-acl](https://github.com/powerhouse-inc/recipes/tree/main/document-acl)                             | Move the same deny before and after an allow. Inspect administrator retention.                                                                                                                                   |
| [auth-preflight](https://github.com/powerhouse-inc/recipes/tree/main/auth-preflight)                         | Change the amount and revoke a grant between prediction and submit.                                                                                                                                              |
| [group-principals](https://github.com/powerhouse-inc/recipes/tree/main/group-principals)                     | Remove a reviewer without editing every report. Sync the roster late.                                                                                                                                            |
| [scoped-reads](https://github.com/powerhouse-inc/recipes/tree/main/scoped-reads)                             | Compare a raw internal read with each signed client's returned keys.                                                                                                                                             |
| [revocation-race](https://github.com/powerhouse-inc/recipes/tree/main/revocation-race)                       | Reverse the two timestamps and compare final state on both replicas.                                                                                                                                             |
| [anonymous-subscriptions](https://github.com/powerhouse-inc/recipes/tree/main/anonymous-subscriptions)       | Compare socket admission, a withheld event and the next allowed event. This multi-server demo uses test-only credential settings.                                                                                |
| [role-based-auth](https://github.com/powerhouse-inc/recipes/tree/main/role-based-auth)                       | Inspect model-owned roles and named errors. Control who can run the one-time bootstrap. Missing signer, last-admin removal and creator demotion deserve separate tests. Reducer roles alone cannot filter reads. |
| [rate-limiter](https://github.com/powerhouse-inc/recipes/tree/main/rate-limiter)                             | Follow the processor's feedback into an application cooldown.                                                                                                                                                    |
| [signed-operations-verifier](https://github.com/powerhouse-inc/recipes/tree/main/signed-operations-verifier) | Compare v2 and legacy target binding. This companion example explains integrity.                                                                                                                                 |

For a code change, load [the agent skill](../SKILL.md) with its reference folder intact. A useful task is “Use $powerhouse-authorization to let reviewers approve a report, keep auditors read-only and show tests for direct API access, removal from the roster and a stale editor prediction.”
