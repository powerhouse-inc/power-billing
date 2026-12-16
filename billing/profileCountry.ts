/**
 * Country-code mapping and checks for the profile form. The mapping follows
 * the Invoice editor's `getCountryCodeFromName` (from @powerhousedao/invoice
 * 2.0.1, editor-COYd7gGs.js //#region editors/invoice-editor/utils/utils.ts),
 * using `countries-list`, the data behind document-engineering's country list
 * and CountryCodePicker. Imported directly: Connect shares only
 * document-engineering's top-level entries, so its deep
 * `scalars/lib/countries.js` path does not resolve in an installed package.
 */
import { countries as countryData } from "countries-list";

const countries = Object.entries(countryData).map(([cca2, country]) => ({
  cca2,
  name: country.name,
}));

/** ISO 3166-1 alpha-2 codes offered by CountryCodeField (excluding AQ). */
const COUNTRY_CODES = new Set(
  countries.filter((country) => country.cca2 !== "AQ").map((c) => c.cca2),
);

const COUNTRY_NAMES = new Map(
  countries
    .filter((country) => country.cca2 !== "AQ")
    .map((c) => [c.cca2, c.name]),
);

/** Human-readable country name for an ISO 3166-1 alpha-2 code, or null. */
export function countryNameFromCode(code: string): string | null {
  return COUNTRY_NAMES.get(code) ?? null;
}

const SPECIAL_CASES: Record<string, string> = {
  uk: "GB",
  "united kingdom": "GB",
  england: "GB",
  britain: "GB",
  deutschland: "DE",
  germany: "DE",
  usa: "US",
  "united states of america": "US",
  america: "US",
};

function collapse(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isCountryCode(value: string): boolean {
  return COUNTRY_CODES.has(value);
}

/**
 * The ISO code for a country name or code. Returns the trimmed input when it
 * cannot be mapped, so the profile form can show the saved value.
 */
export function getCountryCodeFromName(countryName: string): string {
  const trimmed = countryName.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  const special = SPECIAL_CASES[lower];
  if (special) return special;
  const code = trimmed.toUpperCase();
  if (/^[A-Z]{2}$/.test(code) && isCountryCode(code)) return code;
  const exact = countries.find(
    (country) => country.name.toLowerCase() === lower,
  );
  if (exact) return exact.cca2;
  const collapsed = collapse(trimmed);
  if (collapsed) {
    const collapsedExact = countries.find(
      (country) => collapse(country.name) === collapsed,
    );
    if (collapsedExact) return collapsedExact.cca2;
  }
  const partial = countries.find((country) => {
    const common = country.name.toLowerCase();
    return common.includes(lower) || lower.includes(common);
  });
  if (partial) return partial.cca2;
  if (collapsed) {
    const collapsedPartial = countries.find((country) => {
      const common = collapse(country.name);
      return common.includes(collapsed) || collapsed.includes(common);
    });
    if (collapsedPartial) return collapsedPartial.cca2;
  }
  return trimmed;
}

/**
 * A stored country value for the form: a legacy name becomes its ISO code;
 * a value that cannot be mapped is kept so the user can replace it.
 */
export function normalizeCountryValue(
  value: string | null | undefined,
): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  const mapped = getCountryCodeFromName(trimmed);
  return isCountryCode(mapped) ? mapped : trimmed;
}
