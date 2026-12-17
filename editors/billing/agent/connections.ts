import type { AiConnection } from "@powerhousedao/reactor-browser/ai";
import { preferences, type Connection } from "./openrouter.js";

export type OwnModel = {
  baseUrl: string;
  apiKey: string | null;
  model: string;
};
export type Answerer = Connection | OwnModel;
export const credential = (value: Answerer) =>
  "apiKey" in value ? value.apiKey : value.key;

// Server conventions and model discovery follow Atelier's kit/chat/connections.
export const LOCAL_SERVERS = [
  // The first is what the connect form starts with: the port llama.cpp's
  // server and others like it use.
  { id: "local", label: "This computer", baseUrl: "http://127.0.0.1:8080/v1" },
  { id: "ollama", label: "Ollama", baseUrl: "http://localhost:11434/v1" },
  { id: "lmstudio", label: "LM Studio", baseUrl: "http://localhost:1234/v1" },
] as const;

export type ServerKind = (typeof LOCAL_SERVERS)[number]["id"] | "other";

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?$/i;

/**
 * What people paste is rarely the exact base: a bare origin, a URL with the
 * `/chat/completions` tail, a host without a scheme. This is the base every
 * OpenAI-compatible server exposes, `…/v1`, with http for a local host
 * (nobody runs TLS on localhost:11434) and https for any other.
 */
export function normalizeBaseUrl(raw: string): string {
  let text = raw.trim();
  if (!text || /^https?:\/*$/i.test(text)) return "";
  if (/^[a-z][\w+.-]*:\/\//i.test(text) && !/^https?:\/\//i.test(text))
    return "";
  if (!/^https?:\/\//i.test(text)) {
    const host = text.split(/[/?#]/)[0];
    text = `${LOCAL_HOST.test(host) ? "http" : "https"}://${text}`;
  }
  try {
    const url = new URL(text);
    if (url.username || url.password) return "";
    const path = url.pathname
      .replace(/\/+$/, "")
      .replace(/\/chat\/completions$/i, "")
      .replace(/\/+$/, "");
    return url.origin + (path || "/v1");
  } catch {
    return "";
  }
}

/** Recognize Atelier’s local addresses. A proxy may still forward traffic. */
export function isLocalEndpoint(url: string): boolean {
  try {
    return LOCAL_HOST.test(new URL(url).host);
  } catch {
    return false;
  }
}

/** A server by its host and port, for the header and the menu. */
export function hostLabel(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** Which local server a base URL is, by its usual port; the hint on what it needs follows. */
export function serverKind(baseUrl: string): ServerKind {
  try {
    const url = new URL(baseUrl);
    if (!isLocalEndpoint(baseUrl)) return "other";
    if (url.port === "8080") return "local";
    if (url.port === "11434") return "ollama";
    if (url.port === "1234") return "lmstudio";
    return "other";
  } catch {
    return "other";
  }
}

/** A model as an OpenAI-compatible `/models` listing names it. */
export interface ListedModel {
  id: string;
  name: string;
}

/**
 * The models in a server's `/models` answer: OpenAI's `{ data: [{ id }] }`,
 * the `{ models: [...] }` some servers give, ids alone or objects, sorted by
 * name. Anything else lists nothing.
 */
export function parseModelList(answer: unknown): ListedModel[] {
  const body =
    answer && typeof answer === "object"
      ? (answer as { data?: unknown; models?: unknown })
      : {};
  const list: unknown[] = Array.isArray(body.data)
    ? body.data
    : Array.isArray(body.models)
      ? body.models
      : [];
  return list
    .map((entry): ListedModel | null => {
      if (typeof entry === "string")
        return entry ? { id: entry, name: entry } : null;
      if (!entry || typeof entry !== "object") return null;
      const { id, name, model } = entry as Record<string, unknown>;
      const key =
        typeof id === "string" && id
          ? id
          : typeof model === "string" && model
            ? model
            : null;
      if (!key) return null;
      return { id: key, name: typeof name === "string" && name ? name : key };
    })
    .filter((entry): entry is ListedModel => entry !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** How many models a picker shows at once; the search finds the others. */
export const SHOWN_MODELS = 60;

/**
 * The models a search finds: each word of it in the model's id or name, in
 * any order and any case ("claude haiku" finds "anthropic/claude-haiku-5.5"),
 * the first `limit` of them. An empty search finds all.
 */
export function searchModels(
  models: readonly ListedModel[],
  query: string,
  limit = SHOWN_MODELS,
): ListedModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return models
    .filter((model) => {
      const text = `${model.id} ${model.name}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .slice(0, limit);
}

/**
 * The models OpenRouter offers that can call tools, which the agent needs to
 * read and change anything. The list is public: no key is sent to get it.
 */
export async function openRouterModels(
  signal?: AbortSignal,
): Promise<ListedModel[]> {
  const response = await fetch("https://openrouter.ai/api/v1/models", {
    signal,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw new Error("OpenRouter did not list its models");
  const body = (await response.json()) as { data?: unknown };
  const data = Array.isArray(body.data) ? (body.data as unknown[]) : [];
  return parseModelList({
    data: data.filter((entry) => {
      const supported = (entry as { supported_parameters?: unknown } | null)
        ?.supported_parameters;
      // An entry that does not say what it supports is kept, not hidden.
      return !Array.isArray(supported) || supported.includes("tools");
    }),
  });
}

function validEndpoint(baseUrl: string, key: string | null) {
  return (
    !!baseUrl &&
    normalizeBaseUrl(baseUrl) === baseUrl &&
    (!key || !baseUrl.includes(key))
  );
}

function request(url: string, key: string | null, init: RequestInit) {
  const headers = new Headers(init.headers);
  headers.delete("Authorization");
  if (key) headers.set("Authorization", "Bearer " + key);
  return fetch(url, {
    ...init,
    headers,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
}

export function ownConnection({
  baseUrl,
  apiKey,
  model,
}: OwnModel): AiConnection {
  return {
    baseUrl,
    model,
    async fetch(input, init) {
      const url = input instanceof Request ? input.url : String(input);
      if (
        !validEndpoint(baseUrl, apiKey) ||
        url !== baseUrl + "/chat/completions" ||
        typeof init?.body !== "string" ||
        (apiKey &&
          (init.body.includes(apiKey) ||
            init.body.includes(JSON.stringify(apiKey).slice(1, -1))))
      )
        throw new Error("Invalid chat request");
      try {
        return await request(url, apiKey, init);
      } catch {
        init.signal?.throwIfAborted();
        throw new Error("Could not reach the model server");
      }
    },
  };
}

/**
 * Where Billing's pass-through listens when the person runs it
 * (scripts/local-model-proxy.mjs): the way to a local server that sends no
 * CORS headers, which a web page cannot call directly.
 */
export const PASS_THROUGH = "http://127.0.0.1:8081";

const sameMachine = (host: string) =>
  host.replace(/^(localhost|\[::1\]|0\.0\.0\.0)(?=:|$)/i, "127.0.0.1");

/**
 * The pass-through's address for a local server, when one is running and
 * says it stands in front of exactly that server; otherwise null.
 */
async function passThroughFor(baseUrl: string, signal?: AbortSignal) {
  try {
    const response = await request(
      PASS_THROUGH + "/__billing-pass-through",
      null,
      { signal },
    );
    if (!response.ok) return null;
    const { target } = (await response.json()) as { target?: unknown };
    if (typeof target !== "string") return null;
    const wanted = new URL(baseUrl);
    const fronted = new URL(target);
    return wanted.protocol === fronted.protocol &&
      sameMachine(wanted.host) === sameMachine(fronted.host)
      ? PASS_THROUGH + wanted.pathname
      : null;
  } catch {
    return null;
  }
}

type Trial =
  | {
      baseUrl: string;
      listed: ListedModel[];
      /** The address the person gave, when it is reached by the pass-through. */
      through?: string;
    }
  | { problem: "invalid" | "unreachable" | "refused" | "failed" };
async function tryDirect(
  baseUrl: string,
  apiKey: string | null,
  signal?: AbortSignal,
): Promise<Trial> {
  try {
    const response = await request(baseUrl + "/models", apiKey, { signal });
    if (response.status === 401 || response.status === 403)
      return { problem: "refused" };
    if (response.status === 404 || response.status === 405)
      return { baseUrl, listed: [] };
    if (!response.ok) return { problem: "failed" };
    const listed = parseModelList(await response.json().catch(() => null));
    return {
      baseUrl,
      listed: listed.filter(
        (item) =>
          !apiKey || (!item.id.includes(apiKey) && !item.name.includes(apiKey)),
      ),
    };
  } catch {
    return { problem: "unreachable" };
  }
}
/**
 * Asks a server for its models before it is kept. A server on this machine
 * that does not answer this page is tried once more through the pass-through,
 * when one is running in front of it.
 */
export async function tryServer(
  raw: string,
  apiKey: string | null,
  signal?: AbortSignal,
): Promise<Trial> {
  const baseUrl = normalizeBaseUrl(raw);
  if (!validEndpoint(baseUrl, apiKey)) return { problem: "invalid" };
  const direct = await tryDirect(baseUrl, apiKey, signal);
  if (
    !("problem" in direct) ||
    direct.problem !== "unreachable" ||
    !isLocalEndpoint(baseUrl) ||
    baseUrl.startsWith(PASS_THROUGH + "/")
  )
    return direct;
  const via = await passThroughFor(baseUrl, signal);
  if (!via) return direct;
  const relayed = await tryDirect(via, apiKey, signal);
  return "problem" in relayed ? direct : { ...relayed, through: baseUrl };
}

export type Connections = {
  router: Connection | null;
  own: OwnModel[];
  active: string | null;
};
export function selected({ router, own, active }: Connections) {
  return active === "openrouter"
    ? router
    : (own.find((item) => item.baseUrl === active) ?? null);
}
export function keep(state: Connections, item: OwnModel): Connections {
  return {
    ...state,
    active: item.baseUrl,
    own: [
      item,
      ...state.own.filter((other) => other.baseUrl !== item.baseUrl),
    ].slice(0, 5),
  };
}

type Servers = Pick<Connections, "active" | "own">;
const memory = new Map<string, Servers>();
function isServer(item: OwnModel | null) {
  return (
    item &&
    typeof item.baseUrl === "string" &&
    typeof item.model === "string" &&
    item.model &&
    (item.apiKey === null || typeof item.apiKey === "string") &&
    validEndpoint(item.baseUrl, item.apiKey)
  );
}

export function connections(person: string) {
  const legacy = preferences(person);
  const id = "billing:chat-servers:" + person.toLowerCase();
  return {
    read(): Connections {
      const router = legacy.read();
      const fallback = memory.get(id);
      if (fallback) return { router, ...fallback };
      try {
        const saved = JSON.parse(
          window.localStorage.getItem(id) ?? "null",
        ) as Servers | null;
        if (saved)
          return {
            router,
            active: saved.active,
            own: saved.own.filter(isServer).slice(0, 5),
          };
      } catch {
        // Old OpenRouter-only settings also have a page-memory fallback.
      }
      return { router, own: [], active: router ? "openrouter" : null };
    },
    save({ router, own, active }: Connections) {
      const previous = legacy.read();
      const ok =
        (previous?.key === router?.key && previous?.model === router?.model) ||
        legacy.save(router);
      try {
        window.localStorage.setItem(id, JSON.stringify({ active, own }));
        memory.delete(id);
        return ok;
      } catch {
        memory.set(id, { active, own });
        return false;
      }
    },
  };
}
