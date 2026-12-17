/**
 * The tags the invoice editor puts on a line item, so the agent sets the
 * same ones the same way: an accounting period and an expense account.
 *
 * The invoice package does not export its lists (they live inside its editor,
 * `editors/invoice-editor/lineItemTags/`), so the expense accounts are copied
 * here from @powerhousedao/invoice 2.0.3. Keep the two in step when that list
 * changes; an account that is not in this list is refused, never guessed.
 */
import type { Action } from "document-model";
import { invoiceAction } from "./invoice.js";

/** The expense accounts the invoice editor offers, by their account code. */
export const expenseAccounts = [
  { code: "2001", label: "2001 - Clearing Account" },
  { code: "2222", label: "2222 - Request Finance IC account" },
  { code: "3000", label: "3000 - Activities and Events" },
  { code: "3001", label: "3001 - Meals" },
  { code: "3002", label: "3002 - Airfare" },
  { code: "3003", label: "3003 - Hotels" },
  { code: "3004", label: "3004 - Transportation (Uber, Taxi etc)" },
  { code: "3005", label: "3005 - Other travel cost" },
  { code: "400", label: "400 - Advertising" },
  { code: "4001", label: "4001 - Legal Fees Abroad" },
  { code: "4002", label: "4002 - Legal Fees Switzerland" },
  { code: "4003", label: "4003 - Finance Team Fees Abroad" },
  { code: "4004", label: "4004 - Finance and Accounting Fees Switzerland" },
  { code: "4005", label: "4005 - Software Development Team Fees" },
  { code: "4006", label: "4006 - Research Team Fees" },
  { code: "4007", label: "4007 - Marketing Team Fees" },
  { code: "4008", label: "4008 - Health Care Fees" },
  { code: "4009", label: "4009 - Contractor Fees" },
  { code: "4010", label: "4010 - Insurance Fees Team" },
  { code: "4011", label: "4011 - HR Fees" },
  { code: "4012", label: "4012 - Team Bonus" },
  { code: "4013", label: "4013 - Refferal Fees" },
  { code: "416", label: "416 - Depreciation" },
  { code: "425", label: "425 - Freight & Courier" },
  { code: "437", label: "437 - Interest Expense" },
  { code: "453", label: "453 - Office Expenses" },
  { code: "469", label: "469 - Rent" },
  { code: "485", label: "485 - Subscriptions" },
  { code: "505", label: "505 - Income Tax Expense" },
  { code: "701", label: "701 - Software/IT Subscriptions" },
  { code: "702", label: "702 - Telephone and Internet Charges" },
  { code: "8000", label: "8000 - Bank Fees" },
  { code: "8001", label: "8001 - Gas Fees" },
  { code: "8003", label: "8003 - Exchange Fees" },
] as const;

/**
 * Why a tag was not set, in fixed words that hold nothing private. The agent
 * is told this (other tool failures are hidden from it), so it can correct
 * the call or ask the user.
 */
export class TagProblem extends Error {}

/** `2026-03` becomes the editor's tag: value `2026/3`, label `March 2026`. */
export function accountingPeriod(month: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(month.trim());
  const year = Number(match?.[1]);
  const number = Number(match?.[2]);
  if (!match || number < 1 || number > 12)
    throw new TagProblem("The accounting period must be a month, as YYYY-MM");
  const label = new Date(Date.UTC(year, number - 1, 1)).toLocaleDateString(
    "en-US",
    { year: "numeric", month: "long", timeZone: "UTC" },
  );
  return { value: `${year}/${number}`, label };
}

/** What the agent is told about the tags before it sets any. */
export function tagOptions() {
  return {
    accountingPeriod:
      "The month the work or cost belongs to, as YYYY-MM. Use the month the user names; without one, the month of the invoice's issue date.",
    expenseAccount:
      "One code from expenseAccounts. Set it only when the line item clearly fits one account; otherwise ask the user and offer the closest ones.",
    expenseAccounts,
  };
}

export interface LineItemTags {
  lineItemId: string;
  /** A month, as YYYY-MM. */
  accountingPeriod?: string;
  /** An account code from `expenseAccounts`. */
  expenseAccount?: string;
}

/** The invoice actions that set these tags, as the invoice editor writes them. */
export function tagActions(tags: readonly LineItemTags[]): Action[] {
  const actions: Action[] = [];
  for (const tag of tags) {
    if (tag.accountingPeriod !== undefined) {
      actions.push(
        invoiceAction({
          type: "SET_LINE_ITEM_TAG",
          input: {
            lineItemId: tag.lineItemId,
            dimension: "accounting-period",
            ...accountingPeriod(tag.accountingPeriod),
          },
        }),
      );
    }
    if (tag.expenseAccount !== undefined) {
      const account = expenseAccounts.find(
        (candidate) => candidate.code === tag.expenseAccount?.trim(),
      );
      if (!account)
        throw new TagProblem(
          "Unknown expense account. Read getLineItemTagOptions and use one of its codes, or ask the user.",
        );
      actions.push(
        invoiceAction({
          type: "SET_LINE_ITEM_TAG",
          input: {
            lineItemId: tag.lineItemId,
            dimension: "xero-expense-account",
            value: account.code,
            label: account.label,
          },
        }),
      );
    }
  }
  if (actions.length === 0) throw new TagProblem("No tag was given");
  return actions;
}
