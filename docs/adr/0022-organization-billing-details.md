# 0022. The organization's billing details live in the Billing workspace and fill in the payer of a new draft

Status: accepted
Date: 2026-12-16

## Context

A new private draft takes its issuer ("From") from the contributor's private profile (ADR 0016), but every contributor typed the organization's bill-to party ("To") by hand. The Billing workspace held only the organization's display name.

## Decision

The organization's billing details (legal name, tax ID, company registration number, address with street, line 2, city, state/province, postal code and ISO 3166-1 alpha-2 country, billing email, optional phone) are a `billingDetails` field of the `billing/workspace` document, set with a new `SET_BILLING_DETAILS` operation (Billing API command `setBillingDetails`).

- **Shared, not private.** The details describe the organization, are the same for every contributor, and are not secret from members. They sit with the directory and policies in the one document the organization already controls (ADR 0001, ADR 0010), not in each contributor's private space (ADR 0005, ADR 0021), so there is one copy to keep right.
- **Who changes and reads them.** Only an administrator: the reducer refuses anyone else (`FORBIDDEN`), and the Billing API checks the role, the directory revision and the input, then dry-runs the action before dispatch, like `setPolicies`. Every field is trimmed and length-bounded, the legal name is required, the email must look like an address, and the country must be an exact code (`isCountryCode`, never the fuzzy name lookup). Each change is a directory history entry (`billingDetailsUpdated` with the changed fields). Every current member reads them in the workspace view and under Settings → Organization; former members and non-members get `null`.
- **Draft prefill.** When a contributor creates a draft, the browser takes `billingDetails` from the workspace it already has and fills the invoice's `payer` with `editPayer`, in the same batch as the profile's issuer prefill, after the empty draft passed the isolation check (ADR 0021). The invoice model keeps one id per party, so the tax ID is used and the company registration number only when there is no tax ID, as the issuer prefill does. With no details, the payer stays empty. The contributor can edit both parties; existing drafts are never changed.
- **No new model version.** The field is optional and the operation is new, so documents that exist read as `billingDetails: null` and replay unchanged.

## Consequences

- A change to the details reaches new drafts only; drafts and published invoices keep the payer they had.
- An administrator who is not a contributor can save a private profile that nothing uses; the Private workspace tab tells them to add themselves as a Contributor to create their own invoices.
