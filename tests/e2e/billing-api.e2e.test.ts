/**
 * Billing API end to end, with real identities, over real HTTP (ticket 08).
 *
 * Skipped unless BILLING_E2E=1. Run it with `node scripts/e2e/run.mjs`, which
 * starts the project's Switchboard with the protected `.env`, creates the
 * organization drive as the administrator (the user's `ph access-token`
 * identity), grants READ to the members, and passes the run state (origin,
 * drive, bearers) in BILLING_E2E_STATE.
 *
 * Every assertion goes through the public contract (billing/protocol.ts, the
 * HTTP transport in billing/API.md). Nothing reads storage, so the test stays
 * valid when storage moves (ticket 07).
 *
 * The steps share state and run in order.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BILLING_WORKSPACE_QUERY,
  billingCommandRequest,
  readBillingResponse,
  type BillingResult,
  type Command,
  type CommandOutput,
  type Directory,
  type Member,
  type SubmissionDetail,
  type Workspace,
} from "../../billing/protocol.js";

type Who =
  | "admin"
  | "alice"
  | "bob"
  | "fiona"
  | "rex"
  | "olga"
  | "nina"
  | "stranger"
  | "forged";

type RunState = {
  origin: string;
  driveId: string;
  driveUrl: string;
  addresses: Record<
    "admin" | "alice" | "bob" | "fiona" | "rex" | "olga" | "nina",
    string
  >;
  tokens: Record<Who, string>;
};

type GraphQLBody = {
  data?: Record<string, unknown> | null;
  errors?: unknown[];
};

const enabled =
  process.env.BILLING_E2E === "1" && !!process.env.BILLING_E2E_STATE;

describe.skipIf(!enabled)("Billing API end to end (real identities)", () => {
  let S: RunState;
  let endpoint: string;
  let driveSlugUrl: string | null = null;

  beforeAll(() => {
    S = JSON.parse(
      readFileSync(process.env.BILLING_E2E_STATE!, "utf8"),
    ) as RunState;
  });

  async function post(
    token: string | null,
    query: string,
    variables: Record<string, unknown>,
  ) {
    const res = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await res.json().catch(() => ({}))) as GraphQLBody;
    return { status: res.status, body };
  }

  async function workspace(who: Who): Promise<BillingResult<Workspace>> {
    const { status, body } = await post(
      S.tokens[who],
      BILLING_WORKSPACE_QUERY,
      { driveId: S.driveId },
    );
    expect(status, `${who} billingWorkspace HTTP`).toBe(200);
    return readBillingResponse<Workspace>(body, "billingWorkspace");
  }

  async function ws(who: Who): Promise<Workspace> {
    const r = await workspace(who);
    if (!r.ok)
      throw new Error(
        `${who} billingWorkspace: ${r.error.code} ${r.error.message}`,
      );
    return r.data;
  }

  async function command(
    who: Who,
    cmd: Command,
  ): Promise<BillingResult<CommandOutput>> {
    const { query, variables, field } = billingCommandRequest(S.driveId, cmd);
    const { status, body } = await post(S.tokens[who], query, variables);
    expect(status, `${who} ${cmd.type} HTTP`).toBe(200);
    return readBillingResponse<CommandOutput>(body, field);
  }

  async function ok(who: Who, cmd: Command): Promise<CommandOutput> {
    const r = await command(who, cmd);
    if (!r.ok)
      throw new Error(`${who} ${cmd.type}: ${r.error.code} ${r.error.message}`);
    return r.data;
  }

  async function refused(who: Who, cmd: Command) {
    const r = await command(who, cmd);
    if (r.ok)
      throw new Error(`${who} ${cmd.type} was accepted, expected a refusal`);
    return r.error;
  }

  /**
   * A step that must succeed. A refusal is recorded (expect.soft) and the flow
   * goes on from what the server now holds, read back through the API, so one
   * broken step does not hide what the later ones do.
   */
  async function step(
    who: Who,
    cmd: Command,
    reader: Who = who,
  ): Promise<CommandOutput> {
    const r = await command(who, cmd);
    expect
      .soft(
        r.ok ? "ok" : `${r.error.code}: ${r.error.message}`,
        `${who} ${cmd.type}`,
      )
      .toBe("ok");
    if (r.ok) return r.data;
    const out: CommandOutput = { workspace: await ws(who) };
    if ("submissionId" in cmd) {
      const read = await command(reader, {
        type: "getSubmission",
        submissionId: cmd.submissionId,
      });
      if (read.ok) out.submission = read.data.submission;
    }
    return out;
  }

  /** The directory as the administrator reads it now. */
  async function currentDirectory(): Promise<Directory> {
    return (await ws("admin")).directory!;
  }

  function invoice(
    invoiceNo: string,
    quantity = 10,
    extra: Record<string, unknown> = {},
  ) {
    return {
      invoiceNo,
      dateIssued: "2026-12-01",
      dateDue: "2026-12-31",
      currency: "USD",
      notes: "PRIVATE NOTE: must not be published",
      issuer: {
        name: "Alice Consulting",
        id: { taxId: "T-1", corpRegId: null },
        address: { streetAddress: "1 Main", city: "Lisbon", country: "PT" },
        contactInfo: { email: "alice@example.com", tel: null },
        country: "PT",
        paymentRouting: { bank: null, wallet: null },
      },
      payer: { name: "Acme", country: "US" },
      lineItems: [
        {
          id: "l1",
          description: "Design work",
          quantity,
          currency: "USD",
          taxPercent: 0,
          unitPriceTaxExcl: 500,
          unitPriceTaxIncl: 500,
          totalPriceTaxExcl: 1,
          totalPriceTaxIncl: 1,
          lineItemTag: [],
          receipts: [],
        },
      ],
      ...extra,
    } as never;
  }

  const ids: Record<string, string> = {};
  let directory: Directory;
  const team = (): Member[] => [
    { address: S.addresses.admin, name: "Operator Admin", roles: ["admin"] },
    { address: S.addresses.alice, name: "Alice", roles: ["contributor"] },
    { address: S.addresses.bob, name: "Bob", roles: ["contributor"] },
    {
      address: S.addresses.fiona,
      name: "Fiona",
      roles: ["contributor", "reviewer", "payments"],
    },
    { address: S.addresses.rex, name: "Rex", roles: ["reviewer", "payments"] },
  ];

  // -------------------------------------------------------------------------
  describe("transport and sign-in", () => {
    it("discovers the endpoint from the drive URL (same origin, /graphql/r → /graphql/billing-api)", async () => {
      const res = await fetch(S.driveUrl, {
        redirect: "error",
        headers: { authorization: `Bearer ${S.tokens.alice}` },
      });
      expect(res.status).toBe(200);
      const drive = (await res.json()) as {
        id: string;
        slug?: string;
        graphqlEndpoint: string;
        meta?: { preferredEditor?: string };
      };
      expect(drive.id).toBe(S.driveId);
      expect(drive.meta?.preferredEditor).toBe("billing");
      if (drive.slug) driveSlugUrl = `${S.origin}/d/${drive.slug}`;
      const gql = new URL(drive.graphqlEndpoint);
      expect(gql.origin).toBe(new URL(S.driveUrl).origin);
      expect(gql.pathname).toMatch(/\/r$/);
      endpoint = `${gql.origin}${gql.pathname.replace(/\/r$/, "")}/billing-api`;
    });

    it("refuses anonymous callers: 401 on the API, 404 on drive discovery", async () => {
      const { status } = await post(null, BILLING_WORKSPACE_QUERY, {
        driveId: S.driveId,
      });
      expect(status).toBe(401);
      // BILLING-OPERATOR.md: anonymous GET /d/<drive> answers 404 "Drive not found"
      // (API.md section 1 step 2 says 401; the host does 404).
      expect((await fetch(S.driveUrl)).status).toBe(404);
    });

    it("refuses a malformed bearer, an unknown wallet and a forged delegation with HTTP 401", async () => {
      for (const token of ["not-a-jwt", S.tokens.stranger, S.tokens.forged]) {
        const { status } = await post(token, BILLING_WORKSPACE_QUERY, {
          driveId: S.driveId,
        });
        expect(status).toBe(401);
      }
    });

    it("hides the drive from a signed-in wallet without a drive grant", async () => {
      const res = await fetch(S.driveUrl, {
        headers: { authorization: `Bearer ${S.tokens.nina}` },
      });
      expect(res.status).toBe(404);
      const r = await workspace("nina");
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("FORBIDDEN");
    });
  });

  // -------------------------------------------------------------------------
  describe("bootstrap by the administrator", () => {
    it("shows the unconfigured phase; only the listed operator can bootstrap", async () => {
      const admin = await ws("admin");
      expect(admin.phase).toBe("unconfigured");
      expect(admin.driveId).toBe(S.driveId);
      expect(admin.me).toMatchObject({
        address: S.addresses.admin,
        canBootstrap: true,
        roles: [],
      });
      const alice = await ws("alice");
      expect(alice.phase).toBe("unconfigured");
      expect(alice.me.canBootstrap).toBe(false);
      const e = await refused("alice", {
        type: "bootstrap",
        name: "Hijack",
        admin: { name: "Alice", address: S.addresses.alice },
      });
      expect(e.code).toBe("FORBIDDEN");
      const afterRefusal = await ws("admin");
      expect(afterRefusal.phase).toBe("unconfigured");
      expect(afterRefusal.organization).toBeNull();
    });

    it("bootstraps with the operator as first Billing administrator", async () => {
      const r = await command("admin", {
        type: "bootstrap",
        name: "E2E Organization",
        admin: { name: "Operator Admin", address: S.addresses.admin },
      });
      // Soft: a refusal here is reported, and the flow goes on from the
      // workspace as the server now has it.
      expect
        .soft(r.ok ? "ok" : r.error.code, "first bootstrap on a fresh drive")
        .toBe("ok");
      const after = await ws("admin");
      expect(after.phase).toBe("setup");
      expect(after.me.roles).toEqual(["admin"]);
      expect(after.me.canBootstrap).toBe(false);
      expect(after.organization).toEqual({
        name: "E2E Organization",
        active: false,
      });
      directory = after.directory!;
      expect(directory.members).toEqual([
        {
          address: S.addresses.admin,
          name: "Operator Admin",
          roles: ["admin"],
        },
      ]);
      const again = await refused("admin", {
        type: "bootstrap",
        name: "Again",
        admin: { name: "X", address: S.addresses.admin },
      });
      expect(again.code).toBe("ALREADY_CONFIGURED");
      const unchanged = await ws("admin");
      expect(unchanged.organization).toEqual({
        name: "E2E Organization",
        active: false,
      });
      expect(unchanged.directory).toEqual(directory);
    });
  });

  // -------------------------------------------------------------------------
  describe("directory, roles and activation", () => {
    it("refuses activation while a contributor lacks a different reviewer and payer", async () => {
      directory = await currentDirectory();
      const e = await refused("admin", {
        type: "saveDirectory",
        directory: {
          ...directory,
          members: team().filter((m) => m.name !== "Rex"),
          active: true,
        },
      });
      expect(e.code).toBe("SETUP_INCOMPLETE");
      const unchanged = await ws("admin");
      expect(unchanged.phase).toBe("setup");
      expect(unchanged.directory).toEqual(directory);
    });

    it("saves the team with roles and bumps the revision", async () => {
      directory = await currentDirectory();
      const out = await step("admin", {
        type: "saveDirectory",
        directory: { ...directory, members: team(), active: false },
      });
      expect(out.workspace.directory!.revision).toBe(directory.revision + 1);
      expect(out.workspace.directory!.members).toEqual(team());
      directory = out.workspace.directory!;
    });

    it("refuses a stale revision", async () => {
      directory = await currentDirectory();
      const e = await refused("admin", {
        type: "saveDirectory",
        directory: {
          ...directory,
          revision: directory.revision - 1,
          name: "Stale rename",
        },
      });
      expect(e.code).toBe("STALE_REVISION");
      expect(await currentDirectory()).toEqual(directory);
    });

    it("refuses removing the last administrator", async () => {
      directory = await currentDirectory();
      const e = await refused("admin", {
        type: "saveDirectory",
        directory: { ...directory, members: team().slice(1) },
      });
      expect(e.code).toBe("LAST_ADMIN");
      expect(await currentDirectory()).toEqual(directory);
    });

    it("refuses an administrator dropping their own admin role", async () => {
      directory = await currentDirectory();
      const members = team().map((m) =>
        m.name === "Rex"
          ? { ...m, roles: [...m.roles, "admin" as const] }
          : m.name === "Operator Admin"
            ? { ...m, roles: ["reviewer" as const] }
            : m,
      );
      const e = await refused("admin", {
        type: "saveDirectory",
        directory: { ...directory, members },
      });
      expect(e.code).toBe("SELF_ADMIN_CHANGE");
      expect(await currentDirectory()).toEqual(directory);
    });

    it("refuses directory changes from a non-administrator and hides the directory", async () => {
      const e = await refused("alice", {
        type: "saveDirectory",
        directory: { ...directory, name: "Alice Rename" },
      });
      expect(e.code).toBe("FORBIDDEN");
      expect((await ws("alice")).directory).toBeNull();
      expect(await currentDirectory()).toEqual(directory);
    });

    it("activates; deactivation is refused", async () => {
      directory = await currentDirectory();
      const out = await step("admin", {
        type: "saveDirectory",
        directory: { ...directory, active: true },
      });
      expect(out.workspace.phase).toBe("active");
      directory = await currentDirectory();
      const e = await refused("admin", {
        type: "saveDirectory",
        directory: { ...directory, active: false },
      });
      expect(e.code).toBe("INVALID_INPUT");
      const unchanged = await ws("admin");
      expect(unchanged.phase).toBe("active");
      expect(unchanged.directory).toEqual(directory);
    });

    it("gives every caller their server-side roles", async () => {
      const roles = async (who: Who) => (await ws(who)).me.roles.slice().sort();
      expect(await roles("admin")).toEqual(["admin"]);
      expect(await roles("alice")).toEqual(["contributor"]);
      expect(await roles("bob")).toEqual(["contributor"]);
      expect(await roles("fiona")).toEqual([
        "contributor",
        "payments",
        "reviewer",
      ]);
      expect(await roles("rex")).toEqual(["payments", "reviewer"]);
      const olga = await ws("olga");
      expect(olga.phase).toBe("active");
      expect(olga.me).toMatchObject({
        name: null,
        roles: [],
        canBootstrap: false,
      });
      expect(olga.directory).toBeNull();
      expect([olga.mine, olga.review, olga.payments]).toEqual([[], [], []]);
    });
  });

  // -------------------------------------------------------------------------
  describe("submission, review, payment", () => {
    it("Alice submits; the published copy drops private fields and recomputes totals", async () => {
      const out = await ok("alice", {
        type: "submit",
        submissionKey: "e2e-draft-1:1",
        invoice: invoice("E2E-001"),
        evidence: [],
      });
      const s = out.submission!;
      ids.first = s.id;
      expect(s.status).toBe("ISSUED");
      expect(s.contributor).toEqual({
        address: S.addresses.alice,
        name: "Alice",
      });
      expect(s.total).toBe(5000);
      expect(s.invoice.totalPriceTaxIncl).toBe(5000);
      expect(JSON.stringify(s)).not.toContain("PRIVATE NOTE");
      expect(out.duplicate ?? false).toBe(false);
      expect((await ws("alice")).mine.map((m) => m.id)).toEqual([s.id]);
    });

    it("a retry with the same key is idempotent; other content under that key conflicts", async () => {
      const again = await ok("alice", {
        type: "submit",
        submissionKey: "e2e-draft-1:1",
        invoice: invoice("E2E-001"),
        evidence: [],
      });
      expect(again.duplicate).toBe(true);
      expect(again.submission!.id).toBe(ids.first);
      const e = await refused("alice", {
        type: "submit",
        submissionKey: "e2e-draft-1:1",
        invoice: invoice("E2E-001", 11),
        evidence: [],
      });
      expect(e.code).toBe("IDEMPOTENCY_CONFLICT");
      const unchanged = (
        await ok("alice", { type: "getSubmission", submissionId: ids.first })
      ).submission!;
      expect(unchanged.total).toBe(5000);
      expect(unchanged.status).toBe("ISSUED");
      expect((await ws("alice")).mine.map((m) => m.id)).toEqual([ids.first]);
    });

    it("Bob cannot see Alice's submission", async () => {
      const bob = await ws("bob");
      expect([bob.mine, bob.review, bob.payments]).toEqual([[], [], []]);
      expect(
        (
          await refused("bob", {
            type: "getSubmission",
            submissionId: ids.first,
          })
        ).code,
      ).toBe("NOT_FOUND");
      expect(
        (await refused("bob", { type: "accept", submissionId: ids.first }))
          .code,
      ).toMatch(/^(NOT_FOUND|FORBIDDEN)$/);
      expect(
        (await ok("alice", { type: "getSubmission", submissionId: ids.first }))
          .submission!.status,
      ).toBe("ISSUED");
    });

    it("the administrator role alone reads no invoices", async () => {
      const admin = await ws("admin");
      expect([admin.mine, admin.review, admin.payments]).toEqual([[], [], []]);
      expect(
        (
          await refused("admin", {
            type: "getSubmission",
            submissionId: ids.first,
          })
        ).code,
      ).toBe("NOT_FOUND");
      expect(
        (await refused("admin", { type: "accept", submissionId: ids.first }))
          .code,
      ).toMatch(/^(NOT_FOUND|FORBIDDEN)$/);
      expect(
        (await ok("alice", { type: "getSubmission", submissionId: ids.first }))
          .submission!.status,
      ).toBe("ISSUED");
    });

    it("a non-member with drive access can neither read nor submit", async () => {
      expect(
        (
          await refused("olga", {
            type: "getSubmission",
            submissionId: ids.first,
          })
        ).code,
      ).toMatch(/^(NOT_FOUND|FORBIDDEN)$/);
      const e = await refused("olga", {
        type: "submit",
        submissionKey: "olga:1",
        invoice: invoice("OLGA-1"),
        evidence: [],
      });
      expect(e.code).toBe("FORBIDDEN");
      expect(
        (await ws("fiona")).review.some((r) => r.invoiceNo === "OLGA-1"),
      ).toBe(false);
    });

    it("Alice cannot review her own submission", async () => {
      expect(
        (await refused("alice", { type: "accept", submissionId: ids.first }))
          .code,
      ).toMatch(/^(FORBIDDEN|SELF_ACTION)$/);
      expect(
        (await ok("alice", { type: "getSubmission", submissionId: ids.first }))
          .submission!.status,
      ).toBe("ISSUED");
    });

    it("finance reviews and rejects with a reason (not final)", async () => {
      const fiona = await ws("fiona");
      const row = fiona.review.find((r) => r.id === ids.first);
      expect(row).toBeDefined();
      expect(row!.can).toEqual(expect.arrayContaining(["accept", "reject"]));
      const detail = (
        await ok("fiona", { type: "getSubmission", submissionId: ids.first })
      ).submission!;
      expect(detail.invoice.lineItems).toHaveLength(1);
      const out = await step(
        "fiona",
        {
          type: "reject",
          submissionId: ids.first,
          reason: "Quantity should be 8 hours, not 10.",
          final: false,
        },
        "alice",
      );
      expect(out.submission!.status).toBe("REJECTED");
      // The returner is named so the contributor's draft can show who
      // returned it (ticket 21).
      expect(out.submission!.rejection).toEqual({
        reason: "Quantity should be 8 hours, not 10.",
        final: false,
        by: S.addresses.fiona.toLowerCase(),
        byName: "Fiona",
      });
      expect((await ws("fiona")).review.some((r) => r.id === ids.first)).toBe(
        false,
      );
    });

    it("Alice sees the reason; the number comes back only as the replacement", async () => {
      const mine = (await ws("alice")).mine.find((m) => m.id === ids.first)!;
      expect(mine.status).toBe("REJECTED");
      expect(mine.rejection?.reason).toContain("8 hours");
      const fresh = await refused("alice", {
        type: "submit",
        submissionKey: "e2e-draft-1:2",
        invoice: invoice("E2E-001", 8),
        evidence: [],
      });
      expect(fresh.code).toBe("DUPLICATE_INVOICE");
      expect((await ws("alice")).mine.map((m) => m.id)).toEqual([ids.first]);
      const out = await step("alice", {
        type: "submit",
        submissionKey: "e2e-draft-1:2",
        invoice: invoice("E2E-001", 8),
        evidence: [],
        replaces: ids.first,
        changeNote: "8 hours instead of 10",
      });
      ids.second = out.submission?.id ?? "";
      expect(out.submission?.replaces).toBe(ids.first);
      expect(out.submission!.total).toBe(4000);
      const first = (await ws("alice")).mine.find((m) => m.id === ids.first)!;
      expect(first.replacedBy).toBe(ids.second);
      const twice = await refused("alice", {
        type: "submit",
        submissionKey: "e2e-draft-1:3",
        invoice: invoice("E2E-001", 8),
        evidence: [],
        replaces: ids.first,
      });
      expect(twice.code).not.toBe("UNAVAILABLE");
      const mineAfter = (await ws("alice")).mine;
      expect(mineAfter.map((m) => m.id)).toEqual([ids.second, ids.first]);
      expect(mineAfter.find((m) => m.id === ids.first)?.replacedBy).toBe(
        ids.second,
      );
    });

    it("finance accepts the correction", async () => {
      if (!ids.second) {
        // The replacement was refused (reported above). Go on with a fresh
        // invoice so the payment steps are still exercised.
        const fresh = await ok("alice", {
          type: "submit",
          submissionKey: "e2e-draft-2:1",
          invoice: invoice("E2E-002", 8),
          evidence: [],
        });
        ids.second = fresh.submission!.id;
      }
      const out = await step("fiona", {
        type: "accept",
        submissionId: ids.second,
      });
      expect(out.submission!.status).toBe("ACCEPTED");
      expect(out.submission!.payAfter).not.toBeNull();
      const fiona = await ws("fiona");
      expect(fiona.review.some((r) => r.id === ids.second)).toBe(false);
      expect(fiona.payments.find((r) => r.id === ids.second)?.can).toContain(
        "schedulePayment",
      );
    });

    let paymentId = "";
    it("finance schedules an external payment", async () => {
      const out = await step("fiona", {
        type: "schedulePayment",
        submissionId: ids.second,
        processorRef: "manual-batch-42",
      });
      expect(out.submission!.status).toBe("PAYMENTSCHEDULED");
      const payment = out.submission!.payments.at(-1)!;
      expect(payment.processorRef).toBe("manual-batch-42");
      paymentId = payment.id;
    });

    it("Alice cannot record her own payment; another payment operator records it", async () => {
      expect(
        (
          await refused("alice", {
            type: "recordPayment",
            submissionId: ids.second,
            paymentId,
            txRef: "0xself",
          })
        ).code,
      ).toMatch(/^(FORBIDDEN|SELF_ACTION)$/);
      const beforeRecord = (
        await ok("rex", { type: "getSubmission", submissionId: ids.second })
      ).submission!;
      expect(beforeRecord.status).toBe("PAYMENTSCHEDULED");
      expect(
        beforeRecord.payments.find((p) => p.id === paymentId)?.txnRef,
      ).toBeNull();
      const out = await step("rex", {
        type: "recordPayment",
        submissionId: ids.second,
        paymentId,
        txRef: "0x" + "ab".repeat(32),
        timestamp: "2026-12-15T10:00:00.000Z",
      });
      expect(out.submission!.status).toBe("PAYMENTSENT");
      expect(
        out.submission!.payments.find((p) => p.id === paymentId)?.txnRef,
      ).toBe("0x" + "ab".repeat(32));
    });

    it("Alice confirms receipt of the exact total", async () => {
      const wrong = await refused("alice", {
        type: "confirmReceipt",
        submissionId: ids.second,
        paymentId,
        amount: 3999,
      });
      expect(wrong).toMatchObject({ code: "INVALID_INPUT", field: "amount" });
      const stillUnconfirmed = (
        await ok("alice", { type: "getSubmission", submissionId: ids.second })
      ).submission!;
      expect(stillUnconfirmed.status).toBe("PAYMENTSENT");
      expect(
        stillUnconfirmed.payments.find((p) => p.id === paymentId)?.confirmed,
      ).toBe(false);
      const out = await step("alice", {
        type: "confirmReceipt",
        submissionId: ids.second,
        paymentId,
        amount: 4000,
      });
      const s: SubmissionDetail = out.submission!;
      expect(s.payments.find((p) => p.id === paymentId)?.confirmed).toBe(true);
      expect(s.history.map((h) => h.action)).toEqual([
        "SUBMITTED",
        "ACCEPTED",
        "PAYMENT_SCHEDULED",
        "PAYMENT_RECORDED",
        "RECEIPT_CONFIRMED",
      ]);
      expect(s.history.map((h) => h.actor)).toEqual([
        S.addresses.alice,
        S.addresses.fiona,
        S.addresses.fiona,
        S.addresses.rex,
        S.addresses.alice,
      ]);
    });

    it("both payers keep the paid invoice under Paid; nobody else gains it (ADR 0017)", async () => {
      for (const who of ["fiona", "rex"] as const) {
        const payer = await ws(who);
        expect(
          payer.payments.some((r) => r.id === ids.second),
          who,
        ).toBe(false);
        const row = payer.paid?.find((r) => r.id === ids.second);
        expect(row?.status, who).toBe("PAYMENTRECEIVED");
        expect(row?.paidAt, who).toEqual(expect.any(String));
        expect(row?.can, who).toEqual([]);
        expect(
          (await ok(who, { type: "getSubmission", submissionId: ids.second }))
            .submission!.status,
          who,
        ).toBe("PAYMENTRECEIVED");
      }
      for (const who of ["alice", "bob", "admin"] as const) {
        expect((await ws(who)).paid ?? [], who).toEqual([]);
      }
    });

    it("Bob still sees nothing of Alice's", async () => {
      const bob = await ws("bob");
      expect([bob.mine, bob.review, bob.payments]).toEqual([[], [], []]);
      for (const id of [ids.first, ids.second]) {
        expect(
          (await refused("bob", { type: "getSubmission", submissionId: id }))
            .code,
        ).toBe("NOT_FOUND");
      }
    });
  });

  // -------------------------------------------------------------------------
  describe("nobody approves or pays their own invoice", () => {
    it("Fiona's own invoice goes to Rex, not to her own review queue", async () => {
      const out = await ok("fiona", {
        type: "submit",
        submissionKey: "fiona-draft:1",
        invoice: invoice("FIONA-001", 2, {
          issuer: { name: "Fiona Ltd", country: "US" },
        }),
        evidence: [],
      });
      ids.fiona = out.submission!.id;
      expect((await ws("fiona")).review.some((r) => r.id === ids.fiona)).toBe(
        false,
      );
      expect((await ws("rex")).review.some((r) => r.id === ids.fiona)).toBe(
        true,
      );
    });

    it("refuses self-approval", async () => {
      const e = await refused("fiona", {
        type: "accept",
        submissionId: ids.fiona,
      });
      expect(e.code).toBe("SELF_ACTION");
      expect(
        (await ok("rex", { type: "getSubmission", submissionId: ids.fiona }))
          .submission!.status,
      ).toBe("ISSUED");
    });

    it("refuses self-payment after another reviewer accepts", async () => {
      await step("rex", { type: "accept", submissionId: ids.fiona });
      const e = await refused("fiona", {
        type: "schedulePayment",
        submissionId: ids.fiona,
        processorRef: "self",
      });
      expect(e.code).toBe("SELF_ACTION");
      const beforeSchedule = (
        await ok("rex", { type: "getSubmission", submissionId: ids.fiona })
      ).submission!;
      expect(beforeSchedule.status).toBe("ACCEPTED");
      expect(beforeSchedule.payments).toEqual([]);
      const out = await step("rex", {
        type: "schedulePayment",
        submissionId: ids.fiona,
        processorRef: "rex-1",
      });
      expect(out.submission!.status).toBe("PAYMENTSCHEDULED");
    });
  });

  // -------------------------------------------------------------------------
  describe("automatic app-drive READ for members (ADR 0014)", () => {
    const driveUrls = () =>
      driveSlugUrl && driveSlugUrl !== S.driveUrl
        ? [S.driveUrl, driveSlugUrl]
        : [S.driveUrl];

    it("grants app-drive READ when an admin adds a contributor with no operator grant", async () => {
      for (const url of driveUrls()) {
        const before = await fetch(url, {
          redirect: "error",
          headers: { authorization: `Bearer ${S.tokens.nina}` },
        });
        expect(before.status, `before add GET ${url}`).toBe(404);
      }
      const beforeWs = await workspace("nina");
      expect(beforeWs.ok).toBe(false);
      if (!beforeWs.ok) expect(beforeWs.error.code).toBe("FORBIDDEN");

      directory = await currentDirectory();
      const added = await step("admin", {
        type: "saveDirectory",
        directory: {
          ...directory,
          members: [
            ...directory.members,
            {
              address: S.addresses.nina,
              name: "Nina",
              roles: ["contributor"],
            },
          ],
        },
      });
      directory = added.workspace.directory!;

      for (const url of driveUrls()) {
        const res = await fetch(url, {
          redirect: "error",
          headers: { authorization: `Bearer ${S.tokens.nina}` },
        });
        expect(res.status, `after add GET ${url}`).toBe(200);
        const drive = (await res.json()) as { id: string };
        expect(drive.id).toBe(S.driveId);
      }

      const ninaWs = await ws("nina");
      expect(ninaWs.phase).toBe("active");
      expect(ninaWs.me.roles).toEqual(["contributor"]);

      const submitted = await ok("nina", {
        type: "submit",
        submissionKey: "nina-draft:1",
        invoice: invoice("NINA-001", 3, {
          issuer: { name: "Nina Studio", country: "US" },
        }),
        evidence: [],
      });
      ids.nina = submitted.submission!.id;
      expect(submitted.submission!.status).toBe("ISSUED");
    });

    it("revokes app-drive READ on removal (404 again) while keeping ADR 0008 former-member access", async () => {
      directory = await currentDirectory();
      const removed = await step("admin", {
        type: "saveDirectory",
        directory: {
          ...directory,
          members: directory.members.filter(
            (m) => m.address.toLowerCase() !== S.addresses.nina.toLowerCase(),
          ),
        },
      });
      directory = removed.workspace.directory!;

      for (const url of driveUrls()) {
        const after = await fetch(url, {
          redirect: "error",
          headers: { authorization: `Bearer ${S.tokens.nina}` },
        });
        expect(after.status, `after removal GET ${url}`).toBe(404);
      }

      const submitAgain = await refused("nina", {
        type: "submit",
        submissionKey: "nina-draft:2",
        invoice: invoice("NINA-002", 1, {
          issuer: { name: "Nina Studio", country: "US" },
        }),
        evidence: [],
      });
      expect(submitAgain.code).toBe("FORBIDDEN");

      // ADR 0008: former member still reaches her own published invoice via canonical driveId.
      const former = await ws("nina");
      expect(former.me.former).toBe(true);
      expect(former.mine.map((s) => s.id)).toEqual([ids.nina]);
      expect(
        (await ok("nina", { type: "getSubmission", submissionId: ids.nina }))
          .submission!.invoiceNo,
      ).toBe("NINA-001");
    });
  });
});
