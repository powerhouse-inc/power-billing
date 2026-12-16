# 0013. Turning a policy off needs a second administrator

Status: accepted
Date: 2026-12-16
Amends: [0002](0002-approver-payer-separation-setting.md), [0003](0003-own-role-changes-setting.md)

## Context

The two organization policies are safeguards: "Payment must be made by someone other than the approver" (ADR 0002) and "Only another admin can change your roles" (ADR 0003). Under ADR 0002 and 0003 one administrator can turn either of them off alone. An administrator could turn off "Only another admin can change your roles", give themselves the reviewer and payments roles, and turn off approver and payer separation. One person could then accept an invoice and pay it, which is the outcome the policies exist to prevent. The change history would record it, but only after the fact.

## Decision

Turning a policy off is a request that a second administrator must confirm. Turning a policy on still takes effect at once.

- An administrator asks to turn off one or both policies. Nothing changes yet. The workspace records the request, the policies it would turn off, who asked and when.
- A different administrator confirms the request, and the named policies turn off. The administrator who asked cannot confirm it.
- Any administrator can cancel the request. The one who asked withdraws it, and another administrator declines it.
- The workspace holds at most one open request. A second request is refused until the first is confirmed or cancelled.
- A confirmation turns off only the policies the request names and leaves the other policy as it is then.
- The change history records who asked, who confirmed or cancelled, and when.

The rule applies to both policies, at all times.

## Consequences

- No single administrator can weaken the organization's safeguards. Turning on a policy, which makes the organization stricter, is never delayed.
- An organization with one administrator cannot turn a policy off until it adds a second one. A request is refused while no other administrator exists, so no request waits for a confirmation nobody can give. Adding another administrator changes someone else's roles, so "Only another admin can change your roles" does not block it.
- Adding an administrator is still a one-administrator change. An administrator could add a second identity they control and confirm their own request with it. The change history shows who added that administrator and who confirmed, but Billing cannot tell that two addresses belong to one person.
- The ADR 0002 and 0003 consequence "an admin can turn the setting off again" now means "two admins can".
- A request stays open until it is confirmed or cancelled. It does not expire, and every administrator sees it in Settings.
