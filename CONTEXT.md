# Billing

Billing is the contributor invoicing context for an organization: contributors keep private drafts, publish selected invoice facts and evidence to their organization, and finance reviews and records payments.

## Language

### People and roles

**Organization**:
A team that uses Billing under one Billing workspace, with its own directory, policies, ledger of published invoices and activation state.
_Avoid_: Team, company, tenant, account

**Member**:
A person listed in the organization's directory with a display name, an address and at least one role.
_Avoid_: User, account

**Former member**:
A removed member who can still read their own submitted invoices, confirm receipt and report a payment problem, but cannot submit new invoices or see anything else in the organization.
_Avoid_: Removed user, ex-member

**Owner**:
The member who submitted an invoice; only the owner can confirm receipt on it, the owner (after the payment was sent) or a payment operator can report a payment problem on it, and nobody reviews or pays their own invoice, unless the organization turned "Only another reviewer can review your invoice" (ADR 0026) or "Only another payment operator can pay your invoice" (ADR 0027) off; then an administrator who holds that role may.
_Avoid_: Submitter, creator

**Contributor**:
A member role that can create private drafts and submit invoices for payment; a contributor reviews or pays their own invoice only as an administrator, under ADR 0026 or 0027.
_Avoid_: Submitter, user

**Reviewer**:
A member role that accepts, returns for correction or rejects issued invoices from other contributors and can read the invoices they decided.
_Avoid_: Finance reviewer, finance user

**Approver**:
The member who accepted a given invoice; the separation policy forbids that member from also paying it.
_Avoid_: Accepter

**Payment operator**:
A member role that schedules and records payments and resolves payment problems on other contributors' invoices, and can read the invoices they paid; a payment operator cannot act on their own invoice (unless they are an administrator and the organization allows it, ADR 0027) or, under the separation policy, on an invoice they accepted.
_Avoid_: Payer, payments role, finance user, finance administrator

**Finance**:
Reviewers and payment operators together, as the screens group their work under Review and Payments.
_Avoid_: Finance team, back office

**Administrator**:
A member role that manages the directory, roles, activation, policies and the organization billing details and can read the directory history; the role alone gives no access to invoices.
_Avoid_: Owner, superuser, operator

**Host operator**:
A person or wallet listed by the organization's Switchboard host with global rights; a host operator can bootstrap an unconfigured organization and bypass document permissions, and is not a Billing role.
_Avoid_: Administrator, billing admin, operator

### Directory and policies

**Directory**:
The team list in the Billing workspace, holding the organization's name, each member's display name and roles, and whether the organization is active.
_Avoid_: Team list, member list, access list

**Policies**:
The organization's two optional settings, both off by default: payment must be made by someone other than the approver, and only another administrator can change your roles. Administrators change them and each change is recorded.
_Avoid_: Organization settings, flags

**Policy-off request**:
An administrator's request to turn one or both policies off; nothing changes until a different administrator confirms it, and any administrator can cancel it.
_Avoid_: Policy disable request, policy turn-off, pending policy change

**Organization billing details**:
The organization's legal name, tax ID or company registration number, address, billing email and phone, kept in the Billing workspace; every member reads them, only an administrator changes them, and a new draft takes them as its bill-to party.
_Avoid_: Organization profile, company details, payer details

**Directory history**:
The read-only record, visible to administrators, of who changed directory entries, policies or the organization billing details and when.
_Avoid_: Changes log, audit log, audit trail

### Drives and documents

**App drive**:
The protected drive members open in Connect to use Billing. Billing grants read access from the directory and removes its grant when membership ends. The drive holds no billing documents.
_Avoid_: Organization drive, billing drive

**Ledger drive**:
The organization's protected drive that holds the Billing workspace and every published invoice; no member has access to the drive itself, read access is granted per invoice, and it has no link to the app drive.
_Avoid_: Finance drive, billing drive, organization drive

**Billing workspace**:
The single organization document that holds the organization's directory, policies and submission registry.
_Avoid_: Workspace, workspace document, workspace drive

**Billing key**:
A dedicated key held only by the billing service that signs the creation and retirement of a Billing workspace; it is separate from the Switchboard's host key and anchors which workspaces belong to an organization.
_Avoid_: K, signer key, billing signing key, billing signer key, service key

**Personal Switchboard**:
An optional Switchboard controlled by a contributor that stores a private drive and synchronizes private drafts across their devices; it gives no authority in the organization. The interface calls it "personal drive", because people read no technical words there.
_Avoid_: Private server, private host

**Submission registry**:
The part of the Billing workspace that records every submission, its owner, replacements and decisions.
_Avoid_: Submission list, register

### Private drafts

**Private workspace**:
The signed-in person's drafts, profile and storage settings. It works without organization access, including on a Billing drive that exists only in this browser. On this device it has no drive of its own: its documents are kept in the browser's own storage, which all its tabs share (ADR 0021, ADR 0029). Drafts stay on the device unless the person chooses a personal Switchboard for new drafts.

**Private draft**:
A contributor's invoice kept outside the organization in their own private storage, with its full history; only the fields and evidence the contributor chooses are published on submission. Deleting a private draft removes it, its files on this device and its links from the private space; a submission made from it stays with the organization (ADR 0024).
_Avoid_: Private invoice, local draft, private copy

**Device-only draft**:
A private draft kept only in this browser's own storage, in no drive and not in Connect's database, listed by this device's private index (ADR 0029); it is lost if the browser's data for this site is cleared, cannot be moved to a personal Switchboard in this release, and can be downloaded as a file for re-import.
_Avoid_: Browser draft, local-only draft, this-device draft, private drive, drafts drive

**Private index**:
The `billing/private-index` document this device created for an account and anchored in browser storage; it lists the device-only drafts and profile and holds the private-space settings and submission links. Billing never reads an index this device did not anchor.
_Avoid_: Registry, settings document

**Submission**:
A contributor's act of publishing an invoice revision to the organization, and the organization record linked to the published invoice document it creates.
_Avoid_: Submission record, upload

**Submission key**:
A stable opaque key for one private draft revision; retrying with the same key and content returns the same submission, while the same key with different content is refused.
_Avoid_: Idempotency key, revision key

**Published invoice**:
The organization's independent copy of a submitted invoice in the ledger drive, holding only the approved fields and selected evidence with its own history starting at submission; later edits to the private draft do not change it.
_Avoid_: Published copy, finance copy, organization invoice

**Invoice number**:
The human reference on an invoice; numbers can repeat across contributors, a returned number can come back only as the replacement correction, and a finally rejected number is closed.
_Avoid_: Invoice id

### Invoices and their life

**Issued**:
The status of a published invoice waiting for a reviewer to accept it, return it for correction or reject it.
_Avoid_: Submitted, pending review

**Review**:
A reviewer's examination of an issued invoice and its evidence, ending in acceptance, return for correction or rejection for good; the review queue lists other contributors' issued invoices, oldest first.
_Avoid_: Approval, vetting

**Accepted**:
The status after a reviewer accepts an issued invoice, with a pay-after date; acceptance alone moves no funds.
_Avoid_: Approved, approval

**Pay-after date**:
The earliest date on which an accepted invoice's payment may be scheduled; it defaults to the acceptance time.
_Avoid_: Payment deadline, due date

**Return for correction**:
A reviewer decision that sends an invoice back with a required reason; the private draft becomes editable again and a corrected version can be submitted in its place.
_Avoid_: Non-final rejection, reject, send back

**Reject for good**:
A reviewer decision that closes an invoice number permanently; the contributor cannot submit that number again.
_Avoid_: Final rejection, final reject

**Correction**:
A new published version of a returned invoice that keeps the invoice number, replaces the returned version and is marked by round; the returned version stays unchanged and read-only as evidence of what was rejected, and only the newest version can be paid.
_Avoid_: Resubmission, revised invoice, new version

**Change note**:
The required one-line note describing what changed that accompanies a correction and is shown to reviewers.
_Avoid_: Correction note, change description

**Second review**:
The review of a correction, where the reviewer sees the return reason, the change note, changed fields and line items, the totals before and after, added or removed evidence, and can open the previous version.
_Avoid_: Re-review, re-review of return

**Decided invoice**:
A published invoice that a reviewer personally accepted, returned or rejected; that reviewer keeps read access to it while still a member with the reviewer role, listed as "Decided by you".
_Avoid_: Past decision, decided item

**Paid invoice**:
A published invoice whose payment a payment operator scheduled or recorded; that payment operator keeps read access to it while still a member with the payments role, listed under "Paid" on Payments with monthly totals of sent payments.
_Avoid_: Settled invoice, my payments

### Payments

**Outstanding**:
Submitted and active payment stages before receipt; drafts and returned work are excluded, and a closed payment is not treated as settled.
_Avoid_: Unpaid, owed

**Payment scheduled**:
The payment stage after a payment operator records an externally arranged payment attempt and its processor reference on an accepted invoice; it does not mean money has moved.
_Avoid_: Payment started, initiated payment

**Payment sent**:
The payment stage after a payment operator records the verified external transfer reference for a scheduled payment, letting the contributor confirm receipt or report a problem.
_Avoid_: Paid, transferred

**Payment problem**:
A payment flagged with an issue by a payment operator on a scheduled or sent payment, or by the owning contributor after a payment was sent; finance resolves it by paying again or closing the payment.
_Avoid_: Payment issue, exception, dispute

**Pay again**:
A payment operator action that returns an invoice with a payment problem or a closed payment to accepted so payment can be scheduled again; the separation policy applies.
_Avoid_: Reapprove, reopen payment

**Close payment**:
A payment operator action that ends a payment as underpaid, overpaid or cancelled; closing does not prove receipt, and a closed payment can be reopened with pay again. It is allowed from accepted, payment scheduled or payment problem, not from payment sent.
_Avoid_: Cancel payment, settle

**Payment received**:
The payment stage reached when the owning contributor confirms receipt of the exact total; the invoice leaves the active finance queue.
_Avoid_: Paid, settled

**Confirm receipt**:
An action by the invoice owner, after the payment was sent, confirming that the exact invoice total was received with the matching payment.
_Avoid_: Confirm payment, mark paid, acknowledge receipt

**Report a problem**:
An action by the invoice owner, after the payment was sent, that raises a payment problem with finance instead of confirming receipt.
_Avoid_: Report an issue, report payment issue, dispute

### Evidence

**Evidence**:
An attachment a contributor explicitly selects to publish with an invoice: the base invoice, a time tracking report or a receipt for a line item; only selected evidence reaches the organization, and unselected files stay private.
_Avoid_: Attachment, file, supporting document
