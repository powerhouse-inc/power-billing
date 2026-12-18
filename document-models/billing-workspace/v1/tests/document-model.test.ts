import { describe, expect, expectTypeOf, it } from "vitest";
import type { BillingErrorCode } from "../../../../billing/protocol.js";
import { BillingWorkspaceV1 } from "../../index.js";
import {
  formatWorkspaceError,
  parseWorkspaceError,
  WORKSPACE_ERROR_CODES,
  WORKSPACE_ERRORS,
  type WorkspaceErrorCode,
} from "../errors.js";
import {
  TEAM,
  apply,
  baseReducer3Document,
  bootstrap,
  expectApplied,
  lastOperation,
  saveDirectory,
} from "./fixtures.js";

describe("Billing Workspace v1", () => {
  it("creates a document with the declared initial state", () => {
    const document = BillingWorkspaceV1.utils.createDocument();
    expect(document.header.documentType).toBe("billing/workspace");
    expect(document.state.global).toStrictEqual({
      organization: null,
      revision: 0,
      members: [],
      policies: {
        separateApproverAndPayer: false,
        adminRoleChangesNeedAnotherAdmin: false,
        ownInvoiceNeedsAnotherReviewer: true,
        ownInvoiceNeedsAnotherPayer: true,
        updatedAt: null,
        updatedBy: null,
      },
      policyRequest: null,
      billingDetails: null,
      submissions: [],
    });
  });

  it("applies nothing from a refused operation on a base-reducer 3 document", () => {
    const base = baseReducer3Document();
    let document = apply(base, bootstrap());
    document = apply(
      document,
      saveDirectory(document, { members: TEAM, active: true }),
    );
    expectApplied(document);
    const before = structuredClone(document.state.global);
    const next = apply(
      document,
      saveDirectory(document, { members: TEAM, active: false }),
    );
    const operation = lastOperation(next);
    expect(parseWorkspaceError(operation?.error ?? "")).toMatchObject({
      code: "INVALID_INPUT",
      field: "directory.active",
    });
    expect(operation?.errorCode).toBeUndefined();
    expect(next.state.global).toStrictEqual(before);
  });
});

describe("Billing Workspace errors", () => {
  it("declares only protocol error codes, each once, keyed by its PascalCase name", () => {
    expectTypeOf<WorkspaceErrorCode>().toExtend<BillingErrorCode>();
    expect(new Set(WORKSPACE_ERROR_CODES).size).toBe(
      WORKSPACE_ERROR_CODES.length,
    );
    for (const [key, { errorCode: code }] of Object.entries(WORKSPACE_ERRORS)) {
      const pascal = code
        .toLowerCase()
        .split("_")
        .map((part) => part[0].toUpperCase() + part.slice(1))
        .join("");
      expect(key).toBe(pascal);
    }
  });

  it("round-trips a stored message to a protocol error", () => {
    expect(
      parseWorkspaceError(formatWorkspaceError("FORBIDDEN", "No.")),
    ).toStrictEqual({ code: "FORBIDDEN", message: "No." });
    expect(
      parseWorkspaceError(
        formatWorkspaceError("INVALID_INPUT", "In use.", "evidence.0.ref"),
      ),
    ).toStrictEqual({
      code: "INVALID_INPUT",
      message: "In use.",
      field: "evidence.0.ref",
    });
  });

  it("does not parse messages that are not this model's errors", () => {
    expect(parseWorkspaceError("Invalid input: expected string")).toBeNull();
    expect(parseWorkspaceError("UNKNOWN_CODE: text")).toBeNull();
  });
});
