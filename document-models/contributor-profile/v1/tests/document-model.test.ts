import { describe, expect, it } from "vitest";
import {
  AT,
  LATER,
  actions,
  apply,
  lastOperation,
  save,
  utils,
} from "./fixtures.js";

describe("Contributor Profile v1 profile", () => {
  it("creates a document with the declared type and empty initial state", () => {
    const document = utils.createDocument();
    expect(document.header.documentType).toBe("billing/contributor-profile");
    expect(document.state.global).toStrictEqual({
      id: null,
      name: null,
      address: null,
      contactInfo: null,
      country: null,
      currency: null,
      paymentRouting: null,
      updatedAt: null,
    });
  });

  it("saves the legal entity and payment routing fields", () => {
    const document = apply(utils.createDocument(), save());
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global).toEqual({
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
      contactInfo: {
        tel: "+31 20 555 0100",
        email: "alice@example.com",
      },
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
          accountType: "CHECKING",
          beneficiary: "Alice Consulting",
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
          memo: "Invoice payment",
        },
        wallet: {
          rpc: "https://ethereum-rpc.publicnode.com",
          chainName: "Ethereum",
          chainId: "1",
          address: "0x1111111111111111111111111111111111111111",
        },
      },
      updatedAt: AT,
    });
  });

  it("saves an optional default currency and replaces the profile", () => {
    const document = apply(
      utils.createDocument(),
      save(),
      save({
        name: "Alice Studio",
        currency: "USD",
        at: LATER,
        paymentRouting: null,
      }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global.name).toBe("Alice Studio");
    expect(document.state.global.currency).toBe("USD");
    expect(document.state.global.paymentRouting).toBeNull();
    expect(document.state.global.updatedAt).toBe(LATER);
  });

  it("saves an old profile action without a currency as null", () => {
    const { currency: _currency, ...oldInput } = save().input;
    const document = apply(
      utils.createDocument(),
      actions.saveProfile({ ...oldInput, at: AT }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global.currency).toBeNull();
  });

  it("trims text, lowercases the wallet address, and turns blank fields into null", () => {
    const document = apply(
      utils.createDocument(),
      actions.saveProfile({
        name: "  Alice\u200b Consulting  ",
        id: { taxId: " ", corpRegId: null },
        address: {
          streetAddress: "",
          extendedAddress: null,
          city: " ",
          postalCode: null,
          country: null,
          stateProvince: null,
        },
        contactInfo: { tel: "", email: "  " },
        country: "",
        currency: "",
        paymentRouting: {
          bank: {
            name: "",
            address: null,
            ABA: "",
            BIC: null,
            SWIFT: null,
            accountNum: " ",
            accountType: null,
            beneficiary: null,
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
            memo: null,
          },
          wallet: {
            rpc: null,
            chainName: null,
            chainId: null,
            address: "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA ",
          },
        },
        at: AT,
      }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global).toMatchObject({
      name: "Alice Consulting",
      id: null,
      address: null,
      contactInfo: null,
      country: null,
      currency: null,
      paymentRouting: {
        bank: null,
        wallet: {
          rpc: null,
          chainName: null,
          chainId: null,
          address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        },
      },
      updatedAt: AT,
    });
  });

  it.each([
    ["name", { name: " " }, "Enter your legal entity name."],
    ["name", { name: "a".repeat(201) }, "Must be 200 characters or fewer."],
    [
      "taxId",
      { id: { taxId: "a".repeat(81) } },
      "Must be 80 characters or fewer.",
    ],
    [
      "email",
      { contactInfo: { email: "a".repeat(255) } },
      "Must be 254 characters or fewer.",
    ],
    [
      "walletAddress",
      {
        paymentRouting: {
          wallet: { address: "0x1234" },
        },
      },
      "Enter a 0x wallet address.",
    ],
    [
      "walletAddress",
      {
        paymentRouting: {
          wallet: {
            address: "0x0000000000000000000000000000000000000000",
          },
        },
      },
      "Enter a 0x wallet address.",
    ],
    ["country", { country: "UnitedStates" }, "Choose a country."],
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
  ] as const)("refuses the invalid field %s", (field, overrides, message) => {
    const document = apply(
      utils.createDocument(),
      actions.saveProfile({ ...save().input, ...overrides, at: AT }),
    );
    expect(lastOperation(document)?.errorCode).toBe("INVALID_INPUT");
    expect(lastOperation(document)?.error).toBe(
      `INVALID_INPUT [${field}]: ${message}`,
    );
    expect(document.state.global.name).toBeNull();
    expect(document.state.global.updatedAt).toBeNull();
  });

  it("refuses an unsupported account type before the reducer runs", () => {
    expect(() =>
      actions.saveProfile({
        ...save().input,
        paymentRouting: {
          bank: { accountType: "CRYPTO" as never },
        },
        at: AT,
      }),
    ).toThrow();
  });

  it("keeps the previous profile when a later save is refused", () => {
    const document = apply(
      utils.createDocument(),
      save(),
      save({ name: "", at: LATER }),
    );
    expect(lastOperation(document)?.errorCode).toBe("INVALID_INPUT");
    expect(document.state.global.name).toBe("Alice Consulting");
    expect(document.state.global.updatedAt).toBe(AT);
  });
});
