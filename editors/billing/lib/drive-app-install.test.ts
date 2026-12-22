import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  driveUrlOf,
  installableApp,
  manifestOf,
  type DriveApp,
  type InstallableDrive,
} from "./drive-app-install.js";

const listeners = vi.hoisted(() => new Map<string, () => void>());
const store = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("@powerhousedao/reactor-browser", () => ({
  ensurePHStore: () => store,
  subscribePHStore: (_store: unknown, listener: () => void, key: string) => {
    listeners.set(key, listener);
    return () => listeners.delete(key);
  },
}));

const RUNNER = Symbol.for("powerhouse.drive-app-install");
const SITE = "https://connect.example";
const drive = (
  id: string,
  name: string,
  preferredEditor?: string,
  icon: string | null = "data:image/svg+xml,x",
): InstallableDrive => ({
  header: { id, name, meta: { preferredEditor } },
  state: { global: { icon } },
});
const app = (id: string, name: string): DriveApp => ({ config: { id, name } });

const DRIVES = [
  drive("notes-id", "Team notes", "notes"),
  drive("billing-id", "Billing", "billing"),
  drive("bd-id", "Sales", "sales"),
];
const APPS = [
  app("notes", "TeamNotes"),
  app("billing", "Billing"),
  app("sales", "Sales Desk"),
];

describe("the app a drive installs as", () => {
  it("takes the app's name, the drive's icon and the drive's own URL", () => {
    expect(
      installableApp("bd-id", DRIVES, APPS, `${SITE}/d/sales/a-document?x=1`),
    ).toEqual({
      appId: "sales",
      driveId: "bd-id",
      name: "Sales Desk",
      url: `${SITE}/d/sales`,
      icon: "data:image/svg+xml,x",
    });
  });

  it("prefers the name a package gives its own app", () => {
    const details = new Map([["notes", { name: "Team Notes" }]]);
    const found = installableApp(
      "notes-id",
      DRIVES,
      APPS,
      `${SITE}/d/notes`,
      details,
    );
    expect(found?.name).toBe("Team Notes");
  });

  it("keeps the id when the drive's URL changes", () => {
    const at = (slug: string) =>
      manifestOf(
        installableApp("billing-id", DRIVES, APPS, `${SITE}/d/${slug}`)!,
        [],
      );
    expect(at("billing").id).toBe(at("invoices").id);
  });

  it("uses the drive's name when several drives open in the same app", () => {
    const drives = [...DRIVES, drive("ledger-id", "Billing Ledger", "billing")];
    const name = (id: string) =>
      installableApp(id, drives, APPS, `${SITE}/d/x`)?.name;
    expect(name("ledger-id")).toBe("Billing Ledger");
    expect(name("bd-id")).toBe("Sales Desk");
  });

  it("leaves Connect's own manifest for a page without a drive app", () => {
    const plain = [drive("plain-id", "Files")];
    expect(installableApp(undefined, DRIVES, APPS, `${SITE}/`)).toBeNull();
    expect(
      installableApp("plain-id", plain, APPS, `${SITE}/d/files`),
    ).toBeNull();
    expect(
      installableApp("billing-id", DRIVES, [], `${SITE}/d/billing`),
    ).toBeNull();
    expect(
      installableApp("billing-id", DRIVES, APPS, `${SITE}/settings`),
    ).toBeNull();
  });

  it("keeps the base path Connect is served under", () => {
    expect(driveUrlOf("https://x.io/connect/d/billing/doc")).toBe(
      "https://x.io/connect/d/billing",
    );
  });
});

/** The few DOM calls the module makes, on a list of manifest links. */
class FakeLink {
  rel = "";
  href = "";
  constructor(private head: FakeLink[]) {}
  before(link: FakeLink) {
    this.head.splice(this.head.indexOf(this), 0, link);
  }
  remove() {
    this.head.splice(this.head.indexOf(this), 1);
  }
}

describe("the manifest in the page", () => {
  let head: FakeLink[];
  let blobs: Map<string, Blob>;
  let decode: () => Promise<void>;

  const open = async (id: string | undefined, slug: string) => {
    vi.stubGlobal("window", { location: { href: `${SITE}/${slug}` } });
    store.selectedDriveId = id;
    listeners.get("selectedDriveId")?.();
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  /** What the browser reads: the first link whose rel contains "manifest". */
  const inEffect = async () => {
    const link = head.find((l) => l.rel.split(" ").includes("manifest"));
    const blob = blobs.get(link?.href ?? "");
    return blob
      ? (JSON.parse(await blob.text()) as ReturnType<typeof manifestOf>)
      : link?.href;
  };

  beforeEach(async () => {
    vi.resetModules();
    Reflect.deleteProperty(globalThis, RUNNER);
    listeners.clear();
    head = [];
    const connect = new FakeLink(head);
    connect.rel = "manifest";
    connect.href = `${SITE}/manifest.webmanifest`;
    head.push(connect);
    blobs = new Map();
    decode = () => Promise.resolve();
    vi.stubGlobal("document", {
      querySelector: (selector: string) =>
        head.find((l) =>
          selector.includes("~=")
            ? l.rel.includes("ph-drive-app")
            : l.rel === "manifest",
        ) ?? null,
      createElement: (tag: string) =>
        tag === "link"
          ? new FakeLink(head)
          : {
              getContext: () => ({ drawImage: () => {} }),
              toDataURL: () => "data:image/png;base64,drawn",
            },
    });
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 0;
        naturalHeight = 0;
        decode = () => decode();
      },
    );
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const url = `blob:${blobs.size}`;
      blobs.set(url, blob as Blob);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.stubGlobal("window", { location: { href: `${SITE}/` } });
    Object.assign(store, {
      drives: DRIVES,
      selectedDriveId: undefined,
      vetraPackageManager: {
        packages: [{ editors: APPS }],
        subscribe: () => () => {},
      },
    });
    const module = await import("./drive-app-install.js");
    module.startDriveAppInstall();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("follows the open drive and gives Connect's back on the home page", async () => {
    expect(await inEffect()).toBe(`${SITE}/manifest.webmanifest`);
    await open("notes-id", "d/notes");
    expect(await inEffect()).toMatchObject({ name: "TeamNotes" });
    await open("billing-id", "d/billing");
    expect(await inEffect()).toMatchObject({
      name: "Billing",
      start_url: `${SITE}/d/billing`,
    });
    expect(head).toHaveLength(2);
    await open(undefined, "");
    expect(await inEffect()).toBe(`${SITE}/manifest.webmanifest`);
    expect(head).toHaveLength(1);
  });

  it("is out of reach of Connect's own refresh, which looks for the exact rel", async () => {
    await open("billing-id", "d/billing");
    const connectFinds = head.filter((l) => l.rel === "manifest");
    expect(connectFinds.map((l) => l.href)).toEqual([
      `${SITE}/manifest.webmanifest`,
    ]);
  });

  it("uses Connect's icons when the drive has none that can be read", async () => {
    decode = () => Promise.reject(new Error("not an image"));
    await open("billing-id", "d/billing");
    expect(await inEffect()).toMatchObject({
      name: "Billing",
      icons: [
        { src: `${SITE}/pwa-192x192.png` },
        { src: `${SITE}/pwa-512x512.png` },
      ],
    });
  });

  it("drops the app of a drive left before its icons were drawn", async () => {
    let finish = () => {};
    decode = () => new Promise((resolve) => (finish = resolve));
    await open("billing-id", "d/billing");
    const finishBilling = finish;
    decode = () => Promise.resolve();
    await open("bd-id", "d/sales");
    finishBilling();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await inEffect()).toMatchObject({ name: "Sales Desk" });
    expect(head).toHaveLength(2);
  });

  it("runs once per page when several packages carry a copy", async () => {
    await open("notes-id", "d/notes");
    vi.resetModules();
    const second = await import("./drive-app-install.js");
    const icon = vi.fn(() => Promise.resolve("data:image/webp;base64,own"));
    second.startDriveAppInstall({
      appId: "notes",
      details: { name: "Team Notes", icon },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The first copy still runs, and takes the second one's details at once.
    expect(await inEffect()).toMatchObject({ name: "Team Notes" });
    expect(icon).toHaveBeenCalledOnce();
    expect(head).toHaveLength(2);
    await open(undefined, "");
    expect(head).toHaveLength(1);
  });
});
