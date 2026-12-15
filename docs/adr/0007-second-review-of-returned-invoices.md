# 0007. A returned invoice is corrected as a new published version

Status: accepted
Date: 2026-12-15

## Context

A reviewer can return an invoice for correction. The contributor fixes it and submits it again, and a reviewer must be able to see what changed.

## Decision

1. A reviewer decides with a required reason: _Return for correction_, or _Reject for good_, which closes the invoice number.
2. The contributor's private draft shows the return, its reason and who returned it, and becomes editable again.
3. _Resubmit correction_ keeps the invoice number and requires a one-line note on what changed.
4. The server publishes a new invoice document holding only the corrected state. The Billing document records that it replaces the returned version, which stays unchanged and read-only. Only the newest version can be paid.
5. The correction is marked "Correction · round N" and keeps its place in the review queue by the first submission date. The reviewer sees the return reason, the note, each changed field old and new, line items added, removed or changed, the total before and after, and attachments added or removed, and can open the previous version.
6. Any reviewer may decide; the one who returned it sees it flagged "Returned by you". While it waits, every reviewer can read every version of the invoice; the deciding reviewer keeps that access afterwards (0006). A contributor never reviews their own invoice.
7. Rounds are unlimited, and each is recorded with author and time.

## Consequences

- The returned version is kept as evidence of what was rejected.
- The comparison is computed from the two published documents.
