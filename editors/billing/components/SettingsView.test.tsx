import { readFileSync } from "node:fs";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BILLING_PROTOCOL_VERSION } from "../../../billing/protocol.js";
import type { Role, Workspace } from "../../../billing/protocol.js";
import { SettingsView } from "./SettingsView.js";
import { mountReact } from "./testDom.js";
import type { MountedTree } from "./testDom.js";

const ME = "0x2222222222222222222222222222222222222222";

function workspace(roles: Role[]): Workspace {
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId: "drive-org-1",
    phase: "active",
    me: { address: ME, name: "Bob", roles, canBootstrap: false },
    organization: { name: "Powerhouse", active: true },
    mine: [],
    review: [],
    payments: [],
    serverTime: "2026-12-16T10:00:00.000Z",
    directory: null,
    can: [],
  };
}

describe("SettingsView (ticket 22)", () => {
  let mounted: MountedTree | null = null;
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  function mount(
    ws: Workspace | null,
    privateSettings = <div data-testid="private" />,
  ) {
    mounted = mountReact(
      <SettingsView
        workspace={ws}
        address={ME}
        displayName="Bob"
        endpointUrl="https://org.example/graphql/billing-api"
        privateSettings={privateSettings}
        onCommitDirectory={vi.fn(() => Promise.resolve())}
        onRefresh={vi.fn()}
      />,
    );
    return mounted;
  }

  it("opens finance users without the contributor role on Organization (D19)", () => {
    const tree = mount(workspace(["reviewer", "payments"]));
    const text = tree.container.textContent;
    expect(text).toContain("Assigned roles");
    expect(text).not.toContain("Choose where new drafts are saved");
  });

  it("opens contributors on Private workspace, with ADR 0005 copy and one callout (A7, D9)", () => {
    const tree = mount(workspace(["contributor"]));
    const text = tree.container.textContent;
    expect(text).toContain("Existing drafts stay where they were created");
    expect(text).toContain(".phd");
    expect(text).not.toContain("move or copy");
    expect(text).not.toContain("explicitly approve");
  });

  it("shows role labels, not raw keys, in Organization (C19, D14)", () => {
    const tree = mount(workspace(["payments", "reviewer"]));
    const text = tree.container.textContent;
    expect(text).toContain("Payment operator, Reviewer");
    expect(text).not.toContain("payments, reviewer");
  });

  it("lets a former member open Private workspace and My profile", () => {
    const base = workspace([]);
    const tree = mount(
      { ...base, organization: null, me: { ...base.me, former: true } },
      <div>My profile form</div>,
    );
    expect(tree.container.textContent).not.toContain("My profile form");
    const tab = tree.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.trim() === "Private workspace",
    );
    expect(tab).not.toBeNull();
    act(() => tab?.click());
    expect(tree.container.textContent).toContain("My profile form");
  });

  it("keeps My profile in Private workspace for people without organization access (privateOnly)", () => {
    const tree = mount(null, <div>My profile form</div>);
    expect(tree.container.textContent).toContain("My profile form");
    expect(tree.container.textContent).not.toContain("People and access");
    expect(tree.container.textContent).not.toContain("Organization workspace");
  });
});

describe("design tokens in private.css and billing.css (D15)", () => {
  const privateCss = readFileSync("design-system/private.css", "utf8");
  const billingCss = readFileSync("design-system/billing.css", "utf8");

  it("uses the 10px radius, 3px ring and red background tokens", () => {
    expect(privateCss).not.toMatch(/border-radius: var\(--bp-radius-sm\)/);
    expect(privateCss).not.toMatch(/outline: 2px solid var\(--bp-ring\)/);
    expect(privateCss).toMatch(
      /\.bp-button\[data-variant="danger"\] \{[^}]*var\(--bp-red-bg\)/,
    );
  });

  it("gives the policy switch a 44px hit area on coarse pointers", () => {
    expect(billingCss).toMatch(
      /@media \(pointer: coarse\), \(max-width: 600px\) \{\s*\/\*[^*]*\*\/\s*\.billing button\.bm-switch\[role="switch"\]::after[^}]*height: 44px/,
    );
  });

  it("keeps a locked on policy switch full contrast with muted tokens instead of disabled opacity (15b)", () => {
    const billingCss = readFileSync("design-system/billing.css", "utf8");
    const disabledOn = billingCss.match(
      /button\.bm-switch\[role="switch"\][^{]*:disabled\[aria-checked="true"\]\s*\{([^}]*)\}/,
    );
    expect(disabledOn?.[1]).toMatch(/opacity:\s*1\b/);
    expect(disabledOn?.[1]).toMatch(/background:\s*var\(--bl-muted\)/);
    expect(disabledOn?.[1]).toMatch(/border-color:\s*var\(--bl-muted\)/);
    const thumb = billingCss.match(
      /button\.bm-switch\[role="switch"\][^{]*:disabled\[aria-checked="true"\][^{]*\.bm-switch-thumb\s*\{([^}]*)\}/,
    );
    expect(thumb?.[1]).toMatch(/background:\s*var\(--bl-surface\)/);
  });
});
