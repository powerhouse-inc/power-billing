import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindPHStoreToWindow,
  createPHStore,
  getAttachmentClient,
} from "@powerhousedao/reactor-browser";
import {
  DRAFT_NOT_OPEN_MESSAGE,
  holdPrivateAttachmentService,
  openDraftAttachments,
  readOpenDraftFile,
} from "./attachments.js";
import type { AttachmentServiceSlot } from "./attachments.js";
import {
  createDeviceAttachmentService,
  createPersonalAttachmentService,
} from "./draft-files.js";
import type { FileBytesBackend, StoredFile } from "./draft-files.js";

// reactor-browser decides at import time whether it runs in a browser; give it
// a window so its store setters work under Vitest's Node environment.
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  g.window ??= {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    location: { href: "https://connect.example/" },
  };
});

function slot(initial: unknown) {
  let value = initial;
  const s: AttachmentServiceSlot = {
    get: () => value as never,
    set: (next) => {
      value = next;
    },
  };
  return { s, current: () => value };
}

function memoryBackend() {
  const files = new Map<string, StoredFile>();
  const backend: FileBytesBackend = {
    get: (hash) => Promise.resolve(files.get(hash)),
    put: (hash, file) => {
      files.set(hash, file);
      return Promise.resolve();
    },
    delete: (hash) => {
      files.delete(hash);
      return Promise.resolve();
    },
  };
  return { backend, files };
}

const hashOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const refOf = (text: string) => `attachment://v1:${hashOf(text)}` as const;

/** Connect's own service, pointing at the organization's Switchboard. */
function organizationService() {
  return {
    reserve: vi.fn(() => Promise.reject(new Error("organization reserve"))),
    stat: vi.fn(() => Promise.reject(new Error("organization stat"))),
    get: vi.fn(() => Promise.reject(new Error("organization get"))),
    getDownloadTarget: vi.fn(() =>
      Promise.reject(new Error("organization target")),
    ),
  };
}

describe("holdPrivateAttachmentService", () => {
  it("refuses attachment uploads and reads while no private draft is open in Billing, then restores the organization service", async () => {
    const organization = { name: "organization attachment service" };
    const { s, current } = slot(organization);
    const release = holdPrivateAttachmentService(s);
    const held = current() as {
      reserve: (o: unknown) => Promise<unknown>;
      get: (r: unknown, o?: unknown) => Promise<unknown>;
    };
    expect(held).not.toBe(organization);
    await expect(held.reserve({})).rejects.toThrow(/private/i);
    await expect(held.get("attachment://x")).rejects.toThrow(/private/i);
    release();
    expect(current()).toBe(organization);
  });

  it("leaves a service someone else installed later in place", () => {
    const { s, current } = slot(undefined);
    const release = holdPrivateAttachmentService(s);
    const replacement = { name: "installed by another view" };
    s.set(replacement as never);
    release();
    expect(current()).toBe(replacement);
  });
});

describe("files in the open private draft (ADR 0020)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the invoice editor's files in this browser: no byte and no call reaches the organization while drafting", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network")));
    vi.stubGlobal("fetch", fetchSpy);
    const organization = organizationService();
    bindPHStoreToWindow(createPHStore({ attachmentService: organization }));
    const releaseGuard = holdPrivateAttachmentService();
    const { backend, files } = memoryBackend();
    const closeDraft = openDraftAttachments({
      draftId: "draft-device",
      location: "device",
      service: createDeviceAttachmentService(backend),
    });
    try {
      // The invoice editor's own path: Connect's client over the global
      // service, hash first without a document id, then upload, then view.
      const client = getAttachmentClient();
      expect(client).toBeDefined();
      const file = new File(["%PDF-taxi"], "taxi.pdf", {
        type: "application/pdf",
      });
      const prepared = await client!.preprocess(file);
      const uploaded = await client!.upload({ preprocessed: prepared });
      expect(uploaded.ref).toBe(refOf("%PDF-taxi"));
      expect(files.has(hashOf("%PDF-taxi"))).toBe(true);
      const { blob } = await client!.downloadBlob({
        documentId: "draft-device",
        ref: uploaded.ref,
      });
      expect(await blob.text()).toBe("%PDF-taxi");

      expect(organization.reserve).not.toHaveBeenCalled();
      expect(organization.stat).not.toHaveBeenCalled();
      expect(organization.get).not.toHaveBeenCalled();
      expect(organization.getDownloadTarget).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();

      // The published snapshot, or any other document, still can't read it.
      await expect(
        client!.downloadBlob({
          documentId: "published-snapshot",
          ref: uploaded.ref,
        }),
      ).rejects.toThrow(/private drafts/);
    } finally {
      closeDraft();
      releaseGuard();
    }
  });

  it("sends a personal draft's files only to the personal Switchboard, never to the organization's", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      if (init.method === "POST") {
        return new Response(JSON.stringify({ reservationId: "res-1" }), {
          status: 201,
        });
      }
      const bytes = new Uint8Array(
        await new Response(init.body as Blob).arrayBuffer(),
      );
      const hash = createHash("sha256").update(bytes).digest("hex");
      return new Response(
        JSON.stringify({ hash, ref: `attachment://v1:${hash}` }),
        { status: 200 },
      );
    });
    const globalFetch = vi.fn(() => Promise.reject(new Error("network")));
    vi.stubGlobal("fetch", globalFetch);
    const organization = organizationService();
    bindPHStoreToWindow(createPHStore({ attachmentService: organization }));
    const releaseGuard = holdPrivateAttachmentService();
    const closeDraft = openDraftAttachments({
      draftId: "draft-personal",
      location: "personal",
      service: createPersonalAttachmentService({
        origin: "https://alice.example",
        getToken: () => Promise.resolve("alice-jwt"),
        checkWrite: () => null,
        fetchImpl,
      }),
    });
    try {
      const client = getAttachmentClient()!;
      const prepared = await client.preprocess(
        new File(["%PDF-hotel"], "hotel.pdf", { type: "application/pdf" }),
      );
      await client.upload({ preprocessed: prepared });
      expect(urls.length).toBeGreaterThan(0);
      expect(
        urls.every((url) => url.startsWith("https://alice.example/")),
      ).toBe(true);
      expect(organization.reserve).not.toHaveBeenCalled();
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      closeDraft();
      releaseGuard();
    }
  });

  it("refuses uploads again once the draft closes, and reads only for the open draft", async () => {
    const { s, current } = slot(undefined);
    const releaseGuard = holdPrivateAttachmentService(s);
    const service = createDeviceAttachmentService(memoryBackend().backend);
    const closeDraft = openDraftAttachments({
      draftId: "draft-a",
      location: "device",
      service,
    });
    const guard = current() as typeof service;
    const reserve = {
      clientHash: hashOf("x"),
      sizeBytes: 1,
      mimeType: "text/plain",
      fileName: "x.txt",
    };
    await expect(
      guard.reserve({ ...reserve, documentId: "another-document" }),
    ).rejects.toThrow(/private drafts/);
    await (await guard.reserve(reserve)).send(new Blob(["x"]));
    await expect(
      guard.stat(refOf("x"), { documentId: "draft-a" }),
    ).resolves.toMatchObject({ fileName: "x.txt" });
    await expect(guard.stat(refOf("x"))).rejects.toThrow(/private drafts/);
    await expect(guard.get(refOf("x"))).rejects.toThrow(/private drafts/);
    await expect(
      guard.getDownloadTarget(refOf("x"), { documentId: "draft-b" }),
    ).rejects.toThrow(/private drafts/);
    expect((await readOpenDraftFile("draft-a", refOf("x"))).kind).toBe("found");
    expect(await readOpenDraftFile("draft-b", refOf("x"))).toEqual({
      kind: "missing",
      reason: DRAFT_NOT_OPEN_MESSAGE,
    });

    closeDraft();
    closeDraft();
    await expect(guard.reserve(reserve)).rejects.toThrow(/private drafts/);
    expect(await readOpenDraftFile("draft-a", refOf("x"))).toEqual({
      kind: "missing",
      reason: DRAFT_NOT_OPEN_MESSAGE,
    });
    releaseGuard();
  });
});
