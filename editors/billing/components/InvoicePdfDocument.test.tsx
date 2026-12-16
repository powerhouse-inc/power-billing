import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { submissionDetailToInvoiceState } from "../types.js";
import { invoicePdfDocument } from "./InvoicePdfDocument.js";
import { CLAIRE, makeDetail } from "./test-fixtures.js";

const BANK_ROUTING = {
  bank: {
    name: "ING Bank",
    accountNum: "NL91INGB0417164300",
    accountType: null,
    beneficiary: "Alice Consulting BV",
    BIC: "INGBNL2A",
    SWIFT: null,
    ABA: null,
    memo: null,
    intermediaryBank: {
      name: "Citi",
      accountNum: "123",
      accountType: null,
      beneficiary: null,
      BIC: null,
      SWIFT: "CITIUS33",
      ABA: null,
      memo: null,
      address: {
        streetAddress: "1 Main St",
        extendedAddress: null,
        city: "New York",
        postalCode: "10001",
        country: "US",
        stateProvince: "NY",
      },
    },
    address: {
      streetAddress: "Bijlmerdreef 106",
      extendedAddress: null,
      city: "Amsterdam",
      postalCode: "1102 CT",
      country: "NL",
      stateProvince: null,
    },
  },
  wallet: { chainName: "Base", chainId: "8453", address: CLAIRE },
};

/** The submitted invoice the detail view holds, with a bank account and a wallet. */
function state() {
  const detail = makeDetail({ status: "ACCEPTED" });
  return submissionDetailToInvoiceState({
    ...detail,
    invoice: {
      ...detail.invoice,
      dateDue: "2027-01-15",
      dateDelivered: "2026-12-10",
      issuer: {
        ...detail.invoice.issuer,
        country: "NL",
        paymentRouting: BANK_ROUTING,
      },
    },
  });
}

describe("invoicePdfDocument (ticket 40)", () => {
  it.each([true, false])(
    "renders a real PDF from the published invoice (fiat %s)",
    async (fiatMode) => {
      const buffer = await renderToBuffer(
        invoicePdfDocument(state(), fiatMode),
      );
      expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(buffer.length).toBeGreaterThan(1000);
    },
    20000,
  );
});
