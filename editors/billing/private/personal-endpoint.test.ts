import { describe, expect, it } from "vitest";
import {
  comparableOrigin,
  NO_KNOWN_ORGANIZATION_HOSTS,
  organizationOriginsOf,
  compareRemoteRegistration,
  discoverPersonalDrive,
  parsePersonalDriveUrl,
} from "./personal-endpoint.js";

describe("parsePersonalDriveUrl", () => {
  it("refuses a plain HTTP drive URL", () => {
    const result = parsePersonalDriveUrl(
      "http://alice.example/d/private-billing",
    );
    expect(result.ok).toBe(false);
  });

  it("refuses a URL that is not a drive address", () => {
    expect(parsePersonalDriveUrl("https://alice.example/graphql").ok).toBe(
      false,
    );
  });

  it("refuses credentials, query strings and fragments in the URL", () => {
    expect(
      parsePersonalDriveUrl("https://u:p@alice.example/d/billing").ok,
    ).toBe(false);
    expect(
      parsePersonalDriveUrl("https://alice.example/d/billing?token=x").ok,
    ).toBe(false);
    expect(parsePersonalDriveUrl("https://alice.example/d/billing#x").ok).toBe(
      false,
    );
  });

  it("refuses a malformed drive reference instead of throwing", () => {
    expect(parsePersonalDriveUrl("https://alice.example/d/%E0%A4%A").ok).toBe(
      false,
    );
  });

  it("keeps the origin as the only bearer recipient and the drive reference", () => {
    expect(
      parsePersonalDriveUrl(
        " https://Alice.example:8443/sb/d/private-billing/ ",
      ),
    ).toEqual({
      ok: true,
      value: {
        url: "https://alice.example:8443/sb/d/private-billing",
        origin: "https://alice.example:8443",
        driveRef: "private-billing",
      },
    });
  });
});

describe("discoverPersonalDrive", () => {
  const drive = {
    url: "https://alice.example/d/private-billing",
    origin: "https://alice.example",
    driveRef: "private-billing",
  };

  function recorder(response: () => Response) {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    let tokenRequests = 0;
    return {
      calls,
      tokenRequests: () => tokenRequests,
      fetchFn: ((url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return Promise.resolve(response());
      }) as unknown as typeof fetch,
      tokenProvider: () => {
        tokenRequests += 1;
        return Promise.resolve("renown-bearer");
      },
    };
  }

  it("sends nothing, not even a token request, before the origin is explicitly trusted", async () => {
    const net = recorder(() => Response.json({}));
    const result = await discoverPersonalDrive({
      drive,
      trustedOrigin: null,
      organizationDriveId: "org-drive",
      organizationOrigins: [],
      fetchFn: net.fetchFn,
      tokenProvider: net.tokenProvider,
    });
    expect(result.ok).toBe(false);
    expect(net.calls).toHaveLength(0);
    expect(net.tokenRequests()).toBe(0);
  });

  const driveInfo = {
    id: "8f0c-private",
    slug: "private-billing",
    name: "Alice private billing",
    meta: {},
    graphqlEndpoint: "https://alice.example/graphql",
  };

  it("verifies a trusted drive with bearer requests that refuse redirects and cookies", async () => {
    const net = recorder(() => Response.json(driveInfo));
    const result = await discoverPersonalDrive({
      drive,
      trustedOrigin: "https://alice.example",
      organizationDriveId: "org-drive",
      organizationOrigins: [],
      fetchFn: net.fetchFn,
      tokenProvider: net.tokenProvider,
    });
    expect(result).toEqual({
      ok: true,
      value: {
        driveId: "8f0c-private",
        name: "Alice private billing",
        graphqlEndpoint: "https://alice.example/graphql",
        origin: "https://alice.example",
        url: "https://alice.example/d/private-billing",
      },
    });
    expect(net.calls.map((call) => call.url)).toEqual([
      "https://alice.example/d/private-billing",
      "https://alice.example/graphql",
    ]);
    for (const { init } of net.calls)
      expect(init).toMatchObject({
        redirect: "error",
        credentials: "omit",
        headers: { Authorization: "Bearer renown-bearer" },
      });
  });

  const types = (...ids: string[]) => ({
    hasNextPage: false,
    items: ids.map((id) => ({ id })),
  });
  const fit = {
    mayWrite: true,
    invoice: types("powerhouse/document-drive", "powerhouse/invoice"),
    billing: types("billing/contributor-profile"),
  };

  it.each([
    ["takes a drive that takes drafts", fit, null],
    [
      "refuses a drive one may only read",
      { ...fit, mayWrite: false },
      /not change it/,
    ],
    [
      "refuses a host without the Invoice app",
      { ...fit, invoice: types("powerhouse/document-drive") },
      /Install Invoice on/,
    ],
    [
      "refuses a host without either app",
      { ...fit, invoice: types(), billing: types() },
      /Install Invoice and Billing on/,
    ],
    [
      "takes a host whose list of apps goes on",
      { ...fit, invoice: { hasNextPage: true, items: [] } },
      null,
    ],
  ])("%s", async (_case, data, problem) => {
    const net = recorder(() =>
      Response.json({
        ...driveInfo,
        graphqlEndpoint: "https://alice.example/graphql/r",
        data,
      }),
    );
    const result = await discoverPersonalDrive({
      drive,
      trustedOrigin: "https://alice.example",
      organizationDriveId: "org-drive",
      organizationOrigins: [],
      fetchFn: net.fetchFn,
      tokenProvider: net.tokenProvider,
    });
    expect(net.calls[1].url).toBe("https://alice.example/graphql");
    if (problem === null) expect(result.ok).toBe(true);
    else expect(result).toMatchObject({ ok: false });
    if (problem && !result.ok) expect(result.error).toMatch(problem);
  });

  it.each([
    [
      "the host redirected",
      () => Object.assign(Response.json(driveInfo), {}),
      { redirected: true },
    ],
    [
      "the host refused the account",
      () => new Response("no", { status: 403 }),
      {},
    ],
    [
      "the sync endpoint is on another origin",
      () =>
        Response.json({
          ...driveInfo,
          graphqlEndpoint: "https://collector.example/graphql",
        }),
      {},
    ],
    [
      "the sync endpoint is not HTTPS",
      () =>
        Response.json({
          ...driveInfo,
          graphqlEndpoint: "http://alice.example/graphql",
        }),
      {},
    ],
    [
      "the host serves a different drive",
      () => Response.json({ ...driveInfo, id: "other", slug: "other" }),
      {},
    ],
    [
      "the drive id is not the one expected",
      () => Response.json(driveInfo),
      { expectedDriveId: "8f0c-somebody-else" },
    ],
    [
      "the drive is the organization drive",
      () => Response.json(driveInfo),
      { organizationDriveId: "8f0c-private" },
    ],
  ] as const)("fails safe when %s", async (_case, respond, options) => {
    const net = recorder(() => {
      const response = respond();
      if ("redirected" in options)
        Object.defineProperty(response, "redirected", { value: true });
      return response;
    });
    const result = await discoverPersonalDrive({
      drive,
      trustedOrigin: "https://alice.example",
      organizationDriveId:
        "organizationDriveId" in options
          ? options.organizationDriveId
          : "org-drive",
      expectedDriveId:
        "expectedDriveId" in options ? options.expectedDriveId : undefined,
      organizationOrigins: [],
      fetchFn: net.fetchFn,
      tokenProvider: net.tokenProvider,
    });
    expect(result.ok).toBe(false);
  });
});

describe("compareRemoteRegistration", () => {
  const remotes = [
    { driveId: "8f0c-private", url: "https://alice.example/graphql" },
    { driveId: "org-drive", url: "https://org.example/graphql" },
  ];

  it("finds no registration for a new drive", () => {
    expect(
      compareRemoteRegistration({
        remotes,
        driveId: "new",
        graphqlEndpoint: "https://alice.example/graphql",
      }),
    ).toEqual({ kind: "absent" });
  });

  it("accepts the same drive on the same endpoint", () => {
    expect(
      compareRemoteRegistration({
        remotes,
        driveId: "8f0c-private",
        graphqlEndpoint: "https://alice.example/graphql",
      }),
    ).toEqual({ kind: "match" });
  });

  it("rejects the same drive registered with another endpoint", () => {
    expect(
      compareRemoteRegistration({
        remotes,
        driveId: "8f0c-private",
        graphqlEndpoint: "https://evil.example/graphql",
      }),
    ).toEqual({
      kind: "mismatch",
      registeredUrl: "https://alice.example/graphql",
    });
  });
});

describe("personal drive on the organization's host", () => {
  it("knows the organization's host from the organization drive's own sync channel", () => {
    expect(
      organizationOriginsOf({
        remotes: [
          { driveId: "org-drive", url: "https://org.example/graphql/r" },
          { driveId: "personal", url: "https://alice.example/graphql" },
          { driveId: "org-drive", url: null },
        ],
        organizationDriveId: "org-drive",
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      }),
    ).toEqual(["https://org.example"]);
  });

  it("also knows every organization host this device opened Billing from, whichever organization is open", () => {
    expect(
      organizationOriginsOf({
        remotes: [
          { driveId: "org-b", url: "https://org-b.example/graphql/r" },
          // Organization A's drive, still synced on this device.
          { driveId: "org-a", url: "https://org-a.example/graphql/r" },
          { driveId: "personal", url: "https://alice.example/graphql" },
        ],
        organizationDriveId: "org-b",
        known: {
          driveIds: ["org-a"],
          // Organization C's drive was removed from Connect: only its host is left.
          origins: ["https://org-c.example", "garbage"],
        },
      }).sort(),
    ).toEqual([
      "https://org-a.example",
      "https://org-b.example",
      "https://org-c.example",
    ]);
  });

  it("refuses a drive on the organization's Switchboard before contacting it", async () => {
    let contacted = false;
    const result = await discoverPersonalDrive({
      drive: {
        url: "https://org.example/d/my-drafts",
        origin: "https://org.example",
        driveRef: "my-drafts",
      },
      trustedOrigin: "https://org.example",
      organizationDriveId: "org-drive",
      organizationOrigins: ["https://org.example"],
      fetchFn: () => {
        contacted = true;
        return Promise.resolve(Response.json({}));
      },
      tokenProvider: () => Promise.resolve("bearer"),
    });
    expect(result.ok).toBe(false);
    expect(contacted).toBe(false);
  });
});

describe("comparableOrigin (L-b)", () => {
  it.each([
    ["https://org.example/graphql", "https://org.example"],
    ["https://ORG.Example./graphql", "https://org.example"],
    ["https://org.example.:8443/graphql", "https://org.example:8443"],
    ["https://org.example:443/x", "https://org.example"],
    ["https://[::1]:8443/x", "https://[::1]:8443"],
    ["https://xn--bcher-kva.example/", "https://xn--bcher-kva.example"],
  ])("compares %s as %s", (url, origin) => {
    expect(comparableOrigin(url)).toBe(origin);
  });

  it("has no origin for an unreadable or opaque URL", () => {
    expect(comparableOrigin("not a url")).toBeNull();
    expect(comparableOrigin("data:text/plain,x")).toBeNull();
  });

  it("finds the organization's host however its channel URL writes it", () => {
    expect(
      organizationOriginsOf({
        remotes: [{ driveId: "org", url: "https://ORG.example./graphql" }],
        organizationDriveId: "org",
        known: NO_KNOWN_ORGANIZATION_HOSTS,
      }),
    ).toEqual(["https://org.example"]);
  });
});
