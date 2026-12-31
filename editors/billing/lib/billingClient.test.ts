import { describe, expect, it, vi } from "vitest";
import {
  BILLING_PROTOCOL_VERSION,
  BILLING_WORKSPACE_QUERY,
  billingCommandMutation,
} from "../../../billing/protocol.js";
import type { Command, Workspace } from "../../../billing/protocol.js";
import {
  BillingApiClient,
  deriveBillingEndpoint,
  shouldClearWorkspaceOnError,
} from "./billingClient.js";
import type { FetchLike } from "./billingClient.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function parseJsonBody(
  body: BodyInit | null | undefined,
): Record<string, unknown> {
  if (typeof body !== "string") {
    throw new Error("Expected JSON string request body");
  }
  return JSON.parse(body) as Record<string, unknown>;
}

const SAMPLE_WORKSPACE: Workspace = {
  protocol: BILLING_PROTOCOL_VERSION,
  driveId: "drive-org-1",
  phase: "active",
  me: {
    address: "0x1111111111111111111111111111111111111111",
    name: "Alice",
    roles: ["contributor"],
    canBootstrap: false,
  },
  organization: { name: "Powerhouse", active: true },
  directory: null,
  mine: [],
  review: [],
  payments: [],
  serverTime: "2026-12-15T20:00:00.000Z",
};

describe("deriveBillingEndpoint", () => {
  it.each([
    [
      "https://billing.powerhouse.inc/graphql",
      "https://billing.powerhouse.inc/graphql/billing-api",
    ],
    [
      "https://billing.powerhouse.inc/api/reactor/graphql/r",
      "https://billing.powerhouse.inc/api/reactor/graphql/billing-api",
    ],
    [
      "http://127.0.0.1:7292/d/powerhouse",
      "http://127.0.0.1:7292/graphql/billing-api",
    ],
  ])(
    "derives /graphql/billing-api from the located Switchboard URL %s, keeping proxy prefixes",
    (locatedSwitchboardUrl, url) => {
      expect(deriveBillingEndpoint({ locatedSwitchboardUrl })).toEqual({
        ok: true,
        url,
        source: "located-switchboard",
      });
    },
  );

  it("falls back to the synced drive channel URL when no located backend is present", () => {
    expect(
      deriveBillingEndpoint({
        syncedDriveChannelUrl: "https://org.example/graphql/r",
      }),
    ).toEqual({
      ok: true,
      url: "https://org.example/graphql/billing-api",
      source: "synced-drive",
    });
  });

  it("prefers locatedSwitchboardUrl over the other sources when its origin agrees", () => {
    expect(
      deriveBillingEndpoint({
        locatedSwitchboardUrl: "https://org.example/graphql",
        syncedDriveChannelUrl: "https://org.example/graphql/r",
        localDevOverride: "http://localhost:7292/graphql/billing-api",
        pageOrigin: "http://localhost:6292",
      }),
    ).toEqual({
      ok: true,
      url: "https://org.example/graphql/billing-api",
      source: "located-switchboard",
    });
  });

  it("accepts a localDevOverride when both pageOrigin and override are loopback", () => {
    expect(
      deriveBillingEndpoint({
        localDevOverride: "http://localhost:7292/graphql/billing-api",
        pageOrigin: "http://localhost:6292",
      }),
    ).toEqual({
      ok: true,
      url: "http://localhost:7292/graphql/billing-api",
      source: "local-dev-override",
    });
  });

  it.each([
    [
      "located and synced origins disagree",
      {
        locatedSwitchboardUrl: "https://other.example/graphql",
        syncedDriveChannelUrl: "https://org.example/graphql/r",
      },
    ],
    [
      "a localDevOverride is used from a non-loopback page",
      {
        localDevOverride: "http://localhost:7292/graphql/billing-api",
        pageOrigin: "https://connect.powerhouse.inc",
      },
    ],
    [
      "a localDevOverride points to a non-loopback target",
      {
        localDevOverride: "https://evil.example/graphql/billing-api",
        pageOrigin: "http://localhost:6292",
      },
    ],
    [
      "the located URL is insecure non-loopback HTTP",
      { locatedSwitchboardUrl: "http://org.example/graphql" },
    ],
    [
      "the located URL carries credentials",
      { locatedSwitchboardUrl: "https://user:pass@org.example/graphql" },
    ],
    [
      "the located URL carries a query string",
      { locatedSwitchboardUrl: "https://org.example/graphql?token=leak" },
    ],
    [
      "the synced drive URL is not http(s)",
      { syncedDriveChannelUrl: "javascript:alert(1)" },
    ],
    [
      "the drive is local-only (no backend at all)",
      { pageOrigin: "https://connect.powerhouse.inc" },
    ],
  ])("refuses an endpoint when %s", (_name, input) => {
    const result = deriveBillingEndpoint(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNAVAILABLE");
  });
});

describe("BillingApiClient", () => {
  it.each([
    ["a wrong path", "https://org.example/graphql"],
    ["insecure non-loopback HTTP", "http://org.example/graphql/billing-api"],
  ])(
    "refuses construction with an untrusted endpoint: %s",
    (_name, endpoint) => {
      expect(
        () =>
          new BillingApiClient({
            endpoint,
            getToken: () => Promise.resolve("tok"),
          }),
      ).toThrow();
    },
  );

  it("fails closed with UNAUTHENTICATED without calling fetch when Renown token is missing", async () => {
    const fetchImpl = vi.fn<FetchLike>();
    const client = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve(undefined),
      fetchImpl,
    });

    const result = await client.fetchWorkspace("drive-org-1");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      error: {
        code: "UNAUTHENTICATED",
        message: "Sign in with Renown to access Billing.",
      },
    });
  });

  it("sends Renown bearer header, same-origin credentials, redirect=error, and decodes Workspace", async () => {
    const fetchImpl = vi.fn<FetchLike>((_url, _init) =>
      Promise.resolve(
        jsonResponse({
          data: {
            // GraphQL sends null for a field the server left out.
            billingWorkspace: {
              ...SAMPLE_WORKSPACE,
              me: { ...SAMPLE_WORKSPACE.me, former: null },
            },
          },
        }),
      ),
    );

    const client = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("renown-jwt-123"),
      fetchImpl,
    });

    const result = await client.fetchWorkspace("drive-org-1");
    expect(result).toEqual({ ok: true, data: SAMPLE_WORKSPACE });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [calledUrl, init] = fetchImpl.mock.calls[0];
    expect(calledUrl).toBe("https://org.example/graphql/billing-api");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(init.redirect).toBe("error");
    expect(init.headers).toMatchObject({
      "Content-Type": "application/json",
      Authorization: "Bearer renown-jwt-123",
    });
    const parsedBody = parseJsonBody(init.body);
    expect(parsedBody.query).toBe(BILLING_WORKSPACE_QUERY);
    expect(parsedBody.variables).toEqual({ driveId: "drive-org-1" });
  });

  it("sends each command to its own mutation and reads its domain error from extensions.code", async () => {
    const cmd: Command = {
      type: "accept",
      submissionId: "sub-99",
      payAfter: "2026-12-20T00:00:00.000Z",
    };

    const fetchImpl = vi.fn<FetchLike>(() =>
      Promise.resolve(
        jsonResponse({
          data: null,
          errors: [
            {
              message: "You cannot accept your own invoice.",
              path: ["billingAccept"],
              extensions: { code: "SELF_ACTION" },
            },
          ],
        }),
      ),
    );

    const client = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("tok-abc"),
      fetchImpl,
    });

    const result = await client.executeCommand("drive-org-1", cmd);
    expect(result).toEqual({
      ok: false,
      error: {
        code: "SELF_ACTION",
        message: "You cannot accept your own invoice.",
      },
    });

    const parsedBody = parseJsonBody(fetchImpl.mock.calls[0][1].body);
    expect(parsedBody.query).toBe(billingCommandMutation("accept"));
    expect(parsedBody.variables).toEqual({
      driveId: "drive-org-1",
      input: { submissionId: "sub-99", payAfter: "2026-12-20T00:00:00.000Z" },
    });
  });

  it("reads a command's output under its mutation, and sends only declared input fields", async () => {
    const fetchImpl = vi.fn<FetchLike>(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            billingSubmit: {
              workspace: SAMPLE_WORKSPACE,
              submission: null,
              duplicate: false,
              directoryHistory: null,
            },
          },
        }),
      ),
    );
    const client = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("tok"),
      fetchImpl,
    });
    const evidence = {
      ref: "attachment://v1:" + "a".repeat(64),
      kind: "baseInvoice" as const,
      label: "Invoice.pdf",
      // The app's evidence picker keeps its own flags on the object.
      defaultSelected: true,
    };
    const result = await client.executeCommand("drive-org-1", {
      type: "submit",
      submissionKey: "sub-key",
      invoice: {
        invoiceNo: "INV-1",
        issuer: { name: "Alice" },
        payer: { name: "Acme" },
        currency: "USD",
        lineItems: [],
        notes: "private",
      } as unknown as Extract<Command, { type: "submit" }>["invoice"],
      evidence: [evidence],
      replaces: null,
    });
    // Absent fields read back as absent: submission and directoryHistory.
    expect(result).toEqual({
      ok: true,
      data: { workspace: SAMPLE_WORKSPACE, duplicate: false },
    });
    const sent = parseJsonBody(fetchImpl.mock.calls[0][1].body);
    expect(sent.query).toBe(billingCommandMutation("submit"));
    expect(sent.variables).toEqual({
      driveId: "drive-org-1",
      input: {
        submissionKey: "sub-key",
        invoice: {
          invoiceNo: "INV-1",
          issuer: { name: "Alice" },
          payer: { name: "Acme" },
          currency: "USD",
          lineItems: [],
        },
        evidence: [
          { ref: evidence.ref, kind: "baseInvoice", label: "Invoice.pdf" },
        ],
        replaces: null,
      },
    });
  });

  it("keeps FORBIDDEN's billing message and INVALID_INPUT's field", async () => {
    const answer = (error: unknown) =>
      new BillingApiClient({
        endpoint: "https://org.example/graphql/billing-api",
        getToken: () => Promise.resolve("tok"),
        fetchImpl: () =>
          Promise.resolve(jsonResponse({ data: null, errors: [error] })),
      }).executeCommand("drive-1", { type: "payAgain", submissionId: "s" });

    expect(
      await answer({
        message:
          "Forbidden: insufficient permissions Only an administrator can change access.",
        extensions: { code: "FORBIDDEN" },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Only an administrator can change access.",
      },
    });
    expect(
      await answer({
        message: "Describe what the correction changed in one line.",
        extensions: { code: "INVALID_INPUT", field: "changeNote" },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        message: "Describe what the correction changed in one line.",
        field: "changeNote",
      },
    });
  });

  it("reads a GraphQL validation failure sent with HTTP 400 as UNAVAILABLE", async () => {
    const client = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("tok"),
      fetchImpl: () =>
        Promise.resolve(
          jsonResponse(
            {
              errors: [
                {
                  message: 'Variable "$input" got invalid value',
                  extensions: { code: "BAD_USER_INPUT" },
                },
              ],
            },
            400,
          ),
        ),
    });
    const result = await client.fetchWorkspace("drive-1");
    expect(result).toEqual({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        message: "The input is not valid.",
      },
    });
  });

  it.each([
    [
      "a GraphQL error without a code",
      () =>
        Promise.resolve(
          jsonResponse({
            data: null,
            errors: [{ message: "Subgraph failed" }],
          }),
        ),
      "UNAVAILABLE",
      "We couldn't load your invoices.",
    ],
    [
      "HTTP 401",
      () => Promise.resolve(new Response("Unauthorized", { status: 401 })),
      "UNAUTHENTICATED",
      undefined,
    ],
    [
      // A proxy or WAF 403 maps to UNAVAILABLE so cached data is preserved;
      // domain FORBIDDEN comes back as a GraphQL error with extensions.code.
      "HTTP 403 from the transport",
      () => Promise.resolve(new Response("Forbidden", { status: 403 })),
      "UNAVAILABLE",
      undefined,
    ],
    [
      "a network failure",
      () => Promise.reject(new TypeError("Failed to fetch")),
      "UNAVAILABLE",
      undefined,
    ],
  ])(
    "maps %s to a typed BillingError",
    async (_name, fetchImpl, code, message) => {
      const client = new BillingApiClient({
        endpoint: "https://org.example/graphql/billing-api",
        getToken: () => Promise.resolve("tok"),
        fetchImpl,
      });
      const result = await client.fetchWorkspace("drive-1");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe(code);
        if (message) expect(result.error.message).toContain(message);
      }
    },
  );

  it.each([
    ["UNAUTHENTICATED", "fetch", true],
    ["UNAUTHENTICATED", "command", true],
    ["FORBIDDEN", "fetch", true],
    ["FORBIDDEN", "command", false],
    ["UNAVAILABLE", "fetch", false],
    ["UNAVAILABLE", "command", false],
  ] as const)(
    "shouldClearWorkspaceOnError(%s, %s) is %s: a command FORBIDDEN never clears the cache",
    (code, source, clears) => {
      expect(shouldClearWorkspaceOnError(code, source)).toBe(clears);
    },
  );

  it("sets no-referrer on Billing API requests so URL query params never leak in Referer headers (L2)", async () => {
    const calls: RequestInit[] = [];
    const client = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("tok"),
      fetchImpl: (_url, init) => {
        calls.push(init);
        return Promise.resolve(
          jsonResponse({ data: { billingWorkspace: null } }),
        );
      },
    });
    await client.fetchWorkspace("drive-1");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.referrerPolicy).toBe("no-referrer");
  });
});
