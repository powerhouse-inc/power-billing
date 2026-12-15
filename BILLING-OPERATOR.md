# Billing — operator runbook

How to run the Billing Connect Drive App and its organization Switchboard safely: local development, a protected
host, the first administrator, permissions, storage, and what is not yet covered. This file is tracked on purpose:
`docs/` is gitignored and nothing deployable may depend on it.

Versions: Powerhouse `6.3.0-dev.24`, `@powerhousedao/invoice` `2.0.1`, bun `1.4.5`. Ports come from
`powerhouse.config.json`: Switchboard `7292`, standalone Connect `6292`, Vetra's Connect `2292`.

## What runs where

| Piece                                                     | Where                                                                           | Notes                                                                                                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Billing Drive App (`editors/billing/`, app id `billing`)  | Connect, in the browser                                                         | Opens a drive whose `preferredEditor` is `billing`. One app for contributors, reviewers, payers and admins.                                                                |
| Invoice model and editor (`@powerhousedao/invoice` 2.0.1) | Connect and Switchboard                                                         | Model `powerhouse/invoice` v1 and v2 with the v1→v2 upgrade; editor `powerhouse-invoice-editor`. Loaded from `packages` in `powerhouse.config.json` (`provider: "local"`). |
| `billing-api` subgraph (`subgraphs/billing-api/`)         | Organization Switchboard                                                        | `/graphql/billing-api` and the `/graphql` supergraph. The only path to submissions, the access directory, review and payment state.                                        |
| Stock `invoice-addon` subgraph                            | **Not served**                                                                  | Removed by `hosts/switchboard/plugins/deny-package-subgraphs.js`. See [Invoice add-on](#the-stock-invoice-add-on-is-off).                                                  |
| Private drafts                                            | Contributor's local reactor, or a personal Switchboard they connect and confirm | Never in the organization drive.                                                                                                                                           |

Identity is Renown everywhere: the same wallet signs in to Connect, authenticates to the organization Switchboard
(bearer token) and to a personal Switchboard.

## Local development (Vetra)

```sh
bun install --frozen-lockfile
bun run vetra            # ph-cli run vetra: Switchboard + Vetra Studio Connect
```

- Connect URLs and the Switchboard URL are in `.ph/vetra-runtime.json`.
- The **Vetra Preview** drive opens in Billing (`vetra.previewDrive.app`). `ph run vetra` sets that only when it creates
  the drive; to change an existing drive, dispatch `SET_PREFERRED_EDITOR` (scope `header`, input
  `{ "preferredEditor": "billing" }`) to it.
- Without a `.env`, Switchboard runs the **`OPEN` policy**: every caller, anonymous included, passes every check and
  counts as an admin (it can even install packages through `/graphql/packages`). Switchboard listens on every network
  interface by default. Use `OPEN` only on a machine nobody else can reach, with disposable data and fictional people.
- A `.env` in the project root is read by Vetra's Switchboard too. To run Vetra unprotected while a protected `.env`
  exists, start it with `PH_NO_DOTENV=1`.
- The Billing UI's role screens need `billing-api`, which only checks real callers when auth is on. To exercise roles,
  run the protected host below and sign in with two or more wallets you control.

## The protected organization Switchboard

The shell for anything shared, even on a LAN.

1. `cp .env.example .env` and set `ADMINS` to **your own** lowercase wallet address (comma-separate several). Keep
   the other values. They select `DOCUMENT_PERMISSIONS` with `DEFAULT_PROTECTION`, refuse anonymous callers with 401,
   and turn off MCP, the workflow runtime, the per-model subgraphs (`/graphql/invoice`, `/graphql/document-drive`, …)
   and the inspection subgraph, none of which Billing uses. The workflows plugin is not listed in
   `hosts/switchboard/host.js`; `PH_WORKFLOWS_ENABLED=false` is a second guard. Connect sync does not need the per-model subgraphs:
   `GET /d/<drive>` and the reactor subgraph `/graphql/r` (which carries the sync channel) always stay.
2. Build, because production mode loads this package from `dist/`:

   ```sh
   bun run build            # ph-cli build
   ph-cli run switchboard   # or: bunx ph-cli run switchboard
   ```

   Without a fresh build, Switchboard logs `declares subgraphs in powerhouse.manifest.json (billing-api) but none was
loaded`, and Billing reports the API as unavailable.

3. Check it before you share the URL:

   | Check                                                                                      | Expected                     |
   | ------------------------------------------------------------------------------------------ | ---------------------------- |
   | Log line `composition: … billing-deny-package-subgraphs`                                   | the guard plugin is active   |
   | Log line `Billing: not serving subgraphs of @powerhousedao/invoice or named invoice-addon` | stock add-on removed         |
   | `curl -s localhost:7292/ready`                                                             | `OK`                         |
   | Anonymous `POST /graphql`                                                                  | HTTP `401`                   |
   | `POST /graphql/invoice-addon`                                                              | HTTP `404`                   |
   | `POST /graphql/invoice` (per-model subgraph)                                               | HTTP `404`                   |
   | Anonymous `GET /d/<drive-id>`                                                              | HTTP `404` `Drive not found` |
   | `mutation { Invoice_processGnosisPayment }` on `/graphql` with a valid bearer              | `Cannot query field`         |
   | Log has no `Workflow runtime started`                                                      | workflows off                |

4. Put TLS in front (`config.switchboard.server.https` in the host file, or a reverse proxy). Connect sends a Renown
   bearer token to this origin.

`ADMINS` lists **host operators**: they bypass every document check on this host. It is not a Billing role. Keep it to
the people who run the server.

## First administrator (bootstrap)

1. The operator signs in to Connect with Renown using the wallet listed in `ADMINS`, adds the organization drive from
   this Switchboard (`https://<host>/d/<drive-slug>`), and opens it in Billing.
2. With no organization configured, `billingWorkspace` returns `phase: "unconfigured"`, and `me.canBootstrap` is true
   only for a listed operator. Billing then shows **Bootstrap**: the organization name and the first Billing
   administrator, who can be someone other than the operator.
3. That administrator opens **Access**, adds members with their roles (`admin`, `contributor`, `reviewer`, `payments`)
   and activates the organization. Every change is checked server-side with an optimistic `revision`.
4. Rules the API enforces: the admin role alone gives no invoice access, nobody approves or pays their own invoice,
   and the last admin cannot be removed. Roles come from the server-side directory, never from the client or a
   wallet written in an invoice.

## Host permissions

Two layers. Keep them apart.

- **Billing roles** live in `billing-api` storage and decide every submission, review and payment read or write.
- **Host document grants** decide who can open the organization drive at all. Under `DEFAULT_PROTECTION`, a signed-in
  member who has no grant cannot load the drive. As an operator, in `/explorer` (the GraphiQL page; send your
  bearer):

  ```graphql
  mutation Grant($drive: String!, $member: String!) {
    grantDocumentPermission(
      documentIdOrSlug: $drive
      userAddress: $member
      permission: READ
    ) {
      documentId
      userAddress
      permission
    }
  }
  ```

  Give members `READ` on the organization drive and nothing more. A drive grant covers every document in the drive,
  so nothing private or per-contributor is stored there (submissions and the directory are not documents). Do not
  give `WRITE` to members: the reactor's generic write path (`/graphql/r` `execute`, and the generated `/graphql/invoice`
  subgraph if `DOCUMENT_MODEL_SUBGRAPHS_ENABLED` is not `false`) follows host grants, not Billing roles. Inspect and revoke with `documentAccess`,
  `revokeDocumentPermission` and `canExecuteOperation` on the same subgraph.

- Removing a member from Billing stops their organization requests. Also revoke their drive grant. A personal
  Switchboard is untouched either way.

## Storage and backups

| Data                                                                                    | Store            | Default (PGlite)                                | Postgres                                                                                                       |
| --------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Documents and operations (drives, invoices)                                             | reactor store    | `.ph/reactor-storage`                           | `PH_REACTOR_DATABASE_URL`                                                                                      |
| **Billing directory, submissions, events** (namespace `billing_api_v1`) and read models | read-model store | `.ph/read-storage`                              | `DATABASE_URL`                                                                                                 |
| Attachment bytes                                                                        | attachments      | `.ph/attachments/` (beside a PGlite read store) | use S3 (`PH_ATTACHMENT_STORAGE=s3`): with a Postgres read store, filesystem storage goes to the OS temp folder |
| Renown identity, keys                                                                   | `.ph/`           | `PH_USER_DATA_DIR` moves the whole `.ph` root   | —                                                                                                              |

- The read-model store holds Billing's **primary records**, not just a rebuildable cache. Back it up with the reactor
  store, and never run `ph run switchboard reset` or delete `.ph/read-storage` on a host with real data.
- Set `PH_ATTACHMENT_URL_SIGNING_SECRET` (32+ characters) on any host that serves attachments, and keep it the same
  across restarts. Generate it yourself and keep it out of git.
- Set both Postgres URLs together. `DATABASE_URL` alone moves only the read-model store.

## The stock invoice add-on is off

`@powerhousedao/invoice` ships an `invoice-addon` subgraph with three mutations that check neither the caller nor the
document: `Invoice_uploadInvoicePdfChunk` (sends PDF text to an external AI service), `Invoice_createRequestFinancePayment`
(Request Finance) and `Invoice_processGnosisPayment` (Safe proposals with a signer key). Switchboard loads the subgraphs
of every package in `packages`, with no per-package opt-out. So `hosts/switchboard/host.js` lists
`./hosts/switchboard/plugins/deny-package-subgraphs.js`, which:

- unregisters every subgraph of `@powerhousedao/invoice` at `onSubgraphsRegistering`, before the router is first
  published, and keeps it out of later package reloads, such as a config change or a runtime install;
- drops any subgraph named `invoice-addon` from any package;
- fails the start if one is still registered, or if the Switchboard internals it uses are missing.

It covers `ph run switchboard`, `ph vetra` and the `cli` and `desktop` compounds. Verified on 2026-12-15: the log shows
`Registered /graphql/invoice-addon` and then `Billing: not serving …`. `/graphql/invoice-addon` answers 404, and all
three mutations fail GraphQL validation on `/graphql`. The invoice model and its generated `/graphql/invoice`
subgraph stay.

**Never** put the add-on's provider settings in Billing's environment or `.env`: `REQUEST_FINANCE_API_KEY`,
`REQUEST_FINANCE_EMAIL`, `CLAUDE_API_KEY`, `ALCHEMY_API_KEY`, `SIGNER_PRIVATE_KEY`, `SAFE_API_KEY`,
`PRODUCTION_SAFE_ADDRESS`, `DEV_STAGING_SAFE_ADDRESS`. The package bundles `dotenv`, and `.env` is read at start.
Billing moves no real money. Payment steps are recorded through `billing-api`.

The stock editor still has PDF-import and payment buttons that call the add-on. Under Billing they fail (404). The
Billing UI wraps the editor and blocks status and payment actions.

## Connect settings (`powerhouse.config.json`)

- `connect.branding`: app name **Powerhouse Billing**. Icon master `hosts/connect/branding/billing-icon.png` (1024 px),
  rendered from the approved `billing-icon.svg`; the `_16/_32/_64` siblings are the favicons and the in-app logo, and
  `_192/_512` are the installed-app icons. To change the icon, edit the SVG and re-render every size:
  `rsvg-convert -w <n> -h <n> billing-icon.svg -o billing-icon_<n>x<n>.png`, and the master at 1024.
- `connect.packages.externalEnabled: false` states that Billing runs only bundled packages. This Connect build stores
  the flag but has no code that enforces it.
- `connect.ai.assistantEnabled: false`, Sentry off (`dsn: null`), OpenPanel off (empty `clientId`). Keep them off:
  they would send app activity to third parties.
- `connect.reactor` enforcement flags stay off, matching the Switchboard. Change them only per fleet, Connect and
  Switchboard together.

## A contributor's personal Switchboard (optional)

A contributor can sync their private drafts through a Switchboard they control. Billing never configures one for
them. A dedicated, single-user host:

```dotenv
AUTH_ENABLED=true
ADMINS=<their own lowercase wallet address>
DOCUMENT_PERMISSIONS_ENABLED=false
REQUIRE_AUTHENTICATED_CALLER=true
```

This selects `ADMIN_ONLY`. It needs persistent storage, the same invoice package version, the attachments plugin, TLS
and a dedicated private drive. The contributor enters the full drive URL (`https://<host>/d/<drive>`) in Billing's
settings and confirms it. Connect sends that host a Renown bearer, so only trusted hosts belong there. Admin on a
personal host gives nothing in the organization, and the reverse holds too.

## Limitations and follow-ups

- **Docker image and classic `ph switchboard`** do not read host files, so the add-on guard does not apply there,
  and the stock `invoice-addon` would be served. The scaffolded `Dockerfile` also assumes pnpm and
  `pnpm-lock.yaml`, but this repo uses bun. Do not deploy with it until it runs `ph run switchboard` from this
  project.
- The guard relies on `applyPackageSubgraphs`, `unregisterPackage` and `getSubgraphByName` of reactor-api's GraphQL
  manager (`6.3.0-dev.24`). If an upgrade removes them, the start fails instead of serving the add-on. Re-run the
  checks above after every Powerhouse upgrade.
- `preferredEditor: "billing"` on the host's `powerhouse` drive applies only when the drive is created. Existing
  drives need `SET_PREFERRED_EDITOR`.
- Checked without a real Renown sign-in: anonymous 401 and the add-on's 404 are verified. Authenticated grants,
  bootstrap and role behaviour are the `billing-api` tests' job and need a manual pass with real wallets.
  With `DOCUMENT_MODEL_SUBGRAPHS_ENABLED=false` and `INSPECTION_ENABLED=false` (boot on a temp data dir,
  2026-12-15): `/d/<drive>` answered with `graphqlEndpoint` `…/graphql/r`, `/graphql/r` served reads and its sync fields
  (`touchChannel`, `pollSyncEnvelopes`, `pushSyncEnvelopes`), `/graphql/billing-api` answered, and `/graphql/invoice`
  and `/graphql/document-drive` returned 404. A live Connect sync against such a host is not yet checked.
- Under `OPEN` (no `.env`) everything is allowed. Never share such a host.
- The stock invoice editor installs its own attachment service when Connect has none. In development that service
  targets `http://localhost:4001`, which is not this project's port (`7292`). Watch uploads from private drafts until
  the private workspace pins the attachment destination (noted for ticket 02).
