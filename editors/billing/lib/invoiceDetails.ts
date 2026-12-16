/**
 * Pure helpers that turn a published invoice's parties and tags into the
 * labelled rows Billing shows read-only (ticket 20). They only format what
 * billing-api already returned to this caller; they never add or fetch data.
 * A wallet's `rpc` URL is never shown (14 M3).
 */
import type { Party } from "../../../billing/protocol.js";

export interface DetailRow {
  label: string;
  value: string;
  /** Account numbers, codes and wallet addresses read better in monospace. */
  mono?: boolean;
}

type PostalAddress = NonNullable<Party["address"]>;
type Routing = NonNullable<Party["paymentRouting"]>;
type BankDetails = NonNullable<Routing["bank"]>;
type IntermediaryBank = NonNullable<BankDetails["intermediaryBank"]>;

const ACCOUNT_TYPES: Record<string, string> = {
  CHECKING: "Checking",
  SAVINGS: "Savings",
  TRUST: "Trust",
  WALLET: "Wallet",
};

function text(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function push(rows: DetailRow[], label: string, value: unknown, mono = false) {
  const v = typeof value === "string" ? value.trim() : "";
  if (v) rows.push(mono ? { label, value: v, mono } : { label, value: v });
}

/** One line: street, extended, postal code and city, state, country. */
export function formatPostalAddress(
  address: PostalAddress | null | undefined,
): string {
  if (!address) return "";
  const cityLine = [text(address.postalCode), text(address.city)]
    .filter(Boolean)
    .join(" ");
  return [
    text(address.streetAddress),
    text(address.extendedAddress),
    cityLine,
    text(address.stateProvince),
    text(address.country),
  ]
    .filter(Boolean)
    .join(", ");
}

/** Legal entity details for a party card: tax ID, registration, address, contact. */
export function partyRows(party: Party): DetailRow[] {
  const rows: DetailRow[] = [];
  push(rows, "Tax ID", party.id?.taxId, true);
  push(rows, "Company registration", party.id?.corpRegId, true);
  push(rows, "Address", formatPostalAddress(party.address));
  if (!party.address?.country) push(rows, "Country", party.country);
  push(rows, "Email", party.contactInfo?.email);
  push(rows, "Phone", party.contactInfo?.tel);
  return rows;
}

function bankCoreRows(bank: BankDetails | IntermediaryBank): DetailRow[] {
  const rows: DetailRow[] = [];
  push(rows, "Bank", bank.name);
  push(rows, "Account number", bank.accountNum, true);
  push(rows, "Account type", ACCOUNT_TYPES[bank.accountType ?? ""] ?? "");
  push(rows, "BIC", bank.BIC, true);
  push(rows, "SWIFT", bank.SWIFT, true);
  push(rows, "ABA routing", bank.ABA, true);
  push(rows, "Bank address", formatPostalAddress(bank.address));
  return rows;
}

export interface PaymentDestination {
  /** Who the money goes to: the bank beneficiary, else the party name. */
  beneficiary: string;
  bank: DetailRow[] | null;
  intermediaryBank: DetailRow[] | null;
  wallet: DetailRow[] | null;
}

function hasBank(bank: BankDetails | null | undefined): bank is BankDetails {
  return Boolean(bank && (text(bank.accountNum) || text(bank.name)));
}

/**
 * Where to send the money: the party's bank account and/or wallet, as rows.
 * `bank`, `intermediaryBank` and `wallet` are null when the invoice has none.
 */
export function paymentDestination(party: Party): PaymentDestination {
  const routing = party.paymentRouting;
  const bank = hasBank(routing?.bank) ? routing.bank : null;
  const beneficiary = text(bank?.beneficiary) || text(party.name);

  let bankRows: DetailRow[] | null = null;
  if (bank) {
    bankRows = [];
    push(bankRows, "Beneficiary", bank.beneficiary);
    bankRows.push(...bankCoreRows(bank));
    push(bankRows, "Payment reference", bank.memo);
  }

  const intermediary = bank?.intermediaryBank;
  const intermediaryRows =
    intermediary && (text(intermediary.name) || text(intermediary.accountNum))
      ? bankCoreRows(intermediary)
      : null;

  const wallet = routing?.wallet;
  let walletRows: DetailRow[] | null = null;
  if (wallet && text(wallet.address)) {
    walletRows = [];
    push(walletRows, "Network", wallet.chainName);
    push(walletRows, "Chain ID", wallet.chainId, true);
    push(walletRows, "Wallet address", wallet.address, true);
  }

  return {
    beneficiary,
    bank: bankRows,
    intermediaryBank: intermediaryRows,
    wallet: walletRows,
  };
}

export function hasPaymentDestination(dest: PaymentDestination): boolean {
  return Boolean(dest.bank || dest.wallet);
}

/** A tag as one short label: "dimension: label" (the value when no label). */
export function formatTag(tag: {
  dimension: string;
  value: string;
  label?: string | null;
}): string {
  const shown = text(tag.label) || text(tag.value);
  const dimension = text(tag.dimension);
  return dimension ? `${dimension}: ${shown}` : shown;
}

/** Tax percent without trailing zeros: 21 -> "21%", 7.5 -> "7.5%". */
export function formatTaxPercent(percent: number): string {
  const safe = Number.isFinite(percent) ? percent : 0;
  return `${Number(safe.toFixed(4))}%`;
}
