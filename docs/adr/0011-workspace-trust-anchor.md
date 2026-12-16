# 0011. A dedicated billing key anchors each organization's workspace

Status: accepted; amended by [0019](0019-rotated-billing-keys-and-re-anchoring.md)
Date: 2026-12-15

## Context

billing-api finds an organization's Billing workspace from the app drive members open. Any signed-in user can create a `billing/workspace` document and send it actions through the generic reactor API, and the Switchboard signs those actions with its own host key. So "signed by the host" cannot prove that billing-api wrote an operation: a forged workspace could claim a real organization's app drive.

## Decision

billing-api signs `BOOTSTRAP` and `RETIRE_WORKSPACE` with its own key, K, loaded from `BILLING_SIGNER_PRIVATE_KEY` and never stored in `.ph/`. The billing-index processor lists candidate workspaces only from operations signed by K, with `BILLING_SIGNER_PREVIOUS_DIDS` allowing a key rotation. Before using a candidate, billing-api checks the document itself: its type, that it names this app drive and its ledger, that it is not retired, that it is ownerless and protected, and that its only parent is the ledger drive. Without K, billing-api refuses to serve (UNAVAILABLE).

Rejected:

- A relationship from the app drive to the workspace: every edge from a drive adds its target to that drive's sync collection, so every member would sync the whole workspace, and the reverse edge can be forged with read access.
- Trusting ownerless, protected documents alone: a document pushed by sync while default protection was off has no protection row and later reads as ownerless.

## Consequences

- Every organization Switchboard needs K in its environment. `scripts/billing-signer-key.mjs` creates one for local use; the operator guide covers production and rotation.
- Generic writes are still signed with the host key, never with K, and a K signature names its document, so a member cannot forge or copy one.
