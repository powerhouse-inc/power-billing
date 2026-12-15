# 0006. Reviewers keep read access to the invoices they decided

Status: accepted
Date: 2026-12-15

## Context

Access to each published invoice is granted per document. A reviewer who accepted or returned an invoice may later be asked to explain the decision.

## Decision

A reviewer keeps read access to the invoices they personally accepted, returned or rejected, listed as "Decided by you". The access ends when they lose the reviewer role or leave the organization. Apart from these, reviewers read only the invoices currently waiting for review.

## Consequences

- Reviewers can stand behind their own decisions without seeing invoices they never handled.
- Role and membership changes must revoke these grants.
