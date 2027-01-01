/**
 * Trust checks for a contributor's personal Switchboard drive.
 *
 * Nothing here talks to the network on its own: callers pass `fetch` and a
 * token provider in, so every rule is checked before a Renown bearer can leave
 * the browser.
 */
import { z } from "zod";
import { PROFILE_DOCUMENT_TYPE } from "./contributor-profile-model.js";
import { INVOICE_DOCUMENT_TYPE } from "./invoice-document-type.js";

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export interface ParsedDriveUrl {
  /** The normalised drive URL, `<origin><prefix>/d/<ref>`. */
  url: string;
  /** The only origin that may ever receive the Renown bearer for this drive. */
  origin: string;
  /** The drive id or slug from the URL. */
  driveRef: string;
}

export function parsePersonalDriveUrl(input: string): Result<ParsedDriveUrl> {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return fail(
      "Enter the full address of the drive, for example https://alice.example/d/billing.",
    );
  }
  if (url.protocol !== "https:") {
    return fail("The address must start with https://.");
  }
  if (url.username || url.password) {
    return fail("Remove the user name and password from the address.");
  }
  if (url.search || url.hash) {
    return fail("Remove everything from ? or # on from the address.");
  }
  const match = /^(.*)\/d\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) {
    return fail("The address must end in /d/ and the name of the drive.");
  }
  const prefix = match[1];
  let driveRef: string;
  try {
    driveRef = decodeURIComponent(match[2]);
  } catch {
    return fail("The name of the drive in the address is not valid.");
  }
  return {
    ok: true,
    value: {
      url: `${url.origin}${prefix}/d/${encodeURIComponent(driveRef)}`,
      origin: url.origin,
      driveRef,
    },
  };
}

function fail<T>(error: string): Result<T> {
  return { ok: false, error };
}

export type BearerTokenProvider = () => Promise<string | undefined>;

export interface DiscoverPersonalDriveInput {
  drive: ParsedDriveUrl;
  /** The origin the contributor explicitly confirmed they trust, or null. */
  trustedOrigin: string | null;
  /** The organization drive the app is open on: never a private destination. */
  organizationDriveId: string;
  /** Hosts serving the organization drive: their operators could read any drive there. */
  organizationOrigins: readonly string[];
  /** A drive id the contributor expects, e.g. from a QR code. */
  expectedDriveId?: string;
  fetchFn: typeof fetch;
  tokenProvider: BearerTokenProvider;
}

export interface VerifiedPersonalDrive {
  driveId: string;
  name: string;
  /** Same-origin GraphQL endpoint the sync channel may use. */
  graphqlEndpoint: string;
  origin: string;
  url: string;
}

export async function discoverPersonalDrive(
  input: DiscoverPersonalDriveInput,
): Promise<Result<VerifiedPersonalDrive>> {
  const { drive, trustedOrigin } = input;
  if (trustedOrigin !== drive.origin) {
    return fail(
      `Confirm that you trust "${drive.origin}" before Billing contacts it.`,
    );
  }
  if (
    input.organizationOrigins.includes(
      comparableOrigin(drive.origin) ?? drive.origin,
    )
  ) {
    return fail(
      `"${drive.origin}" serves your organization's billing drive. Its operators can read every drive on it, so private drafts need a host you control.`,
    );
  }
  const token = await input.tokenProvider();
  let response: Response;
  try {
    response = await input.fetchFn(drive.url, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch (error) {
    console.error("Couldn't reach the personal drive:", error);
    return fail(
      `Could not reach "${drive.origin}". Check the address, your connection and that the host allows this app.`,
    );
  }
  if (response.redirected || (response.url && response.url !== drive.url)) {
    return fail(
      `"${drive.origin}" sent Billing to another address. Billing only connects to the exact address you confirmed.`,
    );
  }
  if (response.status === 401 || response.status === 403) {
    return fail(
      `"${drive.origin}" refused this account. Ask whoever runs it to give your Renown address access to the drive.`,
    );
  }
  if (!response.ok) {
    console.error(`The personal drive answered with HTTP ${response.status}.`);
    return fail(
      response.status === 404
        ? `"${drive.origin}" has no such drive, or it is not open to you. Check the address.`
        : `"${drive.origin}" could not open this drive. Try again in a moment.`,
    );
  }
  const parsed = DriveInfoSchema.safeParse(await readJson(response));
  if (!parsed.success) {
    return fail(
      `"${drive.origin}" has no drive at this address. Check it and try again.`,
    );
  }
  const info = parsed.data;
  const problem = driveInfoProblem({ input, info });
  if (problem) return fail(problem);
  const unfit = await whyUnfit(info, {
    host: drive.origin,
    fetchFn: input.fetchFn,
    token,
  });
  if (unfit) return fail(unfit);
  return {
    ok: true,
    value: {
      driveId: info.id,
      name: info.name,
      graphqlEndpoint: info.graphqlEndpoint,
      origin: drive.origin,
      url: drive.url,
    },
  };
}

/**
 * Why the host would take none of the drafts, or null. Without this, Connect
 * calls the drive up to date while the drafts stay on the device. A host that
 * doesn't answer the question counts as fit.
 */
async function whyUnfit(
  info: z.infer<typeof DriveInfoSchema>,
  {
    host,
    fetchFn,
    token,
  }: { host: string; fetchFn: typeof fetch; token: string | undefined },
): Promise<string | null> {
  let answer: unknown;
  try {
    // The drive's own endpoint only syncs; questions go to the one above it.
    const response = await fetchFn(
      info.graphqlEndpoint.replace(/\/r\/?$/, ""),
      {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          query: FITNESS_QUERY,
          variables: { drive: info.id },
        }),
      },
    );
    answer = await readJson(response);
  } catch (error) {
    console.error("Couldn't ask whether the drive takes drafts:", error);
    return null;
  }
  const parsed = FitnessSchema.safeParse(answer);
  if (!parsed.success) return null;
  const { mayWrite, invoice, billing } = parsed.data.data;
  if (!mayWrite) {
    return `You can open this drive but not change it. Ask whoever runs "${host}" to let you.`;
  }
  const missing = [
    lacks(invoice, INVOICE_DOCUMENT_TYPE) && "Invoice",
    lacks(billing, PROFILE_DOCUMENT_TYPE) && "Billing",
  ].filter((name) => name !== false);
  if (missing.length === 0) return null;
  return `This drive can't keep invoices yet. Install ${missing.join(" and ")} on "${host}", then try again.`;
}

const FITNESS_QUERY = `query ($drive: String!) {
  mayWrite: canExecuteOperation(documentIdOrSlug: $drive, operationType: "ADD_FILE")
  invoice: documentModels(namespace: "powerhouse") { hasNextPage items { id } }
  billing: documentModels(namespace: "billing") { hasNextPage items { id } }
}`;

const DocumentTypesSchema = z.object({
  hasNextPage: z.boolean(),
  items: z.array(z.object({ id: z.string() })),
});

const FitnessSchema = z.object({
  data: z.object({
    mayWrite: z.boolean(),
    invoice: DocumentTypesSchema,
    billing: DocumentTypesSchema,
  }),
});

function lacks(
  types: z.infer<typeof DocumentTypesSchema>,
  documentType: string,
): boolean {
  return (
    !types.hasNextPage && !types.items.some((type) => type.id === documentType)
  );
}

function driveInfoProblem({
  input,
  info,
}: {
  input: DiscoverPersonalDriveInput;
  info: z.infer<typeof DriveInfoSchema>;
}): string | null {
  const { drive } = input;
  let endpoint: URL;
  try {
    endpoint = new URL(info.graphqlEndpoint);
  } catch {
    return `"${drive.origin}" gave Billing an address that is not valid.`;
  }
  if (endpoint.protocol !== "https:" || endpoint.origin !== drive.origin) {
    return `"${drive.origin}" asked Billing to connect to "${endpoint.origin}". Billing only connects to the host you confirmed.`;
  }
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    return `"${drive.origin}" gave Billing an address that it will not use.`;
  }
  if (drive.driveRef !== info.id && drive.driveRef !== info.slug) {
    return `"${drive.origin}" answered for a different drive than "${drive.driveRef}".`;
  }
  if (input.expectedDriveId && input.expectedDriveId !== info.id) {
    return `This is drive "${info.id}", not the drive "${input.expectedDriveId}" you expected.`;
  }
  if (info.id === input.organizationDriveId) {
    return "This is the organization's billing drive. Private drafts must live in a drive only you control.";
  }
  return null;
}

const DriveInfoSchema = z.object({
  id: z.string().min(1),
  slug: z.string().optional(),
  name: z.string(),
  graphqlEndpoint: z.string().min(1),
});

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** A sync remote as Billing sees it: the drive it syncs and its channel URL. */
export interface RemoteRegistration {
  driveId: string;
  url: string | null;
}

export type RegistrationComparison =
  | { kind: "absent" }
  | { kind: "match" }
  | { kind: "mismatch"; registeredUrl: string | null };

/**
 * Compares the reactor's existing sync remotes for a drive with the endpoint
 * Billing verified. Any other channel for the same drive is a mismatch: Billing
 * neither reuses nor replaces it.
 */
export function compareRemoteRegistration({
  remotes,
  driveId,
  graphqlEndpoint,
}: {
  remotes: readonly RemoteRegistration[];
  driveId: string;
  graphqlEndpoint: string;
}): RegistrationComparison {
  const forDrive = remotes.filter((remote) => remote.driveId === driveId);
  if (forDrive.length === 0) return { kind: "absent" };
  const other = forDrive.find((remote) => remote.url !== graphqlEndpoint);
  if (other) return { kind: "mismatch", registeredUrl: other.url };
  return { kind: "match" };
}

/**
 * The URL's origin in the form Billing compares hosts in, or null when it has
 * none. `URL.origin` already folds scheme and host case, the default port,
 * IPv6 brackets and punycode; this also drops the trailing dot of a fully
 * qualified host ("org.example." is "org.example").
 *
 * Limit: an IP address, or another DNS name of the same host, still compares
 * as a different origin. Telling those apart needs DNS, which Billing does not
 * consult, so the organization-host checks are a backup to the rule that only
 * this device writes its private-draft settings, after the contributor
 * confirmed them.
 */
export function comparableOrigin(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin === "null") return null;
  return `${parsed.protocol}//${parsed.host.replace(/\.(?=(:\d+)?$)/, "")}`;
}

/**
 * The organization drives and hosts this device has opened Billing from, as
 * this browser remembers them (`device-anchor.ts`, ADR 0012): ids and origins
 * only, for every account on the device.
 */
export interface KnownOrganizationHosts {
  driveIds: readonly string[];
  origins: readonly string[];
}

export const NO_KNOWN_ORGANIZATION_HOSTS: KnownOrganizationHosts = {
  driveIds: [],
  origins: [],
};

/**
 * The hosts a private drive must not sync with, as `comparableOrigin` gives
 * them: the origins of the sync channels of the organization drive that is
 * open and of every organization drive this device opened Billing from, plus
 * every organization host it remembers (a drive since removed from Connect
 * leaves its host behind).
 *
 * Limit: an organization drive this device never opened Billing from is
 * unknown here, so its host passes, as does another name or IP address of a
 * known host (see `comparableOrigin`).
 */
export function organizationOriginsOf({
  remotes,
  organizationDriveId,
  known,
}: {
  remotes: readonly RemoteRegistration[];
  organizationDriveId: string;
  known: KnownOrganizationHosts;
}): string[] {
  const drives = new Set([organizationDriveId, ...known.driveIds]);
  const origins = new Set<string>();
  for (const remote of remotes) {
    if (!drives.has(remote.driveId) || !remote.url) continue;
    // A channel without a parsable URL names no host.
    const origin = comparableOrigin(remote.url);
    if (origin) origins.add(origin);
  }
  for (const remembered of known.origins) {
    const origin = comparableOrigin(remembered);
    if (origin) origins.add(origin);
  }
  return [...origins];
}
