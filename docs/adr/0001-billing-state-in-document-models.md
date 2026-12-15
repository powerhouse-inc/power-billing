# 0001. Billing state lives in document models

Status: accepted
Date: 2026-12-15

## Context

Billing first kept the team directory and submitted invoices in relational tables owned by the billing API. Powerhouse apps keep their data in documents: the reactor stores every change as a signed operation, syncs it, and serves reads from its read models.

## Decision

All billing state lives in Powerhouse documents.

- A submitted invoice is a `powerhouse/invoice` document. When a contributor submits, the server publishes a new document holding only the issued state into a finance ledger drive. The contributor's private draft keeps its full history; the published copy starts its own history at the submission.
- The team directory, roles, organization settings and the registry of submissions live in a Billing document model.
- Relational tables exist only as processor read models that can be rebuilt from the documents.
- The billing API stays the only way members reach billing data. It creates and changes the documents on their behalf after checking who they are.

## Consequences

- Every change has an author, a time and a place in a document's history, which serves as the audit trail.
- The ledger drive must not give any member inherited read access to other members' invoices; access is granted per document.
- Queues and lookups that span documents need a processor read model.
