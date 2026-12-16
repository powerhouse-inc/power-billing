import { describe, expect, it } from "vitest";
import {
  countryName,
  currencyDecimals,
  formatPdfCurrency,
  formatPdfDate,
  formatPdfDecimal,
  formatPdfMoney,
  formatPdfQuantity,
  formatPdfUnitPrice,
  invoicePdfFileName,
  invoicePdfTotals,
  isFiatCurrency,
  joinParts,
  roundTo,
} from "./invoicePdf.js";

describe("invoice PDF helpers (ticket 40, copied from the invoice package)", () => {
  it("names the file like the draft export", () => {
    expect(invoicePdfFileName("INV-099")).toBe("invoice-INV-099.pdf");
    expect(invoicePdfFileName("")).toBe("invoice-export.pdf");
    expect(invoicePdfFileName(null)).toBe("invoice-export.pdf");
  });

  it("treats the package's fiat tickers as fiat and tokens as not", () => {
    expect(isFiatCurrency("USD")).toBe(true);
    expect(isFiatCurrency("CHF")).toBe(true);
    expect(isFiatCurrency("USDS")).toBe(false);
    expect(isFiatCurrency("DAI")).toBe(false);
  });

  it("rounds and formats money at the currency's precision", () => {
    expect(roundTo(1.005, 2)).toBe(1.01);
    expect(roundTo(-0.001, 2)).toBe(0);
    expect(roundTo(Number.NaN, 2)).toBe(0);
    expect(currencyDecimals("JPY")).toBe(0);
    expect(currencyDecimals("USDS")).toBe(6);
    expect(currencyDecimals("XYZT")).toBe(2);
    expect(formatPdfMoney(1234.5, "USD")).toBe("1,234.50");
    expect(formatPdfCurrency(118.9881, "DAI")).toBe("118.9881 DAI");
    expect(formatPdfUnitPrice(39.6627, "USD")).toBe("39.6627 USD");
    expect(formatPdfQuantity(1.23456)).toBe("1.2346");
    expect(formatPdfDecimal(21, 2)).toBe("21");
    expect(formatPdfDecimal(7.5, 2)).toBe("7.5");
  });

  it("formats invoice dates without shifting time zones", () => {
    expect(formatPdfDate("2025-03-01")).toBe("01/MAR/2025");
    expect(formatPdfDate("2025-03-01T00:00:00.000Z")).toBe("01/MAR/2025");
    expect(formatPdfDate("not a date")).toBe("");
    expect(formatPdfDate(null)).toBe("");
  });

  it("names countries and joins address parts", () => {
    expect(countryName("pl")).toBe("Poland");
    expect(countryName("Atlantis")).toBe("Atlantis");
    expect(countryName(null)).toBe("");
    expect(joinParts(["Łódź", " ", null, "Poland"])).toBe("Łódź, Poland");
  });

  it("totals so that subtotal plus tax is the total", () => {
    expect(
      invoicePdfTotals({
        currency: "USD",
        lineItems: [
          { quantity: 3, unitPriceTaxExcl: 10, unitPriceTaxIncl: 12.1 },
        ],
      }),
    ).toEqual({ subtotal: 30, tax: 6.3, total: 36.3 });
  });
});
