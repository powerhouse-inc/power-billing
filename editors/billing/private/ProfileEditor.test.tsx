import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountReact } from "./test-dom.js";
import type { MountedTree } from "./test-dom.js";
import type { ContributorProfileState } from "./contributor-profile-model.js";
import { ProfileEditor } from "./ProfileEditor.js";

const AT = "2026-12-16T10:00:00.000Z";

function field(root: MountedTree["container"], suffix: string) {
  const input = root.findOne(
    (el) => el.tagName === "INPUT" && el.id.endsWith(`-${suffix}`),
  );
  if (!input) throw new Error(`no input for ${suffix}`);
  return input;
}

function button(root: MountedTree["container"], text: string) {
  const found = root.findOne(
    (el) => el.tagName === "BUTTON" && el.textContent.trim() === text,
  );
  if (!found) throw new Error(`no button ${text}`);
  return found;
}

function fill(root: MountedTree["container"], suffix: string, value: string) {
  act(() => field(root, suffix).setInputValue(value));
}

describe("ProfileEditor (My profile)", () => {
  let mounted: MountedTree | null = null;
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("shows the private profile form and saves normalized values", async () => {
    const onSave = vi.fn(() => Promise.resolve());
    mounted = mountReact(<ProfileEditor profile={null} onSave={onSave} />);
    const root = mounted.container;
    expect(root.textContent).toContain("My profile");
    expect(root.textContent).toContain("Prefills new drafts");
    expect(root.textContent).toContain("stays in your private workspace");

    fill(root, "name", "  Alice Consulting  ");
    fill(root, "taxId", "NL123");
    fill(root, "email", "alice@example.com");
    fill(root, "bankName", "Example Bank");
    fill(root, "accountNum", "NL91EXAB0000000001");
    fill(root, "walletAddress", "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");

    await act(async () => {
      button(root, "Save profile").click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      id: { taxId: "NL123", corpRegId: null },
      name: "Alice Consulting",
      address: null,
      contactInfo: { email: "alice@example.com", tel: null },
      country: null,
      paymentRouting: {
        bank: {
          name: "Example Bank",
          beneficiary: null,
          accountNum: "NL91EXAB0000000001",
          accountType: null,
          ABA: null,
          BIC: null,
          SWIFT: null,
          memo: null,
          address: null,
          intermediaryBank: null,
        },
        wallet: {
          chainName: null,
          chainId: null,
          address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          rpc: null,
        },
      },
    });
    expect(root.textContent).toContain("Profile saved.");
  });

  it("refuses to save without a legal entity name and marks the field", async () => {
    const onSave = vi.fn(() => Promise.resolve());
    mounted = mountReact(<ProfileEditor profile={null} onSave={onSave} />);
    const root = mounted.container;

    await act(async () => {
      button(root, "Save profile").click();
      await Promise.resolve();
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Enter your legal entity name.");
    expect(field(root, "name").getAttribute("aria-invalid")).toBe("true");
    expect(root.textContent).not.toContain("Profile saved.");

    fill(root, "name", "Alice Consulting");
    fill(root, "walletAddress", "0x1234");
    await act(async () => {
      button(root, "Save profile").click();
      await Promise.resolve();
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Enter a 0x wallet address.");
    expect(field(root, "walletAddress").getAttribute("aria-invalid")).toBe(
      "true",
    );
  });

  it("loads a saved profile and shows a save error", async () => {
    const profile: ContributorProfileState = {
      id: null,
      name: "Alice Consulting",
      address: null,
      contactInfo: { tel: null, email: "alice@example.com" },
      country: "NL",
      paymentRouting: null,
      updatedAt: AT,
    };
    const onSave = vi.fn(() => Promise.reject(new Error("Offline.")));
    mounted = mountReact(<ProfileEditor profile={profile} onSave={onSave} />);
    const root = mounted.container;
    expect(field(root, "name").value).toBe("Alice Consulting");
    expect(field(root, "email").value).toBe("alice@example.com");
    expect(field(root, "country").value).toBe("NL");

    await act(async () => {
      button(root, "Save profile").click();
      await Promise.resolve();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain("Offline.");
  });
});
