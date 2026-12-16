# 0019. A rotated billing key keeps old organizations but never starts new ones

Status: accepted (revised through ticket 31e)
Date: 2026-12-16
Amends: [0011](0011-workspace-trust-anchor.md)

## Context

ADR 0011 anchors each organization's Billing workspace with the billing key. To rotate the key, the operator lists the old key's did in `BILLING_SIGNER_PREVIOUS_DIDS`. The index then trusted a listed key exactly like the current one. So a leaked key that stays listed can still set up a new organization's workspace. The old key also has to stay listed for as long as any organization it set up exists, because nothing can move an organization to the new key.

The first version of this decision had the index compute each earlier key's cutoff itself, from the rows it had processed, and lift it when the key became current again. Security review 31 rejected that design:

- One boot with an old key as current deleted that key's cutoff. The next good boot recomputed it above the key's forgeries, so they counted for good (H1).
- A computed cutoff depended on how far the index had caught up (M2).
- A crash or a race in `clear()` could lose or zero the cutoffs (L1, L2).
- The re-anchor lookup bypassed intact cutoffs (M1).

Security review 31b rejected the second version. The index skipped an operation the reducer refused, by its `error`. A replay delivers operations without `error`, so a re-anchor an earlier key signed before its cutoff, refused because the workspace was not set up yet, counted after any rebuild. It then vouched for a `BOOTSTRAP` anyone signed after the cutoff (H-A).

## Decision

- **Only the current billing key sets up a new organization.** An earlier key vouches only for the workspaces it anchored at or before its cutoff.
- **The operator records each cutoff; the code never computes, raises or deletes one.**
  - A cutoff is the last ordinal of the reactor's operation index (`operation_index_operations.ordinal`) that the old key may anchor. The operator reads it from the reactor store when the old key has stopped signing, and lists the key as `did@<cutoff>` in `BILLING_SIGNER_PREVIOUS_DIDS`.
  - The reactor assigns ordinals as it stores operations, so no signer can choose one.
  - The number comes from the operation store, not from `BillingIndex`, so it does not depend on how far the index has processed.
- **A missing cutoff adds no trust.** The index logs `SIGNER_CUTOFF_MISSING`. A previously stored numeric limit still applies. A null record blocks accidental reuse as current but accepts its first numeric cutoff from a later configuration because PostgreSQL `least` skips null. Use zero to prevent this. Numeric limits can only decrease.
- **The index stores the cutoffs in `billing_index_signer_cutoff` and only adds or lowers them.**
  - A later configuration with a lower cutoff lowers it. A stale one with a higher cutoff changes nothing.
  - A key that leaves without being listed is recorded with no cutoff. It then anchors nothing and can never become current again by mistake.
- **`clear()` rebuilds only operation rows.** Candidates, re-anchors, retirements and deletion markers replay. Bindings, trust and rotation records survive.
- **A rotated-out key never becomes current again by itself.**
  - A boot whose current key is recorded as rotated out trusts nothing and writes nothing (`SIGNER_ROTATED_OUT` in the log). The shared store keeps its trust set, so a stale replica, a restored secret or a rollback can neither reopen that key nor freeze the real current key.
  - That holds for keys the index has recorded. A replica that starts with a key it has never seen cannot be told from a rotation: that key becomes current, and the real current key is recorded as dropped. It fails closed, and the runbook's recovery restores the real key (review 31b, L-D). Refusing such a boot would also refuse a rotation in which the old key was not listed, so it is not done.
  - The index stores the current key explicitly (`billing_index_signer_current`). Every lookup refuses (`SIGNER_MISSING`, so billing-api answers `UNAVAILABLE`) if that key is missing, ambiguous, not trusted, or rotated out and not reinstated.
- **Reinstating a rotated-out key is an explicit operator action:** `BILLING_SIGNER_REINSTATE=did@<from>`.
  - Reinstatement requires a saved rotation record for the configured current key. The start must cover the previously trusted intervals and must not precede any indexed anchor that key signed.
  - The key then anchors rows above `from` only, and its earlier cutoff stays. Rows between the cutoff and `from` never count, also after the key is rotated out again (its window is closed at the new cutoff).
  - A reinstated key rotated out without a cutoff has its window closed where it started.
- **A new operation, `REANCHOR_WORKSPACE`, anchors an existing workspace to the current key.**
  - billing-api signs it with the current key. It names the workspace's own app drive and ledger. The reducer refuses it on a retired workspace or one that names another drive or ledger.
  - The index counts a re-anchor only when its signer anchors at that re-anchor's ordinal, only when it names the same app drive and ledger as the configuring signed `BOOTSTRAP` of the workspace, and only when it was stored after that row. The reducer accepts a re-anchor only once the workspace is set up, so this costs nothing valid.
  - The index reports the configuring operation’s ordinal when anchored by the rotation record. Otherwise it reports the earliest eligible later re-anchor. This order is for audit. Only the bound id can be served.
- **The index never reads an operation's `error`.**
  - The reactor's operation index stores no `error`. A rebuild, a new processor's catch-up and the reactor's sweep of operations the live path missed all deliver a refused operation without it. Only the live path carries it.
  - Audit non-denied BOOTSTRAP attempts, including unsigned attempts and repeated signers. Audit signed retirements and re-anchors and record deletions on every path.
  - Apply the cutoff to the configuring operation and each re-anchor independently. A re-anchor must follow the first configuring input of that workspace and match both drives. It cannot adopt a later setup through an earlier refusal.
  - An authorization denial (`deniedReason`) is stored in the operation index, so the index skips it on every path. A deletion forgets only the document whose stream holds it.
- **Only a host operator listed in `ADMINS` can re-anchor,** with the `billingReanchorWorkspace` mutation.
  - It re-anchors only a checked, bound workspace with a currently valid anchor. The confirmation cannot override a missing binding, failed document check or cutoff.
  - The operator verifies the original id independently. The prompt lists attempts including refusals. A signature and ordinal do not establish which organization Billing served.
  - The organization's name is checked too, as a typo guard.
  - Re-anchoring a workspace the current key already anchors changes nothing.
- **The index and billing-api must agree on the trusted dids and on which key is current.** If a replica disagrees, Billing answers `UNAVAILABLE` until all replicas run the same key configuration.

## Consequences

- **Gains:**
  - A leaked key cannot set up an organization once it is rotated out, even while it stays listed. A transient misconfiguration on any replica cannot change that, and neither can a crash in `clear()`.
  - A key that leaked at an unknown earlier time is handled by lowering its cutoff.
- **Rotation is a procedure.** The operator stops billing writes, reads the operation index head and the stop time, records the old key with that cutoff, and restarts every replica together (`BILLING-OPERATOR.md`).
  - With one reactor store and the cutoff read after every replica stopped, nothing the old key signed for the operator lies above the cutoff. A `BOOTSTRAP` by that key above it was stored after the rotation: it is a forgery, and the operator never raises the cutoff for it (review 31b, M-C).
  - A cutoff read too late keeps whatever a leaked key signed before it.
- **A raise is global.** It can authorize previously excluded signatures on every app drive. Audit every attempt, including refusals. The index never raises a cutoff, and it cannot tell a raise by hand from the first record. The runbook allows one only for separate stores: on the operation's server-assigned `writeTimestampUtcMs`, in the store that wrote it first, before the recorded stop time, and only after the operator matched every row of that key between the old and the new cutoff. Never on Billing's `bootstrappedAt` or the signed `at`: the signer chose them.
- **Replicas with separate operation stores** assign different ordinals to the same operation. A cutoff is valid only for the store it was read from. This design assumes replicas share one reactor store and one read-model store, as 07c SM1 already does.
- **Upgrading from ADR 0011's behaviour** (a did already listed and fully trusted) needs an audit. Any eligible row through that cutoff can count, so list its candidate and re-anchor rows and compare them with the organizations you know before you record the cutoff (review L3).
- **Losing records:**
  - Wiping the read-model database loses bindings, dropped keys and reinstatement windows. Restore matching backups before restart. A reinstatement on a fresh store fails closed.
  - The simplest safe practice is never to reinstate a key, and to rotate to a fresh one instead.
- **After rotation** re-anchor each original organization before dropping its previous key. The sweep checks both kinds of anchor against the stored windows. Dropping the only anchor leaves the drive bound but unavailable. Restore the original safe listing before re-anchoring.
- **The organization name guards against typos only.** A forger chooses names and dates. Use the independent verification procedure in `BILLING-OPERATOR.md`.
- **A retirement signed by an earlier key still counts at any time (review L5).** It can only hide a workspace, and billing-api also reads `retired` on the document. The index counts a refused `RETIRE_WORKSPACE` too, live and after a rebuild. This is safe only while protected, ownerless workspaces cannot receive outside operations. Nothing found lets an attacker store one in a legitimate workspace. Applying cutoffs to retirements would also leave stuck `INDEX_CATCHING_UP` states, so it is not done.
- **Counting refused operations has these effects, the same live and after a rebuild (review 31b):**
  - A refused `BOOTSTRAP` remains in the audit. An invalid input cannot supply a signer, drive pair or ordinal to a later setup. Once configured, further attempts cannot replace the original row.
  - A refused re-anchor of a retired workspace vouches for it. billing-api never accepts a retired workspace, but on a drive with no other organization it answers `INDEX_CATCHING_UP` instead of none. A re-anchor accepted before the retirement does the same.
  - A deletion stored with `error` forgets the workspace. Only a writer the workspace's protection allows can store one; a denial carries `deniedReason` and is skipped.
- **The cutoff does not cover current-key operations replayed into a recreated document id (review L6).** v2 signatures bind only the document id and branch. This reactor (`@powerhousedao/reactor` 6.3.0-dev.24) does not let a removed id be created again:
  - A deleted document keeps its operations, so a new `CREATE_DOCUMENT` at revision 0 fails with `DocumentAlreadyExistsError` (`node_modules/@powerhousedao/reactor/dist/forwarding-logger-B7Su3_NT.js:2444`).
  - The executor refuses operations on a deleted document with `DocumentDeletedError` (`dist/drive-container-types-D-SvM6nM.js:1440`, `:1499`, `:4091`).
  - A purged document leaves a tombstone in `document_purges` (`forwarding-logger-B7Su3_NT.js:785`). Every append to a tombstoned id but the purge marker is refused with `DocumentPurgedError` (`:2433`, `:2551`).
  - The guarantee therefore rests on the reactor. It is lost if the reactor store is replaced or its tombstones are removed by hand.

## Selection decision (31e)

Earlier releases could promote a rejected workspace when a later setup filled its state or a host check started passing. Even a re-anchor could preserve the wrong selection. An ordinal dates a stored action. It cannot date a change to grants or relationships or tell us which organization a replica served during lag. Preserve the choice separately in `billing_workspace_bindings`, one workspace id per app drive in the shared store. Only a successful billing-api bootstrap of a fresh document may insert it automatically, before even a cached response. A unique insert arbitrates concurrent setups. A query, sweep, replay, key change or deletion can never write or replace it. A binding alone grants no trust.

| Evidence                                                           | Decision                                                                                                                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Denied operation or repeat delivery                                | Ignore denial, deduplicate by document and ordinal                                                                                            |
| BOOTSTRAP cannot configure an empty v1 workspace                   | Audit only, even when a later operation fills the document                                                                                    |
| Multiple attempts                                                  | Only the first input that configures an empty workspace can count. Include unsigned and invalid signatures in this ordering, never as anchors |
| No binding and no eligible workspace                               | First setup allowed                                                                                                                           |
| Eligible workspace without binding (including upgrades)            | Unavailable until an operator verifies the original id independently and binds it                                                             |
| Bound id missing, untrusted, retired or failing any document check | Unavailable, never fall through. Only the creating process may bridge index lag for its own successful binding                                |
| Bound id anchored and checked                                      | Serve it, ignoring every rival. A concurrent creator retires only its own losing document                                                     |

V1 sets organization once. On a protected workspace Billing never undoes setup. Run the fixed v1 reducer against an empty document using the input, without reading any delivered error or state. A later re-anchor must follow that configuring row. An older deployment cannot reconstruct past responses from replay, even with one remaining candidate. Upgrade offline, replay and import verified bindings before serving traffic. Back them up alongside the rotation record.
