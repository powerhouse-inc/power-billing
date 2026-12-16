# 0012. The device keeps only trust ids in browser storage

Status: accepted
Date: 2026-12-16

## Context

ADR 0001 keeps billing state in document models. Ticket 10 moved the private side's draft links and workspace registry from browser storage into a private-index document. A review then showed that a document cannot vouch for itself: Powerhouse syncs local documents by default, so an index that arrives by sync, from a personal Switchboard or anyone who can write to it, could claim to be this device's index and steer new private drafts into a drive that syncs with the organization.

## Decision

The browser keeps one thing outside documents: the ids of the private-index documents this device created, per account (`ph-billing:device-index:v1:<account>`). _(ADR 0021 adds `ph-billing:private-index:v2:<account>` for indexes made with no drive; both lists are read.)_ Billing trusts an index only if its id is in that list. All business data (links, settings, drafts) stays in documents, and destination settings are checked against the organization's hosts every time they are used. The old browser-storage entries are read once to migrate them, then removed.

## Consequences

- Clearing browser storage makes the device forget which indexes it trusts; the drafts stay in their drives and Reset starts a fresh device index. _(Since ADR 0021, device-only drafts are in no drive: they stay in the browser until site data is cleared.)_
- This is the only exception to ADR 0001 on the private side; anything else kept in browser storage needs its own record.
- Since the 2026-12-16 private fix pass (M2), the same storage also keeps, for the whole device, the id and origin of every organization drive Billing was opened on (`ph-billing:organization-hosts:v1`), so a personal Switchboard is refused if it is any of those hosts, whichever organization is open; clearing site data forgets them too.
