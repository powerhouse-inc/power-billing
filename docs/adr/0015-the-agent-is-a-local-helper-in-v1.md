# 0015. The Agent is a local, read-only helper in v1

Status: accepted
Date: 2026-12-16

## Context

Billing's "Ask the agent" panel and full-screen Agent answer questions about invoices. The spec conversation pictured an assistant over the billing records. A live AI model would need the invoices, names, amounts and payment details a user may see sent to an outside service. Who runs that service, what it keeps and which records it may receive are decisions Billing has not made.

## Decision

In v1 the Agent stays a local, read-only helper (`editors/billing/components/BillingAssistant.tsx`).

- It answers only from the entries already loaded for the signed-in user, after billing-api's role checks.
- It makes no network calls and changes nothing. It does not draft, submit, decide or pay.
- It resets when the user's roles or private storage change, and its suggested prompts follow the user's roles.

## Consequences

- No invoice data leaves the browser through the Agent, and it can never show a record the user could not open anyway.
- Its answers come from fixed rules over those entries (totals by currency, finding invoices, payment stages), not from a language model.
- A live AI assistant needs its own decision first: the service and its data retention, what records it may receive per role, and whether it may act or only answer.
