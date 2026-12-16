import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const script = readFileSync(new URL("./browser.mjs", import.meta.url), "utf8");
const schema = readFileSync(
  new URL("../../subgraphs/billing-api/schema.ts", import.meta.url),
  "utf8",
);

/** The required fields of the `lineItemScalars` block in the typed schema. */
function requiredLineItemFields(): string[] {
  const block = /const lineItemScalars = \{([\s\S]*?)\n\};/.exec(schema)![1];
  return [...block.matchAll(/^\s+(\w+): ph\.[\s\S]*?required: true/gm)].map(
    (m) => m[1],
  );
}

describe("scripts/e2e/browser.mjs", () => {
  it("seeds line items with every required field of BillingApiLineItemInput", () => {
    const required = [...requiredLineItemFields(), "lineItemTag"];
    expect(required).toContain("unitPriceTaxIncl");
    expect(required).toContain("receipts");
    const items = /lineItems: \[\s*\{([\s\S]*?)\n\s{8}\},?\s*\]/.exec(script);
    expect(items, "the script seeds a line item").not.toBeNull();
    for (const field of required) {
      expect(items![1], `line item field ${field}`).toMatch(
        new RegExp(`\\b${field}:`),
      );
    }
  });

  it("no longer clicks the obsolete Organization tab, and goes through Set up", () => {
    expect(script).not.toMatch(/name: "Organization"/);
    expect(script).not.toMatch(/getByText\("Organization"/);
    expect(script).toMatch(/name: \/\^Set up\//);
  });
});
