/**
 * The one-time move of the private space's old browser-storage entries into
 * the account's device index (ticket 10). This is the only code that still
 * touches browser storage for them, and it only reads and removes:
 *
 * - `ph-billing:private-workspace:v1:<account>`: the device settings.
 * - `billing:draft-links:v1:<app drive>:<address>`: draft-to-submission links.
 *
 * Settings move only while the device index has never had settings (the
 * document wins otherwise). Links already stored at the same or a later
 * revision are skipped, so a re-run writes nothing twice. Old settings or a
 * link the model refuses (for example an origin that is not https) are
 * dropped: they would be refused on every load. The old entries are removed
 * only after every other write succeeded; any other failure leaves them for
 * the next load, and Settings > Reset can drop them.
 */
import { z } from "zod";
import { PrivateIndexRefusedError } from "./private-index-model.js";
import { PrivateSpaceRefusal } from "./registry.js";
import type {
  AccountKey,
  PrivateDraftLink,
  WorkspaceRecord,
  WorkspaceRegistry,
} from "./registry.js";

export type LegacyStorage = Pick<Storage, "getItem" | "removeItem">;

/** This browser's storage, or null where there is none (tests, SSR). */
export function browserLegacyStorage(): LegacyStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function legacyRegistryKey(account: AccountKey): string {
  return `ph-billing:private-workspace:v1:${account}`;
}

export function legacyLinksKey(
  organizationDriveId: string,
  address: string,
): string {
  return `billing:draft-links:v1:${organizationDriveId}:${address.toLowerCase()}`;
}

const PersonalDriveSchema = z.object({
  driveId: z.string().min(1),
  name: z.string(),
  url: z.string().url(),
  origin: z.string().url(),
  graphqlEndpoint: z.string().url(),
  confirmedAt: z.string(),
});

const RecordBase = {
  version: z.literal(1),
  localDriveId: z.string().min(1).nullable(),
};

const RecordSchema = z.discriminatedUnion("destination", [
  z.object({
    ...RecordBase,
    destination: z.literal("device"),
    personal: PersonalDriveSchema.nullable(),
  }),
  z.object({
    ...RecordBase,
    destination: z.literal("personal"),
    personal: PersonalDriveSchema,
  }),
]);

const LinkSchema = z.object({
  draftId: z.string().min(1),
  submissionId: z.string().min(1),
  submissionKey: z.string().min(1),
  submittedAt: z.string().min(1),
  revision: z.number().int().nonnegative(),
});

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The oldest settings, with the device-only drive they named. */
export type LegacyRecord = WorkspaceRecord & { localDriveId: string | null };

/** The old settings, or null when absent or unreadable (unreadable ones are dropped). */
export function readLegacyRecord(raw: string | null): LegacyRecord | null {
  if (raw === null) return null;
  const parsed = RecordSchema.safeParse(parseJson(raw));
  return parsed.success ? parsed.data : null;
}

/** The old links of one app drive; unreadable entries are skipped. */
export function readLegacyLinks(
  raw: string | null,
  organizationDriveId: string,
): PrivateDraftLink[] {
  if (raw === null) return [];
  const json = parseJson(raw);
  if (!Array.isArray(json)) return [];
  const latest = new Map<string, PrivateDraftLink>();
  for (const item of json) {
    const parsed = LinkSchema.safeParse(item);
    if (!parsed.success) continue;
    const known = latest.get(parsed.data.draftId);
    if (known && known.revision > parsed.data.revision) continue;
    latest.set(parsed.data.draftId, { ...parsed.data, organizationDriveId });
  }
  return [...latest.values()];
}

export interface MigrationInput {
  storage: LegacyStorage;
  account: AccountKey;
  address: string;
  organizationDriveId: string;
  registry: WorkspaceRegistry;
}

/** One move at a time per storage and keys: reloads in a row share it. */
const inFlight = new WeakMap<LegacyStorage, Map<string, Promise<unknown>>>();

/**
 * Moves the old entries of `account` (and of `address` on this app drive)
 * into the private index once. Throws, leaving storage as it was, when a
 * write fails or the private space refuses.
 */
export function migrateLegacyStorage(
  input: MigrationInput,
): Promise<"none" | "moved"> {
  const key = `${legacyRegistryKey(input.account)}\n${legacyLinksKey(input.organizationDriveId, input.address)}`;
  let running = inFlight.get(input.storage);
  if (!running) {
    running = new Map();
    inFlight.set(input.storage, running);
  }
  const pending = running.get(key) as Promise<"none" | "moved"> | undefined;
  if (pending) return pending;
  const started = migrate(input).finally(() => running.delete(key));
  running.set(key, started);
  return started;
}

async function migrate({
  storage,
  account,
  address,
  organizationDriveId,
  registry,
}: MigrationInput): Promise<"none" | "moved"> {
  const registryKey = legacyRegistryKey(account);
  const linksKey = legacyLinksKey(organizationDriveId, address);
  const rawRecord = storage.getItem(registryKey);
  const rawLinks = storage.getItem(linksKey);
  if (rawRecord === null && rawLinks === null) return "none";

  const record = readLegacyRecord(rawRecord);
  const links = readLegacyLinks(rawLinks, organizationDriveId);

  const current = await registry.read(account);
  if (current.kind === "refused") {
    throw new PrivateSpaceRefusal(current.reason, current.recovery);
  }
  if (current.kind === "empty" && (record !== null || links.length > 0)) {
    // A loose index (ADR 0021); the old drive it names is folded in next.
    await registry.ensureIndex(account, {
      adoptDriveId: record?.localDriveId ?? null,
    });
  }

  const settingsUnset =
    current.kind === "empty" || current.settingsUpdatedAt === null;
  const personal = record?.personal ?? null;
  const destination = record?.destination ?? "device";
  if (personal && settingsUnset) {
    await dropIfRefused(() =>
      registry.restoreSettings(account, personal, destination),
    );
  }

  if (links.length > 0) {
    const after = await registry.read(account);
    if (after.kind === "refused") {
      throw new PrivateSpaceRefusal(after.reason, after.recovery);
    }
    const stored = after.kind === "ok" ? after.links : [];
    const pending = links.filter(
      (link) =>
        !stored.some(
          (known) =>
            known.organizationDriveId === organizationDriveId &&
            known.draftId === link.draftId &&
            known.revision >= link.revision,
        ),
    );
    // One at a time, so a link the model refuses does not hold back the rest.
    for (const link of pending) {
      await dropIfRefused(() => registry.recordSubmissions(account, [link]));
    }
  }

  // Everything is in the device index now. A key that cannot be removed is
  // left: the next load moves nothing twice and tries to remove it again.
  if (rawRecord !== null) removeQuietly(storage, registryKey);
  if (rawLinks !== null) removeQuietly(storage, linksKey);
  return "moved";
}

/** Runs a write; an input the model refuses is dropped, any other failure is thrown. */
async function dropIfRefused(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    if (!(error instanceof PrivateIndexRefusedError)) throw error;
  }
}

/**
 * Settings > Reset: drops this browser's old entries of the account (its old
 * settings, and its links on this app drive) without moving them.
 */
export function dropLegacyStorage({
  storage,
  account,
  organizationDriveId,
  address,
}: {
  storage: LegacyStorage;
  account: AccountKey;
  organizationDriveId: string;
  address: string;
}): void {
  removeQuietly(storage, legacyRegistryKey(account));
  removeQuietly(storage, legacyLinksKey(organizationDriveId, address));
}

function removeQuietly(storage: LegacyStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Storage refused (quota, privacy mode): harmless, see above.
  }
}
