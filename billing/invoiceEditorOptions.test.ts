import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_TYPES,
  CHAIN_CONFIGS,
  CHAIN_OPTIONS,
  CHAIN_PRESETS,
  CURRENCY_OPTIONS,
  CURRENCY_TICKERS,
  STATE_PROVINCE_OPTIONS,
  chainPresetFor,
  normalizeUsStateProvince,
} from "./invoiceEditorOptions.js";

function editorBundle(): string {
  const dir = resolve(
    import.meta.dirname,
    "../node_modules/@powerhousedao/invoice/dist/browser",
  );
  const file = readdirSync(dir).find((name) => /^editor-.*\.js$/.test(name));
  if (!file) throw new Error("Invoice editor bundle not found");
  return readFileSync(resolve(dir, file), "utf8");
}

function block(text: string, pattern: RegExp, name: string): string {
  const match = text.match(pattern);
  if (!match) throw new Error(`Bundle has no ${name} block`);
  return match[1];
}

describe("profile options copied from the Invoice editor bundle (2.0.1)", () => {
  const bundle = editorBundle();

  it("matches STATE_PROVINCE_OPTIONS", () => {
    const region = block(
      bundle,
      /const STATE_PROVINCE_OPTIONS = \[(.*?)\n\];/s,
      "STATE_PROVINCE_OPTIONS",
    );
    const pairs = [
      ...region.matchAll(/label: "([^"]+)",\s+value: "([^"]+)"/g),
    ].map((match) => ({ label: match[1], value: match[2] }));
    expect(STATE_PROVINCE_OPTIONS).toEqual(pairs);
  });

  it("matches ACCOUNT_TYPES and its options", () => {
    const region = block(
      bundle,
      /const ACCOUNT_TYPES = \[(.*?)\];/s,
      "ACCOUNT_TYPES",
    );
    const values = [...region.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    expect([...ACCOUNT_TYPES]).toEqual(values);
    for (const type of ACCOUNT_TYPES) {
      expect(bundle).toContain(`"${type}"`);
    }
  });

  it("matches CHAIN_CONFIGS, CHAIN_PRESETS and CHAIN_OPTIONS", () => {
    const region = block(
      bundle,
      /const CHAIN_CONFIGS = \{(.*?)\n\};/s,
      "CHAIN_CONFIGS",
    );
    const configs = [
      ...region.matchAll(
        /(?:"([^"]+)"|(\w+)): \{\s+chainName: "([^"]+)",\s+chainId: "([^"]+)",\s+rpc: "([^"]+)"\s+\}/g,
      ),
    ].map((match) => ({
      key: match[0].split(":")[0].replace(/"/g, ""),
      chainName: match[3],
      chainId: match[4],
      rpc: match[5],
    }));
    expect(configs).toHaveLength(Object.keys(CHAIN_CONFIGS).length);
    for (const config of configs) {
      expect(CHAIN_CONFIGS[config.key as keyof typeof CHAIN_CONFIGS]).toEqual({
        chainName: config.chainName,
        chainId: config.chainId,
        rpc: config.rpc,
      });
      expect(CHAIN_PRESETS).toContainEqual({
        chainName: config.chainName,
        chainId: config.chainId,
        rpc: config.rpc,
      });
      expect(CHAIN_OPTIONS).toContainEqual({
        label: config.chainName,
        value: config.chainId,
      });
      expect(bundle).toContain(`chainName: "${config.chainName}"`);
      expect(bundle).toContain(`chainId: "${config.chainId}"`);
      expect(bundle).toContain(`rpc: "${config.rpc}"`);
    }
    expect(CHAIN_PRESETS).toHaveLength(3);
  });

  it("matches the currencyList tickers", () => {
    const region = block(
      bundle,
      /const currencyList = \[(.*?)\n\];/s,
      "currencyList",
    );
    const tickers = [...region.matchAll(/ticker: "([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect([...CURRENCY_TICKERS]).toEqual(tickers);
    expect(CURRENCY_OPTIONS).toEqual(
      tickers.map((ticker) => ({ label: ticker, value: ticker })),
    );
    for (const ticker of tickers) {
      expect(bundle).toContain(`ticker: "${ticker}"`);
    }
  });

  it.each([
    ["8453", null, "Base"],
    [null, "Arbitrum", "Arbitrum One"],
    ["999", "Unknown", undefined],
  ] as const)(
    "chainPresetFor(%j, %j) finds %j by id or legacy name",
    (id, name, chainName) => {
      expect(chainPresetFor(id, name)?.chainName).toBe(chainName);
    },
  );
  it("finds the Ethereum preset by the legacy name eth", () => {
    expect(chainPresetFor(null, "eth")?.chainId).toBe("1");
  });

  it.each([
    ["CA", "CA"],
    ["California", "CA"],
    ["new york", "NY"],
    ["Ontario", "Ontario"],
  ])("normalizeUsStateProvince maps %j to %j", (input, state) => {
    expect(normalizeUsStateProvince(input)).toBe(state);
  });
});
