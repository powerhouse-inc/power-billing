import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mockRemotes = vi.fn<() => unknown[]>(() => []);
const mockStates = vi.fn<() => Map<string, unknown>>(() => new Map());

vi.mock("@powerhousedao/reactor-browser", () => ({
  DriveCollectionId: {
    forDrive: (id: string) => ({ id }),
  },
  useSyncList: () => mockRemotes(),
  useConnectionStates: () => mockStates(),
}));

import { useSyncIndicator } from "./useSyncIndicator.js";

function Probe({ personalDriveId }: { personalDriveId: string | null }) {
  const sync = useSyncIndicator({
    sourceLabel: "Personal Switchboard · alice.example",
    privateError: null,
    personalDriveId,
    billingError: null,
    billingCachedAt: null,
    usesOrganizationData: false,
  });
  return <span>{`${sync.label}|${sync.tone}`}</span>;
}

function remote(name: string, driveId: string) {
  return {
    meta: {
      name,
      collectionId: { equals: (other: { id: string }) => other.id === driveId },
    },
  };
}

describe("useSyncIndicator (D7)", () => {
  it("reads the personal drive's remote connection state", () => {
    mockRemotes.mockReturnValue([remote("other", "x"), remote("mine", "p1")]);
    mockStates.mockReturnValue(
      new Map([["mine", { state: "disconnected", requiresAuth: false }]]),
    );
    expect(renderToStaticMarkup(<Probe personalDriveId="p1" />)).toContain(
      "Offline|warn",
    );

    mockStates.mockReturnValue(
      new Map([["mine", { state: "error", requiresAuth: true }]]),
    );
    expect(renderToStaticMarkup(<Probe personalDriveId="p1" />)).toContain(
      "Sign in to sync|warn",
    );

    // A remote with no state yet is still connecting.
    mockStates.mockReturnValue(new Map());
    expect(renderToStaticMarkup(<Probe personalDriveId="p1" />)).toContain(
      "Connecting…|busy",
    );
  });

  it("says Sync stopped when no remote syncs the personal drive, and Device only without one", () => {
    mockRemotes.mockReturnValue([remote("other", "x")]);
    expect(renderToStaticMarkup(<Probe personalDriveId="p1" />)).toContain(
      "Sync stopped|warn",
    );
    expect(renderToStaticMarkup(<Probe personalDriveId={null} />)).toContain(
      "Device only|device",
    );
  });
});
