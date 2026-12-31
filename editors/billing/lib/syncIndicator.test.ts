import { describe, expect, it } from "vitest";
import { deriveSyncIndicator } from "./syncIndicator.js";

const base = {
  sourceLabel: "This device",
  privateError: null,
  personalDriveId: null,
  personalConnection: undefined,
  billingError: null,
  billingCachedAt: null,
  usesOrganizationData: false,
};

describe("top-bar sync state", () => {
  it("says Device only for device drafts and Up to date for finance data", () => {
    expect(deriveSyncIndicator(base)).toMatchObject({
      label: "Device only",
      tone: "device",
    });
    expect(
      deriveSyncIndicator({ ...base, usesOrganizationData: true }),
    ).toMatchObject({ label: "Up to date", tone: "ok" });
  });

  it("shows a billing error before anything else", () => {
    expect(
      deriveSyncIndicator({
        ...base,
        usesOrganizationData: true,
        billingError: { code: "UNAUTHENTICATED" },
      }),
    ).toMatchObject({ label: "Signed out", tone: "warn" });
    const offline = deriveSyncIndicator({
      ...base,
      usesOrganizationData: true,
      privateError: "closed",
      billingError: { code: "UNAVAILABLE" },
      billingCachedAt: "2026-12-16T10:00:00.000Z",
    });
    expect(offline).toMatchObject({ label: "Not up to date", tone: "warn" });
    expect(offline.detail).toContain("Showing what was loaded at");
    expect(
      deriveSyncIndicator({ ...base, billingError: { code: "UNAVAILABLE" } })
        .detail,
    ).toBe("We couldn't load your invoices.");
  });

  it("shows a closed private workspace", () => {
    expect(
      deriveSyncIndicator({
        ...base,
        personalDriveId: "p",
        personalConnection: { state: "connected" },
        privateError: "This drive syncs with the organization.",
      }),
    ).toMatchObject({ label: "Drafts closed", tone: "error" });
  });

  it("follows the personal Switchboard connection", () => {
    const personal = (connection?: {
      state:
        | "connecting"
        | "connected"
        | "disconnected"
        | "reconnecting"
        | "error";
      requiresAuth?: boolean;
    }) =>
      deriveSyncIndicator({
        ...base,
        sourceLabel: "Personal drive · alice.example",
        personalDriveId: "p",
        personalConnection: connection,
      });
    expect(personal({ state: "connected" })).toEqual({
      label: "Up to date",
      detail: "Personal drive · alice.example",
      tone: "ok",
    });
    expect(personal({ state: "connecting" }).tone).toBe("busy");
    expect(personal({ state: "reconnecting" }).label).toBe("Connecting…");
    expect(personal({ state: "disconnected" })).toMatchObject({
      label: "Offline",
      tone: "warn",
    });
    expect(personal({ state: "error" })).toMatchObject({
      label: "Changes waiting",
      tone: "error",
    });
    expect(personal({ state: "error", requiresAuth: true })).toMatchObject({
      label: "Sign in again",
      tone: "warn",
    });
    expect(personal(undefined)).toMatchObject({
      label: "Not connected",
      tone: "warn",
    });
  });
});
