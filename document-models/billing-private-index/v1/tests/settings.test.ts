import { describe, expect, it } from "vitest";
import {
  AT,
  LATER,
  PERSONAL,
  actions,
  apply,
  deviceIndex,
  lastOperation,
  utils,
} from "./fixtures.js";

describe("Billing Private Index v1 settings", () => {
  it("connects a personal drive and sends new drafts there", () => {
    const document = apply(
      deviceIndex(),
      actions.connectPersonalDrive(PERSONAL),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global).toMatchObject({
      personalDrive: PERSONAL,
      destination: "PERSONAL",
      settingsUpdatedAt: AT,
    });
  });

  it("switches new drafts between the device and the personal drive", () => {
    let document = apply(
      deviceIndex(),
      actions.connectPersonalDrive(PERSONAL),
      actions.setDraftDestination({ destination: "DEVICE", at: LATER }),
    );
    expect(document.state.global.destination).toBe("DEVICE");
    expect(document.state.global.personalDrive).toStrictEqual(PERSONAL);
    expect(document.state.global.settingsUpdatedAt).toBe(LATER);
    document = apply(
      document,
      actions.setDraftDestination({ destination: "PERSONAL", at: LATER }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global.destination).toBe("PERSONAL");
  });

  it("disconnects: forgets the drive and sends new drafts to the device", () => {
    const document = apply(
      deviceIndex(),
      actions.connectPersonalDrive(PERSONAL),
      actions.disconnectPersonalDrive({ at: LATER }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global).toMatchObject({
      personalDrive: null,
      destination: "DEVICE",
      settingsUpdatedAt: LATER,
    });
  });

  it("refuses the personal destination without a personal drive", () => {
    const document = apply(
      deviceIndex(),
      actions.setDraftDestination({ destination: "PERSONAL", at: AT }),
    );
    expect(lastOperation(document)?.errorCode).toBe("NO_PERSONAL_DRIVE");
    expect(lastOperation(document)?.error).toMatch(/^NO_PERSONAL_DRIVE: /);
    expect(document.state.global.destination).toBe("DEVICE");
  });

  it.each([
    ["driveId", { driveId: " " }],
    ["origin", { origin: "http://alice.example" }],
    ["origin", { origin: "https://alice.example/path" }],
    ["graphqlEndpoint", { graphqlEndpoint: "https://org.example/graphql" }],
    ["url", { url: "https://org.example/d/personal-drive" }],
  ] as const)(
    "refuses a personal drive whose %s is not on one https host",
    (field, overrides) => {
      const document = apply(
        deviceIndex(),
        actions.connectPersonalDrive({ ...PERSONAL, ...overrides }),
      );
      expect(lastOperation(document)?.errorCode).toBe("INVALID_INPUT");
      expect(lastOperation(document)?.error).toMatch(
        new RegExp(`^INVALID_INPUT \\[${field}\\]: `),
      );
      expect(document.state.global.personalDrive).toBeNull();
      expect(document.state.global.destination).toBe("DEVICE");
    },
  );

  it("refuses settings before the index is initialized", () => {
    const document = apply(
      utils.createDocument(),
      actions.disconnectPersonalDrive({ at: AT }),
    );
    expect(lastOperation(document)?.errorCode).toBe("NOT_INITIALIZED");
    expect(lastOperation(document)?.error).toMatch(/^NOT_INITIALIZED: /);
  });
});
