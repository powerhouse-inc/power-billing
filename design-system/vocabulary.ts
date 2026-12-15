import {
  FilePenLine,
  Ban,
  Clock3,
  Undo2,
  CircleCheck,
  CalendarClock,
  Send,
  CheckCheck,
  CircleAlert,
  Archive,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type Tone = "slate" | "blue" | "purple" | "red" | "amber" | "green";
export const stages = {
  DRAFT: ["Draft", "slate", FilePenLine, "Private until you submit a copy."],
  ISSUED: [
    "In review",
    "blue",
    Clock3,
    "Finance can review the published copy.",
  ],
  REJECTED: [
    "Returned",
    "amber",
    Undo2,
    "Check the reason before correcting the invoice.",
  ],
  ACCEPTED: [
    "Accepted",
    "purple",
    CircleCheck,
    "Approved and waiting for scheduling.",
  ],
  PAYMENTSCHEDULED: [
    "Scheduled",
    "purple",
    CalendarClock,
    "A payment is planned. Funds have yet to move.",
  ],
  PAYMENTSENT: [
    "Sent",
    "blue",
    Send,
    "Check the incoming payment before confirming receipt.",
  ],
  PAYMENTRECEIVED: [
    "Received",
    "green",
    CheckCheck,
    "The contributor confirmed receipt.",
  ],
  PAYMENTISSUE: [
    "Payment issue",
    "red",
    CircleAlert,
    "Pause payment and investigate the transfer.",
  ],
  PAYMENTCLOSED: [
    "Closed",
    "slate",
    Archive,
    "Payment tracking ended. Receipt is unconfirmed.",
  ],
  CANCELLED: [
    "Cancelled",
    "slate",
    Ban,
    "The contributor cancelled this draft.",
  ],
} satisfies Record<string, [string, Tone, LucideIcon, string]>;
export type Stage = keyof typeof stages;
export const paymentStages: Stage[] = [
  "ACCEPTED",
  "PAYMENTSCHEDULED",
  "PAYMENTSENT",
  "PAYMENTISSUE",
];
export const money = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    cents / 100,
  );
