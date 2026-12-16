import { describe, expect, it } from "vitest";
import {
  isEmptyContributorProfile,
  validateContributorProfile,
} from "./contributorProfile.js";

const PROFILE = {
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
      ABA: "123",
      BIC: "EXABNL2A",
      SWIFT: "EXABNL2A",
      accountNum: "NL91EXAB0000000001",
      accountType: "SAVINGS" as const,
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

describe("validateContributorProfile", () => {
  it("normalizes a complete profile", () => {
    const result = validateContributorProfile(PROFILE);
    expect(result).toEqual({
      ok: true,
      value: {
        ...PROFILE,
        name: "Alice Consulting",
        paymentRouting: {
          bank: {
            ...PROFILE.paymentRouting.bank,
            intermediaryBank: PROFILE.paymentRouting.bank.intermediaryBank,
          },
          wallet: PROFILE.paymentRouting.wallet,
        },
      },
    });
  });

  it.each([
    ["name", { name: null }, "Enter your legal entity name."],
    ["name", { name: "a".repeat(201) }, "Must be 200 characters or fewer."],
    [
      "postalCode",
      { address: { postalCode: "a".repeat(41) } },
      "Must be 40 characters or fewer.",
    ],
    [
      "addressCountry",
      { address: { country: "a".repeat(81) } },
      "Must be 80 characters or fewer.",
    ],
    [
      "corpRegId",
      { id: { corpRegId: "a".repeat(81) } },
      "Must be 80 characters or fewer.",
    ],
    [
      "tel",
      { contactInfo: { tel: "a".repeat(41) } },
      "Must be 40 characters or fewer.",
    ],
    ["country", { country: "a".repeat(81) }, "Must be 80 characters or fewer."],
    [
      "accountNum",
      {
        paymentRouting: {
          bank: { accountNum: "a".repeat(81) },
        },
      },
      "Must be 80 characters or fewer.",
    ],
    [
      "bankBIC",
      {
        paymentRouting: {
          bank: { BIC: "a".repeat(41) },
        },
      },
      "Must be 40 characters or fewer.",
    ],
    [
      "intermediaryAccountNum",
      {
        paymentRouting: {
          bank: {
            intermediaryBank: { accountNum: "a".repeat(81) },
          },
        },
      },
      "Must be 80 characters or fewer.",
    ],
    [
      "walletChainName",
      {
        paymentRouting: {
          wallet: { chainName: "a".repeat(81) },
        },
      },
      "Must be 80 characters or fewer.",
    ],
    [
      "walletChainId",
      {
        paymentRouting: {
          wallet: { chainId: "a".repeat(41) },
        },
      },
      "Must be 40 characters or fewer.",
    ],
    [
      "walletAddress",
      {
        paymentRouting: {
          wallet: { address: "0x0000000000000000000000000000000000000000" },
        },
      },
      "Enter a 0x wallet address.",
    ],
    ["country", { country: "UnitedStates" }, "Choose a country."],
    [
      "addressCountry",
      { address: { country: "United States" } },
      "Choose a country.",
    ],
    ["currency", { currency: "BTC" }, "Choose a supported currency."],
    [
      "walletChainId",
      {
        paymentRouting: {
          wallet: {
            chainName: "Ethereum",
            chainId: "1",
            rpc: "https://rpc.example",
          },
        },
      },
      "Choose a supported chain.",
    ],
    [
      "accountType",
      {
        paymentRouting: {
          bank: { accountType: "OTHER" },
        },
      },
      "Choose a supported account type.",
    ],
    [
      "accountType",
      {
        paymentRouting: {
          bank: { accountType: "WALLET" },
        },
      },
      "Choose a supported account type.",
    ],
    [
      "intermediaryAccountType",
      {
        paymentRouting: {
          bank: {
            intermediaryBank: { accountType: "OTHER" },
          },
        },
      },
      "Choose a supported account type.",
    ],
    [
      "walletAddress",
      {
        paymentRouting: {
          wallet: { address: "a".repeat(129) },
        },
      },
      "Must be 128 characters or fewer.",
    ],
  ] as const)("refuses %s with %s", (field, overrides, message) => {
    const result = validateContributorProfile({
      ...PROFILE,
      ...overrides,
    });
    expect(result).toEqual({
      ok: false,
      issue: { field, message },
    });
  });

  it("drops empty nested objects and treats blank text as null", () => {
    const result = validateContributorProfile({
      name: "  Alice  ",
      id: { taxId: " ", corpRegId: "" },
      address: {
        streetAddress: "",
        extendedAddress: " ",
        city: "\u200b",
        postalCode: null,
        country: undefined,
        stateProvince: "",
      },
      contactInfo: { tel: " ", email: "" },
      country: " ",
      currency: " ",
      paymentRouting: {
        bank: {
          name: "",
          address: null,
          ABA: null,
          BIC: null,
          SWIFT: null,
          accountNum: " ",
          accountType: null,
          beneficiary: null,
          memo: null,
          intermediaryBank: {
            name: "",
            address: null,
            ABA: null,
            BIC: null,
            SWIFT: null,
            accountNum: null,
            accountType: null,
            beneficiary: null,
            memo: null,
          },
        },
        wallet: { rpc: "", chainName: null, chainId: null, address: " " },
      },
    });
    expect(result).toEqual({
      ok: true,
      value: {
        id: null,
        name: "Alice",
        address: null,
        contactInfo: null,
        country: null,
        currency: null,
        paymentRouting: null,
      },
    });
  });

  it("keeps a bank with only an intermediary bank", () => {
    const result = validateContributorProfile({
      name: "Alice",
      paymentRouting: {
        bank: {
          intermediaryBank: { name: "Intermediary", accountNum: "1" },
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.paymentRouting).toEqual({
      bank: {
        name: null,
        address: null,
        ABA: null,
        BIC: null,
        SWIFT: null,
        accountNum: null,
        accountType: null,
        beneficiary: null,
        memo: null,
        intermediaryBank: {
          name: "Intermediary",
          address: null,
          ABA: null,
          BIC: null,
          SWIFT: null,
          accountNum: "1",
          accountType: null,
          beneficiary: null,
          memo: null,
        },
      },
      wallet: null,
    });
  });
});

describe("isEmptyContributorProfile", () => {
  it("is true only while every field is empty", () => {
    expect(isEmptyContributorProfile({})).toBe(true);
    expect(
      isEmptyContributorProfile({
        name: "Alice",
        paymentRouting: { wallet: { address: "0x1" } },
      }),
    ).toBe(false);
    expect(isEmptyContributorProfile({ paymentRouting: { bank: null } })).toBe(
      false,
    );
    expect(isEmptyContributorProfile({ currency: "USD" })).toBe(false);
  });
});
