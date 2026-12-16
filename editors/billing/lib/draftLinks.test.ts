/**
 * Final review 14, M3: submit sends the organization host only what it
 * publishes. The wallet's `rpc` URL often carries the contributor's API key,
 * so it never leaves the device, whatever the draft holds.
 */
import { Invoice } from "@powerhousedao/invoice/document-models/invoice";
import { describe, expect, it } from "vitest";
import { billingCommandRequest } from "../../../billing/protocol.js";
import { buildSubmissionPayload } from "./draftLinks.js";

const RPC = "https://rpc.example/v2/SECRET-KEY";

function draftWithWallets() {
  const state = structuredClone(Invoice.utils.createDocument().state.global);
  state.invoiceNo = "INV-1";
  for (const party of [state.issuer, state.payer]) {
    party.name = "Party";
    party.paymentRouting = {
      bank: null,
      wallet: {
        rpc: RPC,
        chainName: "Base",
        chainId: "8453",
        address: "0x1111111111111111111111111111111111111111",
      },
    };
  }
  return state;
}

describe("buildSubmissionPayload (14 M3)", () => {
  it("drops the wallet rpc URL of both parties and keeps chain and address", () => {
    const state = draftWithWallets();
    const { invoice } = buildSubmissionPayload(state, []);
    for (const party of [invoice.issuer, invoice.payer]) {
      expect(party.paymentRouting?.wallet).toEqual({
        chainName: "Base",
        chainId: "8453",
        address: "0x1111111111111111111111111111111111111111",
      });
    }
    expect(JSON.stringify(invoice)).not.toContain("SECRET");
    // The private draft itself is left as it was.
    expect(state.issuer.paymentRouting?.wallet?.rpc).toBe(RPC);
  });

  it("keeps a party without payment routing as it is", () => {
    const state = draftWithWallets();
    state.payer.paymentRouting = null;
    const { invoice } = buildSubmissionPayload(state, []);
    expect(invoice.payer.paymentRouting).toBeNull();
  });

  it("the submit request carries no rpc even when a caller passes one", () => {
    const { invoice } = buildSubmissionPayload(draftWithWallets(), []);
    const withRpc = structuredClone(invoice);
    // A caller that ignores the type and passes the draft's wallet as is.
    (withRpc.issuer as { paymentRouting: unknown }).paymentRouting = {
      bank: null,
      wallet: { rpc: RPC, chainName: "Base", chainId: "8453", address: null },
    };
    const body = billingCommandRequest("drive-1", {
      type: "submit",
      submissionKey: "sub-1",
      invoice: withRpc,
      evidence: [],
    });
    expect(JSON.stringify(body.variables)).not.toContain("rpc");
    expect(JSON.stringify(body.variables)).not.toContain("SECRET");
    expect(body.query).not.toMatch(/\brpc\b/);
  });
});
