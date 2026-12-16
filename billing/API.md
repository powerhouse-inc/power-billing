# Billing API: client and host integration

Status: **implemented and tested** (2026-12-15; updated by fix pass F1 the same day; typed GraphQL transport since ticket 13, 2026-12-16). Contract: `billing/protocol.ts`. It is stable, and any later change only adds to it.

## 1. Endpoint: how the client finds it (spec decision 2)

Call `billing-api` only on the Switchboard that serves the opened drive. Never accept a free-form URL.

1. Take the opened drive's **remote** URL from Connect, `https://<host>[/<base>]/d/<drive-id-or-slug>`. That is the drive's sync remote. A drive with only a local copy has no organization API, so show "Billing needs the organization drive".
2. **Discovery GET.** `GET` that URL with the bearer (below), with `redirect: "error"`. It returns `{ id, slug, name, meta, graphqlEndpoint }`, or HTTP `404 {"error":"Drive not found"}` when the caller can't read the drive. An anonymous caller on a protected host also gets `404`, not `401`, so the drive's existence is not revealed. A bad or expired bearer is refused with HTTP `401`. Check that `graphqlEndpoint` has the **same origin** as the drive URL, and refuse it if not.
3. **`graphqlEndpoint` is the reactor subgraph**, for example `https://host/graphql/r` (seen on a live boot). Strip the trailing `/r` to get the supergraph base `https://host/graphql`, then endpoint = `subgraphUrlFromGraphqlUrl(base, "billing-api")` = `https://host/graphql/billing-api`. Calling `subgraphUrlFromGraphqlUrl(graphqlEndpoint, …)` on the raw value gives `…/graphql/r/billing-api`, which is wrong. The supergraph base also serves the billing fields. Prefer the subgraph URL, because the supergraph leaves out a subgraph whose field or type names collide with another one (every billing type is named `BillingApi*` to avoid that).
4. `driveId` argument: the drive's id from step 2. A slug also works, because the server always resolves it to the canonical id and scopes everything by that id.
5. Local dev override: one explicit, trusted URL (for example the `switchboardUrl` in `.ph/vetra-runtime.json` + `/billing-api`), set in config and not taken from user input.

## 2. Auth header

    authorization: Bearer <Renown JWT>

- Get the token with `ambientRenownTokenProvider()` from `@powerhousedao/reactor-browser`, which calls `renown.getBearerToken({ expiresIn })`. You can also wrap the client with `makeAuthMiddleware(ambientRenownTokenProvider)`. The token must have **no `aud` claim**, because Switchboard rejects tokens that carry one.
- Fetch the token on every request and never cache it. Without a token the server answers `UNAUTHENTICATED`.
- Send the bearer only to the endpoint from step 1, never to another origin.
- The server ignores any address or role in the body. The caller is `request.user.address` from the verified token.

## 3. Calls and error mapping

Typed GraphQL (ticket 13). The types are declared with `ph` builders in `subgraphs/billing-api/schema.ts`, all named `BillingApi*`, and mirror `billing/protocol.ts` field for field (a compile-time test keeps them equal).

    query    billingWorkspace(driveId: String!): BillingApiWorkspace!
    mutation billing<Command>(driveId: String!, input: BillingApi<Command>Input!): BillingApiCommandOutput!

One mutation per command: `billingBootstrap`, `billingSaveDirectory`, `billingSubmit`, `billingGetSubmission`, `billingAccept`, `billingReject`, `billingSchedulePayment`, `billingRecordPayment`, `billingReportPaymentIssue`, `billingConfirmReceipt`, `billingPayAgain`, `billingClosePayment`, `billingSetPolicies`, `billingDirectoryHistory`. Its `input` is the protocol `Command` without `type`. `BillingApiDirectoryChange` (in `directoryHistory`) is a union with one member per `kind`; every member has `kind`.

Use the helpers in `billing/protocol.ts`: `billingWorkspaceRequest(driveId)` and `billingCommandRequest(driveId, command)` build the request body (documents that select every field; a command's input carries only the fields its input type declares, so GraphQL never refuses an extra key), and `readBillingResponse(body, field)` turns the response into a `BillingResult<T>`. It also leaves out fields the protocol declares optional but never null (`final?`, `kind?`, `former?`, …), which GraphQL sends as `null`.

Failures are GraphQL errors (`data` is `null`) with `extensions.code` set to a `BillingErrorCode`, and `extensions.field` on `INVALID_INPUT`:

| `extensions.code`                         | Thrown as                                                    | `message`                                                    |
| ----------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| `UNAUTHENTICATED`                         | `AuthenticationRequiredError` (`@powerhousedao/reactor-api`) | `Forbidden: authentication required ` + the billing message  |
| `FORBIDDEN`                               | `ForbiddenError` (`@powerhousedao/reactor-api`)              | `Forbidden: insufficient permissions ` + the billing message |
| `INVALID_INPUT`                           | `GraphQLError` with `extensions: { code, field }`            | the billing message                                          |
| every other code                          | `GraphQLError` with `extensions: { code }`                   | the billing message                                          |
| `UNAVAILABLE` (unexpected server failure) | `GraphQLError`; the cause is logged, never sent              | "The billing service could not complete the request."        |

`readBillingResponse` removes the two `Forbidden: …` prefixes, so `message` is the billing message and is safe to show. A value GraphQL itself refuses (variable coercion: a non-integer `revision`, an unknown enum value, a missing required field; Apollo sends `BAD_USER_INPUT` with HTTP 400, graphql-js no code) reads as `INVALID_INPUT` with a generic message ("This value is not valid.") and `field` taken from the path GraphQL names (`input.` removed, `[0]` read as `.0`); the refused value is never repeated. Any other error without a billing code (`GRAPHQL_VALIDATION_FAILED`, or a failure while GraphQL builds the output: non-null, serialization, union `resolveType`) reads as `UNAVAILABLE`.

Two limits of the host. The subgraph cannot set Apollo's `formatError`, so an error raised after a resolver returns (an output failure) reaches the client as graphql-js words it, with code `INTERNAL_SERVER_ERROR`, and it nulls the whole root field; the server builds every output value and tests send every enum value and number kind through the compiled schema, so this should not occur. Apollo also adds `extensions.stacktrace` to every error unless `NODE_ENV` is `production` or `test`; billing-api's own errors carry a stack of only their name and message, but an output failure does not, so run Switchboard with `NODE_ENV=production`.

Nothing a caller may not know exists leaks through the typed errors: a drive the caller cannot read and a drive id that does not exist give the same `FORBIDDEN`, and a submission the caller may not open and one that does not exist give the same `NOT_FOUND` (from `getSubmission` and from every decision). Correction links are filtered the same way: `replaces`/`previous` and `replacedBy` name the other version only when the caller may open it with `getSubmission` (07k review H1).

Transport results, before any GraphQL body is read:

| What came back                                      | Means                                                                                                  | UI                                                                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| HTTP `401` (`{"error":"Authentication required"}`)  | Switchboard refused the bearer: missing, expired or revoked. The host sends it before billing-api runs | Treat as `UNAUTHENTICATED`: prompt Renown sign-in, refetch after. Do **not** clear the cached workspace (it is keyed by drive and address) |
| HTTP `400` with a GraphQL body                      | The request did not validate against the schema (a client bug)                                         | `UNAVAILABLE` (from the body). Keep cached data                                                                                            |
| HTTP `403`                                          | Not sent by Switchboard on these paths; a proxy or WAF                                                 | `UNAVAILABLE`. Keep cached data                                                                                                            |
| Other HTTP status, network failure, unreadable JSON | Transport or host failure                                                                              | `UNAVAILABLE`. Keep cached data, labelled with the time of the client's last successful refresh                                            |

Then a GraphQL error: `field` is the path of the invalid input (for example `invoice.lineItems.0.quantity` or `amount`), relative to the command, so put the message next to that form field.

**FORBIDDEN depends on the call.** From `billingWorkspace` it means the caller can't read this drive: clear the workspace. From a command mutation it usually means "your role can't do this" (or a role changed meanwhile): keep the workspace, show the message, and refetch `billingWorkspace`, which decides whether access is really gone. A failed command never returns a workspace.

| code                           | UI                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UNAUTHENTICATED                | Prompt Renown sign-in                                                                                                                                                                                                                                                                                       |
| FORBIDDEN                      | "No access to this drive" or "your role can't do this". Don't retry. A **former member** (ADR 0008, `me.former`) may still run only `mine`, `getSubmission`, `confirmReceipt` and `reportPaymentIssue` on their own submissions, even without `READ` on the app drive; every other command gets `FORBIDDEN` |
| NOT_FOUND                      | The submission is gone or not visible to you. Reload                                                                                                                                                                                                                                                        |
| STALE_REVISION                 | The directory or the policies changed (they share `directory.revision`). Reload and re-apply                                                                                                                                                                                                                |
| LAST_ADMIN / SELF_ADMIN_CHANGE | Same rules as access.tsx: "Keep at least one administrator" or "Another administrator must change your administrator access". Since 07i also the ADR 0003 refusal; show `message`                                                                                                                           |
| SETUP_INCOMPLETE               | Activation refused. Show `message`, which matches access.tsx's amber callout                                                                                                                                                                                                                                |
| NOT_ACTIVE                     | Billing isn't active yet                                                                                                                                                                                                                                                                                    |
| ALREADY_CONFIGURED             | Reload. Someone finished setup first                                                                                                                                                                                                                                                                        |
| SELF_ACTION                    | "Nobody can approve or pay their own invoice", or since 07i the ADR 0002 refusal of the approver. Show `message`                                                                                                                                                                                            |
| IDEMPOTENCY_CONFLICT           | This draft revision was already submitted with other content. Bump the revision key                                                                                                                                                                                                                         |
| DUPLICATE_INVOICE              | This number is live, was finally rejected, or was returned (then resubmit it only as the replacement of the returned submission, with `replaces`)                                                                                                                                                           |
| PAY_AFTER_NOT_REACHED          | Show `payAfter`                                                                                                                                                                                                                                                                                             |
| LIMIT_REACHED                  | Added in F1. The contributor already has 50 submissions waiting for review. Show the message; no retry                                                                                                                                                                                                      |
| INVALID_STATE                  | The status changed or the invoice model refused the change. Reload                                                                                                                                                                                                                                          |
| INVALID_INPUT                  | Show the message at `field`                                                                                                                                                                                                                                                                                 |
| EVIDENCE_PENDING               | An evidence file has not reached the organization yet, or the host has not indexed it yet. The submission is kept. Retry the same `submit` with the same `submissionKey`                                                                                                                                    |
| UNAVAILABLE                    | Retry later. Also sent when the billing key is missing (`SIGNER_MISSING`), the `BillingIndex` is catching up or not ready, a revocation before or after a write failed, or a publish or decision for the same submission is still running                                                                   |

## 4. Mapping to `design-system/access.tsx`

- `Bootstrap` commit(dir) → `{type:"bootstrap", name: dir.name, admin:{name: dir.members[0].name, address: dir.members[0].address}}`. Show it only when `phase==="unconfigured" && me.canBootstrap`. The operator who bootstraps is not a member unless they name themselves.
- `Access` commit(next) → `{type:"saveDirectory", directory: next}`. Send `revision` exactly as you read it, and the server increments it. Activation is the same command with `active:true`, and deactivation is refused. Render Access when `workspace.directory !== null` (administrators only).
- `me` prop → `workspace.me.address`.
- The administrator role alone sees no invoices: `mine`, `review` and `payments` stay empty unless the person holds other roles.
- `summary.can` is the server's prediction of what the caller may do. The server still checks every command.
- Each command returns the updated `workspace`, so replace your cached copy with it. The submission commands also return `submission`: the state the caller just produced, even when it has now left their queue.

## 4a. Policies and directory history (added 2026-12-16, ticket 07i)

ADR 0002, ADR 0003 and design 07 Amendments A1 and A11. Additive: older servers send neither field and refuse both commands with `INVALID_INPUT` on `command.type`.

- `workspace.policies` = `{ separateApproverAndPayer, adminRoleChangesNeedAnotherAdmin }`, both false until an administrator turns them on. Every member reads it (any role); everyone else gets `null`. Show it read-only to members.
- `workspace.can` predicts the workspace commands: `saveDirectory`, `setPolicies`, `directoryHistory` for administrators (setup or active), plus `changeOwnRoles` while `adminRoleChangesNeedAnotherAdmin` is off. Empty for everyone else. Use it to enable the settings toggles and the "Changes" list, and to lock your own role checkboxes.
- `{type:"setPolicies", revision, policies:{separateApproverAndPayer, adminRoleChangesNeedAnotherAdmin}}`. Send both values and `directory.revision` as you read it; an accepted change increments it. Errors: `FORBIDDEN` "Only an administrator can change these settings."; `STALE_REVISION` "Settings or access changed since you loaded them. Reload and try again."; `INVALID_INPUT` on `policies.<name>` or `revision`; `INVALID_STATE` before setup. The server records the caller and its own time.
- `{type:"directoryHistory", before?, limit?}` returns `directoryHistory: { entries, nextBefore }`, newest first, `limit` 1 to 200 (default 50). Pass `nextBefore` as `before` for older entries; it is null on the last page. A `before` that names no entry gets `INVALID_INPUT` on `before`. Each entry has `{ id, at, actor, actorName, changes[] }`. `id` is the id of the operation that made the change, so it stays the same if the host reshuffles its stream. `actor` is the member's address, or `null` when the actor was not a member: the host operator who set Billing up, shown as `actorName` "Host operator" (the operator's wallet is not shown). `actorName` is otherwise the member's name right after the change. `changes[].kind` is one of `organizationCreated`, `organizationRenamed`, `activated`, `memberAdded`, `memberRemoved`, `memberRenamed`, `rolesChanged` (`added`, `removed`) or `policyChanged` (`policy`, `enabled`). Every switch is its own entry, so a policy turned off and on again shows as two `policyChanged` entries (`enabled: false`, then `true`) with their actor and time, and any change made in between sits between them. Administrators only: anyone else gets `FORBIDDEN` "Only an administrator can see the change history.". It returns `UNAVAILABLE` "The change history cannot be shown right now. Try again later, or ask the operator." when the operations do not replay to the stored directory, and `UNAVAILABLE` "The change history is too long to show here. Ask the operator for it." when there are more than 10,000 of them.
- How it is built: the server reads the workspace document's `BOOTSTRAP`, `SAVE_DIRECTORY` and `SET_POLICIES` operations through the request's reactor read client (`IReactorReadClient.getOperations`, filtered by `actionTypes`, in one page of up to 10,001). It replays the applied ones through the Billing Workspace reducer and diffs consecutive states. Refused and denied operations are not changes, and neither is a save that changed nothing. If an operation was reshuffled, its later copy counts. The result is kept per workspace until the directory changes (its `revision` and contents), so paging and repeat calls read nothing more. If an administrator's change lands while the operations are read, the server reads once more before answering `UNAVAILABLE`.
- Refusal copy (show `message` as sent): ADR 0002 gives `SELF_ACTION` "Payment must be made by someone other than the approver. You accepted this invoice, so another payment operator has to do this." It applies to `schedulePayment`, `recordPayment`, finance's `reportPaymentIssue`, `payAgain` and `closePayment`, and those actions are left out of `can` and `problemActions`. ADR 0003 gives `SELF_ADMIN_CHANGE` "Only another administrator can change your roles. Ask another administrator to do it." In a race the reducer may refuse first with the shorter "Payment must be made by someone other than the approver." or "Access changed since you loaded it. Reload and try again.".

## 4b. Rejections and closed payments in lists (added 2026-12-16, ticket 07k)

Additive; older servers send neither field.

- `history[].final` is set on `REJECTED` entries only: `true` for a final rejection ("Rejected for good"), `false` for a return for correction. Every other entry leaves it out.
- `SubmissionSummary.closureReason` (`UNDERPAID`, `OVERPAID` or `CANCELLED`) is set on a summary whose status is `PAYMENTCLOSED`, so `closedPayments` rows can show the reason without opening the invoice. It is `null` otherwise, and `payAgain` clears it. `getSubmission` keeps returning the invoice document's own `closureReason`.

## 5. Submission notes for the client

- `submissionKey`: one stable opaque key per private draft revision, such as `sha256(draftId + ":" + revision)`. Don't send private URLs or ids in clear text. A retry with the same key and the same content returns the existing submission with `duplicate:true`.
- `invoice`: an `InvoiceSnapshot` (`BillingApiInvoiceInput`). `billingCommandRequest` keeps only the fields the input type declares, so passing a whole private `InvoiceState` works; the server also keeps only allow-listed fields, recomputes prices and totals with the invoice model, and never publishes the wallet `rpc`. **Attachments come only from `evidence`.** Any refs in the snapshot are ignored.
- `evidence[].ref` must be an `attachment://v1:<sha256>` reference. **Upload the bytes first**, through Switchboard's `/attachments` route (Connect's upload), then submit. A ref to a file the caller did not upload is refused with `INVALID_INPUT` on `evidence.<n>.ref`, so a contributor can't reuse another contributor's file. If the bytes are not readable yet, `submit` answers `EVIDENCE_PENDING`: the submission is kept as publishing, hidden from reviewers, and the same `submit` with the same `submissionKey` finishes it.
- `SubmissionDetail.documentId` is the id of the published `powerhouse/invoice` document in the ledger drive (null before publishing). Pass it to Connect's `useAttachments` / `useAttachmentPreview` to download the evidence. The caller needs `READ` on that document: the owner, reviewers while it is issued and on what they decided, payment operators once accepted. Switchboard grants and removes these `READ` permissions as the invoice changes status.
- Resubmission after a non-final return: `{..., replaces: <rejected submission id>}`. Each rejected submission can be replaced once. Since F1 this is the **only** way to resubmit a returned invoice number: a fresh submission with that number gets `DUPLICATE_INVOICE`.
- `confirmReceipt.amount` must equal the submission's `total` (send `submission.total` back). Anything else gets `INVALID_INPUT` with `field: "amount"`. A contributor who received a different amount tells finance instead.
- Text fields are NFKC-normalized, with zero-width, bidi and control characters removed. Show what the server returns, not what was typed.
- The wallet `rpc` URL is never published (always `null` in the organization copy). A wallet `address`, when given, must be a 0x wallet.
- `recordPayment.timestamp` is a claim: the stored `payments[].paymentDate` is the server's time, and the claimed time appears in that history entry's `detail`.
- Queues: `mine` lists newest first. `review` lists by `chainStartedAt`, oldest first, so a correction keeps the place of the chain's first submission (ADR 0007). `payments` and `closedPayments` list by `submittedAt`, oldest first. `decided` (submissions the caller as reviewer accepted, returned or rejected for good, ADR 0006) lists by `updatedAt`, newest first.

## 5a. Fields added by later decisions

All are additive; older servers leave them out.

- `workspace.me.former` (ADR 0008): true for a **former member** who owns submissions. They are served `mine` only.
- `workspace.closedPayments`: submissions whose payment finance closed. `workspace.decided`: see Queues above.
- `SubmissionSummary.problemActions` (ADR 0004): `payAgain` and `closePayment` for finance, `reportPaymentIssue` for the owner once the payment was sent. They are kept apart from `can`. `payAgain` reopens a payment; `closePayment` closes it with `reason` `UNDERPAID`, `OVERPAID` or `CANCELLED`.
- `round`, `changeNote`, `chainStartedAt`, `returned` (`reason`, `byYou`) (ADR 0007): the position of a submission in a correction chain.
- `SubmissionDetail.previous` and `changes` (ADR 0007): the version a correction replaces, and what changed. Both are `null` when the caller may not open the previous version. `closureReason`: why the payment was closed.
- `history[].kind`: the exact event, including `PAYMENT_REAPPROVED` and `PAYMENT_CLOSED`. `history[].action` shows older clients the nearest older value.

## 6. Host setup (Switchboard serving the organization drive)

Use the project's `.env.example` (see `BILLING-OPERATOR.md`). The settings that matter here:

    AUTH_ENABLED=true
    DOCUMENT_PERMISSIONS_ENABLED=true
    DEFAULT_PROTECTION=true
    REQUIRE_AUTHENTICATED_CALLER=true
    ADMINS=<operator wallet(s)>              # only these may run "bootstrap"
    DOCUMENT_MODEL_SUBGRAPHS_ENABLED=false   # no /graphql/invoice; /d/<drive> and /graphql/r stay
    INSPECTION_ENABLED=false

- Give every billing member **READ** on the organization drive through Connect's access settings. Drive access is checked on every call, and the billing role comes from the directory stored on the server.
- The service **fails closed under the OPEN policy**. For local development only, run `RESOLVE_CALLER_IDENTITY=true BILLING_API_ALLOW_OPEN_POLICY=true`.
- Storage: Billing state (the directory, policies, submission registry and published invoices) lives in **documents in the reactor store** (`PH_REACTOR_DATABASE_URL`, default `.ph/reactor-storage`). Back that up: it is the record of every submission. The read-model database (`DATABASE_URL`) holds only the `BillingIndex` tables and attachment metadata, and can be rebuilt (see `BILLING-OPERATOR.md`).
- The **billing key** signs each organization's bootstrap. Generate it with `scripts/billing-signer-key.mjs` and set `BILLING_SIGNER_PRIVATE_KEY` (or `BILLING_SIGNER_KEYPAIR`; `BILLING_SIGNER_PREVIOUS_DIDS` after a rotation). Without it `billing-api` answers `UNAVAILABLE`.
- Keep `ADMINS` (host operators) separate from the Billing administrators, and never make a host operator a member (ADR 0010). Set `INSPECTION_ADMIN_ENABLED=false` except while rebuilding the index.
- Attachments: with Postgres use S3 storage (`PH_ATTACHMENT_STORAGE=s3`); with filesystem storage set `PH_ATTACHMENT_URL_SIGNING_SECRET`. A signed download URL lives 300 s by default.
- `ph model check` accepts the subgraph (0 errors).

## 7. Limitations

- Lists have no paging. The workspace is one `billing/workspace` document with a registry entry of about 1 KB per submission, so it grows with every submission. A contributor may have at most 50 submissions waiting for review, and the queues list oldest first, so a flood can't hide earlier work.
- Repair of a stuck submission waits for the next command from a member of that organization. Until then, an idle organization may keep an accepted invoice out of the payments queue, or a stale publishing claim on its invoice number. The reader sweep (`BILLING_READER_SWEEP_MS`, 5 minutes by default) only fixes `READ` grants.
- `directoryHistory` replays at most 10,000 operations; beyond that it answers `UNAVAILABLE`.
