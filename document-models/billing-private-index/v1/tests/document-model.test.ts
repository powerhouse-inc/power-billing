import { describe, expect, it } from "vitest";
import {
  ACCOUNT,
  AT,
  LATER,
  actions,
  apply,
  lastOperation,
  utils,
} from "./fixtures.js";

describe("Billing Private Index v1 setup", () => {
  it("creates a document with the declared type and initial state", () => {
    const document = utils.createDocument();
    expect(document.header.documentType).toBe("billing/private-index");
    expect(document.state.global).toStrictEqual({
      account: null,
      initializedAt: null,
      destination: "DEVICE",
      personalDrive: null,
      settingsUpdatedAt: null,
      links: [],
      draftIds: [],
      profileIds: [],
    });
  });

  it("binds a new index to one account", () => {
    const document = apply(
      utils.createDocument(),
      actions.initializeIndex({ account: ACCOUNT, at: AT }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global).toMatchObject({
      account: ACCOUNT,
      initializedAt: AT,
    });
  });

  it("refuses a second initialization, keeping the first account", () => {
    const document = apply(
      utils.createDocument(),
      actions.initializeIndex({ account: ACCOUNT, at: AT }),
      actions.initializeIndex({
        account: "eip155:1:0x2222222222222222222222222222222222222222",
        at: LATER,
      }),
    );
    expect(lastOperation(document)?.errorCode).toBe("ALREADY_INITIALIZED");
    expect(lastOperation(document)?.error).toMatch(/^ALREADY_INITIALIZED: /);
    expect(document.state.global.account).toBe(ACCOUNT);
    expect(document.state.global.initializedAt).toBe(AT);
  });

  it.each([
    "0x1111111111111111111111111111111111111111",
    "eip155:0:0x1111111111111111111111111111111111111111",
    "eip155:1:0xABCDEF1111111111111111111111111111111111",
  ])("refuses the account %s", (account) => {
    const document = apply(
      utils.createDocument(),
      actions.initializeIndex({ account, at: AT }),
    );
    expect(lastOperation(document)?.errorCode).toBe("INVALID_INPUT");
    expect(lastOperation(document)?.error).toMatch(
      /^INVALID_INPUT \[account\]: /,
    );
    expect(document.state.global.account).toBeNull();
  });
});
