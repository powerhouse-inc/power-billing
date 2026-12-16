import { describe, expect, it } from "vitest";
import { validateOrganizationBillingDetails } from "./organizationBillingDetails.js";

const VALID_DETAILS = {
  legalName: "Acme Foundation AG",
  taxId: "CHE-123.456.789",
  corpRegId: "CH-020.3.123.456-7",
  address: {
    streetAddress: "Bahnhofstrasse 10",
    extendedAddress: "Floor 3",
    city: "Zurich",
    stateProvince: "ZH",
    postalCode: "8001",
    country: "CH",
  },
  email: "billing@acme.example",
  tel: "+41 44 555 0100",
};

describe("validateOrganizationBillingDetails", () => {
  it("normalizes and trims complete organization billing details", () => {
    const result = validateOrganizationBillingDetails({
      legalName: "  Acme Foundation AG  ",
      taxId: "  CHE-123.456.789 ",
      corpRegId: " CH-020.3.123.456-7 ",
      address: {
        streetAddress: " Bahnhofstrasse 10 ",
        extendedAddress: " Floor 3 ",
        city: " Zurich ",
        stateProvince: " ZH ",
        postalCode: " 8001 ",
        country: " CH ",
      },
      email: " billing@acme.example ",
      tel: " +41 44 555 0100 ",
    });
    expect(result).toEqual({
      ok: true,
      value: VALID_DETAILS,
    });
  });

  it("drops empty address and treats blank optional fields as null", () => {
    const result = validateOrganizationBillingDetails({
      legalName: "  Acme Foundation  ",
      taxId: " ",
      corpRegId: "",
      address: {
        streetAddress: "",
        extendedAddress: " ",
        city: "\u200b",
        stateProvince: null,
        postalCode: undefined,
        country: " ",
      },
      email: "",
      tel: null,
    });
    expect(result).toEqual({
      ok: true,
      value: {
        legalName: "Acme Foundation",
        taxId: null,
        corpRegId: null,
        address: null,
        email: null,
        tel: null,
      },
    });
  });

  it.each([
    ["legalName", { legalName: "" }, "Enter the organization's legal name."],
    ["legalName", { legalName: "   " }, "Enter the organization's legal name."],
    [
      "legalName",
      { legalName: "a".repeat(201) },
      "Must be 200 characters or fewer.",
    ],
    ["taxId", { taxId: "a".repeat(81) }, "Must be 80 characters or fewer."],
    [
      "corpRegId",
      { corpRegId: "a".repeat(81) },
      "Must be 80 characters or fewer.",
    ],
    [
      "address.streetAddress",
      { address: { ...VALID_DETAILS.address, streetAddress: "a".repeat(201) } },
      "Must be 200 characters or fewer.",
    ],
    [
      "address.extendedAddress",
      {
        address: { ...VALID_DETAILS.address, extendedAddress: "a".repeat(201) },
      },
      "Must be 200 characters or fewer.",
    ],
    [
      "address.city",
      { address: { ...VALID_DETAILS.address, city: "a".repeat(201) } },
      "Must be 200 characters or fewer.",
    ],
    [
      "address.stateProvince",
      { address: { ...VALID_DETAILS.address, stateProvince: "a".repeat(201) } },
      "Must be 200 characters or fewer.",
    ],
    [
      "address.postalCode",
      { address: { ...VALID_DETAILS.address, postalCode: "a".repeat(41) } },
      "Must be 40 characters or fewer.",
    ],
    [
      "address.country",
      { address: { ...VALID_DETAILS.address, country: "ZZ" } },
      "Choose a country.",
    ],
    [
      "address.country",
      { address: { ...VALID_DETAILS.address, country: "ch" } },
      "Choose a country.",
    ],
    [
      "address.country",
      { address: { ...VALID_DETAILS.address, country: "Switzerland" } },
      "Choose a country.",
    ],
    [
      "address.country",
      { address: { ...VALID_DETAILS.address, country: "AQ" } },
      "Choose a country.",
    ],
    [
      "address.country",
      { address: { ...VALID_DETAILS.address, country: "a".repeat(81) } },
      "Must be 80 characters or fewer.",
    ],
    ["email", { email: "a".repeat(255) }, "Must be 254 characters or fewer."],
    ["email", { email: "billing" }, "Enter an email address."],
    ["email", { email: "billing@acme" }, "Enter an email address."],
    ["email", { email: "bill ing@acme.example" }, "Enter an email address."],
    ["email", { email: "a@b@acme.example" }, "Enter an email address."],
    ["tel", { tel: "a".repeat(41) }, "Must be 40 characters or fewer."],
  ] as const)("refuses invalid %s", (field, overrides, message) => {
    const result = validateOrganizationBillingDetails({
      ...VALID_DETAILS,
      ...overrides,
    });
    expect(result).toEqual({
      ok: false,
      issue: { field, message },
    });
  });
});
