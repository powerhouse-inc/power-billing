import { describe, expect, it } from "vitest";
import {
  getCountryCodeFromName,
  isCountryCode,
  normalizeCountryValue,
} from "./profileCountry.js";

describe("profile country codes", () => {
  it.each([
    ["United States", "US"],
    ["UnitedStates", "US"],
    ["united states of america", "US"],
    ["USA", "US"],
    ["Deutschland", "DE"],
    ["UK", "GB"],
    ["NL", "NL"],
    ["us", "US"],
    ["", ""],
    // A value it cannot map is kept.
    ["Atlantis", "Atlantis"],
  ])("getCountryCodeFromName maps %j to %j", (name, code) => {
    expect(getCountryCodeFromName(name)).toBe(code);
  });

  it.each([
    ["Atlantis", "Atlantis"],
    ["  UnitedStates  ", "US"],
    ["United States", "US"],
    [null, ""],
  ])("normalizeCountryValue maps %j to %j", (value, normalized) => {
    expect(normalizeCountryValue(value)).toBe(normalized);
  });

  it.each([
    ["US", true],
    ["NL", true],
    ["PR", true],
    ["UnitedStates", false],
    ["AQ", false],
  ])(
    "isCountryCode(%j) is %s: it knows the codes offered by CountryCodeField",
    (value, known) => {
      expect(isCountryCode(value)).toBe(known);
    },
  );
});
