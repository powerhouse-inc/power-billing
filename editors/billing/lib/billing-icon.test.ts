import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error host.js is plain JS without a declaration file
import rawHost from "../../../hosts/switchboard/host.js";
import { BILLING_DRIVE_ICON, BILLING_ICON_SVG } from "./billing-icon.js";

const host = rawHost as unknown as {
  reactor: { drives: { icon: string }[] };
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

  it("equals the data URI the Switchboard host gives its drive", () => {
    const declared = host.reactor.drives[0];
    expect(BILLING_DRIVE_ICON).toBe(declared.icon);
    expect(BILLING_DRIVE_ICON.startsWith("data:image/svg+xml;base64,")).toBe(
      true,
    );
  });
});
