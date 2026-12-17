import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachmentHashesIn,
  DEVICE_STORAGE_FULL,
  FILE_NOT_ON_DEVICE,
  FILE_NOT_ON_PERSONAL,
  createDeviceAttachmentService,
  createPersonalAttachmentService,
  deviceFilesDatabaseName,
  indexedDbFileBackend,
  readDraftFile,
  withWriteCheck,
} from "./draft-files.js";
import type { FileBytesBackend, StoredFile } from "./draft-files.js";

const hashOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const refOf = (text: string) => `attachment://v1:${hashOf(text)}` as const;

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

async function keep(
  service: ReturnType<typeof createDeviceAttachmentService>,
  text: string,
  fileName: string,
  mimeType = "application/pdf",
) {
  const upload = await service.reserve({
    clientHash: hashOf(text),
    sizeBytes: new Blob([text]).size,
    mimeType,
    fileName,
  });
  return upload.send(new Blob([text]));
}

describe("device file store (ADR 0020)", () => {
  it("keeps a file under its sha256 with its name, type and size, and reads it back", async () => {
    const { backend, files } = memoryBackend();
    const service = createDeviceAttachmentService(backend);
    const result = await keep(service, "%PDF-receipt", "receipt.pdf");
    expect(result.ref).toBe(refOf("%PDF-receipt"));
    expect([...files.keys()]).toEqual([hashOf("%PDF-receipt")]);

    const header = await service.stat(refOf("%PDF-receipt"));
    expect(header).toMatchObject({
      fileName: "receipt.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      extension: "pdf",
      status: "available",
    });
    const read = await readDraftFile(
      service,
      refOf("%PDF-receipt"),
      "draft-1",
      "device",
    );
    expect(read.kind).toBe("found");
    if (read.kind === "found") {
      expect(read.file.name).toBe("receipt.pdf");
      expect(read.file.type).toBe("application/pdf");
      expect(await read.file.text()).toBe("%PDF-receipt");
    }
  });

  it("refuses bytes that do not match the declared hash or size, and keeps nothing", async () => {
    const { backend, files } = memoryBackend();
    const service = createDeviceAttachmentService(backend);
    const wrongHash = await service.reserve({
      clientHash: hashOf("expected"),
      sizeBytes: 8,
      mimeType: "application/pdf",
      fileName: "a.pdf",
    });
    await expect(wrongHash.send(new Blob(["tampered"]))).rejects.toMatchObject({
      name: "HashMismatch",
    });
    const wrongSize = await service.reserve({
      clientHash: hashOf("expected"),
      sizeBytes: 99,
      mimeType: "application/pdf",
      fileName: "a.pdf",
    });
    await expect(wrongSize.send(new Blob(["expected"]))).rejects.toMatchObject({
      name: "SizeMismatch",
    });
    expect(files.size).toBe(0);
  });

  it("stores a file without a type as application/octet-stream, like the submit upload", async () => {
    const { backend } = memoryBackend();
    const service = createDeviceAttachmentService(backend);
    await keep(service, "raw", "notes.bin", "");
    expect((await service.stat(refOf("raw"))).mimeType).toBe(
      "application/octet-stream",
    );
  });

  it("refuses uploads that are not hashed first, and has no download links", async () => {
    const service = createDeviceAttachmentService(memoryBackend().backend);
    await expect(
      service.reserve({ mimeType: "application/pdf", fileName: "a.pdf" }),
    ).rejects.toThrow(/hashed/);
    await expect(
      service.getDownloadTarget(refOf("x"), { documentId: "d" }),
    ).rejects.toThrow(/no download link/);
  });

  it("says plainly when the browser has no room", async () => {
    const quota = new Error("full");
    quota.name = "QuotaExceededError";
    const service = createDeviceAttachmentService({
      get: () => Promise.resolve(undefined),
      put: () => Promise.reject(quota),
      delete: () => Promise.resolve(),
    });
    await expect(keep(service, "big", "big.pdf")).rejects.toThrow(
      DEVICE_STORAGE_FULL,
    );
  });

  it("reports a file whose bytes are not on this device as missing", async () => {
    const service = createDeviceAttachmentService(memoryBackend().backend);
    await expect(service.get(refOf("absent"))).rejects.toMatchObject({
      name: "AttachmentNotFound",
    });
    expect(
      await readDraftFile(service, refOf("absent"), "draft-1", "device"),
    ).toEqual({ kind: "missing", reason: FILE_NOT_ON_DEVICE });
    expect(
      await readDraftFile(service, "https://x.example/a.pdf", "d", "device"),
    ).toEqual({ kind: "missing", reason: FILE_NOT_ON_DEVICE });
  });

  it("uses one database per account and none without IndexedDB", () => {
    expect(deviceFilesDatabaseName("eip155:1:0xabc")).toBe(
      "ph-billing:private-files:v1:eip155:1:0xabc",
    );
    expect(indexedDbFileBackend("eip155:1:0xabc", undefined)).toBeNull();
  });
});

describe("personal Switchboard file store (ADR 0020)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the bytes to the confirmed personal origin, named explicitly", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn((url: string, _init: RequestInit) => {
      calls.push(url);
      return Promise.resolve(
        new Response(JSON.stringify({ reservationId: "r-1" }), {
          status: 201,
        }),
      );
    });
    const service = createPersonalAttachmentService({
      origin: "https://alice.example/d/private",
      getToken: () => Promise.resolve("alice-jwt"),
      checkWrite: () => null,
      fetchImpl,
    });
    await service.reserve({
      clientHash: hashOf("bytes"),
      sizeBytes: 5,
      mimeType: "application/pdf",
      fileName: "a.pdf",
    });
    expect(calls).toEqual(["https://alice.example/attachments/reservations"]);
  });

  it("runs the draft's write check first and contacts nobody when it fails", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response("{}")));
    const service = createPersonalAttachmentService({
      origin: "https://org.example",
      getToken: () => Promise.resolve("jwt"),
      checkWrite: () => "https://org.example serves your organization.",
      fetchImpl,
    });
    await expect(
      service.reserve({
        clientHash: hashOf("bytes"),
        sizeBytes: 5,
        mimeType: "application/pdf",
        fileName: "a.pdf",
      }),
    ).rejects.toThrow(/serves your organization/);
    await expect(
      service.get(refOf("bytes"), { documentId: "draft-1" }),
    ).rejects.toThrow(/serves your organization/);
    await expect(
      service.stat(refOf("bytes"), { documentId: "draft-1" }),
    ).rejects.toThrow(/serves your organization/);
    await expect(
      service.getDownloadTarget(refOf("bytes"), { documentId: "draft-1" }),
    ).rejects.toThrow(/serves your organization/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(
      await readDraftFile(service, refOf("bytes"), "draft-1", "personal"),
    ).toEqual({ kind: "missing", reason: FILE_NOT_ON_PERSONAL });
  });

  it("re-checks write access before sending bytes on reserved device and personal uploads and aborts when access closes (M7)", async () => {
    // Device store: reserve while allowed, then refuse before send.
    let blocked = false;
    let checks = 0;
    let puts = 0;
    const deviceSvc = withWriteCheck(
      createDeviceAttachmentService({
        get: () => Promise.resolve(undefined),
        delete: () => Promise.resolve(),
        put: () => {
          puts += 1;
          return Promise.resolve();
        },
      }),
      () => {
        checks += 1;
        return blocked ? "Draft gained a parent" : null;
      },
    );
    const deviceUpload = await deviceSvc.reserve({
      clientHash: hashOf("abc"),
      sizeBytes: 3,
      mimeType: "text/plain",
      fileName: "a.txt",
    });
    blocked = true;
    await expect(deviceUpload.send(new Blob(["abc"]))).rejects.toThrow(
      "Draft gained a parent",
    );
    expect(checks).toBe(2);
    expect(puts).toBe(0);

    // Personal Switchboard store: reserve POST succeeds, then refuse stops PUT.
    const calls: string[] = [];
    let personalProblem: string | null = null;
    const access = new AbortController();
    const personalSvc = createPersonalAttachmentService({
      origin: "https://alice.example",
      getToken: () => Promise.resolve("jwt"),
      checkWrite: () => personalProblem,
      signal: access.signal,
      fetchImpl: (url, init) => {
        calls.push(`${init.method} ${url}`);
        expect(init.referrerPolicy).toBe("no-referrer");
        return Promise.resolve(
          new Response(JSON.stringify({ reservationId: "r-1" }), {
            status: 201,
          }),
        );
      },
    });
    const personalUpload = await personalSvc.reserve({
      clientHash: hashOf("abc"),
      sizeBytes: 3,
      mimeType: "text/plain",
      fileName: "a.txt",
    });
    personalProblem = "A parent was added";
    await expect(personalUpload.send(new Blob(["abc"]))).rejects.toThrow(
      "A parent was added",
    );
    expect(calls).toEqual([
      "POST https://alice.example/attachments/reservations",
    ]);

    // Closing access aborts pending sends even if checkWrite would pass.
    personalProblem = null;
    access.abort(new Error("Private draft access closed."));
    await expect(personalUpload.send(new Blob(["abc"]))).rejects.toThrow(
      /access closed/i,
    );
    expect(calls).toEqual([
      "POST https://alice.example/attachments/reservations",
    ]);
  });
});

describe("the files a draft refers to (ticket 41)", () => {
  it("finds each v1 reference once, in state or history, and nothing else", () => {
    const a = hashOf("a");
    const b = hashOf("b");
    expect(
      attachmentHashesIn({
        state: {
          baseInvoice: refOf("a"),
          lineItems: [{ receipts: [refOf("b")] }],
        },
        operations: [{ action: { input: { ref: refOf("a") } } }],
        other: ["attachment://v1:short", "https://x.example/a.pdf", null],
      }).sort(),
    ).toEqual([a, b].sort());
    expect(attachmentHashesIn(undefined)).toEqual([]);
  });
});
