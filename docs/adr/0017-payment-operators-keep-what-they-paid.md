# 0017. Payment operators keep read access to the invoices they paid

Status: accepted
Date: 2026-12-16

## Context

Access to each published invoice is granted per document. A payment operator reads an invoice while it is in the payment queue or closed. Once the contributor confirms receipt, the invoice leaves the queue and the payment operator who paid it lost access. They could not answer questions about a payment they made, or see what they paid each month. ADR 0006 already lets a reviewer keep the invoices they decided.

## Decision

A payment operator keeps read access to the invoices they paid, listed on the Payments page under "Paid".

- Paying means scheduling or recording the payment. The workspace records who did each, as the actor of the `PAYMENT_SCHEDULED` and `PAYMENT_RECORDED` events. Reporting a problem, closing or paying again is not paying.
- The access lasts whatever the invoice's status, for example `PAYMENTRECEIVED` or `PAYMENTCLOSED`.
- The access ends when they lose the payments role or leave the organization. Billing removes it before the directory change is written, as for every other access.
- The Paid list shows totals per currency for this month ("Paid this month") and each earlier month. A payment counts in the month it was recorded as sent. Payments not sent yet, with a problem or closed are left out of the totals.
- Contributors still see only their own invoices. The admin role alone still sees none. Nobody pays their own invoice.

## Consequences

- Payment operators can stand behind their own payments without seeing payments they never handled.
- Two payment operators can both keep an invoice when one scheduled it and the other recorded it.
- Role and membership changes must revoke these grants, like the reviewer grants of ADR 0006.
- `SubmissionSummary` gains `paidAt`, and the workspace gains a `paid` list. Older clients ignore both.
