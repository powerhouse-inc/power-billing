# 0019. A rotated billing key keeps old organizations but never starts new ones

Status: accepted (revised after security reviews 31 and 31b, tickets 31b and 31c)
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
- **A listed key without a valid cutoff anchors nothing.** The index logs `SIGNER_CUTOFF_MISSING`. A did listed twice keeps the lower cutoff. A did listed once without a valid cutoff gets none.
- **The index stores the cutoffs in `billing_index_signer_cutoff` and only adds or lowers them.**
  - A later configuration with a lower cutoff lowers it. A stale one with a higher cutoff changes nothing.
  - A key that leaves without being listed is recorded with no cutoff. It then anchors nothing and can never become current again by mistake.
- **`clear()` drops only the tables a replay rebuilds:** `billing_candidates`, `billing_retirements` and `billing_reanchors`. The trust set and the rotation record stay. A crash or a concurrent processor setup in the middle of `clear()` therefore loses nothing. A read model rebuilt from nothing gets the cutoffs back from the configuration.
- **A rotated-out key never becomes current again by itself.**
  - A boot whose current key is recorded as rotated out trusts nothing and writes nothing (`SIGNER_ROTATED_OUT` in the log). The shared store keeps its trust set, so a stale replica, a restored secret or a rollback can neither reopen that key nor freeze the real current key.
  - That holds for keys the index has recorded. A replica that starts with a key it has never seen cannot be told from a rotation: that key becomes current, and the real current key is recorded as dropped. It fails closed, and the runbook's recovery restores the real key (review 31b, L-D). Refusing such a boot would also refuse a rotation in which the old key was not listed, so it is not done.
  - The index stores the current key explicitly (`billing_index_signer_current`). Every lookup refuses (`SIGNER_MISSING`, so billing-api answers `UNAVAILABLE`) if that key is missing, ambiguous, not trusted, or rotated out and not reinstated.
- **Reinstating a rotated-out key is an explicit operator action:** `BILLING_SIGNER_REINSTATE=did@<from>`.
  - It is accepted only for the configured current key, and only if `from` is at or above every ordinal that key was ever trusted up to. It is refused if the index already holds a row that key signed above `from`.
  - The key then anchors rows above `from` only, and its earlier cutoff stays. Rows between the cutoff and `from` never count, also after the key is rotated out again (its window is closed at the new cutoff).
  - A reinstated key rotated out without a cutoff has its window closed where it started.
- **A new operation, `REANCHOR_WORKSPACE`, anchors an existing workspace to the current key.**
  - billing-api signs it with the current key. It names the workspace's own app drive and ledger. The reducer refuses it on a retired workspace or one that names another drive or ledger.
  - The index counts a re-anchor only when its signer anchors at that re-anchor's ordinal, only when it names the same app drive and ledger as a `BOOTSTRAP` row of the workspace, and only when it was stored after that row. The reducer accepts a re-anchor only once the workspace is set up, so this costs nothing valid.
  - The workspace keeps its `BOOTSTRAP` ordinal if a billing key anchored that `BOOTSTRAP`, by the rotation record, whether or not that key is still listed. So an organization re-anchored after a rotation keeps its place, and the earliest workspace still wins. Otherwise it ranks at its earliest counted re-anchor. A workspace someone set up earlier with any other key therefore never outranks an organization that already existed when a leaked key re-anchored it.
- **The index never reads an operation's `error`.**
  - The reactor's operation index stores no `error`. A rebuild, a new processor's catch-up and the reactor's sweep of operations the live path missed all deliver a refused operation without it. Only the live path carries it.
  - So the index records a validly signed `BOOTSTRAP`, `RETIRE_WORKSPACE`, `REANCHOR_WORKSPACE` and deletion whether the reducer refused it or not. It builds the same rows live and after any replay, and the operator's audit queries see every row a lookup can count.
  - A refused operation counts only as far as the same signature would if the reducer had accepted it at the same ordinal. The cutoff applies to its ordinal, and a re-anchor never vouches for a `BOOTSTRAP` stored after it. billing-api still accepts a candidate only if the document's own state names that app drive and ledger and is not retired.
  - An authorization denial (`deniedReason`) is stored in the operation index, so the index skips it on every path. A deletion forgets only the document whose stream holds it.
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
- **Rotation is a procedure.** The operator stops billing writes, reads the operation index head and the stop time, records the old key with that cutoff, and restarts every replica together (`BILLING-OPERATOR.md`).
  - With one reactor store and the cutoff read after every replica stopped, nothing the old key signed for the operator lies above the cutoff. A `BOOTSTRAP` by that key above it was stored after the rotation: it is a forgery, and the operator never raises the cutoff for it (review 31b, M-C).
  - A cutoff read too late keeps whatever a leaked key signed before it.
- **A raise is global.** It adopts everything the key signed up to the new cutoff, on every app drive, refused operations included. The index never raises a cutoff, and it cannot tell a raise by hand from the first record. The runbook allows one only for separate stores: on the operation's server-assigned `writeTimestampUtcMs`, in the store that wrote it first, before the recorded stop time, and only after the operator matched every row of that key between the old and the new cutoff. Never on Billing's `bootstrappedAt` or the signed `at`: the signer chose them.
- **Replicas with separate operation stores** assign different ordinals to the same operation. A cutoff is valid only for the store it was read from. This design assumes replicas share one reactor store and one read-model store, as 07c SM1 already does.
- **Upgrading from ADR 0011's behaviour** (a did already listed and fully trusted) needs an audit. Anything the old key signed up to the recorded cutoff counts, so list its candidate and re-anchor rows and compare them with the organizations you know before you record the cutoff (review L3).
- **Losing records:**
  - Wiping the read-model store loses the rotation record that is not in the configuration: keys that left unlisted, and reinstatement windows. After a wipe, every replica must start with the intended configuration. A reinstated key that was rotated out again must have its organizations re-anchored to the current key before its cutoff is lowered back to the original.
  - The simplest safe practice is never to reinstate a key, and to rotate to a fresh one instead.
- **After a rotation,** the operator re-anchors every organization and then drops the old did. A leaked key stops mattering once it is dropped. The background sweep lists every app drive with a `BOOTSTRAP` or a re-anchor by a trusted key, so a re-anchored organization keeps its repairs and `READ` reconciliation after the drop (review 31b, M-B). An organization that is never re-anchored keeps working while its key stays listed with its cutoff. It disappears from Billing (`unconfigured`) when that key is dropped. Re-anchoring it later, with the key listed again, brings it back.
- **The organization name is not a security control (review L4).** For a forged workspace the attacker chose it. It only guards against typos. The protection is that the lookup honours every cutoff and that the operator confirms the workspace id after seeing who signed its `BOOTSTRAP` and when.
- **A retirement signed by an earlier key still counts at any time (review L5).** It can only hide a workspace, and billing-api also reads `retired` on the document. The index counts a refused `RETIRE_WORKSPACE` too, live and after a rebuild. This is safe only while protected, ownerless workspaces cannot receive outside operations. Nothing found lets an attacker store one in a legitimate workspace. Applying cutoffs to retirements would also leave stuck `INDEX_CATCHING_UP` states, so it is not done.
- **Counting refused operations has these effects, the same live and after a rebuild (review 31b):**
  - A refused `BOOTSTRAP` gives a candidate. billing-api refuses it unless the document's state names the same app drive and ledger, which another, accepted `BOOTSTRAP` must have set. It then counts at the refused one's ordinal, signed by its signer: what that signer could do with an accepted `BOOTSTRAP` there.
  - A refused re-anchor of a retired workspace vouches for it. billing-api never accepts a retired workspace, but on a drive with no other organization it answers `INDEX_CATCHING_UP` instead of none. A re-anchor accepted before the retirement does the same.
  - A deletion stored with `error` forgets the workspace. Only a writer the workspace's protection allows can store one; a denial carries `deniedReason` and is skipped.
- **The cutoff does not cover current-key operations replayed into a recreated document id (review L6).** v2 signatures bind only the document id and branch. This reactor (`@powerhousedao/reactor` 6.3.0-dev.24) does not let a removed id be created again:
  - A deleted document keeps its operations, so a new `CREATE_DOCUMENT` at revision 0 fails with `DocumentAlreadyExistsError` (`node_modules/@powerhousedao/reactor/dist/forwarding-logger-B7Su3_NT.js:2444`).
  - The executor refuses operations on a deleted document with `DocumentDeletedError` (`dist/drive-container-types-D-SvM6nM.js:1440`, `:1499`, `:4091`).
  - A purged document leaves a tombstone in `document_purges` (`forwarding-logger-B7Su3_NT.js:785`). Every append to a tombstoned id but the purge marker is refused with `DocumentPurgedError` (`:2433`, `:2551`).
  - The guarantee therefore rests on the reactor. It is lost if the reactor store is replaced or its tombstones are removed by hand.
