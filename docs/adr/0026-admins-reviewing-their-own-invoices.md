# 0026. Administrators reviewing their own invoices is an organization setting

Status: accepted; amended by [0027](0027-admins-paying-their-own-invoices.md)
Date: 2026-12-18
Amends: [0013](0013-turning-a-policy-off-needs-a-second-admin.md)

## Context

Nobody reviews or pays their own invoice. In a small organization the administrator is often also the only reviewer, and submits invoices too. Every invoice that administrator submits waits for a review nobody else can give. Paying stays a separate question: an organization that wants one person to approve and another to pay already has ADR 0002.

## Decision

"Only another reviewer can review your invoice" is the third organization policy. It is on by default, so an organization that never changes it keeps the rule it had. Workspaces stored before this decision have no value for it, and a missing value counts as on.

Turning it off weakens a safeguard, so it follows ADR 0013: an administrator asks, and a different administrator confirms. Turning it back on takes effect at once.

While it is off, an administrator who is also a reviewer may accept or reject their own invoice. Their own invoice appears in their review queue. Nothing else changes:

- A reviewer who is not an administrator still cannot review their own invoice.
- Nobody schedules, records, or resolves payment of their own invoice, whatever the policies say.

The workspace's `BEGIN_TRANSITION` checks the policy, as it checks every decision. The API and the app only predict what it allows.

## Consequences

- A small organization can process an administrator's invoices without a second reviewer, once two administrators have agreed to that.
- An organization with one administrator cannot turn the policy off. It has to add a second administrator first (ADR 0013).
- An invoice an administrator accepted themselves still needs someone else to pay it. With "Payment must be made by someone other than the approver" on, that was already true for invoices they accepted.
- The change history records the request, the confirmation and anyone who turns the policy back on.
