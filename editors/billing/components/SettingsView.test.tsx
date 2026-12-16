import { readFileSync } from "node:fs";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Role, Workspace } from "../../../billing/protocol.js";
import { SettingsView } from "./SettingsView.js";
import {
  BOB,
  ORG_ENDPOINT,
  findButton,
  makeWorkspace,
  mount,
} from "./test-fixtures.js";

const ME = BOB;

function workspace(roles: Role[]): Workspace {
  return makeWorkspace({
    me: { address: ME, name: "Bob", roles, canBootstrap: false },
    serverTime: "2026-12-16T10:00:00.000Z",
    can: [],
  });
}

function mountSettings(
  ws: Workspace | null,
  privateSettings = <div data-testid="private" />,
) {
  return mount(
    <SettingsView
      workspace={ws}
      address={ME}
      displayName="Bob"
      endpointUrl={ORG_ENDPOINT}
      privateSettings={privateSettings}
      onCommitDirectory={vi.fn(() => Promise.resolve())}
      onRefresh={vi.fn()}
    />,
  );
}

describe("SettingsView", () => {
  it("opens finance users without the contributor role on Organization", () => {
    const tree = mountSettings(workspace(["reviewer", "payments"]));
    const text = tree.container.textContent;
    expect(text).toContain("Assigned roles");
    expect(text).not.toContain("Choose where new drafts are saved");
  });

  it("opens contributors on Private workspace, with ADR 0005 copy and one callout", () => {
    const tree = mountSettings(workspace(["contributor"]));
    const text = tree.container.textContent;
    expect(text).toContain("Existing drafts stay where they were created");
    expect(text).toContain(".phd");
    expect(text).not.toContain("move or copy");
    expect(text).not.toContain("explicitly approve");
  });

  it("shows role labels, not raw keys, in Organization", () => {
    const tree = mountSettings(workspace(["payments", "reviewer"]));
    const text = tree.container.textContent;
    expect(text).toContain("Payment operator, Reviewer");
    expect(text).not.toContain("payments, reviewer");
  });

  it("lets a former member open Private workspace and My profile", () => {
    const base = workspace([]);
    const tree = mountSettings(
      { ...base, organization: null, me: { ...base.me, former: true } },
      <div>My profile form</div>,
    );
    expect(tree.container.textContent).not.toContain("My profile form");
    const tab = findButton(tree, "Private workspace", true);
    expect(tab).not.toBeNull();
    act(() => tab?.click());
    expect(tree.container.textContent).toContain("My profile form");
  });

  it("keeps My profile in Private workspace for people without organization access (privateOnly)", () => {
    const tree = mountSettings(null, <div>My profile form</div>);
    expect(tree.container.textContent).toContain("My profile form");
    expect(tree.container.textContent).not.toContain("People and access");
    expect(tree.container.textContent).not.toContain("Organization workspace");
  });

  it("shows the admin-not-contributor note on Private workspace only for an administrator without Contributor", () => {
    const adminOnly: Workspace = makeWorkspace({
      me: { address: ME, name: "Ada", roles: ["admin"], canBootstrap: false },
      directory: {
        name: "Acme",
        members: [{ address: ME, name: "Ada", roles: ["admin"] }],
        active: true,
        revision: 2,
      },
      can: [
        "saveDirectory",
        "setPolicies",
        "setBillingDetails",
        "directoryHistory",
      ],
    });
    const adminTree = mountSettings(adminOnly);
    const privateTab = findButton(adminTree, "Private workspace", true);
    expect(privateTab).not.toBeNull();
    act(() => privateTab?.click());
    expect(adminTree.container.textContent).toContain(
      "Add yourself as a Contributor to create your own invoices.",
    );
    adminTree.unmount();

    const adminAndContributor: Workspace = makeWorkspace({
      me: {
        address: ME,
        name: "Ada",
        roles: ["admin", "contributor"],
        canBootstrap: false,
      },
      directory: {
        name: "Acme",
        members: [
          { address: ME, name: "Ada", roles: ["admin", "contributor"] },
        ],
        active: true,
        revision: 2,
      },
      can: [
        "saveDirectory",
        "setPolicies",
        "setBillingDetails",
        "directoryHistory",
      ],
    });
    const bothTree = mountSettings(adminAndContributor);
    const bothPrivateTab = findButton(bothTree, "Private workspace", true);
    act(() => bothPrivateTab?.click());
    expect(bothTree.container.textContent).not.toContain(
      "Add yourself as a Contributor to create your own invoices.",
    );
    bothTree.unmount();

    const contributorTree = mountSettings(workspace(["contributor"]));
    expect(contributorTree.container.textContent).not.toContain(
      "Add yourself as a Contributor to create your own invoices.",
    );
  });

  it("shows organization billing details read-only to non-admin members and hides them from former members", () => {
    const details = {
      legalName: "Acme Foundation AG",
      taxId: "CHE-123.456.789",
      corpRegId: "CH-020.3.123.456-7",
      address: {
        streetAddress: "Bahnhofstrasse 10",
        extendedAddress: "Floor 3",
        city: "Zurich",
        stateProvince: "ZH",
        postalCode: "8001",
        country: "CH",
      },
      email: "billing@acme.example",
      tel: "+41 44 555 0100",
    };

    const reviewerTree = mountSettings({
      ...workspace(["reviewer"]),
      billingDetails: details,
    });
    const reviewerText = reviewerTree.container.textContent;
    expect(reviewerText).toContain("Billing details");
    expect(reviewerText).toContain("Acme Foundation AG");
    expect(reviewerText).toContain("CHE-123.456.789");
    expect(reviewerText).toContain("CH-020.3.123.456-7");
    expect(reviewerText).toContain("Bahnhofstrasse 10");
    expect(reviewerText).toContain("billing@acme.example");
    expect(reviewerText).toContain("+41 44 555 0100");
    expect(
      reviewerTree.container.findOne((el) => el.tagName === "INPUT"),
    ).toBeNull();
    expect(findButton(reviewerTree, "Save billing details")).toBeNull();
    reviewerTree.unmount();

    const formerBase = workspace([]);
    const formerTree = mountSettings({
      ...formerBase,
      organization: null,
      billingDetails: null,
      me: { ...formerBase.me, former: true },
    });
    expect(formerTree.container.textContent).not.toContain("Billing details");
  });

  it("lets an administrator edit and save organization billing details under Settings -> Organization", async () => {
    const onSetBillingDetails = vi.fn(() => Promise.resolve());
    const adminWs: Workspace = makeWorkspace({
      me: { address: ME, name: "Ada", roles: ["admin"], canBootstrap: false },
      directory: {
        name: "Acme",
        members: [{ address: ME, name: "Ada", roles: ["admin"] }],
        active: true,
        revision: 4,
      },
      billingDetails: null,
      can: [
        "saveDirectory",
        "setPolicies",
        "setBillingDetails",
        "directoryHistory",
      ],
    });
    const tree = mount(
      <SettingsView
        workspace={adminWs}
        address={ME}
        displayName="Ada"
        endpointUrl={ORG_ENDPOINT}
        privateSettings={<div data-testid="private" />}
        onCommitDirectory={vi.fn(() => Promise.resolve())}
        onSetBillingDetails={onSetBillingDetails}
        onRefresh={vi.fn()}
      />,
    );
    const orgTab = findButton(tree, "Organization", true);
    expect(orgTab).not.toBeNull();
    act(() => orgTab?.click());

    const legalNameInput = tree.container.findOne(
      (el) => el.tagName === "INPUT" && el.id.endsWith("-legalName"),
    );
    const taxIdInput = tree.container.findOne(
      (el) => el.tagName === "INPUT" && el.id.endsWith("-taxId"),
    );
    const emailInput = tree.container.findOne(
      (el) => el.tagName === "INPUT" && el.id.endsWith("-email"),
    );
    expect(legalNameInput).not.toBeNull();
    expect(taxIdInput).not.toBeNull();
    expect(emailInput).not.toBeNull();

    const saveBtn = findButton(tree, "Save billing details");
    expect(saveBtn).not.toBeNull();
    // Blank legal name shows inline validation error and does not call onSetBillingDetails.
    await act(async () => {
      saveBtn?.click();
      await Promise.resolve();
    });
    expect(onSetBillingDetails).not.toHaveBeenCalled();
    expect(tree.container.textContent).toContain(
      "Enter the organization's legal name.",
    );

    act(() => {
      legalNameInput?.setInputValue("  Acme Foundation AG  ");
      taxIdInput?.setInputValue("CHE-123");
      emailInput?.setInputValue("billing@acme.example");
    });

    await act(async () => {
      saveBtn?.click();
      await Promise.resolve();
    });

    expect(onSetBillingDetails).toHaveBeenCalledWith(4, {
      legalName: "Acme Foundation AG",
      taxId: "CHE-123",
      corpRegId: null,
      address: null,
      email: "billing@acme.example",
      tel: null,
    });
    expect(tree.container.textContent).toContain("Billing details saved.");
  });
});

describe("design tokens in private.css and billing.css", () => {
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

  it("keeps a locked on policy switch full contrast with muted tokens instead of disabled opacity", () => {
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
