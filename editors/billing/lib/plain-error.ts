/**
 * What a person reads when something fails: what we couldn't do and what they
 * can do now. How it failed goes to the browser's console, for whoever repairs
 * it. The same file is in every workOS app: a change belongs in all of them.
 */

/** Words that mean nothing to somebody who only wants to get on with their work */
const TECHNICAL =
  /switchboard|reactor|graph ?ql|\bhttps?\b(?!:\/)|sub-?graph|web ?socket|back-?end|data ?base|\bsql\b|\bapi\b|\bjson\b|payload|failed to fetch|fetch failed|network ?error|load failed|(status|code|failed|answered|returned|error)\W{0,3}[1-5]\d\d\b|internal server|server (error|answered|responded|returned|did|does|is down|stopped)|\bprocessor|document model|\bjwt\b|bearer|unauthori[sz]ed|forbidden|cannot (query field|(read|set) propert|return null|find module)|is not (a function|defined|iterable)|undefined|\bnull\b|violates|unexpected (token|end)|timed? ?out|aborted|[a-f0-9]{8}-[a-f0-9]{4}|[{}<>]/i;
/** ECONNREFUSED, SOME_SETTING and TypeError */
const CODES = /\bE[A-Z]{5,}\b|\b[A-Z]{2,}_[A-Z]|\w(Error|Exception)\b/;

type Failure = {
  message?: unknown;
  name?: unknown;
  status?: unknown;
  extensions?: { code?: unknown };
  response?: {
    status?: unknown;
    errors?: { extensions?: { code?: unknown } }[];
  };
};

/** What the error says, without the whole request that a client puts behind it */
function textOf(error: unknown): string {
  const text =
    typeof error === "string" ? error : (error as Failure | null)?.message;
  return typeof text === "string" ? text.split(': {"response":')[0]! : "";
}

/** Whether somebody wrote this text for people: whole sentences in their words */
export function isPlain(text: string): boolean {
  // A name that somebody gave, or an address, may hold any word
  const ours = text.replace(/“[^”]*”|"[^"]*"|https?:\/\/\S+/g, "“”");
  return (
    /\S\s+\S.*[.!?…][”")]?$/su.test(text.trim()) &&
    text.length <= 600 &&
    !TECHNICAL.test(ours) &&
    !CODES.test(ours)
  );
}

/** What a person can do about it, or null for a failure we know nothing about */
function advice(error: unknown): string | null {
  const text = textOf(error);
  const failure = (error ?? {}) as Failure;
  const { name, response } = failure;
  const status = failure.status ?? response?.status;
  const { code } =
    failure.extensions ?? response?.errors?.[0]?.extensions ?? {};
  const is = (number: number) =>
    status === number || new RegExp(`\\b${number}\\b`).test(text);
  if (globalThis.navigator?.onLine === false)
    return "You're offline. Check your connection and try again.";
  if (is(401) || code === "UNAUTHENTICATED") return "Please sign in again.";
  if (
    is(403) ||
    code === "FORBIDDEN" ||
    /forbidden|insufficient perm/i.test(text)
  )
    return "You don't have access to it.";
  // Connect says so of a document that it can't ask for: no word on whether it
  // was deleted
  if (/\bdocument with id\b.*not found/i.test(text))
    return "Check your connection and try again.";
  if (is(404) || code === "NOT_FOUND" || /\bnot found\b/i.test(text))
    return "It may have been deleted or moved.";
  if (is(413)) return "It's too large.";
  if (is(429)) return "That was a lot at once. Wait a moment and try again.";
  // It stops for a moment at each update, which is nobody's connection
  if ([502, 503, 504].some(is)) return "Please try again in a moment.";
  if (
    name === "TimeoutError" ||
    status === 0 ||
    /failed to fetch|load failed|network ?error|fetch failed|timed? ?out/i.test(
      text,
    )
  )
    return "Check your connection and try again.";
  return null;
}

/**
 * `plainError(error, "load your messages")` gives "We couldn't load your
 * messages. Check your connection and try again." A text that was written for
 * people stays as it is.
 */
export function plainError(error: unknown, what = "complete your request") {
  const text = textOf(error);
  if (isPlain(text)) return text;
  console.error(`Couldn't ${what}:`, error);
  return `We couldn't ${what}. ${advice(error) ?? "Please try again."}`;
}
