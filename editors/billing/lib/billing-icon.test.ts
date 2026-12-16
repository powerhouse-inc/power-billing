import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error host.js is plain JS without a declaration file
import rawHost from "../../../hosts/switchboard/host.js";
// @ts-expect-error host.js is plain JS without a declaration file
import rawConnectHost from "../../../hosts/connect/host.js";
import { BILLING_DRIVE_ICON, BILLING_ICON_SVG } from "./billing-icon.js";

const host = rawHost as unknown as {
  reactor: {
    drives: { icon: string; slug: string; preferredEditor: string }[];
  };
};
const connectHost = rawConnectHost as unknown as {
  reactor: { drives: Record<string, unknown>[] };
};

describe("billing drive icon", () => {
  it("equals the branding SVG on disk exactly", () => {
    const onDisk = readFileSync(
      new URL(
        "../../../hosts/connect/branding/billing-icon.svg",
        import.meta.url,
      ),
      "utf8",
    );
    expect(BILLING_ICON_SVG).toBe(onDisk);
  });

  it("is the same icon the design system ships", () => {
    const read = (path: string) =>
      readFileSync(new URL(path, import.meta.url), "utf8");
    expect(read("../../../design-system/app-icon.svg")).toBe(
      read("../../../hosts/connect/branding/billing-icon.svg"),
    );
  });

  it("equals the data URI the Switchboard host gives its drive", () => {
    const declared = host.reactor.drives[0];
    expect(BILLING_DRIVE_ICON).toBe(declared.icon);
    expect(BILLING_DRIVE_ICON.startsWith("data:image/svg+xml;base64,")).toBe(
      true,
    );
  });

  it("gives the Billing drive its own slug, never Connect's default drive's", () => {
    // Connect routes /d/<slug> to the first drive with that slug, so two
    // drives sharing one open as the same drive.
    const billing = host.reactor.drives[0];
    expect(billing.slug).toBe("billing");
    expect(billing.preferredEditor).toBe("billing");
    expect(connectHost.reactor.drives.map((d) => d.slug)).not.toContain(
      billing.slug,
    );
  });

  it("leaves Connect's own default drive a plain drive", () => {
    // Billing opens from the Switchboard's Billing drive; Connect's local
    // default drive is a plain "Powerhouse" drive with no app or icon.
    expect(connectHost.reactor.drives).toEqual([
      { slug: "powerhouse", name: "Powerhouse" },
    ]);
  });
});
