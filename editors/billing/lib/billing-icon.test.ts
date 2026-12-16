import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error host.js is plain JS without a declaration file
import rawHost from "../../../hosts/switchboard/host.js";
// @ts-expect-error host.js is plain JS without a declaration file
import rawConnectHost from "../../../hosts/connect/host.js";
import { BILLING_DRIVE_ICON, BILLING_ICON_SVG } from "./billing-icon.js";

const host = rawHost as unknown as {
  reactor: { drives: { icon: string }[] };
};
const connectHost = rawConnectHost as unknown as {
  reactor: {
    drives: {
      slug: string;
      name: string;
      preferredEditor: string;
      icon: string;
    }[];
  };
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

  it("gives the Connect host's default drive the same name, editor and icon", () => {
    const drive = connectHost.reactor.drives[0];
    expect(drive.name).toBe("Billing");
    expect(drive.preferredEditor).toBe("billing");
    expect(drive.icon).toBe(BILLING_DRIVE_ICON);
  });
});
