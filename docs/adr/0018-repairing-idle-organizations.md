# 0018. The background sweep repairs interrupted steps in idle organizations

Status: accepted
Date: 2026-12-16

## Context

Some billing steps write two things in turn. A decision writes `BEGIN_TRANSITION`, then the invoice, then `COMPLETE_TRANSITION`. A submission claims a record as `PUBLISHING`, builds the invoice, then publishes the record. A crash or a lost answer can leave a step half done. Billing already repairs such records, but only before a member's next directory save, submission or decision on that workspace.

In an organization where nobody acts, the record stays broken. An accepted invoice whose completion was lost stays out of the payer's queue. A stale claim keeps its invoice number and a slot of the contributor's waiting cap. Reader grants can stay out of step. The audit (row C7) and the 07e review (M6) said this was acceptable for staging only.

A subgraph has no document write client outside a request. A processor writes through `module.dispatch`. The reader sweep already runs every few minutes on each organization Switchboard and finds these records.

## Decision

The background sweep on the organization Switchboard repairs interrupted steps without waiting for a member.

- The billing index processor hands its `module.dispatch` to `billing-api` when Switchboard starts it. The sweep writes repairs through it. Until it is there, the sweep only reports what is due.
- The sweep repairs with the same code a member's command uses (`repairDue`, `reconcile`, `repairPublishing`). It finishes or rolls back a step that was already started. It never makes a new decision: it never accepts, rejects, pays or submits, and never writes an invoice.
- It waits until a step is stale (`staleAfterMs`), as command repair does, so it never races a step that is still running.
- Each repair operation names the member who started the step as its actor: the decision's own actor, or the claim's contributor. The writes are signed exactly as a command's repair writes are.
- It holds the app drive while it repairs, as the reader sweep does (ticket 23). A repair write that fails gives back the reader grants it took away first. App-drive grants still follow membership (ADR 0014).
- The sweep reports, for each workspace, how many records were due and how many it repaired, in its log.

## Consequences

- An idle organization is repaired within about `staleAfterMs` plus one sweep interval, 15 minutes by default.
- Several Switchboard replicas may repair the same record at once. The workspace reducers accept one completion of a step and refuse the rest, so nothing is completed twice, and a later sweep finds nothing to do.
- A repair that keeps failing backs off and stays in the report as due but not repaired. The operator sees it there.
- The repair depends on the processor sharing its dispatch with the subgraph in the same process. A Switchboard that runs the subgraph without the processor only reports due records, as before.
- Repair needs no signing path of its own. The 07e note that it should sign with the billing key is dropped.
