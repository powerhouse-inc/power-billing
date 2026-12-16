import { ContributorProfileV1 } from "../../index.js";

export const { actions, reducer, utils } = ContributorProfileV1;

export type ContributorProfileDocument = ReturnType<
  typeof utils.createDocument
>;

export const AT = "2026-12-16T10:00:00.000Z";
export const LATER = "2026-12-16T11:00:00.000Z";

export function apply(
  document: ContributorProfileDocument,
  ...list: Parameters<typeof reducer>[1][]
): ContributorProfileDocument {
  return list.reduce((doc, action) => reducer(doc, action), document);
}

export function lastOperation(document: ContributorProfileDocument) {
  return document.operations.global.at(-1);
}

/** A complete profile that the Invoice v2 issuer shape accepts. */
export const PROFILE = {
  id: { taxId: "NL123", corpRegId: "KVK456" },
  name: "Alice Consulting",
  address: {
    streetAddress: "Keizersgracht 1",
    extendedAddress: null,
    city: "Amsterdam",
    postalCode: "1015 CJ",
    country: "NL",
    stateProvince: null,
  },
  contactInfo: { tel: "+31 20 555 0100", email: "alice@example.com" },
  country: "NL",
  currency: "EUR",
  paymentRouting: {
    bank: {
      name: "Example Bank",
      address: {
        streetAddress: "Bank Street 2",
        extendedAddress: null,
        city: "Amsterdam",
        postalCode: "1000 AA",
        country: "NL",
        stateProvince: null,
      },
      ABA: null,
      BIC: "EXABNL2A",
      SWIFT: null,
      accountNum: "NL91EXAB0000000001",
      accountType: "CHECKING" as const,
      beneficiary: "Alice Consulting",
      memo: "Invoice payment",
      intermediaryBank: {
        name: "Intermediary Bank",
        address: null,
        ABA: null,
        BIC: "INTENL2A",
        SWIFT: null,
        accountNum: "9988",
        accountType: null,
        beneficiary: null,
        memo: null,
      },
    },
    wallet: {
      rpc: "https://ethereum-rpc.publicnode.com",
      chainName: "Ethereum",
      chainId: "1",
      address: "0x1111111111111111111111111111111111111111",
    },
  },
};

export const FULL_PROFILE = {
  ...PROFILE,
  at: AT,
};

export function save(
  overrides: Partial<Parameters<typeof actions.saveProfile>[0]> = {},
) {
  return actions.saveProfile({ ...FULL_PROFILE, ...overrides });
}
