/**
 * Turns a saved private profile into the Invoice v2 issuer shape, for
 * prefilling a new private draft only. Existing drafts are never changed.
 */
import { actions as invoiceActions } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceState } from "@powerhousedao/invoice/document-models/invoice";
import type { Action } from "document-model";
import { isEmptyContributorProfile } from "../../../billing/contributorProfile.js";
import type {
  ContributorProfileAddress,
  ContributorProfileBank,
  ContributorProfileIntermediaryBank,
  ContributorProfileWallet,
} from "../../../billing/contributorProfile.js";
import type { OrganizationBillingDetails } from "../../../billing/organizationBillingDetails.js";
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

/**
 * Turns profile issuer and default currency into invoice actions so a new
 * private draft can be created empty, checked for isolation, and then
 * prefilled through the guarded write path (ADR 0021).
 */
export function profilePrefillActions(
  issuer: InvoiceIssuer | null | undefined,
  currency: string | null | undefined,
): Action[] {
  const out: Action[] = [];
  if (issuer) {
    const id = issuer.id?.taxId ?? issuer.id?.corpRegId ?? null;
    const addr = issuer.address;
    const contact = issuer.contactInfo;
    const hasBasic =
      id !== null ||
      issuer.name !== null ||
      issuer.country !== null ||
      addr !== null ||
      contact !== null;
    if (hasBasic) {
      out.push(
        invoiceActions.editIssuer({
          ...(id !== null ? { id } : {}),
          ...(issuer.name !== null ? { name: issuer.name } : {}),
          ...(issuer.country !== null ? { country: issuer.country } : {}),
          ...(addr
            ? {
                streetAddress: addr.streetAddress,
                extendedAddress: addr.extendedAddress,
                city: addr.city,
                postalCode: addr.postalCode,
                stateProvince: addr.stateProvince,
                ...(addr.country !== null ? { country: addr.country } : {}),
              }
            : {}),
          ...(contact
            ? {
                tel: contact.tel,
                email: contact.email,
              }
            : {}),
        }),
      );
    }
    const routing = issuer.paymentRouting;
    if (routing?.bank) {
      const b = routing.bank;
      const ib = b.intermediaryBank;
      out.push(
        invoiceActions.editIssuerBank({
          name: b.name,
          streetAddress: b.address.streetAddress,
          extendedAddress: b.address.extendedAddress,
          city: b.address.city,
          postalCode: b.address.postalCode,
          country: b.address.country,
          stateProvince: b.address.stateProvince,
          ABA: b.ABA,
          BIC: b.BIC,
          SWIFT: b.SWIFT,
          accountNum: b.accountNum,
          accountType: b.accountType,
          beneficiary: b.beneficiary,
          memo: b.memo,
          ...(ib
            ? {
                nameIntermediary: ib.name,
                streetAddressIntermediary: ib.address.streetAddress,
                extendedAddressIntermediary: ib.address.extendedAddress,
                cityIntermediary: ib.address.city,
                postalCodeIntermediary: ib.address.postalCode,
                countryIntermediary: ib.address.country,
                stateProvinceIntermediary: ib.address.stateProvince,
                ABAIntermediary: ib.ABA,
                BICIntermediary: ib.BIC,
                SWIFTIntermediary: ib.SWIFT,
                accountNumIntermediary: ib.accountNum,
                accountTypeIntermediary: ib.accountType,
                beneficiaryIntermediary: ib.beneficiary,
                memoIntermediary: ib.memo,
              }
            : {}),
        }),
      );
    }
    if (routing?.wallet) {
      out.push(
        invoiceActions.editIssuerWallet({
          rpc: routing.wallet.rpc,
          chainName: routing.wallet.chainName,
          chainId: routing.wallet.chainId,
          address: routing.wallet.address,
        }),
      );
    }
  }
  if (currency) {
    out.push(invoiceActions.editInvoice({ currency }));
  }
  return out;
}

/**
 * The invoice number and issue date a new draft starts with, when the caller
 * names them (the agent does; the New invoice button leaves both empty).
 */
export function invoiceStartActions(
  start: { invoiceNo?: string; dateIssued?: string } | undefined,
): Action[] {
  const invoiceNo = start?.invoiceNo?.trim();
  const dateIssued = start?.dateIssued?.trim();
  if (!invoiceNo && !dateIssued) return [];
  return [
    invoiceActions.editInvoice({
      ...(invoiceNo ? { invoiceNo } : {}),
      ...(dateIssued ? { dateIssued } : {}),
    }),
  ];
}

/**
 * Turns the organization's shared billing details (ADR 0022) into an
 * `editPayer` invoice action so a new private draft has its bill-to party
 * ("To") prefilled through the same guarded write path as the private profile.
 *
 * Follows the issuer prefill's rule for the invoice model's single id per
 * party: `taxId` takes precedence, falling back to `corpRegId`.
 */
export function organizationBillingDetailsToPayerActions(
  details: OrganizationBillingDetails | null | undefined,
): Action[] {
  if (!details) return [];
  const name = details.legalName.trim() || null;
  const taxId = details.taxId?.trim() || null;
  const corpRegId = details.corpRegId?.trim() || null;
  const id = taxId ?? corpRegId ?? null;
  const rawAddr = details.address;
  const addr = rawAddr
    ? {
        streetAddress: rawAddr.streetAddress?.trim() || null,
        extendedAddress: rawAddr.extendedAddress?.trim() || null,
        city: rawAddr.city?.trim() || null,
        postalCode: rawAddr.postalCode?.trim() || null,
        stateProvince: rawAddr.stateProvince?.trim() || null,
        country: rawAddr.country?.trim() || null,
      }
    : null;
  const nonEmptyAddr =
    addr && Object.values(addr).some((value) => value !== null) ? addr : null;
  const email = details.email?.trim() || null;
  const tel = details.tel?.trim() || null;
  const hasContact = email !== null || tel !== null;
  if (name === null && id === null && nonEmptyAddr === null && !hasContact) {
    return [];
  }
  return [
    invoiceActions.editPayer({
      ...(id !== null ? { id } : {}),
      ...(name !== null ? { name } : {}),
      ...(nonEmptyAddr
        ? {
            streetAddress: nonEmptyAddr.streetAddress,
            extendedAddress: nonEmptyAddr.extendedAddress,
            city: nonEmptyAddr.city,
            postalCode: nonEmptyAddr.postalCode,
            stateProvince: nonEmptyAddr.stateProvince,
            ...(nonEmptyAddr.country !== null
              ? { country: nonEmptyAddr.country }
              : {}),
          }
        : {}),
      ...(hasContact ? { email, tel } : {}),
    }),
  ];
}
