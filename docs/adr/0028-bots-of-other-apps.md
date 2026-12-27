# 0028. Bots of other apps read what all their readers may open

Status: accepted
Date: 2026-12-26

## Context

An app on the same Switchboard, such as Power Chat, can have AI members that read other apps. Billing's drive holds no documents, so the Switchboard's rights say nothing about who may open an invoice: roles do (ADR 0006-0008, 0017). A bot's answer is often read by several people, and what the bot reads goes to an AI company.

## Decision

- `billing-api` leaves an offer in a registry in the process (`assistant.ts`): a guide and four read tools. Nothing new is served over GraphQL.
- An answer holds only the invoices that every reader, and the bot's owner, may open in Billing right now. `shared` in `api.ts` makes each reader the viewer that `authorize` would make them and asks `canView`. Where two of them would see something different on an invoice, it is left out.
- Policies are told to members only. Roles and the directory history are told only when all readers are administrators. What somebody may do on an invoice shows their roles, so it is told only when they are the only reader.
- Bank details, wallets, payment references, tax numbers, addresses, mail, phone and files are never told, not even to people who see them in Billing. The tools name the fields they give out one by one, and `assistant-private.ts` takes such details out of free text. That can't recognise everything that people write.
- Private drafts and the contributor profile stay out everywhere. They are on the person's device or on their personal Switchboard, so this server can neither read them nor decide who may.
- `clean` lets none of Billing's documents through as they are stored.

## Consequences

- In a channel with contributors, a bot often finds little or nothing. It says that there can be more, always in the same words, so the sentence gives nothing away.
- The host operator reads every document on the Switchboard, but sees no invoice through a bot, as in the app.

## Changes

A bot may propose two changes, each off until an administrator of the chat turns it on, and each with a person's click: returning an invoice for correction, and reporting a payment problem (`assistant-changes.ts`). Both are words to a colleague about an invoice. Neither approves, pays, closes or publishes anything.

- They are only there while nobody but the bot's owner reads. A change through a bot is recorded in its owner's name, and the rules about approving, paying and one's own invoice rest on that name. If a colleague could press the button, they could decide about their own invoice as somebody else, or approve and pay the same one.
- They go through `billingReject` and `billingReportPaymentIssue` as the owner, so the API's checks stay the last word.
- Not offered: accepting and rejecting for good, which take a look at the files and the bank details; everything that schedules, records, confirms, reopens or closes a payment; and members, roles, policies and billing details. Submitting isn't possible either: drafts are not on this server.
- Power Chat wants to know what a change touches, and asks whether the owner may write there. An invoice is nobody's to write to, so both name the app drive, on which Billing gives its members only `READ` (ADR 0014). So each change also answers `may(who, todo)`: only for the bot's owner, about an invoice that they see. Power Chat from 1.19 on asks that instead. An older one doesn't know it: there, on a protected drive, a reviewer or contributor without another grant gets no card.
- Billing sends no messages, so the answer to both says that somebody has to tell whoever is next.
