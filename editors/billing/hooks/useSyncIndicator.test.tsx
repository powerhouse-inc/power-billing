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

function Probe({
  personalDriveId,
  personalDriveDown = false,
}: {
  personalDriveId: string | null;
  personalDriveDown?: boolean;
}) {
  const sync = useSyncIndicator({
    sourceLabel: "Personal drive · alice.example",
    privateError: null,
    personalDriveId,
    personalDriveDown,
    billingError: null,
    billingCachedAt: null,
    usesOrganizationData: false,
  });
  return <span>{`${sync.label}|${sync.tone}`}</span>;
}

function remote(name: string, driveId: string, refused: unknown[] = []) {
  return {
    channel: { deadLetter: { items: refused } },
    meta: {
      name,
      collectionId: { equals: (other: { id: string }) => other.id === driveId },
    },
  };
}

describe("useSyncIndicator", () => {
  it("doesn't say Up to date when the personal drive turned a change away", () => {
    mockStates.mockReturnValue(new Map([["mine", { state: "connected" }]]));
    const refused = [{ error: { source: "outbox" } }];
    mockRemotes.mockReturnValue([remote("mine", "p1", refused)]);
    expect(renderToStaticMarkup(<Probe personalDriveId="p1" />)).toContain(
      "Changes waiting|error",
    );
    // One that couldn't be taken in here says nothing about ours.
    mockRemotes.mockReturnValue([
      remote("mine", "p1", [{ error: { source: "inbox" } }]),
    ]);
    expect(renderToStaticMarkup(<Probe personalDriveId="p1" />)).toContain(
      "Up to date|ok",
    );
  });

  it("says Offline, not Not connected, while the personal drive's host is away", () => {
    mockRemotes.mockReturnValue([]);
    mockStates.mockReturnValue(new Map());
    expect(
      renderToStaticMarkup(<Probe personalDriveId="p1" personalDriveDown />),
    ).toContain("Offline|warn");
  });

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
      "Sign in again|warn",
    );

    // A remote with no state yet is still connecting.
    mockStates.mockReturnValue(new Map());
    expect(renderToStaticMarkup(<Probe personalDriveId="p1" />)).toContain(
      "Connecting…|busy",
    );
  });

  it("says Not connected when no remote syncs the personal drive, and Device only without one", () => {
    mockRemotes.mockReturnValue([remote("other", "x")]);
    expect(renderToStaticMarkup(<Probe personalDriveId="p1" />)).toContain(
      "Not connected|warn",
    );
    expect(renderToStaticMarkup(<Probe personalDriveId={null} />)).toContain(
      "Device only|device",
    );
  });
});
