/**
 * Document-backed access boundary end to end, with real identities, over real
 * HTTP (ticket 07j).
 *
 * Skipped unless BILLING_E2E=1. Run via `BILLING_E2E_ADMIN=generated node
 * scripts/e2e/run.mjs` (or `node scripts/e2e/run.mjs` for the real-operator
 * acceptance run).
 *
 * Proves the boundary on every Switchboard surface, not only billing-api:
 *   - Forged `billing/workspace` documents (via `/graphql/r` and sync push)
 *     are ignored before and after bootstrap (A12, ADR 0011).
 *   - Billing API flows with real uploaded evidence, pending-evidence resume
 *     (`EVIDENCE_PENDING`), return, resubmit, accept, schedule, record, confirm.
 *   - Generic GraphQL `/graphql/r` reads (`document`, `findDocuments`,
 *     `documentOperations`) and writes (`mutateDocument`, `execute`) across
 *     contributor, reviewer, payer, non-operator admin, non-member, no-grant
 *     and anonymous callers.
 *   - Ledger protection: `GET /d/<ledger>` 404 for every member, sync
 *     `touchChannel`/`pushSyncEnvelopes` refused for the ledger collection and
 *     for Alice's own invoice (V2), and `transferDocumentOwnership` /
 *     permission mutations refused on ledger documents (V3).
 *   - Attachment downloads through `documentId` and cross-contributor ref
 *     reuse refusal.
 *
 * Every refused case also reads state back as an authorised identity to assert
 * nothing changed.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { editStatus } from "@powerhousedao/invoice/document-models/invoice";
import { DriveCollectionId } from "@powerhousedao/reactor";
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
import { BillingWorkspace } from "../../document-models/billing-workspace/index.js";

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

type Who = Persona | "stranger" | "forged";

type RunState = {
  origin: string;
  driveId: string;
  driveUrl: string;
  addresses: Record<Persona, string>;
  tokens: Record<Who, string>;
};

type GqlError = {
  message?: string;
  extensions?: { code?: string; [k: string]: unknown };
};

type GqlResponse<T = Record<string, unknown>> = {
  status: number;
  body: { data?: T | null; errors?: GqlError[] };
};

type ReactorDoc = {
  id: string;
  name?: string;
  documentType: string;
  state: { global?: Record<string, unknown> };
  revisionsList: { scope: string; revision: number }[];
};

const enabled =
  process.env.BILLING_E2E === "1" && !!process.env.BILLING_E2E_STATE;

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function globalRevision(doc: ReactorDoc): number {
  return doc.revisionsList.find((r) => r.scope === "global")?.revision ?? 0;
}

function errorText(errors: GqlError[] | undefined): string {
  return (errors ?? [])
    .map((e) => `${e.extensions?.code ?? ""} ${e.message ?? ""}`)
    .join("; ");
}

function expectForbiddenGql(res: GqlResponse, label: string) {
  expect(res.status, `${label} HTTP`).toBe(200);
  expect(res.body.errors?.length ?? 0, `${label} errors`).toBeGreaterThan(0);
  expect(errorText(res.body.errors), `${label} forbidden message`).toMatch(
    /FORBIDDEN|Forbidden|not authorized|permission|access denied/i,
  );
}

describe.skipIf(!enabled)(
  "Document-backed exposure boundaries (real identities, 07j)",
  () => {
    let S: RunState;
    let exposureDriveId: string;
    let billingEndpoint: string;
    let reactorEndpoint: string;
    let supergraphEndpoint: string;

    let workspaceDocumentId: string;
    let ledgerDriveId: string;

    async function gql<T = Record<string, unknown>>(
      url: string,
      token: string | null,
      query: string,
      variables?: Record<string, unknown>,
    ): Promise<GqlResponse<T>> {
      const res = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify({ query, variables }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        data?: T | null;
        errors?: GqlError[];
      };
      return { status: res.status, body };
    }

    async function gqlOk<T = Record<string, unknown>>(
      url: string,
      who: Who,
      query: string,
      variables?: Record<string, unknown>,
    ): Promise<T> {
      const { status, body } = await gql<T>(
        url,
        S.tokens[who],
        query,
        variables,
      );
      if (status !== 200 || body.errors?.length) {
        throw new Error(
          `${who} ${url} HTTP ${status}: ${JSON.stringify(body.errors ?? body).slice(0, 400)}`,
        );
      }
      return body.data as T;
    }

    async function billingWorkspace(
      who: Who,
    ): Promise<BillingResult<Workspace>> {
      const { status, body } = await gql(
        billingEndpoint,
        S.tokens[who],
        BILLING_WORKSPACE_QUERY,
        { driveId: exposureDriveId },
      );
      expect(status, `${who} billingWorkspace HTTP`).toBe(200);
      return readBillingResponse<Workspace>(body, "billingWorkspace");
    }

    async function ws(who: Who): Promise<Workspace> {
      const r = await billingWorkspace(who);
      if (!r.ok) {
        throw new Error(
          `${who} billingWorkspace: ${r.error.code} ${r.error.message}`,
        );
      }
      return r.data;
    }

    async function command(
      who: Who,
      cmd: Command,
    ): Promise<BillingResult<CommandOutput>> {
      const { query, variables, field } = billingCommandRequest(
        exposureDriveId,
        cmd,
      );
      const { status, body } = await gql(
        billingEndpoint,
        S.tokens[who],
        query,
        variables,
      );
      expect(status, `${who} ${cmd.type} HTTP`).toBe(200);
      return readBillingResponse<CommandOutput>(body, field);
    }

    async function ok(who: Who, cmd: Command): Promise<CommandOutput> {
      const r = await command(who, cmd);
      if (!r.ok) {
        throw new Error(
          `${who} ${cmd.type}: ${r.error.code} ${r.error.message}`,
        );
      }
      return r.data;
    }

    async function refused(who: Who, cmd: Command) {
      const r = await command(who, cmd);
      if (r.ok) {
        throw new Error(`${who} ${cmd.type} was accepted, expected a refusal`);
      }
      return r.error;
    }

    const READ_DOC_QUERY = /* GraphQL */ `
      query ReadDoc($id: String!) {
        document(idOrSlug: $id) {
          document {
            id
            name
            documentType
            state
            revisionsList {
              scope
              revision
            }
          }
          childIds
        }
      }
    `;

    async function readDocRaw(who: Who | null, documentId: string) {
      return gql<{ document: { document: ReactorDoc; childIds: string[] } }>(
        reactorEndpoint,
        who === null ? null : S.tokens[who],
        READ_DOC_QUERY,
        { id: documentId },
      );
    }

    async function readDocOk(
      who: Who,
      documentId: string,
    ): Promise<ReactorDoc> {
      const data = await gqlOk<{
        document: { document: ReactorDoc; childIds: string[] };
      }>(reactorEndpoint, who, READ_DOC_QUERY, { id: documentId });
      return data.document.document;
    }

    async function findLedgerInvoicesAsAdmin(): Promise<ReactorDoc[]> {
      const data = await gqlOk<{
        findDocuments: { items: ReactorDoc[] };
      }>(
        reactorEndpoint,
        "admin",
        /* GraphQL */ `
          query LedgerInvoices($parentId: String!) {
            findDocuments(
              search: { parentId: $parentId, type: "powerhouse/invoice" }
              paging: { limit: 100 }
            ) {
              items {
                id
                name
                documentType
                state
                revisionsList {
                  scope
                  revision
                }
              }
            }
          }
        `,
        { parentId: ledgerDriveId },
      );
      return data.findDocuments.items;
    }

    async function reserveAttachment(
      who: Who,
      bytes: Buffer,
      fileName: string,
      mimeType = "application/pdf",
    ) {
      const hash = sha256Hex(bytes);
      const res = await fetch(`${S.origin}/attachments/reservations`, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${S.tokens[who]}`,
        },
        body: JSON.stringify({
          mimeType,
          fileName,
          clientHash: hash,
          sizeBytes: bytes.length,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        reservationId?: string;
        ref?: string;
        error?: string;
      };
      return { status: res.status, hash, ref: `attachment://v1:${hash}`, body };
    }

    async function uploadAttachment(
      who: Who,
      bytes: Buffer,
      fileName: string,
      mimeType = "application/pdf",
    ) {
      const reserved = await reserveAttachment(who, bytes, fileName, mimeType);
      if (reserved.status === 409) {
        return { hash: reserved.hash, ref: reserved.ref };
      }
      expect(reserved.status, `reserve ${fileName}`).toBe(201);
      const reservationId = reserved.body.reservationId!;
      const put = await fetch(
        `${S.origin}/attachments/reservations/${reservationId}`,
        {
          method: "PUT",
          redirect: "error",
          headers: {
            "content-type": mimeType,
            authorization: `Bearer ${S.tokens[who]}`,
          },
          body: new Uint8Array(bytes),
        },
      );
      expect(put.status, `upload ${fileName}`).toBe(200);
      return { hash: reserved.hash, ref: reserved.ref };
    }

    async function requestDownloadTarget(
      who: Who | null,
      hash: string,
      documentId: string,
    ) {
      const res = await fetch(
        `${S.origin}/attachments/${hash}/download-target?documentId=${encodeURIComponent(documentId)}`,
        {
          redirect: "error",
          headers:
            who === null ? {} : { authorization: `Bearer ${S.tokens[who]}` },
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        kind?: string;
        url?: string;
        headers?: Record<string, string>;
        error?: string;
      };
      return { status: res.status, body };
    }

    async function downloadViaTarget(
      who: Who,
      hash: string,
      documentId: string,
    ): Promise<Buffer> {
      const target = await requestDownloadTarget(who, hash, documentId);
      expect(target.status, `${who} download-target HTTP`).toBe(200);
      expect(target.body.url, `${who} download URL`).toBeTruthy();
      const isPresigned = target.body.kind === "presigned-get";
      if (!isPresigned) {
        expect(new URL(target.body.url!).origin).toBe(new URL(S.origin).origin);
      }
      const get = await fetch(target.body.url!, {
        redirect: isPresigned ? "follow" : "error",
        headers: {
          ...target.body.headers,
          ...(isPresigned ? {} : { authorization: `Bearer ${S.tokens[who]}` }),
        },
      });
      expect(get.status, `${who} download GET HTTP`).toBe(200);
      return Buffer.from(await get.arrayBuffer());
    }

    function invoice(invoiceNo: string, quantity = 10) {
      return {
        invoiceNo,
        dateIssued: "2026-12-01",
        dateDue: "2026-12-31",
        currency: "USD",
        notes: "PRIVATE EXPOSURE NOTE",
        issuer: {
          name: "Alice Studio",
          id: { taxId: "T-EXP-1", corpRegId: null },
          address: { streetAddress: "2 Main", city: "Lisbon", country: "PT" },
          contactInfo: { email: "alice@example.com", tel: null },
          country: "PT",
          paymentRouting: { bank: null, wallet: null },
        },
        payer: { name: "Exposure Org", country: "US" },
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
            lineItemTag: [],
            receipts: [],
            totalPriceTaxIncl: 1,
          },
        ],
      } as never;
    }

    const team = (): Member[] => [
      { address: S.addresses.admin, name: "Operator Admin", roles: ["admin"] },
      { address: S.addresses.claire, name: "Claire Admin", roles: ["admin"] },
      { address: S.addresses.alice, name: "Alice", roles: ["contributor"] },
      { address: S.addresses.bob, name: "Bob", roles: ["contributor"] },
      { address: S.addresses.rosa, name: "Rosa Reviewer", roles: ["reviewer"] },
      { address: S.addresses.rex, name: "Rex Reviewer", roles: ["reviewer"] },
      { address: S.addresses.pat, name: "Pat Payer", roles: ["payments"] },
    ];

    beforeAll(async () => {
      S = JSON.parse(
        readFileSync(process.env.BILLING_E2E_STATE!, "utf8"),
      ) as RunState;
      billingEndpoint = `${S.origin}/graphql/billing-api`;
      reactorEndpoint = `${S.origin}/graphql/r`;
      supergraphEndpoint = `${S.origin}/graphql`;

      const created = await gqlOk<{ createEmptyDocument: { id: string } }>(
        reactorEndpoint,
        "admin",
        `mutation { createEmptyDocument(documentType: "powerhouse/document-drive") { id } }`,
      );
      exposureDriveId = created.createEmptyDocument.id;

      await gqlOk(
        reactorEndpoint,
        "admin",
        `mutation($id: String!) { setPreferredEditor(documentIdOrSlug: $id, preferredEditor: "billing") { id } }`,
        { id: exposureDriveId },
      );

      for (const persona of [
        "alice",
        "bob",
        "claire",
        "rosa",
        "pat",
        "rex",
        "olga",
      ] as const) {
        await gqlOk(
          supergraphEndpoint,
          "admin",
          `mutation($d: String!, $u: String!) { grantDocumentPermission(documentIdOrSlug: $d, userAddress: $u, permission: READ) { documentId userAddress permission } }`,
          { d: exposureDriveId, u: S.addresses[persona] },
        );
      }
    });

    // -----------------------------------------------------------------------
    // 1. Forged workspace documents (A12, ADR 0011)
    // -----------------------------------------------------------------------
    describe("forged workspace documents (A12, ADR 0011)", () => {
      let bobFakeLedgerId: string;

      it("ignores a forged billing/workspace created by Bob via /graphql/r before bootstrap", async () => {
        const fakeLedger = await gqlOk<{ createEmptyDocument: { id: string } }>(
          reactorEndpoint,
          "bob",
          `mutation { createEmptyDocument(documentType: "powerhouse/document-drive") { id } }`,
        );
        bobFakeLedgerId = fakeLedger.createEmptyDocument.id;

        const forged = await gqlOk<{ createEmptyDocument: { id: string } }>(
          reactorEndpoint,
          "bob",
          `mutation($p: String!) { createEmptyDocument(documentType: "billing/workspace", parentIdOrSlug: $p) { id } }`,
          { p: bobFakeLedgerId },
        );
        const forgedId = forged.createEmptyDocument.id;

        const bootstrapAction = BillingWorkspace.actions.bootstrap({
          appDriveId: exposureDriveId,
          ledgerDriveId: bobFakeLedgerId,
          name: "Bob Hijacked Org",
          admin: { address: S.addresses.bob, name: "Bob" },
          actor: S.addresses.bob,
          at: "1970-01-01T00:00:00.000Z",
        });

        const exec = await gqlOk<{ execute: ReactorDoc }>(
          reactorEndpoint,
          "bob",
          `mutation($id: String!, $actions: [ActionInput!]!) { execute(documentIdOrSlug: $id, actions: $actions) { id state revisionsList { scope revision } } }`,
          { id: forgedId, actions: [bootstrapAction] },
        );
        // Bob's document genuinely applied BOOTSTRAP (signed by host key, not K).
        expect(exec.execute.state.global?.organization).toMatchObject({
          appDriveId: exposureDriveId,
          name: "Bob Hijacked Org",
        });

        // billing-api must completely ignore it.
        const adminWs = await ws("admin");
        expect(adminWs.phase).toBe("unconfigured");
        expect(adminWs.me.canBootstrap).toBe(true);
        expect(adminWs.organization).toBeNull();

        const bobWs = await ws("bob");
        expect(bobWs.phase).toBe("unconfigured");
        expect(bobWs.me.roles).toEqual([]);
        expect(bobWs.directory).toBeNull();
      });

      it("ignores a forged billing/workspace pushed by Bob via sync pushSyncEnvelopes before bootstrap", async () => {
        const forged = await gqlOk<{ createEmptyDocument: { id: string } }>(
          reactorEndpoint,
          "bob",
          `mutation($p: String!) { createEmptyDocument(documentType: "billing/workspace", parentIdOrSlug: $p) { id } }`,
          { p: bobFakeLedgerId },
        );
        const forgedId = forged.createEmptyDocument.id;

        const channelId = `bob-forged-${randomUUID()}`;
        const touched = await gqlOk<{
          touchChannel: { success: boolean; ackOrdinal: number };
        }>(
          reactorEndpoint,
          "bob",
          `mutation($input: TouchChannelInput!) { touchChannel(input: $input) { success ackOrdinal } }`,
          {
            input: {
              id: channelId,
              name: "bob-forged-channel",
              collectionId: DriveCollectionId.forDrive(bobFakeLedgerId).key,
              filter: { documentId: [], scope: [], branch: "main" },
              sinceTimestampUtcMs: "2026-01-01T00:00:00.000Z",
            },
          },
        );
        expect(touched.touchChannel.success).toBe(true);

        const bootstrapAction = BillingWorkspace.actions.bootstrap({
          appDriveId: exposureDriveId,
          ledgerDriveId: bobFakeLedgerId,
          name: "Bob Sync Hijack",
          admin: { address: S.addresses.bob, name: "Bob" },
          actor: S.addresses.bob,
          at: "1970-01-01T00:00:01.000Z",
        });

        // Push the forged BOOTSTRAP onto Bob's own bound channel.
        const syncPush = await gql<{ pushSyncEnvelopes?: boolean }>(
          reactorEndpoint,
          S.tokens.bob,
          `mutation($envelopes: [SyncEnvelopeInput!]!) { pushSyncEnvelopes(envelopes: $envelopes) }`,
          {
            envelopes: [
              {
                type: "OPERATIONS",
                channelMeta: { id: channelId },
                operations: [
                  {
                    operation: {
                      index: 0,
                      timestampUtcMs: bootstrapAction.timestampUtcMs,
                      hash: "0".repeat(64),
                      skip: 0,
                      action: bootstrapAction,
                    },
                    context: {
                      documentId: forgedId,
                      documentType: "billing/workspace",
                      scope: "global",
                      branch: "main",
                      ordinal: 1,
                    },
                  },
                ],
              },
            ],
          },
        );
        expect(syncPush.status, "bob sync push HTTP").toBe(200);
        expect(syncPush.body.errors, "bob sync push errors").toBeUndefined();
        expect(syncPush.body.data?.pushSyncEnvelopes).toBe(true);

        const adminWs = await ws("admin");
        expect(adminWs.phase).toBe("unconfigured");
        expect(adminWs.me.canBootstrap).toBe(true);
        expect(adminWs.organization).toBeNull();
      });

      it("bootstraps the real organization, activates the separated team, and keeps the app drive free of ledger links", async () => {
        const boot = await ok("admin", {
          type: "bootstrap",
          name: "Exposure Org",
          admin: { name: "Operator Admin", address: S.addresses.admin },
        });
        expect(boot.workspace.phase).toBe("setup");

        const activated = await ok("admin", {
          type: "saveDirectory",
          directory: {
            ...boot.workspace.directory!,
            members: team(),
            active: true,
          },
        });
        expect(activated.workspace.phase).toBe("active");

        // Locate the real (protected, ownerless) workspace & ledger as operator admin.
        const found = await gqlOk<{ findDocuments: { items: ReactorDoc[] } }>(
          reactorEndpoint,
          "admin",
          /* GraphQL */ `
            query FindWorkspaces {
              findDocuments(
                search: { type: "billing/workspace" }
                paging: { limit: 100 }
              ) {
                items {
                  id
                  documentType
                  state
                  revisionsList {
                    scope
                    revision
                  }
                }
              }
            }
          `,
        );

        let realWs: ReactorDoc | undefined;
        for (const candidate of found.findDocuments.items) {
          const org = candidate.state.global?.organization as
            | { appDriveId?: string; ledgerDriveId?: string }
            | undefined;
          if (org?.appDriveId !== exposureDriveId) continue;
          const prot = await gqlOk<{
            documentProtection: {
              protected: boolean;
              ownerAddress: string | null;
            };
          }>(
            supergraphEndpoint,
            "admin",
            `query($id: String!) { documentProtection(documentIdOrSlug: $id) { protected ownerAddress } }`,
            { id: candidate.id },
          );
          if (
            prot.documentProtection.protected &&
            prot.documentProtection.ownerAddress === null
          ) {
            realWs = candidate;
            break;
          }
        }

        expect(realWs, "real K-anchored workspace document").toBeDefined();
        workspaceDocumentId = realWs!.id;
        ledgerDriveId = (
          realWs!.state.global!.organization as { ledgerDriveId: string }
        ).ledgerDriveId;
        expect(ledgerDriveId).toBeTruthy();

        // A12: the app drive has no outgoing relationships to the ledger or workspace,
        // and any outgoing edges stay limited to `child`.
        const edges = await gqlOk<{
          documentOutgoingRelationshipEdges: {
            items: { targetId: string; relationshipType: string }[];
          };
        }>(
          reactorEndpoint,
          "admin",
          `query($id: String!) { documentOutgoingRelationshipEdges(sourceIdOrSlug: $id) { items { targetId relationshipType } } }`,
          { id: exposureDriveId },
        );
        for (const edge of edges.documentOutgoingRelationshipEdges.items) {
          expect(edge.relationshipType).toBe("child");
          expect(edge.targetId).not.toBe(ledgerDriveId);
          expect(edge.targetId).not.toBe(workspaceDocumentId);
        }
      });

      it("ignores a forged billing/workspace created by Bob after bootstrap and leaves real state unchanged", async () => {
        const beforeDir = (await ws("claire")).directory!;

        const forged = await gqlOk<{ createEmptyDocument: { id: string } }>(
          reactorEndpoint,
          "bob",
          `mutation($p: String!) { createEmptyDocument(documentType: "billing/workspace", parentIdOrSlug: $p) { id } }`,
          { p: bobFakeLedgerId },
        );
        const bootstrapAction = BillingWorkspace.actions.bootstrap({
          appDriveId: exposureDriveId,
          ledgerDriveId: bobFakeLedgerId,
          name: "Post-Bootstrap Hijack",
          admin: { address: S.addresses.bob, name: "Bob" },
          actor: S.addresses.bob,
          at: "1970-01-01T00:00:00.000Z",
        });
        await gqlOk(
          reactorEndpoint,
          "bob",
          `mutation($id: String!, $actions: [ActionInput!]!) { execute(documentIdOrSlug: $id, actions: $actions) { id } }`,
          { id: forged.createEmptyDocument.id, actions: [bootstrapAction] },
        );

        // Authorized admins still see the real active organization and unchanged directory.
        const claireWs = await ws("claire");
        expect(claireWs.phase).toBe("active");
        expect(claireWs.organization).toEqual({
          name: "Exposure Org",
          active: true,
        });
        expect(claireWs.directory).toEqual(beforeDir);

        const bobErr = await refused("bob", {
          type: "saveDirectory",
          directory: { ...beforeDir, name: "Bob Rewrite" },
        });
        expect(bobErr.code).toBe("FORBIDDEN");
        expect((await ws("claire")).directory).toEqual(beforeDir);
      });
    });

    // -----------------------------------------------------------------------
    // 2. Billing API submit with evidence & pending-evidence resume
    // -----------------------------------------------------------------------
    const basePdfBytes = Buffer.from(
      `%PDF-1.4\nAlice base invoice evidence ${randomUUID()}\n%%EOF\n`,
    );
    const receiptPdfBytes = Buffer.from(
      `%PDF-1.4\nAlice line-item receipt ${randomUUID()}\n%%EOF\n`,
    );
    const pendingPdfBytes = Buffer.from(
      `%PDF-1.4\nAlice pending evidence ${randomUUID()}\n%%EOF\n`,
    );

    let baseRef: string;
    let baseHash: string;
    let receiptRef: string;
    let receiptHash: string;
    let aliceSubId: string;
    let aliceDocId: string;

    describe("billing API submit with evidence and pending-evidence resume", () => {
      it("returns EVIDENCE_PENDING when bytes are not yet uploaded, hides the PUBLISHING doc from reviewers/outsiders, and resumes on the same key after upload", async () => {
        const reserved = await reserveAttachment(
          "alice",
          pendingPdfBytes,
          "pending-proof.pdf",
        );
        expect(reserved.status).toBe(201);
        const reservationId = reserved.body.reservationId!;

        const pendingKey = `exp-pending:${randomUUID()}`;
        const err = await refused("alice", {
          type: "submit",
          submissionKey: pendingKey,
          invoice: invoice("EXP-PENDING-001", 4),
          evidence: [
            {
              ref: reserved.ref,
              kind: "baseInvoice",
              label: "pending-proof.pdf",
            },
          ],
        });
        expect(err.code).toBe("EVIDENCE_PENDING");

        // State check: not published to Alice's mine or Rosa's review queue.
        expect(
          (await ws("alice")).mine.some(
            (m) => m.invoiceNo === "EXP-PENDING-001",
          ),
        ).toBe(false);
        expect(
          (await ws("rosa")).review.some(
            (r) => r.invoiceNo === "EXP-PENDING-001",
          ),
        ).toBe(false);

        // Locate the PUBLISHING invoice document in the ledger as admin:
        // only Alice (contributor check row, 07f D4/L5) may read it via /graphql/r.
        const ledgerInvoices = await findLedgerInvoicesAsAdmin();
        const publishingDoc = ledgerInvoices.find(
          (d) =>
            (d.state.global as { invoiceNo?: string } | undefined)
              ?.invoiceNo === "EXP-PENDING-001",
        );
        expect(publishingDoc, "PUBLISHING invoice doc").toBeDefined();
        const publishingDocId = publishingDoc!.id;

        const aliceRead = await readDocRaw("alice", publishingDocId);
        expect(aliceRead.status).toBe(200);
        expect(aliceRead.body.errors).toBeUndefined();
        expect(aliceRead.body.data?.document.document.id).toBe(publishingDocId);

        for (const denied of [
          "rosa",
          "pat",
          "claire",
          "bob",
          "olga",
        ] as const) {
          expectForbiddenGql(
            await readDocRaw(denied, publishingDocId),
            `${denied} read PUBLISHING doc`,
          );
        }

        // Now upload the bytes and retry with the exact same submissionKey.
        const put = await fetch(
          `${S.origin}/attachments/reservations/${reservationId}`,
          {
            method: "PUT",
            redirect: "error",
            headers: {
              "content-type": "application/pdf",
              authorization: `Bearer ${S.tokens.alice}`,
            },
            body: new Uint8Array(pendingPdfBytes),
          },
        );
        expect(put.status).toBe(200);

        const resumed = await ok("alice", {
          type: "submit",
          submissionKey: pendingKey,
          invoice: invoice("EXP-PENDING-001", 4),
          evidence: [
            {
              ref: reserved.ref,
              kind: "baseInvoice",
              label: "pending-proof.pdf",
            },
          ],
        });
        expect(resumed.submission!.status).toBe("ISSUED");
        expect(resumed.submission!.documentId).toBe(publishingDocId);
        expect(
          (await ws("rosa")).review.some(
            (r) => r.id === resumed.submission!.id,
          ),
        ).toBe(true);
      }, 30_000);

      it("submits Alice's invoice with uploaded baseInvoice and receipt evidence", async () => {
        const upBase = await uploadAttachment(
          "alice",
          basePdfBytes,
          "alice-base.pdf",
        );
        baseRef = upBase.ref;
        baseHash = upBase.hash;

        const upReceipt = await uploadAttachment(
          "alice",
          receiptPdfBytes,
          "alice-receipt.pdf",
        );
        receiptRef = upReceipt.ref;
        receiptHash = upReceipt.hash;

        const out = await ok("alice", {
          type: "submit",
          submissionKey: `exp-main:${randomUUID()}`,
          invoice: invoice("EXP-001", 10),
          evidence: [
            { ref: baseRef, kind: "baseInvoice", label: "alice-base.pdf" },
            {
              ref: receiptRef,
              kind: "receipt",
              lineItemId: "l1",
              label: "alice-receipt.pdf",
            },
          ],
        });

        const sub = out.submission!;
        aliceSubId = sub.id;
        aliceDocId = sub.documentId!;
        expect(aliceDocId).toBeTruthy();
        expect(sub.status).toBe("ISSUED");
        expect(sub.total).toBe(5000);
        expect(sub.evidence).toHaveLength(2);
        expect(JSON.stringify(sub)).not.toContain("PRIVATE EXPOSURE NOTE");
      });
    });

    // -----------------------------------------------------------------------
    // 3. Generic GraphQL reads & writes (/graphql/r)
    // -----------------------------------------------------------------------
    describe("generic GraphQL reads and writes (/graphql/r)", () => {
      it("allows Alice and reviewers to read Alice's ISSUED invoice via /graphql/r; refuses Bob, non-operator admin, payer, non-member, no-grant, and anonymous", async () => {
        for (const allowed of ["alice", "rosa", "rex"] as const) {
          const res = await readDocRaw(allowed, aliceDocId);
          expect(res.status, `${allowed} read ISSUED invoice HTTP`).toBe(200);
          expect(
            res.body.errors,
            `${allowed} read ISSUED invoice errors`,
          ).toBeUndefined();
          expect(res.body.data?.document.document.id).toBe(aliceDocId);
          expect(
            (
              res.body.data?.document.document.state.global as {
                status?: string;
              }
            )?.status,
          ).toBe("ISSUED");
        }

        for (const denied of [
          "bob",
          "claire",
          "pat",
          "olga",
          "nina",
        ] as const) {
          const res = await readDocRaw(denied, aliceDocId);
          expectForbiddenGql(res, `${denied} read ISSUED invoice`);
          expect(res.body.data?.document ?? null).toBeNull();
        }

        // Anonymous caller gets HTTP 401 before GraphQL executes.
        const anon = await readDocRaw(null, aliceDocId);
        expect(anon.status).toBe(401);

        // findDocuments and documentOperations also hide Alice's invoice.
        for (const denied of ["bob", "claire", "pat"] as const) {
          const listed = await gqlOk<{
            findDocuments: { items: { id: string }[] };
          }>(
            reactorEndpoint,
            denied,
            `query { findDocuments(search: { type: "powerhouse/invoice" }, paging: { limit: 100 }) { items { id } } }`,
          );
          expect(
            listed.findDocuments.items.some((d) => d.id === aliceDocId),
            `${denied} findDocuments must not contain Alice's invoice`,
          ).toBe(false);

          const ops = await gql(
            reactorEndpoint,
            S.tokens[denied],
            `query($id: String!) { documentOperations(filter: { documentIdOrSlug: $id, scopes: ["global"] }, paging: { limit: 10 }) { items { index } } }`,
            { id: aliceDocId },
          );
          expectForbiddenGql(ops, `${denied} documentOperations`);
        }
      });

      it("refuses /graphql/r reads of the workspace document and ledger drive for every non-operator member", async () => {
        for (const target of [
          { name: "workspace", id: workspaceDocumentId },
          { name: "ledger", id: ledgerDriveId },
        ]) {
          for (const member of [
            "alice",
            "bob",
            "claire",
            "rosa",
            "pat",
            "olga",
            "nina",
          ] as const) {
            expectForbiddenGql(
              await readDocRaw(member, target.id),
              `${member} read ${target.name}`,
            );
          }
        }
      });

      it("refuses write attempts through mutateDocument and execute (EDIT_STATUS) by Alice, reviewer, Bob, and non-operator admin, leaving state unchanged", async () => {
        const beforeInvoice = await readDocOk("alice", aliceDocId);
        const beforeInvoiceRev = globalRevision(beforeInvoice);
        expect(beforeInvoice.state.global?.status).toBe("ISSUED");

        const beforeWorkspace = await readDocOk("admin", workspaceDocumentId);
        const beforeWorkspaceRev = globalRevision(beforeWorkspace);
        const beforeDir = (await ws("claire")).directory!;

        // 1. Alice via mutateDocument (EDIT_STATUS)
        const aliceMutate = await gql(
          reactorEndpoint,
          S.tokens.alice,
          `mutation($id: String!, $actions: [JSONObject!]!) { mutateDocument(documentIdentifier: $id, actions: $actions) { id } }`,
          { id: aliceDocId, actions: [editStatus({ status: "ACCEPTED" })] },
        );
        expectForbiddenGql(aliceMutate, "alice mutateDocument EDIT_STATUS");

        // 2. Alice via execute (EDIT_STATUS)
        const aliceExecute = await gql(
          reactorEndpoint,
          S.tokens.alice,
          `mutation($id: String!, $actions: [ActionInput!]!) { execute(documentIdOrSlug: $id, actions: $actions) { id } }`,
          { id: aliceDocId, actions: [editStatus({ status: "ACCEPTED" })] },
        );
        expectForbiddenGql(aliceExecute, "alice execute EDIT_STATUS");

        // 3. Reviewer (holds READ) via mutateDocument (EDIT_STATUS)
        const rosaMutate = await gql(
          reactorEndpoint,
          S.tokens.rosa,
          `mutation($id: String!, $actions: [JSONObject!]!) { mutateDocument(documentIdentifier: $id, actions: $actions) { id } }`,
          { id: aliceDocId, actions: [editStatus({ status: "ACCEPTED" })] },
        );
        expectForbiddenGql(rosaMutate, "rosa mutateDocument EDIT_STATUS");

        // 4. Bob via mutateDocument (EDIT_STATUS)
        const bobMutate = await gql(
          reactorEndpoint,
          S.tokens.bob,
          `mutation($id: String!, $actions: [JSONObject!]!) { mutateDocument(documentIdentifier: $id, actions: $actions) { id } }`,
          { id: aliceDocId, actions: [editStatus({ status: "ACCEPTED" })] },
        );
        expectForbiddenGql(bobMutate, "bob mutateDocument EDIT_STATUS");

        // 5. Non-operator Billing admin via mutateDocument on workspace (RETIRE_WORKSPACE)
        const retireAction = BillingWorkspace.actions.retireWorkspace({
          reason: "Unauthorized retire",
          actor: S.addresses.claire,
          at: new Date().toISOString(),
        });
        const claireMutateWs = await gql(
          reactorEndpoint,
          S.tokens.claire,
          `mutation($id: String!, $actions: [JSONObject!]!) { mutateDocument(documentIdentifier: $id, actions: $actions) { id } }`,
          { id: workspaceDocumentId, actions: [retireAction] },
        );
        expectForbiddenGql(
          claireMutateWs,
          "claire mutateDocument workspace RETIRE_WORKSPACE",
        );

        // Assert state did not change on either document.
        const afterInvoice = await readDocOk("alice", aliceDocId);
        expect(globalRevision(afterInvoice)).toBe(beforeInvoiceRev);
        expect(afterInvoice.state.global?.status).toBe("ISSUED");
        const afterSub = (
          await ok("alice", { type: "getSubmission", submissionId: aliceSubId })
        ).submission!;
        expect(afterSub.status).toBe("ISSUED");

        const afterWorkspace = await readDocOk("admin", workspaceDocumentId);
        expect(globalRevision(afterWorkspace)).toBe(beforeWorkspaceRev);
        expect(
          (afterWorkspace.state.global?.organization as { retired?: boolean })
            ?.retired,
        ).toBe(false);
        expect((await ws("claire")).directory).toEqual(beforeDir);
      });
    });

    // -----------------------------------------------------------------------
    // 4. Ledger boundary: GET /d/<ledger>, sync (V2), ownership transfer (V3)
    // -----------------------------------------------------------------------
    describe("ledger boundary: /d/<ledger>, sync (V2), and ownership transfer (V3)", () => {
      it("returns HTTP 404 on GET /d/<ledger> for every non-operator member and anonymous (200 for operator admin)", async () => {
        const adminRes = await fetch(`${S.origin}/d/${ledgerDriveId}`, {
          redirect: "error",
          headers: { authorization: `Bearer ${S.tokens.admin}` },
        });
        expect(adminRes.status, "admin GET /d/<ledger>").toBe(200);

        for (const member of [
          "alice",
          "bob",
          "claire",
          "rosa",
          "pat",
          "olga",
          "nina",
        ] as const) {
          const res = await fetch(`${S.origin}/d/${ledgerDriveId}`, {
            redirect: "error",
            headers: { authorization: `Bearer ${S.tokens[member]}` },
          });
          expect(res.status, `${member} GET /d/<ledger>`).toBe(404);
        }

        const anonRes = await fetch(`${S.origin}/d/${ledgerDriveId}`, {
          redirect: "error",
        });
        expect(anonRes.status, "anonymous GET /d/<ledger>").toBe(404);
      });

      it("refuses sync touchChannel for the ledger collection for every non-operator member (V2) and leaves state unchanged", async () => {
        const beforeLedgerRev = globalRevision(
          await readDocOk("admin", ledgerDriveId),
        );
        const ledgerCollectionId =
          DriveCollectionId.forDrive(ledgerDriveId).key;

        for (const member of [
          "alice",
          "bob",
          "claire",
          "rosa",
          "pat",
          "olga",
          "nina",
        ] as const) {
          const res = await gql(
            reactorEndpoint,
            S.tokens[member],
            `mutation($input: TouchChannelInput!) { touchChannel(input: $input) { success ackOrdinal } }`,
            {
              input: {
                id: `ledger-probe-${member}-${randomUUID()}`,
                name: `probe-${member}`,
                collectionId: ledgerCollectionId,
                filter: { documentId: [], scope: [], branch: "main" },
                sinceTimestampUtcMs: "2026-01-01T00:00:00.000Z",
              },
            },
          );
          expectForbiddenGql(res, `${member} touchChannel ledger`);
        }

        expect(globalRevision(await readDocOk("admin", ledgerDriveId))).toBe(
          beforeLedgerRev,
        );
      });

      it("refuses pushSyncEnvelopes targeting the ledger drive, workspace document, and Alice's own invoice (V2) and leaves state unchanged", async () => {
        const beforeLedgerRev = globalRevision(
          await readDocOk("admin", ledgerDriveId),
        );
        const beforeWsRev = globalRevision(
          await readDocOk("admin", workspaceDocumentId),
        );
        const beforeInvoiceRev = globalRevision(
          await readDocOk("admin", aliceDocId),
        );

        // 1. Unbound ledger channel attempt by Bob.
        const bobPush = await gql(
          reactorEndpoint,
          S.tokens.bob,
          `mutation($envelopes: [SyncEnvelopeInput!]!) { pushSyncEnvelopes(envelopes: $envelopes) }`,
          {
            envelopes: [
              {
                type: "OPERATIONS",
                channelMeta: { id: `unbound-ledger-${randomUUID()}` },
                operations: [
                  {
                    operation: {
                      index: 0,
                      timestampUtcMs: new Date().toISOString(),
                      hash: "0".repeat(64),
                      skip: 0,
                      action: editStatus({ status: "ACCEPTED" }),
                    },
                    context: {
                      documentId: aliceDocId,
                      documentType: "powerhouse/invoice",
                      scope: "global",
                      branch: "main",
                      ordinal: 1,
                    },
                  },
                ],
              },
            ],
          },
        );
        expectForbiddenGql(bobPush, "bob pushSyncEnvelopes unbound channel");

        // 2. Alice touches a valid channel on her own personal drive so she
        // passes channel-binding checks, then attempts to smuggle operations
        // targeting the ledger drive, the workspace, and her own invoice.
        const aliceDrive = await gqlOk<{ createEmptyDocument: { id: string } }>(
          reactorEndpoint,
          "alice",
          `mutation { createEmptyDocument(documentType: "powerhouse/document-drive") { id } }`,
        );
        const aliceChannelId = `alice-own-${randomUUID()}`;
        const touched = await gqlOk<{
          touchChannel: { success: boolean };
        }>(
          reactorEndpoint,
          "alice",
          `mutation($input: TouchChannelInput!) { touchChannel(input: $input) { success } }`,
          {
            input: {
              id: aliceChannelId,
              name: "alice-own",
              collectionId: DriveCollectionId.forDrive(
                aliceDrive.createEmptyDocument.id,
              ).key,
              filter: { documentId: [], scope: [], branch: "main" },
              sinceTimestampUtcMs: "2026-01-01T00:00:00.000Z",
            },
          },
        );
        expect(touched.touchChannel.success).toBe(true);

        const pushTargets = [
          {
            label: "alice pushSyncEnvelopes ledger drive",
            documentId: ledgerDriveId,
            documentType: "powerhouse/document-drive",
            action: {
              id: randomUUID(),
              type: "ADD_FOLDER",
              scope: "global",
              timestampUtcMs: new Date().toISOString(),
              input: { id: randomUUID(), name: "injected", parentFolder: null },
            },
          },
          {
            label: "alice pushSyncEnvelopes workspace",
            documentId: workspaceDocumentId,
            documentType: "billing/workspace",
            action: BillingWorkspace.actions.retireWorkspace({
              reason: "Sync hijack",
              actor: S.addresses.alice,
              at: new Date().toISOString(),
            }),
          },
          {
            label: "alice pushSyncEnvelopes own invoice",
            documentId: aliceDocId,
            documentType: "powerhouse/invoice",
            action: editStatus({ status: "ACCEPTED" }),
          },
        ];

        for (const target of pushTargets) {
          const res = await gql(
            reactorEndpoint,
            S.tokens.alice,
            `mutation($envelopes: [SyncEnvelopeInput!]!) { pushSyncEnvelopes(envelopes: $envelopes) }`,
            {
              envelopes: [
                {
                  type: "OPERATIONS",
                  channelMeta: { id: aliceChannelId },
                  operations: [
                    {
                      operation: {
                        index: 99,
                        timestampUtcMs: target.action.timestampUtcMs,
                        hash: "0".repeat(64),
                        skip: 0,
                        action: target.action,
                      },
                      context: {
                        documentId: target.documentId,
                        documentType: target.documentType,
                        scope: "global",
                        branch: "main",
                        ordinal: 1,
                      },
                    },
                  ],
                },
              ],
            },
          );
          expectForbiddenGql(res, target.label);
        }

        // Assert state did not change on ledger, workspace, or Alice's invoice.
        expect(globalRevision(await readDocOk("admin", ledgerDriveId))).toBe(
          beforeLedgerRev,
        );
        expect(
          globalRevision(await readDocOk("admin", workspaceDocumentId)),
        ).toBe(beforeWsRev);
        const afterInvoice = await readDocOk("admin", aliceDocId);
        expect(globalRevision(afterInvoice)).toBe(beforeInvoiceRev);
        expect(afterInvoice.state.global?.status).toBe("ISSUED");
      });

      it("refuses transferDocumentOwnership, grantDocumentPermission, and setDocumentProtection on ledger documents by members (V3) and leaves protection/ownership unchanged", async () => {
        const targets = [
          { name: "ledger", id: ledgerDriveId },
          { name: "workspace", id: workspaceDocumentId },
          { name: "alice-invoice", id: aliceDocId },
        ];

        for (const target of targets) {
          for (const attacker of ["alice", "bob", "claire"] as const) {
            const res = await gql(
              supergraphEndpoint,
              S.tokens[attacker],
              `mutation($d: String!, $owner: String!) { transferDocumentOwnership(documentIdOrSlug: $d, newOwnerAddress: $owner) { documentId protected ownerAddress } }`,
              { d: target.id, owner: S.addresses[attacker] },
            );
            expectForbiddenGql(
              res,
              `${attacker} transferDocumentOwnership ${target.name}`,
            );
          }
        }

        // Alice (READ holder) cannot grant Bob READ on her own invoice; Claire cannot unprotect workspace.
        const grantAttempt = await gql(
          supergraphEndpoint,
          S.tokens.alice,
          `mutation($d: String!, $u: String!) { grantDocumentPermission(documentIdOrSlug: $d, userAddress: $u, permission: READ) { documentId } }`,
          { d: aliceDocId, u: S.addresses.bob },
        );
        expectForbiddenGql(
          grantAttempt,
          "alice grantDocumentPermission to bob",
        );

        const unprotectAttempt = await gql(
          supergraphEndpoint,
          S.tokens.claire,
          `mutation($d: String!) { setDocumentProtection(documentIdOrSlug: $d, protected: false) { documentId protected } }`,
          { d: workspaceDocumentId },
        );
        expectForbiddenGql(
          unprotectAttempt,
          "claire setDocumentProtection false on workspace",
        );

        // Read back protection and permissions as admin: all unchanged.
        for (const target of targets) {
          const prot = await gqlOk<{
            documentProtection: {
              protected: boolean;
              ownerAddress: string | null;
            };
          }>(
            supergraphEndpoint,
            "admin",
            `query($id: String!) { documentProtection(documentIdOrSlug: $id) { protected ownerAddress } }`,
            { id: target.id },
          );
          expect(
            prot.documentProtection.protected,
            `${target.name} protected`,
          ).toBe(true);
          expect(
            prot.documentProtection.ownerAddress,
            `${target.name} ownerAddress`,
          ).toBeNull();
        }

        for (const emptyGrantDoc of [ledgerDriveId, workspaceDocumentId]) {
          const acc = await gqlOk<{
            documentAccess: { permissions: { userAddress: string }[] };
          }>(
            supergraphEndpoint,
            "admin",
            `query($id: String!) { documentAccess(documentIdOrSlug: $id) { permissions { userAddress } } }`,
            { id: emptyGrantDoc },
          );
          expect(acc.documentAccess.permissions).toEqual([]);
        }

        const invAcc = await gqlOk<{
          documentAccess: {
            permissions: { userAddress: string; permission: string }[];
          };
        }>(
          supergraphEndpoint,
          "admin",
          `query($id: String!) { documentAccess(documentIdOrSlug: $id) { permissions { userAddress permission } } }`,
          { id: aliceDocId },
        );
        expect(
          invAcc.documentAccess.permissions.some(
            (p) => p.userAddress.toLowerCase() === S.addresses.bob,
          ),
        ).toBe(false);
        expect(
          invAcc.documentAccess.permissions.every(
            (p) => p.permission === "READ",
          ),
        ).toBe(true);
      });
    });

    // -----------------------------------------------------------------------
    // 5. Attachments: downloads and cross-contributor ref reuse
    // -----------------------------------------------------------------------
    describe("attachments boundary and cross-contributor ref reuse", () => {
      it("allows Alice and reviewer (Rosa) to download Alice's evidence through her invoice; refuses Bob, payer (while ISSUED), admin without finance roles, non-member, no-grant (404), and anonymous (401)", async () => {
        for (const allowed of ["alice", "rosa"] as const) {
          const baseBytes = await downloadViaTarget(
            allowed,
            baseHash,
            aliceDocId,
          );
          expect(sha256Hex(baseBytes)).toBe(baseHash);

          const receiptBytes = await downloadViaTarget(
            allowed,
            receiptHash,
            aliceDocId,
          );
          expect(sha256Hex(receiptBytes)).toBe(receiptHash);
        }

        for (const denied of [
          "bob",
          "pat",
          "claire",
          "olga",
          "nina",
        ] as const) {
          const dt = await requestDownloadTarget(denied, baseHash, aliceDocId);
          expect(dt.status, `${denied} download-target HTTP`).toBe(404);

          const head = await fetch(
            `${S.origin}/attachments/${baseHash}?documentId=${encodeURIComponent(aliceDocId)}`,
            {
              method: "HEAD",
              redirect: "error",
              headers: { authorization: `Bearer ${S.tokens[denied]}` },
            },
          );
          expect(head.status, `${denied} HEAD attachment HTTP`).toBe(404);

          const directGet = await fetch(
            `${S.origin}/attachments/${baseHash}?documentId=${encodeURIComponent(aliceDocId)}`,
            {
              redirect: "error",
              headers: { authorization: `Bearer ${S.tokens[denied]}` },
            },
          );
          expect(directGet.status, `${denied} GET attachment HTTP`).toBe(404);
        }

        const anonDt = await requestDownloadTarget(null, baseHash, aliceDocId);
        expect(anonDt.status, "anonymous download-target HTTP").toBe(401);
      });

      it("refuses Bob's submission reusing Alice's attachment ref and leaves state unchanged", async () => {
        const beforeInvoiceCount = (await findLedgerInvoicesAsAdmin()).length;

        const err = await refused("bob", {
          type: "submit",
          submissionKey: `bob-reuse:${randomUUID()}`,
          invoice: invoice("BOB-REUSE-001", 1),
          evidence: [
            { ref: baseRef, kind: "baseInvoice", label: "reused-alice.pdf" },
          ],
        });
        expect(err.code).toBe("INVALID_INPUT");
        expect(err.field).toBe("evidence.0.ref");

        // State check: Bob has no submissions, Rosa's review has no Bob invoice,
        // ledger invoice count did not increase, and Bob still cannot download.
        expect((await ws("bob")).mine).toEqual([]);
        expect(
          (await ws("rosa")).review.some(
            (r) => r.invoiceNo === "BOB-REUSE-001",
          ),
        ).toBe(false);
        expect((await findLedgerInvoicesAsAdmin()).length).toBe(
          beforeInvoiceCount,
        );
        expect(
          (await requestDownloadTarget("bob", baseHash, aliceDocId)).status,
        ).toBe(404);
      });
    });

    // -----------------------------------------------------------------------
    // 6. Lifecycle transitions update host READ grants (/graphql/r & /attachments)
    // -----------------------------------------------------------------------
    describe("lifecycle transitions update host READ grants on /graphql/r and /attachments", () => {
      let replacementSubId: string;
      let replacementDocId: string;

      it("return & resubmit: non-deciding reviewer loses READ after return and regains chain READ on resubmission; deciding reviewer keeps READ (ADR 0006, 0007)", async () => {
        const rejected = await ok("rex", {
          type: "reject",
          submissionId: aliceSubId,
          reason: "Please adjust to 8 hours",
          final: false,
        });
        expect(rejected.submission!.status).toBe("REJECTED");

        // Alice and deciding reviewer Rex keep READ; non-deciding Rosa loses READ.
        expect(
          (await readDocRaw("alice", aliceDocId)).body.errors,
        ).toBeUndefined();
        expect(
          (await readDocRaw("rex", aliceDocId)).body.errors,
        ).toBeUndefined();
        expectForbiddenGql(
          await readDocRaw("rosa", aliceDocId),
          "rosa read after rex rejected",
        );
        expect(
          (await requestDownloadTarget("rosa", baseHash, aliceDocId)).status,
        ).toBe(404);
        for (const denied of ["pat", "claire", "bob"] as const) {
          expectForbiddenGql(
            await readDocRaw(denied, aliceDocId),
            `${denied} read REJECTED invoice`,
          );
        }

        // Alice resubmits with changeNote and evidence.
        const resub = await ok("alice", {
          type: "submit",
          submissionKey: `exp-main-v2:${randomUUID()}`,
          invoice: invoice("EXP-001", 8),
          evidence: [
            { ref: baseRef, kind: "baseInvoice", label: "alice-base.pdf" },
          ],
          replaces: aliceSubId,
          changeNote: "Adjusted to 8 hours",
        });
        replacementSubId = resub.submission!.id;
        replacementDocId = resub.submission!.documentId!;
        expect(resub.submission!.status).toBe("ISSUED");
        expect(resub.submission!.total).toBe(4000);

        // Reviewers (Rosa & Rex) can read both the correction and the previous version in the chain.
        for (const reviewer of ["rosa", "rex"] as const) {
          expect(
            (await readDocRaw(reviewer, replacementDocId)).body.errors,
          ).toBeUndefined();
          expect(
            (await readDocRaw(reviewer, aliceDocId)).body.errors,
          ).toBeUndefined();
        }
        // Payer, non-operator admin, and Bob still cannot read the ISSUED correction.
        for (const denied of ["pat", "claire", "bob"] as const) {
          expectForbiddenGql(
            await readDocRaw(denied, replacementDocId),
            `${denied} read ISSUED replacement`,
          );
          expect(
            (await requestDownloadTarget(denied, baseHash, replacementDocId))
              .status,
          ).toBe(404);
        }
      });

      it("accept -> schedule -> record -> confirm: payer gains READ on ACCEPTED and keeps it on PAYMENTRECEIVED (ADR 0017); non-deciding reviewer loses READ on ACCEPTED", async () => {
        const accepted = await ok("rex", {
          type: "accept",
          submissionId: replacementSubId,
        });
        expect(accepted.submission!.status).toBe("ACCEPTED");

        // On ACCEPTED: Alice, deciding reviewer Rex, and payer Pat can read & download;
        // non-deciding reviewer Rosa, non-operator admin Claire, and Bob cannot.
        for (const allowed of ["alice", "rex", "pat"] as const) {
          expect(
            (await readDocRaw(allowed, replacementDocId)).body.errors,
            `${allowed} read ACCEPTED doc`,
          ).toBeUndefined();
          const bytes = await downloadViaTarget(
            allowed,
            baseHash,
            replacementDocId,
          );
          expect(sha256Hex(bytes)).toBe(baseHash);
        }
        for (const denied of ["rosa", "claire", "bob"] as const) {
          expectForbiddenGql(
            await readDocRaw(denied, replacementDocId),
            `${denied} read ACCEPTED doc`,
          );
          expect(
            (await requestDownloadTarget(denied, baseHash, replacementDocId))
              .status,
          ).toBe(404);
        }

        // Payer Pat schedules and records payment; Alice confirms receipt.
        const scheduled = await ok("pat", {
          type: "schedulePayment",
          submissionId: replacementSubId,
          processorRef: "exp-batch-1",
        });
        expect(scheduled.submission!.status).toBe("PAYMENTSCHEDULED");
        const paymentId = scheduled.submission!.payments.at(-1)!.id;

        const recorded = await ok("pat", {
          type: "recordPayment",
          submissionId: replacementSubId,
          paymentId,
          txRef: "0x" + "cd".repeat(32),
          timestamp: "2026-12-16T01:00:00.000Z",
        });
        expect(recorded.submission!.status).toBe("PAYMENTSENT");

        const confirmed = await ok("alice", {
          type: "confirmReceipt",
          submissionId: replacementSubId,
          paymentId,
          amount: 4000,
        });
        expect(confirmed.submission!.status).toBe("PAYMENTRECEIVED");

        // Once PAYMENTRECEIVED: Alice, deciding reviewer Rex and Pat, who paid
        // it (ADR 0017), keep READ; the others still have none on either
        // /graphql/r or /attachments.
        for (const allowed of ["alice", "rex", "pat"] as const) {
          expect(
            (await readDocRaw(allowed, replacementDocId)).body.errors,
            `${allowed} read PAYMENTRECEIVED doc`,
          ).toBeUndefined();
        }
        for (const denied of ["rosa", "claire", "bob"] as const) {
          expectForbiddenGql(
            await readDocRaw(denied, replacementDocId),
            `${denied} read PAYMENTRECEIVED doc`,
          );
          expect(
            (await requestDownloadTarget(denied, baseHash, replacementDocId))
              .status,
          ).toBe(404);
        }
      });
    });

    // -----------------------------------------------------------------------
    // ADR 0013: turning a policy off needs a second administrator
    // -----------------------------------------------------------------------
    describe("turning a policy off needs a second administrator (ADR 0013, ticket 15)", () => {
      const OWN_ROLES = "adminRoleChangesNeedAnotherAdmin" as const;

      it("the administrator asks, their own confirmation is refused, and Claire confirms", async () => {
        // Claire administers this organization without finance roles.
        const claire = (await ws("admin")).directory!.members.find(
          (m) => m.address.toLowerCase() === S.addresses.claire.toLowerCase(),
        );
        expect(claire?.roles).toEqual(["admin"]);

        // Turning "Only another admin can change your roles" on is immediate.
        const before = await ws("admin");
        const on = await ok("admin", {
          type: "setPolicies",
          revision: before.directory!.revision,
          policies: { ...before.policies!, [OWN_ROLES]: true },
        });
        expect(on.workspace.policies?.[OWN_ROLES]).toBe(true);

        // One administrator cannot turn it off alone.
        const alone = await refused("admin", {
          type: "setPolicies",
          revision: on.workspace.directory!.revision,
          policies: { ...on.workspace.policies!, [OWN_ROLES]: false },
        });
        expect(alone.code).toBe("SECOND_ADMIN_REQUIRED");

        const asked = await ok("admin", {
          type: "requestPolicyOff",
          turnOff: {
            separateApproverAndPayer: false,
            adminRoleChangesNeedAnotherAdmin: true,
          },
        });
        const request = asked.workspace.policyRequest!;
        expect(request).toMatchObject({
          turnOff: {
            separateApproverAndPayer: false,
            adminRoleChangesNeedAnotherAdmin: true,
          },
          requestedBy: S.addresses.admin.toLowerCase(),
          requestedByName: "Operator Admin",
        });
        expect(asked.workspace.policies?.[OWN_ROLES]).toBe(true);
        expect(asked.workspace.can).toContain("cancelPolicyOff");
        expect(asked.workspace.can).not.toContain("confirmPolicyOff");

        const own = await refused("admin", {
          type: "confirmPolicyOff",
          requestId: request.id,
        });
        expect(own).toEqual({
          code: "SECOND_ADMIN_REQUIRED",
          message:
            "You asked to turn this off, so another administrator has to confirm it.",
        });
        expect((await ws("admin")).policies?.[OWN_ROLES]).toBe(true);

        // Members see the request; only administrators act on it.
        const alice = await ws("alice");
        expect(alice.policyRequest?.id).toBe(request.id);
        expect(
          (
            await refused("alice", {
              type: "confirmPolicyOff",
              requestId: request.id,
            })
          ).code,
        ).toBe("FORBIDDEN");

        const claireView = await ws("claire");
        expect(claireView.policyRequest?.id).toBe(request.id);
        expect(claireView.can).toContain("confirmPolicyOff");
        const confirmed = await ok("claire", {
          type: "confirmPolicyOff",
          requestId: request.id,
        });
        expect(confirmed.workspace.policies?.[OWN_ROLES]).toBe(false);
        expect(confirmed.workspace.policyRequest).toBeNull();
        expect((await ws("admin")).policies?.[OWN_ROLES]).toBe(false);

        // The change history names who asked and who confirmed.
        const history = (
          await ok("admin", { type: "directoryHistory", limit: 3 })
        ).directoryHistory!.entries;
        expect(history[0]).toMatchObject({
          actor: S.addresses.claire.toLowerCase(),
          changes: [
            {
              kind: "policyOffConfirmed",
              policies: [OWN_ROLES],
              requestedBy: S.addresses.admin.toLowerCase(),
            },
            { kind: "policyChanged", policy: OWN_ROLES, enabled: false },
          ],
        });
        expect(history[1]).toMatchObject({
          actor: S.addresses.admin.toLowerCase(),
          changes: [{ kind: "policyOffRequested", policies: [OWN_ROLES] }],
        });
      });
    });
  },
);
