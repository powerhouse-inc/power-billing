# 0008. Removed members keep a narrow view of their own invoices

Status: accepted
Date: 2026-12-15

## Context

An admin may remove a member who still has invoices waiting for review or payment, for work already done.

## Decision

Their invoices stay in the queues and stay payable. The former member can still read their own submitted invoices, confirm receipt and report a payment problem. They cannot submit new invoices or see anything else in the organization, and removal takes effect at once for everything else.

## Consequences

- Admins can remove someone at any time, including when they leave on bad terms.
- The billing API needs a path for former members limited to their own invoices.
- The same holds for a member who lost the contributor role: the owner of an invoice can always confirm receipt and report a payment problem on it. Submitting a new invoice needs the contributor role.
