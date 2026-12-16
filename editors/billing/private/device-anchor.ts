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
 * Only ids are kept here: the settings and links themselves live in the
 * documents (ADR 0012). Settings > Reset retires the account's anchors: they
 * are no longer read, so the next draft starts a new device-only drafts
 * drive, but Billing keeps checking that a retired drive never syncs with the
 * organization's host. Nothing is deleted.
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
  driveId: string;
}

export interface DeviceAnchors {
  /** The indexes this device created for the account and still uses, oldest first. */
  list(account: AccountKey): DeviceAnchor[];
  /** Active and retired device drives across all accounts are local only. */
  isDeviceDrive(driveId: string): boolean;
  /** The indexes Reset retired: never read again, but their drives stay watched. */
  listRetired(account: AccountKey): DeviceAnchor[];
  /** Remembers an index this device just created and initialized. */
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

export function deviceAnchorKey(account: AccountKey): string {
  return DEVICE_PREFIX + account;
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

const AnchorsSchema = z.array(
  z.object({
    documentId: z.string().min(1),
    driveId: z.string().min(1),
    retired: z.literal(true).optional(),
  }),
);

type StoredAnchor = z.infer<typeof AnchorsSchema>[number];

function parse(raw: string | null): StoredAnchor[] {
  if (raw === null) return [];
  try {
    const parsed = AnchorsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function anchorOf({ documentId, driveId }: StoredAnchor): DeviceAnchor {
  return { documentId, driveId };
}

export function storageDeviceAnchors(storage: AnchorStorage): DeviceAnchors {
  const read = (account: AccountKey) =>
    parse(storage.getItem(deviceAnchorKey(account)));
  return {
    isDeviceDrive(driveId) {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (
          key?.startsWith(DEVICE_PREFIX) &&
          parse(storage.getItem(key)).some((a) => a.driveId === driveId)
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
      const known = read(account);
      if (known.some((entry) => entry.documentId === anchor.documentId)) {
        return;
      }
      storage.setItem(
        deviceAnchorKey(account),
        JSON.stringify([...known, anchorOf(anchor)]),
      );
    },
    retire(account) {
      const known = read(account);
      if (known.every((entry) => entry.retired)) return;
      storage.setItem(
        deviceAnchorKey(account),
        JSON.stringify(
          known.map((entry) => ({ ...anchorOf(entry), retired: true })),
        ),
      );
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
