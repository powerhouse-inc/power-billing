/**
 * Where a private draft's files live (ADR 0020).
 *
 * - Device-only drafts: this browser's IndexedDB, one database per account,
 *   keyed by the sha256 of the bytes (the same hash as the draft's
 *   `attachment://v1:<sha256>` reference). Nothing goes over the network.
 * - Personal Switchboard drafts: that Switchboard's attachments service, at
 *   the origin the contributor confirmed, named explicitly. Every call first
 *   runs the draft's write check, which refuses a host serving the
 *   organization.
 *
 * Each store is an attachment service, so the invoice editor's own file
 * buttons use it unchanged while Billing has the draft open
 * (`openDraftAttachments`). The draft records only the references, through
 * the invoice model's own operations; name, type and size stay with the bytes.
 */
import { createOrgAttachmentService } from "../lib/orgAttachments.js";
import type { TokenProvider } from "../lib/billingClient.js";
import type {
  AttachmentService,
  OrgAttachmentFetch,
} from "../lib/orgAttachments.js";
import type { DraftLocation } from "./workspace.js";

const REF_RE = /^attachment:\/\/v1:([0-9a-f]{64})$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const RESERVATION_TTL_MS = 24 * 60 * 60 * 1000;
const FALLBACK_MIME_TYPE = "application/octet-stream";

export const FILE_NOT_ON_DEVICE = "File not on this device. Attach it again.";
export const FILE_NOT_ON_PERSONAL =
  "We can't load this file from your personal drive. Try again later, or attach it again.";
export const DEVICE_STORAGE_FULL =
  "This device has no room for this file. Free some space and try again.";

type ReserveOptions = Parameters<AttachmentService["reserve"]>[0];
type Upload = Awaited<ReturnType<AttachmentService["reserve"]>>;
type Header = Awaited<ReturnType<AttachmentService["stat"]>>;
type AttachmentRef = Parameters<AttachmentService["stat"]>[0];

/** A file as kept in browser storage. */
export interface StoredFile {
  blob: Blob;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAtUtc: string;
}

/** Byte storage for device-only drafts, keyed by sha256. */
export interface FileBytesBackend {
  get(hash: string): Promise<StoredFile | undefined>;
  put(hash: string, file: StoredFile): Promise<void>;
  /** Removes the bytes; removing bytes that are not there changes nothing. */
  delete(hash: string): Promise<void>;
}

const REFS_IN_TEXT = /attachment:\/\/v1:([0-9a-f]{64})/g;

/**
 * The sha256 of every `attachment://v1:` reference anywhere in `value` (a
 * document's state, its operations), each once.
 */
export function attachmentHashesIn(value: unknown): string[] {
  // `JSON.stringify` gives undefined for undefined or a function.
  const text = String(JSON.stringify(value ?? null));
  const hashes = new Set<string>();
  for (const match of text.matchAll(REFS_IN_TEXT)) {
    if (match[1]) hashes.add(match[1]);
  }
  return [...hashes];
}

function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function hashOfRef(ref: string): string {
  const match = REF_RE.exec(ref);
  if (!match?.[1]) {
    throw namedError("InvalidAttachmentRef", "Not a v1 attachment reference.");
  }
  return match[1];
}

async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await blob.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function extensionOf(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 && dot < fileName.length - 1
    ? fileName.slice(dot + 1).toLowerCase()
    : null;
}

function headerOf(hash: string, file: StoredFile): Header {
  return {
    hash,
    mimeType: file.mimeType,
    fileName: file.fileName,
    sizeBytes: file.sizeBytes,
    extension: extensionOf(file.fileName),
    status: "available",
    source: "local",
    createdAtUtc: file.createdAtUtc,
    lastAccessedAtUtc: file.createdAtUtc,
    expiresAtUtc: null,
  };
}

function isQuotaError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "QuotaExceededError"
  );
}

/**
 * An attachment service over browser storage. Uploads are hash-first, as the
 * attachment client makes them: the bytes are kept only when they match the
 * declared size and hash. Reads ignore the document id; the guard in
 * `attachments.ts` decides which document may read.
 */
export function createDeviceAttachmentService(
  backend: FileBytesBackend,
  now: () => Date = () => new Date(),
): AttachmentService {
  async function load(ref: AttachmentRef): Promise<[string, StoredFile]> {
    const hash = hashOfRef(ref);
    const file = await backend.get(hash);
    if (!file) throw namedError("AttachmentNotFound", FILE_NOT_ON_DEVICE);
    return [hash, file];
  }

  return {
    reserve(options: ReserveOptions): Promise<Upload> {
      if (
        options.clientHash === undefined ||
        !HASH_RE.test(options.clientHash)
      ) {
        return Promise.reject(
          new Error("Files in private drafts are hashed before they are kept."),
        );
      }
      const hash = options.clientHash;
      const sizeBytes = options.sizeBytes;
      const mimeType = options.mimeType.trim() || FALLBACK_MIME_TYPE;
      const fileName = options.fileName.trim() || "attachment";
      const ref = `attachment://v1:${hash}` as const;
      const upload: Upload = {
        reservationId: `device-${hash.slice(0, 16)}-${now().getTime()}`,
        ref,
        expiresAtUtc: new Date(
          now().getTime() + RESERVATION_TTL_MS,
        ).toISOString(),
        async send(data, sendOptions) {
          sendOptions?.signal?.throwIfAborted();
          const raw =
            data instanceof Blob ? data : await new Response(data).blob();
          if (raw.size !== sizeBytes) {
            throw namedError(
              "SizeMismatch",
              "The file changed while it was being kept. Try again.",
            );
          }
          if ((await sha256Hex(raw)) !== hash) {
            throw namedError(
              "HashMismatch",
              "The file changed while it was being kept. Try again.",
            );
          }
          sendOptions?.signal?.throwIfAborted();
          const stored: StoredFile = {
            blob: new Blob([raw], { type: mimeType }),
            fileName,
            mimeType,
            sizeBytes,
            createdAtUtc: now().toISOString(),
          };
          try {
            await backend.put(hash, stored);
          } catch (error) {
            throw isQuotaError(error)
              ? namedError("UploadTooLarge", DEVICE_STORAGE_FULL)
              : error;
          }
          sendOptions?.onProgress?.(sizeBytes, sizeBytes);
          return { hash, ref, header: headerOf(hash, stored) };
        },
      };
      return Promise.resolve(upload);
    },
    async stat(ref) {
      const [hash, file] = await load(ref);
      return headerOf(hash, file);
    },
    async get(ref) {
      const [hash, file] = await load(ref);
      return { header: headerOf(hash, file), body: file.blob.stream() };
    },
    getDownloadTarget() {
      return Promise.reject(
        new Error("Files kept on this device have no download link."),
      );
    },
  };
}

function abortedError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === "string" && reason.trim()) return new Error(reason);
  return new Error("Private draft file transfer was cancelled.");
}

function combineSignals(
  a?: AbortSignal,
  b?: AbortSignal,
): { signal?: AbortSignal; cleanup: () => void } {
  if (!a) return { signal: b, cleanup: () => undefined };
  if (!b) return { signal: a, cleanup: () => undefined };
  const controller = new AbortController();
  const forwardA = () => controller.abort(abortedError(a));
  const forwardB = () => controller.abort(abortedError(b));
  if (a.aborted) {
    forwardA();
    return { signal: controller.signal, cleanup: () => undefined };
  }
  if (b.aborted) {
    forwardB();
    return { signal: controller.signal, cleanup: () => undefined };
  }
  a.addEventListener("abort", forwardA, { once: true });
  b.addEventListener("abort", forwardB, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      a.removeEventListener("abort", forwardA);
      b.removeEventListener("abort", forwardB);
    },
  };
}

/**
 * Runs `checkWrite` before every call AND immediately before committing bytes
 * in a reserved upload's `send`. When `options.signal` aborts (access closed
 * or session ended), pending calls and in-flight sends are cancelled (M7).
 */
export function withWriteCheck(
  service: AttachmentService,
  checkWrite: () => string | null | Promise<string | null>,
  options?: { signal?: AbortSignal },
): AttachmentService {
  const accessSignal = options?.signal;
  const ensureAllowed = async (callSignal?: AbortSignal): Promise<void> => {
    if (accessSignal?.aborted) throw abortedError(accessSignal);
    if (callSignal?.aborted) throw abortedError(callSignal);
    const problem = await checkWrite();
    if (problem !== null) throw new Error(problem);
    if (accessSignal?.aborted) throw abortedError(accessSignal);
    if (callSignal?.aborted) throw abortedError(callSignal);
  };
  const checked = async <T>(
    run: (signal?: AbortSignal) => Promise<T>,
    callSignal?: AbortSignal,
  ): Promise<T> => {
    await ensureAllowed(callSignal);
    const { signal, cleanup } = combineSignals(accessSignal, callSignal);
    try {
      return await run(signal);
    } finally {
      cleanup();
    }
  };
  return {
    async reserve(reserveOptions) {
      const upload = await checked(() => service.reserve(reserveOptions));
      return {
        ...upload,
        send: (data, sendOptions) =>
          checked(
            (signal) =>
              upload.send(
                data,
                signal ? { ...sendOptions, signal } : sendOptions,
              ),
            sendOptions?.signal,
          ),
      };
    },
    stat: (ref, statOptions) => checked(() => service.stat(ref, statOptions)),
    get: (ref, getOptions) => {
      const callSignal =
        getOptions instanceof AbortSignal ? getOptions : getOptions?.signal;
      return checked((signal) => {
        if (!signal) return service.get(ref, getOptions);
        const nextOptions =
          getOptions instanceof AbortSignal
            ? signal
            : { ...getOptions, signal };
        return service.get(ref, nextOptions);
      }, callSignal);
    },
    getDownloadTarget: (ref, targetOptions) =>
      checked(
        (signal) =>
          service.getDownloadTarget(
            ref,
            signal ? { ...targetOptions, signal } : targetOptions,
          ),
        targetOptions.signal,
      ),
  };
}

/**
 * The personal Switchboard's attachments service, at the origin the
 * contributor confirmed. Not Connect's first remote backend.
 */
export function createPersonalAttachmentService(input: {
  origin: string;
  getToken: TokenProvider;
  checkWrite: () => string | null | Promise<string | null>;
  signal?: AbortSignal;
  fetchImpl?: OrgAttachmentFetch;
}): AttachmentService {
  return withWriteCheck(
    createOrgAttachmentService({
      baseUrl: new URL(input.origin).origin,
      getToken: input.getToken,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    }),
    input.checkWrite,
    { signal: input.signal },
  );
}

export type DraftFileRead =
  | { kind: "found"; file: File }
  | { kind: "missing"; reason: string };

/** Reads a draft file's bytes back as a File, or says why it is missing. */
export async function readDraftFile(
  service: AttachmentService,
  ref: string,
  documentId: string,
  location: DraftLocation,
): Promise<DraftFileRead> {
  const missing: DraftFileRead = {
    kind: "missing",
    reason: location === "device" ? FILE_NOT_ON_DEVICE : FILE_NOT_ON_PERSONAL,
  };
  if (!REF_RE.test(ref)) return missing;
  try {
    const { header, body } = await service.get(ref as AttachmentRef, {
      documentId,
    });
    const blob = await new Response(body).blob();
    const type = header.mimeType || FALLBACK_MIME_TYPE;
    return {
      kind: "found",
      file: new File([blob], header.fileName || "attachment", { type }),
    };
  } catch {
    return missing;
  }
}

// ---------------------------------------------------------------------------
// IndexedDB backend
// ---------------------------------------------------------------------------

const STORE = "files";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("Browser storage failed."));
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Browser storage failed."));
    tx.onerror = () => reject(tx.error ?? new Error("Browser storage failed."));
  });
}

/** The account's database name: one per account, never shared. */
export function deviceFilesDatabaseName(account: string): string {
  return `ph-billing:private-files:v1:${account}`;
}

/**
 * IndexedDB storage for one account, or null when this browser has none.
 * The database opens on first use.
 */
export function indexedDbFileBackend(
  account: string,
  factory: IDBFactory | undefined = (globalThis as { indexedDB?: IDBFactory })
    .indexedDB,
): FileBytesBackend | null {
  if (!factory) return null;
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(deviceFilesDatabaseName(account), 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        opened = null;
        reject(req.error ?? new Error("Browser storage is not available."));
      };
    });
    return opened;
  };
  return {
    async get(hash) {
      const db = await open();
      const value: unknown = await request(
        db.transaction(STORE, "readonly").objectStore(STORE).get(hash),
      );
      return value as StoredFile | undefined;
    },
    async put(hash, file) {
      const db = await open();
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(file, hash);
      await committed(tx);
    },
    async delete(hash) {
      const db = await open();
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(hash);
      await committed(tx);
    },
  };
}
