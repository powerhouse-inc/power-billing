# 0004. Payment problems are resolved with the invoice model's operations

Status: accepted
Date: 2026-12-15

## Context

Finance could report a payment problem, after which an invoice had no way forward. The `powerhouse/invoice` model already defines the steps out of that state.

## Decision

Billing offers three actions, each an operation of the invoice model:

- Finance, _Pay again_: `REAPPROVE_PAYMENT` returns the invoice to Accepted so the payment can be scheduled again.
- Finance, _Close payment_: `CLOSE_PAYMENT` with the reason Underpaid, Overpaid or Cancelled. A closed payment can be reopened with _Pay again_.
- The contributor, _Report a problem_: `REPORT_PAYMENT_ISSUE` once the payment was sent, next to _Confirm receipt_.

## Consequences

- The protocol gains these commands; existing commands do not change.
- The separation setting of decision 0002 applies to the finance actions.
