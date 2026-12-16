import { createPHStore } from "@powerhousedao/reactor-browser";
import type {
  PHStore,
  setAttachmentService,
  useAttachments,
} from "@powerhousedao/reactor-browser";
import type { Evidence } from "../../../billing/protocol.js";
import type { TokenProvider } from "./billingClient.js";
import type { AttachmentRefString, EvidenceUploadPlan } from "./evidence.js";
import { isAttachmentRef } from "./evidence.js";

const BILLING_SUBGRAPH_SUFFIX = "/graphql/billing-api";
/** Only v1 refs, as billing-api accepts; group 1 is the sha256. */
const REF_PARSE_RE = /^attachment:\/\/v1:([0-9a-f]{64})$/;

export type AttachmentService = NonNullable<
  Parameters<typeof setAttachmentService>[0]
>;

export type OrgAttachmentClient = NonNullable<
  ReturnType<typeof useAttachments>
>;

export type OrgAttachmentFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export interface OrgAttachmentServiceOptions {
  /** Validated Switchboard base URL (e.g. `https://org.example` or `http://127.0.0.1:7392`). */
  baseUrl: string;
  /** Fresh Renown bearer token provider; called on every Switchboard request, never sent to presigned S3 URLs. */
  getToken: TokenProvider;
  /** Optional fetch implementation for testing. */
  fetchImpl?: OrgAttachmentFetch;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]"
  );
}

/**
 * Derive the organization Switchboard attachment base URL strictly from the
 * validated `/graphql/billing-api` endpoint (spec decision 2).
 * Rejects non-loopback HTTP, credentials, query/hash, or non-billing-api paths.
 */
export function deriveOrgAttachmentBaseUrl(
  billingEndpointUrl: string | null | undefined,
): string | null {
  const raw = billingEndpointUrl?.trim();
  if (!raw) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  const loopback = isLoopbackHost(parsed.hostname);
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && loopback)
  ) {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (!pathname.endsWith(BILLING_SUBGRAPH_SUFFIX)) {
    return null;
  }

  const prefix = pathname.slice(
    0,
    pathname.length - BILLING_SUBGRAPH_SUFFIX.length,
  );
  return `${parsed.origin}${prefix}`;
}

function isSameOrigin(candidate: string, base: string): boolean {
  try {
    return new URL(candidate, base).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

function parseHashFromRef(ref: string): string {
  const match = REF_PARSE_RE.exec(ref.trim());
  if (!match?.[1]) {
    throw Object.assign(new Error(`Invalid attachment ref: ${ref}`), {
      name: "InvalidAttachmentRef",
    });
  }
  return match[1];
}

function deriveExtension(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return null;
  const ext = fileName.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,16}$/.test(ext) ? ext : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function makeAttachmentError(
  name: string,
  message: string,
  extra?: Record<string, unknown>,
): Error {
  return Object.assign(new Error(message), { name, ...extra });
}

function parseHeadersMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const headers: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (typeof val === "string") headers[key] = val;
  }
  return headers;
}

function parseHeaderFromResponse(hash: string, response: Response) {
  const now = new Date().toISOString();
  const metaHeader = response.headers.get("Attachment-Metadata");
  if (metaHeader) {
    try {
      const parsed: unknown = JSON.parse(metaHeader);
      if (isRecord(parsed)) {
        const mimeType =
          typeof parsed.mimeType === "string"
            ? parsed.mimeType
            : (response.headers.get("Content-Type") ??
              "application/octet-stream");
        const fileName =
          typeof parsed.fileName === "string" ? parsed.fileName : "attachment";
        const sizeBytes =
          typeof parsed.sizeBytes === "number" &&
          Number.isFinite(parsed.sizeBytes)
            ? parsed.sizeBytes
            : Number(response.headers.get("Content-Length") ?? 0) || 0;
        const extension =
          typeof parsed.extension === "string" ? parsed.extension : null;
        const createdAtUtc =
          typeof parsed.createdAtUtc === "string" ? parsed.createdAtUtc : now;
        const lastAccessedAtUtc =
          typeof parsed.lastAccessedAtUtc === "string"
            ? parsed.lastAccessedAtUtc
            : createdAtUtc;
        return {
          hash,
          mimeType,
          fileName,
          sizeBytes,
          extension,
          status: "available" as const,
          source: "sync" as const,
          createdAtUtc,
          lastAccessedAtUtc,
          expiresAtUtc: null,
        };
      }
    } catch {
      // fall back to standard HTTP headers
    }
  }

  const contentLength = Number(response.headers.get("Content-Length") ?? 0);
  return {
    hash,
    mimeType:
      response.headers.get("Content-Type") ?? "application/octet-stream",
    fileName: "attachment",
    sizeBytes:
      Number.isFinite(contentLength) && contentLength >= 0 ? contentLength : 0,
    extension: null,
    status: "available" as const,
    source: "sync" as const,
    createdAtUtc: now,
    lastAccessedAtUtc: now,
    expiresAtUtc: null,
  };
}

async function toBlobBody(
  data: Blob | ReadableStream<Uint8Array>,
): Promise<Blob> {
  if (data instanceof Blob) return data;
  return new Response(data).blob();
}

function sendWithXhr(params: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Blob;
  onProgress?: (loaded: number, total: number | undefined) => void;
  signal?: AbortSignal;
}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(params.method, params.url, true);
    xhr.responseType = "text";
    for (const [key, value] of Object.entries(params.headers)) {
      xhr.setRequestHeader(key, value);
    }

    const onAbort = () => xhr.abort();
    if (params.signal) {
      if (params.signal.aborted) {
        reject(new DOMException("The operation was aborted", "AbortError"));
        return;
      }
      params.signal.addEventListener("abort", onAbort, { once: true });
    }

    const cleanup = () => {
      params.signal?.removeEventListener("abort", onAbort);
    };

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable
        ? event.total
        : params.body.size || undefined;
      params.onProgress?.(event.loaded, total);
    };

    xhr.onload = () => {
      cleanup();
      const rawHeaders = xhr.getAllResponseHeaders();
      const headers = new Headers();
      for (const line of rawHeaders.trim().split(/[\r\n]+/)) {
        const sep = line.indexOf(":");
        if (sep > 0) {
          headers.append(line.slice(0, sep).trim(), line.slice(sep + 1).trim());
        }
      }
      const status = xhr.status;
      if (status === 0) {
        reject(new TypeError("Network error while uploading attachment"));
        return;
      }
      const body = status === 204 || status === 304 ? null : xhr.responseText;
      resolve(
        new Response(body, {
          status,
          statusText: xhr.statusText,
          headers,
        }),
      );
    };

    xhr.onerror = () => {
      cleanup();
      reject(new TypeError("Network error while uploading attachment"));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("The operation was aborted", "AbortError"));
    };

    xhr.send(params.body);
  });
}

/**
 * Create an `IAttachmentService` bound strictly to the organization Switchboard
 * serving the opened drive (spec decision 2).
 *
 * - Fetches a fresh Renown bearer token per Switchboard request.
 * - Uses `redirect: "error"` on every Switchboard request, uploads included
 *   (a redirect fails the request instead of carrying the bearer token on).
 * - Never sends Switchboard bearer tokens to presigned S3 upload/download targets.
 * - Emits duck-typed Powerhouse error names (`AttachmentAlreadyExists`,
 *   `AttachmentNotFound`, `AttachmentPending`, `AttachmentTransferError`,
 *   `HashMismatch`, `SizeMismatch`) so Connect's `IAttachmentClient` handles
 *   dedup, previews, and downloads identically to Connect's built-in transport.
 */
export function createOrgAttachmentService(
  options: OrgAttachmentServiceOptions,
): AttachmentService {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const getToken = options.getToken;
  const fetchImpl: OrgAttachmentFetch =
    options.fetchImpl ?? ((url, init) => fetch(url, init));
  const useXhrForUploads =
    !options.fetchImpl && typeof XMLHttpRequest !== "undefined";

  async function authHeaders(): Promise<Record<string, string>> {
    const token = await getToken();
    if (!token || !token.trim()) {
      return {};
    }
    return { Authorization: `Bearer ${token.trim()}` };
  }

  async function runUploadRequest(params: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: Blob;
    isSwitchboard: boolean;
    onProgress?: (loaded: number, total: number | undefined) => void;
    signal?: AbortSignal;
  }): Promise<Response> {
    // XHR follows redirects and cannot be told not to, so it is used only for
    // presigned targets, which carry no bearer token. Switchboard requests go
    // through fetch with `redirect: "error"`.
    if (useXhrForUploads && !params.isSwitchboard) {
      return sendWithXhr(params);
    }
    const res = await fetchImpl(params.url, {
      method: params.method,
      headers: params.headers,
      body: params.body,
      referrerPolicy: "no-referrer",
      redirect: params.isSwitchboard ? "error" : "follow",
      signal: params.signal,
    });
    if (res.ok) {
      params.onProgress?.(params.body.size, params.body.size);
    }
    return res;
  }

  const service: AttachmentService = {
    async reserve(reserveOptions) {
      const url = `${baseUrl}/attachments/reservations`;
      const headers = await authHeaders();
      const extension =
        reserveOptions.extension ?? deriveExtension(reserveOptions.fileName);

      const payload: Record<string, unknown> = {
        mimeType: reserveOptions.mimeType,
        fileName: reserveOptions.fileName,
        extension,
      };
      if ("clientHash" in reserveOptions && reserveOptions.clientHash) {
        payload.clientHash = reserveOptions.clientHash;
      }
      if (
        "sizeBytes" in reserveOptions &&
        typeof reserveOptions.sizeBytes === "number"
      ) {
        payload.sizeBytes = reserveOptions.sizeBytes;
      }

      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        referrerPolicy: "no-referrer",
        redirect: "error",
      });

      if (response.status === 409) {
        let errBody: unknown = null;
        try {
          errBody = await response.json();
        } catch {
          // ignore
        }
        const clientHash =
          "clientHash" in reserveOptions ? reserveOptions.clientHash : null;
        if (
          isRecord(errBody) &&
          errBody.error === "already_exists" &&
          typeof clientHash === "string"
        ) {
          // The ref comes from the locally computed hash, never from the server body.
          const ref = `attachment://v1:${clientHash}`;
          throw makeAttachmentError(
            "AttachmentAlreadyExists",
            `Attachment already exists for hash: ${clientHash}`,
            { hash: clientHash, ref },
          );
        }
        throw makeAttachmentError(
          "AttachmentTransferError",
          `Reservation failed with status ${response.status}`,
          { stage: "reserve", status: response.status },
        );
      }

      if (response.status === 413) {
        throw makeAttachmentError(
          "UploadTooLarge",
          "This file is larger than the organization Switchboard allows.",
        );
      }

      if (!response.ok) {
        throw makeAttachmentError(
          "AttachmentTransferError",
          `Attachment reserve request failed with status ${response.status}`,
          { stage: "reserve", status: response.status },
        );
      }

      const json: unknown = await response.json();
      if (
        !isRecord(json) ||
        typeof json.reservationId !== "string" ||
        !json.reservationId
      ) {
        throw new Error(
          "Switchboard reservation response is missing a reservationId.",
        );
      }

      const reservationId = json.reservationId;
      const clientHash =
        "clientHash" in reserveOptions &&
        typeof reserveOptions.clientHash === "string"
          ? reserveOptions.clientHash
          : null;
      const declaredSize =
        "sizeBytes" in reserveOptions &&
        typeof reserveOptions.sizeBytes === "number"
          ? reserveOptions.sizeBytes
          : null;
      const nowIso = new Date().toISOString();
      const createdAtUtc =
        typeof json.createdAtUtc === "string" ? json.createdAtUtc : nowIso;
      const expiresAtUtc =
        typeof json.expiresAtUtc === "string"
          ? json.expiresAtUtc
          : new Date(Date.now() + 86_400_000).toISOString();
      const ref: AttachmentRefString | null = clientHash
        ? `attachment://v1:${clientHash}`
        : null;

      const rawTarget = isRecord(json.uploadTarget) ? json.uploadTarget : null;
      const presignedTarget =
        rawTarget &&
        rawTarget.kind === "presigned-put" &&
        typeof rawTarget.url === "string"
          ? {
              kind: "presigned-put" as const,
              url: rawTarget.url,
              method: "PUT" as const,
              headers: parseHeadersMap(rawTarget.headers),
              expiresAtUtc:
                typeof rawTarget.expiresAtUtc === "string"
                  ? rawTarget.expiresAtUtc
                  : expiresAtUtc,
            }
          : undefined;

      return {
        reservationId,
        ref,
        expiresAtUtc,
        ...(presignedTarget ? { uploadTarget: presignedTarget } : {}),
        async send(data, sendOptions) {
          sendOptions?.signal?.throwIfAborted();
          const body = await toBlobBody(data);
          sendOptions?.signal?.throwIfAborted();

          if (presignedTarget) {
            if (!clientHash || !ref) {
              throw new Error(
                "Presigned upload targets require a hash-first reservation.",
              );
            }
            const res = await runUploadRequest({
              url: presignedTarget.url,
              method: presignedTarget.method,
              headers: { ...presignedTarget.headers },
              body,
              isSwitchboard: false,
              onProgress: sendOptions?.onProgress,
              signal: sendOptions?.signal,
            });
            if (!res.ok) {
              throw makeAttachmentError(
                "AttachmentTransferError",
                `Attachment upload failed with status ${res.status}`,
                { stage: "presigned-put", status: res.status },
              );
            }
            const doneAt = new Date().toISOString();
            return {
              hash: clientHash,
              ref,
              header: {
                hash: clientHash,
                mimeType: reserveOptions.mimeType,
                fileName: reserveOptions.fileName,
                sizeBytes: declaredSize ?? body.size,
                extension,
                status: "available" as const,
                source: "local" as const,
                createdAtUtc,
                lastAccessedAtUtc: doneAt,
                expiresAtUtc: null,
              },
            };
          }

          const uploadUrl = `${baseUrl}/attachments/reservations/${encodeURIComponent(reservationId)}`;
          const uploadAuth = await authHeaders();
          sendOptions?.signal?.throwIfAborted();
          const res = await runUploadRequest({
            url: uploadUrl,
            method: "PUT",
            headers: {
              ...uploadAuth,
              "Content-Type": "application/octet-stream",
            },
            body,
            isSwitchboard: true,
            onProgress: sendOptions?.onProgress,
            signal: sendOptions?.signal,
          });

          if (res.status === 422) {
            let errBody: unknown = null;
            try {
              errBody = await res.json();
            } catch {
              // ignore
            }
            if (isRecord(errBody)) {
              if (
                errBody.error === "hash_mismatch" &&
                typeof errBody.claimed === "string" &&
                typeof errBody.actual === "string"
              ) {
                throw makeAttachmentError(
                  "HashMismatch",
                  "The file changed while uploading. Please try again.",
                  { claimed: errBody.claimed, actual: errBody.actual },
                );
              }
              if (
                errBody.error === "size_mismatch" &&
                typeof errBody.declared === "number" &&
                typeof errBody.actual === "number"
              ) {
                throw makeAttachmentError(
                  "SizeMismatch",
                  "The file size changed while uploading. Please try again.",
                  { declared: errBody.declared, actual: errBody.actual },
                );
              }
            }
          }

          if (!res.ok) {
            throw makeAttachmentError(
              "AttachmentTransferError",
              `Attachment upload failed with status ${res.status}`,
              { stage: "upload", status: res.status },
            );
          }

          const uploaded = (await res.json()) as Awaited<
            ReturnType<
              Awaited<ReturnType<AttachmentService["reserve"]>>["send"]
            >
          >;
          if (clientHash && ref) {
            const echoed: unknown = uploaded;
            if (
              !isRecord(echoed) ||
              echoed.ref !== ref ||
              echoed.hash !== clientHash
            ) {
              throw makeAttachmentError(
                "AttachmentTransferError",
                "Switchboard returned a different file reference than the one uploaded.",
                { stage: "upload", status: res.status },
              );
            }
          }
          return uploaded;
        },
      };
    },

    async stat(ref, statOptions) {
      const hash = parseHashFromRef(ref);
      const documentId = statOptions?.documentId;
      if (!documentId) {
        throw makeAttachmentError(
          "AttachmentNotFound",
          `Attachment not found: ${hash}`,
        );
      }
      const url = `${baseUrl}/attachments/${hash}?documentId=${encodeURIComponent(documentId)}`;
      const headers = await authHeaders();
      const response = await fetchImpl(url, {
        method: "HEAD",
        headers,
        referrerPolicy: "no-referrer",
        redirect: "error",
      });

      if (response.status === 202) {
        const pendingRaw = response.headers.get("Attachment-Pending");
        let expiresAtUtc = new Date().toISOString();
        if (pendingRaw) {
          try {
            const parsed: unknown = JSON.parse(pendingRaw);
            if (isRecord(parsed) && typeof parsed.expiresAtUtc === "string") {
              expiresAtUtc = parsed.expiresAtUtc;
              if (
                typeof parsed.mimeType === "string" &&
                typeof parsed.fileName === "string" &&
                typeof parsed.sizeBytes === "number"
              ) {
                const now = new Date().toISOString();
                return {
                  hash,
                  mimeType: parsed.mimeType,
                  fileName: parsed.fileName,
                  sizeBytes: parsed.sizeBytes,
                  extension: null,
                  status: "pending" as const,
                  source: "sync" as const,
                  createdAtUtc: now,
                  lastAccessedAtUtc: now,
                  expiresAtUtc,
                };
              }
            }
          } catch {
            // fall through to pending throw
          }
        }
        throw makeAttachmentError(
          "AttachmentPending",
          `Attachment pending upload: ${hash}`,
          { hash, expiresAtUtc },
        );
      }

      if (response.status === 404) {
        throw makeAttachmentError(
          "AttachmentNotFound",
          `Attachment not found: ${hash}`,
        );
      }
      if (!response.ok) {
        throw makeAttachmentError(
          "AttachmentTransferError",
          `Attachment stat failed with status ${response.status}`,
          { stage: "stat", status: response.status },
        );
      }

      return parseHeaderFromResponse(hash, response);
    },

    async getDownloadTarget(ref, targetOptions) {
      const hash = parseHashFromRef(ref);
      const expiry =
        targetOptions.expiresIn === undefined
          ? ""
          : `&expiresIn=${encodeURIComponent(String(targetOptions.expiresIn))}`;
      const url = `${baseUrl}/attachments/${hash}/download-target?documentId=${encodeURIComponent(targetOptions.documentId)}${expiry}`;
      const headers = await authHeaders();
      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: targetOptions.signal,
      });

      if (response.status === 404) {
        throw makeAttachmentError(
          "AttachmentNotFound",
          `Attachment not found: ${hash}`,
        );
      }
      if (!response.ok) {
        throw makeAttachmentError(
          "AttachmentTransferError",
          `Attachment download-target request failed with status ${response.status}`,
          { stage: "download-target", status: response.status },
        );
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw makeAttachmentError(
          "AttachmentTransferError",
          "Attachment download-target request returned invalid JSON",
          { stage: "download-target" },
        );
      }

      if (
        !isRecord(body) ||
        (body.kind !== "presigned-get" && body.kind !== "switchboard") ||
        typeof body.url !== "string" ||
        typeof body.expiresAtUtc !== "string"
      ) {
        throw makeAttachmentError(
          "AttachmentTransferError",
          "Attachment download-target response had an unexpected shape",
          { stage: "download-target" },
        );
      }

      return {
        kind: body.kind,
        method: "GET" as const,
        url: body.url,
        headers: parseHeadersMap(body.headers),
        expiresAtUtc: body.expiresAtUtc,
      };
    },

    async get(ref, getOptions) {
      const hash = parseHashFromRef(ref);
      const signal =
        getOptions instanceof AbortSignal ? getOptions : getOptions?.signal;
      const documentId =
        getOptions instanceof AbortSignal ? undefined : getOptions?.documentId;

      if (!documentId) {
        throw makeAttachmentError(
          "AttachmentNotFound",
          "Remote attachment reads require a documentId.",
        );
      }

      const target = await service.getDownloadTarget(ref, {
        documentId,
        signal,
      });

      const isPresigned = target.kind === "presigned-get";
      if (!isPresigned && !isSameOrigin(target.url, baseUrl)) {
        // The bearer token is ambient, not audience-bound: never send it to
        // an origin other than the organization Switchboard.
        throw makeAttachmentError(
          "AttachmentTransferError",
          "Attachment download target is not on the organization Switchboard",
          { stage: "download-target" },
        );
      }
      const extraAuth = isPresigned ? {} : await authHeaders();
      const response = await fetchImpl(target.url, {
        method: "GET",
        headers: {
          ...target.headers,
          ...extraAuth,
        },
        referrerPolicy: "no-referrer",
        redirect: isPresigned ? "follow" : "error",
        signal,
      });

      if (response.status === 202) {
        throw makeAttachmentError(
          "AttachmentPending",
          `Attachment pending upload: ${hash}`,
          { hash, expiresAtUtc: new Date().toISOString() },
        );
      }
      if (response.status === 404) {
        throw makeAttachmentError(
          "AttachmentNotFound",
          `Attachment not found: ${hash}`,
        );
      }
      if (!response.ok) {
        throw makeAttachmentError(
          "AttachmentTransferError",
          `Attachment download failed with status ${response.status}`,
          {
            stage: isPresigned ? "presigned-get" : "download",
            status: response.status,
          },
        );
      }
      if (!response.body) {
        throw new Error("Attachment response body is empty.");
      }

      return {
        header: parseHeaderFromResponse(hash, response),
        body: response.body,
      };
    },
  };

  return service;
}

/**
 * A store holding only the organization attachment service, for
 * `PHStoreProvider`. The attachment hooks read the nearest provider's store, so
 * the organization service never touches Connect's global store or the private
 * draft guard. Without a trusted endpoint the store holds no service, so the
 * hooks return no client instead of falling back to a global one.
 */
export function createOrgAttachmentStore(params: {
  endpointUrl: string | null | undefined;
  getToken: TokenProvider;
  fetchImpl?: OrgAttachmentFetch;
}): PHStore {
  const baseUrl = deriveOrgAttachmentBaseUrl(params.endpointUrl);
  if (!baseUrl) return createPHStore();
  return createPHStore({
    attachmentService: createOrgAttachmentService({
      baseUrl,
      getToken: params.getToken,
      fetchImpl: params.fetchImpl,
    }),
  });
}

export interface UploadEvidenceItemProgressEvent {
  itemId: string;
  stage: "hashing" | "reserving" | "uploading" | "done" | "error";
  percent: number;
  indeterminate: boolean;
  deduped?: boolean;
  ref?: AttachmentRefString;
  error?: string;
}

export type UploadEvidencePlanResult =
  | {
      ok: true;
      evidence: Evidence[];
      uploadedRefsByItemId: Map<string, AttachmentRefString>;
    }
  | {
      ok: false;
      message: string;
      uploadedRefsByItemId: Map<string, AttachmentRefString>;
    };

function toUploadErrorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const err = error as {
      name?: unknown;
      status?: unknown;
      message?: unknown;
    };
    if (err.name === "UploadTooLarge") {
      return "This file exceeds the organization Switchboard size limit.";
    }
    if (err.name === "HashMismatch" || err.name === "SizeMismatch") {
      return "The file changed while uploading. Please try again.";
    }
    if (err.name === "AttachmentTransferError" && err.status === 401) {
      return "Your Renown session was not accepted by the organization Switchboard. Sign in again.";
    }
    if (err.name === "RefMismatch") {
      return "The organization Switchboard returned an unexpected file reference. Try again.";
    }
    if (err.name === "AbortError") {
      return "Upload cancelled.";
    }
  }
  return "Could not upload this file to the organization Switchboard. Check your connection and try again.";
}

/**
 * Hash and upload every file in `plan.uploads` using Connect's `IAttachmentClient`,
 * returning the complete `Evidence[]` list ready for the `submit` command.
 */
export async function uploadEvidencePlan(params: {
  client: OrgAttachmentClient;
  plan: EvidenceUploadPlan;
  onItemProgress?: (event: UploadEvidenceItemProgressEvent) => void;
  signal?: AbortSignal;
}): Promise<UploadEvidencePlanResult> {
  const uploadedRefsByItemId = new Map<string, AttachmentRefString>();
  const uploadedEvidence: Evidence[] = [];
  let failedCount = 0;
  let firstErrorMessage = "";

  for (const task of params.plan.uploads) {
    if (params.signal?.aborted) {
      return {
        ok: false,
        message: "Upload cancelled.",
        uploadedRefsByItemId,
      };
    }

    params.onItemProgress?.({
      itemId: task.itemId,
      stage: "hashing",
      percent: 0,
      indeterminate: true,
    });

    try {
      const preprocessed = await params.client.preprocess(task.file, {
        fileName: task.fileName,
        mimeType: task.mimeType,
      });

      let deduped = false;
      const result = await params.client.upload(
        {
          preprocessed,
          signal: params.signal,
        },
        {
          onProgress: (progress) => {
            if (progress.deduped) deduped = true;
            if (progress.stage === "reserving") {
              params.onItemProgress?.({
                itemId: task.itemId,
                stage: "reserving",
                percent: 0,
                indeterminate: true,
              });
            } else if (progress.stage === "uploading") {
              const percent =
                progress.total && progress.total > 0
                  ? Math.round((progress.loaded / progress.total) * 100)
                  : 0;
              params.onItemProgress?.({
                itemId: task.itemId,
                stage: "uploading",
                percent,
                indeterminate: progress.indeterminate,
              });
            }
          },
        },
      );

      // Submit the locally computed ref; the server's answer must agree.
      const ref = preprocessed.ref;
      if (!isAttachmentRef(ref) || result.ref !== ref) {
        throw makeAttachmentError(
          "RefMismatch",
          "The organization Switchboard returned a different file reference than the one uploaded.",
        );
      }
      uploadedRefsByItemId.set(task.itemId, ref);
      uploadedEvidence.push({
        ref,
        kind: task.kind,
        ...(task.lineItemId ? { lineItemId: task.lineItemId } : {}),
        label: task.label,
      });

      params.onItemProgress?.({
        itemId: task.itemId,
        stage: "done",
        percent: 100,
        indeterminate: false,
        deduped,
        ref,
      });
    } catch (err) {
      const message = toUploadErrorMessage(err);
      failedCount += 1;
      if (!firstErrorMessage) firstErrorMessage = message;
      params.onItemProgress?.({
        itemId: task.itemId,
        stage: "error",
        percent: 0,
        indeterminate: false,
        error: message,
      });
    }
  }

  if (failedCount > 0) {
    return {
      ok: false,
      message:
        failedCount === 1
          ? firstErrorMessage
          : `${failedCount} files could not be uploaded. Fix or remove them and try again.`,
      uploadedRefsByItemId,
    };
  }

  return {
    ok: true,
    evidence: [...params.plan.ready, ...uploadedEvidence],
    uploadedRefsByItemId,
  };
}
