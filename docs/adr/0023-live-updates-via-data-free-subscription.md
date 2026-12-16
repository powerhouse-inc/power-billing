# 0023. Live updates use a data-free change subscription with polling as fallback

Status: accepted
Date: 2026-12-16

## Context

When finance accepts, returns, or records payment on an invoice—or an administrator changes the directory or policies—another member's open Billing screen refreshed only when its window regained focus (throttled to 15 s) or on a 60 s timer. People working side by side expect the other screen to update within about a second.

## Decision

`billing-api` serves a GraphQL subscription `billingChanged(driveId: String!): BillingApiChangeEvent!` over Switchboard's `/graphql/subscriptions` WebSocket endpoint (`graphql-ws`).

- **No data in the event.** Each event carries only `{ seq, at }`—a per-subscription counter and the server ISO timestamp. It carries no invoice, submission, member, role, policy, or organization data. When a client receives an event, it reloads `billingWorkspace(driveId)` over the normal authenticated HTTP path.
- **Why no data.** Every per-role projection, correction-chain visibility check, and redaction rule already lives in `billingWorkspace` (`view.ts`). Keeping the push channel data-free ensures a long-lived subscription can never leak fields a caller's role no longer permits, and avoids duplicating projection logic across two transports.
- **Who receives it.** Only a current member (any role, with app-drive `READ`) or a former member who owns published submissions (ADR 0008), verified on subscribe with the same Renown bearer authentication and authorization rules as `billingWorkspace`. Unauthenticated callers get `UNAUTHENTICATED`; strangers, non-members, and unconfigured drives get `FORBIDDEN` and no events. Before every emitted event, the server re-checks membership (and app-drive `READ` for members); a removed member receives no further event and their subscription ends at the next change. A former member receives an event only when their own published submissions actually changed, so other members' activity and directory changes are never disclosed.
- **Event sources and coalescing.** Events come from every mutating `billing-api` command, background sweep repairs (ADR 0018), and reactor document events (`readClient.subscribe`) for verified tracked `billing/workspace` and ledger `powerhouse/invoice` documents. Bursts on a drive coalesce into one event per 300 ms fixed window. Each caller is bounded to 5 concurrent subscriptions (`LIMIT_REACHED` above that).
- **Client behavior and fallback.** `useBillingWorkspace` subscribes via `graphql-ws` at `/graphql/subscriptions` on the organization host's origin (that path ignores `BASE_PATH`) using the same bearer token provider (`connectionParams.authorization`), reloads on each event without overlapping an in-flight request (scheduling one follow-up read if an event arrives while a request is running), reconnects with capped exponential backoff (1 s to 30 s + jitter) except on 4403 auth refusals, reloads once after reconnecting, subscribes again after a backoff when the server ends the stream or refuses it with `UNAVAILABLE` or `LIMIT_REACHED` (so a removed member who is a former member gets the former-member stream), stops on `FORBIDDEN` or `UNAUTHENTICATED`, and closes the socket on sign-out, account switch, loss of eligibility, or unmount. Today's focus/visibility refresh (15 s throttle) and 60 s periodic refresh stay active as the fallback.

## Consequences

- On a single Switchboard replica, open screens of active members update within roughly 300–500 ms of a command, repair, or late invoice job.
- The command and sweep sources are in-process, and the reactor's document events reach this process's subscribers for writes this process's reactor applies (its own jobs, and operations it receives through drive sync). With a second Switchboard replica, a subscriber on replica B gets nothing for a command handled on replica A unless A's operations reach B's reactor; Billing does not rely on that, and the screen then updates on the 15 s focus or 60 s periodic refresh. This was not checked against a running multi-replica deployment.
- A command that fails after part of its writes landed is not announced by the command source; the reactor source covers the writes that did land, and the fallback covers the rest.
- No new npm dependency is added: the client uses `graphql-ws` 6.0.7, which `@powerhousedao/reactor-browser` and `@powerhousedao/reactor-api` already install. It is not yet listed in `package.json`; listing it (at the version the Powerhouse packages pin) is a follow-up that needs a lockfile update.
