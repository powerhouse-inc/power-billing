/**
 * Turns a saved private profile into the Invoice v2 issuer shape, for
 * prefilling a new private draft only. Existing drafts are never changed.
 */
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import { isEmptyContributorProfile } from "../../../billing/contributorProfile.js";
import type {
  ContributorProfileAddress,
  ContributorProfileBank,
  ContributorProfileIntermediaryBank,
  ContributorProfileWallet,
} from "../../../billing/contributorProfile.js";
import type { ContributorProfileState } from "./contributor-profile-model.js";

type InvoiceIssuer = InvoiceState["issuer"];
type InvoiceAddress = NonNullable<InvoiceIssuer["address"]>;
type InvoiceBank = NonNullable<
  NonNullable<InvoiceIssuer["paymentRouting"]>["bank"]
>;
type InvoiceIntermediaryBank = NonNullable<InvoiceBank["intermediaryBank"]>;
type InvoiceWallet = NonNullable<
  NonNullable<InvoiceIssuer["paymentRouting"]>["wallet"]
>;

function address(
  value: ContributorProfileAddress | null | undefined,
): InvoiceAddress | null {
  if (!value) return null;
  return {
    streetAddress: value.streetAddress ?? null,
    extendedAddress: value.extendedAddress ?? null,
    city: value.city ?? null,
    postalCode: value.postalCode ?? null,
    country: value.country ?? null,
    stateProvince: value.stateProvince ?? null,
  };
}

/** The invoice model requires an address object on a bank; use blanks when none. */
function requiredAddress(
  value: ContributorProfileAddress | null | undefined,
): InvoiceAddress {
  return (
    address(value) ?? {
      streetAddress: null,
      extendedAddress: null,
      city: null,
      postalCode: null,
      country: null,
      stateProvince: null,
    }
  );
}

function invoiceAccountType(
  value: string | null | undefined,
): InvoiceBank["accountType"] {
  if (
    value === "CHECKING" ||
    value === "SAVINGS" ||
    value === "TRUST" ||
    value === "WALLET"
  ) {
    return value;
  }
  return null;
}

function intermediaryBank(
  value: ContributorProfileIntermediaryBank | null | undefined,
): InvoiceIntermediaryBank | null {
  if (!value) return null;
  return {
    name: value.name ?? "",
    address: requiredAddress(value.address),
    ABA: value.ABA ?? null,
    BIC: value.BIC ?? null,
    SWIFT: value.SWIFT ?? null,
    accountNum: value.accountNum ?? "",
    accountType: invoiceAccountType(value.accountType),
    beneficiary: value.beneficiary ?? null,
    memo: value.memo ?? null,
  };
}

function bank(
  value: ContributorProfileBank | null | undefined,
): InvoiceBank | null {
  if (!value) return null;
  return {
    name: value.name ?? "",
    address: requiredAddress(value.address),
    ABA: value.ABA ?? null,
    BIC: value.BIC ?? null,
    SWIFT: value.SWIFT ?? null,
    accountNum: value.accountNum ?? "",
    accountType: invoiceAccountType(value.accountType),
    beneficiary: value.beneficiary ?? null,
    intermediaryBank: intermediaryBank(value.intermediaryBank),
    memo: value.memo ?? null,
  };
}

function wallet(
  value: ContributorProfileWallet | null | undefined,
): InvoiceWallet | null {
  if (!value) return null;
  return {
    rpc: value.rpc ?? null,
    chainName: value.chainName ?? null,
    chainId: value.chainId ?? null,
    address: value.address ?? null,
  };
}

/** The issuer to prefill on a new draft, or null when the profile has no data. */
export function profileToInvoiceIssuer(
  profile: ContributorProfileState | null | undefined,
): InvoiceIssuer | null {
  if (!profile || isEmptyContributorProfile(profile)) return null;
  const routing = profile.paymentRouting;
  const bankRouting = bank(routing?.bank);
  const walletRouting = wallet(routing?.wallet);
  return {
    id: profile.id
      ? {
          taxId: profile.id.taxId ?? null,
          corpRegId: profile.id.corpRegId ?? null,
        }
      : null,
    name: profile.name ?? null,
    address: address(profile.address),
    contactInfo: profile.contactInfo
      ? {
          tel: profile.contactInfo.tel ?? null,
          email: profile.contactInfo.email ?? null,
        }
      : null,
    country: profile.country ?? null,
    paymentRouting:
      bankRouting || walletRouting
        ? { bank: bankRouting, wallet: walletRouting }
        : null,
  };
}
