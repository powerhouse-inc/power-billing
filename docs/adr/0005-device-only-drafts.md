# 0005. Drafts kept in the browser get a warning and a download, not a move

Status: accepted
Date: 2026-12-15

## Context

A contributor's private space is either this browser only or their own Switchboard. Drafts in the browser are lost if its storage is cleared, and could not be moved to a personal Switchboard set up later.

## Decision

This release does not move drafts. The browser-only space says plainly that drafts live only on this device, and offers to download each draft as a file that can be imported again. Moving drafts to a personal Switchboard is a later ticket.

## Consequences

- Submitted invoices are safe regardless, because the published copy lives in the organization's ledger.
- The move, when built, must copy each draft with its history and confirm it arrived before removing the browser copy.
