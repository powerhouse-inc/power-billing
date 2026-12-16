/**
 * Option lists copied from the installed Invoice editor bundle so the
 * "My profile" form offers the same choices as the Invoice document editor.
 *
 * Source: @powerhousedao/invoice 2.0.1,
 * node_modules/@powerhousedao/invoice/dist/browser/editor-COYd7gGs.js:
 * - STATE_PROVINCE_OPTIONS: //#region editors/invoice-editor/legalEntity/legalEntity.tsx
 * - ACCOUNT_TYPES: //#region editors/invoice-editor/legalEntity/bankSection.tsx
 * - CHAIN_CONFIGS: //#region editors/invoice-editor/utils/utils.ts
 * - currencyList: //#region editors/invoice-editor/utils/utils.ts
 *
 * billing/invoiceEditorOptions.test.ts compares these lists with that bundle
 * at test time, so an invoice package upgrade that changes them fails there.
 */
export const STATE_PROVINCE_OPTIONS: { label: string; value: string }[] = [
  { label: "Alabama", value: "AL" },
  { label: "Alaska", value: "AK" },
  { label: "Arizona", value: "AZ" },
  { label: "Arkansas", value: "AR" },
  { label: "American Samoa", value: "AS" },
  { label: "California", value: "CA" },
  { label: "Colorado", value: "CO" },
  { label: "Connecticut", value: "CT" },
  { label: "Delaware", value: "DE" },
  { label: "District of Columbia", value: "DC" },
  { label: "Florida", value: "FL" },
  { label: "Georgia", value: "GA" },
  { label: "Guam", value: "GU" },
  { label: "Hawaii", value: "HI" },
  { label: "Idaho", value: "ID" },
  { label: "Illinois", value: "IL" },
  { label: "Indiana", value: "IN" },
  { label: "Iowa", value: "IA" },
  { label: "Kansas", value: "KS" },
  { label: "Kentucky", value: "KY" },
  { label: "Louisiana", value: "LA" },
  { label: "Maine", value: "ME" },
  { label: "Maryland", value: "MD" },
  { label: "Massachusetts", value: "MA" },
  { label: "Michigan", value: "MI" },
  { label: "Minnesota", value: "MN" },
  { label: "Mississippi", value: "MS" },
  { label: "Missouri", value: "MO" },
  { label: "Montana", value: "MT" },
  { label: "Nebraska", value: "NE" },
  { label: "Nevada", value: "NV" },
  { label: "New Hampshire", value: "NH" },
  { label: "New Jersey", value: "NJ" },
  { label: "New Mexico", value: "NM" },
  { label: "New York", value: "NY" },
  { label: "North Carolina", value: "NC" },
  { label: "North Dakota", value: "ND" },
  { label: "Northern Mariana Islands", value: "MP" },
  { label: "Ohio", value: "OH" },
  { label: "Oklahoma", value: "OK" },
  { label: "Oregon", value: "OR" },
  { label: "Pennsylvania", value: "PA" },
  { label: "Puerto Rico", value: "PR" },
  { label: "Rhode Island", value: "RI" },
  { label: "South Carolina", value: "SC" },
  { label: "South Dakota", value: "SD" },
  { label: "Tennessee", value: "TN" },
  { label: "Texas", value: "TX" },
  { label: "Trust Territories", value: "TT" },
  { label: "Utah", value: "UT" },
  { label: "Vermont", value: "VT" },
  { label: "Virgin Islands", value: "VI" },
  { label: "Virginia", value: "VA" },
  { label: "Washington", value: "WA" },
  { label: "West Virginia", value: "WV" },
  { label: "Wisconsin", value: "WI" },
  { label: "Wyoming", value: "WY" },
];

export const ACCOUNT_TYPES = ["CHECKING", "SAVINGS", "TRUST"] as const;

export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ACCOUNT_TYPE_OPTIONS: { label: string; value: string }[] =
  ACCOUNT_TYPES.map((type) => ({ label: type, value: type }));

export const CHAIN_CONFIGS = {
  base: {
    chainName: "Base",
    chainId: "8453",
    rpc: "https://base-mainnet.public.blastapi.io",
  },
  ethereum: {
    chainName: "Ethereum",
    chainId: "1",
    rpc: "https://ethereum-rpc.publicnode.com",
  },
  "arbitrum one": {
    chainName: "Arbitrum One",
    chainId: "42161",
    rpc: "https://arb1.arbitrum.io/rpc",
  },
} as const;

export interface ChainPreset {
  chainName: string;
  chainId: string;
  rpc: string;
}

export const CHAIN_PRESETS: ChainPreset[] = Object.values(CHAIN_CONFIGS).map(
  (config) => ({ ...config }),
);

export const CHAIN_OPTIONS: { label: string; value: string }[] =
  CHAIN_PRESETS.map((preset) => ({
    label: preset.chainName,
    value: preset.chainId,
  }));

const CHAIN_ALIASES: Record<string, string> = {
  eth: "ethereum",
  mainnet: "ethereum",
  arb: "arbitrum one",
  arbitrum: "arbitrum one",
  "arb one": "arbitrum one",
};

/** The preset for a stored chain id or name, including legacy aliases. */
export function chainPresetFor(
  chainId: string | null | undefined,
  chainName: string | null | undefined,
): ChainPreset | undefined {
  const id = chainId?.trim();
  if (id) {
    const byId = CHAIN_PRESETS.find((preset) => preset.chainId === id);
    if (byId) return byId;
  }
  const name = chainName?.trim().toLowerCase();
  if (!name) return undefined;
  const key = name in CHAIN_CONFIGS ? name : CHAIN_ALIASES[name];
  if (!key) return undefined;
  return CHAIN_PRESETS.find(
    (preset) =>
      preset.chainName ===
      CHAIN_CONFIGS[key as keyof typeof CHAIN_CONFIGS].chainName,
  );
}

export const CURRENCY_TICKERS = [
  "USDS",
  "USDC",
  "DAI",
  "EURC",
  "EURE",
  "USD",
  "EUR",
  "DKK",
  "GBP",
  "JPY",
  "CNY",
  "CHF",
] as const;

export type CurrencyTicker = (typeof CURRENCY_TICKERS)[number];

export const CURRENCY_OPTIONS: { label: string; value: string }[] =
  CURRENCY_TICKERS.map((ticker) => ({ label: ticker, value: ticker }));

/** A state value for the US Select: accepts a code or a legacy state name. */
export function normalizeUsStateProvince(
  value: string | null | undefined,
): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return "";
  const exact = STATE_PROVINCE_OPTIONS.find(
    (option) => option.value === trimmed,
  );
  if (exact) return exact.value;
  const lower = trimmed.toLowerCase();
  const collapsed = lower.replace(/[^a-z0-9]/g, "");
  const byName = STATE_PROVINCE_OPTIONS.find(
    (option) =>
      option.label.toLowerCase() === lower ||
      option.label.toLowerCase().replace(/[^a-z0-9]/g, "") === collapsed,
  );
  return byName ? byName.value : trimmed;
}
