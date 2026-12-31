# Billing operator runbook

Run the Billing Connect Drive App and its organization Switchboard for local development, staging, or production.

Versions: Powerhouse `6.3.0-dev.24`, `@powerhousedao/invoice` `2.0.1`, bun `1.4.5`. Ports from `powerhouse.config.json`: Switchboard `7292`, standalone Connect `6292`, Vetra's Connect `2292`.

## What runs where

| Component                                                        | Where it runs                                                                   | Notes                                                                                                                                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Billing Drive App (`editors/billing/`, app id `billing`)         | Connect in the browser                                                          | Opens a drive whose `preferredEditor` is `billing`. One app for contributors, reviewers, payment operators, and administrators.                                                                                 |
| Document models (`document-models/`, `powerhouse.manifest.json`) | Connect and Switchboard                                                         | Bundles `billing/workspace` v1 (`.bws`), `billing/private-index` v1 (`.bpi`), and `powerhouse/invoice` v1 and v2 with the v1 to v2 upgrade (re-exported from `@powerhousedao/invoice/document-models/invoice`). |
| `billing-api` subgraph (`subgraphs/billing-api/`)                | Organization Switchboard                                                        | Served at `/graphql/billing-api` and `/graphql`. The only path for submissions, directory changes, policies, directory history, review, and payment state.                                                      |
| `billing-index` processor (`processors/billing-index/`)          | Organization Switchboard                                                        | Relational read model in namespace `BillingIndex`. Indexes validly v2-signed `BOOTSTRAP` and `RETIRE_WORKSPACE` operations on `billing/workspace` documents.                                                    |
| Stock `invoice-addon` subgraph                                   | Not served                                                                      | Removed by `hosts/switchboard/plugins/deny-package-subgraphs.js` if any package tries to register it.                                                                                                           |
| Private drafts                                                   | Contributor's local reactor, or a personal Switchboard they connect and confirm | Never stored in the app drive or the ledger drive.                                                                                                                                                              |

Identity uses Renown everywhere. The same wallet signs in to Connect, authenticates to the organization Switchboard with a bearer token, and authenticates to a personal Switchboard.

## Run locally for development

Install dependencies and start Vetra:

```sh
bun install --frozen-lockfile
bun run vetra
```

- Connect URLs and the Switchboard URL appear in `.ph/vetra-runtime.json`.
- Vetra's Connect runs as a remote client with no local reactor (`hosts/vetra/host.js`), so private drafts are refused there. To create and edit private drafts locally, run standalone Connect (`bun run connect`, port `6292`), which runs a local worker reactor (`hosts/connect/host.js`).
- `vetra.previewDrive.app` sets `preferredEditor: "billing"` on the **Vetra Preview** drive only when that drive is created. To switch an existing drive, dispatch `SET_PREFERRED_EDITOR` (scope `header`, input `{ "preferredEditor": "billing" }`).
- Without a `.env` file, Switchboard runs the `OPEN` policy. Every caller, anonymous included, passes every check and can install packages through `/graphql/packages`. Switchboard listens on every network interface by default, so use `OPEN` only on a machine nobody else can reach, with disposable data.
- `billing-api` fails closed under `OPEN`. To run `billing-api` against an `OPEN` Switchboard in local development only, set `RESOLVE_CALLER_IDENTITY=true` and `BILLING_API_ALLOW_OPEN_POLICY=true`.
- Vetra's Switchboard reads `.env` from the project root too. Start it with `PH_NO_DOTENV=1` to ignore `.env`.
- Role screens check real callers only when authentication is on. To test roles, run the protected organization Switchboard below or the end-to-end harness.

## Start the protected organization Switchboard

Use this setup for any host that another person or machine can reach.

1. Copy `.env.example` to `.env` and set `ADMINS` to the lowercase `0x` wallet addresses of your host operators, comma-separated:

   ```sh
   cp .env.example .env
   ```

   Keep the other settings in `.env.example`. They select `DOCUMENT_PERMISSIONS` with `DEFAULT_PROTECTION=true`, reject anonymous callers with HTTP `401`, and turn off MCP, workflows, per-model subgraphs (`/graphql/invoice`, `/graphql/document-drive`), and the inspection subgraphs. `hosts/switchboard/host.js` omits the workflows plugin and scopes `@powerhousedao/switchboard/plugins/mcp` to `verbs: ["dev"]`, so `ph run switchboard` (`run` and `serve`) does not mount `/mcp` even if `MCP_ENABLED` is unset, while `ph vetra` (`dev`) keeps `/mcp` for `reactor-mcp`. `MCP_ENABLED=false` and `PH_WORKFLOWS_ENABLED=false` stay in `.env.example` as second guards. Connect sync keeps working without per-model subgraphs because `GET /d/<drive>` and `/graphql/r` always stay on.

2. Create the billing key (see [Create and store the billing key](#create-and-store-the-billing-key)):

   ```sh
   node scripts/billing-signer-key.mjs
   ```

3. Build the package and start Switchboard. Production mode loads subgraphs, processors, and models from `dist/`:

   ```sh
   bun run build
   bunx ph-cli run switchboard
   ```

   Without a fresh build, Switchboard logs that `billing-api` was declared in `powerhouse.manifest.json` but not loaded, and Billing reports the API as unavailable.

4. Verify the host before sharing its URL:

   | Check                                                                                                  | Expected result                    |
   | ------------------------------------------------------------------------------------------------------ | ---------------------------------- |
   | Startup log contains `composition: … billing-deny-package-subgraphs`                                   | The add-on guard plugin is active. |
   | Startup log contains `Billing: not serving subgraphs of @powerhousedao/invoice or named invoice-addon` | The stock add-on is blocked.       |
   | `curl -s localhost:7292/ready`                                                                         | `OK`                               |
   | Anonymous `POST /graphql`                                                                              | HTTP `401`                         |
   | `POST /graphql/invoice-addon`                                                                          | HTTP `404`                         |
   | `POST /graphql/invoice`                                                                                | HTTP `404`                         |
   | Anonymous `GET /d/<drive-id>`                                                                          | HTTP `404` `Drive not found`       |
   | `mutation { Invoice_processGnosisPayment }` on `/graphql` with a valid bearer                          | `Cannot query field`               |
   | Startup log has no `Workflow runtime started`                                                          | Workflows are off.                 |

5. Serve Switchboard behind TLS, either with `config.switchboard.server.https` in `hosts/switchboard/host.js` or with a reverse proxy. Connect sends a Renown bearer token to this origin. Start Switchboard with `NODE_ENV=production`: otherwise Apollo adds `extensions.stacktrace` to errors (see `billing/API.md`).

6. Keep the reactor configuration that decision repair relies on:

   - Leave `signatureVerification` at its default `enforce`. Billing sends one invoice action id per decision, derived from its transition id; the reactor refuses a repeated action id (`DUPLICATE_ACTION`), so at most one copy can apply.
   - Run `billing-api` in the same process as the organization's only reactor. Clearing a held decision relies on the in-memory job queue and job status in that process.

## Keep production identities separate

In production, keep three identities apart (ADR 0010):

- **Host operators (`ADMINS`).** Wallet addresses listed in `ADMINS` bypass every document permission check on the Switchboard and can read or write any document through `/graphql/r`. They can bootstrap an unconfigured organization. Keep `ADMINS` to server operators and never add them as Billing members.
- **Billing administrators.** Members in the organization's directory with the `admin` role. Use a different wallet from `ADMINS`. Inside `billing-api`, the `admin` role alone grants no access to invoices. A wallet that is also in `ADMINS` bypasses document permissions and can read every published invoice through `/graphql/r`.
- **Switchboard signing identity.** The Switchboard's own key signs invoice actions and non-bootstrap workspace actions. Run the organization Switchboard with a dedicated service identity, never a person's `ph login`. If someone runs `ph login` on the host, that identity carries their wallet address, so every finance action shows that person as signer. In addition, `billing-api` repair checks evidence as the contributor and refuses the host key and the billing key, but subgraphs cannot inspect the host's own Renown user address. Keep the host's `ph login` identity and `ADMINS` addresses out of the Billing directory.

Local testing may use one identity for both host operator and Billing administrator.

## Create and store the billing key

`billing-api` signs each organization's `BOOTSTRAP`, `RETIRE_WORKSPACE` and `REANCHOR_WORKSPACE` operations with a dedicated P-256 `did:key` key pair, the **billing key** (ADR 0011, ADR 0019). The `BillingIndex` processor counts only operations with a valid v2 signature from the billing key or from a did listed in `BILLING_SIGNER_PREVIOUS_DIDS`. A listed earlier key counts only for what it anchored at or before the cutoff you record for it, so it never sets up a new organization (see [Rotate the billing key](#rotate-the-billing-key)). Before trusting a candidate workspace, `billing-api` checks the document itself:

- Document type is `billing/workspace`, `organization` is set, `appDriveId` matches the requested drive, `ledgerDriveId` matches the index row, and `retired` is false.
- Both the Billing workspace and the ledger drive are protected (`protected === true`), have no owner (`ownerAddress === null`), and have zero document or operation grants.
- The Billing workspace's only incoming relationship is a `child` edge from that ledger drive, and the ledger drive has no incoming relationship. Billing inspects incoming relationships of every type; any other type, or a list too long for one page, fails the check.

Billing serves only the document recorded for the drive in `billing_workspace_bindings`. A successful setup claims the drive before replying, even during processor lag. A racing setup that loses retires its own document. The binding survives retirement, deletion, key changes and index rebuilds. It never authorizes a document on its own. If the bound document fails verification, Billing stops. An earlier ordinal, a repaired relationship or a re-anchor cannot switch the drive to a different document.

### Upgrade or recover workspace bindings

Use this procedure **before reopening any existing deployment after upgrading to 31e**, and after a crash between setup and binding. Earlier versions did not record which document they served. Even a single remaining candidate needs independent confirmation. Never bootstrap an existing drive, clear its binding, select the first row or re-anchor to resolve a conflict.

1. Block client traffic, setup and sync on every replica. Stop the replicas and take matching backups of both databases, attachments and key configuration. Preserve the rotation record. If the read-model store was lost, restore a verified matching backup first. Configuration alone loses reinstatement windows, dropped keys and bindings. Without the record, keep traffic off until the records can be recovered independently. Never remove a reinstatement setting just to make the key load.
2. With only operator access, run one upgraded replica with the intended keys and [rebuild the index](#rebuild-the-billing-index) from zero. The old tables could omit repeated signatures and unsigned attempts. Check processor status and catch-up against the stopped reactor history. Stop the replica again before changing any binding. Check **every** known app drive against your independent inventory, including drives missing from these read-model queries.

   ```sql
   select app_drive_id, workspace_document_id
   from hzhdbquwts.billing_workspace_bindings order by app_drive_id;

   select workspace_document_id, ordinal, app_drive_id, ledger_drive_id,
          signer_did, configures
   from hzhdbquwts.billing_candidates
   order by workspace_document_id, ordinal;

   select workspace_document_id, ordinal, app_drive_id, ledger_drive_id, signer_did
   from hzhdbquwts.billing_reanchors order by workspace_document_id, ordinal;

   select did, cutoff_ordinal from hzhdbquwts.billing_index_signer_cutoff;
   select did, from_ordinal, until_ordinal from hzhdbquwts.billing_index_signer_reinstated;
   ```

3. Match the original app drive, workspace and ledger ids to a trusted pre-incident backup or contemporaneous setup records. Verify the original directory, ledger contents, permissions and relationships. For an interrupted first setup verify the operator's creation and successful dispatch records. Names, timestamps, current state, a signature, and the re-anchor prompt alone cannot establish identity. If the old release switched from W2 to W1 after W1's refused setup, verify W2 from **before** the switch, even if W1 has since been re-anchored. Investigate access, grants and writes on both documents. Preserve evidence and reconcile exposure before reopening.
4. For each original workspace check its **first** `configures = true` row across all drives. False means the input could not configure an empty v1 document. Null means the rebuild is incomplete. An empty signer is unverified. Confirm the original row's signer, ordinal and drive pair against the rotation history and the reactor operations. Require a legitimate in-window signature and current trust through that setup or an independently verified later re-anchor for the same pair. A reinstatement window excludes its start and includes its end. Investigate repeated attempts and any retirement, deletion or unauthorized change before proceeding. If the only issue is a dropped key, restore its listing at the recorded safe cutoff and repeat verification. Never raise a cutoff to make the row count.
5. For a **missing** binding only, with all replicas stopped, insert the independently verified pair into the read-model database using bound parameters (`$1` app drive id, `$2` workspace id). Require exactly one returned row. A conflict is a stop condition. Never overwrite an existing binding.

   ```sql
   insert into hzhdbquwts.billing_workspace_bindings (app_drive_id, workspace_document_id)
   values ($1, $2) returning app_drive_id, workspace_document_id;
   ```

6. Start the upgraded replicas together under operator-only access. Verify the binding, original organization, ledger, administrator and access on each drive, then re-enable traffic. If evidence is insufficient, records conflict or the original is retired, deleted or corrupted, keep that drive offline. Restore matching known-good backups in isolation, account for subsequent legitimate changes and repeat verification. If recovery is impossible, preserve the incident records and provision a **new app drive** for any separately approved replacement organization. Never repurpose the old drive or transplant a rival's data.

### Create the billing key

For local use, run:

```sh
node scripts/billing-signer-key.mjs
```

The script writes `BILLING_SIGNER_PRIVATE_KEY` to `.env` (by writing a new mode-600 file and renaming it over `.env`) only when the variable is absent or empty, and prints only the key's did. For production, run the script on a trusted machine and move the value into your secret store. Never reuse the Switchboard host key (`PH_RENOWN_PRIVATE_KEY` or `.ph/.keypair.json`).

### Store the billing key

Provide the key to the Switchboard process through one of these variables:

| Variable                       | Meaning                                                                                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BILLING_SIGNER_PRIVATE_KEY`   | JSON key pair from your secret store. Wins over the key file.                                                                                                                                                            |
| `BILLING_SIGNER_KEYPAIR`       | Path to a key file, relative to the working directory. Default `.billing/signer-keypair.json`. On Unix it must be mode `600`, and the path must stay outside `.ph/`.                                                     |
| `BILLING_SIGNER_PREVIOUS_DIDS` | Comma-separated earlier billing keys, each `did@<cutoff>`. Leave empty unless you rotated keys. A key counts only for what it anchored at or before its cutoff; a missing cutoff adds no trust beyond the stored record. |
| `BILLING_SIGNER_REINSTATE`     | `did@<from>`. Only to make a rotated-out key current again (see [Reinstate a rotated-out key](#reinstate-a-rotated-out-key)). Leave unset otherwise.                                                                     |

At load time, Switchboard checks that the key signs and verifies a probe action and that its did differs from the Switchboard host key did recorded by `BillingIndex`. Loader failures report a code (`SIGNER_MISSING`, `SIGNER_INVALID`, `SIGNER_IS_HOST_KEY`, `SIGNER_PATH_UNSAFE`, or `SIGNER_FILE_MODE`) and never print key material. If Switchboard reports no host key (`module.host?.key` is undefined), `BillingIndex` does not load the billing key, trusts no keys, and logs `SIGNER_MISSING (HOST_KEY_UNKNOWN)`.

### Handle a missing billing key

If Switchboard starts without a usable billing key or without reporting its own host key, `BillingIndex` logs `[billing-index] SIGNER_MISSING (<code>)` (including `HOST_KEY_UNKNOWN` when the host reports no key), `billing-api` answers `UNAVAILABLE` ("Billing isn't fully set up here. Ask whoever looks after your workspace."), and nobody can bootstrap or open workspaces. Before `BillingIndex` has set up its tables (first start, or while it is rebuilt), `billing-api` answers `UNAVAILABLE` ("The billing workspace index is not ready yet. Try again shortly.") instead: that passes by itself.

Set the billing key (or restore the host key) and restart Switchboard. `BillingIndex` still records validly v2-signed `BOOTSTRAP` and `RETIRE_WORKSPACE` operations while no key is trusted and evaluates trust at query time, so no replay is needed once the key is restored.

### Back up the billing key

Back up the billing key pair in your secret store and record its did alongside the backup. Losing the billing key takes every organization on the Switchboard down (`UNAVAILABLE`) and stops new bootstraps. `BillingIndex` loads the current billing key before reading `BILLING_SIGNER_PREVIOUS_DIDS`, so without a usable current key it trusts no keys and `billing-api` answers `UNAVAILABLE` for every organization.

Existing organizations come back only after you generate and install a new billing key, add the lost key to `BILLING_SIGNER_PREVIOUS_DIDS` with its cutoff (`did@<cutoff>`, read as in [Rotate the billing key](#rotate-the-billing-key)), and restart Switchboard. Then [re-anchor every organization](#re-anchor-an-organization) so you can drop the lost did. If the lost key may have reached someone else, follow [Respond to a billing key leak](#respond-to-a-billing-key-leak) instead.

### Rotate the billing key

The old key keeps vouching only for what it anchored at or before its **cutoff**: the last ordinal of the reactor's operation index when the old key stopped signing. You read that number and record it; `BillingIndex` never computes, raises or deletes a cutoff (ADR 0019).

**Read-model SQL.** `BillingIndex` keeps its tables in the read-model database, in the schema `hzhdbquwts`. Switchboard names a processor's schema by hashing its namespace, `BillingIndex` (`hashNamespace` in `@powerhousedao/shared/processors`). Every `BillingIndex` query in this runbook uses that schema. The reactor's own tables, such as `operation_index_operations`, are in the reactor store.

**Precondition:** every Switchboard replica uses one reactor store, and no operation is still on its way from another reactor. Ordinals are per store: an operation that arrives by sync after you read the cutoff gets a higher ordinal, even if the old key signed it earlier. If replicas keep separate reactor stores, drain sync between them before step 3. Only then can a cutoff be too low; see [Correct a cutoff that is too low](#correct-a-cutoff-that-is-too-low-separate-reactor-stores-only).

1. Record the current key's did. If `.env` holds the key, `node scripts/billing-signer-key.mjs` prints its did without changing the file.
2. Generate a new key pair. Do not install it yet. If you use `node scripts/billing-signer-key.mjs` with `.env`, keep the old value somewhere safe, then clear `BILLING_SIGNER_PRIVATE_KEY` (empty its value or remove the line) before rerunning the script, because it refuses to overwrite an existing value.
3. **Stop every Switchboard replica,** so nothing signs with the old key any more. Then read the cutoff from the reactor store (`PH_REACTOR_DATABASE_URL`, or `PH_SWITCHBOARD_DATABASE_URL`; the reactor's own schema, `public` by default):

   ```sql
   select coalesce(max(ordinal), 0) as cutoff from operation_index_operations;
   ```

   `operation_index_operations.ordinal` is the number the reactor assigns as it stores each operation; `BillingIndex` sees the same number for every operation it indexes. It comes from the operation store, so it does not depend on how far `BillingIndex` has processed: an organization set up before the cutoff counts even if the index reaches it later.

   In the same session, record the database's time as the **stop time**, and keep it with the cutoff. You need it only to [correct a cutoff](#correct-a-cutoff-that-is-too-low-separate-reactor-stores-only):

   ```sql
   select now() as stopped_at;
   ```

4. Install the new key in `BILLING_SIGNER_PRIVATE_KEY` (or your key file) and add the old key to `BILLING_SIGNER_PREVIOUS_DIDS` as `<old did>@<cutoff>`, for example `did:key:z6Mk…@48213`. Keep any earlier entries with their own cutoffs.
5. Start every replica. New organizations bootstrap with the new key, and the reader sweep moves billing-managed `READ` rows from the old did to the new did. The old key never sets up a new organization: `BillingIndex` ignores any `BOOTSTRAP` or re-anchor it signs with an ordinal above its cutoff.
6. [Re-anchor every organization](#re-anchor-an-organization) to the new key.
7. Check that every organization still opens in Billing. If one an earlier key set up is unavailable, find its `BOOTSTRAP` ordinal (the SQL in [Respond to a billing key leak](#respond-to-a-billing-key-leak), step 3).
   - With one reactor store and the cutoff read as in step 3, a `BOOTSTRAP` by the old key above its cutoff was stored after every replica stopped. So the old key's holder signed it after the rotation. Treat it as a forgery and follow [Respond to a billing key leak](#respond-to-a-billing-key-leak). **Never raise the cutoff for it.**
   - A raise is global: the key then anchors everything it signed up to the new cutoff, on every app drive.
   - The organization's name, admin and dates prove nothing, because the signer chose them. That includes `bootstrappedAt`. Do not raise a cutoff because someone asks you to.
   - Only with separate reactor stores can such a `BOOTSTRAP` be genuine. Then follow [Correct a cutoff that is too low](#correct-a-cutoff-that-is-too-low-separate-reactor-stores-only).
8. Remove the old key from `BILLING_SIGNER_PREVIOUS_DIDS` once both checks below pass, and restart every replica.

**Restart every replica together.** If several Switchboard replicas share the read-model store, stop them all, give each the same `BILLING_SIGNER_PRIVATE_KEY` (or key file) and the same `BILLING_SIGNER_PREVIOUS_DIDS`, then start them. Do not roll the change one replica at a time. `BillingIndex` keeps one trusted-signer table and the current key in the shared store, written by the last replica that started with a valid configuration. A replica whose own trusted set or current key differs refuses every organization with `UNAVAILABLE` ("Billing isn't fully set up here. Ask whoever looks after your workspace.") until all replicas run the same key configuration. A replica that starts with a key already recorded as rotated out logs `[billing-index] SIGNER_ROTATED_OUT: <did>`, trusts nothing and changes nothing in the shared store: fix its configuration.

A missing or invalid cutoff logs `SIGNER_CUTOFF_MISSING`. A dropped key logs `SIGNER_DROPPED` when first recorded. Both prevent accidental reuse as current. A null cutoff gives no initial trust, but **does not freeze the number at zero**. PostgreSQL `least` skips null, so the first later valid `did@N` supplies the initial cutoff. Audit all its rows through N against the original stop record before supplying it. Use `did@0` to lock out the initial interval permanently. A numeric cutoff can only fall. Omitting the number later leaves stored numeric trust intact and closes any open reinstatement at its start. Removing the did from the list disables its anchors.

Keep an old did in `BILLING_SIGNER_PREVIOUS_DIDS` for two reasons:

- **Permission rows.** Keep the old did listed until you verify that all its billing-managed `READ` rows have been rewritten or revoked. A sweep with `legacy: 0` only describes rows processed in that pass. The sweep skips recently verified documents and may defer work or encounter errors. To verify, run this as a host operator for the app drive, the ledger drive and each published invoice, and check that no `permissions[].grantedBy` equals the old did:

  ```graphql
  query LegacyRows($doc: String!) {
    documentAccess(documentIdOrSlug: $doc) {
      documentId
      permissions {
        userAddress
        permission
        grantedBy
      }
    }
  }
  ```

  Compare `grantedBy` with the old did in lowercase. If rows remain, keep the did listed, let more sweeps run, and recheck.

- **Workspace trust.** Keep the old did listed until you have re-anchored every organization that key set up. Removing it hides any organization you have not re-anchored (Billing answers `UNAVAILABLE`). An organization that is never re-anchored keeps working while the old did stays listed with its cutoff. To bring a hidden one back, list the did again with the same cutoff, restart, and re-anchor it.

#### Correct a cutoff that is too low (separate reactor stores only)

With one reactor store, never raise a cutoff (step 7). With separate stores, an operation the old key signed before the rotation can reach the store you read the cutoff from only later, by sync, with a higher ordinal. Raise a cutoff only for such an operation, and only like this:

1. Stop every replica.
2. Find the operation in every reactor store. In each store, read the time that store's database wrote it, never Billing's `bootstrappedAt` or the signed `at`:

   ```sql
   select ordinal, "opId", "writeTimestampUtcMs"
   from operation_index_operations
   where "documentId" = '<workspace id>'
     and action->>'type' = 'BOOTSTRAP'
   order by ordinal;
   ```

   Go on only if, in the store that wrote it first, `writeTimestampUtcMs` is before the stop time you recorded at the rotation (step 3). Otherwise it was signed after the rotation: treat it as a forgery. The database clocks must agree; if you are not sure, do not raise.

3. A raise is global. The key can then anchor eligible rows up to the new cutoff on every app drive. Audit refused attempts too. So list every such row between the old and the new cutoff first:

   ```sql
   select 'bootstrap' as kind, workspace_document_id, app_drive_id, ordinal
   from hzhdbquwts.billing_candidates
   where signer_did = '<old did>' and ordinal > <old cutoff> and ordinal <= <new cutoff>
   union all
   select 're-anchor', workspace_document_id, app_drive_id, ordinal
   from hzhdbquwts.billing_reanchors
   where signer_did = '<old did>' and ordinal > <old cutoff> and ordinal <= <new cutoff>
   order by ordinal;
   ```

   Run the check in step 2 for every row. If any row fails it, or is not an organization you know, do not raise.

4. Raise the cutoff by hand in the read-model store, and set the same `<old did>@<new cutoff>` in `BILLING_SIGNER_PREVIOUS_DIDS` on every replica:

   ```sql
   update hzhdbquwts.billing_index_signer_cutoff
   set cutoff_ordinal = <new cutoff>
   where did = '<old did>' and cutoff_ordinal = <old cutoff>;
   ```

5. Start every replica together, then [re-anchor](#re-anchor-an-organization) the organization.

#### Upgrade a deployment that already lists earlier keys

Before this version, a did in `BILLING_SIGNER_PREVIOUS_DIDS` was trusted without limit (ADR 0011). After the upgrade, an entry without `@<cutoff>` counts for nothing, so record one for each listed did before you restart:

1. Read the cutoff you would have recorded at the original rotation, if you have it. Otherwise read the operation index head now (step 3 above).
2. List every workspace that did anchored, and compare the rows with the organizations you know. Any row you cannot match is a possible forgery: it counts if its `ordinal` is at or below the cutoff you record.

   ```sql
   select 'bootstrap' as kind, workspace_document_id, app_drive_id, ordinal
   from hzhdbquwts.billing_candidates where signer_did = '<old did>'
   union all
   select 're-anchor', workspace_document_id, app_drive_id, ordinal
   from hzhdbquwts.billing_reanchors where signer_did = '<old did>'
   order by ordinal;
   ```

3. Choose a cutoff below the first row you cannot match, delete any hostile workspace document as a host operator, and record `<old did>@<cutoff>`. Then restart every replica together.

#### Re-anchor an organization

As a host operator listed in `ADMINS`, call this mutation on `/graphql/billing-api` (or `/graphql`) for an organization's app drive. Run it first without `workspaceId`:

```graphql
mutation Reanchor($driveId: String!, $workspaceId: String) {
  billingReanchorWorkspace(
    driveId: $driveId
    input: { name: "Acme", workspaceId: $workspaceId }
  ) {
    workspace {
      phase
    }
  }
}
```

It writes nothing and answers `INVALID_INPUT` on `workspaceId`. It shows the bound id and recorded attempts, including refusals. Verify the original workspace and ledger independently using [the binding procedure](#upgrade-or-recover-workspace-bindings). Check the configuring operation and its trust window. Stop on any unexplained row or mismatch. Only then repeat with the verified `workspaceId`.

Only a listed host operator can re-anchor a verified, bound workspace. The organization name guards against typos. A workspace already anchored to the current key needs no change. An unbound eligible organization or an unverifiable binding returns `UNAVAILABLE`. Resolve the binding first. A drive with no organization returns `INVALID_STATE`.

Re-anchor only drives whose organization you know. Never re-anchor a drive just because someone asks you to, and never for a drive that Billing shows as unconfigured.

Check the result in the read-model database before you drop the old did. For each organization that needed a re-anchor, confirm the new did signed a row after the configuring operation for the same workspace, app drive and ledger, within its trusted window. A refused attempt can also appear here. Verify the operation and current trust before dropping the old did.

```sql
select workspace_document_id, app_drive_id, ledger_drive_id, ordinal
from hzhdbquwts.billing_reanchors
where signer_did = '<new did>'
order by ordinal;
```

A workspace the new key bootstrapped needs no re-anchor and has no row here.

**Never bootstrap a drive that had an organization.** If Billing shows **Bootstrap** for a drive whose organization was set up with an earlier key, do not bootstrap it: that key's cutoff is missing, or the key is no longer listed. List the key again with its recorded cutoff, restart, and re-anchor. If its `BOOTSTRAP` is above that cutoff, follow step 7 of [Rotate the billing key](#rotate-the-billing-key): with one reactor store, it is a forgery.

#### Reinstate a rotated-out key

A reinstatement needs the saved rotation record. A fresh store will refuse it. Restore the matching backup before starting. Prefer rotating to a fresh key. Reinstate an earlier key only if it was never leaked, for example after rolling back to a backup that only has the old key.

1. Stop every replica and read the operation index head as in step 3 above. That number is `<from>`.
2. Set the old key as `BILLING_SIGNER_PRIVATE_KEY`, add the key you are leaving to `BILLING_SIGNER_PREVIOUS_DIDS` with its cutoff (the same `<from>`), and set `BILLING_SIGNER_REINSTATE=<old did>@<from>`.
3. Start every replica. The old key anchors again only what it signs after `<from>`. Its earlier cutoff stays, so nothing it signed between that cutoff and `<from>` ever counts, also after you rotate it out again.

`BillingIndex` refuses the reinstatement, logs `SIGNER_ROTATED_OUT` and trusts nothing if `BILLING_SIGNER_REINSTATE` names another key, if `<from>` is below an ordinal that key was already trusted up to, or if the index already holds a row that key signed above `<from>`. Keep `BILLING_SIGNER_REINSTATE` set while the key is current. When you rotate it out again, record its new cutoff as usual and re-anchor its organizations to the new key.

#### Recover after a replica started with the wrong key

`BillingIndex` cannot tell a wrong key from a new one. If one replica starts with a key the index has never recorded, for example a wrong key file or a regenerated secret, that key becomes current. The real current key is recorded as dropped (`SIGNER_DROPPED: <did>` in that replica's log) and anchors nothing. Every replica with the real key then refuses (`SIGNER_ROTATED_OUT`). Billing answers `UNAVAILABLE`, and the wrong replica cannot verify the bound workspaces. Do not bootstrap any of them. If you meant to rotate to that key, you only forgot to list the old one: list it with its cutoff as in step 4 of [Rotate the billing key](#rotate-the-billing-key) and restart every replica; the index takes a cutoff for a key recorded without one. Otherwise, recover the real key:

1. Stop every replica, and fix the wrong replica's key configuration.
2. Read the operation index head as in step 3 of [Rotate the billing key](#rotate-the-billing-key). That number is `<head>`.
3. Check that the real key has no cutoff, which is what the wrong start recorded:

   ```sql
   select did, cutoff_ordinal from hzhdbquwts.billing_index_signer_cutoff;
   select did, from_ordinal, until_ordinal from hzhdbquwts.billing_index_signer_reinstated;
   ```

   Go on only if the real key's `cutoff_ordinal` is empty (null) and it has no reinstatement rows. Otherwise ask for help: this recovery does not fit.

4. Give the real key back what it anchored as the current key, by hand:

   ```sql
   update hzhdbquwts.billing_index_signer_cutoff
   set cutoff_ordinal = <head>
   where did = '<real did>' and cutoff_ordinal is null;
   ```

   This is not a raise: the real key was current up to `<head>`, so it already anchored everything up to it.

5. Start every replica together with the real key, the same `BILLING_SIGNER_PREVIOUS_DIDS` as before, and `BILLING_SIGNER_REINSTATE=<real did>@<head>`. Keep `BILLING_SIGNER_REINSTATE` set while this key is current. The wrong key is recorded as dropped and anchors nothing.
6. Check that every organization opens again.

### Respond to a billing key leak

1. Rotate the billing key at once and destroy every copy of the leaked key.
2. Assess exposure while the leaked did stays in `BILLING_SIGNER_PREVIOUS_DIDS`:
   - Before 31e a refused setup or a candidate whose host checks later passed could displace an existing organization. Check historical access even on drives that open normally today. The shared binding now prevents a signed rival from replacing a served workspace. A billing key alone grants no host access to the original protected documents.
   - Once rotated out, the leaked key **cannot** set up a new organization either: `BillingIndex` ignores every `BOOTSTRAP` and re-anchor it signs with an ordinal above its cutoff (ADR 0019).
   - Before its cutoff a leaked key could sign attempts and re-anchors. Treat any unexpected candidate as hostile. A valid unbound candidate can block first setup. After independent confirmation that the drive never had an organization, archive the evidence, remove only confirmed hostile documents as a host operator and verify the index has caught up before starting setup.
   - The audit includes refused attempts. A re-anchor can count only after the actual configuring row. Check every row against the binding and the recorded windows.
3. List every indexed anchor attempt the leaked did signed in the read-model database (schema `hzhdbquwts`), with the signer of the `BOOTSTRAP` each re-anchor vouches for. Rows with an `ordinal` above the did's recorded cutoff (`select cutoff_ordinal from hzhdbquwts.billing_index_signer_cutoff where did = '<leaked did>'`) count for nothing:

   ```sql
   select 'bootstrap' as kind, c.workspace_document_id, c.app_drive_id,
          c.ordinal, c.signer_did as bootstrap_signer
   from hzhdbquwts.billing_candidates c
   where c.signer_did = '<leaked did>'
   union all
   select 're-anchor', r.workspace_document_id, r.app_drive_id,
          r.ordinal, b.signer_did
   from hzhdbquwts.billing_reanchors r
   left join hzhdbquwts.billing_candidates b
     on b.workspace_document_id = r.workspace_document_id
    and b.app_drive_id = r.app_drive_id
    and b.ledger_drive_id = r.ledger_drive_id
    and b.ordinal < r.ordinal
   where r.signer_did = '<leaked did>'
   order by ordinal;
   ```

   A re-anchor row without a `bootstrap_signer` vouches for nothing.

4. Compare the rows with the organizations you bootstrapped. Delete any hostile workspace document as a host operator. Its rows leave `BillingIndex` when the deletion operation arrives.
5. **If the key leaked at an unknown earlier time,** lower its cutoff in `BILLING_SIGNER_PREVIOUS_DIDS` to the last ordinal you know was safe (below the first row you cannot match), and restart every replica together. Do this before you re-anchor: a re-anchor keeps a workspace for good, also a forgery you did not spot. `BillingIndex` lowers the recorded cutoff; it never raises it again. An organization of yours that the leaked key set up above the new cutoff then becomes unavailable. Do not bootstrap its drive again, and do not raise the cutoff for it.
6. [Re-anchor every organization](#re-anchor-an-organization) you run to the new key. Confirm each workspace id against the organizations you know.
7. Remove the leaked did from `BILLING_SIGNER_PREVIOUS_DIDS` and restart every replica. From then on the leaked key counts for nothing.

### Rebuild the billing index

Rebuild only the operation-derived rows through inspection. Preserve the rest of the read-model database.

1. Temporarily set both `INSPECTION_ENABLED=true` and `INSPECTION_ADMIN_ENABLED=true` and restart Switchboard. `reactor-api` mounts the `inspection-admin` subgraph only when `INSPECTION_ENABLED` is also `true`.
2. As a host operator listed in `ADMINS`, query `inspection` on `/graphql/inspection` (or `/graphql`) to find a `BillingIndex` processor id:

   ```graphql
   query Processors {
     inspection {
       processors {
         processorId
         factoryId
         driveId
         status
         lastOrdinal
       }
     }
   }
   ```

   To match by class name (`"BillingIndex"`), query `inspection { processorTiming { processors { processorId name factoryId driveId phase lastOrdinal } } }`.

3. Call `inspectionRerunProcessor` on `/graphql/inspection-admin` (or `/graphql`) with named arguments. The GraphQL schema requires `fromOrdinal`, even though `clear: true` clears the processor and every processor sharing the `BillingIndex` namespace and replays them from their floor:

   ```graphql
   mutation RerunBillingIndex($id: String!) {
     inspectionRerunProcessor(processorId: $id, clear: true, fromOrdinal: 0)
   }
   ```

   `clear: true` retains workspace bindings, trust and rotation records. Never drop the store to rebuild. A missing bound row during replay can present as an index catching up. If it persists after catch-up, check the original id, key listing, cutoff and windows, then follow [binding recovery](#upgrade-or-recover-workspace-bindings).

4. Query `inspection { processors { processorId status lastOrdinal lastError } }` to confirm catch-up. If any other `BillingIndex` processor sharing the `BillingIndex` namespace entered an error state, call `inspectionRetryProcessor(processorId: $id)` on `/graphql/inspection-admin`.
5. Set both `INSPECTION_ENABLED=false` and `INSPECTION_ADMIN_ENABLED=false` (or unset `INSPECTION_ADMIN_ENABLED`) and restart Switchboard.

## Bootstrap the first administrator

1. A host operator signs in to Connect with Renown using a wallet listed in `ADMINS`, adds the organization's app drive (`https://<host>/d/<drive-slug>`), and opens it in Billing.
2. While no organization is configured, `billingWorkspace` returns `phase: "unconfigured"` and `me.canBootstrap: true` only for a host operator. Billing shows **Bootstrap**.
3. Enter the organization name and the first Billing administrator, using a different wallet from `ADMINS` in production. Bootstrap creates a protected, ownerless ledger drive and a protected, ownerless `billing/workspace` document inside it, with no relationship to the app drive.
4. Give the first administrator the app-drive URL. Billing grants them `READ` during bootstrap. No manual grant is needed.
5. The Billing administrator opens **Settings > People and access**, adds members with their roles (`admin`, `contributor`, `reviewer`, `payments`), and activates the organization. Activation requires all four roles to be assigned and requires each contributor to have a different reviewer and a different payment operator.

## Manage access, policies, and directory history

### Access model

`billing-api` manages `READ` on the app drive and on individual invoices. It never grants `WRITE` or `ADMIN`.

| Document                                                                                           | Protection                                                                      | Owner         | Grants                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App drive                                                                                          | Protected (`DEFAULT_PROTECTION=true` or explicit; not checked by `billing-api`) | Host operator | Billing grants members `READ` automatically. Keep the drive empty.                                                                                                                                                                |
| Ledger drive                                                                                       | Explicit `true` before creation                                                 | None          | None. No parent and no link to the app drive.                                                                                                                                                                                     |
| Billing workspace                                                                                  | Explicit `true` before creation                                                 | None          | None. Only `child` parent is the ledger drive.                                                                                                                                                                                    |
| Published invoice (`PUBLISHING` with evidence)                                                     | Explicit `true` before creation                                                 | None          | Contributor only, while they hold the `contributor` role and app-drive `READ`, so the evidence check runs as them. Removed before `ABANDON_SUBMISSION`.                                                                           |
| Published invoice (`ISSUED`, not replaced)                                                         | Explicit `true`                                                                 | None          | Owner plus every reviewer except the owner. While a correction is `ISSUED`, every reviewer except the owner also holds `READ` on every earlier version in that correction chain (ADR 0007).                                       |
| Published invoice (`ACCEPTED`, `PAYMENTSCHEDULED`, `PAYMENTSENT`, `PAYMENTISSUE`, `PAYMENTCLOSED`) | Explicit `true`                                                                 | None          | Owner plus every payment operator except the owner, plus any reviewer who personally decided that version while they still hold the `reviewer` role (ADR 0004, ADR 0006).                                                         |
| Published invoice (`REJECTED`, `PAYMENTRECEIVED`, or replaced)                                     | Explicit `true`                                                                 | None          | Owner (including former members, ADR 0008), plus any reviewer who personally decided that version while they still hold the `reviewer` role (ADR 0006), plus reviewers if a newer correction in the chain is `ISSUED` (ADR 0007). |
| `ABANDONED` claim or orphan document                                                               | Explicit `true`                                                                 | None          | None.                                                                                                                                                                                                                             |

Administrators by role alone receive no invoice `READ` grants. Host operators in `ADMINS` bypass every document check on the Switchboard.

### Manage host permissions

[ADR 0014](docs/adr/0014-app-drive-read-follows-membership.md) replaces manual member grants. Bootstrap gives the first administrator access. Every directory save grants app-drive `READ` to all current members, even before activation. Share the app-drive URL with them. For an existing directory, save it again or wait for the background sweep. If the billing index has not listed the new workspace when bootstrap finishes, the first administrator gets access from the next sweep (within `BILLING_READER_SWEEP_MS`) instead. That way a losing concurrent bootstrap never grants its administrator.

- Keep the app drive empty. Readers can see its metadata, read child documents and sync its collection. Never link the ledger or workspace to it. Never grant members `WRITE` or `ADMIN`.
- `billing-api` checks this. While the app drive holds any document (any `child` edge), it refuses setup and any directory save that adds a member with `INVALID_STATE`: "This drive holds documents, and every Billing member could read them. Move the documents out of this drive, then start setup again." for setup, and "…so Billing cannot add anyone. Ask whoever looks after your workspace to move the documents out of this drive, then try again." for a save. Removals and role changes still work. Billing grants no app-drive `READ` on such a drive, still revokes rows of removed members, and the sweep reports it as `notEmpty` and logs `APP_DRIVE_NOT_EMPTY: app drive <id> holds documents`. To fix it, move the documents to another drive. Then save the directory again or wait for the next sweep. Members who already had `READ` keep it and can read what was in the drive, so check what they could have seen.
- Keep the app drive protected. `billing-api` checks `assertCanRead` on the app drive, but it never checks whether the app drive itself is protected. If `DEFAULT_PROTECTION` is unset or `false` and the app drive has no explicit protection row, any authenticated wallet passes `assertCanRead`, learns the organization's `phase`, and revoking a removed member's app-drive `READ` grant has no effect. Keep `DEFAULT_PROTECTION=true`, or set explicit protection with `setDocumentProtection(documentIdOrSlug: $drive, protected: true)` on `/graphql/auth` (or `/graphql`). Check protection as a host operator:

  ```graphql
  query CheckAppDriveProtection($drive: String!) {
    documentProtection(documentIdOrSlug: $drive) {
      documentId
      protected
      ownerAddress
    }
  }
  ```

  Confirm that `protected` is `true`.

- Inspect `documentAccess` as a host operator. Billing marks its rows with the billing key's DID in `grantedBy`. It also recognizes previous trusted keys. It leaves manual rows alone. Avoid manual grants on invoices and concurrent edits to the same permission row. Powerhouse 6.3 cannot make a grant or revoke conditional on the granter. Billing checks again just before writing, but a manual edit during the final database call can still be overwritten or deleted.
- A signed-in person without a Billing role can use **Drafts** and **Settings > Private workspace** on a readable drive. If Switchboard returns 404, Connect blocks that drive before Billing loads. For private work, create a local drive in standalone Connect and choose **Billing** as the drive app.

### Revocations and permission cache

Remove members in **Settings > People and access**. Deleting a grant alone does not end membership. A directory save or sweep restores missing member grants. Check for manual access after removal. Revoke any manual row with `revokeDocumentPermission` and check for inherited access and host privileges.

Former members keep their own published invoices (ADR 0008). With the trusted Billing endpoint and canonical app-drive id they can read those invoices, confirm receipt and report a payment problem. They cannot submit or see other organization data. Drive discovery and slug lookup still require drive access.

`billing-api` removes its app-drive and invoice `READ` grants before dispatching the workspace change that ends them. If removal fails, the command answers `UNAVAILABLE` and writes nothing to the workspace. If a post-write revocation fails, the command also answers `UNAVAILABLE`, and the reader sweep retries automatically. It also repairs missed grants after a crash or a failed grant.

A directory save or bootstrap that arrives while this process's reader sweep is working on the same drive answers `UNAVAILABLE` at once: "Billing is checking access to this drive right now. Try again in a minute." Nothing is written, so retrying is safe. The app drive is outside `sweepBudget`, so the sweep always finishes its second check of the drive and revokes a member removed on another replica during the pass.

In a multi-replica deployment, Switchboard caches document permissions for 30 s by default (`DOCUMENT_PERMISSION_CACHE_TTL_MS`). Another replica may still serve a revoked reader through generic paths for up to that TTL.

### Organization policies and directory history

The Billing workspace holds four policies (ADR 0002, ADR 0003, ADR 0026, ADR 0027). The first two are off by default, and the last two are on. Every member can read them. Only administrators can change them, using `directory.revision` for optimistic concurrency.

- **Separate approver and payment operator (`separateApproverAndPayer`).** When on, the member who accepted an invoice cannot schedule payment, record payment, report a payment problem, pay again, or close payment on that invoice (`SELF_ACTION`).
- **Only another administrator can change your roles (`adminRoleChangesNeedAnotherAdmin`).** When on, an administrator cannot change any of their own roles (`SELF_ADMIN_CHANGE`). Dropping your own `admin` role is always refused. Once this policy is on, a second administrator is required to change any administrator's roles.
- **Only another reviewer can review your invoice (`ownInvoiceNeedsAnotherReviewer`, [ADR 0026](docs/adr/0026-admins-reviewing-their-own-invoices.md)).** On by default. When on, nobody can accept or reject their own invoice (`SELF_ACTION`). When off, an administrator who is also a reviewer can accept or reject their own invoice, and it appears in their review queue.
- **Only another payment operator can pay your invoice (`ownInvoiceNeedsAnotherPayer`, [ADR 0027](docs/adr/0027-admins-paying-their-own-invoices.md)).** On by default. When on, nobody can schedule, record, report a problem with, pay again or close payment of their own invoice (`SELF_ACTION`). When off, an administrator who is also a payment operator can, and the invoice appears in their payment queue. "Separate approver and payment operator" still applies to an invoice they accepted.

Turning a policy off needs a second administrator to confirm ([ADR 0013](docs/adr/0013-turning-a-policy-off-needs-a-second-admin.md)). An administrator requests the turn-off; nothing changes until a different administrator confirms it, and the requester cannot confirm their own request. Any administrator can cancel the request: the requester withdraws it, another administrator declines it. The workspace holds at most one open request, and every administrator sees it in Settings. Turning a policy on still takes effect at once.

An organization with one administrator must add a second administrator first. A request to turn off a policy is refused while no other administrator exists, so no request waits for a confirmation nobody can give. Adding another administrator changes someone else's roles, so "Only another admin can change your roles" does not block it. An administrator can add a second identity they control and confirm their own request with it; the change history shows who added that administrator and who confirmed, but Billing cannot tell that two addresses belong to one person.

Administrators see a read-only **Changes** list (**directory history**) built by replaying the Billing workspace's `BOOTSTRAP`, `SAVE_DIRECTORY`, `SET_POLICIES`, `REQUEST_POLICY_OFF`, `CONFIRM_POLICY_OFF`, and `CANCEL_POLICY_OFF` operations (ADR 0010, ADR 0013). It records organization creation, renames, activation, member additions and removals, display name changes, role changes, policy changes, and policy-off requests, confirmations and cancellations, with actor and server time. A confirmation turns off only the policies the request names. The host operator who ran bootstrap appears as **Host operator** without their wallet address. Directory history reads up to 10,000 directory operations. Past that limit, or if the operations do not replay to the current state, it returns `UNAVAILABLE`.

## Store and back up data

| Data                                                                                                                                | Store            | Default (PGlite)                                      | Postgres or object store                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| Documents, operations, and document permissions (app drive, ledger drive, Billing workspace, published invoices)                    | Reactor store    | `.ph/reactor-storage`                                 | `PH_REACTOR_DATABASE_URL`                                                         |
| Derived read models, `BillingIndex` tables (schema `hzhdbquwts`, the hash of the namespace `BillingIndex`), and attachment metadata | Read-model store | `.ph/read-storage`                                    | `DATABASE_URL`                                                                    |
| Attachment bytes (selected invoice evidence)                                                                                        | Attachments      | `.ph/attachments/` (beside a PGlite read-model store) | S3 (`PH_ATTACHMENT_STORAGE=s3`). Required when `DATABASE_URL` points to Postgres. |
| Switchboard host identity and keys                                                                                                  | `.ph/`           | `PH_USER_DATA_DIR` moves the `.ph` root               | Dedicated service identity (`PH_RENOWN_PRIVATE_KEY` or persistent `.ph/`)         |

- **Back up the reactor store.** All primary Billing state lives in documents inside the reactor store, along with Switchboard's document permission and protection tables.
- **Back up both databases together.** The reactor holds the documents. The read-model store holds irreplaceable workspace bindings, rotation records and attachment metadata. Restore them together. A processor replay rebuilds only derived rows.
- **Do not run `ph run switchboard reset` on a PGlite host with real data.** That command deletes both local PGlite folders, including `.ph/reactor-storage`. It refuses Postgres stores.
- **Set both Postgres URLs together.** `DATABASE_URL` moves only the read-model store, leaving documents in `.ph/reactor-storage`. Set `PH_REACTOR_DATABASE_URL` alongside `DATABASE_URL`, or set `PH_SWITCHBOARD_DATABASE_URL` for both.

## Configure attachments and evidence

Switchboard's `attachments` plugin (`@powerhousedao/switchboard/plugins/attachments`) serves `/attachments` for Connect uploads and downloads.

### Choose attachment storage

- **Local PGlite.** Filesystem storage (`PH_ATTACHMENT_STORAGE=filesystem`, the default) writes bytes to `.ph/attachments/` beside `.ph/read-storage` and stores metadata in the read-model database.
- **Production with Postgres.** When the read-model store is Postgres, filesystem attachment storage writes to `reactor-attachments` in the operating system's temporary folder. Use S3 storage in production (`PH_ATTACHMENT_STORAGE=s3`) and set:
  - `PH_ATTACHMENT_S3_ENDPOINT` (`https://` URL)
  - `PH_ATTACHMENT_S3_REGION`
  - `PH_ATTACHMENT_S3_BUCKET` (keep the bucket private)
  - `PH_ATTACHMENT_S3_ACCESS_KEY_ID` and `PH_ATTACHMENT_S3_SECRET_ACCESS_KEY`
  - Optional: `S3_ATTACHMENT_PREFIX` (default `attachments`), `PH_ATTACHMENT_S3_FORCE_PATH_STYLE`, `PH_ATTACHMENT_S3_UPLOAD_TTL_SECONDS` (default `900`)
  - Configure bucket CORS rules to allow `PUT` and `GET` from Connect's origin, because browsers upload to and download from presigned bucket URLs directly.

### Configure download URL signing and lifetime

- For filesystem storage, set `PH_ATTACHMENT_URL_SIGNING_SECRET` to at least 32 characters with no leading or trailing spaces, identical across every Switchboard replica sharing the storage. Without it under `NODE_ENV=production`, Connect downloads fail with HTTP `503`. S3 storage does not need this secret because it uses presigned bucket URLs.
- `ATTACHMENT_DOWNLOAD_TARGET_MAX_TTL_SECONDS` sets the lifetime of a signed download URL for both filesystem and S3 storage. The default is `300` s (maximum `604800` s, 7 days). Anyone holding a download URL can fetch the bytes until it expires. Revoking a `READ` grant does not recall bytes already downloaded or a URL already issued.
- Keep `REACTOR_AUTH_ENFORCEMENT` and `ATTACHMENT_READS_FOLLOW_DOCUMENT_POLICY` off. Host permission tables govern both documents and attachments, and turning `REACTOR_AUTH_ENFORCEMENT=true` with a Renown trust source refuses the app-only billing key on bootstrap.

### How submission evidence works

1. Connect hashes and uploads selected evidence bytes to the organization Switchboard only when the contributor selects **Submit for payment** (selecting **Back to draft** after picking files hashes and uploads nothing). Connect then sends the resulting `attachment://v1:<sha256>` refs in `evidence`. `CLAIM_SUBMISSION` refuses any ref already used in another contributor's submission (`INVALID_INPUT`).
2. If the organization Switchboard refuses the submission after files upload (for example `DUPLICATE_INVOICE`, `NOT_ACTIVE`, or a lost role), those uploaded bytes remain in the Switchboard's attachment storage. The installed attachment client (`IAttachmentClient`) has no cancel or delete method. Per Switchboard's attachment rules, unreferenced bytes are served to no one, including the uploader, unless a document later references them (such as a later submission of the same file). Uncommitted upload reservations expire after 24 hours, while committed bytes do not expire and remain visible to the host operator in storage.
3. `billing-api` dispatches the invoice's attachment actions (`setBaseInvoice`, `setTimeTrackingReport`, `addLineItemReceipt`), grants the contributor `READ` on the `PUBLISHING` invoice, and checks each ref as the contributor for up to 2 s (retrying every 200 ms) so Switchboard's reference index can catch up.
4. If any file is still pending or not yet indexed, the submission stays in `PUBLISHING` and `billing-api` returns `EVIDENCE_PENDING`. A file the host cannot check at all (`AttachmentAccessUnavailable`, `AttachmentAccessFailed`, or a reader row that could not be written) is not retried: the check answers `unavailable` at once and the submission is not published. Retrying with the same `submissionKey` resumes publication without re-creating the invoice. If evidence stays unreadable past `attachmentReservationMs` (default 24 hours), repair abandons the `PUBLISHING` claim.
5. Once published, `SubmissionDetail.documentId` identifies the published `powerhouse/invoice` document in the ledger drive. Connect downloads and previews evidence with `useAttachments` and `useAttachmentPreview` using `documentId`, and Switchboard serves bytes only to current `READ` holders of that document.

## Monitor the background sweep and repair

`billing-api` runs a background **reader sweep** at `onSetup` and then every `BILLING_READER_SWEEP_MS` (default `300000` ms, 5 min).

### What the sweep does and does not do

A subgraph has no document write client outside a request (`06-subgraphs/03-read-and-write-documents.md`). The sweep therefore writes documents only through the billing index processor's `module.dispatch`, which the processor hands to `billing-api` when Switchboard starts it ([ADR 0018](docs/adr/0018-repairing-idle-organizations.md)).

- The sweep keeps host permission rows right. For each trusted workspace, it syncs `READ` rows on the app drive and published invoices, strips billing-managed rows from orphan documents in the ledger drive (and from the ledger drive and Billing workspace themselves), and checks previously `FAILED` decisions for drift against the invoice document. It also checks held `failed` decisions with no drift: it flags a dead hold for the next repair pass, and logs a live hold once per process as `HELD_DECISION` (see [Resolve a held decision](#resolve-a-held-decision-held_decision)).
- **Repair passes.** A repair pass runs in the sweep for every workspace with records due, and also after validation in directory saves, invoice submissions and authorized invoice decisions. Reads and policy changes do not trigger it. Stale `PUBLISHING` claims, stale in-flight decisions, late `ACCEPT`, `REJECT`, or payment actions that landed after a `FAILED` completion, and dead held decisions flagged by the sweep are eligible for repair. Each pass handles up to five records per workspace and backs off unsuccessful repairs for ten minutes. A dead held decision is also cleared during an authorized decision on its record. A live held decision stays held until its job is refused, FAILED, or lost in a restart.
- **What the sweep's repair may write.** It only finishes or rolls back steps that were already started: `COMPLETE_TRANSITION`, `PUBLISH_SUBMISSION`, `ABANDON_SUBMISSION`, `SETTLE_LATE_TRANSITION`, `DISMISS_FAILED_TRANSITION` and `SYNC_STATUS` on the Billing workspace. It never accepts, rejects, pays or submits anything, and never writes an invoice. Each operation names the member who started the step as `actor` (the decision's own actor, or the claim's contributor). Its writes are signed exactly as a command's repair writes are. It holds the app drive while it repairs, so a directory save on that drive meanwhile answers "try again", and it gives back any invoice `READ` it took away first when its write fails.
- **Several replicas.** Each replica's sweep may repair the same record. The workspace reducers accept only one completion of a step and refuse the other, so a record is never completed twice, and a later sweep finds nothing to do.
- **Before the processor starts.** Until the billing index processor has started on that Switchboard, the sweep only reports due records, and they wait for the next member command on their workspace. The `repair` lines below show `repaired: 0` then.

### Watch the sweep log

Whenever any counter other than `workspaces` and `documents` is non-zero, Switchboard logs:

```text
[billing-api] reader sweep { workspaces, due, documents, granted, revoked, foreign, legacy, errors, notEmpty, repaired, deferred }
```

After it, one line for each workspace that had records due or repaired:

```text
[billing-api] repair { appDriveId, workspaceId, due, repaired }
```

| Field      | Meaning                                                                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `due`      | Records with an interrupted step that this sweep found. A record due sweep after sweep is stuck: see its `[billing-api]` error lines.        |
| `repaired` | Records due that this sweep's repair changed. `due` minus `repaired` is still waiting (backoff, a live job, or no processor yet).            |
| `foreign`  | Permission rows granted by someone other than Billing, left untouched.                                                                       |
| `legacy`   | Permission rows granted by a rotated billing key that were rewritten under the current key or revoked. This counter covers one pass only.    |
| `notEmpty` | App drives that hold documents. Billing grants no app-drive `READ` there until the documents are moved out (see "Keep the app drive empty"). |
| `deferred` | Checks postponed to the next sweep because this sweep reached `sweepBudget`.                                                                 |
| `errors`   | Read or permission write errors during the sweep. Check the `[billing-api]` error lines above it.                                            |

### Sweep and repair budgets

| Setting                   | Default           | Scope      | Meaning                                                                                                                                              |
| ------------------------- | ----------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BILLING_READER_SWEEP_MS` | `300000` (5 min)  | Env var    | Interval between reader sweeps.                                                                                                                      |
| `BILLING_REPAIR_STALE_MS` | unset (10 min)    | Env var    | Test harness only: replaces `staleAfterMs`. The e2e harness sets it with a short `BILLING_READER_SWEEP_MS`. Never set it in production.              |
| `sweepBudget`             | `500`             | API option | Maximum host permission and drift reads per sweep, app drives excluded. Leftovers run first next sweep and are reported as `deferred`.               |
| `sweepRecheckMs`          | `3600000` (1 h)   | API option | How long a document whose rows matched and whose readers did not change is skipped by the sweep.                                                     |
| `repairsPerCommand`       | `5`               | API option | Maximum stale or drifting records repaired before one command, and per workspace in one sweep, oldest first.                                         |
| `staleAfterMs`            | `600000` (10 min) | API option | Age after which an unanswered decision or `PUBLISHING` claim is treated as stale.                                                                    |
| `attachmentReservationMs` | `86400000` (24 h) | API option | Age after which a stale `PUBLISHING` claim with pending or mismatched evidence is abandoned, matching Switchboard's attachment reservation lifetime. |
| `repairBackoffMs`         | `600000` (10 min) | API option | Per-process backoff for a record whose repair left it waiting or threw an error, so stuck records do not consume every command's repair slots.       |

Drift flags, recently checked marks, repair backoffs, one-time operator error reports, and the 2-minute bootstrap write-through cache live in memory per Switchboard process. A restart or another replica re-checks cleanly because every check is idempotent, and one-time error reports repeat once per process.

### Resolve a held decision (`HELD_DECISION`)

When a `failed` decision's invoice job may still apply, the submission stays held. Only `failed.actor` can retry the same decision; other members get `UNAVAILABLE` (`"Another member's earlier decision on this invoice may still be applied, so nobody else can decide on it yet. Billing clears it once that change is shown to have failed; if it stays, ask whoever looks after your workspace."`). Switchboard logs once per transition per process:

```text
[billing-api] Error: HELD_DECISION: submission <id> is held by failed decision <transitionId> (<ACTION> by <actor>, <n> min ago): its invoice job may still apply, so other members cannot decide on it. Billing clears it once the job is shown refused, failed or lost; otherwise see the runbook.
```

The age is measured from `failed.at`.

Every job of one decision carries one invoice action id, derived from its transition id (`invoiceActionIdOf`, a UUID-shaped SHA-256). A retry sends that same id. The reactor refuses a repeated action id (`DUPLICATE_ACTION`) in its default `enforce` `signatureVerification` mode, so at most one copy of the decision applies. This relies on `billing-api` running in the same process as the organization's only reactor.

Billing clears a held decision by itself when its jobs can no longer apply:

- Every id in `failed.invoiceActionIds` is stored refused in the invoice's operations.
- The reactor reports every job this process sent for a missing id as FAILED. A job the reactor does not know answers FAILED after a restart.
- The process started after the decision's last BEGIN (`failed.retriedAt ?? failed.at`), so any job queued in the old process's in-memory queue is lost.

An authorized invoice decision on the record does this in `reconcile`. The reader sweep also reads held records with no drift: it flags a dead hold for the next repair pass, and logs a live hold without marking it checked. The next repair pass on the workspace dismisses the flagged hold. A missing id with no job id in the same process stays live until a restart or an operator.

To resolve a lasting hold:

1. Restart the Switchboard host. Its job queue is in memory (`InMemoryQueue`), so a restart discards any queued job from the earlier process. Do this first; an authorized decision on the record can then clear the hold.
2. Check the published invoice's operations on `/graphql/r` with `documentOperations` as in step 2 of [Resolve a stuck submission](#resolve-a-stuck-submission-needs-an-operator). Match every id in `failed.invoiceActionIds` against `action.id`. Confirm that no job of the decision is present.
3. Ask any member to send a command on the workspace or the submission. If no command is coming, dispatch `DISMISS_FAILED_TRANSITION` as a host operator listed in `ADMINS` using the `execute` action in [Resolve a stuck submission](#resolve-a-stuck-submission-needs-an-operator). Use manual dismissal only as a last resort, and only when the operations show no job of the decision and the host restarted since `failed.retriedAt ?? failed.at`. Never dismiss while the original process may still run the job; a manual dismissal while a job is still queued reopens the late-decision hole (M1).

### Resolve a stuck submission (`needs an operator`)

When automatic reconcile cannot align a submission record with its published invoice, Switchboard logs once per process:

```text
[billing-api] Error: Submission <id> needs an operator: its invoice is <status> and the registry refuses to record that (<reason>).
```

This means one of these things happened:

- The published invoice moved out of band to `ACCEPTED`, `REJECTED`, `DRAFT`, or `CANCELLED`. `SYNC_STATUS` always refuses those four statuses.
- The published invoice drifted while an unsettled `failed` decision is still held on the submission record, so `SYNC_STATUS` refuses while `failed` is set.
- The published invoice reached the held decision's status while the decision's own jobs are refused or lost (none of its `invoiceActionIds` shows applied). Reconcile does not settle it as that decision and `SYNC_STATUS` refuses.

**What members see.** While a `failed` decision is held on a submission, `can` and `problemActions` offer nothing to any member other than `failed.actor`, who can only retry that same decision. Any other member who sends a command gets `UNAVAILABLE`: `"Another member's earlier decision on this invoice may still be applied, so nobody else can decide on it yet. Billing clears it once that change is shown to have failed; if it stays, ask whoever looks after your workspace."` A command also gets `UNAVAILABLE`: `"A change to this invoice is not confirmed yet. Try again shortly."` when the invoice reached a held decision's status but its operation is not readable yet. Members resolve a held decision by waiting, having the original actor retry the same decision, or letting Billing clear it once its jobs are refused, FAILED, or lost in a restart (see [Resolve a held decision](#resolve-a-held-decision-held_decision)). Once reconcile refuses drift and logs `needs an operator`, commands on that submission answer `UNAVAILABLE`: `"This invoice needs repair before it can change. Ask whoever looks after your workspace."`

To recover a stuck submission as a host operator listed in `ADMINS`:

1. Read the organization's `billing/workspace` document on `/graphql/r` with `document(idOrSlug: $workspaceId)`. Locate the submission in `state.global.submissions` and note its `documentId`, `status`, and `failed` (`transitionId`, `action`, `actor`, `at`, `retriedAt`, and `invoiceActionIds`).
2. Read the published invoice's operations on `/graphql/r` with `documentOperations`:

   ```graphql
   query InvoiceOperations($id: String!) {
     documentOperations(
       filter: { documentIdOrSlug: $id, scopes: ["global"] }
       paging: { limit: 100 }
     ) {
       items {
         index
         error
         deniedReason
         action {
           id
           type
           input
         }
       }
       hasNextPage
       cursor
     }
   }
   ```

   Match every id in `failed.invoiceActionIds` against `action.id`.

3. Choose the recovery step from the invoice operations:
   - **Every id in `failed.invoiceActionIds` has `error` or `deniedReason`.** All jobs for the failed decision were refused. An authorized decision on that submission dismisses `failed` automatically, and the reader sweep flags the dead hold for the next repair pass. If no repair pass will run, dispatch `DISMISS_FAILED_TRANSITION` yourself using the action below.
   - **A job is absent from the invoice's operations.** Restart Switchboard first. The in-memory queue (`InMemoryQueue`) discards any queued job from the earlier process, and Billing clears the hold on the next repair pass. Never dismiss `failed` while the original process may still run that job. Manual `DISMISS_FAILED_TRANSITION` is only a last resort, and only when the operations show no job of the decision and the host restarted since `failed.retriedAt ?? failed.at`. Dispatch it to the Billing workspace via `execute` on `/graphql/r`:

     ```json
     {
       "id": "<workspaceId>",
       "actions": [
         {
           "id": "<unique-action-id>",
           "type": "DISMISS_FAILED_TRANSITION",
           "timestampUtcMs": "<current-iso-timestamp>",
           "scope": "global",
           "input": {
             "id": "<submissionId>",
             "transitionId": "<failed.transitionId>",
             "actor": "<host-operator-lowercase-0x-address>",
             "at": "<current-iso-timestamp>"
           }
         }
       ]
     }
     ```

   - **The invoice reached `failed`'s target status (for example `ACCEPTED` or `REJECTED`) and one of `failed.invoiceActionIds` shows applied.** Reconcile dispatches `SETTLE_LATE_TRANSITION` automatically on the next repair pass on that workspace (after the reader sweep flags the drift). To settle it manually, dispatch `SETTLE_LATE_TRANSITION` via `execute` on `/graphql/r` with `scope: "global"` and input `{ id, transitionId, actor, at }`. Include `payAfter` for `ACCEPT`, `rejection: { reason, final }` for `REJECT`, and optional `detail`. The reducer keeps `failed.actor` on the recorded event.
   - **The invoice moved out of band without one of the failed decision's own actions applied.** If the invoice reached `failed`'s target status but none of `failed.invoiceActionIds` shows applied (the jobs are refused or lost), do not dispatch `SETTLE_LATE_TRANSITION`; this needs an operator. Inspect the invoice's operations to see what changed. `powerhouse/invoice` does not permit every reverse transition, so recovery may require restoring the reactor store from backup rather than dispatching another invoice action.

### Workspace failed its safety check (`WORKSPACE_UNSAFE`)

`billing-api` refuses an organization when the binding needs verification or the bound document fails its safety checks. Members see `UNAVAILABLE` ("Billing stopped here because a safety check failed. This will not fix itself. Ask whoever looks after your workspace."), nobody can bootstrap the drive again, and Switchboard logs:

```text
WORKSPACE_UNSAFE: workspace <workspaceId> of drive <appDriveId>: <detail>.
```

The sweep skips the organization. If the bound document stays missing, inspect its id and the rotation record even when the message says the index is catching up. For a missing binding after upgrade or interrupted setup, follow [binding recovery](#upgrade-or-recover-workspace-bindings). For unexpected changes, isolate the drive and preserve the evidence before repair.

| Failure                                                                                                  | Operator response                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unreadable document, permission service failure or persistent index lag                                  | Restore host reads and permissions, check processor errors and catch-up, verify the signing windows, and rebuild derived rows if needed. If the original is still absent follow binding recovery.                                          |
| Owner, protection, grants, unexpected parents, non-child links or extra pages                            | Audit who gained access and what could have synced. Restore verified ownerless protection, zero grants and only the single ledger child edge to the workspace. Check both documents and every page. Verify integrity before serving again. |
| Header, type, app drive or ledger mismatch, missing organization, deletion or retirement in either store | Check the original ids and operation history. Restore a consistent verified backup as in binding recovery. Never delete or replace the binding to get past a failed check.                                                                 |

## Spot orphan documents

A crash during bootstrap or submission can leave an unreferenced ledger drive, Billing workspace, or invoice document in the ledger drive. For a configured workspace without a binding follow [binding recovery](#upgrade-or-recover-workspace-bindings). For other orphans, `billing-api` marks every ledger drive, workspace, and invoice `protected` with no owner before creating it, and the reader sweep strips any billing-managed `READ` rows from unreferenced documents in the ledger drive. Orphan invoice documents are not deleted.

To list documents in an organization's ledger drive as a host operator on `/graphql/r`:

```graphql
query LedgerChildren($ledgerDriveId: String!, $paging: PagingInput) {
  findDocuments(search: { parentId: $ledgerDriveId }, paging: $paging) {
    items {
      id
      name
      documentType
      lastModifiedAtUtcIso
    }
    hasNextPage
    cursor
  }
}
```

Compare those ids with the `documentId` values in `state.global.submissions` of the organization's `billing/workspace` document (`document(idOrSlug: $workspaceId)` on `/graphql/r`). Published invoice files are named `Invoice <invoiceNo> · <recordId>` and the workspace is named `workspace`. Any `powerhouse/invoice` id in the ledger drive that is not referenced by a `PUBLISHED` or `PUBLISHING` submission is an orphan.

## Understand the contributor private space

Private drafts stay outside the organization in the contributor's local reactor (Connect in the browser) or on an optional personal Switchboard they control.

- **Device-only drafts (ADR 0005).** Drafts created without a connected personal Switchboard live only in the contributor's browser storage. Clearing site data loses them, and this release does not move them to a personal Switchboard. The UI warns plainly and offers **Download .phd** per draft for backup and re-import. Submitted invoices remain safe in the organization's ledger drive.
- **One Billing drive; the private space has no drive (ADR 0021).** Connect shows one Billing drive: the organization's. Device-only drafts, the profile and the private index are loose documents in the contributor's local reactor, in no drive and no sync collection. Old "Billing · private drafts (this device)" drives are not migrated, detached or deleted by Billing; if encountered, Billing leaves them untouched and directs Reset in Settings (opening Billing directly on a legacy or personal drive still refuses). A personal Switchboard drive still shows as its own drive in Connect.
- **Private index and device trust anchor (ADR 0012).** Settings, draft-to-submission links and the ids of the device-only drafts and profile live in one loose `billing/private-index` document, never in the app drive, the ledger drive, or a personal Switchboard. A personal Switchboard needs no Billing model installed. Browser storage holds the ids of the `billing/private-index` documents this device created under `ph-billing:private-index:v2:<account>` (older ones under `ph-billing:device-index:v1:<account>`). Billing ignores any index that arrived by sync and keeps the private space closed if browser storage is unavailable.
- **Remembered organization hosts.** Browser storage also keeps a device-wide list of every organization drive Billing has opened and its sync origins under `ph-billing:organization-hosts:v1`. That list spans all accounts on the device, holds only drive ids and origins, and is never forgotten (not even by **Reset**). Opening Billing on an account's own private drive never adds its host. Every personal Switchboard check (on connect, load, create, draft edit, and sync check) refuses the open organization's origins, every remembered organization drive's origins, and every remembered origin, whichever organization is open. Billing cannot detect an organization Switchboard that this device has never opened Billing from. It also cannot detect another DNS name or IP address of a known organization host, because Billing does not resolve DNS.
- **Detection, not prevention.** Connect lets a user attach a sync remote to any local drive. Billing runs authoritative unfiltered parent/collection checks, sync-status checks and live remote checks right before every write of a draft, the profile or the index, on `onSyncStatusChange`, and every 2 s. If a retired device drive gains a remote to the organization's host, if the personal drive syncs with any known organization host or an unidentifiable host, if a loose private document reports a sync status, or if a private draft, the profile or the index is added to a drive, Billing stops editing open drafts ("Billing stopped editing this draft") and closes the private space, warning not to delete the file or drive in Connect (stop sync, back up and unlink only the relationship). This is detection, not prevention: documents already in that drive sync out as soon as the remote is added.
- **Reset.** In **Settings > Private workspace**, **Reset** retires this device's index anchors (so Billing no longer reads them, while keeping retired drives watched for any sync with the organization's host) and clears legacy browser-storage entries. The next draft starts a fresh private index (no drive). Older device drafts are no longer listed in Billing but stay in the browser until site data is cleared. Reset is disabled while a private drive is actively syncing with the organization's host so the warning stays visible until that sync remote is removed in Connect.

### Configure a contributor's personal Switchboard (optional)

A contributor who wants private drafts synced across devices can run a dedicated single-user Switchboard:

```dotenv
AUTH_ENABLED=true
ADMINS=<contributor lowercase 0x wallet address>
DOCUMENT_PERMISSIONS_ENABLED=false
REQUIRE_AUTHENTICATED_CALLER=true
```

This selects `ADMIN_ONLY`. The personal host needs persistent storage, the `powerhouse/invoice` model (`2.0.1`), TLS, and a dedicated private drive. It does not need Billing's models or subgraphs. The contributor enters `https://<host>/d/<drive>` in **Settings > Private workspace** and confirms trust in that origin before Billing sends a bearer token. Admin status on a personal Switchboard gives no authority in the organization, and organization roles give no authority on a personal Switchboard.

## Keep the stock invoice add-on disabled

`@powerhousedao/invoice` ships an `invoice-addon` subgraph with three mutations (`Invoice_uploadInvoicePdfChunk`, `Invoice_createRequestFinancePayment`, and `Invoice_processGnosisPayment`). Since `2.0.10` they check the caller, but not the invoice or Billing's roles, so Billing still keeps them off. Billing re-exports only the `powerhouse/invoice` model in `document-models/invoice/index.ts` and sets `"packages": []` in `powerhouse.config.json`. As a defence-in-depth guard, `hosts/switchboard/host.js` loads `./hosts/switchboard/plugins/deny-package-subgraphs.js`, which:

- unregisters every subgraph of `@powerhousedao/invoice` and any subgraph named `invoice-addon` at `onSubgraphsRegistering`, before the router publishes, and filters them out of later package reloads.
- fails startup if a denied subgraph stays registered or if the `GraphQLManager` methods it relies on are missing.

This guard covers `ph run switchboard`, `ph vetra`, and the `cli` and `desktop` compounds.

Never put the add-on's provider credentials in Billing's environment or `.env`: `REQUEST_FINANCE_API_KEY`, `REQUEST_FINANCE_EMAIL`, `CLAUDE_API_KEY`, `ALCHEMY_API_KEY`, `SIGNER_PRIVATE_KEY`, `SAFE_API_KEY`, `PRODUCTION_SAFE_ADDRESS`, `DEV_STAGING_SAFE_ADDRESS`. Billing moves no real money.

The embedded stock invoice editor still renders PDF-import and payment buttons. Inside Billing, `DraftEditor` blocks add-on requests and status or payment actions, and refuses private-draft file attachments so nothing uploads to the organization before submission. In addition, `BillingShell` wraps any Connect-rendered document editor (`children`) in `GuardedConnectDocument`, which arms the add-on network guard and the refusing attachment service before the child mounts on every drive.

## Check Connect settings

In `powerhouse.config.json`:

- `connect.branding`: app name **Powerhouse Billing**. `icon` stays `null`, so Connect keeps its own icon. Billing's icon is the Billing drive's icon instead: `hosts/switchboard/host.js` embeds `hosts/connect/branding/billing-icon.svg` as an inline base64 data URI (a host file may import only `powerhouse.config.json` and other host files, so it cannot read the file), `editors/billing/lib/billing-icon.test.ts` checks they all match, and the host gives it to the Switchboard's `billing` drive as a data URI, which Connect shows on the drive's card and in the sidebar. Connect's own local default drive (`hosts/connect/host.js`) is a plain drive named **Powerhouse** that opens the Drive Explorer, with no app or icon.
- The Switchboard sets a declared drive's `icon` and `preferredEditor` only when it creates the drive. For a drive created earlier, dispatch `SET_DRIVE_ICON` (scope `global`, input `{ "icon": "<data URI>" }`) and, if its card reads **Drive Explorer App**, `SET_PREFERRED_EDITOR` (scope `header`, input `{ "preferredEditor": "billing" }`).
- `connect.packages.externalEnabled: false`: Billing runs only bundled packages.
- `connect.ai.assistantEnabled: false`, Sentry `dsn: null`, OpenPanel `clientId: ""`: keep off so app activity is not sent to third parties.
- `connect.reactor`: enforcement flags stay off to match Switchboard. Change them only across Connect and Switchboard together.

## Run the end-to-end harness

Run the real-identity end-to-end suite against a temporary protected Switchboard:

```sh
node scripts/e2e/run.mjs
```

The harness builds `dist/` if stale, generates throwaway wallets and offline-verified credentials in `.e2e/identities/` (mode `600`), creates an isolated billing key in `.e2e/billing-signer-keypair.json`, boots the project's Switchboard with `RENOWN_SOURCE=kept` (no `renown.id` calls), sets up an organization drive with `READ` grants, runs `tests/e2e`, and cleans up. Options: `--serve` (keep the host up for browser or manual runs), `--keep` (keep `.e2e/runs/<run>`), `--build` (force `bun run build`), and `--port <n>`.

- **Default administrator identity (acceptance run).** By default, the administrator is your own CLI identity in `.ph/` with a bearer from `ph access-token`. Keep this as the acceptance run.
- **Generated administrator (`BILLING_E2E_ADMIN=generated`).** Opt-in alternative when `ph login` is unavailable:

  ```sh
  BILLING_E2E_ADMIN=generated node scripts/e2e/run.mjs
  ```

  This creates an `admin` persona in `.e2e/identities/admin/` (mode `600`), puts its address in `ADMINS` for that temporary Switchboard only, never touches `.ph/`, and runs no `ph-cli` command.

### Run the browser pass

Start an e2e Switchboard with `--serve` and standalone Connect (`bunx ph-cli run connect --port 6392`), then run:

```sh
node scripts/e2e/browser.mjs \
  --connect http://localhost:6392 \
  --state .e2e/runs/<run>/state.json \
  --shots <dir> \
  --playwright <path-to-playwright>
```

`--playwright` (or `PLAYWRIGHT_PATH`) defaults to `"playwright"` and accepts a module specifier or a directory containing `index.mjs`. Optional flags: `--headed`, `--chromium-path <path>` (or `PLAYWRIGHT_CHROMIUM_PATH`), and `--allow-host <host>` (repeatable). Outbound requests outside `localhost`, `127.0.0.1`, and allowed hosts are blocked and reported. When running against a `BILLING_E2E_ADMIN=generated` server, set `BILLING_E2E_ADMIN=generated` for `browser.mjs` as well.

## Limitations

- **Workspace registry growth (ADR 0010).** One `billing/workspace` document holds the directory, policies, and every submission record so reducer checks stay serial and race-free. It grows by about 1 KB per submission (about 2 MB at 2,000 submissions). Sharding per contributor is a future change if an organization outgrows one document.
- **Idle-organization repair delay.** An interrupted step is repaired by the first sweep after it goes stale: up to `staleAfterMs` plus `BILLING_READER_SWEEP_MS` (about 15 minutes by default). Until then the payer's queue misses a timed-out acceptance and a stale claim holds its number.
- **Directory history cap.** `directoryHistory` reads at most 10,000 directory operations (`BOOTSTRAP`, `SAVE_DIRECTORY`, `SET_POLICIES`, `REQUEST_POLICY_OFF`, `CONFIRM_POLICY_OFF`, `CANCEL_POLICY_OFF`). Beyond that limit, it answers `UNAVAILABLE`.
- **Private-draft attachments and moving drafts.** Contributors cannot attach files inside a private draft yet (attach evidence at submission time instead), and device-only drafts cannot be moved to a personal Switchboard in this release (download `.phd` files instead).
- **Docker image and classic `ph switchboard`.** Neither reads `hosts/switchboard/host.js`, so `deny-package-subgraphs.js` does not run there. Do not deploy with the scaffolded `Dockerfile` until it runs `ph run switchboard` from this project.
- **Add-on guard internals.** `deny-package-subgraphs.js` relies on `applyPackageSubgraphs`, `unregisterPackage`, and `getSubgraphByName` in `@powerhousedao/reactor-api` (`6.3.0-dev.24`). If an upgrade removes them, Switchboard fails to start instead of serving the add-on. Re-run the startup checks after every Powerhouse upgrade.
- **Existing drives and `preferredEditor`.** `preferredEditor: "billing"` on the `billing` drive applies only when the drive is created. Existing drives need `SET_PREFERRED_EDITOR`.
- **Unprotected `OPEN` mode.** Running without `.env` allows every caller to read, write, and install packages. Never share an `OPEN` host.
