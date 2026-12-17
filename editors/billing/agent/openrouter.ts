import type { AiConnection } from "@powerhousedao/reactor-browser/ai";
export const defaultModel = "anthropic/claude-haiku-5.5";
export type Connection = { key: string; model: string };
const fallback = new Map<string, Connection | null>();
export function preferences(person: string) {
  const id = "billing:openrouter:" + person.toLowerCase();
  return {
    read() {
      if (fallback.has(id)) return fallback.get(id) ?? null;
      try {
        const value = JSON.parse(
          window.localStorage.getItem(id) ?? "null",
        ) as Connection | null;
        if (
          value &&
          typeof value.key === "string" &&
          value.key &&
          typeof value.model === "string" &&
          value.model
        )
          return { key: value.key, model: value.model };
      } catch {
        /* Storage may be unavailable. */
      }
      return null;
    },
    save(value: Connection | null) {
      try {
        if (value) window.localStorage.setItem(id, JSON.stringify(value));
        else window.localStorage.removeItem(id);
        fallback.delete(id);
        return true;
      } catch {
        fallback.set(id, value);
        return false;
      }
    },
  };
}

export const models = [
  defaultModel,
  "openai/gpt-4.1-mini",
  "google/gemini-2.5-flash-lite",
];
const baseUrl = "https://openrouter.ai/api/v1";

function authenticated(key: string, init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", "Bearer " + key);
  headers.set("X-Title", "Billing");
  return {
    ...init,
    headers,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  };
}

export function keyHint(key: string) {
  const prefix = /^sk-or-v\d+-/.exec(key)?.[0] ?? "";
  return prefix + "…" + (key.length - prefix.length >= 16 ? key.slice(-4) : "");
}

export async function testConnection(key: string, signal: AbortSignal) {
  try {
    const response = await fetch(
      baseUrl + "/key",
      authenticated(key, { signal }),
    );
    if (response.ok) return "accepted";
    return response.status === 401 || response.status === 403
      ? "refused"
      : "unreachable";
  } catch {
    return "unreachable";
  }
}

// The platform builds the request. Only the transport knows the key.
export function openRouterConnection({ key, model }: Connection): AiConnection {
  return {
    baseUrl,
    model,
    fetch(input, init) {
      const url = input instanceof Request ? input.url : String(input);
      if (
        url !== baseUrl + "/chat/completions" ||
        typeof init?.body !== "string" ||
        init.body.includes(key)
      )
        throw new Error("Invalid chat request");
      return fetch(input, authenticated(key, init));
    },
  };
}
export function redact(value: unknown, bank: boolean) {
  return JSON.stringify(value, (field, child: unknown) => {
    if (
      /^(confidentialItems|rpc|authorization|apiKey|token|password)$/i.test(
        field,
      ) ||
      (!bank &&
        /bank|iban|swift|accountNum|routingNumber|^ABA$|^BIC$|paymentRouting/i.test(
          field,
        ))
    )
      return "[withheld]";
    if (typeof child === "string" && /^\s*[[{]/.test(child)) {
      try {
        return redact(JSON.parse(child), bank);
      } catch {
        return child;
      }
    }
    return child;
  });
}

const choices = new Map<string, boolean>();
/**
 * An on/off choice of one person, kept in this browser so a refresh does not
 * reset it. Reads it, or saves `value`. Off until the person turns it on.
 */
function choice(kind: string, person: string, value?: boolean) {
  const id = `billing:chat-${kind}:` + person.toLowerCase();
  if (value !== undefined) {
    choices.set(id, value);
    try {
      window.localStorage.setItem(id, value ? "on" : "off");
    } catch {
      /* Storage may be unavailable: the choice lasts for this page. */
    }
    return value;
  }
  try {
    return choices.get(id) ?? window.localStorage.getItem(id) === "on";
  } catch {
    return choices.get(id) ?? false;
  }
}
/** Changes run without asking (Power BD's Auto-approve). */
export const automatic = (person: string, value?: boolean) =>
  choice("auto-approve", person, value);
/** The agent may read and change the person's private space. */
export const privateSpace = (person: string, value?: boolean) =>
  choice("private-space", person, value);
/** Bank details are included in what the agent reads. */
export const bankDetails = (person: string, value?: boolean) =>
  choice("bank-details", person, value);

/** How the agent opens: the full page or the side panel. */
export type ChatView = "full" | "dock";
const views = new Map<string, ChatView>();
/**
 * The view the person last chose, kept per person in this browser so a
 * refresh opens the agent the same way. Reads it, or saves `value`. The first
 * time it is the full page, as in Power BD.
 */
export function chatView(person: string, value?: ChatView): ChatView {
  const id = "billing:chat-view:" + person.toLowerCase();
  if (value !== undefined) {
    views.set(id, value);
    try {
      window.localStorage.setItem(id, value);
    } catch {
      /* Storage may be unavailable: the choice lasts for this page. */
    }
    return value;
  }
  const remembered = views.get(id);
  if (remembered) return remembered;
  try {
    return window.localStorage.getItem(id) === "dock" ? "dock" : "full";
  } catch {
    return "full";
  }
}
