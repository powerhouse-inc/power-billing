import { utils } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsModel } from "./PrivateWorkspaceSettings.js";
import { accountKeyFor } from "./registry.js";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";
import type { PrivateWorkspaceView } from "./workspace.js";

const mockDownloadIds: (string | undefined)[] = [];
const mockDownloadFns = new Map<
  string,
  ReturnType<typeof vi.fn<() => Promise<void>>>
>();

vi.mock("@powerhousedao/reactor-browser", () => ({
  useSyncList: () => [],
  useConnectionState: () => undefined,
  useDownloadDocument: (id: string | undefined) => {
    mockDownloadIds.push(id);
    if (id && mockDownloadFns.has(id)) {
      return mockDownloadFns.get(id)!;
    }
    const fn = vi.fn(() => Promise.resolve());
    if (id) mockDownloadFns.set(id, fn);
    return fn;
  },
}));

import { DeviceOnlyWarning } from "./DeviceOnlyWarning.js";
import { PrivateWorkspaceSettings } from "./PrivateWorkspaceSettings.js";

const ACCOUNT = accountKeyFor({
  address: "0x1111111111111111111111111111111111111111",
  chainId: 1,
});
if (!ACCOUNT) throw new Error("invalid test account");

const PERSONAL_RECORD = {
  driveId: "personal-1",
  name: "Alice private",
  url: "https://alice.example/d/personal-1",
  origin: "https://alice.example",
  graphqlEndpoint: "https://alice.example/graphql",
  confirmedAt: "2026-12-15T12:00:00.000Z",
};

function makeInvoiceDraft(id: string, invoiceNo: string): InvoiceDocument {
  const doc = utils.createDocument();
  return {
    ...doc,
    header: {
      ...doc.header,
      id,
      name: invoiceNo || "New invoice",
    },
    state: {
      ...doc.state,
      global: {
        ...doc.state.global,
        invoiceNo,
      },
    },
  };
}

function makeModel(view: PrivateWorkspaceView | null): SettingsModel {
  return {
    view,
    connect: vi.fn(() => Promise.resolve({ kind: "synced" as const })),
    disconnect: vi.fn(() => Promise.resolve()),
    choose: vi.fn(),
    reset: vi.fn(),
    saveProfile: vi.fn(),
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("PrivateWorkspaceSettings (ADR 0005 warning and .phd downloads)", () => {
  let mounted: MountedTree | null = null;

  beforeEach(() => {
    mockDownloadIds.length = 0;
    mockDownloadFns.clear();
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("shows the device-only warning and runs .phd export with progress and re-enable when clicked", async () => {
    const pending = deferred();
    const downloadDraft1 = vi.fn(() => pending.promise);
    const downloadDraft2 = vi.fn(() => Promise.resolve());
    mockDownloadFns.set("draft-1", downloadDraft1);
    mockDownloadFns.set("draft-2", downloadDraft2);

    const view: PrivateWorkspaceView = {
      kind: "ready",
      links: [],
      privateDriveIds: [],
      retiredDriveIds: [],
      foldedDriveIds: [],
      looseDocumentIds: [],
      indexDocumentIds: [],
      profile: null,
      profileDocumentIds: [],
      account: ACCOUNT,
      record: {
        version: 1,
        personal: null,
        destination: "device",
      },
      drafts: [
        {
          document: makeInvoiceDraft("draft-1", "INV-001"),
          location: "device",
          driveId: "local-1",
        },
        {
          document: makeInvoiceDraft("draft-2", "INV-002"),
          location: "device",
          driveId: "local-1",
        },
      ],
      create: vi.fn(() => Promise.resolve("draft-3")),
    };

    mounted = mountReact(<PrivateWorkspaceSettings model={makeModel(view)} />);

    const text = mounted.container.textContent;
    expect(text).toContain("only on this device");
    expect(text).toContain("not moved automatically");
    expect(text).toContain("ledger");
    expect(text).toContain("INV-001");
    expect(text).toContain("INV-002");
    expect(
      mounted.container.findOne((el) => el.tagName === "STYLE"),
    ).toBeNull();
    expect(mockDownloadIds).toEqual(["draft-1", "draft-2"]);

    const buttons = mounted.container.findAll(
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Download .phd"),
    );
    expect(buttons).toHaveLength(2);
    const [firstButton] = buttons;
    expect(firstButton.disabled).toBe(false);

    // Click Download .phd for draft-1: export runs and button shows progress.
    act(() => {
      firstButton.click();
    });
    expect(downloadDraft1).toHaveBeenCalledTimes(1);
    expect(downloadDraft2).not.toHaveBeenCalled();
    expect(firstButton.disabled).toBe(true);
    expect(firstButton.getAttribute("aria-busy")).toBe("true");
    expect(
      firstButton.findOne((el) => el.className.includes("bp-spin")),
    ).not.toBeNull();

    // Resolving re-enables the button.
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(firstButton.disabled).toBe(false);
    expect(firstButton.getAttribute("aria-busy")).toBeNull();
    expect(firstButton.textContent).toContain("Download .phd");
  });

  it("shows a red callout when downloading a device draft fails (L1)", async () => {
    const failingDownload = vi.fn<() => Promise<void>>(() =>
      Promise.reject(new Error("Disk full while exporting.")),
    );
    mockDownloadFns.set("draft-fail", failingDownload);

    const view: PrivateWorkspaceView = {
      kind: "ready",
      links: [],
      privateDriveIds: [],
      retiredDriveIds: [],
      foldedDriveIds: [],
      looseDocumentIds: [],
      indexDocumentIds: [],
      profile: null,
      profileDocumentIds: [],
      account: ACCOUNT,
      record: {
        version: 1,
        personal: null,
        destination: "device",
      },
      drafts: [
        {
          document: makeInvoiceDraft("draft-fail", "INV-FAIL"),
          location: "device",
          driveId: "local-1",
        },
      ],
      create: vi.fn(() => Promise.resolve("draft-new")),
    };

    mounted = mountReact(<PrivateWorkspaceSettings model={makeModel(view)} />);

    const downloadButton = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Download .phd"),
    );
    expect(downloadButton).not.toBeNull();

    await act(async () => {
      downloadButton?.click();
      await Promise.resolve();
    });

    expect(failingDownload).toHaveBeenCalledTimes(1);
    expect(downloadButton?.disabled).toBe(false);
    const errorCallout = mounted.container.findOne(
      (el) =>
        el.className.includes("bp-callout") &&
        el.getAttribute("data-tone") === "red",
    );
    expect(errorCallout).not.toBeNull();
    expect(errorCallout?.getAttribute("role")).toBe("alert");
    expect(errorCallout?.textContent).toContain("Disk full while exporting.");

    // Retrying and succeeding clears the error callout.
    failingDownload.mockImplementationOnce(() => Promise.resolve());
    await act(async () => {
      downloadButton?.click();
      await Promise.resolve();
    });
    expect(
      mounted.container.findOne(
        (el) =>
          el.className.includes("bp-callout") &&
          el.getAttribute("data-tone") === "red",
      ),
    ).toBeNull();
  });

  it("still shows the device-only warning when the browser-only space has no drafts yet", () => {
    const view: PrivateWorkspaceView = {
      kind: "ready",
      links: [],
      privateDriveIds: [],
      retiredDriveIds: [],
      foldedDriveIds: [],
      looseDocumentIds: [],
      indexDocumentIds: [],
      profile: null,
      profileDocumentIds: [],
      account: ACCOUNT,
      record: {
        version: 1,
        personal: null,
        destination: "device",
      },
      drafts: [],
      create: vi.fn(() => Promise.resolve("draft-1")),
    };

    mounted = mountReact(<PrivateWorkspaceSettings model={makeModel(view)} />);

    const text = mounted.container.textContent;
    expect(text).toContain("only on this device");
    expect(text).toContain("not moved automatically");
    expect(text).toContain("ledger");
    expect(
      mounted.container.findOne(
        (el) =>
          el.className.includes("bp-callout") &&
          el.getAttribute("data-tone") === "amber",
      ),
    ).not.toBeNull();
  });

  it("says which organization hosts the personal Switchboard check knows, and which it cannot (M2)", () => {
    const view: PrivateWorkspaceView = {
      kind: "ready",
      links: [],
      privateDriveIds: [],
      retiredDriveIds: [],
      foldedDriveIds: [],
      looseDocumentIds: [],
      indexDocumentIds: [],
      profile: null,
      profileDocumentIds: [],
      account: ACCOUNT,
      record: {
        version: 1,
        personal: null,
        destination: "device",
      },
      drafts: [],
      create: vi.fn(() => Promise.resolve("draft-1")),
    };

    mounted = mountReact(<PrivateWorkspaceSettings model={makeModel(view)} />);

    const text = mounted.container.textContent;
    expect(text).toContain(
      "refuses the Switchboard of every organization you opened Billing from on this device",
    );
    expect(text).toContain("cannot recognize an organization's host");
  });

  it("shows the device-only warning alongside leftover device drafts after switching to a personal Switchboard (L3)", async () => {
    const downloadDev = vi.fn(() => Promise.resolve());
    mockDownloadFns.set("draft-dev", downloadDev);

    const view: PrivateWorkspaceView = {
      kind: "ready",
      links: [],
      privateDriveIds: [],
      retiredDriveIds: [],
      foldedDriveIds: [],
      looseDocumentIds: [],
      indexDocumentIds: [],
      profile: null,
      profileDocumentIds: [],
      account: ACCOUNT,
      record: {
        version: 1,
        personal: PERSONAL_RECORD,
        destination: "personal",
      },
      drafts: [
        {
          document: makeInvoiceDraft("draft-dev", "INV-DEV"),
          location: "device",
          driveId: "local-1",
        },
        {
          document: makeInvoiceDraft("draft-sb", "INV-SB"),
          location: "personal",
          driveId: "personal-drive",
        },
      ],
      create: vi.fn(() => Promise.resolve("draft-new")),
    };

    mounted = mountReact(<PrivateWorkspaceSettings model={makeModel(view)} />);

    const text = mounted.container.textContent;
    expect(text).toContain("INV-DEV");
    expect(text).not.toContain("INV-SB");
    expect(text).toContain("only on this device");
    expect(text).toContain("not moved automatically");
    expect(text).toContain("ledger");
    expect(
      mounted.container.findOne(
        (el) =>
          el.className.includes("bp-callout") &&
          el.getAttribute("data-tone") === "amber",
      ),
    ).not.toBeNull();
    expect(mockDownloadIds).toEqual(["draft-dev"]);

    const button = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Download .phd"),
    );
    await act(async () => {
      button?.click();
      await Promise.resolve();
    });
    expect(downloadDev).toHaveBeenCalledTimes(1);
  });

  it("omits the device-only warning callout when using a personal Switchboard with no device-only drafts", () => {
    const view: PrivateWorkspaceView = {
      kind: "ready",
      links: [],
      privateDriveIds: [],
      retiredDriveIds: [],
      foldedDriveIds: [],
      looseDocumentIds: [],
      indexDocumentIds: [],
      profile: null,
      profileDocumentIds: [],
      account: ACCOUNT,
      record: {
        version: 1,
        personal: PERSONAL_RECORD,
        destination: "personal",
      },
      drafts: [
        {
          document: makeInvoiceDraft("draft-sb", "INV-SB"),
          location: "personal",
          driveId: "personal-drive",
        },
      ],
      create: vi.fn(() => Promise.resolve("draft-new")),
    };

    mounted = mountReact(<PrivateWorkspaceSettings model={makeModel(view)} />);

    const text = mounted.container.textContent;
    expect(text).not.toContain("not moved automatically");
    expect(text).not.toContain("Drafts on this device");
    expect(
      mounted.container.findOne(
        (el) =>
          el.className.includes("bp-callout") &&
          el.getAttribute("data-tone") === "amber",
      ),
    ).toBeNull();
    expect(mockDownloadIds).toEqual([]);
  });
});

describe("PrivateWorkspaceSettings when private drafts are closed", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  function buttons(tree: MountedTree) {
    return tree.container
      .findAll((el) => el.tagName === "BUTTON")
      .map((el) => el.textContent.trim());
  }

  function refused(
    recovery: Extract<PrivateWorkspaceView, { kind: "refused" }>["recovery"],
    account: typeof ACCOUNT | null = ACCOUNT,
  ): PrivateWorkspaceView {
    return {
      kind: "refused",
      reason: "Closed for a reason.",
      account,
      recovery,
    };
  }

  it("offers nothing for a refusal from the environment (M-b)", () => {
    mounted = mountReact(
      <PrivateWorkspaceSettings model={makeModel(refused("none"))} />,
    );
    expect(buttons(mounted)).toEqual([]);
    expect(mounted.container.textContent).toContain("Closed for a reason.");
  });

  it("offers only Reset when Reset helps, and says older drafts stay on this device but drop out of Billing (L-d)", async () => {
    const model = makeModel(refused("reset"));
    mounted = mountReact(<PrivateWorkspaceSettings model={model} />);
    expect(buttons(mounted)).toEqual(["Reset this device's settings"]);
    const text = mounted.container.textContent;
    expect(text).toContain("Older drafts stay on this device");
    expect(text).not.toMatch(/private drive|drafts drive/i);
    expect(text).toContain("no longer lists them or their submission links");
    await act(async () => {
      mounted?.container.findOne((el) => el.tagName === "BUTTON")?.click();
      await Promise.resolve();
    });
    expect(model.reset).toHaveBeenCalledTimes(1);
  });

  it("offers Disconnect and Reset when the personal-drive settings are wrong", () => {
    mounted = mountReact(
      <PrivateWorkspaceSettings model={makeModel(refused("settings"))} />,
    );
    expect(buttons(mounted)).toEqual([
      "Disconnect personal drive",
      "Reset this device's settings",
    ]);
  });

  it("shows Reset disabled while a drive syncs with the organization's host, and says why (M-d)", () => {
    mounted = mountReact(
      <PrivateWorkspaceSettings model={makeModel(refused("connect"))} />,
    );
    expect(buttons(mounted)).toEqual(["Reset this device's settings"]);
    expect(
      mounted.container
        .findOne((el) => el.tagName === "BUTTON")
        ?.hasAttribute("disabled"),
    ).toBe(true);
    expect(mounted.container.textContent).toContain(
      "Only a change in Connect ends this",
    );
  });

  it("offers nothing when the signed-in account is not known", () => {
    mounted = mountReact(
      <PrivateWorkspaceSettings model={makeModel(refused("reset", null))} />,
    );
    expect(buttons(mounted)).toEqual([]);
  });
});

describe("PrivateWorkspaceSettings Reset and copy (ticket 22)", () => {
  let mounted: MountedTree | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  const readyView: PrivateWorkspaceView = {
    kind: "ready",
    links: [],
    privateDriveIds: [],
    retiredDriveIds: [],
    foldedDriveIds: [],
    looseDocumentIds: [],
    indexDocumentIds: [],
    profile: null,
    profileDocumentIds: [],
    account: ACCOUNT,
    record: {
      version: 1,
      personal: null,
      destination: "device",
    },
    drafts: [],
    create: vi.fn(() => Promise.resolve("draft-1")),
  };

  function button(tree: MountedTree, text: string) {
    return tree.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === text,
    );
  }

  it("offers Reset in the ready panel, behind a confirmation (B2)", async () => {
    const model = makeModel(readyView);
    mounted = mountReact(<PrivateWorkspaceSettings model={model} />);
    expect(button(mounted, "Reset this device's settings")).toBeNull();
    await act(async () => {
      button(mounted!, "Reset device settings")?.click();
      await Promise.resolve();
    });
    expect(model.reset).not.toHaveBeenCalled();
    await act(async () => {
      button(mounted!, "Reset this device's settings")?.click();
      await Promise.resolve();
    });
    expect(model.reset).toHaveBeenCalledTimes(1);
  });

  it("shows the Reset error when it fails", async () => {
    const model = makeModel(readyView);
    model.reset = vi.fn(() => Promise.reject(new Error("Nope.")));
    mounted = mountReact(<PrivateWorkspaceSettings model={model} />);
    await act(async () => {
      button(mounted!, "Reset device settings")?.click();
      await Promise.resolve();
    });
    await act(async () => {
      button(mounted!, "Reset this device's settings")?.click();
      await Promise.resolve();
    });
    expect(mounted.container.textContent).toContain("Nope.");
  });

  it("says write access is checked on the first draft, and has one privacy callout (B3, D9)", () => {
    mounted = mountReact(
      <PrivateWorkspaceSettings model={makeModel(readyView)} />,
    );
    expect(mounted.container.textContent).toContain(
      "when you create your first draft there",
    );
    expect(
      mounted.container.findAll(
        (el) =>
          el.className.includes("bp-callout") &&
          el.getAttribute("data-tone") === "blue",
      ),
    ).toHaveLength(1);
  });

  it("warns about shared computers on a new device draft (A12)", () => {
    mounted = mountReact(<DeviceOnlyWarning scope="draft" />);
    expect(mounted.container.textContent).toContain(
      "On a shared computer, anyone using this browser profile",
    );
  });
});
