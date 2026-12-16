# 0019. A rotated billing key keeps old organizations but never starts new ones

Status: accepted
Date: 2026-12-16
Amends: [0011](0011-workspace-trust-anchor.md)

## Context

ADR 0011 anchors each organization's Billing workspace with the billing key. To rotate the key, the operator lists the old key's did in `BILLING_SIGNER_PREVIOUS_DIDS`. The index then trusted a listed key exactly like the current one. So a leaked key that stays listed can still set up a new organization's workspace. The old key also has to stay listed for as long as any organization it set up exists, because nothing can move an organization to the new key.

## Decision

- Only the current billing key sets up a new organization. A key listed in `BILLING_SIGNER_PREVIOUS_DIDS` keeps vouching for the workspaces it anchored before it stopped being current, and for nothing it signs after that.
- The index records the moment each key stops being current as a cutoff: the last operation ordinal that key anchored. The reactor assigns ordinals as it stores operations, so no signer can choose one. A key that leaves without being listed gets its cutoff too, so listing it later reopens nothing. Rebuilding the index with `clear` keeps the cutoffs.
- A new operation, `REANCHOR_WORKSPACE`, anchors an existing workspace to the current key. billing-api signs it with the current key. It names the workspace's own app drive and ledger, and the reducer refuses it on a retired workspace or one that names another drive or ledger.
- The index counts a re-anchor only when its signer is the current key, or an earlier key before its cutoff, and only when it names the same app drive and ledger as the workspace's `BOOTSTRAP`. The workspace keeps its `BOOTSTRAP` ordinal, so the earliest workspace still wins.
- Only a host operator listed in `ADMINS` can re-anchor, with the `billingReanchorWorkspace` mutation. It re-anchors the workspace Billing already trusts for that drive, never an id from input. The operator types the organization's name to confirm. Re-anchoring a workspace the current key already anchors changes nothing.
- The index and billing-api must agree on which key is current. If a replica disagrees, Billing answers `UNAVAILABLE` until all replicas run the same key configuration.

## Consequences

- A leaked key cannot set up an organization once it is rotated out, even while it stays listed.
- After a rotation, the operator re-anchors every organization and then drops the old did. A leaked key stops mattering once it is dropped.
- An organization that is never re-anchored keeps working while its key stays listed. It disappears from Billing (`unconfigured`) when that key is dropped. Re-anchoring it later, with the key listed again, brings it back.
- A retirement signed by an earlier key still counts at any time. It can only hide a workspace, and billing-api also reads `retired` on the document.
- If the read model is rebuilt from nothing, the cutoffs are lost. Earlier keys then vouch for nothing, and their organizations read as `unconfigured` until re-anchored. The re-anchor mutation still finds such an organization: when no workspace is trusted, it looks at workspaces an earlier listed key anchored, whatever their cutoff. The document checks and the name confirmation still apply.
- An organization set up just before the rotation, whose `BOOTSTRAP` the index had not processed yet, also reads as `unconfigured` until re-anchored.
- Making a rotated-out key current again lifts its cutoff. Do this only for a key that was never leaked.
