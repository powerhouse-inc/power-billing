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
 */
import { z } from "zod";
import type { AccountKey } from "./registry.js";

export interface DeviceAnchor {
  documentId: string;
  driveId: string;
}

export interface DeviceAnchors {
  /** The indexes this device created for the account and still uses, oldest first. */
  list(account: AccountKey): DeviceAnchor[];
  /** The indexes Reset retired: never read again, but their drives stay watched. */
  listRetired(account: AccountKey): DeviceAnchor[];
  /** Remembers an index this device just created and initialized. */
  add(account: AccountKey, anchor: DeviceAnchor): void;
  /** Retires every index the account still uses on this device. */
  retire(account: AccountKey): void;
}

export type AnchorStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function deviceAnchorKey(account: AccountKey): string {
  return `ph-billing:device-index:v1:${account}`;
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
