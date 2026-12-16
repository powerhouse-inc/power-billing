import { describe, expect, it } from "vitest";
import type { Party } from "../../../billing/protocol.js";
import { isBeforePayAfter } from "../components/PaymentConfirmationSummary.js";
import {
  formatPostalAddress,
  formatTag,
  formatTaxPercent,
  hasPaymentDestination,
  partyRows,
  paymentDestination,
} from "./invoiceDetails.js";

type PostalAddress = NonNullable<Party["address"]>;
const addr = (part: Partial<PostalAddress>): PostalAddress => ({
  streetAddress: null,
  extendedAddress: null,
  city: null,
  postalCode: null,
  country: null,
  stateProvince: null,
  ...part,
});

type Bank = NonNullable<NonNullable<Party["paymentRouting"]>["bank"]>;
type Intermediary = NonNullable<Bank["intermediaryBank"]>;
const bankFields = {
  ABA: null,
  BIC: null,
  SWIFT: null,
  accountType: null,
  beneficiary: null,
  memo: null,
};
const bank = (part: Partial<Bank>): Bank => ({
  name: "",
  accountNum: "",
  address: addr({}),
  ...bankFields,
  intermediaryBank: null,
  ...part,
});
const intermediary = (part: Partial<Intermediary>): Intermediary => ({
  name: "",
  accountNum: "",
  address: addr({}),
  ...bankFields,
  ...part,
});

const bare: Party = {
  id: null,
  name: "Alice Consulting",
  address: null,
  contactInfo: null,
  paymentRouting: null,
  country: null,
};

describe("invoiceDetails", () => {
  it("formats a postal address on one line and skips empty parts", () => {
    expect(formatPostalAddress(null)).toBe("");
    expect(
      formatPostalAddress({
        streetAddress: " Main St 1 ",
        extendedAddress: "",
        city: "Zug",
        postalCode: "6300",
        stateProvince: "ZG",
        country: "CH",
      }),
    ).toBe("Main St 1, 6300 Zug, ZG, CH");
  });

  it("lists legal entity rows and falls back to the party country", () => {
    expect(partyRows(bare)).toEqual([]);
    expect(
      partyRows({
        ...bare,
        id: { taxId: "T-1", corpRegId: null },
        country: "NL",
        contactInfo: { email: "a@example.org", tel: null },
      }),
    ).toEqual([
      { label: "Tax ID", value: "T-1", mono: true },
      { label: "Country", value: "NL" },
      { label: "Email", value: "a@example.org" },
    ]);
  });

  it("returns no destination when the invoice has no bank account or wallet", () => {
    const dest = paymentDestination(bare);
    expect(dest).toEqual({
      beneficiary: "Alice Consulting",
      bank: null,
      intermediaryBank: null,
      wallet: null,
    });
    expect(hasPaymentDestination(dest)).toBe(false);
    // An empty bank and a wallet without an address count as none.
    expect(
      hasPaymentDestination(
        paymentDestination({
          ...bare,
          paymentRouting: {
            bank: bank({}),
            wallet: { chainName: "Base", chainId: null, address: "" },
          },
        }),
      ),
    ).toBe(false);
  });

  it("describes bank, intermediary bank and wallet, never the wallet rpc", () => {
    const dest = paymentDestination({
      ...bare,
      paymentRouting: {
        bank: bank({
          name: "ING Bank",
          accountNum: "NL91",
          accountType: "SAVINGS",
          beneficiary: "Alice BV",
          SWIFT: "INGBNL2A",
          ABA: "026009593",
          memo: "INV-1",
          address: addr({ city: "Amsterdam" }),
          intermediaryBank: intermediary({
            name: "Citi",
            accountNum: "36838271",
            address: addr({ country: "US" }),
          }),
        }),
        wallet: {
          chainName: "Base",
          chainId: "8453",
          address: "0xabc",
          rpc: "https://rpc.example/key",
        } as never,
      },
    });
    expect(dest.beneficiary).toBe("Alice BV");
    expect(dest.bank?.map((r) => r.label)).toEqual([
      "Beneficiary",
      "Bank",
      "Account number",
      "Account type",
      "SWIFT",
      "ABA routing",
      "Bank address",
      "Payment reference",
    ]);
    expect(dest.intermediaryBank?.map((r) => r.value)).toEqual([
      "Citi",
      "36838271",
      "US",
    ]);
    expect(dest.wallet).toEqual([
      { label: "Network", value: "Base" },
      { label: "Chain ID", value: "8453", mono: true },
      { label: "Wallet address", value: "0xabc", mono: true },
    ]);
    expect(JSON.stringify(dest)).not.toContain("rpc.example");
  });

  it("formats tags and tax percent", () => {
    expect(
      formatTag({ dimension: "project", value: "P-7", label: "Web" }),
    ).toBe("project: Web");
    expect(formatTag({ dimension: "", value: "Q4", label: null })).toBe("Q4");
    expect(formatTaxPercent(21)).toBe("21%");
    expect(formatTaxPercent(7.5)).toBe("7.5%");
    expect(formatTaxPercent(Number.NaN)).toBe("0%");
  });

  it.each([
    ["no pay-after date", null, false],
    ["an unparsable date", "not a date", false],
    ["a date earlier today", "2026-12-16T00:00:00.000Z", false],
    ["a date tomorrow", "2026-12-17T00:00:00.000Z", true],
  ])("isBeforePayAfter with %s is %s", (_name, payAfter, before) => {
    const now = new Date("2026-12-16T15:00:00.000Z");
    expect(isBeforePayAfter(payAfter, now)).toBe(before);
  });
});
