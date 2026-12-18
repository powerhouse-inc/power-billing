# 0027. Administrators paying their own invoices is an organization setting

Status: accepted
Date: 2026-12-18
Amends: [0026](0026-admins-reviewing-their-own-invoices.md)

## Context

ADR 0026 lets an organization allow an administrator to review their own invoice, but keeps paying it closed to them. In a small organization the administrator is often also the only person who pays, so an invoice they submit and accept still waits for a payment nobody else can make.

## Decision

"Only another payment operator can pay your invoice" is the fourth organization policy, the payment counterpart of ADR 0026's. It is on by default, and a workspace stored before this decision, which has no value for it, reads it as on.

Turning it off follows ADR 0013: an administrator asks, and a different administrator confirms. Turning it back on takes effect at once. It is separate from ADR 0026's policy: an organization can allow either one, both, or neither.

While it is off, an administrator who is also a payment operator may take every payment decision on their own invoice: schedule it, record it, report a problem with it, pay it again and close it. Their own invoice appears in their payment queue. As the owner they still confirm receipt or report a problem with a sent payment.

Nothing else changes:

- A payment operator who is not an administrator still cannot pay their own invoice.
- "Payment must be made by someone other than the approver" (ADR 0002) still applies. An administrator who accepted their own invoice under ADR 0026 cannot also pay it while that policy is on.

As for every decision, the workspace's `BEGIN_TRANSITION` checks it. The API and the app only predict it.

## Consequences

- A one-person finance team that is also an administrator can process their own invoices end to end, once a second administrator has agreed to it.
- With ADR 0026's policy and this one off, and ADR 0002's off, one administrator can submit, accept and pay their own invoice. This is the outcome ADR 0013 guards against, which is why turning each of them off needs a second administrator. The change history records who asked and who confirmed.
- An organization with one administrator cannot turn the policy off until it adds a second (ADR 0013).
