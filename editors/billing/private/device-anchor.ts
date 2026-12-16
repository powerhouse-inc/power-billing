/**
 * Which private index documents this device created, per account: the trust
 * anchor of the private space (ticket 10 fix).
 *
 * A Billing Private Index is a document, and a document can arrive by sync
 * with any field values its writer chose. So Billing never decides from a
 * document's own fields which index holds this device's settings. It trusts
 * only the indexes whose ids it wrote here, in this browser's storage, right
 * after creating them on this device. Sync cannot write browser storage, so a
 * planted index is never read, whatever it claims.
 *
 * Only ids are kept here: the settings, links and the list of private drafts
 * live in the documents (ADR 0012). Since ADR 0021 a new index is a loose
 * document with no drive; it is kept under the v2 key. The v1 key holds the
 * indexes made earlier, each in its device-only drafts drive: Billing still
 * reads it (to fold those drives in and to recognise them), and only Reset
 * writes it. Old code that is still open in another tab reads and writes v1
 * only, so it can never overwrite a v2 id.
 *
 * Settings > Reset retires the account's anchors: they are no longer read, so
 * the next draft starts a new private index, but Billing keeps checking that
 * a retired drive never syncs with the organization's host. Nothing is
 * deleted.
 *
 * The same storage also keeps, for the whole device, the id and host of every
 * organization drive Billing was opened on (M2): a personal Switchboard must
 * never be one of them, whichever organization is open. Only ids and origins
 * are kept, they are never forgotten (not by Reset either), and sync cannot
 * write them.
 */
import { z } from "zod";
import { comparableOrigin } from "./personal-endpoint.js";
import type { KnownOrganizationHosts } from "./personal-endpoint.js";
import type { AccountKey } from "./registry.js";

export interface DeviceAnchor {
  documentId: string;
  /**
   * The device-only drafts drive the index was made in (before ADR 0021), or
   * an old drive whose drafts it adopted; null for an index that never had a
   * drive.
   */
  driveId: string | null;
}

export interface DeviceAnchors {
  /** The indexes this device created for the account and still uses, oldest first. */
  list(account: AccountKey): DeviceAnchor[];
  /** Active and retired device drives across all accounts are local only. */
  isDeviceDrive(driveId: string): boolean;
  /** The indexes Reset retired: never read again, but their drives stay watched. */
  listRetired(account: AccountKey): DeviceAnchor[];
  /** Remembers an index this device just created and initialized (v2 key). */
  add(account: AccountKey, anchor: DeviceAnchor): void;
  /** Retires every index the account still uses on this device. */
  retire(account: AccountKey): void;
  /** Every organization drive this device opened Billing on, and its hosts. */
  organizationHosts(): KnownOrganizationHosts;
  /** Remembers an organization drive Billing opened, with the hosts it syncs with now. */
  rememberOrganizationDrive(drive: {
    driveId: string;
    origins: readonly string[];
  }): void;
}

export type AnchorStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "length" | "key"
>;

const DEVICE_PREFIX = "ph-billing:device-index:v1:";
const LOOSE_PREFIX = "ph-billing:private-index:v2:";

/** The anchors of indexes made in a device-only drafts drive (before ADR 0021). */
export function deviceAnchorKey(account: AccountKey): string {
  return DEVICE_PREFIX + account;
}

/** The anchors of indexes made since ADR 0021: loose documents. */
export function looseAnchorKey(account: AccountKey): string {
  return LOOSE_PREFIX + account;
}

/** Device-wide, not per account: a host one account opened is an organization host for all. */
export const ORGANIZATION_HOSTS_KEY = "ph-billing:organization-hosts:v1";

const OrganizationHostsSchema = z.object({
  driveIds: z.array(z.string().min(1)),
  origins: z.array(z.string().min(1)),
});

function parseOrganizationHosts(raw: string | null): KnownOrganizationHosts {
  if (raw === null) return { driveIds: [], origins: [] };
  try {
    const parsed = OrganizationHostsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { driveIds: [], origins: [] };
  } catch {
    return { driveIds: [], origins: [] };
  }
}

/** v1: every index was made in a drive. */
const DriveAnchorsSchema = z.array(
  z.object({
    documentId: z.string().min(1),
    driveId: z.string().min(1),
    retired: z.literal(true).optional(),
  }),
);

/** v2: a loose index, with the old drive it adopted, if any. */
const LooseAnchorsSchema = z.array(
  z.object({
    documentId: z.string().min(1),
    driveId: z.string().min(1).optional(),
    retired: z.literal(true).optional(),
  }),
);

interface StoredAnchor {
  documentId: string;
  driveId?: string;
  retired?: true;
}

function parse(
  schema: typeof DriveAnchorsSchema | typeof LooseAnchorsSchema,
  raw: string | null,
): StoredAnchor[] {
  if (raw === null) return [];
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function anchorOf({ documentId, driveId }: StoredAnchor): DeviceAnchor {
  return { documentId, driveId: driveId ?? null };
}

function stored({ documentId, driveId }: DeviceAnchor): StoredAnchor {
  return driveId === null ? { documentId } : { documentId, driveId };
}

export function storageDeviceAnchors(storage: AnchorStorage): DeviceAnchors {
  const readDrive = (account: AccountKey) =>
    parse(DriveAnchorsSchema, storage.getItem(deviceAnchorKey(account)));
  const readLoose = (account: AccountKey) =>
    parse(LooseAnchorsSchema, storage.getItem(looseAnchorKey(account)));
  /** v1 first: those indexes are older. */
  const read = (account: AccountKey) => [
    ...readDrive(account),
    ...readLoose(account),
  ];
  const retireKey = (key: string, known: StoredAnchor[]) => {
    if (known.every((entry) => entry.retired)) return;
    storage.setItem(
      key,
      JSON.stringify(
        known.map((entry) => ({ ...stored(anchorOf(entry)), retired: true })),
      ),
    );
  };
  return {
    isDeviceDrive(driveId) {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        const schema = key?.startsWith(DEVICE_PREFIX)
          ? DriveAnchorsSchema
          : key?.startsWith(LOOSE_PREFIX)
            ? LooseAnchorsSchema
            : null;
        if (
          key &&
          schema &&
          parse(schema, storage.getItem(key)).some((a) => a.driveId === driveId)
        )
          return true;
      }
      return false;
    },
    list: (account) =>
      read(account)
        .filter((entry) => !entry.retired)
        .map(anchorOf),
    listRetired: (account) =>
      read(account)
        .filter((entry) => entry.retired)
        .map(anchorOf),
    add(account, anchor) {
      if (read(account).some((entry) => entry.documentId === anchor.documentId))
        return;
      storage.setItem(
        looseAnchorKey(account),
        JSON.stringify([...readLoose(account), stored(anchor)]),
      );
    },
    retire(account) {
      retireKey(deviceAnchorKey(account), readDrive(account));
      retireKey(looseAnchorKey(account), readLoose(account));
    },
    organizationHosts: () =>
      parseOrganizationHosts(storage.getItem(ORGANIZATION_HOSTS_KEY)),
    rememberOrganizationDrive({ driveId, origins }) {
      const known = parseOrganizationHosts(
        storage.getItem(ORGANIZATION_HOSTS_KEY),
      );
      const driveIds = new Set(known.driveIds);
      const hosts = new Set(known.origins);
      const before = driveIds.size + hosts.size;
      if (driveId) driveIds.add(driveId);
      for (const url of origins) {
        const origin = comparableOrigin(url);
        if (origin) hosts.add(origin);
      }
      if (driveIds.size + hosts.size === before) return;
      storage.setItem(
        ORGANIZATION_HOSTS_KEY,
        JSON.stringify({ driveIds: [...driveIds], origins: [...hosts] }),
      );
    },
  };
}

/** This browser's anchors, or null where there is no storage to keep them. */
export function browserDeviceAnchors(): DeviceAnchors | null {
  if (typeof window === "undefined") return null;
  try {
    return storageDeviceAnchors(window.localStorage);
  } catch {
    return null;
  }
}
