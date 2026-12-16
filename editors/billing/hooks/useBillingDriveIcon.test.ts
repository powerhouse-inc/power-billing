import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { PHDocument } from "document-model";
import { BILLING_DRIVE_ICON } from "../lib/billing-icon.js";

const mockSetDriveMetadata = vi.fn<
  (driveId: string, metadata: { icon?: string | null }) => Promise<unknown>
>(() => Promise.resolve(undefined));

vi.mock("@powerhousedao/reactor-browser", () => ({
  setDriveMetadata: (driveId: string, metadata: { icon?: string | null }) =>
    mockSetDriveMetadata(driveId, metadata),
  useUserPermissions: vi.fn(),
  useSyncList: vi.fn(),
  DriveCollectionId: { forDrive: (id: string) => id },
}));

import { ensureBillingDriveIcon } from "./useBillingDriveIcon.js";

function drive(id: string, preferredEditor: string | undefined, icon?: string) {
  return {
    header: { id, meta: preferredEditor ? { preferredEditor } : {} },
    state: { global: { name: "d", icon: icon ?? null } },
  } as unknown as PHDocument;
}

describe("ensureBillingDriveIcon", () => {
  it("sets the icon of a billing drive without one through reactor-browser's setDriveMetadata, once", () => {
    mockSetDriveMetadata.mockClear();
    const seen = new Set<string>();
    const doc = drive("a", "billing");
    ensureBillingDriveIcon(doc, true, false, undefined, seen);
    ensureBillingDriveIcon(doc, true, false, undefined, seen);
    expect(mockSetDriveMetadata).toHaveBeenCalledTimes(1);
    expect(mockSetDriveMetadata).toHaveBeenCalledWith("a", {
      icon: BILLING_DRIVE_ICON,
    });
  });

  it("does nothing when an icon exists, another editor is preferred, editing is not allowed, or the drive is synced", () => {
    const setIcon = vi.fn(() => Promise.resolve());
    const seen = new Set<string>();
    ensureBillingDriveIcon(
      drive("b", "billing", "x"),
      true,
      false,
      setIcon,
      seen,
    );
    ensureBillingDriveIcon(
      drive("c", "drive-explorer"),
      true,
      false,
      setIcon,
      seen,
    );
    ensureBillingDriveIcon(drive("d", undefined), true, false, setIcon, seen);
    ensureBillingDriveIcon(drive("e", "billing"), false, false, setIcon, seen);
    ensureBillingDriveIcon(drive("f", "billing"), true, true, setIcon, seen);
    expect(setIcon).not.toHaveBeenCalled();
  });

  it("swallows a refusal and does not retry", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const rejecting = vi.fn(() => Promise.reject(new Error("no")));
    const seen = new Set<string>();
    const doc = drive("f", "billing");
    expect(() =>
      ensureBillingDriveIcon(doc, true, false, rejecting, seen),
    ).not.toThrow();
    ensureBillingDriveIcon(doc, true, false, rejecting, seen);
    expect(rejecting).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    const throwing = vi.fn((): Promise<unknown> => {
      throw new Error("refused");
    });
    const doc2 = drive("g", "billing");
    expect(() =>
      ensureBillingDriveIcon(doc2, true, false, throwing, seen),
    ).not.toThrow();
    ensureBillingDriveIcon(doc2, true, false, throwing, seen);
    expect(throwing).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalled();
    debug.mockRestore();
  });
});

describe("Billing editor runtime imports (C9)", () => {
  it("never imports @powerhousedao/shared at runtime: it is a dev dependency only", () => {
    const root = resolve(import.meta.dirname, "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          walk(path);
        } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const source = readFileSync(path, "utf8");
          if (
            /^import (?!type )[^;]*from "@powerhousedao\/shared/m.test(source)
          ) {
            offenders.push(path);
          }
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
