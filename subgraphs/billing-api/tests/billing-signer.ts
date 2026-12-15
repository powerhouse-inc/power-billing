/**
 * The billing signing key K for resolver tests: a real Renown signer over an
 * in-memory key, created once per test file.
 */
import type { BillingSigner } from "../../../processors/billing-index/signer.js";
import { makeSigner } from "../../../processors/billing-index/test-signers.js";

let signer: Promise<BillingSigner> | undefined;

export function testBillingSigner(): Promise<BillingSigner> {
  signer ??= makeSigner("billing-api").then((s) => ({
    signer: s,
    did: s.app.key,
  }));
  return signer;
}
