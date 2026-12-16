/**
 * Organization billing details (ADR 0022): admin-only writes, member-only
 * reads (former members and non-members get null), field validation, and
 * directory history entries.
 */
import { describe, expect, it } from "vitest";
import type { OrganizationBillingDetails } from "../../../billing/protocol.js";
import {
  ADMIN,
  ALICE,
  BOB,
  OPERATOR,
  PAYER,
  REVIEWER,
  TEAM,
  activeTeam,
  advance,
  code,
  ok,
  setup,
  submitCommand,
} from "./harness.js";

type Team = Awaited<ReturnType<typeof activeTeam>>;

const ACME_DETAILS: OrganizationBillingDetails = {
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

async function revisionOf(t: Team) {
  return ok(await t.workspace(ADMIN)).directory!.revision;
}

async function setBillingDetails(
  t: Team,
  billingDetails: unknown,
  who = ADMIN,
  revision?: number,
) {
  return t.command(who, {
    type: "setBillingDetails",
    revision: revision ?? (await revisionOf(t)),
    billingDetails,
  });
}

describe("organization billing details (billing-api)", () => {
  it("starts null and answers INVALID_STATE before setup", async () => {
    const t = setup();
    expect(ok(await t.workspace(OPERATOR)).billingDetails).toBeNull();
    expect(
      code(
        await t.command(OPERATOR, {
          type: "setBillingDetails",
          revision: 0,
          billingDetails: ACME_DETAILS,
        }),
      ),
    ).toBe("INVALID_STATE");
  });

  it("lets an administrator set billing details and returns them to every member only", async () => {
    const t = await activeTeam();
    for (const who of [ADMIN, ALICE, REVIEWER, PAYER]) {
      expect(ok(await t.workspace(who)).billingDetails).toBeNull();
    }
    expect(ok(await t.workspace(ADMIN)).can).toContain("setBillingDetails");
    for (const who of [ALICE, REVIEWER, PAYER, OPERATOR]) {
      expect(ok(await t.workspace(who)).can).not.toContain("setBillingDetails");
    }

    const beforeRev = await revisionOf(t);
    const out = ok(
      await setBillingDetails(t, {
        ...ACME_DETAILS,
        legalName: "  Acme Foundation AG  ",
        email: " billing@acme.example ",
      }),
    );
    expect(out.workspace.billingDetails).toEqual(ACME_DETAILS);
    expect(out.workspace.directory!.revision).toBe(beforeRev + 1);

    // Every current member reads them.
    for (const who of [ADMIN, ALICE, REVIEWER, PAYER]) {
      expect(ok(await t.workspace(who)).billingDetails).toEqual(ACME_DETAILS);
    }

    // A non-member (host operator) must not receive them.
    expect(ok(await t.workspace(OPERATOR)).billingDetails).toBeNull();

    // A former member (removed contributor with a published submission) must not receive them.
    // Removing ALICE from the directory also revokes her app-drive READ (ADR 0014),
    // so she enters via the restricted former-member path.
    ok(await t.command(ALICE, submitCommand("INV-37-1")));
    const rev = await revisionOf(t);
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          members: TEAM.filter((m) => m.address !== ALICE),
          active: true,
          revision: rev,
        },
      }),
    );
    const formerWs = ok(await t.workspace(ALICE));
    expect(formerWs.me.former).toBe(true);
    expect(formerWs.billingDetails).toBeNull();
    expect(code(await setBillingDetails(t, ACME_DETAILS, ALICE, rev + 1))).toBe(
      "FORBIDDEN",
    );

    // A stranger with no membership and no submissions is refused the workspace altogether.
    const STRANGER = `0x${"f".repeat(40)}`;
    expect(code(await t.workspace(STRANGER))).toBe("FORBIDDEN");
  });

  it("refuses non-administrators (members, non-members, and former members)", async () => {
    const t = await activeTeam();
    const rev = await revisionOf(t);
    for (const who of [ALICE, BOB, REVIEWER, PAYER, OPERATOR]) {
      const result = await setBillingDetails(t, ACME_DETAILS, who, rev);
      expect(code(result)).toBe("FORBIDDEN");
    }
    expect(ok(await t.workspace(ADMIN)).billingDetails).toBeNull();
  });

  it("refuses a stale revision", async () => {
    const t = await activeTeam();
    const rev = await revisionOf(t);
    ok(await setBillingDetails(t, ACME_DETAILS, ADMIN, rev));
    const stale = await setBillingDetails(
      t,
      { ...ACME_DETAILS, legalName: "Stale Name" },
      ADMIN,
      rev,
    );
    expect(code(stale)).toBe("STALE_REVISION");
    expect(ok(await t.workspace(ADMIN)).billingDetails?.legalName).toBe(
      "Acme Foundation AG",
    );
  });

  it("validates fields, rejects unknown two-letter country codes, and normalizes empty values", async () => {
    const t = await activeTeam();

    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ["billingDetails.legalName", { ...ACME_DETAILS, legalName: "   " }],
      [
        "billingDetails.legalName",
        { ...ACME_DETAILS, legalName: "a".repeat(201) },
      ],
      ["billingDetails.taxId", { ...ACME_DETAILS, taxId: "a".repeat(81) }],
      [
        "billingDetails.corpRegId",
        { ...ACME_DETAILS, corpRegId: "a".repeat(81) },
      ],
      [
        "billingDetails.address.country",
        {
          ...ACME_DETAILS,
          address: { ...ACME_DETAILS.address, country: "ZZ" },
        },
      ],
      [
        "billingDetails.address.country",
        {
          ...ACME_DETAILS,
          address: { ...ACME_DETAILS.address, country: "Switzerland" },
        },
      ],
      [
        "billingDetails.address.country",
        {
          ...ACME_DETAILS,
          address: { ...ACME_DETAILS.address, country: "ch" },
        },
      ],
      ["billingDetails.email", { ...ACME_DETAILS, email: "a".repeat(255) }],
      ["billingDetails.email", { ...ACME_DETAILS, email: "billing" }],
      ["billingDetails.legalName", { ...ACME_DETAILS, legalName: 42 }],
      ["billingDetails.tel", { ...ACME_DETAILS, tel: "a".repeat(41) }],
    ];

    for (const [expectedField, payload] of invalidCases) {
      const result = await setBillingDetails(t, payload);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_INPUT");
        expect(result.error.field).toBe(expectedField);
      }
    }

    // Blank optional fields and empty address normalize to null.
    const saved = ok(
      await setBillingDetails(t, {
        legalName: "  Minimal Org  ",
        taxId: " ",
        corpRegId: "",
        address: {
          streetAddress: "",
          extendedAddress: " ",
          city: "",
          stateProvince: "",
          postalCode: "",
          country: "",
        },
        email: " ",
        tel: "",
      }),
    );
    expect(saved.workspace.billingDetails).toEqual({
      legalName: "Minimal Org",
      taxId: null,
      corpRegId: null,
      address: null,
      email: null,
      tel: null,
    });
  });

  it("records billing details changes in directoryHistory and skips no-op saves", async () => {
    const t = await activeTeam();
    advance(60_000);
    ok(await setBillingDetails(t, ACME_DETAILS));

    advance(60_000);
    ok(
      await setBillingDetails(t, {
        ...ACME_DETAILS,
        email: "ap@acme.example",
        tel: null,
      }),
    );

    // No-op save changes nothing, so no history entry is added.
    advance(60_000);
    ok(
      await setBillingDetails(t, {
        ...ACME_DETAILS,
        email: "ap@acme.example",
        tel: null,
      }),
    );

    const hist = ok(await t.command(ADMIN, { type: "directoryHistory" }));
    const entries = hist.directoryHistory!.entries;

    expect(entries[0].actor).toBe(ADMIN);
    expect(entries[0].changes).toEqual([
      {
        kind: "billingDetailsUpdated",
        fields: ["email", "tel"],
      },
    ]);

    expect(entries[1].actor).toBe(ADMIN);
    expect(entries[1].changes).toEqual([
      {
        kind: "billingDetailsUpdated",
        fields: [
          "legalName",
          "taxId",
          "corpRegId",
          "address.streetAddress",
          "address.extendedAddress",
          "address.city",
          "address.stateProvince",
          "address.postalCode",
          "address.country",
          "email",
          "tel",
        ],
      },
    ]);
  });
});
