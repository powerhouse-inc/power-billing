import { describe, expect, it } from "vitest";
import {
  getCountryCodeFromName,
  isCountryCode,
  normalizeCountryValue,
} from "./profileCountry.js";

describe("profile country codes", () => {
  it("maps legacy country names and codes to ISO alpha-2 codes", () => {
    expect(getCountryCodeFromName("United States")).toBe("US");
    expect(getCountryCodeFromName("UnitedStates")).toBe("US");
    expect(getCountryCodeFromName("united states of america")).toBe("US");
    expect(getCountryCodeFromName("USA")).toBe("US");
    expect(getCountryCodeFromName("Deutschland")).toBe("DE");
    expect(getCountryCodeFromName("UK")).toBe("GB");
    expect(getCountryCodeFromName("NL")).toBe("NL");
    expect(getCountryCodeFromName("us")).toBe("US");
    expect(getCountryCodeFromName("")).toBe("");
  });

  it("keeps a value it cannot map", () => {
    expect(getCountryCodeFromName("Atlantis")).toBe("Atlantis");
    expect(normalizeCountryValue("Atlantis")).toBe("Atlantis");
    expect(normalizeCountryValue("  UnitedStates  ")).toBe("US");
    expect(normalizeCountryValue("United States")).toBe("US");
    expect(normalizeCountryValue(null)).toBe("");
  });

  it("recognises the country codes offered by CountryCodeField", () => {
    expect(isCountryCode("US")).toBe(true);
    expect(isCountryCode("NL")).toBe(true);
    expect(isCountryCode("PR")).toBe(true);
    expect(isCountryCode("UnitedStates")).toBe(false);
    expect(isCountryCode("AQ")).toBe(false);
  });
});
