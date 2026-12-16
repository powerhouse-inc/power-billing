import { describe, expect, it, vi } from "vitest";
import type { PHDocument } from "document-model";
import { BILLING_DRIVE_ICON } from "../lib/billing-icon.js";

vi.mock("@powerhousedao/reactor-browser", () => ({
  useDispatch: vi.fn(),
  useUserPermissions: vi.fn(),
}));

import { ensureBillingDriveIcon } from "./useBillingDriveIcon.js";

function drive(id: string, preferredEditor: string | undefined, icon?: string) {
  return {
    header: { id, meta: preferredEditor ? { preferredEditor } : {} },
    state: { global: { name: "d", icon: icon ?? null } },
  } as unknown as PHDocument;
}

describe("ensureBillingDriveIcon", () => {
  it("dispatches setDriveIcon for a billing drive without an icon, once", () => {
    const dispatch = vi.fn();
    const seen = new Set<string>();
    const doc = drive("a", "billing");
    ensureBillingDriveIcon(doc, dispatch, true, false, seen);
    ensureBillingDriveIcon(doc, dispatch, true, false, seen);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0]).toMatchObject({
      type: "SET_DRIVE_ICON",
      input: { icon: BILLING_DRIVE_ICON },
    });
  });

  it("does nothing when an icon exists, another editor is preferred, editing is not allowed, or the drive is synced", () => {
    const dispatch = vi.fn();
    const seen = new Set<string>();
    ensureBillingDriveIcon(
      drive("b", "billing", "x"),
      dispatch,
      true,
      false,
      seen,
    );
    ensureBillingDriveIcon(
      drive("c", "drive-explorer"),
      dispatch,
      true,
      false,
      seen,
    );
    ensureBillingDriveIcon(drive("d", undefined), dispatch, true, false, seen);
    ensureBillingDriveIcon(drive("e", "billing"), dispatch, false, false, seen);
    ensureBillingDriveIcon(drive("f", "billing"), dispatch, true, true, seen);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("swallows a refusal and does not retry", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const dispatch = vi.fn((_a: unknown, onErrors?: (e: Error[]) => void) => {
      onErrors?.([new Error("no")]);
    });
    const seen = new Set<string>();
    const doc = drive("f", "billing");
    expect(() =>
      ensureBillingDriveIcon(doc, dispatch, true, false, seen),
    ).not.toThrow();
    ensureBillingDriveIcon(doc, dispatch, true, false, seen);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const throwing = vi.fn(() => {
      throw new Error("refused");
    });
    const doc2 = drive("g", "billing");
    expect(() =>
      ensureBillingDriveIcon(doc2, throwing, true, false, seen),
    ).not.toThrow();
    ensureBillingDriveIcon(doc2, throwing, true, false, seen);
    expect(throwing).toHaveBeenCalledTimes(1);
    debug.mockRestore();
  });
});
