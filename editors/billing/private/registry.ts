/**
 * Where this device keeps each account's private workspace settings.
 *
 * One entry per verified account (chain + wallet address). It names the
 * account's device-only drive, the personal Switchboard drive it deliberately
 * connected, and where new drafts go. It holds no tokens and no invoice data.
 *
 * Limit: browser storage is readable by anyone using the same browser profile.
 * This keeps accounts apart in the app; it is not encryption.
 */
import { z } from "zod";

export type AccountKey = string & { readonly __brand: "AccountKey" };

export function accountKeyFor({
  address,
  chainId,
}: {
  address: string;
  chainId: number;
}): AccountKey | null {
  const normalized = address.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(normalized)) return null;
  if (!Number.isSafeInteger(chainId) || chainId <= 0) return null;
  return `eip155:${chainId}:${normalized}` as AccountKey;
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
  /** This device's drive for device-only drafts, once created. */
  localDriveId: z.string().min(1).nullable(),
};

/** New drafts go to the device unless a confirmed personal drive exists. */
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

export type PersonalDriveRecord = z.infer<typeof PersonalDriveSchema>;
export type WorkspaceRecord = z.infer<typeof RecordSchema>;

export type RegistryRead =
  | { kind: "empty" }
  | { kind: "ok"; record: WorkspaceRecord }
  | { kind: "corrupt" };

export type RegistryStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

const PREFIX = "ph-billing:private-workspace:v1:";

export function createWorkspaceRegistry(storage: RegistryStorage) {
  return {
    read(account: AccountKey): RegistryRead {
      const raw = storage.getItem(PREFIX + account);
      if (raw === null) return { kind: "empty" };
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return { kind: "corrupt" };
      }
      const parsed = RecordSchema.safeParse(json);
      return parsed.success
        ? { kind: "ok", record: parsed.data }
        : { kind: "corrupt" };
    },
    clear(account: AccountKey): void {
      storage.removeItem(PREFIX + account);
    },
    write(account: AccountKey, record: WorkspaceRecord): void {
      storage.setItem(
        PREFIX + account,
        JSON.stringify(RecordSchema.parse(record)),
      );
    },
  };
}

export type WorkspaceRegistry = ReturnType<typeof createWorkspaceRegistry>;
