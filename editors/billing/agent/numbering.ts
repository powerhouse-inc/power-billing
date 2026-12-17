/**
 * What an invoice the agent creates starts with, so the person does not have
 * to be asked: today's date and the next invoice number.
 *
 * The number follows the common pattern `INV-<year>-<running number>`, for
 * example `INV-2026-0007`: unique, in sequence with no gaps, and restarting
 * each year, which is what invoice rules such as the EU's (VAT Directive,
 * article 226) ask of a number. It is a starting value the person can change.
 */
const NUMBER = /^INV-(\d{4})-(\d+)$/i;

/** The calendar day where the person is, as the invoice model keeps dates. */
export function issueDate(now: Date = new Date()): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * The number after the highest one the person already used this year, among
 * their own private invoices (drafts and the copies of submitted ones).
 * Numbers in another style are left alone and do not count.
 */
export function nextInvoiceNumber(
  used: readonly (string | null | undefined)[],
  year: number,
): string {
  let highest = 0;
  for (const value of used) {
    const match = NUMBER.exec(value?.trim() ?? "");
    if (match && Number(match[1]) === year)
      highest = Math.max(highest, Number(match[2]));
  }
  return `INV-${year}-${String(highest + 1).padStart(4, "0")}`;
}
