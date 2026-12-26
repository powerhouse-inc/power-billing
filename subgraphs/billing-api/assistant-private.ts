/**
 * What no AI outside of Billing gets, even about an invoice that everybody
 * who reads the answer may open: bank details, wallets, tax numbers,
 * addresses, mail and phone. The assistant (assistant.ts) names the fields it
 * gives out one by one, so none of these is among them. This is for what
 * people wrote about them into other fields.
 */
import type { SubmissionDetail } from "../../billing/protocol.js";

export const WITHHELD = "[withheld]";

/** Shorter ones could be a word or an amount like any other. */
const SHORTEST = 5;

const LOOKS_PRIVATE = [
  // Mail.
  /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g,
  // Wallets and what they sent.
  /\b0x[0-9a-f]{8,}\b/gi,
  // An IBAN in groups.
  /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,8}(?:[ -]?[A-Z0-9]{1,3})?\b/g,
  // Any other account, wallet or key: long, without spaces, with a digit.
  /\b(?=[A-Za-z]*\d)[A-Za-z0-9]{20,}\b/g,
  // Phone numbers.
  /\+\d(?:[ ()./-]{0,2}\d){6,}/g,
];
/** A date as it is stored, or so many digits that they are no amount. */
const DATE_OR_NUMBER = /\b\d{4}-\d{2}-\d{2}\b|\d(?:[ /-]?\d){8,}/g;

type Party = SubmissionDetail["invoice"]["issuer"];

/** What is private about an invoice's issuer and payer, and its payments. */
function wordsOf({
  invoice,
  payments,
}: Pick<SubmissionDetail, "invoice" | "payments">): string[] {
  const banks = ({ paymentRouting }: Party) => {
    const bank = paymentRouting?.bank;
    return [bank, bank?.intermediaryBank].flatMap((one) => [
      ...[one?.ABA, one?.BIC, one?.SWIFT, one?.accountNum, one?.memo],
      one?.address.streetAddress,
    ]);
  };
  const values = [
    ...[invoice.issuer, invoice.payer].flatMap((party) => [
      ...[party.id?.taxId, party.id?.corpRegId],
      ...[party.address?.streetAddress, party.address?.extendedAddress],
      ...[party.contactInfo?.email, party.contactInfo?.tel],
      ...banks(party),
      party.paymentRouting?.wallet?.address,
    ]),
    ...payments.flatMap(({ processorRef, txnRef }) => [processorRef, txnRef]),
  ];
  return values.flatMap((value) => {
    const word = value?.trim() ?? "";
    return word.length >= SHORTEST ? [word] : [];
  });
}

/** The same letters and digits, however they are grouped. */
function asWritten(word: string): RegExp | null {
  const signs = word.match(/[\p{L}\p{N}]/gu) ?? [];
  if (signs.length < SHORTEST - 1) return null;
  return new RegExp(
    String.raw`(?<![\p{L}\p{N}])${signs.join(String.raw`[^\p{L}\p{N}]{0,3}`)}(?![\p{L}\p{N}])`,
    "giu",
  );
}

/** Takes what is private out of texts; of an invoice also its own details. */
export function withoutPrivate(
  detail?: Pick<SubmissionDetail, "invoice" | "payments">,
): (text: string) => string {
  const own = (detail ? wordsOf(detail) : [])
    .map(asWritten)
    .filter((pattern) => pattern !== null);
  return (text) =>
    [...own, ...LOOKS_PRIVATE]
      .reduce((said, pattern) => said.replace(pattern, WITHHELD), text)
      .replace(DATE_OR_NUMBER, (one) =>
        /^\d{4}-\d{2}-\d{2}$/.test(one) ? one : WITHHELD,
      );
}
