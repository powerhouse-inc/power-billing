# 0002. Separating approver and payer is an organization setting

Status: accepted; amended by [0013](0013-turning-a-policy-off-needs-a-second-admin.md)
Date: 2026-12-15

## Context

A member with both the reviewer and payments roles could accept an invoice and then pay it, so one person could approve and send money. Small teams often have one finance person; larger ones want a second check.

## Decision

The Billing document holds an organization setting, off by default: "Payment must be made by someone other than the approver." When it is on, the member who accepted an invoice cannot schedule its payment, record it, report a problem with it, pay it again or close it. The API refuses with a clear reason.

## Consequences

- One-person finance teams are not blocked.
- Each invoice's history records who accepted it and who paid it whether or not the setting is on.
- Changing the setting is an admin operation recorded in the Billing document's history.
