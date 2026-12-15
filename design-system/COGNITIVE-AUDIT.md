# Billing · Six Minds design audit

## Cognitive audit checkpoints

The design brief describes occasional contributors checking their own money and finance staff scanning many people's submissions. This is a design hypothesis grounded in that workflow. Test it with both groups before shipping.

| Mind       | Question on arrival                                         | Design response                                                                                                                                               |
| ---------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vision     | What needs attention?                                       | Put the current task and its one primary action above the amounts. Align figures on the right. Keep color concentrated in status and feedback.                |
| Wayfinding | Am I in my workspace or reviewing someone else’s work?      | Keep the actor and role visible. Group destinations by role. Preserve the list behind invoice details and return focus to the opener.                         |
| Memory     | Where is the document I made last month?                    | Use invoice numbers, organization names, dates, familiar search, and a receipt icon. Keep the same number on both sides of publication.                       |
| Language   | Did they receive it?                                        | Distinguish In review, Scheduled, Sent and Received. Explain device storage before introducing Switchboard.                                                   |
| Decision   | Can I send this safely?                                     | Start with an editable draft. Before sharing, show recipient, amount, evidence and what stays private. Before scheduling, repeat beneficiary and eligibility. |
| Emotion    | Can finance see an unfinished draft? Can a click pay twice? | Name the storage destination, show the publication boundary, separate approval from payment and show the next actor. Provide a way back before committing.    |

## Divergent concepts evaluated

1. **Task list.** A compact inbox sorted by the next action helps repeated approvals. It hides the contributor’s main question about outstanding income.
2. **Ledger.** A familiar register with stable columns, search and an invoice detail panel makes it easy to compare amounts and dates. On a phone the same rows need a shorter reading order.
3. **Payment journey.** A prominent timeline with completion messages reassures the contributor after submission. Repeating the timeline on every row slows down finance comparisons.

## Evidence-driven implementation

Use the ledger for the shared layout. Add focused queues for finance and an explicit next step inside a single invoice. The [interactive preview](index.html) lets two fictional users work through one submission. The role switch belongs to the design tool only.

## Six Minds mapping by screen

| Screen         | Attention and orientation                                   | Familiar terms and conventions                     | Decision and reassurance                                                             |
| -------------- | ----------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| My invoices    | Total outstanding, then number and amount                   | Search by number or organization                   | Filter to unpaid invoices and distinguish private drafts                             |
| Draft          | Amount and organization above actions                       | Save draft, then review                            | Show storage before saving and evidence before submission                            |
| Settings       | Current location alongside proposed one                     | This device or Personal Switchboard                | A new default leaves earlier drafts in place                                         |
| Review         | Contributor, amount and files                               | Accept or return with a reason                     | State who acts next and whether any money moved                                      |
| Payments       | Approved amount and transfer stage                          | Schedule, sent, confirm receipt                    | Provider verification precedes receipt confirmation                                  |
| Setup          | Step count and current task above the form                  | Set up Billing, Assign administrator, Review setup | Keep the next step disabled until fields and roles are complete; state who continues |
| Administration | Heading and the primary action (Add person or Review setup) | People and access, Role permissions                | Explain who access applies to and what removal leaves untouched                      |

## Test with people

Ask contributors to locate a draft on a second device, predict what finance can see, and submit one file while withholding another. Ask reviewers to find the newest submission, return it with a reason and schedule the correction. Ask both people what Sent means. Record time to first correct action, accidental disclosures, wrong amounts and whether they can name the next actor without coaching.

## Connect navigation and agent revision

Both roles arrive signed in. Preserve the muscle memory of someone moving from Power BD to Billing. Identity and appearance belong in the host rail. The adjacent Billing sidebar anchors invoice destinations and keeps Agent and Settings in predictable bottom positions. The toolbar identifies the current place, centers search and keeps creation and assistance in reach.

We considered an icon-only menu, a labeled sidebar and a permanent assistant column. The icon rail helps experts but requires discovering each symbol. A labeled sidebar fits the supplied Connect examples. A permanent chat reduces space for amounts and dates. Use labeled navigation with optional collapse and open the assistant on demand. On small screens use a drawer and a full chat view.

Search and chat operate on the same permitted records. Show the scope of answers, use links back to invoices and keep decisions with the person. A contributor should be able to ask about a draft, check it and return to the same conversation. A reviewer should never see that draft, even by exact invoice number. Verify this with a role switch and check that disconnecting a private drive clears its chat context.

## Administration and first-run setup

First-run setup starts at Settings with one sequence: name the workspace, assign the administrator, add the team, then review and activate. Before activation the workspace navigation, search and agent are absent, and the sidebar keeps only Settings as an orientation anchor, so the operator cannot mistake setup for live billing work. Each screen names the current step (1 of 3, 2 of 3, 3 of 3) and the next action. Review setup stays disabled until every role has an owner and no contributor is their own only reviewer or payment operator, and a callout names what is missing. Activation is confirmed in place, then Review and Payments unlock for the administrator.

People and access keeps one row per member with name, public wallet address and role badges; a row opens the member dialog. Dialogs explain outcomes before committing: removing access keeps personal drafts and already submitted finance copies, and wallet entry reminds the operator to confirm a public address and never enter a key or phrase. Role descriptions sit beside each checkbox; the last administrator and self-service changes are guarded with inline reasons. In the preview, edits persist while navigating between Settings and other pages and reset on reload or role switch. Member row accessible names include the person, wallet and roles; avatar initials stay decorative.

Deliberately left in the preview: the Connect rail remains a host simulation with its own identity panels, and setup continues in the same session after assigning the administrator even though the copy notes that the administrator signs in separately. Both belong to the live host, not this offline preview.
