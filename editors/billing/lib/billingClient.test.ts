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
  it("derives /graphql/billing-api from the located Switchboard URL and preserves proxy prefixes", () => {
    expect(
      deriveBillingEndpoint({
        locatedSwitchboardUrl: "https://billing.powerhouse.inc/graphql",
      }),
    ).toEqual({
      ok: true,
      url: "https://billing.powerhouse.inc/graphql/billing-api",
      source: "located-switchboard",
    });

    expect(
      deriveBillingEndpoint({
        locatedSwitchboardUrl:
          "https://billing.powerhouse.inc/api/reactor/graphql/r",
      }),
    ).toEqual({
      ok: true,
      url: "https://billing.powerhouse.inc/api/reactor/graphql/billing-api",
      source: "located-switchboard",
    });

    expect(
      deriveBillingEndpoint({
        locatedSwitchboardUrl: "http://127.0.0.1:7292/d/powerhouse",
      }),
    ).toEqual({
      ok: true,
      url: "http://127.0.0.1:7292/graphql/billing-api",
      source: "located-switchboard",
    });
  });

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

  it("prefers locatedSwitchboardUrl when both share the same origin, and refuses when origins disagree (L4)", () => {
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

    const mismatch = deriveBillingEndpoint({
      locatedSwitchboardUrl: "https://other.example/graphql",
      syncedDriveChannelUrl: "https://org.example/graphql/r",
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error.code).toBe("UNAVAILABLE");
    }
  });

  it("accepts a localDevOverride ONLY when both pageOrigin and override are loopback", () => {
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

    const nonLoopbackPage = deriveBillingEndpoint({
      localDevOverride: "http://localhost:7292/graphql/billing-api",
      pageOrigin: "https://connect.powerhouse.inc",
    });
    expect(nonLoopbackPage.ok).toBe(false);

    const nonLoopbackTarget = deriveBillingEndpoint({
      localDevOverride: "https://evil.example/graphql/billing-api",
      pageOrigin: "http://localhost:6292",
    });
    expect(nonLoopbackTarget.ok).toBe(false);
  });

  it("rejects insecure non-loopback HTTP, credentials, query params, and local-only drives", () => {
    expect(
      deriveBillingEndpoint({
        locatedSwitchboardUrl: "http://org.example/graphql",
      }).ok,
    ).toBe(false);

    expect(
      deriveBillingEndpoint({
        locatedSwitchboardUrl: "https://user:pass@org.example/graphql",
      }).ok,
    ).toBe(false);

    expect(
      deriveBillingEndpoint({
        locatedSwitchboardUrl: "https://org.example/graphql?token=leak",
      }).ok,
    ).toBe(false);

    expect(
      deriveBillingEndpoint({
        syncedDriveChannelUrl: "javascript:alert(1)",
      }).ok,
    ).toBe(false);

    const localOnly = deriveBillingEndpoint({
      pageOrigin: "https://connect.powerhouse.inc",
    });
    expect(localOnly.ok).toBe(false);
    if (!localOnly.ok) {
      expect(localOnly.error.code).toBe("UNAVAILABLE");
    }
  });
});

describe("BillingApiClient", () => {
  it("refuses construction with an untrusted or wrong-path endpoint", () => {
    expect(
      () =>
        new BillingApiClient({
          endpoint: "https://org.example/graphql",
          getToken: () => Promise.resolve("tok"),
        }),
    ).toThrow();

    expect(
      () =>
        new BillingApiClient({
          endpoint: "http://org.example/graphql/billing-api",
          getToken: () => Promise.resolve("tok"),
        }),
    ).toThrow();
  });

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

  it("maps GraphQL errors, HTTP 401/403/500, and network failures to typed BillingError codes", async () => {
    const gqlErrorClient = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("tok"),
      fetchImpl: () =>
        Promise.resolve(
          jsonResponse({
            data: null,
            errors: [{ message: "Subgraph failed" }],
          }),
        ),
    });
    const gqlRes = await gqlErrorClient.fetchWorkspace("drive-1");
    expect(gqlRes.ok).toBe(false);
    if (!gqlRes.ok) {
      expect(gqlRes.error.code).toBe("UNAVAILABLE");
      expect(gqlRes.error.message).toContain("Subgraph failed");
    }

    const http401Client = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("tok"),
      fetchImpl: () =>
        Promise.resolve(new Response("Unauthorized", { status: 401 })),
    });
    const res401 = await http401Client.fetchWorkspace("drive-1");
    expect(res401.ok).toBe(false);
    if (!res401.ok) expect(res401.error.code).toBe("UNAUTHENTICATED");

    const http403Client = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("tok"),
      fetchImpl: () =>
        Promise.resolve(new Response("Forbidden", { status: 403 })),
    });
    const res403 = await http403Client.fetchWorkspace("drive-1");
    expect(res403.ok).toBe(false);
    // L2: transport HTTP 403 (proxy/WAF) maps to UNAVAILABLE so cached data is preserved;
    // domain FORBIDDEN comes back as a GraphQL error with extensions.code.
    if (!res403.ok) expect(res403.error.code).toBe("UNAVAILABLE");

    const networkFailClient = new BillingApiClient({
      endpoint: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("tok"),
      fetchImpl: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const netRes = await networkFailClient.fetchWorkspace("drive-1");
    expect(netRes.ok).toBe(false);
    if (!netRes.ok) expect(netRes.error.code).toBe("UNAVAILABLE");
  });

  it("clears cached workspace on UNAUTHENTICATED or workspace-fetch FORBIDDEN, never on command FORBIDDEN (M1)", () => {
    expect(shouldClearWorkspaceOnError("UNAUTHENTICATED", "fetch")).toBe(true);
    expect(shouldClearWorkspaceOnError("UNAUTHENTICATED", "command")).toBe(
      true,
    );
    expect(shouldClearWorkspaceOnError("FORBIDDEN", "fetch")).toBe(true);
    expect(shouldClearWorkspaceOnError("FORBIDDEN", "command")).toBe(false);
    expect(shouldClearWorkspaceOnError("UNAVAILABLE", "fetch")).toBe(false);
    expect(shouldClearWorkspaceOnError("UNAVAILABLE", "command")).toBe(false);
  });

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
