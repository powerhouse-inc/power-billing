import { describe, expect, it, vi } from "vitest";
import type { EvidenceUploadPlan } from "./evidence.js";
import {
  createOrgAttachmentService,
  deriveOrgAttachmentBaseUrl,
  createOrgAttachmentStore,
  uploadEvidencePlan,
} from "./orgAttachments.js";
import type {
  AttachmentService,
  OrgAttachmentClient,
  OrgAttachmentFetch,
} from "./orgAttachments.js";
import { holdPrivateAttachmentService } from "../private/attachments.js";
import type { AttachmentServiceSlot } from "../private/attachments.js";

const HASH_A = "a".repeat(64);
const REF_A = `attachment://v1:${HASH_A}`;

const serviceFor = (fetchImpl: OrgAttachmentFetch, token: string) =>
  createOrgAttachmentService({
    baseUrl: "https://org.example",
    getToken: () => Promise.resolve(token),
    fetchImpl,
  });

describe("deriveOrgAttachmentBaseUrl", () => {
  it.each([
    ["https://org.example/graphql/billing-api", "https://org.example"],
    [
      "https://org.example/api/reactor/graphql/billing-api",
      "https://org.example/api/reactor",
    ],
    ["http://127.0.0.1:7392/graphql/billing-api", "http://127.0.0.1:7392"],
  ])(
    "strips /graphql/billing-api, keeping host and proxy path: %s",
    (url, base) => {
      expect(deriveOrgAttachmentBaseUrl(url)).toBe(base);
    },
  );

  it.each([
    ["null", null],
    ["an empty string", ""],
    ["non-loopback HTTP", "http://org.example/graphql/billing-api"],
    [
      "credentials in the URL",
      "https://user:pass@org.example/graphql/billing-api",
    ],
    ["a query string", "https://org.example/graphql/billing-api?foo=bar"],
    ["a path other than billing-api", "https://org.example/graphql/other"],
  ])("refuses %s", (_name, url) => {
    expect(deriveOrgAttachmentBaseUrl(url)).toBeNull();
  });
});

describe("createOrgAttachmentService", () => {
  it("reserves and uploads bytes strictly to the organization Switchboard with Renown bearer", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: OrgAttachmentFetch = vi.fn(
      (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (
          url.endsWith("/attachments/reservations") &&
          init.method === "POST"
        ) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                reservationId: "res-1",
                createdAtUtc: "2026-12-15T22:00:00.000Z",
                expiresAtUtc: "2026-12-16T22:00:00.000Z",
              }),
              { status: 201, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (
          url.endsWith("/attachments/reservations/res-1") &&
          init.method === "PUT"
        ) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                hash: HASH_A,
                ref: REF_A,
                header: {
                  hash: HASH_A,
                  mimeType: "application/pdf",
                  fileName: "Invoice.pdf",
                  sizeBytes: 9,
                  extension: "pdf",
                  status: "available",
                  source: "local",
                  createdAtUtc: "2026-12-15T22:00:00.000Z",
                  lastAccessedAtUtc: "2026-12-15T22:00:00.000Z",
                  expiresAtUtc: null,
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(new Response("Not found", { status: 404 }));
      },
    );

    const service = serviceFor(fetchImpl, "org-jwt-token");

    const handle = await service.reserve({
      clientHash: HASH_A,
      sizeBytes: 9,
      mimeType: "application/pdf",
      fileName: "Invoice.pdf",
    });

    const blob = new Blob(["pdf-bytes"], { type: "application/pdf" });
    const uploaded = await handle.send(blob);

    expect(uploaded.ref).toBe(REF_A);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://org.example/attachments/reservations");
    expect(calls[0]?.init.redirect).toBe("error");
    expect(calls[0]?.init.headers).toMatchObject({
      Authorization: "Bearer org-jwt-token",
    });
    expect(calls[1]?.url).toBe(
      "https://org.example/attachments/reservations/res-1",
    );
    expect(calls[1]?.init.headers).toMatchObject({
      Authorization: "Bearer org-jwt-token",
    });
  });

  it("never sends Switchboard bearer token to a presigned-put S3 target", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: OrgAttachmentFetch = vi.fn(
      (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (url.endsWith("/attachments/reservations")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                reservationId: "res-s3",
                uploadTarget: {
                  kind: "presigned-put",
                  url: "https://bucket.s3.example/key?sig=123",
                  method: "PUT",
                  headers: { "x-amz-acl": "private" },
                  expiresAtUtc: "2026-12-16T22:00:00.000Z",
                },
              }),
              { status: 201, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      },
    );

    const service = serviceFor(fetchImpl, "secret-org-jwt");

    const handle = await service.reserve({
      clientHash: HASH_A,
      sizeBytes: 5,
      mimeType: "application/pdf",
      fileName: "a.pdf",
    });
    const uploaded = await handle.send(new Blob(["12345"]));
    expect(uploaded.ref).toBe(REF_A);
    expect(calls[1]?.url).toBe("https://bucket.s3.example/key?sig=123");
    const putHeaders = calls[1]?.init.headers as Record<string, string>;
    expect(putHeaders.Authorization).toBeUndefined();
    expect(putHeaders["x-amz-acl"]).toBe("private");
  });

  it("downloads through two-step download-target and maps 404 to AttachmentNotFound", async () => {
    const fetchImpl: OrgAttachmentFetch = vi.fn((url: string) => {
      if (url.includes("/download-target")) {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      return Promise.resolve(new Response("ok", { status: 200 }));
    });

    const service = serviceFor(fetchImpl, "org-jwt");

    await expect(
      service.get(REF_A as `attachment://v${number}:${string}`, {
        documentId: "doc-1",
      }),
    ).rejects.toMatchObject({
      name: "AttachmentNotFound",
    });
  });

  it("never leaks bearer token on presigned-get download targets", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: OrgAttachmentFetch = vi.fn(
      (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (url.includes("/download-target")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                kind: "presigned-get",
                url: "https://bucket.s3.example/get?sig=abc",
                headers: {},
                expiresAtUtc: "2026-12-16T22:00:00.000Z",
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          new Response("file-bytes", {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Content-Length": "10",
            },
          }),
        );
      },
    );

    const service = serviceFor(fetchImpl, "secret-org-jwt");

    const res = await service.get(
      REF_A as `attachment://v${number}:${string}`,
      {
        documentId: "doc-1",
      },
    );
    expect(res.header.sizeBytes).toBe(10);
    expect(calls[1]?.url).toBe("https://bucket.s3.example/get?sig=abc");
    const getHeaders = calls[1]?.init.headers as Record<string, string>;
    expect(getHeaders.Authorization).toBeUndefined();
  });
});

describe("organization attachment store (scoped, never the global service)", () => {
  it("holds no service without a trusted endpoint, so hooks cannot fall back to a global client", () => {
    for (const endpointUrl of [
      null,
      undefined,
      "http://untrusted.example/graphql/billing-api",
    ]) {
      const store = createOrgAttachmentStore({
        endpointUrl,
        getToken: () => Promise.resolve("org-jwt"),
      });
      expect(store.attachmentService).toBeUndefined();
    }
  });

  it("builds the organization service without touching the real private-draft guard", async () => {
    let slotValue: AttachmentService | undefined = undefined;
    const slot: AttachmentServiceSlot = {
      get: () => slotValue,
      set: (next) => {
        slotValue = next;
      },
    };
    // The real guard, not a hand-made stand-in.
    const release = holdPrivateAttachmentService(slot);
    const guard = slotValue as AttachmentService | undefined;
    expect(guard).toBeDefined();

    const store = createOrgAttachmentStore({
      endpointUrl: "https://org.example/graphql/billing-api",
      getToken: () => Promise.resolve("org-jwt"),
    });
    expect(store.attachmentService).toBeDefined();
    expect(store.attachmentService).not.toBe(guard);
    // Creating and holding the organization store never swaps the slot.
    expect(slot.get()).toBe(guard);
    await expect(
      slot.get()?.reserve({
        clientHash: HASH_A,
        sizeBytes: 4,
        mimeType: "application/pdf",
        fileName: "private.pdf",
      }),
    ).rejects.toThrow(/private drafts/i);

    release();
    expect(slot.get()).toBeUndefined();
  });
});

describe("organization transport hardening", () => {
  const reserveResponse = () =>
    new Response(JSON.stringify({ reservationId: "res-1" }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });

  it("never follows a redirect on the Switchboard byte upload that carries the bearer token", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: OrgAttachmentFetch = (url, init) => {
      calls.push({ url, init });
      if (init.method === "POST") return Promise.resolve(reserveResponse());
      return Promise.reject(new TypeError("redirect mode is set to error"));
    };
    const service = serviceFor(fetchImpl, "org-jwt");
    const handle = await service.reserve({
      clientHash: HASH_A,
      sizeBytes: 3,
      mimeType: "application/pdf",
      fileName: "a.pdf",
    });
    await expect(handle.send(new Blob(["abc"]))).rejects.toThrow(/redirect/);
    expect(calls[1]?.init.method).toBe("PUT");
    expect(calls[1]?.init.redirect).toBe("error");
  });

  it("fails an upload whose 2xx answer carries a different ref than the local hash", async () => {
    const otherRef = `attachment://v1:${"b".repeat(64)}`;
    const fetchImpl: OrgAttachmentFetch = (_url, init) =>
      Promise.resolve(
        init.method === "POST"
          ? reserveResponse()
          : new Response(
              JSON.stringify({ hash: "b".repeat(64), ref: otherRef }),
              {
                status: 200,
              },
            ),
      );
    const service = serviceFor(fetchImpl, "org-jwt");
    const handle = await service.reserve({
      clientHash: HASH_A,
      sizeBytes: 3,
      mimeType: "application/pdf",
      fileName: "a.pdf",
    });
    await expect(handle.send(new Blob(["abc"]))).rejects.toThrow(
      /Another file reference came back/,
    );
  });

  it("throws AttachmentAlreadyExists on a 409 dedup, with the ref derived from the local hash and not the 409 body, so Connect skips the byte transfer", async () => {
    const fetchImpl: OrgAttachmentFetch = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: "already_exists",
            ref: `attachment://v1:${"b".repeat(64)}`,
          }),
          { status: 409 },
        ),
      );
    const service = serviceFor(fetchImpl, "org-jwt");
    await expect(
      service.reserve({
        clientHash: HASH_A,
        sizeBytes: 3,
        mimeType: "application/pdf",
        fileName: "a.pdf",
      }),
    ).rejects.toMatchObject({
      name: "AttachmentAlreadyExists",
      hash: HASH_A,
      ref: REF_A,
    });
  });

  it("downloads a same-origin switchboard target with the bearer token and never follows a redirect", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: OrgAttachmentFetch = (url, init) => {
      calls.push({ url, init });
      if (url.includes("/download-target")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              kind: "switchboard",
              url: "https://org.example/attachments/bytes/a",
              expiresAtUtc: "2026-12-16T00:00:00.000Z",
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response("file-bytes", {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        }),
      );
    };
    const service = serviceFor(fetchImpl, "org-jwt");
    await service.get(REF_A as `attachment://v1:${string}`, {
      documentId: "doc-1",
    });
    // The request for the target carries the token too.
    expect(calls[0]?.init.redirect).toBe("error");
    expect(calls[0]?.init.headers).toMatchObject({
      Authorization: "Bearer org-jwt",
    });
    expect(calls[1]?.url).toBe("https://org.example/attachments/bytes/a");
    expect(calls[1]?.init.redirect).toBe("error");
    expect(calls[1]?.init.headers).toMatchObject({
      Authorization: "Bearer org-jwt",
    });
  });

  it("asks whether a file exists with the bearer token and never follows a redirect", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: OrgAttachmentFetch = (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(null, { status: 404 }));
    };
    const service = serviceFor(fetchImpl, "org-jwt");
    await expect(
      service.stat(REF_A as `attachment://v1:${string}`, {
        documentId: "doc-1",
      }),
    ).rejects.toMatchObject({ name: "AttachmentNotFound" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `https://org.example/attachments/${HASH_A}?documentId=doc-1`,
    );
    expect(calls[0]?.init.method).toBe("HEAD");
    expect(calls[0]?.init.redirect).toBe("error");
    expect(calls[0]?.init.headers).toMatchObject({
      Authorization: "Bearer org-jwt",
    });
  });

  it("refuses to send the bearer token to a switchboard download target on another origin", async () => {
    const calls: string[] = [];
    const fetchImpl: OrgAttachmentFetch = (url) => {
      calls.push(url);
      if (url.includes("/download-target")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              kind: "switchboard",
              url: "https://evil.example/steal",
              expiresAtUtc: "2026-12-16T00:00:00.000Z",
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("bytes", { status: 200 }));
    };
    const service = serviceFor(fetchImpl, "org-jwt");
    await expect(
      service.get(REF_A as `attachment://v1:${string}`, {
        documentId: "doc-1",
      }),
    ).rejects.toMatchObject({ name: "AttachmentTransferError" });
    expect(calls.some((url) => url.startsWith("https://evil.example"))).toBe(
      false,
    );
  });
});

describe("uploadEvidencePlan", () => {
  const planFor = (file: File): EvidenceUploadPlan => ({
    uploads: [
      {
        itemId: "slot-1",
        kind: "baseInvoice",
        label: "Invoice.pdf",
        file,
        fileName: "Invoice.pdf",
        mimeType: "application/pdf",
      },
    ],
    ready: [],
    missingFileItems: [],
    skippedCount: 0,
  });

  it("hashes and uploads every selected file through Connect's attachment client and reports progress", async () => {
    const file = new File(["pdf-bytes"], "Invoice.pdf", {
      type: "application/pdf",
    });
    const plan = planFor(file);

    const progressEvents: Array<{
      itemId: string;
      stage: string;
      percent: number;
    }> = [];
    const client = {
      preprocess: vi.fn(() =>
        Promise.resolve({
          ref: REF_A,
          hash: HASH_A,
          sizeBytes: 9,
          options: {
            clientHash: HASH_A,
            sizeBytes: 9,
            mimeType: "application/pdf",
            fileName: "Invoice.pdf",
          },
          blob: file,
        }),
      ),
      upload: vi.fn(
        (
          _input: unknown,
          opts?: { onProgress?: (p: Record<string, unknown>) => void },
        ) => {
          opts?.onProgress?.({
            stage: "reserving",
            loaded: 0,
            total: 9,
            indeterminate: true,
          });
          opts?.onProgress?.({
            stage: "uploading",
            loaded: 5,
            total: 9,
            indeterminate: false,
          });
          opts?.onProgress?.({
            stage: "done",
            loaded: 9,
            total: 9,
            indeterminate: false,
          });
          return Promise.resolve({
            hash: HASH_A,
            ref: REF_A,
            header: {
              hash: HASH_A,
              mimeType: "application/pdf",
              fileName: "Invoice.pdf",
              sizeBytes: 9,
              extension: "pdf",
              status: "available",
              source: "local",
              createdAtUtc: "2026-12-15T22:00:00.000Z",
              lastAccessedAtUtc: "2026-12-15T22:00:00.000Z",
              expiresAtUtc: null,
            },
          });
        },
      ),
    } as unknown as OrgAttachmentClient;

    const result = await uploadEvidencePlan({
      client,
      plan,
      onItemProgress: (e) =>
        progressEvents.push({
          itemId: e.itemId,
          stage: e.stage,
          percent: e.percent,
        }),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.evidence).toEqual([
        { ref: REF_A, kind: "baseInvoice", label: "Invoice.pdf" },
      ]);
      expect(result.uploadedRefsByItemId.get("slot-1")).toBe(REF_A);
    }
    expect(progressEvents.map((p) => p.stage)).toEqual([
      "hashing",
      "reserving",
      "uploading",
      "done",
    ]);
    expect(progressEvents[2]?.percent).toBe(56);
  });

  it("fails an item whose upload result ref differs from the locally computed ref", async () => {
    const file = new File(["pdf-bytes"], "Invoice.pdf", {
      type: "application/pdf",
    });
    const plan = planFor(file);
    const client = {
      preprocess: vi.fn(() =>
        Promise.resolve({ ref: REF_A, hash: HASH_A, sizeBytes: 9, blob: file }),
      ),
      upload: vi.fn(() =>
        Promise.resolve({
          hash: "b".repeat(64),
          ref: `attachment://v1:${"b".repeat(64)}`,
        }),
      ),
    } as unknown as OrgAttachmentClient;

    const result = await uploadEvidencePlan({ client, plan });
    expect(result.ok).toBe(false);
    expect(result.uploadedRefsByItemId.size).toBe(0);
  });
});

describe("organization attachment refs", () => {
  it("refuses to stat a ref of any version but v1, before any request", async () => {
    const fetchImpl: OrgAttachmentFetch = vi.fn(() =>
      Promise.resolve(new Response("Not found", { status: 404 })),
    );
    const service = serviceFor(fetchImpl, "org-jwt-token");
    for (const version of ["v0", "v2"]) {
      await expect(
        service.stat(`attachment://${version}:${HASH_A}` as never, {
          documentId: "doc-1",
        }),
      ).rejects.toMatchObject({ name: "InvalidAttachmentRef" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
