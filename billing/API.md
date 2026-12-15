# Billing API: client and host integration

Status: **implemented and tested** (2026-12-15; updated by fix pass F1 the same day). Contract: `billing/protocol.ts`. It is stable, and any later change only adds to it.

## 1. Endpoint: how the client finds it (spec decision 2)

Call `billing-api` only on the Switchboard that serves the opened drive. Never accept a free-form URL.

1. Take the opened drive's **remote** URL from Connect, `https://<host>[/<base>]/d/<drive-id-or-slug>`. That is the drive's sync remote. A drive with only a local copy has no organization API, so show "Billing needs the organization drive".
2. **Discovery GET.** `GET` that URL with the bearer (below), with `redirect: "error"`. It returns `{ id, slug, name, meta, graphqlEndpoint }`, or HTTP `404 {"error":"Drive not found"}` when the caller can't read the drive, and HTTP `401` with no or a bad bearer when the host refuses anonymous callers. Check that `graphqlEndpoint` has the **same origin** as the drive URL, and refuse it if not.
3. **`graphqlEndpoint` is the reactor subgraph**, for example `https://host/graphql/r` (seen on a live boot). Strip the trailing `/r` to get the supergraph base `https://host/graphql`, then endpoint = `subgraphUrlFromGraphqlUrl(base, "billing-api")` = `https://host/graphql/billing-api`. Calling `subgraphUrlFromGraphqlUrl(graphqlEndpoint, …)` on the raw value gives `…/graphql/r/billing-api`, which is wrong. The supergraph base also serves both fields. Prefer the subgraph URL, because the supergraph leaves out a subgraph whose field names collide with another one.
4. `driveId` argument: the drive's id from step 2. A slug also works, because the server always resolves it to the canonical id and scopes everything by that id.
5. Local dev override: one explicit, trusted URL (for example the `switchboardUrl` in `.ph/vetra-runtime.json` + `/billing-api`), set in config and not taken from user input.

## 2. Auth header

    authorization: Bearer <Renown JWT>

- Get the token with `ambientRenownTokenProvider()` from `@powerhousedao/reactor-browser`, which calls `renown.getBearerToken({ expiresIn })`. You can also wrap the client with `makeAuthMiddleware(ambientRenownTokenProvider)`. The token must have **no `aud` claim**, because Switchboard rejects tokens that carry one.
- Fetch the token on every request and never cache it. Without a token the server answers `UNAUTHENTICATED`.
- Send the bearer only to the endpoint from step 1, never to another origin.
- The server ignores any address or role in the body. The caller is `request.user.address` from the verified token.

## 3. Calls and error mapping

    query    billingWorkspace(driveId: String!): String!                 # JSON BillingResult<Workspace>
    mutation billingCommand(driveId: String!, command: String!): String!   # JSON BillingResult<CommandOutput>

Use `BILLING_WORKSPACE_QUERY`, `BILLING_COMMAND_MUTATION`, `encodeBillingCommand` and `decodeBillingResult` from `billing/protocol.ts`.

Transport results, before any JSON is read:

| What came back                                                                | Means                                                                                                  | UI                                                                                                                                         |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| HTTP `401` (`{"error":"Authentication required"}`)                            | Switchboard refused the bearer: missing, expired or revoked. The host sends it before billing-api runs | Treat as `UNAUTHENTICATED`: prompt Renown sign-in, refetch after. Do **not** clear the cached workspace (it is keyed by drive and address) |
| HTTP `403`                                                                    | Not sent by Switchboard on these paths; a proxy or WAF                                                 | `UNAVAILABLE`. Keep cached data                                                                                                            |
| Other HTTP status, a GraphQL `errors` array, network failure, unreadable JSON | Transport or host failure                                                                              | `UNAVAILABLE`. Keep cached data, labelled with the time of the client's last successful refresh                                            |

Then `{ok:false,error:{code,message,field?}}`: `message` is safe to show. `field` is the path of the invalid input (for example `invoice.lineItems.0.quantity` or `amount`), so put the message next to that form field.

**FORBIDDEN depends on the call.** From `billingWorkspace` it means the caller can't read this drive: clear the workspace. From `billingCommand` it usually means "your role can't do this" (or a role changed meanwhile): keep the workspace, show the message, and refetch `billingWorkspace`, which decides whether access is really gone. A failed command never returns a workspace.

| code                           | UI                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| UNAUTHENTICATED                | Prompt Renown sign-in                                                                                                                             |
| FORBIDDEN                      | "No access to this drive" or "your role can't do this". Don't retry                                                                               |
| NOT_FOUND                      | The submission is gone or not visible to you. Reload                                                                                              |
| STALE_REVISION                 | The directory changed. Reload and re-apply                                                                                                        |
| LAST_ADMIN / SELF_ADMIN_CHANGE | Same rules as access.tsx: "Keep at least one administrator" or "Another administrator must change your administrator access"                      |
| SETUP_INCOMPLETE               | Activation refused. Show `message`, which matches access.tsx's amber callout                                                                      |
| NOT_ACTIVE                     | Billing isn't active yet                                                                                                                          |
| ALREADY_CONFIGURED             | Reload. Someone finished setup first                                                                                                              |
| SELF_ACTION                    | "Nobody can approve or pay their own invoice"                                                                                                     |
| IDEMPOTENCY_CONFLICT           | This draft revision was already submitted with other content. Bump the revision key                                                               |
| DUPLICATE_INVOICE              | This number is live, was finally rejected, or was returned (then resubmit it only as the replacement of the returned submission, with `replaces`) |
| PAY_AFTER_NOT_REACHED          | Show `payAfter`                                                                                                                                   |
| LIMIT_REACHED                  | Added in F1. The contributor already has 50 submissions waiting for review. Show the message; no retry                                            |
| INVALID_STATE                  | The status changed or the invoice model refused the change. Reload                                                                                |
| INVALID_INPUT                  | Show the message at `field`                                                                                                                       |
| UNAVAILABLE                    | Retry later                                                                                                                                       |

## 4. Mapping to `design-system/access.tsx`

- `Bootstrap` commit(dir) → `{type:"bootstrap", name: dir.name, admin:{name: dir.members[0].name, address: dir.members[0].address}}`. Show it only when `phase==="unconfigured" && me.canBootstrap`. The operator who bootstraps is not a member unless they name themselves.
- `Access` commit(next) → `{type:"saveDirectory", directory: next}`. Send `revision` exactly as you read it, and the server increments it. Activation is the same command with `active:true`, and deactivation is refused. Render Access when `workspace.directory !== null` (administrators only).
- `me` prop → `workspace.me.address`.
- The administrator role alone sees no invoices: `mine`, `review` and `payments` stay empty unless the person holds other roles.
- `summary.can` is the server's prediction of what the caller may do. The server still checks every command.
- Each command returns the updated `workspace`, so replace your cached copy with it. The submission commands also return `submission`: the state the caller just produced, even when it has now left their queue.

## 5. Submission notes for the client

- `submissionKey`: one stable opaque key per private draft revision, such as `sha256(draftId + ":" + revision)`. Don't send private URLs or ids in clear text. A retry with the same key and the same content returns the existing submission with `duplicate:true`.
- `invoice`: you may send the whole private `InvoiceState`, because the server keeps only allow-listed fields. It recomputes prices and totals with the invoice model and drops `notes`, `payments`, `rejections`, `status`, `exported` and unknown keys. **Attachments come only from `evidence`.** Any refs in the snapshot are ignored.
- `evidence[].ref` must be an `attachment://v1:<sha256>` reference. See limitation L1.
- Resubmission after a non-final return: `{..., replaces: <rejected submission id>}`. Each rejected submission can be replaced once. Since F1 this is the **only** way to resubmit a returned invoice number: a fresh submission with that number gets `DUPLICATE_INVOICE`.
- `confirmReceipt.amount` must equal the submission's `total` (send `submission.total` back). Anything else gets `INVALID_INPUT` with `field: "amount"`. A contributor who received a different amount tells finance instead.
- Text fields are NFKC-normalized, with zero-width, bidi and control characters removed. Show what the server returns, not what was typed.
- The wallet `rpc` URL is never published (always `null` in the organization copy). A wallet `address`, when given, must be a 0x wallet.
- `recordPayment.timestamp` is a claim: the stored `payments[].paymentDate` is the server's time, and the claimed time appears in that history entry's `detail`.
- Queues: `mine` lists newest first; `review` and `payments` list **oldest first**, so the longest-waiting work comes first.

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
- Storage: the namespace `billing_api_v1` in Switchboard's relational read-model database (`DATABASE_URL` / `PH_SWITCHBOARD_DATABASE_URL`, Postgres or a PGlite folder). Tables are created on first use. Back up that database, because it is the record of every submission.
- `ph model check` accepts the subgraph (0 errors).

## 7. Limitations

- L1 Evidence **bytes** are not served yet. Switchboard serves an attachment only to readers of a reactor document whose operations reference it, and submissions are kept out of reactor documents on purpose (spec decision 1). The API stores and returns the selected refs and labels. Next step: a billing-api HTTP route that streams bytes after the same role check, or a protected per-submission document outside the drive.
- L2 No commands yet for `reapprovePayment` or `closePayment`, so an item in `PAYMENTISSUE` stays in the payments queue. These would be additive commands.
- L3 Lists are capped at 1000 rows per queue, with no paging yet. The review queue is bounded by 50 waiting submissions per contributor, and the queues list oldest first, so a flood can't hide earlier work.
