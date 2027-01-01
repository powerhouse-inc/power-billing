import "./test-env.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountReact } from "./test-dom.js";
import type { FakeElement, MountedTree } from "./test-dom.js";
import type { ContributorProfileValues } from "../../../billing/contributorProfile.js";
import type { ContributorProfileState } from "./contributor-profile-model.js";
import { ProfileEditor } from "./ProfileEditor.js";

const AT = "2026-12-16T10:00:00.000Z";

function body(): FakeElement {
  return (globalThis as unknown as { document: { body: FakeElement } }).document
    .body;
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

function control(root: FakeElement, suffix: string): FakeElement {
  const found = root.findOne((el) => el.id.endsWith(`-${suffix}`));
  if (!found) throw new Error(`no control for ${suffix}`);
  return found;
}

function button(root: FakeElement, text: string): FakeElement {
  const found = root.findOne(
    (el) => el.tagName === "BUTTON" && el.textContent.trim() === text,
  );
  if (!found) throw new Error(`no button ${text}`);
  return found;
}

function input(root: FakeElement, suffix: string): FakeElement {
  const found = root.findOne(
    (el) => el.tagName === "INPUT" && el.id.endsWith(`-${suffix}`),
  );
  if (!found) throw new Error(`no input for ${suffix}`);
  return found;
}

function fill(root: FakeElement, suffix: string, value: string) {
  act(() => input(root, suffix).setInputValue(value));
}

function click(element: FakeElement) {
  act(() => {
    element.click();
  });
}

function makeSaver() {
  return vi.fn((_values: ContributorProfileValues): Promise<void> =>
    Promise.resolve(),
  );
}

async function choose(root: FakeElement, suffix: string, optionText: string) {
  const trigger = control(root, suffix);
  click(trigger);
  await settle();
  const option = body().findOne(
    (el) =>
      el.getAttribute("role") === "option" &&
      el.textContent.trim() === optionText,
  );
  if (!option) throw new Error(`no option ${optionText} for ${suffix}`);
  click(option);
  await settle();
}

async function save(root: FakeElement) {
  await act(async () => {
    button(root, "Save profile").click();
    await Promise.resolve();
  });
}

function bankProfile(
  name = "Example Bank",
  extra: Record<string, unknown> = {},
) {
  return {
    name,
    address: {
      streetAddress: null,
      extendedAddress: null,
      city: null,
      postalCode: null,
      country: null,
      stateProvince: null,
    },
    ABA: null,
    BIC: null,
    SWIFT: null,
    accountNum: null,
    accountType: null,
    beneficiary: null,
    intermediaryBank: null,
    memo: null,
    ...extra,
  };
}

function profileState(
  overrides: Partial<ContributorProfileState> = {},
): ContributorProfileState {
  return {
    id: null,
    name: "Alice Consulting",
    address: null,
    contactInfo: { tel: null, email: "alice@example.com" },
    country: "NL",
    currency: null,
    paymentRouting: null,
    updatedAt: AT,
    ...overrides,
  };
}

describe("ProfileEditor (My profile)", () => {
  let mounted: MountedTree | null = null;
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("shows the private profile form and saves normalized values", async () => {
    const onSave = makeSaver();
    mounted = mountReact(<ProfileEditor profile={null} onSave={onSave} />);
    const root = mounted.container;
    expect(root.textContent).toContain("My profile");
    expect(root.textContent).toContain("Fills in your new drafts");
    expect(root.textContent).toContain("only on an invoice you submit");

    fill(root, "name", "  Alice Consulting  ");
    fill(root, "taxId", "NL123");
    fill(root, "email", "alice@example.com");
    fill(root, "bankName", "Example Bank");
    fill(root, "accountNum", "NL91EXAB0000000001");
    fill(root, "walletAddress", "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");

    await save(root);

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      id: { taxId: "NL123", corpRegId: null },
      name: "Alice Consulting",
      address: null,
      contactInfo: { email: "alice@example.com", tel: null },
      country: null,
      currency: null,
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
    const onSave = makeSaver();
    mounted = mountReact(<ProfileEditor profile={null} onSave={onSave} />);
    const root = mounted.container;

    await save(root);
    expect(onSave).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Enter your legal entity name.");
    expect(input(root, "name").getAttribute("aria-invalid")).toBe("true");
    expect(root.textContent).not.toContain("Profile saved.");

    fill(root, "name", "Alice Consulting");
    fill(root, "walletAddress", "0x1234");
    await save(root);
    expect(onSave).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Enter a 0x wallet address.");
    expect(input(root, "walletAddress").getAttribute("aria-invalid")).toBe(
      "true",
    );
  });

  it("loads a saved profile and shows a save error", async () => {
    const profile = profileState();
    const onSave = vi.fn(() => Promise.reject(new Error("Failed to fetch")));
    mounted = mountReact(<ProfileEditor profile={profile} onSave={onSave} />);
    const root = mounted.container;
    expect(input(root, "name").value).toBe("Alice Consulting");
    expect(input(root, "email").value).toBe("alice@example.com");
    expect(control(root, "country").textContent).toContain("Netherlands");

    await save(root);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain(
      "We couldn't save your profile. Check your connection and try again.",
    );
  });

  it("stores the country code and shows the country name", async () => {
    const onSave = makeSaver();
    mounted = mountReact(<ProfileEditor profile={null} onSave={onSave} />);
    const root = mounted.container;

    fill(root, "name", "Alice Consulting");
    await choose(root, "country", "Germany");
    expect(control(root, "country").textContent).toContain("Germany");

    await save(root);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]?.[0]?.country).toBe("DE");
    expect(onSave.mock.calls[0]?.[0]?.address?.country).toBe("DE");
  });

  it("shows the state Select for the United States and a text box elsewhere", async () => {
    const onSave = makeSaver();
    mounted = mountReact(
      <ProfileEditor
        profile={profileState({
          address: {
            streetAddress: "1 Main St",
            extendedAddress: null,
            city: "Austin",
            postalCode: "78701",
            stateProvince: "California",
            country: "US",
          },
          country: "US",
        })}
        onSave={onSave}
      />,
    );
    const root = mounted.container;
    const usState = control(root, "stateProvince");
    expect(usState.tagName).toBe("BUTTON");
    expect(usState.getAttribute("role")).toBe("combobox");
    expect(usState.textContent).toContain("California");

    await choose(root, "stateProvince", "Texas");
    await save(root);
    expect(onSave.mock.calls[0]?.[0]?.address?.country).toBe("US");
    expect(onSave.mock.calls[0]?.[0]?.address?.stateProvince).toBe("TX");

    onSave.mockClear();
    mounted.unmount();
    mounted = mountReact(
      <ProfileEditor
        profile={profileState({
          address: {
            streetAddress: "Keizersgracht 1",
            extendedAddress: null,
            city: "Amsterdam",
            postalCode: "1015 CJ",
            stateProvince: null,
            country: "NL",
          },
          country: "NL",
        })}
        onSave={onSave}
      />,
    );
    const nlRoot = mounted.container;
    const textState = input(nlRoot, "stateProvince");
    expect(textState.tagName).toBe("INPUT");
    fill(nlRoot, "stateProvince", "North Holland");
    await save(nlRoot);
    expect(onSave.mock.calls[0]?.[0]?.address?.country).toBe("NL");
    expect(onSave.mock.calls[0]?.[0]?.address?.stateProvince).toBe(
      "North Holland",
    );
  });

  it("uses the US state Select for bank and intermediary addresses too", async () => {
    const onSave = makeSaver();
    mounted = mountReact(
      <ProfileEditor
        profile={profileState({
          name: "Alice Consulting",
          paymentRouting: {
            bank: bankProfile("US Bank", {
              address: {
                streetAddress: null,
                extendedAddress: null,
                city: null,
                postalCode: null,
                country: "US",
                stateProvince: null,
              },
            }),
            wallet: null,
          },
        })}
        onSave={onSave}
      />,
    );
    const root = mounted.container;
    expect(control(root, "bankStateProvince").tagName).toBe("BUTTON");
    const checkbox = control(root, "includeIntermediary");
    click(checkbox);
    expect(control(root, "intermediaryStateProvince").tagName).toBe("INPUT");
    await choose(root, "intermediaryCountry", "United States");
    expect(control(root, "intermediaryStateProvince").tagName).toBe("BUTTON");
  });

  it("selects an account type from the invoice editor options", async () => {
    const onSave = makeSaver();
    mounted = mountReact(
      <ProfileEditor
        profile={profileState({
          paymentRouting: {
            bank: bankProfile(),
            wallet: null,
          },
        })}
        onSave={onSave}
      />,
    );
    const root = mounted.container;
    const accountType = control(root, "accountType");
    expect(accountType.tagName).toBe("BUTTON");
    expect(accountType.getAttribute("role")).toBe("combobox");
    await choose(root, "accountType", "SAVINGS");
    expect(accountType.textContent).toContain("SAVINGS");
    await save(root);
    expect(onSave.mock.calls[0]?.[0]?.paymentRouting?.bank?.accountType).toBe(
      "SAVINGS",
    );
  });

  it("reveals the intermediary bank fields from the Include Intermediary Bank checkbox", async () => {
    const onSave = makeSaver();
    mounted = mountReact(<ProfileEditor profile={null} onSave={onSave} />);
    const root = mounted.container;
    fill(root, "name", "Alice Consulting");
    expect(
      root.findOne((el) => el.id.endsWith("-intermediaryName")),
    ).toBeNull();
    const checkbox = control(root, "includeIntermediary");
    expect(checkbox.tagName).toBe("INPUT");
    expect(checkbox.type).toBe("checkbox");
    click(checkbox);
    expect(checkbox.checked).toBe(true);
    fill(root, "intermediaryName", "Intermediary Bank");
    fill(root, "intermediaryBIC", "INTENL2A");
    await save(root);
    const intermediary =
      onSave.mock.calls[0]?.[0]?.paymentRouting?.bank?.intermediaryBank;
    expect(intermediary?.name).toBe("Intermediary Bank");
    expect(intermediary?.BIC).toBe("INTENL2A");
    expect(intermediary?.SWIFT).toBe("INTENL2A");
  });

  it("fills chainName, chainId and rpc from the chosen chain preset", async () => {
    const onSave = makeSaver();
    mounted = mountReact(<ProfileEditor profile={null} onSave={onSave} />);
    const root = mounted.container;
    fill(root, "name", "Alice Consulting");
    const network = control(root, "walletChainId");
    expect(network.tagName).toBe("BUTTON");
    expect(network.getAttribute("role")).toBe("combobox");
    await choose(root, "walletChainId", "Base");
    expect(network.textContent).toContain("Base");
    fill(root, "walletAddress", "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    await save(root);
    expect(onSave.mock.calls[0]?.[0]?.paymentRouting?.wallet).toEqual({
      chainName: "Base",
      chainId: "8453",
      rpc: "https://base-mainnet.public.blastapi.io",
      address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
  });

  it("saves the default currency and loads it back", async () => {
    const onSave = makeSaver();
    mounted = mountReact(<ProfileEditor profile={null} onSave={onSave} />);
    const root = mounted.container;
    fill(root, "name", "Alice Consulting");
    const currency = control(root, "currency");
    expect(currency.tagName).toBe("BUTTON");
    expect(currency.getAttribute("role")).toBe("combobox");
    await choose(root, "currency", "EUR");
    expect(currency.textContent).toContain("EUR");
    await save(root);
    expect(onSave.mock.calls[0]?.[0]?.currency).toBe("EUR");

    onSave.mockClear();
    mounted.unmount();
    mounted = mountReact(
      <ProfileEditor
        profile={profileState({ currency: "EUR" })}
        onSave={onSave}
      />,
    );
    expect(control(mounted.container, "currency").textContent).toContain("EUR");
  });

  it("normalises legacy country names to their code and shows the name", async () => {
    for (const legacy of ["UnitedStates", "United States"]) {
      const onSave = makeSaver();
      mounted = mountReact(
        <ProfileEditor
          profile={profileState({
            country: legacy,
            address: null,
            paymentRouting: null,
          })}
          onSave={onSave}
        />,
      );
      const root = mounted.container;
      expect(control(root, "country").textContent).toContain("United States");
      expect(control(root, "stateProvince").tagName).toBe("BUTTON");
      await save(root);
      expect(onSave.mock.calls[0]?.[0]?.country).toBe("US");
      expect(onSave.mock.calls[0]?.[0]?.address?.country).toBe("US");
      mounted.unmount();
      mounted = null;
    }
  });

  it("keeps an unmapped saved country visible so the user can pick", async () => {
    const onSave = makeSaver();
    mounted = mountReact(
      <ProfileEditor
        profile={profileState({
          country: "Atlantis",
          address: null,
          paymentRouting: null,
        })}
        onSave={onSave}
      />,
    );
    const root = mounted.container;
    expect(root.textContent).toContain("Saved value: Atlantis.");
    expect(control(root, "stateProvince").tagName).toBe("INPUT");
    await save(root);
    expect(onSave).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Choose a country.");
  });
});

describe("profile form styling contract", () => {
  const read = (file: string) => readFileSync(resolve(__dirname, file), "utf8");
  const css = read("../../../design-system/private.css");
  const source = read("./ProfileEditor.tsx");
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
  };

  it("gives the select and the country picker a themed panel class", () => {
    expect(source.match(/contentClassName="bp-select-panel"/g)).toHaveLength(1);
    expect(source).toContain("{...PANEL_PROPS}");
    const panel = rule(".bp-select-panel");
    expect(panel).toContain("var(--popover");
    expect(panel).toContain("!important");
    expect(css).not.toContain("bp-profile-popover");
    expect(css).not.toContain("bp-select-content");
    expect(css).toContain(".bp-select-panel .select__list-item");
  });

  it("lays the checkbox row out in one line, beating the label grid", () => {
    const row = rule(".billing .bp-private label.bp-check");
    expect(row).toContain("display: flex");
    expect(row).toContain("align-items: center");
  });

  it("gives the disclosure summary a chevron, a focus target and 44px", () => {
    expect(rule(".bp-details > summary")).toContain("min-height: 44px");
    expect(css).toContain(".bp-details > summary::-webkit-details-marker");
    expect(rule(".bp-details > summary::before")).toContain("border-right");
    expect(css).toContain(".bp-details[open] > summary::before");
  });
});
