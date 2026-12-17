/**
 * Which private index documents, loose documents, personal drives and
 * organization drives this device created or confirmed: the trust anchor of the
 * private space (ADR 0012, ADR 0021).
 *
 * A Billing Private Index is a document, and a document can arrive by sync or
 * be modified by another local reactor caller. So Billing never decides trust
 * or ownership from a document's own fields alone:
 * - Indexes: only ids written here on creation are read (`v2` loose indexes;
 *   `v1` anchors from before ADR 0021 are still recognized so opening Billing
 *   on an old device drive refuses cleanly, though old device drives are not
 *   migrated).
 * - Loose drafts and profiles: independently bound per creating account under
 *   `ph-billing:private-docs:v1:<account>`. Cross-account ownership conflicts
 *   are rejected before listing, prefill or mutation.
 * - Confirmed personal drives: remembered device-wide under
 *   `ph-billing:personal-drives:v1` (drive ids only, no owner details), kept
 *   through Reset so another account opening that drive refuses instead of
 *   misclassifying it as an organization drive.
 * - Organization hosts: remembered device-wide under
 *   `ph-billing:organization-hosts:v1`, never recording known device or
 *   personal drives, with provenance-based repair for entries misclassified
 *   before this guard existed.
 */
import { z } from "zod";
import { comparableOrigin } from "./personal-endpoint.js";
import type { KnownOrganizationHosts } from "./personal-endpoint.js";
import type { AccountKey } from "./registry.js";

export type OwnedDocumentKind = "draft" | "profile";

export interface DeviceAnchor {
  documentId: string;
  /**
   * The device-only drafts drive the index was made in (before ADR 0021);
   * null for a loose index.
   */
  driveId: string | null;
}

export interface DeviceAnchors {
  /** The indexes this device created for the account and still uses, oldest first. */
  list(account: AccountKey): DeviceAnchor[];
  /** Active and retired device drives (including legacy pre-index drives) across all accounts. */
  isDeviceDrive(driveId: string): boolean;
  /** Confirmed personal Switchboard drives across all accounts (ids only). */
  isPersonalDrive(driveId: string): boolean;
  /** Remembers a confirmed personal drive id device-wide, kept through Reset. */
  rememberPersonalDrive(driveId: string): void;
  /**
   * Repairs a personal drive previously misclassified as an organization drive,
   * given verified provenance from the account's trusted index. Never removes
   * the currently active organization drive or its live origins.
   */
  repairPersonalDrive(input: {
    driveId: string;
    origin?: string | null;
    activeOrganizationDriveId?: string;
    activeOrganizationOrigins?: readonly string[];
  }): void;
  /** The indexes Reset retired: never read again, but their drives stay watched. */
  listRetired(account: AccountKey): DeviceAnchor[];
  /** Remembers an index this device just created and initialized (v2 key). */
  add(account: AccountKey, anchor: DeviceAnchor): void;
  /** True when another account's anchors on this device also name `documentId`. */
  hasConflictingIndex(account: AccountKey, documentId: string): boolean;
  /** Binds a loose draft or profile created by `account`. Rejects cross-account conflicts. */
  bindDocument(
    account: AccountKey,
    documentId: string,
    kind: OwnedDocumentKind,
  ): void;
  /** True only when `documentId` is bound to `account` (and to no other account). */
  isOwnedDocument(
    account: AccountKey,
    documentId: string,
    kind: OwnedDocumentKind,
  ): boolean;
  /**
   * Drops the account's binding of a deleted draft or profile. Dropping one
   * that is not bound changes nothing. Another account's bindings stay.
   */
  unbindDocument(
    account: AccountKey,
    documentId: string,
    kind: OwnedDocumentKind,
  ): void;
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
const OWNED_DOCS_PREFIX = "ph-billing:private-docs:v1:";
const LEGACY_WORKSPACE_PREFIX = "ph-billing:private-workspace:v1:";

/** The anchors of indexes made in a device-only drafts drive (before ADR 0021). */
export function deviceAnchorKey(account: AccountKey): string {
  return DEVICE_PREFIX + account;
}

/** The anchors of indexes made since ADR 0021: loose documents. */
export function looseAnchorKey(account: AccountKey): string {
  return LOOSE_PREFIX + account;
}

/** Independent per-account ownership bindings for loose drafts and profiles. */
export function ownedDocumentsKey(account: AccountKey): string {
  return OWNED_DOCS_PREFIX + account;
}

/** Device-wide, not per account: a host one account opened is an organization host for all. */
export const ORGANIZATION_HOSTS_KEY = "ph-billing:organization-hosts:v1";

/** Per-drive origin provenance used to repair misclassified personal drives (M4). */
const ORGANIZATION_DRIVE_ORIGINS_KEY =
  "ph-billing:organization-drive-origins:v1";

/** Device-wide confirmed personal drive ids (no owner metadata), kept across Reset. */
export const PERSONAL_DRIVES_KEY = "ph-billing:personal-drives:v1";

const OrganizationHostsSchema = z.object({
  driveIds: z.array(z.string().min(1)),
  origins: z.array(z.string().min(1)),
});

const OrganizationDriveOriginsSchema = z.record(
  z.string().min(1),
  z.array(z.string().min(1)),
);

const PersonalDrivesSchema = z.array(z.string().min(1));

const OwnedDocumentsSchema = z.object({
  drafts: z.array(z.string().min(1)),
  profiles: z.array(z.string().min(1)),
});

const LegacyLocalDriveSchema = z.object({
  localDriveId: z.string().min(1),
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

function parseDriveOrigins(raw: string | null): Record<string, string[]> {
  if (raw === null) return {};
  try {
    const parsed = OrganizationDriveOriginsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function parsePersonalDrives(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const parsed = PersonalDrivesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

interface StoredOwnedDocuments {
  drafts: string[];
  profiles: string[];
}

function parseOwnedDocuments(raw: string | null): StoredOwnedDocuments {
  if (raw === null) return { drafts: [], profiles: [] };
  try {
    const parsed = OwnedDocumentsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { drafts: [], profiles: [] };
  } catch {
    return { drafts: [], profiles: [] };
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

/** v2: a loose index (legacy entries may carry an optional driveId). */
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
  const readOwned = (account: AccountKey) =>
    parseOwnedDocuments(storage.getItem(ownedDocumentsKey(account)));

  const retireKey = (key: string, known: StoredAnchor[]) => {
    if (known.every((entry) => entry.retired)) return;
    storage.setItem(
      key,
      JSON.stringify(
        known.map((entry) => ({ ...stored(anchorOf(entry)), retired: true })),
      ),
    );
  };

  function isDeviceDrive(driveId: string): boolean {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key) continue;
      if (key.startsWith(DEVICE_PREFIX)) {
        if (
          parse(DriveAnchorsSchema, storage.getItem(key)).some(
            (a) => a.driveId === driveId,
          )
        ) {
          return true;
        }
      } else if (key.startsWith(LOOSE_PREFIX)) {
        if (
          parse(LooseAnchorsSchema, storage.getItem(key)).some(
            (a) => a.driveId === driveId,
          )
        ) {
          return true;
        }
      } else if (key.startsWith(LEGACY_WORKSPACE_PREFIX)) {
        const raw = storage.getItem(key);
        if (raw !== null) {
          try {
            const parsed = LegacyLocalDriveSchema.safeParse(JSON.parse(raw));
            if (parsed.success && parsed.data.localDriveId === driveId) {
              return true;
            }
          } catch {
            // Ignore damaged legacy entries.
          }
        }
      }
    }
    return false;
  }

  function isPersonalDrive(driveId: string): boolean {
    return parsePersonalDrives(storage.getItem(PERSONAL_DRIVES_KEY)).includes(
      driveId,
    );
  }

  function rememberPersonalDrive(driveId: string): void {
    if (!driveId) return;
    const known = parsePersonalDrives(storage.getItem(PERSONAL_DRIVES_KEY));
    if (known.includes(driveId)) return;
    storage.setItem(PERSONAL_DRIVES_KEY, JSON.stringify([...known, driveId]));
  }

  function hasConflictingIndex(
    account: AccountKey,
    documentId: string,
  ): boolean {
    const ownDeviceKey = deviceAnchorKey(account);
    const ownLooseKey = looseAnchorKey(account);
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || key === ownDeviceKey || key === ownLooseKey) continue;
      const schema = key.startsWith(DEVICE_PREFIX)
        ? DriveAnchorsSchema
        : key.startsWith(LOOSE_PREFIX)
          ? LooseAnchorsSchema
          : null;
      if (
        schema &&
        parse(schema, storage.getItem(key)).some(
          (entry) => entry.documentId === documentId,
        )
      ) {
        return true;
      }
    }
    return false;
  }

  function ownedByOtherAccount(
    account: AccountKey,
    documentId: string,
  ): boolean {
    const ownKey = ownedDocumentsKey(account);
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !key.startsWith(OWNED_DOCS_PREFIX) || key === ownKey) {
        continue;
      }
      const other = parseOwnedDocuments(storage.getItem(key));
      if (
        other.drafts.includes(documentId) ||
        other.profiles.includes(documentId)
      ) {
        return true;
      }
    }
    return false;
  }

  return {
    isDeviceDrive,
    isPersonalDrive,
    rememberPersonalDrive,

    repairPersonalDrive({
      driveId,
      origin = null,
      activeOrganizationDriveId,
      activeOrganizationOrigins = [],
    }) {
      if (!driveId || driveId === activeOrganizationDriveId) return;
      rememberPersonalDrive(driveId);
      const raw = storage.getItem(ORGANIZATION_HOSTS_KEY);
      if (raw === null) return;
      const storedHosts = parseOrganizationHosts(raw);
      const provenance = parseDriveOrigins(
        storage.getItem(ORGANIZATION_DRIVE_ORIGINS_KEY),
      );
      const hadDrive =
        storedHosts.driveIds.includes(driveId) || driveId in provenance;
      if (!hadDrive) return;

      const protectedOrigins = new Set(
        activeOrganizationOrigins
          .map((url) => comparableOrigin(url))
          .filter((o): o is string => o !== null),
      );
      const removedOrigins = provenance[driveId] ?? [];
      delete provenance[driveId];
      const nextDriveIds = storedHosts.driveIds.filter((id) => id !== driveId);
      const comparablePersonalOrigin = origin ? comparableOrigin(origin) : null;
      const remainingProvenanceOrigins = new Set<string>(protectedOrigins);
      for (const list of Object.values(provenance)) {
        for (const o of list) remainingProvenanceOrigins.add(o);
      }
      const nextOrigins = storedHosts.origins.filter((knownOrigin) => {
        if (remainingProvenanceOrigins.has(knownOrigin)) return true;
        if (
          removedOrigins.includes(knownOrigin) ||
          knownOrigin === comparablePersonalOrigin
        ) {
          return false;
        }
        return true;
      });

      storage.setItem(
        ORGANIZATION_HOSTS_KEY,
        JSON.stringify({ driveIds: nextDriveIds, origins: nextOrigins }),
      );
      if (Object.keys(provenance).length > 0) {
        storage.setItem(
          ORGANIZATION_DRIVE_ORIGINS_KEY,
          JSON.stringify(provenance),
        );
      } else {
        storage.removeItem(ORGANIZATION_DRIVE_ORIGINS_KEY);
      }
    },

    list: (account) =>
      read(account)
        .filter((entry) => !entry.retired)
        .map(anchorOf),
    listRetired: (account) =>
      read(account)
        .filter((entry) => entry.retired)
        .map(anchorOf),
    hasConflictingIndex,

    add(account, anchor) {
      if (hasConflictingIndex(account, anchor.documentId)) {
        throw new Error(
          "This private index is already anchored to another account on this device.",
        );
      }
      if (read(account).some((entry) => entry.documentId === anchor.documentId))
        return;
      storage.setItem(
        looseAnchorKey(account),
        JSON.stringify([...readLoose(account), stored(anchor)]),
      );
    },

    bindDocument(account, documentId, kind) {
      if (!documentId) return;
      if (ownedByOtherAccount(account, documentId)) {
        throw new Error(
          "This document belongs to another account on this device.",
        );
      }
      const owned = readOwned(account);
      const list = kind === "draft" ? owned.drafts : owned.profiles;
      if (list.includes(documentId)) return;
      const next: StoredOwnedDocuments =
        kind === "draft"
          ? { drafts: [...owned.drafts, documentId], profiles: owned.profiles }
          : { drafts: owned.drafts, profiles: [...owned.profiles, documentId] };
      storage.setItem(ownedDocumentsKey(account), JSON.stringify(next));
    },

    isOwnedDocument(account, documentId, kind) {
      if (!documentId || ownedByOtherAccount(account, documentId)) return false;
      const owned = readOwned(account);
      return kind === "draft"
        ? owned.drafts.includes(documentId)
        : owned.profiles.includes(documentId);
    },

    unbindDocument(account, documentId, kind) {
      const owned = readOwned(account);
      const list = kind === "draft" ? owned.drafts : owned.profiles;
      if (!list.includes(documentId)) return;
      const rest = list.filter((id) => id !== documentId);
      const next: StoredOwnedDocuments =
        kind === "draft"
          ? { drafts: rest, profiles: owned.profiles }
          : { drafts: owned.drafts, profiles: rest };
      storage.setItem(ownedDocumentsKey(account), JSON.stringify(next));
    },

    retire(account) {
      retireKey(deviceAnchorKey(account), readDrive(account));
      retireKey(looseAnchorKey(account), readLoose(account));
    },

    organizationHosts() {
      const { driveIds, origins } = parseOrganizationHosts(
        storage.getItem(ORGANIZATION_HOSTS_KEY),
      );
      return { driveIds, origins };
    },

    rememberOrganizationDrive({ driveId, origins }) {
      if (driveId && (isDeviceDrive(driveId) || isPersonalDrive(driveId))) {
        return;
      }
      const known = parseOrganizationHosts(
        storage.getItem(ORGANIZATION_HOSTS_KEY),
      );
      const driveIds = new Set(known.driveIds);
      const hosts = new Set(known.origins);
      const normalizedOrigins: string[] = [];
      for (const url of origins) {
        const origin = comparableOrigin(url);
        if (origin) {
          hosts.add(origin);
          if (!normalizedOrigins.includes(origin)) {
            normalizedOrigins.push(origin);
          }
        }
      }
      const before = driveIds.size + hosts.size;
      if (driveId) driveIds.add(driveId);
      if (driveId) {
        const provenance = parseDriveOrigins(
          storage.getItem(ORGANIZATION_DRIVE_ORIGINS_KEY),
        );
        const existing = new Set(provenance[driveId] ?? []);
        const prevLen = existing.size;
        for (const origin of normalizedOrigins) existing.add(origin);
        if (!(driveId in provenance) || existing.size !== prevLen) {
          provenance[driveId] = [...existing];
          storage.setItem(
            ORGANIZATION_DRIVE_ORIGINS_KEY,
            JSON.stringify(provenance),
          );
        }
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
