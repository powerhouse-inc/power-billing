/**
 * The private workspace's decisions, independent of React and Connect.
 *
 * `loadPrivateWorkspace` answers, for one signed-in account on this device:
 * which private drives hold its drafts, where a new draft goes, and whether
 * anything about the identity, the local reactor or a sync remote is
 * unexpected. Anything unexpected refuses the workspace instead of guessing.
 * It never writes to the organization drive the app is open on.
 */
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { compareRemoteRegistration } from "./personal-endpoint.js";
import type {
  RemoteRegistration,
  VerifiedPersonalDrive,
} from "./personal-endpoint.js";
import { accountKeyFor } from "./registry.js";
import type {
  AccountKey,
  WorkspaceRecord,
  WorkspaceRegistry,
} from "./registry.js";

/** The local reactor, as the private workspace uses it. */
export interface PrivateStoragePort {
  /** Sync remotes of the local reactor; null when Connect has no local reactor. */
  listRemotes(): readonly RemoteRegistration[] | null;
  driveExists(driveId: string): Promise<boolean>;
  /** Creates a drive in the local reactor only, with no sync remote. */
  createLocalDrive(name: string): Promise<string>;
  addRemote(input: { driveId: string; graphqlEndpoint: string }): Promise<void>;
  removeRemote(driveId: string): Promise<void>;
  listInvoices(driveId: string): Promise<InvoiceDocument[]>;
  createInvoice(input: { driveId: string; name: string }): Promise<string>;
}

export interface RenownUser {
  address: string;
  chainId: number;
}

export interface LoadPrivateWorkspaceInput {
  /** The address the Billing shell believes is signed in. */
  shellAddress: string;
  /** The Renown user Connect reports, or undefined when signed out. */
  user: RenownUser | undefined;
  organizationDriveId: string;
  registry: WorkspaceRegistry;
  port: PrivateStoragePort;
}

export type DraftLocation = "device" | "personal";

export type PrivateWorkspaceView =
  | {
      kind: "refused";
      reason: string;
      /** Set when this device's settings caused the refusal, so they can be reset or disconnected. */
      account: AccountKey | null;
    }
  | {
      kind: "ready";
      account: AccountKey;
      record: WorkspaceRecord;
      drafts: { document: InvoiceDocument; location: DraftLocation }[];
      create: () => Promise<string>;
    };

export async function loadPrivateWorkspace(
  input: LoadPrivateWorkspaceInput,
): Promise<PrivateWorkspaceView> {
  const identity = checkIdentity(input);
  if (identity.kind === "refused") return { ...identity, account: null };
  const { account } = identity;
  const loaded = readRecord(input.registry, account);
  if (loaded.kind === "refused") return { ...loaded, account };
  const record = loaded.record;
  const assessed = assessRecord({
    record,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
  });
  if (assessed.kind === "refused") return { ...assessed, account };

  const drives = privateDrives(record);
  const listed = await Promise.all(
    drives.map(async ({ driveId, location }) =>
      (await input.port.driveExists(driveId))
        ? (await input.port.listInvoices(driveId)).map((document) => ({
            document,
            location,
          }))
        : [],
    ),
  );

  return {
    kind: "ready",
    account,
    record,
    drafts: listed.flat(),
    create: () => createPrivateDraft({ ...input, account }),
  };
}

const EMPTY_RECORD: WorkspaceRecord = {
  version: 1,
  localDriveId: null,
  personal: null,
  destination: "device",
};

function readRecord(
  registry: WorkspaceRegistry,
  account: AccountKey,
):
  | { kind: "refused"; reason: string }
  | { kind: "ok"; record: WorkspaceRecord } {
  const read = registry.read(account);
  switch (read.kind) {
    case "empty":
      return { kind: "ok", record: EMPTY_RECORD };
    case "ok":
      return { kind: "ok", record: read.record };
    case "corrupt":
      return {
        kind: "refused",
        reason:
          "This device's private workspace settings are damaged. Reset them in Settings; your drafts stay in their drives.",
      };
    default: {
      const exhaustive: never = read;
      return exhaustive;
    }
  }
}

/**
 * Checks the stored settings against the organization drive and the local
 * reactor's actual sync remotes. Billing never repairs a surprise silently.
 */
function assessRecord({
  record,
  organizationDriveId,
  remotes,
}: {
  record: WorkspaceRecord;
  organizationDriveId: string;
  remotes: readonly RemoteRegistration[] | null;
}):
  | { kind: "refused"; reason: string }
  | { kind: "ok"; personalSync: PersonalSync } {
  if (remotes === null) {
    return {
      kind: "refused",
      reason:
        "This Connect has no local reactor, so a draft would be stored on a server. Private drafts need Connect's local storage.",
    };
  }
  if (
    record.localDriveId === organizationDriveId ||
    record.personal?.driveId === organizationDriveId
  ) {
    return {
      kind: "refused",
      reason:
        "This is one of your private drives. Open your organization's billing drive to use Billing.",
    };
  }
  if (
    record.localDriveId &&
    remotes.some((remote) => remote.driveId === record.localDriveId)
  ) {
    return {
      kind: "refused",
      reason:
        "Your device-only drafts drive has started syncing somewhere Billing did not set up. Billing stopped to keep the drafts private; check Connect's drive settings.",
    };
  }
  if (!record.personal) return { kind: "ok", personalSync: "none" };
  const registration = compareRemoteRegistration({
    remotes,
    driveId: record.personal.driveId,
    graphqlEndpoint: record.personal.graphqlEndpoint,
  });
  switch (registration.kind) {
    case "match":
      return { kind: "ok", personalSync: "on" };
    case "absent":
      return { kind: "ok", personalSync: "stopped" };
    case "mismatch":
      return {
        kind: "refused",
        reason: `Your personal drive is syncing with ${registration.registeredUrl ?? "an unknown host"} instead of ${record.personal.origin}. Billing stopped; disconnect it in Settings and connect again.`,
      };
    default: {
      const exhaustive: never = registration;
      return exhaustive;
    }
  }
}

export type PersonalSync = "none" | "on" | "stopped";

function privateDrives(
  record: WorkspaceRecord,
): { driveId: string; location: DraftLocation }[] {
  const drives: { driveId: string; location: DraftLocation }[] = [];
  if (record.localDriveId)
    drives.push({ driveId: record.localDriveId, location: "device" });
  if (record.personal)
    drives.push({ driveId: record.personal.driveId, location: "personal" });
  return drives;
}

async function createPrivateDraft(
  input: LoadPrivateWorkspaceInput & { account: AccountKey },
): Promise<string> {
  // Re-check everything: settings or sync may have changed since loading.
  const loaded = readRecord(input.registry, input.account);
  if (loaded.kind === "refused") throw new Error(loaded.reason);
  const record = loaded.record;
  const assessed = assessRecord({
    record,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
  });
  if (assessed.kind === "refused") throw new Error(assessed.reason);

  const driveId = await destinationDrive({
    ...input,
    record,
    personalSync: assessed.personalSync,
  });
  if (driveId === input.organizationDriveId) {
    throw new Error(
      "Billing will not create a private draft in the organization drive.",
    );
  }
  return input.port.createInvoice({ driveId, name: "New invoice" });
}

async function destinationDrive(
  input: LoadPrivateWorkspaceInput & {
    account: AccountKey;
    record: WorkspaceRecord;
    personalSync: PersonalSync;
  },
): Promise<string> {
  const { record } = input;
  switch (record.destination) {
    case "personal":
      if (
        input.personalSync !== "on" ||
        !(await input.port.driveExists(record.personal.driveId))
      ) {
        throw new Error(
          `Your personal Switchboard (${record.personal.origin}) is not syncing on this device. Reconnect it in Settings, or choose This device for new drafts.`,
        );
      }
      return record.personal.driveId;
    case "device": {
      if (
        record.localDriveId &&
        (await input.port.driveExists(record.localDriveId))
      ) {
        return record.localDriveId;
      }
      const driveId = await input.port.createLocalDrive(
        "Billing · private drafts (this device)",
      );
      input.registry.write(input.account, { ...record, localDriveId: driveId });
      return driveId;
    }
    default: {
      const exhaustive: never = record;
      return exhaustive;
    }
  }
}

function checkIdentity({
  shellAddress,
  user,
}: Pick<LoadPrivateWorkspaceInput, "shellAddress" | "user">):
  | { kind: "refused"; reason: string }
  | { kind: "ok"; account: AccountKey } {
  if (!user) {
    return {
      kind: "refused",
      reason: "Sign in with Renown to open your private drafts.",
    };
  }
  const account = accountKeyFor(user);
  if (
    !account ||
    shellAddress.trim().toLowerCase() !== user.address.trim().toLowerCase()
  ) {
    return {
      kind: "refused",
      reason:
        "The signed-in account changed. Private drafts stay closed until Billing reloads for the current account.",
    };
  }
  return { kind: "ok", account };
}

export interface ConnectPersonalDriveInput {
  account: AccountKey;
  registry: WorkspaceRegistry;
  port: PrivateStoragePort;
  organizationDriveId: string;
  /** A drive that passed `discoverPersonalDrive` for an explicitly trusted origin. */
  verified: VerifiedPersonalDrive;
  now: Date;
}

/**
 * Registers the verified personal drive with the local reactor's sync manager
 * and makes it the destination for new drafts. Existing device-only drafts
 * stay where they are.
 */
export async function connectPersonalDrive(
  input: ConnectPersonalDriveInput,
): Promise<void> {
  const { verified } = input;
  if (verified.driveId === input.organizationDriveId) {
    throw new Error("The organization drive cannot be your personal drive.");
  }
  const remotes = input.port.listRemotes();
  if (remotes === null) {
    throw new Error(
      "This Connect has no local reactor to sync a personal drive with.",
    );
  }
  const loaded = readRecord(input.registry, input.account);
  if (loaded.kind === "refused") throw new Error(loaded.reason);
  if (loaded.record.localDriveId === verified.driveId) {
    throw new Error("That drive is your device-only drafts drive.");
  }
  const registration = compareRemoteRegistration({
    remotes,
    driveId: verified.driveId,
    graphqlEndpoint: verified.graphqlEndpoint,
  });
  if (registration.kind === "mismatch") {
    throw new Error(
      `This device already syncs that drive with ${registration.registeredUrl ?? "another host"}. Billing will not change or reuse it.`,
    );
  }
  if (registration.kind === "absent") {
    await input.port.addRemote({
      driveId: verified.driveId,
      graphqlEndpoint: verified.graphqlEndpoint,
    });
  }
  input.registry.write(input.account, {
    version: 1,
    localDriveId: loaded.record.localDriveId,
    destination: "personal",
    personal: {
      driveId: verified.driveId,
      name: verified.name,
      url: verified.url,
      origin: verified.origin,
      graphqlEndpoint: verified.graphqlEndpoint,
      confirmedAt: input.now.toISOString(),
    },
  });
}

/**
 * Stops syncing the personal drive on this device. Nothing is deleted: the
 * drive and its drafts stay on the host and in this device's replica, and new
 * drafts go to the device again.
 */
export async function disconnectPersonalDrive(input: {
  account: AccountKey;
  registry: WorkspaceRegistry;
  port: PrivateStoragePort;
}): Promise<void> {
  const read = input.registry.read(input.account);
  if (read.kind !== "ok" || !read.record.personal) return;
  await input.port.removeRemote(read.record.personal.driveId);
  input.registry.write(input.account, {
    version: 1,
    localDriveId: read.record.localDriveId,
    destination: "device",
    personal: null,
  });
}

/** Chooses where new drafts go. Existing drafts stay where they are. */
export function setDraftDestination(input: {
  account: AccountKey;
  registry: WorkspaceRegistry;
  destination: DraftLocation;
}): void {
  const loaded = readRecord(input.registry, input.account);
  if (loaded.kind === "refused") throw new Error(loaded.reason);
  const { record } = loaded;
  if (input.destination === "personal") {
    if (!record.personal) {
      throw new Error(
        "Connect a personal Switchboard before sending new drafts there.",
      );
    }
    input.registry.write(input.account, {
      ...record,
      destination: "personal",
      personal: record.personal,
    });
    return;
  }
  input.registry.write(input.account, { ...record, destination: "device" });
}
