/**
 * Shared validation and normalization rules for the organization's billing
 * details (ADR 0022). Used by the Billing Workspace document model reducer,
 * the `billing-api` subgraph, and the Settings → Organization form.
 *
 * Country codes are checked strictly against ISO 3166-1 alpha-2 codes with
 * `isCountryCode` (never the fuzzy name lookup).
 */
import { isCountryCode } from "./profileCountry.js";

export interface OrganizationBillingAddressInput {
  streetAddress?: string | null;
  extendedAddress?: string | null;
  city?: string | null;
  stateProvince?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

export interface OrganizationBillingDetailsInput {
  legalName?: string | null;
  taxId?: string | null;
  corpRegId?: string | null;
  address?: OrganizationBillingAddressInput | null;
  email?: string | null;
  tel?: string | null;
}

export interface OrganizationBillingAddress {
  streetAddress: string | null;
  extendedAddress: string | null;
  city: string | null;
  stateProvince: string | null;
  postalCode: string | null;
  country: string | null;
}

export interface OrganizationBillingDetails {
  legalName: string;
  taxId: string | null;
  corpRegId: string | null;
  address: OrganizationBillingAddress | null;
  email: string | null;
  tel: string | null;
}

export interface OrganizationBillingDetailsIssue {
  field: string;
  message: string;
}

export type OrganizationBillingDetailsValidationResult =
  | { ok: true; value: OrganizationBillingDetails }
  | { ok: false; issue: OrganizationBillingDetailsIssue };

class BillingDetailsInputError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

/** Control characters, invisible formatting characters and BOM removed; trimmed. */
const INVISIBLE = /(?![\t\n\r])[\p{Cc}\p{Cf}]/gu;

export const BILLING_DETAILS_LIMITS = {
  text: 200,
  postalCode: 40,
  country: 80,
  taxId: 80,
  corpRegId: 80,
  email: 254,
  tel: 40,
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
    throw new BillingDetailsInputError(
      field,
      `Must be ${max} characters or fewer.`,
    );
  }
  return clean;
}

function normalizeCountryCode(
  value: string | null | undefined,
  field: string,
): string | null {
  const clean = normalizeOptional(value, field, BILLING_DETAILS_LIMITS.country);
  if (clean === null) return null;
  if (!isCountryCode(clean)) {
    throw new BillingDetailsInputError(field, "Choose a country.");
  }
  return clean;
}

/** One "@", no spaces, and a dot in the domain: a typo check, not a mailbox check. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/u;

function normalizeEmail(value: string | null | undefined): string | null {
  const clean = normalizeOptional(value, "email", BILLING_DETAILS_LIMITS.email);
  if (clean === null) return null;
  if (!EMAIL_SHAPE.test(clean)) {
    throw new BillingDetailsInputError("email", "Enter an email address.");
  }
  return clean;
}

function normalizeAddress(
  input: OrganizationBillingAddressInput | null | undefined,
): OrganizationBillingAddress | null {
  if (input === null || input === undefined) return null;
  const address: OrganizationBillingAddress = {
    streetAddress: normalizeOptional(
      input.streetAddress,
      "address.streetAddress",
      BILLING_DETAILS_LIMITS.text,
    ),
    extendedAddress: normalizeOptional(
      input.extendedAddress,
      "address.extendedAddress",
      BILLING_DETAILS_LIMITS.text,
    ),
    city: normalizeOptional(
      input.city,
      "address.city",
      BILLING_DETAILS_LIMITS.text,
    ),
    stateProvince: normalizeOptional(
      input.stateProvince,
      "address.stateProvince",
      BILLING_DETAILS_LIMITS.text,
    ),
    postalCode: normalizeOptional(
      input.postalCode,
      "address.postalCode",
      BILLING_DETAILS_LIMITS.postalCode,
    ),
    country: normalizeCountryCode(input.country, "address.country"),
  };
  return Object.values(address).some((value) => value !== null)
    ? address
    : null;
}

function normalize(
  input: OrganizationBillingDetailsInput,
): OrganizationBillingDetails {
  const legalName = normalizeOptional(
    input.legalName,
    "legalName",
    BILLING_DETAILS_LIMITS.text,
  );
  if (legalName === null) {
    throw new BillingDetailsInputError(
      "legalName",
      "Enter the organization's legal name.",
    );
  }
  return {
    legalName,
    taxId: normalizeOptional(
      input.taxId,
      "taxId",
      BILLING_DETAILS_LIMITS.taxId,
    ),
    corpRegId: normalizeOptional(
      input.corpRegId,
      "corpRegId",
      BILLING_DETAILS_LIMITS.corpRegId,
    ),
    address: normalizeAddress(input.address),
    email: normalizeEmail(input.email),
    tel: normalizeOptional(input.tel, "tel", BILLING_DETAILS_LIMITS.tel),
  };
}

export function validateOrganizationBillingDetails(
  input: OrganizationBillingDetailsInput,
): OrganizationBillingDetailsValidationResult {
  try {
    return { ok: true, value: normalize(input) };
  } catch (error) {
    if (error instanceof BillingDetailsInputError) {
      return {
        ok: false,
        issue: { field: error.field, message: error.message },
      };
    }
    throw error;
  }
}
