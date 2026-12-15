# 0010. One workspace document, separate production identities, visible directory history

Status: accepted
Date: 2026-12-15

## Context

The organization's team list, roles, settings and submission register need a home, and the server must apply rules that span them without races. Server operators bypass document permissions, and the server signs the finance actions it writes.

## Decision

- One Billing workspace document per organization holds the directory, the settings and the submission register. The reactor applies one document's changes one at a time, so its reducers enforce every rule that could race. It grows about 1 KB per submission; splitting it per contributor is a later change if needed.
- In production the billing administrator uses a different wallet from the host operators listed in `ADMINS`, and the organization Switchboard signs with a dedicated service identity rather than a person's login. Local testing may use one identity for both.
- Administrators see a read-only history of directory and setting changes: who changed what and when.

## Consequences

- The operator guide states the production identity setup.
- Directory history is read from the workspace document's operations, so it needs no separate store.
