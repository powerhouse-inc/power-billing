# 0016. A contributor keeps one private profile in the private workspace

Status: accepted
Date: 2026-12-16

## Context

Contributors type their legal entity details and payment routing into every new invoice draft. The spec conversation sketched a reusable "My profile" in the private workspace for these details. ADR 0001 requires billing state to live in document models. A profile holds private contact and payment data that the organization should see only when the contributor submits an invoice.

## Decision

A contributor keeps one private profile: legal entity name, address, tax ID and company registration, contact email and phone, and payment routing (a bank account and/or a crypto wallet) with the same fields as the Invoice v2 issuer and payment routing.

- The profile is a `billing/contributor-profile` document in the contributor's private workspace: the device-only drive, or their personal Switchboard drive when connected. _(Replaced by ADR 0021: on the device the profile is a loose document, in no drive, named by the private index.)_
- New private drafts start with the issuer and payment routing prefilled from the profile. Existing drafts are not changed.
- The profile is private. It reaches the organization only as the issuer and payment routing fields of an invoice the contributor submits.
- Former members and people without organization access can open and edit their profile too.
- This decision does not add the Receipts or Timesheets libraries. They wait for private draft files.

## Consequences

- Editing the profile changes new drafts only. A draft keeps the issuer and payment routing it received when it was created.
- Profile storage follows the private workspace rules: Reset starts a fresh private workspace, and the profile document never goes to the app drive or the organization Switchboard.
- The submitted invoice remains the organization's own copy. Later profile edits do not change published invoices.
