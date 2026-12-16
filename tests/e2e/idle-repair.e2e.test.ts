/**
 * The background repair of an idle organization against a real Switchboard
 * (ticket 30b, ADR 0018).
 *
 * A submission claims its record as PUBLISHING, then waits for the evidence
 * bytes. Here the bytes arrive but the contributor's retry never does, which
 * is how a lost answer looks. Nobody touches the organization afterwards. The
 * Switchboard's own sweep (every BILLING_READER_SWEEP_MS, with steps stale
 * after BILLING_REPAIR_STALE_MS, both set only by scripts/e2e/run.mjs) must
 * publish the claim through the billing index processor's dispatch, and it
 * must log `[billing-api] repair {...}`. It must write no decision and no
 * invoice operation, and a second sweep must repair nothing.
 *
 * Skipped unless BILLING_E2E=1. Run it with `node scripts/e2e/run.mjs`.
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

type Persona = "admin" | "alice" | "fiona";

type RunState = {
  origin: string;
  addresses: Record<Persona, string>;
  tokens: Record<Persona, string>;
  switchboardLog: string;
  sweepMs: number;
  staleMs: number;
};

type GqlBody = {
  data?: Record<string, unknown> | null;
  errors?: { message?: string }[];
};

const enabled =
  process.env.BILLING_E2E === "1" && !!process.env.BILLING_E2E_STATE;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function invoice(invoiceNo: string, payer: string) {
  return {
    invoiceNo,
    dateIssued: "2026-12-01",
    dateDue: "2026-12-31",
    currency: "USD",
    notes: "PRIVATE NOTE",
    issuer: {
      name: "Contributor Studio",
      id: { taxId: "T-IDLE-1", corpRegId: null },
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
        quantity: 4,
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

type RepairLine = {
  appDriveId: string;
  workspaceId: string;
  due: number;
  repaired: number;
};

/** The `[billing-api] repair {...}` lines of the Switchboard log (util.inspect format). */
function repairLines(logFile: string): RepairLine[] {
  const text = readFileSync(logFile, "utf8");
  const lines: RepairLine[] = [];
  for (const m of text.matchAll(/\[billing-api\] repair \{([^}]*)\}/g)) {
    const field = (name: string) =>
      new RegExp(`${name}:\\s*'?([^',\\s]+)'?`).exec(m[1])?.[1] ?? "";
    lines.push({
      appDriveId: field("appDriveId"),
      workspaceId: field("workspaceId"),
      due: Number(field("due")),
      repaired: Number(field("repaired")),
    });
  }
  return lines;
}

describe.skipIf(!enabled)("Idle-organization repair (ticket 30b)", () => {
  let S: RunState;
  let billingEndpoint: string;
  let reactorEndpoint: string;
  let supergraphEndpoint: string;
  let drive: string;
  /** The app drive's canonical document id, as the repair log names it. */
  let canonicalDrive: string;
  let submissionKey: string;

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

  async function ws(who: Persona): Promise<Workspace> {
    const { status, body } = await gql(
      billingEndpoint,
      who,
      BILLING_WORKSPACE_QUERY,
      { driveId: drive },
    );
    expect(status, `${who} billingWorkspace HTTP`).toBe(200);
    const r = readBillingResponse<Workspace>(body, "billingWorkspace");
    if (!r.ok) throw new Error(`${who} workspace: ${r.error.code}`);
    return r.data;
  }

  async function command(
    who: Persona,
    cmd: Command,
  ): Promise<BillingResult<CommandOutput>> {
    const { query, variables, field } = billingCommandRequest(drive, cmd);
    const { status, body } = await gql(billingEndpoint, who, query, variables);
    expect(status, `${who} ${cmd.type} HTTP`).toBe(200);
    return readBillingResponse<CommandOutput>(body, field);
  }

  async function ok(who: Persona, cmd: Command): Promise<CommandOutput> {
    const r = await command(who, cmd);
    if (!r.ok) {
      throw new Error(`${who} ${cmd.type}: ${r.error.code} ${r.error.message}`);
    }
    return r.data;
  }

  /** Operation count per scope of the invoice document, read as the operator. */
  async function invoiceRevisions(documentId: string) {
    const data = await gqlOk<{
      document: {
        document: { revisionsList: { scope: string; revision: number }[] };
      };
    }>(
      reactorEndpoint,
      "admin",
      `query($id: String!) { document(idOrSlug: $id) { document { revisionsList { scope revision } } } }`,
      { id: documentId },
    );
    return JSON.stringify(
      [...data.document.document.revisionsList].sort((a, b) =>
        a.scope.localeCompare(b.scope),
      ),
    );
  }

  const mine = (who: Persona) =>
    ws(who).then((w) => w.mine.filter((m) => m.invoiceNo === "IDLE-001"));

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
    drive = created.createEmptyDocument.id;
    canonicalDrive = (
      await gqlOk<{ document: { document: { id: string } } }>(
        reactorEndpoint,
        "admin",
        `query($id: String!) { document(idOrSlug: $id) { document { id } } }`,
        { id: drive },
      )
    ).document.document.id;
    await gqlOk(
      reactorEndpoint,
      "admin",
      `mutation($id: String!) { setPreferredEditor(documentIdOrSlug: $id, preferredEditor: "billing") { id } }`,
      { id: drive },
    );
    for (const persona of ["alice", "fiona"] as const) {
      await gqlOk(
        supergraphEndpoint,
        "admin",
        `mutation($d: String!, $u: String!) { grantDocumentPermission(documentIdOrSlug: $d, userAddress: $u, permission: READ) { documentId } }`,
        { d: drive, u: S.addresses[persona] },
      );
    }
    const boot = await ok("admin", {
      type: "bootstrap",
      name: "Org Idle",
      admin: { name: "Operator Admin", address: S.addresses.admin },
    });
    const team: Member[] = [
      { address: S.addresses.admin, name: "Operator Admin", roles: ["admin"] },
      { address: S.addresses.alice, name: "Alice", roles: ["contributor"] },
      {
        address: S.addresses.fiona,
        name: "Fiona",
        roles: ["reviewer", "payments"],
      },
    ];
    await ok("admin", {
      type: "saveDirectory",
      directory: { ...boot.workspace.directory!, members: team, active: true },
    });
  });

  it("leaves a claim interrupted: the bytes arrive, the retry never does", async () => {
    const bytes = Buffer.from(
      `%PDF-1.4\nIdle repair evidence ${randomUUID()}\n%%EOF\n`,
    );
    const hash = createHash("sha256").update(bytes).digest("hex");
    const res = await fetch(`${S.origin}/attachments/reservations`, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${S.tokens.alice}`,
      },
      body: JSON.stringify({
        mimeType: "application/pdf",
        fileName: "idle.pdf",
        clientHash: hash,
        sizeBytes: bytes.length,
      }),
    });
    const { reservationId } = (await res.json()) as { reservationId: string };
    expect(res.status).toBe(201);
    submissionKey = `idle-repair:${randomUUID()}`;
    const first = await command("alice", {
      type: "submit",
      submissionKey,
      invoice: invoice("IDLE-001", "Org Idle"),
      evidence: [
        {
          ref: `attachment://v1:${hash}`,
          kind: "baseInvoice",
          label: "idle.pdf",
        },
      ],
    });
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.error.code).toBe("EVIDENCE_PENDING");
    // The upload finishes, but the answer was lost and nobody retries.
    const put = await fetch(
      `${S.origin}/attachments/reservations/${reservationId}`,
      {
        method: "PUT",
        redirect: "error",
        headers: {
          "content-type": "application/pdf",
          authorization: `Bearer ${S.tokens.alice}`,
        },
        body: new Uint8Array(bytes),
      },
    );
    expect(put.status).toBe(200);
    // Still claimed, not published.
    expect(await mine("alice")).toEqual([]);
    expect((await ws("fiona")).review).toEqual([]);
  }, 30_000);

  it("publishes the claim by itself once it is stale, and logs the repair", async () => {
    // Nobody calls billing-api for this organization now: only the sweep acts.
    // The claim is stale after staleMs, and the next sweep follows within sweepMs.
    const mineForDrive = (l: RepairLine) => l.appDriveId === canonicalDrive;
    const deadline = Date.now() + S.staleMs + 6 * S.sweepMs + 30_000;
    let line: RepairLine | undefined;
    while (Date.now() < deadline) {
      line = repairLines(S.switchboardLog).find(
        (l) => mineForDrive(l) && l.repaired > 0,
      );
      if (line) break;
      await sleep(1000);
    }
    expect(
      line,
      `a [billing-api] repair line for ${canonicalDrive} (drive ${drive}); saw ${JSON.stringify(repairLines(S.switchboardLog))}`,
    ).toBeTruthy();
    expect(line!.due).toBeGreaterThanOrEqual(1);
    expect(line!.repaired).toBe(1);

    // The workspace shows the claim published: ISSUED, in review, never decided.
    const [record] = await mine("alice");
    expect(record.status).toBe("ISSUED");
    const review = (await ws("fiona")).review;
    expect(review.map((r) => r.id)).toEqual([record.id]);
    const detail = (
      await ok("fiona", { type: "getSubmission", submissionId: record.id })
    ).submission!;
    expect(detail.status).toBe("ISSUED");
    expect(detail.rejection).toBeNull();
    expect(detail.payAfter).toBeNull();
    expect(detail.payments).toEqual([]);
    expect(detail.history.map((h) => h.kind)).not.toContain("decision");
    expect(
      detail.history.filter((h) => /accept|reject|pay/i.test(String(h.action))),
    ).toEqual([]);
    expect(detail.documentId).toBeTruthy();

    // The same key still resolves to the one submission: nothing was copied.
    const retry = await ok("alice", {
      type: "submit",
      submissionKey,
      invoice: invoice("IDLE-001", "Org Idle"),
      evidence: detail.evidence.map((e) => ({
        ref: e.ref,
        kind: e.kind,
        label: e.label,
      })),
    });
    expect(retry.duplicate).toBe(true);
    expect(retry.submission!.id).toBe(record.id);
  }, 120_000);

  it("writes nothing more in a later sweep", async () => {
    const [record] = await mine("alice");
    const documentId = (
      await ok("fiona", { type: "getSubmission", submissionId: record.id })
    ).submission!.documentId!;
    const revisions = await invoiceRevisions(documentId);
    const linesBefore = repairLines(S.switchboardLog).filter(
      (l) => l.appDriveId === canonicalDrive && l.repaired > 0,
    );
    await sleep(3 * S.sweepMs + 2000);
    const linesAfter = repairLines(S.switchboardLog).filter(
      (l) => l.appDriveId === canonicalDrive && l.repaired > 0,
    );
    expect(linesBefore).toHaveLength(1);
    expect(linesAfter).toHaveLength(1);
    expect(await invoiceRevisions(documentId)).toBe(revisions);
    expect((await mine("alice")).map((m) => m.status)).toEqual(["ISSUED"]);
  }, 60_000);
});
