/**
 * Shared rules for a contributor's private profile. The document model
 * validates actions with these rules, and the profile form checks the same
 * ones before saving, so a saved profile can prefill an invoice that the
 * Invoice v2 model and billing-api accept.
 *
 * Field names in issues are the flat form field names (for example
 * `bankStreetAddress`), so the editor can mark the matching input.
 */
import {
  ACCOUNT_TYPES,
  CHAIN_PRESETS,
  CURRENCY_TICKERS,
} from "./invoiceEditorOptions.js";
import { isCountryCode } from "./profileCountry.js";

export const PROFILE_ACCOUNT_TYPES = ACCOUNT_TYPES;

export type ProfileAccountType = (typeof PROFILE_ACCOUNT_TYPES)[number];

export interface ContributorProfileAddress {
  streetAddress?: string | null;
  extendedAddress?: string | null;
  city?: string | null;
  postalCode?: string | null;
  country?: string | null;
  stateProvince?: string | null;
}

export interface ContributorProfileLegalEntityId {
  taxId?: string | null;
  corpRegId?: string | null;
}

export interface ContributorProfileContactInfo {
  tel?: string | null;
  email?: string | null;
}

export interface ContributorProfileIntermediaryBank {
  name?: string | null;
  address?: ContributorProfileAddress | null;
  ABA?: string | null;
  BIC?: string | null;
  SWIFT?: string | null;
  accountNum?: string | null;
  accountType?: string | null;
  beneficiary?: string | null;
  memo?: string | null;
}

export interface ContributorProfileBank extends ContributorProfileIntermediaryBank {
  intermediaryBank?: ContributorProfileIntermediaryBank | null;
}

export interface ContributorProfileWallet {
  rpc?: string | null;
  chainName?: string | null;
  chainId?: string | null;
  address?: string | null;
}

export interface ContributorProfilePaymentRouting {
  bank?: ContributorProfileBank | null;
  wallet?: ContributorProfileWallet | null;
}

export interface ContributorProfileValues {
  id?: ContributorProfileLegalEntityId | null;
  name?: string | null;
  address?: ContributorProfileAddress | null;
  contactInfo?: ContributorProfileContactInfo | null;
  country?: string | null;
  currency?: string | null;
  paymentRouting?: ContributorProfilePaymentRouting | null;
}

export interface NormalizedContributorProfileAddress {
  streetAddress: string | null;
  extendedAddress: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
  stateProvince: string | null;
}

export interface NormalizedContributorProfileLegalEntityId {
  taxId: string | null;
  corpRegId: string | null;
}

export interface NormalizedContributorProfileContactInfo {
  tel: string | null;
  email: string | null;
}

export interface NormalizedContributorProfileIntermediaryBank {
  name: string | null;
  address: NormalizedContributorProfileAddress | null;
  ABA: string | null;
  BIC: string | null;
  SWIFT: string | null;
  accountNum: string | null;
  accountType: ProfileAccountType | null;
  beneficiary: string | null;
  memo: string | null;
}

export interface NormalizedContributorProfileBank extends NormalizedContributorProfileIntermediaryBank {
  intermediaryBank: NormalizedContributorProfileIntermediaryBank | null;
}

export interface NormalizedContributorProfileWallet {
  rpc: string | null;
  chainName: string | null;
  chainId: string | null;
  address: string | null;
}

export interface NormalizedContributorProfilePaymentRouting {
  bank: NormalizedContributorProfileBank | null;
  wallet: NormalizedContributorProfileWallet | null;
}

export interface NormalizedContributorProfile {
  id: NormalizedContributorProfileLegalEntityId | null;
  name: string;
  address: NormalizedContributorProfileAddress | null;
  contactInfo: NormalizedContributorProfileContactInfo | null;
  country: string | null;
  currency: string | null;
  paymentRouting: NormalizedContributorProfilePaymentRouting | null;
}

export interface ProfileIssue {
  field: string;
  message: string;
}

export type ProfileValidationResult =
  | { ok: true; value: NormalizedContributorProfile }
  | { ok: false; issue: ProfileIssue };

class ProfileInputError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

/** Control characters, invisible formatting characters and BOM removed; trimmed. */
const INVISIBLE = /(?![\t\n\r])[\p{Cc}\p{Cf}]/gu;

const LIMITS = {
  text: 200,
  postalCode: 40,
  country: 80,
  taxId: 80,
  corpRegId: 80,
  email: 254,
  tel: 40,
  code: 40,
  accountNum: 80,
  chainName: 80,
  chainId: 40,
  walletAddress: 128,
  rpc: 1000,
} as const;

function normalizeOptional(
  value: string | null | undefined,
  field: string,
  max: number,
): string | null {
  if (value === null || value === undefined) return null;
  const clean = value.normalize("NFKC").replace(INVISIBLE, "").trim();
  if (clean === "") return null;
  if (clean.length > max) {
    throw new ProfileInputError(field, `Must be ${max} characters or fewer.`);
  }
  return clean;
}

function walletAddress(
  value: string | null | undefined,
  field: string,
): string | null {
  const clean = normalizeOptional(value, field, LIMITS.walletAddress);
  if (clean === null) return null;
  const lower = clean.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(lower) || /^0x0{40}$/.test(lower)) {
    throw new ProfileInputError(field, "Enter a 0x wallet address.");
  }
  return lower;
}

function accountType(
  value: string | null | undefined,
  field: string,
): ProfileAccountType | null {
  if (value === null || value === undefined || value.trim() === "") return null;
  if (!(PROFILE_ACCOUNT_TYPES as readonly string[]).includes(value)) {
    throw new ProfileInputError(field, "Choose a supported account type.");
  }
  return value as ProfileAccountType;
}

function countryCode(
  value: string | null | undefined,
  field: string,
): string | null {
  const clean = normalizeOptional(value, field, LIMITS.country);
  if (clean === null) return null;
  if (!isCountryCode(clean)) {
    throw new ProfileInputError(field, "Choose a country.");
  }
  return clean;
}

function currency(
  value: string | null | undefined,
  field: string,
): string | null {
  const clean = normalizeOptional(value, field, LIMITS.code);
  if (clean === null) return null;
  if (!(CURRENCY_TICKERS as readonly string[]).includes(clean)) {
    throw new ProfileInputError(field, "Choose a supported currency.");
  }
  return clean;
}

interface AddressFieldNames {
  streetAddress: string;
  extendedAddress: string;
  city: string;
  postalCode: string;
  country: string;
  stateProvince: string;
}

const ADDRESS_FIELDS: AddressFieldNames = {
  streetAddress: "streetAddress",
  extendedAddress: "extendedAddress",
  city: "city",
  postalCode: "postalCode",
  country: "addressCountry",
  stateProvince: "stateProvince",
};

const BANK_ADDRESS_FIELDS: AddressFieldNames = {
  streetAddress: "bankStreetAddress",
  extendedAddress: "bankExtendedAddress",
  city: "bankCity",
  postalCode: "bankPostalCode",
  country: "bankCountry",
  stateProvince: "bankStateProvince",
};

const INTERMEDIARY_ADDRESS_FIELDS: AddressFieldNames = {
  streetAddress: "intermediaryStreetAddress",
  extendedAddress: "intermediaryExtendedAddress",
  city: "intermediaryCity",
  postalCode: "intermediaryPostalCode",
  country: "intermediaryCountry",
  stateProvince: "intermediaryStateProvince",
};

function normalizeAddress(
  input: ContributorProfileAddress | null | undefined,
  names: AddressFieldNames,
): NormalizedContributorProfileAddress | null {
  if (input === null || input === undefined) return null;
  const address = {
    streetAddress: normalizeOptional(
      input.streetAddress,
      names.streetAddress,
      LIMITS.text,
    ),
    extendedAddress: normalizeOptional(
      input.extendedAddress,
      names.extendedAddress,
      LIMITS.text,
    ),
    city: normalizeOptional(input.city, names.city, LIMITS.text),
    postalCode: normalizeOptional(
      input.postalCode,
      names.postalCode,
      LIMITS.postalCode,
    ),
    country: countryCode(input.country, names.country),
    stateProvince: normalizeOptional(
      input.stateProvince,
      names.stateProvince,
      LIMITS.text,
    ),
  };
  return Object.values(address).some((value) => value !== null)
    ? address
    : null;
}

function normalizeBankCore(
  input: ContributorProfileBank | ContributorProfileIntermediaryBank,
  names: {
    name: string;
    beneficiary: string;
    accountNum: string;
    accountType: string;
    ABA: string;
    BIC: string;
    SWIFT: string;
    memo: string;
  },
  addressNames: AddressFieldNames,
): NormalizedContributorProfileIntermediaryBank {
  return {
    name: normalizeOptional(input.name, names.name, LIMITS.text),
    address: normalizeAddress(input.address, addressNames),
    ABA: normalizeOptional(input.ABA, names.ABA, LIMITS.code),
    BIC: normalizeOptional(input.BIC, names.BIC, LIMITS.code),
    SWIFT: normalizeOptional(input.SWIFT, names.SWIFT, LIMITS.code),
    accountNum: normalizeOptional(
      input.accountNum,
      names.accountNum,
      LIMITS.accountNum,
    ),
    accountType: accountType(input.accountType, names.accountType),
    beneficiary: normalizeOptional(
      input.beneficiary,
      names.beneficiary,
      LIMITS.text,
    ),
    memo: normalizeOptional(input.memo, names.memo, LIMITS.text),
  };
}

function coreIsEmpty(
  value:
    | NormalizedContributorProfileIntermediaryBank
    | NormalizedContributorProfileBank,
): boolean {
  return (
    value.name === null &&
    value.address === null &&
    value.ABA === null &&
    value.BIC === null &&
    value.SWIFT === null &&
    value.accountNum === null &&
    value.accountType === null &&
    value.beneficiary === null &&
    value.memo === null
  );
}

function normalizeBank(
  input: ContributorProfileBank | null | undefined,
): NormalizedContributorProfileBank | null {
  if (input === null || input === undefined) return null;
  const core = normalizeBankCore(
    input,
    {
      name: "bankName",
      beneficiary: "bankBeneficiary",
      accountNum: "accountNum",
      accountType: "accountType",
      ABA: "bankABA",
      BIC: "bankBIC",
      SWIFT: "bankSWIFT",
      memo: "bankMemo",
    },
    BANK_ADDRESS_FIELDS,
  );
  const intermediaryBank =
    input.intermediaryBank === null || input.intermediaryBank === undefined
      ? null
      : (() => {
          const normalized = normalizeBankCore(
            input.intermediaryBank,
            {
              name: "intermediaryName",
              beneficiary: "intermediaryBeneficiary",
              accountNum: "intermediaryAccountNum",
              accountType: "intermediaryAccountType",
              ABA: "intermediaryABA",
              BIC: "intermediaryBIC",
              SWIFT: "intermediarySWIFT",
              memo: "intermediaryMemo",
            },
            INTERMEDIARY_ADDRESS_FIELDS,
          );
          return coreIsEmpty(normalized) ? null : normalized;
        })();
  const bank = { ...core, intermediaryBank };
  return coreIsEmpty(bank) && intermediaryBank === null ? null : bank;
}

function normalizeWallet(
  input: ContributorProfileWallet | null | undefined,
): NormalizedContributorProfileWallet | null {
  if (input === null || input === undefined) return null;
  const rpc = normalizeOptional(input.rpc, "walletRpc", LIMITS.rpc);
  const chainName = normalizeOptional(
    input.chainName,
    "walletChainName",
    LIMITS.chainName,
  );
  const chainId = normalizeOptional(
    input.chainId,
    "walletChainId",
    LIMITS.chainId,
  );
  if (chainId !== null || chainName !== null || rpc !== null) {
    const preset = CHAIN_PRESETS.find(
      (candidate) =>
        candidate.chainId === chainId &&
        candidate.chainName === chainName &&
        candidate.rpc === rpc,
    );
    if (!preset) {
      throw new ProfileInputError("walletChainId", "Choose a supported chain.");
    }
  }
  const wallet = {
    rpc,
    chainName,
    chainId,
    address: walletAddress(input.address, "walletAddress"),
  };
  return Object.values(wallet).some((value) => value !== null) ? wallet : null;
}

function normalize(
  input: ContributorProfileValues,
): NormalizedContributorProfile {
  const name = normalizeOptional(input.name, "name", LIMITS.text);
  if (name === null) {
    throw new ProfileInputError("name", "Enter your legal entity name.");
  }
  const idSource = input.id;
  const id =
    idSource === null || idSource === undefined
      ? null
      : (() => {
          const normalized = {
            taxId: normalizeOptional(idSource.taxId, "taxId", LIMITS.taxId),
            corpRegId: normalizeOptional(
              idSource.corpRegId,
              "corpRegId",
              LIMITS.corpRegId,
            ),
          };
          return normalized.taxId === null && normalized.corpRegId === null
            ? null
            : normalized;
        })();
  const contactSource = input.contactInfo;
  const contactInfo =
    contactSource === null || contactSource === undefined
      ? null
      : (() => {
          const normalized = {
            tel: normalizeOptional(contactSource.tel, "tel", LIMITS.tel),
            email: normalizeOptional(
              contactSource.email,
              "email",
              LIMITS.email,
            ),
          };
          return normalized.tel === null && normalized.email === null
            ? null
            : normalized;
        })();
  const routingSource = input.paymentRouting;
  const paymentRouting =
    routingSource === null || routingSource === undefined
      ? null
      : (() => {
          const bank = normalizeBank(routingSource.bank);
          const wallet = normalizeWallet(routingSource.wallet);
          return bank === null && wallet === null ? null : { bank, wallet };
        })();
  return {
    id,
    name,
    address: normalizeAddress(input.address, ADDRESS_FIELDS),
    contactInfo,
    country: countryCode(input.country, "country"),
    currency: currency(input.currency, "currency"),
    paymentRouting,
  };
}

export function validateContributorProfile(
  input: ContributorProfileValues,
): ProfileValidationResult {
  try {
    return { ok: true, value: normalize(input) };
  } catch (error) {
    if (error instanceof ProfileInputError) {
      return {
        ok: false,
        issue: { field: error.field, message: error.message },
      };
    }
    throw error;
  }
}

/** True when a document still has no saved profile fields. */
export function isEmptyContributorProfile(
  values: ContributorProfileValues,
): boolean {
  return (
    values.name == null &&
    values.id == null &&
    values.address == null &&
    values.contactInfo == null &&
    values.country == null &&
    values.currency == null &&
    values.paymentRouting == null
  );
}
