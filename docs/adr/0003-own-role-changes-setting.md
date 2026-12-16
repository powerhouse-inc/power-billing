# 0003. Admins changing their own roles is an organization setting

Status: accepted; amended by [0013](0013-turning-a-policy-off-needs-a-second-admin.md)
Date: 2026-12-15

## Context

Admins edit the team directory. An admin could give themselves the reviewer or payments role at any time, so one admin acting alone could approve an invoice.

## Decision

The Billing document holds an organization setting, off by default: "Only another admin can change your roles." When it is on, an admin's change to their own roles is refused with a clear reason.

## Consequences

- An admin can turn the setting off again; every change to it is recorded with author and time.
- An organization that turns it on needs a second admin to change any admin's roles.
