# 0030. Billing starts the personal drive's connection again itself

Status: accepted
Date: 2027-01-01

## Context

A contributor's own Switchboard may be a computer at home, so it is away at times. While the page is open, Connect handles that: changes wait and are sent when it answers again.

It is different when the host doesn't answer while the page loads. Connect (6.3.21) then drops the drive's connection for as long as the page is open and only keeps its record. Nothing is sent or arrives until a reload at a moment when the host is back. Billing said "Not connected on this device" and refused new drafts, and disconnecting the drive in Settings left the record behind, so it came back with the next load.

## Decision

- Billing looks at the record too (`downRemotes` in `local-reactor.ts`). A connection that is down counts as this drive's connection: drafts can be read, changed and made, and wait on this device.
- While the private space is open, `use-personal-connection.ts` starts it again with Connect's own `resetChannel`, which is safe to repeat: after 4 seconds, then less often up to once a minute, and at once when the network or the person comes back. A hidden tab doesn't try.
- The top bar and Settings say that changes wait, not that the drive isn't connected.
- Disconnecting removes the record as well.
- A new draft waits up to 30 seconds for a drive that was just connected, because Connect lists the connection before the drive itself has arrived.

## Consequences

- This reads one more part of Connect that isn't documented (`records` of the sync manager). Without it, as in Connect's worker mode, everything is as before. It can go once Connect tries again by itself.
- The organization's drives have the same fault in Connect. Billing reads the organization's invoices directly and only needs the address, so `useBillingWorkspace.ts` takes it from the same record. It says that the invoices couldn't be loaded and asks again every minute, and when the person comes back to the page. Before, it looked like a drive that was never connected: no invoices, and no word about it. Starting that connection again stays Connect's part.

## Tests

`use-personal-connection.test.tsx`, `connect-port.test.ts` (a dropped connection is listed, started again and removed), `workspace.test.ts` (a new draft waits for the drive), `useBillingWorkspace.test.ts` (the organization is found without its connection).
