# 0019. A rotated billing key keeps old organizations but never starts new ones

Status: accepted (revised after security review 31, ticket 31b)
Date: 2026-12-16
Amends: [0011](0011-workspace-trust-anchor.md)

## Context

ADR 0011 anchors each organization's Billing workspace with the billing key. To rotate the key, the operator lists the old key's did in `BILLING_SIGNER_PREVIOUS_DIDS`. The index then trusted a listed key exactly like the current one. So a leaked key that stays listed can still set up a new organization's workspace. The old key also has to stay listed for as long as any organization it set up exists, because nothing can move an organization to the new key.

The first version of this decision had the index compute each earlier key's cutoff itself, from the rows it had processed, and lift it when the key became current again. Security review 31 rejected that design:

- One boot with an old key as current deleted that key's cutoff. The next good boot recomputed it above the key's forgeries, so they counted for good (H1).
- A computed cutoff depended on how far the index had caught up (M2).
- A crash or a race in `clear()` could lose or zero the cutoffs (L1, L2).
- The re-anchor lookup bypassed intact cutoffs (M1).

## Decision

- **Only the current billing key sets up a new organization.** An earlier key vouches only for the workspaces it anchored at or before its cutoff.
- **The operator records each cutoff; the code never computes, raises or deletes one.**
  - A cutoff is the last ordinal of the reactor's operation index (`operation_index_operations.ordinal`) that the old key may anchor. The operator reads it from the reactor store when the old key has stopped signing, and lists the key as `did@<cutoff>` in `BILLING_SIGNER_PREVIOUS_DIDS`.
  - The reactor assigns ordinals as it stores operations, so no signer can choose one.
  - The number comes from the operation store, not from `BillingIndex`, so it does not depend on how far the index has processed.
- **A listed key without a valid cutoff anchors nothing.** The index logs `SIGNER_CUTOFF_MISSING`. A did listed twice keeps the lower cutoff. A did listed once without a valid cutoff gets none.
- **The index stores the cutoffs in `billing_index_signer_cutoff` and only adds or lowers them.**
  - A later configuration with a lower cutoff lowers it. A stale one with a higher cutoff changes nothing.
  - A key that leaves without being listed is recorded with no cutoff. It then anchors nothing and can never become current again by mistake.
- **`clear()` drops only the tables a replay rebuilds:** `billing_candidates`, `billing_retirements` and `billing_reanchors`. The trust set and the rotation record stay. A crash or a concurrent processor setup in the middle of `clear()` therefore loses nothing. A read model rebuilt from nothing gets the cutoffs back from the configuration.
- **A rotated-out key never becomes current again by itself.**
  - A boot whose current key is recorded as rotated out trusts nothing and writes nothing (`SIGNER_ROTATED_OUT` in the log). The shared store keeps its trust set, so a stale replica, a restored secret or a rollback can neither reopen that key nor freeze the real current key.
  - The index stores the current key explicitly (`billing_index_signer_current`). Every lookup refuses (`SIGNER_MISSING`, so billing-api answers `UNAVAILABLE`) if that key is missing, ambiguous, not trusted, or rotated out and not reinstated.
- **Reinstating a rotated-out key is an explicit operator action:** `BILLING_SIGNER_REINSTATE=did@<from>`.
  - It is accepted only for the configured current key, and only if `from` is at or above every ordinal that key was ever trusted up to. It is refused if the index already holds a row that key signed above `from`.
  - The key then anchors rows above `from` only, and its earlier cutoff stays. Rows between the cutoff and `from` never count, also after the key is rotated out again (its window is closed at the new cutoff).
  - A reinstated key rotated out without a cutoff has its window closed where it started.
- **A new operation, `REANCHOR_WORKSPACE`, anchors an existing workspace to the current key.**
  - billing-api signs it with the current key. It names the workspace's own app drive and ledger. The reducer refuses it on a retired workspace or one that names another drive or ledger.
  - The index counts a re-anchor only when its signer anchors at that re-anchor's ordinal, and only when it names the same app drive and ledger as the workspace's `BOOTSTRAP`. The workspace keeps its `BOOTSTRAP` ordinal, so the earliest workspace still wins.
- **Only a host operator listed in `ADMINS` can re-anchor,** with the `billingReanchorWorkspace` mutation.
  - It re-anchors only the workspace the normal lookup trusts. No lookup bypasses a cutoff, so it never adopts an organization a key set up after its cutoff, whatever its name.
  - The operator confirms that workspace's id. Without the id, or with another one, the mutation writes nothing and its error names the trusted workspace, with the signer and ordinal of its `BOOTSTRAP`.
  - The organization's name is checked too, as a typo guard.
  - Re-anchoring a workspace the current key already anchors changes nothing.
- **The index and billing-api must agree on the trusted dids and on which key is current.** If a replica disagrees, Billing answers `UNAVAILABLE` until all replicas run the same key configuration.

## Consequences

- **Gains:**
  - A leaked key cannot set up an organization once it is rotated out, even while it stays listed. A transient misconfiguration on any replica cannot change that, and neither can a crash in `clear()`.
  - A key that leaked at an unknown earlier time is handled by lowering its cutoff.
- **Rotation is a procedure.** The operator stops billing writes, reads the operation index head, records the old key with that cutoff, and restarts every replica together (`BILLING-OPERATOR.md`).
  - A cutoff read too early drops organizations set up after it. They read as `unconfigured`, and you re-anchor them while the key is listed with a corrected cutoff. A lower cutoff takes effect, but the index never raises one: to correct a cutoff that is too low, change the row in `billing_index_signer_cutoff` by hand.
  - A cutoff read too late keeps whatever a leaked key signed before it.
- **Replicas with separate operation stores** assign different ordinals to the same operation. A cutoff is valid only for the store it was read from. This design assumes replicas share one reactor store and one read-model store, as 07c SM1 already does.
- **Upgrading from ADR 0011's behaviour** (a did already listed and fully trusted) needs an audit. Anything the old key signed up to the recorded cutoff counts, so list its candidate and re-anchor rows and compare them with the organizations you know before you record the cutoff (review L3).
- **Losing records:**
  - Wiping the read-model store loses the rotation record that is not in the configuration: keys that left unlisted, and reinstatement windows. After a wipe, every replica must start with the intended configuration. A reinstated key that was rotated out again must have its organizations re-anchored to the current key before its cutoff is lowered back to the original.
  - The simplest safe practice is never to reinstate a key, and to rotate to a fresh one instead.
- **After a rotation,** the operator re-anchors every organization and then drops the old did. A leaked key stops mattering once it is dropped. An organization that is never re-anchored keeps working while its key stays listed with its cutoff. It disappears from Billing (`unconfigured`) when that key is dropped. Re-anchoring it later, with the key listed again, brings it back.
- **The organization name is not a security control (review L4).** For a forged workspace the attacker chose it. It only guards against typos. The protection is that the lookup honours every cutoff and that the operator confirms the workspace id after seeing who signed its `BOOTSTRAP` and when.
- **A retirement signed by an earlier key still counts at any time (review L5).** It can only hide a workspace, and billing-api also reads `retired` on the document. Replayed operations carry no reducer `error`, so on a rebuild a refused `RETIRE_WORKSPACE` would count. This is safe only while protected, ownerless workspaces cannot receive outside operations. Nothing found lets an attacker store one in a legitimate workspace. Applying cutoffs to retirements would also leave stuck `INDEX_CATCHING_UP` states, so it is not done.
- **The cutoff does not cover current-key operations replayed into a recreated document id (review L6).** v2 signatures bind only the document id and branch. This reactor (`@powerhousedao/reactor` 6.3.0-dev.24) does not let a removed id be created again:
  - A deleted document keeps its operations, so a new `CREATE_DOCUMENT` at revision 0 fails with `DocumentAlreadyExistsError` (`node_modules/@powerhousedao/reactor/dist/forwarding-logger-B7Su3_NT.js:2444`).
  - The executor refuses operations on a deleted document with `DocumentDeletedError` (`dist/drive-container-types-D-SvM6nM.js:1440`, `:1499`, `:4091`).
  - A purged document leaves a tombstone in `document_purges` (`forwarding-logger-B7Su3_NT.js:785`). Every append to a tombstoned id but the purge marker is refused with `DocumentPurgedError` (`:2433`, `:2551`).
  - The guarantee therefore rests on the reactor. It is lost if the reactor store is replaced or its tombstones are removed by hand.
