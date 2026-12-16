/**
 * Acceptance cases the other end-to-end files do not cover (ticket 25, B5):
 *   - two organizations on one host stay apart;
 *   - a submission whose evidence upload was interrupted stays retryable;
 *   - a submit retried from a second device resumes the first one's claim.
 * The second-device reconnect of a personal drive is a unit test, because it
 * needs no host: editors/billing/private/workspace.test.ts.
 *
 * Skipped unless BILLING_E2E=1. Run it with `node scripts/e2e/run.mjs`. The
 * file creates its own app drives, so it does not depend on the drive the
 * harness prepared or on the order of the other files.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BILLING_WORKSPACE_QUERY,
  billingCommandRequest,
  readBillingResponse,
  type BillingResult,
  type Command,
  type CommandOutput,
  type Member,
  type Workspace,
} from "../../billing/protocol.js";

type Persona =
  | "admin"
  | "alice"
  | "bob"
  | "claire"
  | "rosa"
  | "pat"
  | "fiona"
  | "rex"
  | "olga"
  | "nina";

type RunState = {
  origin: string;
  addresses: Record<Persona, string>;
  tokens: Record<Persona | "stranger" | "forged", string>;
};

type GqlBody = {
  data?: Record<string, unknown> | null;
  errors?: { message?: string }[];
};

const enabled =
  process.env.BILLING_E2E === "1" && !!process.env.BILLING_E2E_STATE;

function invoice(invoiceNo: string, payer: string, quantity = 4) {
  return {
    invoiceNo,
    dateIssued: "2026-12-01",
    dateDue: "2026-12-31",
    currency: "USD",
    notes: "PRIVATE NOTE",
    issuer: {
      name: "Contributor Studio",
      id: { taxId: "T-GAP-1", corpRegId: null },
      address: { streetAddress: "3 Main", city: "Lisbon", country: "PT" },
      contactInfo: { email: "contributor@example.com", tel: null },
      country: "PT",
      paymentRouting: { bank: null, wallet: null },
    },
    payer: { name: payer, country: "US" },
    lineItems: [
      {
        id: "l1",
        description: "Engineering",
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
  } as never;
}

describe.skipIf(!enabled)(
  "Acceptance gaps (real identities, ticket 25)",
  () => {
    let S: RunState;
    let billingEndpoint: string;
    let reactorEndpoint: string;
    let supergraphEndpoint: string;

    async function gql(
      url: string,
      who: Persona,
      query: string,
      variables?: Record<string, unknown>,
    ) {
      const res = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${S.tokens[who]}`,
        },
        body: JSON.stringify({ query, variables }),
      });
      const body = (await res.json().catch(() => ({}))) as GqlBody;
      return { status: res.status, body };
    }

    async function gqlOk<T>(
      url: string,
      who: Persona,
      query: string,
      variables?: Record<string, unknown>,
    ): Promise<T> {
      const { status, body } = await gql(url, who, query, variables);
      if (status !== 200 || body.errors?.length) {
        throw new Error(
          `${who} ${url} HTTP ${status}: ${JSON.stringify(body.errors ?? body).slice(0, 300)}`,
        );
      }
      return body.data as T;
    }

    async function workspace(
      drive: string,
      who: Persona,
    ): Promise<BillingResult<Workspace>> {
      const { status, body } = await gql(
        billingEndpoint,
        who,
        BILLING_WORKSPACE_QUERY,
        { driveId: drive },
      );
      expect(status, `${who} billingWorkspace HTTP`).toBe(200);
      return readBillingResponse<Workspace>(body, "billingWorkspace");
    }

    async function ws(drive: string, who: Persona): Promise<Workspace> {
      const r = await workspace(drive, who);
      if (!r.ok) {
        throw new Error(`${who} workspace: ${r.error.code} ${r.error.message}`);
      }
      return r.data;
    }

    async function command(
      drive: string,
      who: Persona,
      cmd: Command,
    ): Promise<BillingResult<CommandOutput>> {
      const { query, variables, field } = billingCommandRequest(drive, cmd);
      const { status, body } = await gql(
        billingEndpoint,
        who,
        query,
        variables,
      );
      expect(status, `${who} ${cmd.type} HTTP`).toBe(200);
      return readBillingResponse<CommandOutput>(body, field);
    }

    async function ok(
      drive: string,
      who: Persona,
      cmd: Command,
    ): Promise<CommandOutput> {
      const r = await command(drive, who, cmd);
      if (!r.ok) {
        throw new Error(
          `${who} ${cmd.type}: ${r.error.code} ${r.error.message}`,
        );
      }
      return r.data;
    }

    async function refused(drive: string, who: Persona, cmd: Command) {
      const r = await command(drive, who, cmd);
      if (r.ok)
        throw new Error(`${who} ${cmd.type} was accepted, expected a refusal`);
      return r.error;
    }

    /** A new app drive the administrator sets up, with READ for `readers`. */
    async function newOrganization(
      name: string,
      team: (address: Record<Persona, string>) => Member[],
      readers: Persona[],
    ): Promise<string> {
      const created = await gqlOk<{ createEmptyDocument: { id: string } }>(
        reactorEndpoint,
        "admin",
        `mutation { createEmptyDocument(documentType: "powerhouse/document-drive") { id } }`,
      );
      const drive = created.createEmptyDocument.id;
      await gqlOk(
        reactorEndpoint,
        "admin",
        `mutation($id: String!) { setPreferredEditor(documentIdOrSlug: $id, preferredEditor: "billing") { id } }`,
        { id: drive },
      );
      for (const persona of readers) {
        await gqlOk(
          supergraphEndpoint,
          "admin",
          `mutation($d: String!, $u: String!) { grantDocumentPermission(documentIdOrSlug: $d, userAddress: $u, permission: READ) { documentId } }`,
          { d: drive, u: S.addresses[persona] },
        );
      }
      const boot = await ok(drive, "admin", {
        type: "bootstrap",
        name,
        admin: { name: "Operator Admin", address: S.addresses.admin },
      });
      const activated = await ok(drive, "admin", {
        type: "saveDirectory",
        directory: {
          ...boot.workspace.directory!,
          members: team(S.addresses),
          active: true,
        },
      });
      expect(activated.workspace.phase).toBe("active");
      return drive;
    }

    async function reserve(who: Persona, bytes: Buffer, fileName: string) {
      const hash = createHash("sha256").update(bytes).digest("hex");
      const res = await fetch(`${S.origin}/attachments/reservations`, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${S.tokens[who]}`,
        },
        body: JSON.stringify({
          mimeType: "application/pdf",
          fileName,
          clientHash: hash,
          sizeBytes: bytes.length,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        reservationId?: string;
      };
      expect(res.status, `reserve ${fileName}`).toBe(201);
      return {
        ref: `attachment://v1:${hash}`,
        reservationId: body.reservationId!,
      };
    }

    async function upload(who: Persona, reservationId: string, bytes: Buffer) {
      const put = await fetch(
        `${S.origin}/attachments/reservations/${reservationId}`,
        {
          method: "PUT",
          redirect: "error",
          headers: {
            "content-type": "application/pdf",
            authorization: `Bearer ${S.tokens[who]}`,
          },
          body: new Uint8Array(bytes),
        },
      );
      expect(put.status, "upload").toBe(200);
    }

    beforeAll(() => {
      S = JSON.parse(
        readFileSync(process.env.BILLING_E2E_STATE!, "utf8"),
      ) as RunState;
      billingEndpoint = `${S.origin}/graphql/billing-api`;
      reactorEndpoint = `${S.origin}/graphql/r`;
      supergraphEndpoint = `${S.origin}/graphql`;
    });

    // -------------------------------------------------------------------------
    describe("two organizations on one host", () => {
      let driveX: string;
      let driveY: string;
      const subs: Record<string, string> = {};

      beforeAll(async () => {
        // Claire and Bob can read both drives but belong to one organization each.
        driveX = await newOrganization(
          "Org X",
          (a) => [
            { address: a.admin, name: "Operator Admin", roles: ["admin"] },
            { address: a.claire, name: "Claire", roles: ["contributor"] },
            { address: a.rosa, name: "Rosa", roles: ["reviewer"] },
            { address: a.pat, name: "Pat", roles: ["payments"] },
          ],
          ["claire", "rosa", "pat", "bob"],
        );
        driveY = await newOrganization(
          "Org Y",
          (a) => [
            { address: a.admin, name: "Operator Admin", roles: ["admin"] },
            { address: a.bob, name: "Bob", roles: ["contributor"] },
            { address: a.rex, name: "Rex", roles: ["reviewer"] },
            { address: a.olga, name: "Olga", roles: ["payments"] },
          ],
          ["bob", "rex", "olga", "claire"],
        );
      });

      it("gives each organization its own name and directory", async () => {
        expect((await ws(driveX, "claire")).organization?.name).toBe("Org X");
        expect((await ws(driveY, "bob")).organization?.name).toBe("Org Y");
        const dirX = (await ws(driveX, "admin")).directory!;
        const dirY = (await ws(driveY, "admin")).directory!;
        expect(dirX.members.map((m) => m.name).sort()).toEqual([
          "Claire",
          "Operator Admin",
          "Pat",
          "Rosa",
        ]);
        expect(dirY.members.map((m) => m.name).sort()).toEqual([
          "Bob",
          "Olga",
          "Operator Admin",
          "Rex",
        ]);
      });

      it("gives a person who reads both drives a role only where they are a member", async () => {
        const claireInY = await ws(driveY, "claire");
        expect(claireInY.me.roles).toEqual([]);
        expect(claireInY.mine).toEqual([]);
        const bobInX = await ws(driveX, "bob");
        expect(bobInX.me.roles).toEqual([]);
        const claireInX = await ws(driveX, "claire");
        expect(claireInX.me.roles).toEqual(["contributor"]);
      });

      it("accepts the same invoice number in both organizations", async () => {
        const x = await ok(driveX, "claire", {
          type: "submit",
          submissionKey: `gap-iso-x:${randomUUID()}`,
          invoice: invoice("ISO-001", "Org X"),
          evidence: [],
        });
        const y = await ok(driveY, "bob", {
          type: "submit",
          submissionKey: `gap-iso-y:${randomUUID()}`,
          invoice: invoice("ISO-001", "Org Y"),
          evidence: [],
        });
        subs.x = x.submission!.id;
        subs.y = y.submission!.id;
        expect(subs.x).not.toBe(subs.y);
        expect(x.submission!.status).toBe("ISSUED");
        expect(y.submission!.status).toBe("ISSUED");
      });

      it("keeps each organization's queues to its own invoices", async () => {
        expect((await ws(driveX, "rosa")).review.map((r) => r.id)).toEqual([
          subs.x,
        ]);
        expect((await ws(driveY, "rex")).review.map((r) => r.id)).toEqual([
          subs.y,
        ]);
        expect((await ws(driveX, "claire")).mine.map((r) => r.id)).toEqual([
          subs.x,
        ]);
        expect((await ws(driveY, "bob")).mine.map((r) => r.id)).toEqual([
          subs.y,
        ]);
      });

      it("does not open another organization's submission through this drive, even by its id", async () => {
        for (const [drive, who, other] of [
          [driveY, "rex", subs.x],
          [driveX, "rosa", subs.y],
          [driveY, "claire", subs.x],
          [driveX, "bob", subs.y],
        ] as const) {
          const err = await refused(drive, who, {
            type: "getSubmission",
            submissionId: other,
          });
          expect(err.code, `${who} reading ${other} in ${drive}`).toMatch(
            /^(NOT_FOUND|FORBIDDEN)$/,
          );
        }
      });

      it("refuses a decision on one organization's invoice from the other's reviewer", async () => {
        const err = await refused(driveY, "rex", {
          type: "accept",
          submissionId: subs.x,
        });
        expect(err.code).toMatch(/^(NOT_FOUND|FORBIDDEN)$/);
        const err2 = await refused(driveX, "rex", {
          type: "accept",
          submissionId: subs.x,
        });
        expect(err2.code).toBe("FORBIDDEN");
        const unchanged = (
          await ok(driveX, "rosa", {
            type: "getSubmission",
            submissionId: subs.x,
          })
        ).submission!;
        expect(unchanged.status).toBe("ISSUED");
      });

      it("refuses a submission from a member of the other organization only", async () => {
        const err = await refused(driveY, "claire", {
          type: "submit",
          submissionKey: `gap-iso-nonmember:${randomUUID()}`,
          invoice: invoice("ISO-002", "Org Y"),
          evidence: [],
        });
        expect(err.code).toBe("FORBIDDEN");
        expect((await ws(driveY, "rex")).review.map((r) => r.id)).toEqual([
          subs.y,
        ]);
      });

      it("keeps a directory change in one organization out of the other", async () => {
        const before = (await ws(driveY, "admin")).directory!;
        const dirX = (await ws(driveX, "admin")).directory!;
        await ok(driveX, "admin", {
          type: "saveDirectory",
          directory: {
            ...dirX,
            members: [
              ...dirX.members,
              {
                address: S.addresses.nina,
                name: "Nina",
                roles: ["contributor"],
              },
            ],
          },
        });
        const after = (await ws(driveY, "admin")).directory!;
        expect(after).toEqual(before);
        expect((await workspace(driveY, "nina")).ok).toBe(false);
      });
    });

    // -------------------------------------------------------------------------
    describe("an interrupted evidence upload and a second-device retry", () => {
      let drive: string;
      const bytes = Buffer.from(
        `%PDF-1.4\nInterrupted upload evidence ${randomUUID()}\n%%EOF\n`,
      );

      beforeAll(async () => {
        drive = await newOrganization(
          "Org Retry",
          (a) => [
            { address: a.admin, name: "Operator Admin", roles: ["admin"] },
            { address: a.alice, name: "Alice", roles: ["contributor"] },
            {
              address: a.fiona,
              name: "Fiona",
              roles: ["reviewer", "payments"],
            },
          ],
          ["alice", "fiona"],
        );
      });

      it("stays pending while the bytes never arrive, again on each retry, without a second claim", async () => {
        const { ref } = await reserve("alice", bytes, "lost-connection.pdf");
        const key = `gap-retry:${randomUUID()}`;
        const submit = () =>
          command(drive, "alice", {
            type: "submit",
            submissionKey: key,
            invoice: invoice("RETRY-001", "Org Retry"),
            evidence: [
              { ref, kind: "baseInvoice", label: "lost-connection.pdf" },
            ],
          });
        for (let attempt = 0; attempt < 2; attempt++) {
          const r = await submit();
          expect(r.ok, `attempt ${attempt} is not accepted`).toBe(false);
          if (!r.ok) expect(r.error.code).toBe("EVIDENCE_PENDING");
        }
        // Nothing is published: not in the contributor's list, not in review.
        expect((await ws(drive, "alice")).mine).toEqual([]);
        expect((await ws(drive, "fiona")).review).toEqual([]);
        // The same key with other content is still refused, so the claim holds.
        const conflict = await refused(drive, "alice", {
          type: "submit",
          submissionKey: key,
          invoice: invoice("RETRY-001", "Org Retry", 9),
          evidence: [
            { ref, kind: "baseInvoice", label: "lost-connection.pdf" },
          ],
        });
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
      }, 30_000);

      it("lets a second device resume the first device's submission with the same key once the bytes are uploaded", async () => {
        const resumeBytes = Buffer.from(
          `%PDF-1.4\nSecond device evidence ${randomUUID()}\n%%EOF\n`,
        );
        const { ref, reservationId } = await reserve(
          "alice",
          resumeBytes,
          "second-device.pdf",
        );
        const key = `gap-two-device:${randomUUID()}`;
        const cmd = (): Command => ({
          type: "submit",
          submissionKey: key,
          invoice: invoice("RETRY-002", "Org Retry"),
          evidence: [{ ref, kind: "baseInvoice", label: "second-device.pdf" }],
        });
        // Device 1: the response is lost while the upload is still unfinished.
        const first = await command(drive, "alice", cmd());
        expect(first.ok).toBe(false);
        if (!first.ok) expect(first.error.code).toBe("EVIDENCE_PENDING");
        // Device 2 holds the same draft revision, so it sends the same key. The
        // upload finishes, and its retry publishes the one invoice.
        await upload("alice", reservationId, resumeBytes);
        const resumed = await ok(drive, "alice", cmd());
        expect(resumed.submission!.status).toBe("ISSUED");
        const id = resumed.submission!.id;
        // Device 1 retries after it comes back: the same submission, not a copy.
        const again = await ok(drive, "alice", cmd());
        expect(again.duplicate).toBe(true);
        expect(again.submission!.id).toBe(id);
        const mine = (await ws(drive, "alice")).mine.filter(
          (m) => m.invoiceNo === "RETRY-002",
        );
        expect(mine.map((m) => m.id)).toEqual([id]);
      });
    });
  },
);
